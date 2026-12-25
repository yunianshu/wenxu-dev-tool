/**
 * 环境同步（测试 → 正式）—— 把源环境正在运行的版本原样发布到目标环境，可选把源环境的 PostgreSQL 数据灌入目标环境。
 * 版本来源优先是服务器留存的原始发布包（发布时的上传包，与已验证的内容逐字节一致）；
 * 旧版本没有留存包时回退为重新打包版本目录，并剔除环境专属文件与运行期文件。
 * 首次发布在应用启动前灌库，已有版本则在版本切换后同步数据。
 * 预检与数据同步分别在 promote-inspect.js / promote-database.js。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const ssh = require('./ssh-service')
const projects = require('./deploy-projects')
const aiDeploy = require('./ai-deploy')
const { withRun, STAGES } = require('./deploy-runner')
const { execDeployScript, readDeployScript } = require('./deploy-script')
const { buildDeployArgs, deployModeOf, quoteArg, sha256File } = require('./deploy-config')
const { connectProjectTarget, ensureRemoteDirs, uploadTextFile } = require('./remote-session')
const {
  buildReleaseArchiveScript, checkDestPrerequisites, findReleaseCompose, inspectSourceRelease, promoteEnvironments,
  readCurrentVersion, readReleasePrerequisites, readRemoteText, safeReleaseName, sameEndpoint, secretEnvKeys,
} = require('./promote-inspect')
const {
  buildPreloadScript, countDatabaseRows, countDatabaseRowsCompose, exportDatabaseToDest, inspectDataSync,
  logRowCounts, syncDatabaseData,
} = require('./promote-database')

/** 环境同步预检（只读，不改服务器）：两侧当前版本、可搬运来源、数据库识别与全部阻塞项 */
async function promotePreview(projectId, { sourceTargetId, destTargetId } = {}) {
  const project = projects.list().find((p) => p.id === projectId)
  if (!project) return { ok: false, error: '项目配置不存在，请重新保存' }
  let pair
  try {
    pair = promoteEnvironments(project, sourceTargetId, destTargetId)
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) }
  }
  const { source, dest, problems } = pair
  const mode = deployModeOf(project)
  const sameServer = sameEndpoint(source, dest)
  const preview = {
    ok: true, mode, sameServer,
    source: { targetId: source.id, name: source.name, host: String((source.server || {}).host || ''), remotePath: source.remotePath, version: '', package: '' },
    dest: { targetId: dest.id, name: dest.name, host: String((dest.server || {}).host || ''), remotePath: dest.remotePath, version: '' },
    needDeploy: false,
    dataSync: { available: false, reason: '', source: null, dest: null },
    warnings: [],
    problems,
  }
  if (problems.length) return preview
  let srcConn = null
  let dstConn = null
  try {
    srcConn = await connectProjectTarget(project, source)
    dstConn = sameServer ? srcConn : await connectProjectTarget(project, dest)
    preview.source.version = await readCurrentVersion(srcConn, source.remotePath, mode)
    if (!preview.source.version) throw new Error(`源环境「${source.name}」尚未发布任何版本`)
    if (!safeReleaseName(preview.source.version)) throw new Error('源环境的版本目录名含非法字符')
    const info = await inspectSourceRelease(srcConn, source.remotePath, preview.source.version)
    if (info.missing) throw new Error(`源环境版本目录不存在：releases/${preview.source.version}`)
    if (info.links.length) throw new Error(`源环境版本目录含指向源环境的链接：${info.links.join('；')}`)
    preview.source.package = info.package ? 'kept' : 'archive'
    const releaseDir = ssh.remoteJoin(source.remotePath, 'releases', preview.source.version)
    const composeFile = mode === 'docker' ? await findReleaseCompose(srcConn, releaseDir, project.composeFile) : ''
    if (mode === 'docker' && !composeFile) {
      throw new Error(`源环境版本目录中没有 Compose 文件（${project.composeFile || 'docker-compose.yml'}）`)
    }
    preview.dest.version = await readCurrentVersion(dstConn, dest.remotePath, mode)
    preview.needDeploy = preview.dest.version !== preview.source.version
    // 版本已一致时不会打包，不必提醒
    if (!info.package && preview.needDeploy) preview.warnings.push('该版本发布时未留存原始发布包，将重新打包服务器上的版本目录')
    if (preview.needDeploy && composeFile) {
      // 目标服务器必须预先具备、而发布流程不会创建的东西：缺外部网络服务启动必然失败，缺宿主机目录只会被建成空目录
      const missing = await checkDestPrerequisites(dstConn, await readReleasePrerequisites(srcConn, releaseDir, composeFile))
      for (const name of missing.networks) preview.problems.push(`目标服务器缺少编排声明的外部网络：${name}（服务启动会失败，请先在目标服务器创建）`)
      for (const dir of missing.paths) preview.warnings.push(`目标服务器缺少编排挂载的宿主机目录：${dir}（发布时会被建成空目录，需要的内容请提前放到目标服务器）`)
    }
    preview.dataSync = await inspectDataSync({
      srcConn, dstConn, project, source, dest,
      srcDeployed: !!preview.source.version, dstDeployed: !!preview.dest.version,
      composeText: composeFile ? await readRemoteText(srcConn, ssh.remoteJoin(releaseDir, composeFile)) : null,
    })
    if (preview.dataSync.available) {
      const a = preview.dataSync.source
      const b = preview.dataSync.dest
      if (!preview.dataSync.fresh && (a.encoding !== b.encoding || a.collate !== b.collate)) {
        preview.warnings.push(`数据库字符集或排序规则不同（源 ${a.encoding}/${a.collate}，目标 ${b.encoding}/${b.collate}）`)
      }
      // 应用密钥各环境独立生成时，用密钥加密保存的数据换环境后无法解开；运行配置不随数据同步，必须提前说明
      const srcKeys = await secretEnvKeys(srcConn, source.remotePath)
      const dstKeys = await secretEnvKeys(dstConn, dest.remotePath)
      const differing = Object.keys(srcKeys).filter((name) => dstKeys[name] && dstKeys[name] !== srcKeys[name])
      if (differing.length) {
        preview.warnings.push(`两侧运行配置中 ${differing.join('、')} 取值不同：数据库里若有用这些密钥加密保存的内容，同步后需在目标环境对齐`)
      }
    } else if (!preview.needDeploy) {
      preview.problems.push('目标环境已是该版本，没有可同步的内容')
    }
  } catch (err) {
    preview.problems.push((err && err.message) || String(err))
  } finally {
    ssh.close(srcConn)
    if (dstConn !== srcConn) ssh.close(dstConn)
  }
  return preview
}

function promote(projectId, { sourceTargetId, destTargetId, options, requestId } = {}) {
  const plan = { sourceTargetId, destTargetId, options: options || {} }
  return withRun(projectId, destTargetId, 'promote', (operation) => runPromotion(operation, plan), {
    requestId, version: String(plan.options.expectedVersion || ''),
  })
}

async function runPromotion(operation, { sourceTargetId, options = {} }) {
  const { project, target: dest, record, tracker, log, finish, controller, publish, id: runId } = operation
  const isCanceled = () => controller.signal.aborted
  const syncData = options.syncData === true
  const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14)
  const resultBox = { ok: false, message: '', rolledBack: false, oldVersion: '' }
  let srcConn = null
  let dstConn = null
  let localPackage = ''
  let remotePackage = ''
  let remoteDump = ''
  let remoteDataScript = ''
  let deployed = false
  let synced = false

  try {
    // ── 阶段 1：检查源环境与目标环境 ─────────────────────────────
    tracker.begin('check')
    const t0 = Date.now()
    if (isCanceled()) return finish('canceled', '任务尚未执行')
    if (project.configMode === 'quick' && project.localPath && fs.existsSync(project.localPath)) {
      // 与发布一致：极简配置在执行前按项目重新生成目标环境的派生配置
      const gen = await aiDeploy.generateQuickConfig(project.id, dest.id, { log })
      if (!gen.ok) throw new Error(gen.error || '自动生成部署配置失败')
      Object.assign(project, gen.project)
      const freshTarget = (gen.project.targets || []).find((t) => t.id === dest.id) || (gen.project.targets || [])[0]
      if (freshTarget) Object.assign(dest, freshTarget)
    } else if (project.configMode === 'quick') {
      log('warn', '本地项目目录不可用，沿用已保存的部署配置')
    }
    if (isCanceled()) throw new Error('同步已取消')
    // 同步的版本目录名就是源环境当前版本，不能带上以往自动发布留下的版本目录后缀
    delete project.releaseId
    const mode = deployModeOf(project)
    const { source, problems } = promoteEnvironments(project, sourceTargetId, dest.id)
    if (problems.length) {
      for (const problem of problems) log('error', problem)
      tracker.end('check', 'failed', t0)
      return finish('failed', problems[0])
    }
    const sameServer = sameEndpoint(source, dest)
    if (sameServer) {
      dstConn = operation.conn = await connectProjectTarget(project, dest)
      srcConn = dstConn
    } else {
      srcConn = await connectProjectTarget(project, source)
      operation.auxConns.push(srcConn)
      dstConn = operation.conn = await connectProjectTarget(project, dest)
    }
    if (isCanceled()) throw new Error('同步已取消')
    const sourceVersion = await readCurrentVersion(srcConn, source.remotePath, mode)
    if (!sourceVersion) throw new Error(`源环境「${source.name}」尚未发布任何版本`)
    if (!safeReleaseName(sourceVersion)) throw new Error('源环境的版本目录名含非法字符')
    if (options.expectedVersion && options.expectedVersion !== sourceVersion) {
      throw new Error(`源环境版本已变化（确认 ${options.expectedVersion}，当前 ${sourceVersion}），请重新检查`)
    }
    const releaseInfo = await inspectSourceRelease(srcConn, source.remotePath, sourceVersion)
    if (releaseInfo.missing) throw new Error(`源环境版本目录不存在：releases/${sourceVersion}`)
    if (releaseInfo.links.length) throw new Error(`源环境版本目录含指向源环境的链接：${releaseInfo.links.join('；')}`)
    const composeFile = mode === 'docker'
      ? await findReleaseCompose(srcConn, ssh.remoteJoin(source.remotePath, 'releases', sourceVersion), project.composeFile) : ''
    if (mode === 'docker' && !composeFile) {
      throw new Error(`源环境版本目录中没有 Compose 文件（${project.composeFile || 'docker-compose.yml'}）`)
    }
    const destVersion = await readCurrentVersion(dstConn, dest.remotePath, mode)
    if (typeof options.expectedDestVersion === 'string' && options.expectedDestVersion !== destVersion) {
      throw new Error(`目标环境版本已变化（确认 ${options.expectedDestVersion || '未部署'}，当前 ${destVersion || '未部署'}），请重新检查`)
    }
    const needDeploy = destVersion !== sourceVersion
    if (needDeploy && mode === 'docker') {
      // 目标服务器的前提在动服务器之前核对：缺外部网络时服务启动必然失败，不必等镜像构建完才发现
      const missing = await checkDestPrerequisites(dstConn, await readReleasePrerequisites(srcConn, ssh.remoteJoin(source.remotePath, 'releases', sourceVersion), composeFile))
      for (const dir of missing.paths) log('warn', `目标服务器缺少编排挂载的宿主机目录：${dir}（发布时会被建成空目录，需要的内容请提前放到目标服务器）`)
      if (missing.networks.length) {
        throw new Error(`目标服务器缺少编排声明的外部网络：${missing.networks.join('、')}（服务启动会失败，请先在目标服务器创建后再同步）`)
      }
    }
    record.version = sourceVersion
    record.releaseId = sourceVersion
    record.oldVersion = destVersion
    record.sourceTargetId = source.id
    record.sourceTargetName = source.name
    // 界面据此区分「版本已切换」与「只同步数据」，失败时同样能判断服务器处于哪种状态
    record.deployed = false
    record.dataSynced = false
    let srcDb = null
    let dstDb = null
    let preload = null
    if (syncData) {
      const plan = await inspectDataSync({
        srcConn, dstConn, project, source, dest, dstDeployed: !!destVersion,
        composeText: composeFile ? await readRemoteText(srcConn, ssh.remoteJoin(source.remotePath, 'releases', sourceVersion, composeFile)) : null,
      })
      if (!plan.available) throw new Error(`数据同步不可用：${plan.reason}`)
      srcDb = plan.source
      dstDb = plan.dest
      // 全新目标：数据库随本次发布才会创建。把「先发版本、再灌数据」倒过来——
      // 先把源库灌进去再启动应用，否则应用得先在空库上启动（很多应用空库根本起不来，或要跑漫长的初始化）
      if (plan.fresh) preload = { db: plan.dest }
    }
    if (!needDeploy && !syncData) throw new Error(`目标环境已是该版本（${destVersion}），没有可同步的内容`)
    if (!destVersion && !syncData && composeFile) log('warn', '目标环境尚未部署，仅同步版本可能触发空库初始化')
    if (composeFile && composeFile !== String(project.composeFile || '').trim()) log('warn', `配置的 Compose 文件不在版本目录中，改用 ${composeFile}`)
    log('info', `源环境「${source.name}」当前版本 ${sourceVersion}（${releaseInfo.package ? '留存原始发布包' : '重新打包版本目录'}），目标环境「${dest.name}」当前版本 ${destVersion || '无'}`)
    if (syncData && preload) log('info', `数据同步：${srcDb.container}/${srcDb.name}（PostgreSQL ${srcDb.version}）→ 全新目标，数据库服务 ${preload.db.service} 里的 ${preload.db.name}（应用首次启动前灌入）`)
    else if (syncData) log('info', `数据同步：${srcDb.container}/${srcDb.name}（PostgreSQL ${srcDb.version}）→ ${dstDb.container}/${dstDb.name}（PostgreSQL ${dstDb.version}）`)
    log('success', needDeploy ? '环境检查通过' : '目标环境已是该版本，跳过版本同步')
    tracker.end('check', 'success', t0)

    let pack = null
    if (needDeploy) {
      // ── 阶段 2：把源环境的版本搬到目标环境的上传目录 ─────────────
      tracker.begin('package')
      const t1 = Date.now()
      // 留存包文件名是 <版本目录名>.<扩展名>；重新打包的固定为 tar.gz
      const ext = releaseInfo.package ? path.posix.basename(releaseInfo.package).slice(sourceVersion.length + 1) : 'tar.gz'
      const fileName = `promote_${runId}.${ext}`
      remotePackage = ssh.remoteJoin(dest.remotePath, 'uploads', fileName)
      await ensureRemoteDirs(dstConn, dest, [ssh.remoteJoin(dest.remotePath, 'uploads')])
      const uploadPercent = (done, total) => publish('deploy:progress', { kind: 'upload', percent: total ? Math.round((done / total) * 100) : 0 })
      if (sameServer) {
        log('info', releaseInfo.package ? '源环境与目标环境在同一台服务器，复制留存的原始发布包……' : '源环境与目标环境在同一台服务器，正在打包版本目录……')
        const made = await ssh.exec(dstConn, releaseInfo.package
          ? `cp -f ${quoteArg(releaseInfo.package)} ${quoteArg(remotePackage)} && sha256sum ${quoteArg(releaseInfo.package)} ${quoteArg(remotePackage)} | awk '{print $1}' && echo __PACKAGE_OK__`
          : `bash -c ${quoteArg(buildReleaseArchiveScript(source.remotePath, sourceVersion, remotePackage, { flat: mode === 'docker' }))} && sha256sum ${quoteArg(remotePackage)} | awk '{print $1}' && echo __PACKAGE_OK__`)
        const sums = (made.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter((line) => /^[a-f0-9]{64}$/.test(line))
        const sha256 = sums[releaseInfo.package ? 1 : 0] || ''
        if (made.code !== 0 || !/__PACKAGE_OK__|__ARCHIVE_OK__/.test(made.stdout || '') || !sha256 || (releaseInfo.package && sums[0] !== sha256)) {
          throw new Error(`生成发布包失败：${(made.stderr || '').trim().slice(0, 300) || `退出码 ${made.code}`}`)
        }
        pack = { fileName, zipPath: '', sha256, keepLocal: true }
      } else {
        // 跨服务器：发布包经本机中转，两端各算一次 SHA256
        localPackage = path.join(os.tmpdir(), `plm-env-sync-${runId}.${ext}`)
        const fetched = await ssh.execToFile(srcConn, releaseInfo.package
          ? `cat ${quoteArg(releaseInfo.package)}`
          : `bash -c ${quoteArg(buildReleaseArchiveScript(source.remotePath, sourceVersion, '', { flat: mode === 'docker', toStdout: true }))}`, localPackage)
        if (fetched.code !== 0 || !fetched.bytes || (!releaseInfo.package && !/__ARCHIVE_OK__/.test(fetched.stderr || ''))) {
          throw new Error(`获取发布包失败：${(fetched.stderr || '').trim().slice(0, 300) || `退出码 ${fetched.code}`}`)
        }
        pack = { fileName, zipPath: localPackage, sha256: await sha256File(localPackage), keepLocal: false }
      }
      log('success', `发布包就绪：${releaseInfo.package ? path.posix.basename(releaseInfo.package) : `${sourceVersion}.tar.gz`}`)
      tracker.end('package', 'success', t1)

      // ── 阶段 3：部署脚本与发布包就位 ────────────────────────────
      tracker.begin('upload')
      const t2 = Date.now()
      await ensureRemoteDirs(dstConn, dest, [ssh.remoteJoin(dest.remotePath, 'deployer')])
      const scriptRemote = ssh.remoteJoin(dest.remotePath, 'deployer', 'deploy.sh')
      log('info', '上传部署脚本……')
      await uploadTextFile(dstConn, readDeployScript(), scriptRemote)
      if (localPackage) {
        log('info', `正在传输发布包到 ${dest.name}……`)
        await ssh.upload(dstConn, localPackage, remotePackage, uploadPercent)
        const sum = await ssh.exec(dstConn, `sha256sum ${quoteArg(remotePackage)} | awk '{print $1}'`)
        const remoteSha = (sum.stdout || '').trim()
        if (remoteSha !== pack.sha256) throw new Error(`发布包传输校验失败（本机 ${pack.sha256.slice(0, 8)} / 目标 ${remoteSha.slice(0, 8)}）`)
        log('success', '发布包 SHA256 校验通过')
      }
      // 全新目标 + 同步数据：先把源库导出到目标服务器，并备好服务器脚本——
      // 部署脚本会在镜像构建之后、启动服务之前执行它，把数据库灌好再拉起应用
      if (preload) {
        log('info', `全新目标环境：先把【${source.name}】的数据库 ${srcDb.name} 灌入【${dest.name}】的数据库服务 ${preload.db.service}，再启动应用……`)
        preload.srcCount = await countDatabaseRows(srcConn, srcDb)
        preload.dumpFile = ssh.remoteJoin(dest.remotePath, 'uploads', `promote_${runId}.sql`)
        remoteDump = preload.dumpFile
        await exportDatabaseToDest({ srcConn, dstConn, srcDb, dumpFile: preload.dumpFile })
        preload.guardName = `db_guard_${stamp}_${runId}.sql`
        remoteDataScript = pack.dataSyncScript = ssh.remoteJoin(dest.remotePath, 'deployer', `data-sync-${runId}.sh`)
        await uploadTextFile(dstConn, buildPreloadScript({
          home: dest.remotePath, release: ssh.remoteJoin(dest.remotePath, 'releases', sourceVersion), composeFile, db: preload.db,
          dumpFile: preload.dumpFile, guardName: preload.guardName, runId, sourceVersion: srcDb.version,
        }), pack.dataSyncScript)
        log('success', `源数据库已导出到目标服务器：${path.posix.basename(preload.dumpFile)}`)
      }
      tracker.end('upload', 'success', t2)

      // ── 阶段 4~8：目标环境按常规发布流程切换版本 ─────────────────
      if (isCanceled()) throw new Error('同步已取消')
      if (await readCurrentVersion(dstConn, dest.remotePath, mode) !== destVersion) throw new Error('准备发布期间目标环境版本已变化，请重新检查')
      if (composeFile) project.composeFile = composeFile
      const args = [...buildDeployArgs(project, dest, pack, sourceVersion), '--expected-current', destVersion]
      const cmd = `bash ${quoteArg(scriptRemote)} ${args.map(quoteArg).join(' ')}`
      const res = await execDeployScript(dstConn, cmd, tracker, resultBox, log)
      if (preload && resultBox.dataSynced) {
        synced = true
        record.dataSynced = true
        remoteDump = ''
      }
      if (preload && resultBox.dataGuard) record.dataGuard = resultBox.dataGuard
      if (!(resultBox.ok && res.code === 0)) {
        if (tracker.state.datasync.status === 'waiting') tracker.end('datasync', 'skipped')
        for (const s of STAGES) {
          if (tracker.state[s.id].status === 'running') tracker.end(s.id, resultBox.rolledBack ? 'rollback' : 'failed')
        }
        const msg = `${synced ? '数据库已灌入，' : ''}${resultBox.message || `部署脚本退出码 ${res.code}`}`
        log('error', msg)
        return finish(resultBox.rolledBack ? 'rolled_back' : 'failed', msg)
      }
      for (const s of ['backup', 'extract', 'build', 'start', 'health']) {
        const status = tracker.state[s] ? tracker.state[s].status : ''
        if (status === 'running') tracker.end(s, 'success')
        else if (status === 'waiting') tracker.end(s, s === 'health' || (mode === 'script' && (s === 'build' || s === 'backup')) ? 'skipped' : 'success')
      }
      // 版本此刻已在目标环境生效：后续数据同步或 OpenClaw 校验失败时，界面与历史据此判断服务器状态
      deployed = true
      record.deployed = true
      remotePackage = ''
      if (dest.openclaw && dest.openclaw.enabled && !resultBox.openclawSynced) throw new Error('服务器未确认 OpenClaw 同步完成，不能将本次同步视为成功')
      log('success', `版本已同步：${dest.name} 当前版本 ${sourceVersion}`)
      if (preload) {
        // 数据是部署脚本在应用首次启动前灌入的：脚本确认过才算完成
        if (!resultBox.dataSynced) throw new Error('服务器未确认启动前的数据灌入完成，不能将数据同步视为成功')
        const dstCount = await countDatabaseRowsCompose(dstConn, { release: ssh.remoteJoin(dest.remotePath, 'releases', sourceVersion), composeFile, db: preload.db })
        logRowCounts(log, preload.srcCount, dstCount)
      }
    } else {
      for (const id of ['package', 'upload', 'backup', 'extract', 'build', 'start', 'health', 'openclaw']) tracker.end(id, 'skipped')
    }

    // ── 阶段 9：数据同步（已有运行版本的目标环境：新版本启动之后，再灌入同版本的数据库内容） ──
    if (syncData && !preload) {
      tracker.begin('datasync')
      const tds = Date.now()
      try {
        if (isCanceled()) throw new Error('同步已取消（目标数据库未改动）')
        const current = await readCurrentVersion(dstConn, dest.remotePath, mode)
        if (current !== (needDeploy ? sourceVersion : destVersion)) throw new Error('目标环境版本已变化，目标数据库未改动，请重新检查')
        await syncDatabaseData({ srcConn, dstConn, project, dest, srcDb, dstDb, runId, stamp, log, isCanceled, onImported: (guardName) => {
          record.dataGuard = guardName
          synced = true
          record.dataSynced = true
        } })
        tracker.end('datasync', 'success', tds)
      } catch (dsErr) {
        tracker.end('datasync', 'failed', tds)
        const msg = (dsErr && dsErr.message) || String(dsErr)
        log('error', `数据同步失败: ${msg}`)
        if (synced) log('warn', `目标库已更新，可用保底备份 ${record.dataGuard} 恢复同步前的数据`)
        return finish('failed', `${deployed ? '版本已发布，' : ''}数据同步失败：${msg}`)
      }
    } else if (tracker.state.datasync.status === 'waiting') {
      // 全新目标的灌库由部署脚本在启动服务之前完成并已标记成功，这里不再覆盖
      tracker.end('datasync', 'skipped')
    }
    if (isCanceled()) return finish('canceled', '同步已取消')
    const parts = []
    if (deployed) parts.push(`版本 ${sourceVersion} 已发布到 ${dest.name}`)
    if (synced) parts.push(preload
      ? `数据库 ${preload.db.name} 已同步到 ${dest.name}（应用首次启动前灌入）`
      : `数据库 ${dstDb.name} 已同步到 ${dstDb.container}`)
    log('success', `环境同步完成：${parts.join('，')}`)
    return finish('success', `环境同步完成：${parts.join('，')}`)
  } catch (err) {
    if (isCanceled()) {
      log('warn', '同步已取消')
      return finish('canceled', '同步已取消')
    }
    const msg = (err && err.message) || String(err)
    log('error', `环境同步异常: ${msg}`)
    for (const s of STAGES) {
      if (tracker.state[s.id].status === 'running') tracker.end(s.id, 'failed')
    }
    return finish('failed', `${deployed ? '版本已发布，' : ''}${msg}`)
  } finally {
    // 中转文件与未被部署脚本消费的发布包、数据库导出随手清理；用户取消时不碰服务器（脚本可能正在回滚）
    if (localPackage) {
      try { fs.rmSync(localPackage, { force: true }) } catch { /* 本机临时文件清理失败不影响结果 */ }
    }
    if (dstConn && !isCanceled()) {
      for (const file of [remotePackage, remoteDump, remoteDataScript].filter(Boolean)) {
        try { await ssh.exec(dstConn, `rm -f ${quoteArg(file)}`) } catch { /* 服务器残留由部署脚本的历史包清理兜底 */ }
      }
    }
  }
}

module.exports = { promotePreview, promote }
