/**
 * 确定性结论（不依赖 AI）—— 已有部署识别（服务器上是不是已部署过同一服务、是手工部署还是本工具部署过）
 * 与启发式部署方案 buildHeuristicPlan：形态判定、产物目录、健康检查、数据库、数据同步候选。
 * AI 未配置或调用失败时，界面给出的就是这里的结论。
 */
const fs = require('fs')
const path = require('path')
const { parse: parseYaml } = require('yaml')
const { readTextCapped, resolveProjectFile, assertWritablePath, SCRIPT_CONTRACT_REQUIRED } = require('./ai-deploy-scan')

/** 基础设施镜像（数据库/中间件）：其宿主端口不是应用地址，健康检查必须排除 */
const INFRA_IMAGE_RE = /postgres|mysql|mariadb|redis|mongo|clickhouse|rabbitmq|kafka|minio|etcd|nacos|zookeeper|elasticsearch|influx|memcached|pgbouncer/i

/** 名称归一化：用于把容器名/卷名/Compose 项目名与项目名做包含匹配 */
function slugify(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** 旧版（非本工具）部署的典型文件，用来判断目录里躺着的是不是一个可运行的部署 */
const LEGACY_DEPLOY_MARKERS = [
  'compose.yaml', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml',
  '.env', '.git', 'runtime', 'data', 'output', 'dataSource', 'secrets', 'Dockerfile',
]

/**
 * 已有部署识别（确定性，不依赖 AI）——首次接入部署前必须回答的问题：
 *   服务器上是不是已经部署过同一个服务？是手工部署（legacy）还是本工具部署过（managed）？
 * 证据：deploy 目录内容、受管指针（CURRENT/current/releases）、`docker compose ls` 项目、
 *       同名容器、同名数据卷、Compose 声明的宿主端口是否已被占用。
 * 结论 kind：managed（本工具部署过）/ legacy（有部署但非本工具）/ content（目录有内容但看不出是部署）
 *            / empty（目录存在但为空）/ none（目录不存在）；remote 体检失败时为 unknown。
 */
function detectExistingDeployment(project, target, local, remote) {
  const slug = slugify(project.name)
  if (!remote || !remote.ok) {
    return { checked: false, kind: 'unknown', slug, error: (remote && remote.error) || '未执行服务器体检', evidence: [], containers: [], volumes: [], portConflicts: [], adopt: false, requiredSteps: [], risks: [] }
  }
  const managed = remote.managed || {}
  const entries = remote.pathEntries || []
  const legacyMarkers = entries.filter((e) => LEGACY_DEPLOY_MARKERS.includes(e))
  const containers = (remote.containers || []).filter((c) => slug && slugify(c.name).includes(slug))
  const volumes = (remote.volumes || []).filter((v) => slug && slugify(v).includes(slug))
  const composeProjects = (remote.composeProjects || []).filter((p) => slug && slugify(p.name).includes(slug))
  // Compose 声明的宿主端口：与服务器已在监听的端口求交集（同服务已占用端口 = 已有部署在跑）
  const composePorts = []
  for (const c of local.compose.files) {
    for (const p of c.ports) {
      const hp = hostPortOf(p)
      if (hp && !composePorts.includes(hp)) composePorts.push(hp)
    }
  }
  const listen = (remote.listenPorts || []).map((x) => String(x).split(':').pop())
  const portConflicts = composePorts.filter((p) => listen.includes(p)).map((p) => ({ port: p, listen: listen.filter((x) => x === p).length }))
  const runningContainers = containers.filter((c) => /^Up\b/i.test(c.status || ''))

  const evidence = []
  if (managed.current || (managed.releases || []).length) evidence.push(`部署目录存在本工具的版本指针（CURRENT=${managed.current || '—'}，历史版本 ${(managed.releases || []).length} 个）`)
  if (composeProjects.length) evidence.push(`docker compose 项目：${composeProjects.map((p) => `${p.name}（${p.status}，配置 ${p.configFiles}）`).join('；')}`)
  if (containers.length) evidence.push(`同名容器 ${containers.length} 个：${containers.slice(0, 5).map((c) => `${c.name}[${c.status}]`).join('、')}`)
  if (volumes.length) evidence.push(`同名数据卷 ${volumes.length} 个：${volumes.slice(0, 6).join('、')}（Compose 项目名不变即可复用，改名等于丢数据）`)
  if (legacyMarkers.length) evidence.push(`部署目录内已有部署文件：${legacyMarkers.join('、')}`)
  if (portConflicts.length) evidence.push(`Compose 声明的端口已被占用：${portConflicts.map((p) => `:${p.port}`).join('、')}`)

  let kind = 'none'
  if (managed.current || (managed.releases || []).length) kind = 'managed'
  else if (composeProjects.length || runningContainers.length || (remote.pathExists && legacyMarkers.length)) kind = 'legacy'
  else if (remote.pathExists && entries.length) kind = 'content'
  else if (remote.pathExists) kind = 'empty'

  // 需要跨版本保留的数据：Compose 挂载的宿主目录 + 服务器上已存在的同名共享目录
  const sharedGuess = []
  for (const c of local.compose.files) {
    for (const b of c.bindMounts) {
      const hostRel = path.posix.normalize(String(b.host).replace(/^\.\//, ''))
      if (hostRel.startsWith('..') || path.posix.isAbsolute(hostRel)) continue
      sharedGuess.push({ localDir: hostRel, containerPath: b.container, sharedDir: `shared/${path.posix.basename(hostRel)}` })
    }
  }

  const requiredSteps = []
  const risks = []
  if (kind === 'legacy' || kind === 'content') {
    requiredSteps.push('首次接管前做一次完整备份：部署目录打包 + 数据库导出（PostgreSQL/ClickHouse）')
    requiredSteps.push('把可变数据（运行配置 .env、数据目录）迁移到 <安装根>/shared 下，发布版本目录只放不可变内容')
    requiredSteps.push('停止旧容器（docker compose down，保留具名卷）后清空部署目录里的旧文件，再执行首次发布')
    if (volumes.length) requiredSteps.push(`发布时 Compose 项目名必须保持为「${slug}」或原项目名，确保继续挂载已有数据卷 ${volumes.slice(0, 3).join('、')}`)
    if (runningContainers.length) requiredSteps.push('发布窗口内旧服务会短暂停机：确认可接受停机后再执行')
    risks.push('服务器上已有运行中的实例：首次接入是「接管」而非全新部署，必须按上面的步骤迁移，否则数据（卷/配置/上传文件）会丢')
    if (portConflicts.length) risks.push(`端口 ${portConflicts.map((p) => `:${p.port}`).join('、')} 已被占用的实例占用；旧实例未停止时新实例无法启动，发布脚本会失败并回滚`)
  }
  if (kind === 'managed') {
    requiredSteps.push('已有本工具的受管部署：直接发布新版本即可，工具会自动备份旧版本并保留 shared 目录')
    risks.push(`该目标已被本工具接管（当前版本 ${managed.current || '未知'}）：确认本次要发布到同一环境，避免误覆盖`)
  }
  if (kind === 'none') requiredSteps.push('服务器部署目录不存在：首次发布将自动创建目录结构，无需额外迁移')

  return {
    checked: true,
    kind,
    slug,
    evidence,
    dirExists: !!remote.pathExists,
    dirEntries: entries.slice(0, 20),
    legacyMarkers,
    composeProjects,
    containers: containers.slice(0, 10),
    runningContainers: runningContainers.length,
    volumes,
    composePorts,
    portConflicts,
    dataToPreserve: sharedGuess,
    adopt: kind === 'legacy' || kind === 'content' || kind === 'managed',
    requiredSteps,
    risks,
  }
}

/** 从 Compose 端口映射中取「宿主端口」（"127.0.0.1:8080:80" → 8080） */
function hostPortOf(mapping) {
  const parts = String(mapping).replace(/["'?]/g, '').split(':')
  if (parts.length >= 2) {
    const p = parts[parts.length - 2]
    return /^\d+$/.test(p) ? p : ''
  }
  return ''
}

/**
 * 选业务服务的宿主端口（健康检查用）。数据库/中间件服务的端口不是应用地址——
 * 取到 postgres 的 5434 会让健康检查必然失败并触发回滚，因此这类服务必须排除；
 * 服务级信息解析不到时（非标准写法）才回落到全部端口。
 */
function businessHostPort(compose) {
  const svcPorts = compose.servicePorts || {}
  const svcImages = compose.serviceImages || {}
  const names = Object.keys(svcPorts)
  if (names.length) {
    const biz = names.filter((n) => !INFRA_IMAGE_RE.test(svcImages[n] || '')
      && !/^(db|database|postgres|mysql|mariadb|redis|mongo)/i.test(n))
    for (const n of biz) {
      const p = (svcPorts[n] || []).map(hostPortOf).find(Boolean)
      if (p) return p
    }
    // 有服务级信息但业务服务没有宿主端口：不启用 HTTP 检查（绝不退回数据库端口）
    return ''
  }
  return (compose.ports || []).map(hostPortOf).find(Boolean) || ''
}

/**
 * 启发式方案（AI 不可用时的保底结论，也作为 AI 输出的校验基线）。
 */
function buildHeuristicPlan(project, target, local, remote) {
  const hasCompose = local.compose.files.length > 0
  const hasDockerfile = local.deployFiles.present.some((f) => f.rel === 'Dockerfile')
  const hasRelease = local.deployFiles.present.some((f) => f.kind === 'release')
  const composeMain = local.compose.files[0] || null
  const composePath = (composeMain && composeMain.path) || project.composeFile || 'docker-compose.yml'
  const requiredEnv = (composeMain?.requiredEnv || []).filter((name) => project.deployMode !== 'auto'
    || (!name.startsWith('ONEDEPLOY_') && !(composeMain.generatedEnv || []).includes(name)))
  const bindMountCount = composeMain ? composeMain.bindMounts.length : 0
  const hasNamedVolumes = (() => {
    if (!composeMain) return false
    return /^\s{2}\w[\w-]*:\s*$/m.test(readNamedVolumesText(local, composeMain.path))
  })()

  // 判定部署形态：项目自带发布脚本（发布包 + upgrade.sh）优先按脚本部署；
  // 只有 Compose 时按 Docker 编排——但如果 Compose 依赖 MUST-HAVE 变量且把运行时数据挂在
  // 项目目录里（版本目录整体替换会丢数据），脚本部署更安全
  let deployMode = 'docker'
  const reasons = []
  if (hasRelease && local.releaseScripts.upgrade) {
    deployMode = 'script'
    reasons.push('项目自带发布包构建与升级脚本，按其自身发布约定部署')
  }
  if (!hasRelease && hasCompose && (bindMountCount > 0 || hasNamedVolumes)) {
    deployMode = 'docker'
    reasons.push('项目提供 Compose 编排，按 Docker 形态部署')
  }
  if (!hasCompose && !hasRelease) {
    deployMode = project.deployMode === 'script' ? 'script' : 'docker'
    reasons.push(deployMode === 'script'
      ? '项目已选择脚本部署：需要生成符合发布契约的脚本'
      : '项目没有既有发布方式：优先生成 Compose 与容器构建文件，在服务器完成构建')
  }

  // 健康检查：取 Compose 里业务服务的宿主端口，探测 127.0.0.1
  const port = composeMain ? businessHostPort(composeMain) : ''
  const health = port
    ? { enabled: true, url: `http://127.0.0.1:${port}${composeMain.healthPath || '/'}`, timeout: 180, interval: 5 }
    : { enabled: false, url: '', timeout: 90, interval: 3 }

  // 数据库：Compose 中 postgres/mysql 服务 + 容器名（由远端同名容器推断）
  let db = { enabled: false, type: 'postgres', container: '', name: '', user: '' }
  const dbImage = composeMain ? composeMain.images.find((i) => /postgres|mysql|mariadb/i.test(i)) : ''
  if (dbImage) {
    const type = /mysql|mariadb/i.test(dbImage) ? 'mysql' : 'postgres'
    const envGuess = guessDbFromEnv(project, local)
    // 容器名优先取「与本项目同名」的数据库容器：服务器上往往同时跑着多个 postgres，
    // 按镜像取第一个会挑错实例（如把 printer-pim-postgres 当成本项目的库）
    const slug = String(project.name || '').toLowerCase().replace(/[^a-z0-9]/g, '')
    const dbRe = new RegExp(type === 'postgres' ? 'postgres' : 'mysql|mariadb', 'i')
    const cands = (remote && remote.containers ? remote.containers : [])
      .filter((c) => dbRe.test(c.image || '') || dbRe.test(c.name || ''))
    const scored = cands.map((c) => {
      const name = String(c.name || '').toLowerCase().replace(/[^a-z0-9]/g, '')
      let score = 0
      if (slug && name.includes(slug)) score += 10
      if (/^U/.test(c.status || '')) score += 3
      if (/healthy/.test(c.status || '')) score += 2
      return { c, score }
    }).sort((a, b) => b.score - a.score)
    const best = scored.length ? scored[0].c : null
    db = {
      enabled: true,
      type,
      container: (best && best.name) || envGuess.container || '',
      name: envGuess.name || '',
      user: envGuess.user || '',
    }
  }

  // 数据同步：要区分两件常被混为一谈的事——
  //   ① 跨版本共享（share）：Compose 把运行时数据挂在项目目录下，版本目录整体替换会丢，
  //      必须迁到 <安装根>/shared 并让 Compose 指向它（属于部署文件/布局问题，不是"同步"）；
  //   ② 本地推送（upload）：本地目录里有服务器自己不会产生的数据（初始数据、种子文件），
  //      才需要用工具的数据同步在发布后推上去。
  // 只有 ② 才把 dataSync.needed 置真；① 通过 shared 目录与 compose 覆盖文件解决。
  const dataItems = []
  for (const b of (composeMain && composeMain.bindMounts) || []) {
    const hostRel = path.posix.normalize(String(b.host).replace(/^\.\//, ''))
    if (hostRel.startsWith('..') || path.posix.isAbsolute(hostRel)) continue
    const hit = local.dataCandidates.find((d) => d.path === hostRel) || { path: hostRel, files: 0, sizeBytes: 0 }
    const base = path.posix.basename(hostRel)
    dataItems.push({
      localDir: hostRel,
      remoteDir: `shared/${base}`,
      mountedTo: b.container,
      files: hit.files,
      sizeBytes: hit.sizeBytes,
      kind: 'share',
    })
  }
  for (const d of local.dataCandidates) {
    if (dataItems.some((x) => x.localDir === d.path)) continue
    if (!/^(data|datasource|output|uploads?|files|storage)$/i.test(path.posix.basename(d.path))) continue
    // 未被 Compose 挂载、但本地有文件的目录：可能是需要推给服务器的初始数据（由 AI 复核）
    dataItems.push({
      localDir: d.path,
      remoteDir: `shared/${path.posix.basename(d.path)}`,
      mountedTo: '',
      files: d.files,
      sizeBytes: d.sizeBytes,
      kind: d.files > 0 ? 'upload?' : 'share',
    })
  }
  const uploadItems = dataItems.filter((x) => x.kind === 'upload?')

  const missingFiles = []
  if (deployMode === 'docker' && !hasCompose) {
    missingFiles.push({ path: composePath, why: 'Docker 形态部署需要 Compose 编排文件' })
  }
  if (deployMode === 'docker' && !hasDockerfile) {
    missingFiles.push({ path: 'Dockerfile', why: 'Compose 里 build 型服务需要 Dockerfile' })
  }
  if (deployMode === 'script') {
    for (const req of SCRIPT_CONTRACT_REQUIRED) {
      if (!fs.existsSync(path.join(local.root, req.rel))) missingFiles.push({ path: req.rel, why: req.why })
    }
    if (!(project.scriptMode && project.scriptMode.packageCommand) && !local.releaseScripts.package) {
      missingFiles.push({ path: 'package.sh', why: '脚本部署需要能产出「单一顶层目录」的发布包（tar.gz/zip），否则每次发布都要人工打包' })
    }
  }
  if (!local.envExamples.length && requiredEnv.length) {
    missingFiles.push({ path: '.env.example', why: 'Compose 依赖环境变量（如数据库密码），需要提供样例文件说明必填项' })
  }

  const prerequisites = []
  if (requiredEnv.length) {
    prerequisites.push({
      item: `运行配置 ${requiredEnv.join(' / ')}`,
      why: 'Compose 启动时必须有这些变量，缺失会直接拒绝启动',
      how: '首次部署前在服务器共享目录准备 .env（可从 .env.example 复制并生成随机密码）',
    })
  }
  if (composeMain && composeMain.secretFiles.length) {
    prerequisites.push({
      item: `Docker secret 文件：${composeMain.secretFiles.join(' / ')}`,
      why: 'secret 文件是宿主机路径，缺失时 Compose 会报错',
      how: '首次部署前生成随机 Token 文件（如 openssl rand -hex 32）',
    })
  }

  const notes = []
  if (remote && remote.ok && !remote.pathExists && local.root) {
    notes.push(`服务器部署目录尚不存在（${remote.path || '未配置'}），首次部署将自动创建`)
  }
  if (remote && remote.ok && remote.pathExists && remote.pathEntries.length) {
    notes.push(`服务器部署目录已有内容（含 ${remote.pathEntries.slice(0, 5).join('、')} 等）：首次接管需确认数据迁移方式`)
  }

  // 部署文件待办清单（确定性）：缺文件 / 已有脚本与本工具契约冲突时给出可生成的行
  const fileRows = []
  const addRow = (rel, action, purpose) => {
    if (fileRows.some((r) => r.path === rel)) return
    fileRows.push({ path: rel, action, purpose, content: '', exists: fs.existsSync(path.join(local.root, rel)) })
  }
  if (deployMode === 'script') {
    const upName = local.releaseScripts.upgrade
    if (upName) {
      const upText = readTextCapped(path.join(local.root, upName))
      // 契约要求 upgrade.sh 从 INSTALL_ROOT 环境变量取安装根（部署工具以该变量传入且不传参数）：
      // 只认 --install-root 参数或带项目前缀的变量（如 SHOPMETRICS_INSTALL_ROOT）的脚本必须改写
      if (upText && !/\$\{?INSTALL_ROOT\b/.test(upText)) {
        addRow(upName, 'update', '升级脚本未从 INSTALL_ROOT 环境变量读取安装根（部署工具以该变量传入且不传参数），需改写以适配部署契约')
      }
    } else {
      addRow('upgrade.sh', 'create', '脚本部署契约要求的升级入口（以 INSTALL_ROOT 定位安装根并启动新版本）')
    }
    if (!local.releaseScripts.start) addRow('start.sh', 'create', '回滚依赖的启动脚本（升级失败时用它拉起旧版本）')
    if (!local.releaseScripts.stop) addRow('stop.sh', 'create', '停止脚本（发布与回滚都会调用）')
    if (!local.releaseScripts.package) addRow('package.sh', 'create', '构建发布包（单一顶层目录、文件名含版本号，供部署工具上传）')
  }
  if (deployMode === 'docker') {
    if (!hasCompose) addRow(composePath, 'create', 'Docker 形态部署需要的 Compose 编排文件')
    if (!hasDockerfile) addRow('Dockerfile', 'create', 'Compose 中 build 型服务的镜像构建文件')
  }
  if (!local.envExamples.length && requiredEnv.length) {
    addRow('.env.example', 'create', `Compose 依赖 ${requiredEnv.length} 个外部变量，需样例文件说明必填项`)
  }

  // 已有部署识别（「服务器是否已经部署过同一个服务」）——首次部署是否具备条件的核心一项
  const existing = detectExistingDeployment(project, target, local, remote)

  const plan = {
    source: 'heuristic',
    checks: { root: local.root, localExists: local.exists, detectedVersion: local.version.version,
      serverConfigured: !!(target && target.server && target.server.host), remotePathConfigured: !!(target && target.remotePath),
      remoteOk: !!(remote && remote.ok), tools: (remote && remote.tools) || {} },
    summary: deployMode === 'script'
      ? '按项目自带发布脚本（发布包 + upgrade.sh）部署'
      : '按 Compose 编排部署',
    deployMode,
    executionMode: deployMode === 'docker' && project.deployMode === 'auto' ? 'auto' : deployMode,
    deployModeReason: reasons.join('；') || '按项目已有文件推断',
    composeFile: deployMode === 'docker'
      ? composePath
      : (project.composeFile || 'docker-compose.yml'),
    scriptMode: {
      artifactDir: (local.artifactDirs[0] && local.artifactDirs[0].path) || (project.scriptMode && project.scriptMode.artifactDir) || 'release',
      upgradeScript: local.releaseScripts.upgrade || 'upgrade.sh',
      packageCommand: (project.scriptMode && project.scriptMode.packageCommand)
        || (local.releaseScripts.package ? `bash ${local.releaseScripts.package}` : ''),
      bootstrapJava: !!(project.scriptMode && project.scriptMode.bootstrapJava),
      bootstrapPgdump: local.stack.some((s) => s.kind === 'java') || !!(project.scriptMode && project.scriptMode.bootstrapPgdump),
      autoBumpVersion: true,
      autoReleaseNotes: true,
    },
    version: local.version.version
      ? { strategy: 'auto', manual: '' }
      : { strategy: 'manual', manual: (project.version && project.version.manual) || '' },
    remotePath: target.remotePath || '',
    health,
    db,
    dataSync: {
      needed: uploadItems.length > 0,
      mode: uploadItems.length > 0 ? 'upload' : 'share',
      reason: dataItems.length
        ? (uploadItems.length
          ? `Compose 把运行时数据挂在项目目录（${dataItems.filter((d) => d.kind === 'share').map((d) => d.localDir).join('、') || '无'}），需迁到 <安装根>/shared 跨版本共享；另有本地目录 ${uploadItems.map((d) => d.localDir).join('、')} 需要推送到服务器`
          : `Compose 把运行时数据挂在项目目录（${dataItems.map((d) => d.localDir).join('、')}），必须迁到 <安装根>/shared 并让 Compose 指向它（跨版本共享），不需要把本地数据推送到服务器`)
        : '未发现需要从本地同步到服务器的数据目录',
      sharedDirs: dataItems.filter((d) => d.kind === 'share').map((d) => d.localDir),
      items: dataItems,
      importMode: 'none',
      importCommand: '',
    },
    missingFiles,
    prerequisites,
    risks: [...local.risks, ...(remote && !remote.ok ? [`服务器体检未完成：${remote.error}`] : []), ...existing.risks],
    notes,
    existing,
    migrationPlan: existing.requiredSteps,
    blockers: [],
    readyToDeploy: false,
    fileRequests: fileRows,
    files: fileRows.map((r) => ({ ...r })),
  }
  refreshReadiness(plan)
  // 已有编排的构建入口可能位于子模块，也可能全部使用现成镜像。
  if (deployMode === 'docker' && hasCompose) {
    plan.files = plan.files.filter((row) => row.path !== 'Dockerfile' || plan.missingFiles.some((item) => item.path === row.path))
    for (const item of plan.missingFiles) {
      if (assertWritablePath(item.path).ok && !plan.files.some((row) => row.path === item.path)) {
        plan.files.push({ path: item.path, action: 'create', purpose: item.why, content: '', exists: false })
      }
    }
  }
  return plan
}

/** 基于本地证据和最终形态重算；AI 只能补充缺项，不能清除确定性检查。 */
function refreshReadiness(plan, extraMissing = []) {
  const checks = plan.checks
  if (!checks) return
  const missing = []
  const requireFile = (rel, why) => {
    try {
      if (fs.statSync(resolveProjectFile(checks.root, rel)).isFile()) return
    } catch { /* 不存在或不安全均视为未就绪 */ }
    missing.push({ path: rel, why })
  }
  if (plan.deployMode === 'script') {
    requireFile(plan.scriptMode.upgradeScript || 'upgrade.sh', '脚本部署需要升级入口')
    requireFile('start.sh', '回滚需要启动脚本')
    if (!plan.scriptMode.packageCommand) requireFile('package.sh', '需要发布包构建脚本或打包命令')
  } else {
    requireFile(plan.composeFile, 'Docker 部署需要 Compose 编排')
    // 仅 build 型服务需要 Dockerfile；镜像型编排不应被误报。
    try {
      const composePath = resolveProjectFile(checks.root, plan.composeFile)
      const compose = parseYaml(readTextCapped(composePath))
      for (const service of Object.values(compose?.services || {})) {
        const build = service && service.build
        if (!build || build.dockerfile_inline) continue
        const context = (typeof build === 'string' ? build : build.context) || '.'
        if (/^[a-z][a-z\d+.-]*:\/\//i.test(context) || context.startsWith('git@')) continue
        const dockerfile = (typeof build === 'object' && build.dockerfile) || 'Dockerfile'
        requireFile(path.posix.join(path.posix.dirname(plan.composeFile), context, dockerfile), 'Compose 的 build 服务需要镜像构建文件')
      }
    } catch { missing.push({ path: plan.composeFile, why: 'Compose 内容不可解析或路径不安全' }) }
  }
  plan.missingFiles = [...new Map([...missing, ...extraMissing].map((m) => [m.path, m])).values()]
  const blockers = plan.missingFiles.map((m) => `缺少部署文件：${m.path}（${m.why}）`)
  if (!checks.localExists) blockers.push('本地项目目录不存在或不可读')
  const version = String(plan.version.strategy === 'manual' ? plan.version.manual : checks.detectedVersion || '').trim()
  if (!/^[\w][\w.+~-]*$/.test(version) || version.length > 64) blockers.push('未识别到有效版本号：请填写手动版本或补齐项目版本文件')
  if (!checks.serverConfigured) blockers.push('未配置服务器地址')
  if (!checks.remotePathConfigured) blockers.push('未配置远程部署目录')
  if (!checks.remoteOk) blockers.push('服务器体检未完成，尚不能确认部署条件')
  if (plan.deployMode === 'docker' && checks.remoteOk) {
    for (const tool of ['docker', 'compose', 'unzip', 'tar', 'sha256sum']) {
      if (checks.tools[tool] === false) blockers.push(`服务器缺少部署工具：${tool}`)
    }
  }
  if (plan.existing?.kind !== 'managed') {
    for (const p of plan.prerequisites || []) blockers.push(`缺少首次部署前置条件：${p.item}`)
  }
  if (plan.existing?.checked && ['legacy', 'content'].includes(plan.existing.kind)) blockers.push('服务器上已存在旧部署：需先完成接管步骤')
  plan.blockers = [...new Set(blockers)]
  plan.readyToDeploy = plan.blockers.length === 0
}

/** 从项目 .env.example / Compose 文本里猜数据库名与用户（仅用于启发式默认值） */
function guessDbFromEnv(project, local) {
  const text = [
    ...(local.fileContents || []).filter((f) => /(^|\/)\.env|compose/i.test(f.path)).map((f) => f.content),
  ].join('\n')
  const pick = (re) => { const m = text.match(re); return m ? String(m[1]).trim() : '' }
  return {
    name: pick(/POSTGRES_DB\s*[:=]\s*\$?\{?([\w-]+)/i) || pick(/MYSQL_DATABASE\s*[:=]\s*\$?\{?([\w-]+)/i) || (project && project.name ? String(project.name).toLowerCase().replace(/[^\w-]/g, '') : ''),
    user: pick(/POSTGRES_USER\s*[:=]\s*\$?\{?([\w-]+)/i) || pick(/MYSQL_USER\s*[:=]\s*\$?\{?([\w-]+)/i) || 'postgres',
  }
}

/** Compose 文本中是否存在具名卷段（用于启发式判断数据是否在卷里） */
function readNamedVolumesText(local, composePath) {
  const f = (local.fileContents || []).find((x) => x.path === composePath)
  if (!f) return ''
  const idx = f.content.search(/^volumes:\s*$/m)
  return idx < 0 ? '' : f.content.slice(idx)
}

module.exports = { detectExistingDeployment, buildHeuristicPlan, refreshReadiness }
