/**
 * 部署配置解析 —— 从项目与环境配置得出「发什么、怎么发」：部署形态、版本、Compose 文件、
 * 脚本形态产物、健康检查与数据库备份参数、deploy.sh 参数、数据同步配置与导入钩子，
 * 以及连接服务器之前就能发现的本地问题（preCheckLocal / releaseContentProblems）。
 * 只读配置与本地文件，不连接服务器。
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const projects = require('./deploy-projects')
const automatic = require('./auto-deploy')
const moduleDataSync = require('./data-sync')
const outputCleanup = require('./output-cleanup')
const { detectVersion } = require('./version-detector')

/** 自动探测结果与用户配置分开保存；服务器复用不改变项目的发布策略。 */
function healthFor(project, target) {
  if (project.deployMode === 'auto' && target.health?.strategy !== 'manual') {
    return target.autoHealth || target.health || {}
  }
  return target.health || {}
}

/** 数据库归属与服务器连接分离；自动识别结果不会覆盖手动配置或关闭选择。 */
function databaseFor(project, target) {
  if (project.deployMode === 'auto') {
    if (target.db?.strategy === 'off') return { enabled: false }
    if (target.db?.strategy !== 'manual') return target.autoDb || { enabled: false }
  }
  return target.db || {}
}

/** 拼装 deploy.sh 参数（服务器目录结构方案 §8：home 下 releases/uploads/backups/shared/deployer） */
function buildDeployArgs(project, target, pack, version) {
  const d = project.deploy || {}
  // 数据库备份配置按环境存放：同一项目发布到测试/生产时用的是各自的库
  const db = databaseFor(project, target)
  const h = healthFor(project, target)
  const mode = deployModeOf(project)
  const args = [
    'deploy',
    '--mode', mode,
    '--app', project.name,
    '--home', target.remotePath,
    '--package', pack.fileName,
    '--sha256', pack.sha256,
    '--version', version,
  ]
  if (project.releaseId) args.push('--release-id', project.releaseId)
  if (pack.dataSyncScript) args.push('--data-sync-script', pack.dataSyncScript)
  if (target.openclaw?.enabled) args.push('--openclaw-sync')
  if (project.composeProjectName) args.push('--project-name', project.composeProjectName)
  if (mode === 'docker') {
    args.push('--compose', resolveCompose(project).file)
  } else {
    const sm = project.scriptMode || {}
    args.push('--upgrade-script', sm.upgradeScript || 'upgrade.sh')
    args.push(sm.bootstrapJava ? '--bootstrap-java' : '--no-bootstrap-java')
    args.push(sm.bootstrapPgdump ? '--bootstrap-pgdump' : '--no-bootstrap-pgdump')
  }
  args.push(d.backupCode ? '--backup-code' : '--no-backup-code')
  if (db.enabled) {
    args.push('--backup-db', '--db-type', db.type || 'postgres')
    if (db.service) args.push('--db-service', db.service)
    else args.push('--db-container', db.container || '', '--db-name', db.name || '', '--db-user', db.user || '')
  } else {
    args.push('--no-backup-db')
  }
  args.push(d.autoRollback ? '--auto-rollback' : '--no-auto-rollback')
  if (h.enabled && h.url) {
    args.push('--health-url', h.url, '--health-timeout', String(h.timeout || 90), '--health-interval', String(h.interval || 3))
  } else {
    args.push('--no-health')
  }
  args.push('--keep-releases', String(d.keepReleases ?? 10), '--keep-backups', String(d.keepBackups ?? 10))
  if (target.db?.keepBackups != null) args.push('--keep-db-backups', String(target.db.keepBackups))
  args.push(d.deleteUploadAfterSuccess ? '--delete-upload' : '--keep-upload')
  // 多环境项目留存原始发布包：环境同步据此把已验证的版本原样搬到其他环境
  if (keepsReleasePackage(project)) args.push('--keep-package')
  return args
}

function quoteArg(v) {
  // 单引号包裹，内部单引号转义，防止服务器端命令注入
  return `'${String(v).replace(/'/g, `'\\''`)}'`
}

/** 版本号安全字符（进入服务器端 releases/ 路径与 rm -rf，拒绝路径注入） */
function safeVersion(v) {
  return /^[\w][\w.+~-]*$/.test(String(v)) && String(v).length <= 64
}

/** 生成完整版本号：手动优先，否则自动检测 */
function resolveVersion(project) {
  if (project.version && project.version.strategy === 'manual' && project.version.manual) {
    const manual = String(project.version.manual).trim()
    if (!safeVersion(manual)) return { version: '', source: '' }
    return { version: manual, source: '手动输入' }
  }
  const det = detectVersion(project.localPath)
  if (det.version && safeVersion(det.version)) return det
  return { version: '', source: '' }
}

/** Compose 常见命名（Docker Compose V2 官方首选 compose.yaml） */
const COMPOSE_CANDIDATES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']

/**
 * 解析实际使用的 compose 文件（docker 形态）：
 * 配置的文件存在则原样使用；否则在项目根按常见命名自动回退（如项目用 compose.yaml）。
 * 返回 { file, fallback }；都不存在时返回配置值（由前置检查报错）。
 */
function resolveCompose(project) {
  if (project.deployMode === 'auto') return { file: automatic.COMPOSE, fallback: false }
  const configured = String(project.composeFile || 'docker-compose.yml').trim() || 'docker-compose.yml'
  const root = project.localPath
  if (!root || !fs.existsSync(root)) return { file: configured, fallback: false }
  if (fs.existsSync(path.join(root, configured))) return { file: configured, fallback: false }
  // 配置的是子目录路径（如 deploy/xxx.yml）时不做根目录回退，避免解析到错误文件
  if (configured.includes('/')) return { file: configured, fallback: false }
  const hit = COMPOSE_CANDIDATES.find((c) => c !== configured && fs.existsSync(path.join(root, c)))
  return hit ? { file: hit, fallback: true } : { file: configured, fallback: false }
}

/** 脚本部署支持的发布包扩展名（V2 tar.gz 优先） */
const ARTIFACT_EXTS = ['.tar.gz', '.tgz', '.zip']

/**
 * 解析脚本部署产物（script 形态）：在 artifactDir 中选「文件名含当前版本」的最新发布包。
 * 版本不匹配的旧包不自动选用——宁可失败也不发布过期产物。
 * 返回 { ok, fileName, filePath, sizeBytes } 或 { ok: false, problem }。
 */
function resolveArtifact(project, version) {
  const sm = project.scriptMode || {}
  const dir = path.resolve(project.localPath, sm.artifactDir || 'release')
  if (!fs.existsSync(dir)) return { ok: false, problem: `产物目录不存在: ${sm.artifactDir || 'release'}（请先执行项目打包）` }
  if (!fs.statSync(dir).isDirectory()) return { ok: false, problem: `产物目录不是文件夹: ${sm.artifactDir || 'release'}` }
  let files = []
  try {
    const visit = (folder, depth) => {
      for (const e of fs.readdirSync(folder, { withFileTypes: true })) {
        const fp = path.join(folder, e.name)
        if (e.isDirectory() && depth < 2) visit(fp, depth + 1)
        else if (e.isFile() && ARTIFACT_EXTS.some((ext) => e.name.toLowerCase().endsWith(ext))) files.push({ fileName: e.name, filePath: fp, mtime: fs.statSync(fp).mtimeMs })
      }
    }
    visit(dir, 0)
  } catch { /* 目录不可读，按空处理 */ }
  if (!files.length) return { ok: false, problem: `产物目录 ${sm.artifactDir || 'release'} 中没有发布包（支持 ${ARTIFACT_EXTS.join(' / ')}）` }
  const escaped = String(version || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const versionPattern = new RegExp(`(?:^|[-_])v?${escaped}(?=$|[-_]|\\.(?:tar\\.gz|tgz|zip)$)`)
  const matched = files.filter((f) => version && versionPattern.test(f.fileName)).sort((a, b) => b.mtime - a.mtime)
  if (!matched.length) {
    const newest = [...files].sort((a, b) => b.mtime - a.mtime)[0].fileName
    return { ok: false, problem: `产物目录中没有文件名含版本 ${version} 的发布包（最新为 ${newest}），请先重新打包` }
  }
  const best = matched[0]
  return { ok: true, fileName: best.fileName, filePath: best.filePath, sizeBytes: fs.statSync(best.filePath).size }
}

/** 文件 SHA256（流式读取，发布包可达数百 MB） */
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256')
    const s = fs.createReadStream(filePath)
    s.on('error', reject)
    s.on('data', (d) => h.update(d))
    s.on('end', () => resolve(h.digest('hex')))
  })
}

/** 发布包文件名对应的 release 目录名（去扩展名；包内顶层目录与文件同名的约定） */
function releaseDirNameOf(fileName) {
  return String(fileName).replace(/\.(tar\.gz|tgz|zip)$/i, '')
}

/** 项目部署形态（缺省 docker，向后兼容旧配置） */
function deployModeOf(project) {
  return project.deployMode === 'script' ? 'script' : 'docker'
}

/** 配置了两个及以上环境的项目发布后留存原始发布包（服务器 releases/.packages/），供环境同步原样搬运 */
function keepsReleasePackage(project) {
  return (Array.isArray(project.targets) ? project.targets : []).filter((t) => t && t.server && t.server.host).length >= 2
}

/** 发布前本地检查（方案 §23 的关键项；按部署形态分别校验） */
function preCheckLocal(project, target, version, autoMode = false) {
  const problems = []
  if (!project.name) problems.push('缺少项目名称')
  if (!project.localPath || !fs.existsSync(project.localPath)) problems.push(`本地项目目录不存在: ${project.localPath}`)
  else if (!autoMode && deployModeOf(project) === 'docker') {
    const rc = resolveCompose(project)
    if (!fs.existsSync(path.join(project.localPath, rc.file))) {
      problems.push(`Docker Compose 文件不存在: ${rc.file}（已尝试 ${COMPOSE_CANDIDATES.join(' / ')}），可在部署设置改用脚本部署形态`)
    }
  }
  if (!version) problems.push('未识别到版本号（可改用手动输入）')
  // 数据库备份参数缺失在客户端就拦截：否则要等发布到服务器备份阶段才失败
  const db = databaseFor(project, target)
  if (db.enabled) {
    if (!db.service && (!String(db.container || '').trim() || !String(db.name || '').trim())) {
      problems.push(`[${target.name}] 已启用「发布前备份数据库」但未配置数据库容器名或库名（部署设置 → 数据库备份中补全）`)
    }
  }
  const health = healthFor(project, target)
  if (health.enabled && project.deployMode === 'auto' && target.health?.strategy === 'manual') {
    if (!/^https?:\/\/[^\s]+$/i.test(String(health.url || '').trim())) {
      problems.push(`[${target.name}] 请填写本项目有效的 HTTP 健康检查地址，或使用自动识别/关闭 HTTP 检查`)
    }
  }
  const s = target.server || {}
  if (!s.host) problems.push(`[${target.name}] 未配置服务器地址`)
  if (!target.remotePath) problems.push(`[${target.name}] 未配置远程部署目录`)
  if (s.authType === 'key' && (!s.keyPath || !fs.existsSync(s.keyPath))) problems.push(`[${target.name}] SSH 私钥文件不存在: ${s.keyPath}`)
  return problems
}

/** 发布副本的凭证文件名（项目自有 prepare→deploy 发布链的契约） */
const RELEASE_EVIDENCE_FILE = 'release-evidence.json'

function readEvidence(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, RELEASE_EVIDENCE_FILE), 'utf8')) } catch { return null }
}

/**
 * 发现可用的发布副本（发布链 prepare 产出到 output/<发布目录>/source）：
 * 发布目录根已带匹配凭证（发布链 deploy.cjs 的调用形态）时无需查找；否则在
 * 临时输出和本机发布归档的 source 下取凭证版本等于发布版本的最新一份。返回 { dir, rel } 或 null。
 */
function findReleaseCopy(project, ver) {
  if (!ver.version || project.docker?.requireReleaseEvidence !== true) return null
  const root = project.localPath
  if (!root || !fs.existsSync(root)) return null
  const rootEvidence = readEvidence(root)
  if (rootEvidence && rootEvidence.version === ver.version) return null
  let best = null
  for (const folder of ['output', outputCleanup.RELEASE_ARCHIVE]) {
    const base = path.join(root, folder)
    let entries
    try {
      if (!fs.lstatSync(base).isDirectory()) continue
      entries = fs.readdirSync(base, { withFileTypes: true })
    } catch { continue }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = path.join(base, entry.name, 'source')
      const evidence = readEvidence(dir)
      if (!evidence || evidence.version !== ver.version) continue
      const stamp = String(evidence.preparedAt || '')
      if (!best || stamp > best.stamp) best = { dir, rel: `${folder}/${entry.name}/source`, stamp }
    }
  }
  return best ? { dir: best.dir, rel: best.rel } : null
}

/**
 * 发布内容门禁（docker 形态，check 阶段、连服务器之前执行）：
 * 上传内容自带的版本声明必须与发布版本一致，开启凭证校验的项目只允许
 * 上传发布链产出的发布副本，避免工作区快照带着陈旧版本号被打成「成功」发布。
 */
function releaseContentProblems(project, ver) {
  const problems = []
  if (!ver.version) return problems
  const root = project.localPath
  if (!root || !fs.existsSync(root)) return problems // 目录缺失由 preCheckLocal 先报错
  // 发布副本凭证：开启后发布目录根必须含 release-evidence.json 且版本一致，
  // 拒绝工作区目录直传（凭证问题放最前，作为此类项目的主指引）
  let evidenceBlocked = false
  if (project.docker?.requireReleaseEvidence) {
    const evidence = readEvidence(root)
    if (!evidence || evidence.version !== ver.version) {
      evidenceBlocked = true
      const found = evidence?.version ? `凭证版本为 ${evidence.version}` : '缺少可用的 release-evidence.json'
      problems.push(`已启用发布副本凭证校验：${found}，与发布版本 ${ver.version} 不符；请先运行项目发布链的 prepare 生成该版本的发布副本（output/<发布目录>/source），不要直接发布工作区目录`)
    }
  }
  // 手动版本与项目内版本声明错位：auto 策略的版本本就取自同一目录，天然一致。
  // 凭证项目已被拦下时不再叠加此检查——其版本由发布副本的凭证保证，
  // 此时提示「对齐项目版本文件」会诱导手改工作区（1.1.57 事故的成因）
  if (!evidenceBlocked && project.version?.strategy === 'manual') {
    const det = detectVersion(root)
    if (det.version && det.version !== ver.version) {
      problems.push(`项目版本声明为 ${det.version}（${det.source}），与发布版本 ${ver.version} 不一致；请先对齐项目版本文件，或改用自动识别版本`)
    }
  }
  return problems
}

/** 从项目取部署目标（targetId 省略时用第一个目标） */
function getTarget(project, targetId) {
  const targets = Array.isArray(project.targets) ? project.targets : []
  return targetId ? targets.find((t) => t.id === targetId) : targets.find((t) => t.id === project.productionTargetId) || targets[0]
}

/** 解析目标的数据同步配置（缺省关闭） */
function getDataSync(target) {
  const s = (target && target.dataSync) || {}
  return {
    enabled: s.enabled === true,
    localDir: String(s.localDir || 'data').trim(),
    remoteDir: String(s.remoteDir || 'shared/data').trim(),
  }
}

/**
 * 校验数据同步配置与本地数据目录。
 * 返回 { ok, sourceDir, problem }：ok=false 时 problem 为用户可读原因。
 */
function validateDataSync(project, dataSync) {
  return moduleDataSync.validateDataSync(project, dataSync)
}

/** 服务器端数据同步命令：建目录 → 解压覆盖 → 删包（单条命令，任一步失败整体失败） */
function buildDataSyncCommand(dataZipRemote, remoteDestDir, remoteHome) {
  return moduleDataSync.buildDataSyncCommand(dataZipRemote, remoteDestDir, remoteHome)
}

/** 解析目标的数据导入钩子配置（凭据经 getDataSyncCredentials 从原始数据解密，list() 脱敏版不含） */
function getDataImport(projectId, target, targetId) {
  const s = (target && target.dataSync) || {}
  return {
    mode: s.importMode === 'command' ? 'command' : 'none',
    command: String(s.importCommand || ''),
    user: String(s.importUser || ''),
    secret: projectId ? projects.getDataSyncCredentials(projectId, targetId) : '',
  }
}

/**
 * 展开导入命令占位符：{dataDir}=远端数据目录 {user}/{secret}=应用账号凭据。
 * 替换值按 POSIX 单引号规则转义，防止凭据/路径中的特殊字符破坏命令结构。
 */
function renderImportCommand(command, { dataDir, user, secret }) {
  const shQuote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`
  return String(command || '')
    .replaceAll('{dataDir}', shQuote(dataDir))
    .replaceAll('{user}', shQuote(user))
    .replaceAll('{secret}', shQuote(secret))
}

module.exports = {
  healthFor, databaseFor, buildDeployArgs, quoteArg, safeVersion, resolveVersion,
  COMPOSE_CANDIDATES, resolveCompose, ARTIFACT_EXTS, resolveArtifact, sha256File, releaseDirNameOf,
  deployModeOf, keepsReleasePackage, preCheckLocal, findReleaseCopy, releaseContentProblems, getTarget,
  getDataSync, validateDataSync, buildDataSyncCommand, getDataImport, renderImportCommand,
}
