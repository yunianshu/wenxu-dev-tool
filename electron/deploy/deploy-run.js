/**
 * 发布主流程 —— 完整流程：本地检查 → 生成 ZIP / 定位发布包 → SSH 连接 → 上传+校验 →
 * 服务器端执行 deploy.sh（备份 → 解压 → Docker 构建 → 启动 → 健康检查 → 失败自动回滚）→
 * 数据同步与导入 → 推进源项目版本与打标。取消时先与服务器协商（requestRemoteCancel），
 * 只断开连接并不能停掉服务器上的构建。
 */
const fs = require('fs')
const path = require('path')
const ssh = require('./ssh-service')
const projects = require('./deploy-projects')
const releaseNotes = require('./release-notes')
const packager = require('./packager')
const aiDeploy = require('./ai-deploy')
const automatic = require('./auto-deploy')
const moduleDataSync = require('./data-sync')
const moduleOpenClaw = require('./openclaw-sync')
const workspace = require('./build-workspace')
const { createBuildProgress } = require('./build-progress')
const { validateArtifact } = require('./artifact-check')
const { detectVersion } = require('./version-detector')
const { withRun, disconnect, requestCancel, STAGES } = require('./deploy-runner')
const { execDeployScript, readDeployScript } = require('./deploy-script')
const {
  ARTIFACT_EXTS, buildDataSyncCommand, buildDeployArgs, deployModeOf, findReleaseCopy, getDataImport, getDataSync,
  preCheckLocal, quoteArg, releaseContentProblems, releaseDirNameOf, renderImportCommand, resolveArtifact,
  resolveCompose, resolveVersion, sha256File, validateDataSync,
} = require('./deploy-config')
const {
  ensureReleaseNotesForPackage, runPackageCommand, runReleasePrepare, syncBackAfterRelease, syncProjectVersionForPackage,
} = require('./local-build')
const { ensureRemoteDirs, uploadTextFile } = require('./remote-session')

/** 取消发布：等待服务器答复、脚本恰好结束时等待其收尾的上限，以及服务器同意取消后等待它自行结束的上限（超时断开连接） */
const CANCEL_REPLY_TIMEOUT_MS = 30 * 1000
const CANCEL_GRACE_MS = 3000
const CANCEL_GIVEUP_MS = 30 * 60 * 1000

function run(projectId, targetId, requestId, releasePlan) {
  const version = releasePlan?.versionOverride || releasePlan?.expectedVersion || ''
  return withRun(projectId, targetId, 'deploy', runDeployment, { requestId, version, releasePlan })
}

async function runDeployment(operation) {
  const { project, target, record, tracker, log, publish, finish, controller, releasePlan, id: runId } = operation
  const { projectId } = record
  // 服务器答复「已开始切换服务，无法取消」后不再按已取消处理：发布会继续完成，失败时由服务器自动回滚
  let cancelRefused = false
  const isCanceled = () => controller.signal.aborted && !cancelRefused
  const creds = projects.getCredentials(projectId, target.id) || { password: '', passphrase: '' }
  const resultBox = { ok: false, message: '', rolledBack: false, oldVersion: '', canceled: false, buildTimedOut: false }
  const buildTimeoutMin = Math.round(Number((project.docker || {}).buildTimeoutMin) || 0)
  let conn = null
  let pack = null
  let dataPack = null
  let prepared = null
  let buildWorkspace = null
  let autoMode = project.deployMode === 'auto'
  const setC = (c) => {
    conn = operation.conn = c
    if (isCanceled()) throw new Error('发布已取消')
  }

  /** 向服务器发取消请求（deploy.sh 的 cancel 子命令）。服务器同意或已记下请求时保留连接，等脚本自己收尾后
   *  按它报告的结果结束；服务器上没有发布在跑、或请求送不到时才断开连接。 */
  const requestRemoteCancel = async (scriptDone) => {
    const command = operation.cancelCommand
    let reply
    let timer
    try {
      reply = await Promise.race([
        ssh.exec(conn, command),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${CANCEL_REPLY_TIMEOUT_MS / 1000} 秒内没有答复`)), CANCEL_REPLY_TIMEOUT_MS)
          if (typeof timer.unref === 'function') timer.unref()
        }),
      ])
    } catch (error) {
      log('warn', `取消请求未能送达服务器（${(error && error.message) || error}），已断开连接`)
      return disconnect(operation)
    } finally {
      clearTimeout(timer)
    }
    const text = `${reply.stdout || ''}\n${reply.stderr || ''}`
    const message = (text.match(/^__CANCEL_[A-Z]+__:(.*)$/m) || [])[1] || ''
    if (/^__CANCEL_(OK|PENDING)__:/m.test(text)) {
      log('warn', message || '已向服务器请求取消')
      // 服务器迟迟不结束时仍断开连接，任务不会一直挂着
      operation.cancelDrop = setTimeout(disconnect, CANCEL_GIVEUP_MS, operation)
      if (typeof operation.cancelDrop.unref === 'function') operation.cancelDrop.unref()
      return
    }
    if (/^__CANCEL_LATE__:/m.test(text)) {
      cancelRefused = true
      log('warn', message || '服务器已开始切换服务，无法取消；本次发布会继续完成，失败时自动回滚')
      return
    }
    if (/^__CANCEL_NONE__:/m.test(text)) log('warn', '服务器上没有正在进行的发布脚本')
    else log('warn', `服务器未接受取消请求：${message || text.trim() || '无答复'}`)
    // 脚本恰好在这时跑完（比如结果已经发出来了）就不算断连，结果照常读取
    let scriptEnded = false
    scriptDone.then(() => { scriptEnded = true })
    await Promise.race([
      scriptDone,
      new Promise((resolve) => {
        const timer = setTimeout(resolve, CANCEL_GRACE_MS)
        if (typeof timer.unref === 'function') timer.unref()
      }),
    ])
    if (scriptEnded) return
    log('warn', '已断开连接')
    disconnect(operation)
  }

  /** 执行服务器脚本。脚本执行期间取消交给 requestRemoteCancel（由 cancel() 调用）。 */
  const runRemoteScript = async (command, cancelCommand) => {
    let markDone = () => {}
    const scriptDone = new Promise((resolve) => { markDone = resolve })
    operation.cancelCommand = cancelCommand
    operation.requestCancel = () => requestRemoteCancel(scriptDone)
    try {
      return await execDeployScript(conn, command, tracker, resultBox, log, progress)
    } finally {
      operation.requestCancel = null
      markDone()
    }
  }

  /** 脚本已结束时取消请求可能还在路上：等服务器答复再判定结果（服务器可能答复「已开始切换服务，无法取消」） */
  const settleCancel = async () => {
    if (controller.signal.aborted && operation.cancelSettled) await operation.cancelSettled
  }

  const progress = createBuildProgress({
    log,
    timeoutMs: buildTimeoutMin * 60 * 1000,
    onTimeout: () => {
      // 构建阶段还在进行才会触发：此时服务器尚未切换服务，取消不会影响运行中的版本
      if (controller.signal.aborted) return
      resultBox.buildTimedOut = true
      controller.abort()
      requestCancel(operation)
    },
  })

  try {
    // ── 阶段 1：本地检查 ─────────────────────────────
    tracker.begin('check')
    const t0 = Date.now()
    if (isCanceled()) return finish('canceled', '任务尚未执行')
    if (releasePlan?.versionOverride) {
      const version = { strategy: 'manual', manual: releasePlan.versionOverride }
      const saved = projects.save({ id: projectId, version })
      if (!saved?.ok) throw new Error(saved?.error || '发布版本保存失败')
      project.version = version
      record.requestedVersion = version.manual
      log('info', `本次发布版本已设置为 ${version.manual}`)
    }
    // 极简配置：发布前按项目自动生成部署配置。用户输入的三项（服务器选择、服务器项目
    // 地址、是否同步本地数据）不被动；部署形态/脚本参数/健康检查/数据库备份/同步明细
    // 每次发布重新生成，保证不同项目、以及同一项目演进后的配置始终贴合实际。
    if (project.configMode === 'quick') {
      const gen = await aiDeploy.generateQuickConfig(projectId, target.id, { log })
      if (!gen.ok) {
        log('error', gen.error)
        tracker.end('check', 'failed', t0)
        return finish('failed', gen.error)
      }
      Object.assign(project, gen.project)
      const freshTarget = (gen.project.targets || []).find((t) => t.id === target.id) || (gen.project.targets || [])[0]
      if (freshTarget) Object.assign(target, freshTarget)
      autoMode = project.deployMode === 'auto'
    }
    let ver = resolveVersion(project)
    if (releasePlan?.expectedVersion && ver.version !== releasePlan.expectedVersion) {
      throw new Error(`发布版本已变化（确认 ${releasePlan.expectedVersion}，当前 ${ver.version || '未识别'}），请重新确认`)
    }
    if (autoMode) {
      if (!target.server?.host) throw new Error('请先设置正式服务器地址与登录凭据')
      if (!fs.existsSync(project.localPath)) throw new Error('本地项目目录不存在')
      if (!ver.version) ver = { version: new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14), source: '自动发布编号' }
      project.releaseId = `${ver.version}-${runId}`
      setC(await ssh.connect({ ...target.server, password: creds.password, passphrase: creds.passphrase }))
      prepared = await automatic.prepare(project, target, { conn, uploadText: uploadTextFile, log, signal: controller.signal, releaseId: project.releaseId })
      operation.redact = prepared.redact
      if (isCanceled()) throw new Error('发布已取消')
      target.remotePath = prepared.remotePath
      target.autoHealth = prepared.health
      target.autoDb = prepared.db
      if (target.db?.strategy !== 'manual' && target.db?.strategy !== 'off' && prepared.db?.reason) log('info', prepared.db.reason)
      target.autoSudo = prepared.sudo
      project.composeProjectName = automatic.identity(project, target.id)
      project.composeFile = automatic.COMPOSE
      record.remotePath = target.remotePath
      record.releaseId = project.releaseId
      record.serviceUrl = `http://${target.server.host.includes(':') ? '[' + target.server.host + ']' : target.server.host}:${prepared.port}`
      // 保存解析后的归属与健康检查，供查询与回滚复用；不保存生成文件或运行密钥。
      projects.save(project)
    }
    record.version = ver.version
    // 更新内容：采集本次发布包含的 Git 提交（非仓库/无提交时静默跳过，绝不因此中断发布）
    const gitInfo = await releaseNotes.captureFor(project, { anchor: operation.anchor, version: ver.version })
    if (gitInfo.ok) {
      Object.assign(record, gitInfo.fields)
      const scope = gitInfo.info.anchorLabel || ''
      log('info', `本次更新内容：${gitInfo.info.commits.length} 条提交${scope ? `（${scope}）` : ''}`)
    }
    const mode = deployModeOf(project)
    const problems = preCheckLocal(project, target, ver.version, autoMode)
    if (mode === 'docker' && !autoMode) {
      // 发布链 prepare 产出的发布副本就绪时自动改用该副本：工具只做传输，内容以副本为准，
      // 工作区保持不动（与发布链 deploy.cjs 覆盖 localPath 的调用方式等价）。
      // 未就绪且配置了准备命令时先执行它生成副本——一键发布不需要去别处跑 prepare
      let copy = findReleaseCopy(project, ver)
      if (!copy && project.docker?.requireReleaseEvidence && String(project.docker?.prepareCommand || '').trim()) {
        log('info', `未发现版本 ${ver.version} 的发布副本，执行准备命令生成……`)
        const prep = await runReleasePrepare(project, ver, operation)
        if (!prep.ok) {
          log('error', prep.problem)
          tracker.end('check', 'failed', t0)
          return finish('failed', prep.problem)
        }
        copy = findReleaseCopy(project, ver)
        if (!copy) {
          const msg = `准备命令执行完成，但未生成版本 ${ver.version} 的发布副本（output/<发布目录>/source/release-evidence.json）`
          log('error', msg)
          tracker.end('check', 'failed', t0)
          return finish('failed', msg)
        }
      }
      if (copy) {
        log('info', `发现版本 ${ver.version} 的发布副本：${copy.rel}，本次发布该副本（工作区保持不动）`)
        operation.localArtifact = copy.dir
        project.localPath = copy.dir
      }
      problems.push(...releaseContentProblems(project, ver))
    }
    if (!autoMode && projects.list().some((p) => p.id !== project.id && p.targets.some((t) => t.server?.host === target.server.host && Number(t.server.port || 22) === Number(target.server.port || 22) && String(t.remotePath).replace(/\/+$/, '') === String(target.remotePath).replace(/\/+$/, '')))) {
      problems.push('该服务器部署目录已被其他项目配置使用，请为当前项目设置独立目录')
    }
    if (mode === 'docker') {
      const rc = resolveCompose(project)
      if (rc.fallback) log('warn', `配置的 Compose 文件不存在，自动改用项目根下的 ${rc.file}`)
    }
    let artifact = null
    if (!problems.length && mode === 'script') {
      artifact = resolveArtifact(project, ver.version)
      // 配置了构建命令时每次重新构建，避免同版本代码改动继续复用旧包。
      if (String(project.scriptMode?.packageCommand || '').trim()) artifact = { ok: false, problem: '按当前代码重新构建发布包' }
      if (!artifact.ok) {
        // 产物缺失/版本不匹配：配置了打包命令则推迟到打包阶段自动构建，否则检查阶段即失败
        if (String((project.scriptMode || {}).packageCommand || '').trim()) {
          log('warn', `产物未就绪（${artifact.problem}），将在打包阶段自动执行打包命令`)
          artifact = null
        } else {
          problems.push(artifact.problem)
        }
      }
    }
    if (problems.length) {
      for (const p of problems) log('error', p)
      tracker.end('check', 'failed', t0)
      return finish('failed', problems[0])
    }
    const openclaw = moduleOpenClaw.prepareOpenClaw(project, target)
    if (openclaw) log('info', `OpenClaw 同步已启用：${openclaw.config.container}，发布包包含已校验的插件与 Skill`)
    // 数据同步前置校验：目录缺失等问题在检查阶段就失败，避免发布到一半才发现
    const dataSyncCfg = getDataSync(target)
    if (dataSyncCfg.enabled) {
      const vds = validateDataSync(project, dataSyncCfg)
      if (!vds.ok) {
        const msg = `[数据同步] ${vds.problem}`
        log('error', msg)
        tracker.end('check', 'failed', t0)
        return finish('failed', msg)
      }
      log('info', `数据同步已启用：${dataSyncCfg.localDir} → ${dataSyncCfg.remoteDir}`)
    }
    log('info', `开始发布 ${project.name} ${ver.version} → ${target.name}（${target.server.host}）`)
    log('success', `项目检查通过（版本来源: ${ver.source}${mode === 'script' ? '，脚本部署形态' : ''}）`)
    tracker.end('check', 'success', t0)

    // ── 阶段 2：生成 ZIP（docker 形态）/ 定位或构建发布包（script 形态） ──
    tracker.begin('package')
    const t1 = Date.now()
    if (mode === 'script') {
      if (!artifact) {
        const command = String(project.scriptMode?.packageCommand || '')
        const entry = command.match(/^\s*(?:bash|sh)\s+["']?([^"'\s]+\.sh)/)
        if (entry && !fs.existsSync(path.resolve(project.localPath, entry[1]))) throw new Error(`打包入口不存在: ${entry[1]}；可切换为自动发布，由程序生成部署方案`)
        buildWorkspace = workspace.createBuildWorkspace()
        log('info', `本次构建工作区：${buildWorkspace.dir}`)
        const copied = await workspace.copyProject(project.localPath, buildWorkspace.dir, { artifactDir: project.scriptMode?.artifactDir, artifactExts: ARTIFACT_EXTS })
        if (copied.skipped.length) {
          const head = copied.skipped.slice(0, 3).join('、')
          log('warn', `已跳过 ${copied.skipped.length} 个本机读不了的条目（WSL 建的符号链接在 Windows 上无法访问）：${head}${copied.skipped.length > 3 ? ' 等' : ''}`)
        }
        if (isCanceled()) throw new Error('发布已取消')
        const buildProject = { ...project, localPath: buildWorkspace.dir }
        const syncNote = syncProjectVersionForPackage(buildProject, ver)
        if (syncNote) log('warn', syncNote)
        const rnNote = ensureReleaseNotesForPackage(buildProject, ver, gitInfo)
        if (rnNote) log('warn', rnNote)
        const pc = await runPackageCommand(buildProject, project.localPath, operation)
        if (!pc.ok) {
          log('error', pc.problem)
          tracker.end('package', 'failed', t1)
          return finish('failed', pc.problem)
        }
        artifact = resolveArtifact(buildProject, ver.version)
        if (!artifact.ok) {
          // 打包成功但版本仍不匹配时，指出项目版本文件与发布版本的偏差，给出可操作方向
          const cur = detectVersion(project.localPath)
          let msg = `打包后仍无匹配产物：${artifact.problem}`
          if (cur.version && cur.version !== ver.version) {
            msg += `；项目版本文件仍为 ${cur.version}（${cur.source}），与发布版本 ${ver.version} 不一致`
          }
          log('error', msg)
          tracker.end('package', 'failed', t1)
          return finish('failed', msg)
        }
      }
      const sizeMb = (artifact.sizeBytes / 1024 / 1024).toFixed(1)
      operation.localArtifact = artifact.filePath
      await validateArtifact(artifact.filePath, project.scriptMode?.upgradeScript || 'upgrade.sh')
      log('info', `计算发布包校验和：${artifact.fileName} ……`)
      pack = {
        fileName: artifact.fileName,
        zipPath: artifact.filePath,
        sizeBytes: artifact.sizeBytes,
        fileCount: 0,
        sha256: await sha256File(artifact.filePath),
        keepLocal: true, // 当前发布包单独保护，历史包由后台核验后按版本保留
      }
      log('success', `发布包就绪：${artifact.fileName}（${sizeMb} MB）`)
    } else {
      log('info', '正在生成发布包……')
      pack = await packager.buildPackage({
        projectDir: project.localPath,
        appName: project.name,
        version: ver.version,
        onProgress: (count) => publish('deploy:progress', { kind: 'package', count }),
        includeBuild: true,
        files: [...(prepared?.files || []), ...(openclaw?.files || [])],
        safeRoot: autoMode,
        exclude: autoMode ? prepared.exclude : undefined,
      })
      log('success', `ZIP 生成完成：${pack.fileName}（${(pack.sizeBytes / 1024 / 1024).toFixed(1)} MB，${pack.fileCount} 个文件）`)
    }
    if (isCanceled()) throw new Error('发布已取消')
    tracker.end('package', 'success', t1)

    // ── 阶段 3：连接 + 上传 ─────────────────────────
    tracker.begin('upload')
    const t2 = Date.now()
    log('info', `连接服务器 ${target.server.host}:${target.server.port}……`)
    if (!conn) setC(await ssh.connect({
      host: target.server.host,
      port: target.server.port,
      username: target.server.username,
      authType: target.server.authType,
      password: creds.password,
      keyPath: target.server.keyPath,
      passphrase: creds.passphrase,
    }))
    log('success', 'SSH 连接成功')

    const remoteHome = target.remotePath
    let dataZipRemote = ''
    const uploadDataPackage = async () => {
      if (dataZipRemote) return dataZipRemote
      if (isCanceled()) throw new Error('发布已取消')
      const checked = validateDataSync(project, dataSyncCfg)
      if (!checked.ok) throw new Error(checked.problem)
      log('info', `正在打包数据目录 ${dataSyncCfg.localDir} ……`)
      dataPack = await packager.buildDataPackage({ projectDir: project.localPath, dataDir: dataSyncCfg.localDir, appName: project.name, version: ver.version })
      const destination = ssh.remoteJoin(remoteHome, 'uploads', dataPack.fileName)
      await ssh.upload(conn, dataPack.zipPath, destination, (done, total) => {
        publish('deploy:progress', { kind: 'datasync', percent: total ? Math.round((done / total) * 100) : 0 })
      })
      const sum = await ssh.exec(conn, `sha256sum ${quoteArg(destination)} | awk '{print $1}'`)
      if ((sum.stdout || '').trim() !== dataPack.sha256) throw new Error('数据包上传校验失败（SHA256 不一致）')
      dataZipRemote = destination
      return destination
    }
    const prepareStartupSync = async () => {
      if (!autoMode || !dataSyncCfg.enabled || !prepared?.syncBeforeStart) return
      const dataFile = await uploadDataPackage()
      const destination = ssh.remoteJoin(remoteHome, dataSyncCfg.remoteDir)
      pack.dataSyncScript = ssh.remoteJoin(remoteHome, 'deployer', 'data-sync.sh')
      await uploadTextFile(conn, '#!/usr/bin/env bash\n' + buildDataSyncCommand(dataFile, destination, remoteHome) + '\n', pack.dataSyncScript)
      log('info', '本项目数据将在备份和构建通过后、启动新版本前同步')
    }
    if (dataSyncCfg.enabled) {
      const checked = await ssh.exec(conn, moduleDataSync.buildDataSyncPreflightCommand(remoteHome, dataSyncCfg.remoteDir))
      if (checked.code !== 0 || !/__DATA_SYNC_PATH_OK__/.test(checked.stdout || '')) {
        throw new Error(`数据同步目录检查失败：${String(checked.stderr || checked.stdout || '无法确认项目目录归属').trim()}`)
      }
    }
    log('info', '初始化远程目录结构…')
    await ensureRemoteDirs(conn, target, [ssh.remoteJoin(remoteHome, 'uploads'), ssh.remoteJoin(remoteHome, 'deployer')])

    // 上传 deploy.sh（每次覆盖，保证与客户端版本一致）
    const scriptRemote = ssh.remoteJoin(remoteHome, 'deployer', 'deploy.sh')
    log('info', '上传部署脚本…')
    await uploadTextFile(conn, readDeployScript(), scriptRemote)
    log('success', '部署脚本已就绪')

    // 查询当前线上版本（供历史记录与结果展示；docker=current 软链接，script=CURRENT 指针文件）
    const curCmd = mode === 'script'
      ? `cat ${quoteArg(ssh.remoteJoin(remoteHome, 'CURRENT'))} 2>/dev/null`
      : `readlink ${quoteArg(ssh.remoteJoin(remoteHome, 'current'))} 2>/dev/null`
    const cur = await ssh.exec(conn, `${curCmd} || true`)
    resultBox.oldVersion = cur.stdout.trim().split('/').pop() || ''
    record.oldVersion = resultBox.oldVersion
    if (resultBox.oldVersion) log('info', `线上当前版本: ${resultBox.oldVersion}`)

    // 脚本部署：线上已在运行同一发布包时立即终止——项目升级脚本会拒绝重复升级，
    // 且继续执行会在解压阶段删除并覆盖正在运行的 release 目录
    if (mode === 'script' && resultBox.oldVersion === releaseDirNameOf(pack.fileName)) {
      const msg = `线上已运行同一版本（${resultBox.oldVersion}），重复发布同一发布包无意义；请先重新打包生成新时间戳的发布包`
      log('error', msg)
      throw new Error(msg)
    }

    const zipRemote = ssh.remoteJoin(remoteHome, 'uploads', pack.fileName)
    await ssh.upload(conn, pack.zipPath, zipRemote, (done, total) => {
      publish('deploy:progress', { kind: 'upload', percent: total ? Math.round((done / total) * 100) : 0 })
    })
    log('success', '上传完成，校验文件完整性……')
    const sum = await ssh.exec(conn, `sha256sum ${quoteArg(zipRemote)} | awk '{print $1}'`)
    const remoteSha = (sum.stdout || '').trim()
    if (remoteSha !== pack.sha256) {
      throw new Error(`上传校验失败（本地 ${pack.sha256.slice(0, 8)} / 远端 ${remoteSha.slice(0, 8)}）`)
    }
    log('success', 'SHA256 校验通过')
    await prepareStartupSync()
    tracker.end('upload', 'success', t2)

    // ── 阶段 4~8：服务器端执行 deploy.sh ────────────
    if (isCanceled()) throw new Error('发布已取消')
    const withSudo = (args) => `${target.autoSudo && autoMode ? 'sudo -n ' : ''}bash ${quoteArg(scriptRemote)} ${args}`
    let res = await runRemoteScript(
      withSudo(buildDeployArgs(project, target, pack, ver.version).map(quoteArg).join(' ')),
      withSudo(`cancel --home ${quoteArg(remoteHome)}`))
    // 自动方案的构建失败可用真实错误修正一次；此时服务器尚未停止旧服务。
    if (autoMode && !resultBox.ok && !resultBox.canceled && !isCanceled() && tracker.state.build.status === 'running' && tracker.state.start.status === 'waiting' && tracker.state.datasync.status === 'waiting') {
      log('warn', '构建未通过，正在依据构建日志自动修复部署方案并重试一次…')
      const fixed = await automatic.prepare(project, target, {
        conn, uploadText: uploadTextFile, log, signal: controller.signal, releaseId: project.releaseId,
        previousRecipe: prepared.recipe, feedback: prepared.redact((res.stdout || '') + '\n' + (res.stderr || '')),
      })
      if (isCanceled()) throw new Error('发布已取消')
      operation.redact = fixed.redact
      prepared = fixed
      target.autoHealth = fixed.health
      target.autoDb = fixed.db
      projects.save(project)
      try { fs.unlinkSync(pack.zipPath) } catch { /* 临时包可能已清理 */ }
      tracker.begin('package')
      pack = await packager.buildPackage({ projectDir: project.localPath, appName: project.name, version: ver.version, files: [...fixed.files, ...(openclaw?.files || [])], includeBuild: true, safeRoot: true, exclude: fixed.exclude })
      tracker.end('package', 'success')
      tracker.begin('upload')
      const remote = ssh.remoteJoin(remoteHome, 'uploads', pack.fileName)
      await ssh.upload(conn, pack.zipPath, remote)
      const verify = await ssh.exec(conn, `sha256sum ${quoteArg(remote)} | awk '{print $1}'`)
      if (verify.stdout.trim() !== pack.sha256) throw new Error('修复后的发布包上传校验失败')
      await prepareStartupSync()
      tracker.end('upload', 'success')
      Object.assign(resultBox, { ok: false, message: '', rolledBack: false })
      const retryWithSudo = (args) => `${target.autoSudo ? 'sudo -n ' : ''}bash ${quoteArg(scriptRemote)} ${args}`
      res = await runRemoteScript(
        retryWithSudo(buildDeployArgs(project, target, pack, ver.version).map(quoteArg).join(' ')),
        retryWithSudo(`cancel --home ${quoteArg(remoteHome)}`))
    }

    await settleCancel()
    if (resultBox.ok && res.code === 0) {
      // 后续数据导入仍可能失败。标记服务器已经切换的版本，其他环境发布时也要保护它。
      record.deployed = !resultBox.rolledBack
      // 补齐脚本未显式标记的阶段（backup/health 可能仍处于 running，统一收尾）
      for (const s of ['backup', 'extract', 'build', 'start', 'health']) {
        const st = tracker.state[s] ? tracker.state[s].status : ''
        if (st === 'running') tracker.end(s, 'success')
        else if (st === 'waiting') {
          // 脚本模式：build（无 Docker 构建）与 backup（项目脚本自备份）显示跳过
          const skipped = s === 'health' || (mode === 'script' && (s === 'build' || s === 'backup'))
          tracker.end(s, skipped ? 'skipped' : 'success')
        }
      }
      if (openclaw && !resultBox.openclawSynced) throw new Error('服务器未确认 OpenClaw 同步完成，不能将本次发布视为成功')
      if (!openclaw) tracker.end('openclaw', 'skipped')
      log('success', `发布成功：${ver.version}`)
      // 成功后删除本地临时 zip（脚本形态的产物包保留）
      if (!pack.keepLocal) {
        try { fs.unlinkSync(pack.zipPath) } catch { /* 清理失败不影响结果 */ }
      }

      // 直接挂载的数据已在启动前同步；其余数据和应用导入在健康检查后执行。
      if (dataSyncCfg.enabled && !resultBox.rolledBack) {
        tracker.begin('datasync')
        const tds = Date.now()
        try {
          const destDir = ssh.remoteJoin(remoteHome, dataSyncCfg.remoteDir)
          if (pack.dataSyncScript) {
            if (!resultBox.dataSynced) throw new Error('服务器未确认启动前数据同步完成，请检查发布日志')
          } else {
            const dataFile = await uploadDataPackage()
            log('info', `解压覆盖到 ${dataSyncCfg.remoteDir} ……`)
            const dres = await ssh.exec(conn, buildDataSyncCommand(dataFile, destDir, remoteHome))
            if (dres.code !== 0 || !/__DATA_SYNC_OK__/.test(dres.stdout || '')) {
              throw new Error(`服务器执行数据同步失败（退出码 ${dres.code}）`)
            }
          }
          if (isCanceled()) throw new Error('发布已取消')
          // ── 同步后导入钩子：把数据写入应用（如调用应用导入接口） ──
          const di = getDataImport(projectId, target, target.id)
          if (di.mode === 'command' && di.command.trim()) {
            log('info', '执行数据导入命令……')
            const finalCmd = renderImportCommand(di.command, { dataDir: destDir, user: di.user, secret: di.secret })
            const ires = await ssh.exec(conn, finalCmd, (chunk) => {
              for (const line of String(chunk).split(/\r?\n/)) {
                if (line.trim()) log('info', `[导入] ${line.replace(/\s+$/, '')}`)
              }
            })
            if (ires.code !== 0) {
              throw new Error(`数据导入命令执行失败（退出码 ${ires.code}），详见日志`)
            }
            log('success', '数据导入完成')
          }
          tracker.end('datasync', 'success', tds)
          log('success', `数据同步完成 → ${dataSyncCfg.remoteDir}`)
        } catch (dsErr) {
          tracker.end('datasync', 'failed', tds)
          const msg = `数据同步失败: ${(dsErr && dsErr.message) || dsErr}`
          log('error', msg)
          log('warn', '代码已发布，数据同步或导入未完成；已写入数据不会自动撤回，请排查后重试')
          return finish('failed', msg)
        }
      } else {
        tracker.end('datasync', 'skipped')
      }
      // 全部发布步骤成功后才推进源项目版本与打标，避免失败/回滚留下已推进的版本号；
      // 标签固定到开始时采集的提交，不受写回版本产生的工作区改动影响。
      if (isCanceled()) {
        // 服务器没有拒绝取消，却报告发布完成：取消请求到达时它已经切换完了。按「取消不打标签」的约定记为已取消。
        log('warn', '取消请求到达时服务器已完成切换：新版本已在运行。本次记为已取消、不打标签，请查询线上版本确认')
        return finish('canceled', resultBox.buildTimedOut ? '构建超时后请求取消，但服务器已完成切换；本次记为已取消，请查询线上版本确认' : '用户取消')
      }
      if (!resultBox.rolledBack && !isCanceled()) {
        const backNote = syncBackAfterRelease(project, ver)
        if (backNote) log(backNote.startsWith('已将') ? 'success' : 'warn', backNote)
      }
      if (!resultBox.rolledBack && !isCanceled() && record.gitHead) {
        const tagName = releaseNotes.defaultTagName(record.version)
        const tagged = await releaseNotes.createTag(project.localPath, tagName, record.gitHead)
        if (tagged.ok) {
          record.gitTag = tagged.tag
          log('success', `发布标签已${tagged.existed ? '确认' : '创建'}：${tagged.tag}`)
        } else {
          record.gitTag = ''
          record.gitTagError = tagged.error
          log('warn', `部署已成功，但自动打标签失败：${tagged.error}`)
        }
      }
      return finish(resultBox.rolledBack ? 'rolled_back' : 'success', resultBox.message)
    }
    if (resultBox.canceled) {
      // 服务器在切换服务前停止了发布：运行中的版本没有被碰过，不涉及回滚
      if (tracker.state.datasync.status === 'waiting') tracker.end('datasync', 'skipped')
      for (const s of STAGES) {
        if (tracker.state[s.id].status === 'running') tracker.end(s.id, 'failed')
      }
      if (resultBox.buildTimedOut) {
        log('error', `${resultBox.message}（超过设定的 ${buildTimeoutMin} 分钟）`)
        return finish('failed', `镜像构建超过 ${buildTimeoutMin} 分钟仍未完成，已自动停止；运行中的版本不受影响`)
      }
      log('warn', resultBox.message)
      return finish('canceled', resultBox.message)
    }
    if (isCanceled()) {
      log('warn', '发布已取消')
      return finish('canceled', '用户取消')
    }
    if (tracker.state.datasync.status === 'waiting') tracker.end('datasync', 'skipped')
    for (const s of STAGES) {
      if (tracker.state[s.id].status === 'running') tracker.end(s.id, resultBox.rolledBack ? 'rollback' : 'failed')
    }
    log('error', resultBox.message || `部署脚本退出码 ${res.code}`)
    return finish(resultBox.rolledBack ? 'rolled_back' : 'failed', resultBox.message || '发布失败')
  } catch (err) {
    if (isCanceled()) {
      // 走到这里说明连接已断开（取消请求没送到，或服务器上已没有发布脚本在跑）：服务器上的收尾结果需要登录确认
      const msg = resultBox.buildTimedOut
        ? `镜像构建超过 ${buildTimeoutMin} 分钟仍未完成，已停止本次发布；运行中的版本不受影响`
        : '已取消并断开连接；服务器上的发布若已开始切换服务会自动回滚，否则直接停止，当前版本以服务器为准'
      log('warn', msg)
      return finish(resultBox.buildTimedOut ? 'failed' : 'canceled', msg)
    }
    const msg = (err && err.message) || String(err)
    log('error', `发布异常: ${msg}`)
    for (const s of STAGES) {
      if (tracker.state[s.id].status === 'running') tracker.end(s.id, 'failed')
    }
    return finish('failed', msg)
  } finally {
    progress.stop()
    // 清理本地残留 zip（失败场景；成功路径已在 finish 前删除；脚本形态产物包保留）
    try { if (pack && !pack.keepLocal && fs.existsSync(pack.zipPath)) fs.unlinkSync(pack.zipPath) } catch { /* noop */ }
    try { if (dataPack && fs.existsSync(dataPack.zipPath)) fs.unlinkSync(dataPack.zipPath) } catch { /* 临时数据包清理失败不改变发布结果 */ }
    try { workspace.removeBuildWorkspace(buildWorkspace) } catch (e) { log('warn', `构建工作区清理失败：${e.message}`) }
  }
}

module.exports = { run, runDeployment }
