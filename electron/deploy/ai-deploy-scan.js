/**
 * 本地项目静态体检（纯 Node，不依赖 AI，也不读取任何真实凭据文件内容）——
 * 技术栈、部署文件、版本来源、Compose 关键信息、数据目录候选、敏感文件、与当前配置不符的问题。
 * 同时提供体检与后续环节共用的项目内文件读取工具（路径不得经过链接、单文件读取上限），
 * 以及部署文件规则：部署文件清单、脚本契约必需文件、可生成文件的路径白名单。
 */
const fs = require('fs')
const path = require('path')
const { parse: parseYaml } = require('yaml')
const { detectVersion } = require('./version-detector')

/** 体检时单个文本文件的读取上限（Compose / 脚本内容） */
const MAX_TEXT_BYTES = 24 * 1024

/** 技术栈标记文件（存在即认为项目使用该技术栈） */const STACK_MARKERS = [
  ['package.json', 'node', 'Node.js'],
  ['pom.xml', 'java', 'Java / Maven'],
  ['build.gradle', 'java', 'Java / Gradle'],
  ['build.gradle.kts', 'java', 'Java / Gradle'],
  ['settings.gradle', 'java', 'Java / Gradle'],
  ['requirements.txt', 'python', 'Python'],
  ['pyproject.toml', 'python', 'Python'],
  ['manage.py', 'python', 'Django'],
  ['go.mod', 'go', 'Go'],
  ['Cargo.toml', 'rust', 'Rust'],
  ['pubspec.yaml', 'flutter', 'Flutter / Dart'],
  ['composer.json', 'php', 'PHP'],
  ['Gemfile', 'ruby', 'Ruby'],
  ['mix.exs', 'elixir', 'Elixir'],
  ['CMakeLists.txt', 'cpp', 'C / C++'],
]

/** Compose 常见命名（与 deploy-service 保持一致） */
const COMPOSE_CANDIDATES = [
  'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml',
  'deploy/docker-compose.yml', 'deploy/docker-compose.yaml', 'deploy/compose.yml', 'deploy/compose.yaml',
]

/** 部署文件清单一：存在即收录（用于判断项目「有没有部署方式」） */
const DEPLOY_FILE_SPECS = [
  { rel: 'Dockerfile', kind: 'docker', label: '镜像构建文件' },
  { rel: '.dockerignore', kind: 'docker', label: '构建上下文忽略规则' },
  { rel: '.deployignore', kind: 'package', label: '发布包忽略规则' },
  { rel: 'docker-compose.yml', kind: 'compose', label: 'Compose 编排' },
  { rel: 'docker-compose.yaml', kind: 'compose', label: 'Compose 编排' },
  { rel: 'compose.yml', kind: 'compose', label: 'Compose 编排' },
  { rel: 'compose.yaml', kind: 'compose', label: 'Compose 编排' },
  { rel: '.env.example', kind: 'env', label: '环境变量样例' },
  { rel: '.env.sample', kind: 'env', label: '环境变量样例' },
  { rel: '.env.template', kind: 'env', label: '环境变量样例' },
  { rel: 'package.sh', kind: 'release', label: '发布包构建脚本' },
  { rel: 'package.bat', kind: 'release', label: '发布包构建脚本' },
  { rel: 'release-common.sh', kind: 'release', label: '发布脚本公共库' },
  { rel: 'upgrade.sh', kind: 'release', label: '升级入口脚本' },
  { rel: 'start.sh', kind: 'release', label: '启动脚本' },
  { rel: 'stop.sh', kind: 'release', label: '停止脚本' },
  { rel: 'backup.sh', kind: 'release', label: '备份脚本' },
  { rel: 'restore.sh', kind: 'release', label: '恢复脚本' },
  { rel: 'VERSION', kind: 'version', label: '版本文件' },
]

/** 部署契约里「脚本部署」必须存在的文件（缺失即不满足部署条件） */
const SCRIPT_CONTRACT_REQUIRED = [
  { rel: 'upgrade.sh', why: '脚本部署要求发布包根目录提供升级脚本（部署工具以 INSTALL_ROOT=<安装根> 调用它）' },
  { rel: 'start.sh', why: '回滚依赖 start.sh 拉起旧版本' },
]

/** 数据目录候选名（相对项目根的运行时数据，通常是升级时必须保留的东西） */
const DATA_DIR_RE = /^(data|datasource|data_source|output|outputs|storage|upload|uploads|files|runtime|db|database|sqlite|logs?|backups?|secrets?|static|media)$/i

/** 发布产物目录候选（脚本部署的 artifactDir） */
const ARTIFACT_DIR_CANDIDATES = ['dist', 'release', 'releases', 'output', 'target', 'build/dist']
const ARTIFACT_EXTS = ['.tar.gz', '.tgz', '.zip']

/** 拒绝路径中的链接（含 junction 和悬空链接），避免读写跟随链接越界。 */
function resolveProjectFile(root, rel) {
  const base = fs.realpathSync(root)
  const abs = path.resolve(base, rel)
  const relative = path.relative(base, abs)
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('目标路径越出项目目录')
  }
  let current = base
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part)
    try {
      const st = fs.lstatSync(current)
      if (st.isSymbolicLink()) throw new Error('部署文件路径不得经过符号链接或 junction')
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  return abs
}

function readTextCapped(file, maxBytes = MAX_TEXT_BYTES) {
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) return ''
    const fd = fs.openSync(file, 'r')
    try {
      const len = Math.min(st.size, maxBytes)
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, 0)
      return buf.toString('utf8') + (st.size > len ? '\n…（内容已截断）' : '')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}

function listDirSafe(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

/** 目录规模（文件数 + 字节数）：带上限，避免在大目录上耗时过久 */
function dirStats(dir, limit = 4000) {
  let files = 0
  let bytes = 0
  const walk = (d) => {
    if (files >= limit) return
    for (const ent of listDirSafe(d)) {
      if (files >= limit) return
      if (ent.isSymbolicLink()) continue
      const abs = path.join(d, ent.name)
      if (ent.isDirectory()) {
        if (['node_modules', '.git', '__pycache__', '.venv', 'venv'].includes(ent.name)) continue
        walk(abs)
      } else if (ent.isFile()) {
        files += 1
        try { bytes += fs.statSync(abs).size } catch { /* 读不到大小则忽略 */ }
      }
    }
  }
  walk(dir)
  return { files, bytes }
}

/** 解析 Compose 文本的关键信息（轻量行解析：services / image / ports / 绑定挂载 / secrets / 变量） */
function parseCompose(text) {
  const services = []
  const images = []
  const ports = []
  const bindMounts = []
  const secretFiles = []
  const requiredEnv = new Set()
  // 服务级端口/镜像（健康检查要挑业务端口，不能把 postgres 的 5432/5434 当成应用地址）
  const servicePorts = {}
  const serviceImages = {}
  if (!text) return { services, images, ports, bindMounts, secretFiles, requiredEnv: [], servicePorts, serviceImages }
  let section = ''
  let curService = ''
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '')
    const secM = line.match(/^([a-zA-Z_][\w-]*):\s*$/)
    if (secM) {
      section = secM[1]
      curService = ''
      continue
    }
    // services 下的二级键即服务名
    if (section === 'services') {
      const svc = line.match(/^ {2}([a-zA-Z_][\w.-]*):\s*$/)
      if (svc) {
        services.push(svc[1])
        curService = svc[1]
        if (!servicePorts[curService]) servicePorts[curService] = []
      }
    } else curService = ''
    const img = line.match(/^\s+image:\s*["']?([^"'\s]+)/)
    if (img) {
      images.push(img[1])
      if (curService) serviceImages[curService] = img[1]
    }
    // 端口映射：- "127.0.0.1:8080:80" / - 8080:80
    const port = line.match(/^\s+-\s*["']?((?:[^"'\s:]+:)?\d+:\d+)["']?/)
    if (port) {
      ports.push(port[1])
      if (curService) servicePorts[curService].push(port[1])
    }
    // 绑定挂载：- ./runtime/x:/app/x  /  - ${VAR:-./x}:/app/x
    const bind = line.match(/^\s+-\s*["']?(\.[^"':\s]+):(\/[^"'\s:]+)/)
    if (bind) bindMounts.push({ host: bind[1], container: bind[2] })
    const bindVar = line.match(/^\s+-\s*["']?\$\{[^}]*:-(\.[^}]*)\}:(\/[^"'\s:]+)/)
    if (bindVar) bindMounts.push({ host: bindVar[1], container: bindVar[2] })
    const secFile = line.match(/^\s+file:\s*["']?([^"'\s]+)/)
    if (secFile) secretFiles.push(secFile[1])
    for (const m of line.matchAll(/(?<!\$)\$\{([A-Za-z_][A-Za-z0-9_]*)([^}]*)\}/g)) {
      if (!/^(?::-|-)/.test(m[2])) requiredEnv.add(m[1])
    }
  }
  let generatedEnv = [], healthPath = ''
  try {
    const metadata = parseYaml(text)?.['x-onedeploy']
    const allowed = ['DB_PASSWORD', 'POSTGRES_PASSWORD', 'MYSQL_PASSWORD', 'MYSQL_ROOT_PASSWORD', 'APP_ENCRYPTION_KEY', 'SESSION_SECRET', 'JWT_SECRET', 'WORKER_SERVICE_TOKEN']
    generatedEnv = (Array.isArray(metadata?.generatedEnv) ? metadata.generatedEnv : [])
      .filter((item) => item && allowed.includes(item.name) && ['hex', 'base64'].includes(item.kind)).map((item) => item.name)
    if (typeof metadata?.healthPath === 'string' && /^\/[\w/?.=&%-]*$/.test(metadata.healthPath)) healthPath = metadata.healthPath
  } catch { /* YAML 语法错误由生成校验或部署前检查解释 */ }
  return {
    services: [...new Set(services)],
    images: [...new Set(images)],
    ports: [...new Set(ports)],
    bindMounts,
    secretFiles: [...new Set(secretFiles)],
    requiredEnv: [...requiredEnv],
    servicePorts,
    serviceImages,
    generatedEnv,
    healthPath,
  }
}

/** 读取 env 样例文件，只取键名（不取值的具体内容，避免把真实凭据送进 AI） */
function parseEnvKeys(text) {
  const keys = []
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!m) continue
    const value = m[2].trim()
    keys.push({ key: m[1], placeholder: !value || /chang|xxx|your|示例|替换/i.test(value) })
  }
  return keys
}

/**
 * 本地项目体检。返回结构化报告（不依赖 AI，也不读取任何真实凭据文件内容）。
 */
function scanLocal(project, { skipContent } = {}) {
  const root = String((project && project.localPath) || '').trim()
  const report = {
    root,
    exists: false,
    entryCount: 0,
    entries: [],
    stack: [],
    deployFiles: { present: [], missing: [] },
    compose: { files: [] },
    releaseScripts: {},
    version: { version: '', source: '' },
    envExamples: [],
    dataCandidates: [],
    sensitive: [],
    artifactDirs: [],
    risks: [],
    fileContents: [],
  }
  if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    report.risks.push(`本地项目目录不存在：${root || '（未配置）'}`)
    return report
  }
  report.exists = true
  const rootEntries = listDirSafe(root)
  report.entryCount = rootEntries.length
  report.entries = rootEntries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort().slice(0, 80)

  let scannedDirs = 0
  const scanStack = (dir, prefix, depth) => {
    if (++scannedDirs > 2000) return
    if (prefix && skipContent?.(prefix.replace(/\/$/, ''))) return
    for (const [file, kind, label] of STACK_MARKERS) {
      if (fs.existsSync(path.join(dir, file))) report.stack.push({ file: prefix + file, kind, label })
    }
    if (depth >= 6) return
    for (const e of listDirSafe(dir)) {
      if (!e.isDirectory() || e.name.startsWith('.') || /^(node_modules|target|build|dist|vendor|venv|release|releases|tests|design|docs)$/i.test(e.name)) continue
      scanStack(path.join(dir, e.name), `${prefix}${e.name}/`, depth + 1)
    }
  }
  scanStack(root, '', 0)

  for (const spec of DEPLOY_FILE_SPECS) {
    if (fs.existsSync(path.join(root, spec.rel))) report.deployFiles.present.push(spec)
  }
  // 发布契约必需文件缺失时给出提示（脚本形态）
  const hasReleaseScript = report.deployFiles.present.some((f) => f.kind === 'release' && f.rel === 'upgrade.sh')
  if (hasReleaseScript) {
    for (const req of SCRIPT_CONTRACT_REQUIRED) {
      if (!fs.existsSync(path.join(root, req.rel))) report.deployFiles.missing.push({ path: req.rel, why: req.why })
    }
  }

  // Compose 文件：配置指定的优先看，其余按常见命名收录
  const composeSeen = new Set()
  const configured = String((project && project.composeFile) || '').trim()
  const composeList = [...new Set([configured, ...COMPOSE_CANDIDATES].filter(Boolean))]
  for (const rel of composeList) {
    if (skipContent?.(rel)) continue
    if (composeSeen.has(rel)) continue
    composeSeen.add(rel)
    let abs
    try { abs = resolveProjectFile(root, rel) } catch { report.risks.push(`跳过不安全的部署文件路径：${rel}`); continue }
    if (!fs.existsSync(abs)) continue
    const text = readTextCapped(abs)
    report.compose.files.push({ path: rel, ...parseCompose(text), bytes: text.length })
    report.fileContents.push({ path: rel, content: text })
  }

  // 发布相关脚本内容（供 AI 改写/生成时参考）
  for (const name of ['upgrade.sh', 'start.sh', 'stop.sh', 'package.sh', 'backup.sh', 'restore.sh', 'release-common.sh', 'Dockerfile', '.env.example']) {
    if (skipContent?.(name)) continue
    let abs
    try { abs = resolveProjectFile(root, name) } catch { report.risks.push(`跳过不安全的部署文件路径：${name}`); continue }
    if (!fs.existsSync(abs)) continue
    const text = readTextCapped(abs)
    if (name === '.env.example') {
      report.envExamples.push({ path: name, keys: parseEnvKeys(text) })
    } else if (!report.compose.files.some((c) => c.path === name)) {
      report.fileContents.push({ path: name, content: text })
    }
  }
  for (const f of report.deployFiles.present) {
    if (f.kind === 'release') report.releaseScripts[f.rel.replace(/\.(sh|bat)$/, '')] = f.rel
  }

  // 带内容排除的自动发布证据不需要版本值；旧版本探测会遍历子模块，不能越过排除范围。
  report.version = skipContent ? { version: '', source: '' } : detectVersion(root) || { version: '', source: '' }

  // 敏感文件（只报路径，不读内容）
  for (const rel of ['.env', 'secrets', '.secrets', 'id_rsa', 'secrets.env']) {
    if (fs.existsSync(path.join(root, rel))) report.sensitive.push(rel)
  }
  for (const ent of rootEntries) {
    if (/\.(pem|key|p12|jks)$/i.test(ent.name)) report.sensitive.push(ent.name)
  }

  // 数据目录候选：项目根一级 + runtime/* 二级（含 Compose 绑定挂载的宿主目录）
  const mountedHosts = new Set()
  for (const c of report.compose.files) {
    for (const b of c.bindMounts) mountedHosts.add(path.posix.normalize(b.host.replace(/^\.\//, '')))
  }
  const candidates = []
  const consider = (rel) => {
    const abs = path.join(root, rel)
    if (!fs.existsSync(abs)) return
    let st
    try { st = fs.statSync(abs) } catch { return }
    if (!st.isDirectory()) return
    const stats = dirStats(abs)
    candidates.push({
      path: rel,
      files: stats.files,
      sizeBytes: stats.bytes,
      mounted: mountedHosts.has(rel) || [...mountedHosts].some((h) => h.startsWith(`${rel}/`)),
      kind: 'dir',
    })
  }
  for (const ent of rootEntries) {
    if (ent.isDirectory() && DATA_DIR_RE.test(ent.name)) consider(ent.name)
  }
  const runtime = path.join(root, 'runtime')
  if (fs.existsSync(runtime)) {
    for (const ent of listDirSafe(runtime)) {
      if (ent.isDirectory()) {
        consider(`runtime/${ent.name}`)
        for (const sub of listDirSafe(path.join(runtime, ent.name))) {
          if (sub.isDirectory() && DATA_DIR_RE.test(sub.name)) consider(`runtime/${ent.name}/${sub.name}`)
        }
      }
    }
  }
  report.dataCandidates = candidates
    .sort((a, b) => b.sizeBytes - a.sizeBytes)
    .slice(0, 20)

  // 发布产物目录
  for (const dir of ARTIFACT_DIR_CANDIDATES) {
    const abs = path.join(root, dir)
    if (!fs.existsSync(abs)) continue
    let hits = []
    try {
      hits = fs.readdirSync(abs).filter((f) => ARTIFACT_EXTS.some((e) => f.toLowerCase().endsWith(e)))
    } catch { /* 不可读则忽略 */ }
    if (hits.length) report.artifactDirs.push({ path: dir, samples: hits.slice(-3) })
  }

  // 与当前配置不符的风险项（与 deploy-service 的发布前检查同口径，提前暴露）
  if (!report.version.version) report.risks.push('未识别到版本号（可改用手动版本）')
  if (report.compose.files.length && !report.deployFiles.present.some((f) => f.kind === 'compose')) {
    report.risks.push(`Compose 文件位于非标准路径：${report.compose.files[0].path}（部署配置需填写该路径）`)
  }
  if (!report.deployFiles.present.some((f) => f.kind === 'compose') && !report.deployFiles.present.some((f) => f.kind === 'release')) {
    report.risks.push('项目没有 Compose 编排，也没有发布脚本：需要先为其生成部署文件')
  }
  return report
}

/** 生成文件的路径白名单（只允许部署相关文件，防止 AI 覆盖业务代码） */
function assertWritablePath(relPath) {
  const rel = String(relPath || '').replace(/\\/g, '/').trim()
  if (!rel || rel.startsWith('/') || rel.includes('..') || /^[a-zA-Z]:/.test(rel)) {
    return { ok: false, error: `非法路径: ${relPath}` }
  }
  const base = path.posix.basename(rel)
  const dir = path.posix.dirname(rel)
  const inRoot = dir === '.'
  const inDeployDir = ['deploy', 'scripts', 'ops', 'migrations'].includes(dir.split('/')[0])
  if (/^(Dockerfile(?:\.[\w.-]+)?|\.dockerignore|\.deployignore|\.env\.example|\.env\.sample|VERSION|Makefile)$/.test(base)) return { ok: true, rel }
  if (/^(docker-compose|compose)[\w.-]*\.ya?ml$/i.test(base)) return { ok: true, rel }
  if (/\.sh$/.test(base) && (inRoot || inDeployDir)) return { ok: true, rel }
  if (/\.(conf|service|timer)$/.test(base) && inDeployDir) return { ok: true, rel }
  return { ok: false, error: `不在允许生成的部署文件白名单内: ${rel}` }
}

module.exports = {
  scanLocal, parseCompose, parseEnvKeys, resolveProjectFile, readTextCapped, assertWritablePath, SCRIPT_CONTRACT_REQUIRED,
}
