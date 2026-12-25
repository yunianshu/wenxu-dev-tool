/**
 * 环境同步预检 —— 只读、不改服务器：校验源/目标环境，读两侧当前版本与可搬运来源
 * （留存的原始发布包优先，否则重新打包版本目录），核对目标服务器必须预先具备的外部网络与宿主机目录，
 * 比对两侧应用密钥。执行流程在 promote.js，数据同步在 promote-database.js。
 */
const path = require('path')
const { parse: parseYaml } = require('yaml')
const ssh = require('./ssh-service')
const { COMPOSE_CANDIDATES, quoteArg } = require('./deploy-config')

// ═════════════════════════ 环境同步（测试 → 正式） ═════════════════════════
// 把源环境正在运行的版本原样发布到目标环境，可选把源环境的 PostgreSQL 数据灌入目标环境。
// 版本来源优先是服务器留存的原始发布包（发布时的上传包，与已验证的内容逐字节一致）；
// 旧版本没有留存包时回退为重新打包版本目录，并剔除环境专属文件与运行期文件。
// 首次发布在应用启动前灌库，已有版本则在版本切换后同步数据。

/** 版本目录名会进入服务器路径与命令，只放行安全字符 */
function safeReleaseName(name) {
  return /^[\w][\w.+~-]*$/.test(String(name)) && String(name).length <= 128
}

function normalizeHome(target) {
  const home = String((target && target.remotePath) || '').trim()
  return home ? path.posix.normalize(home).replace(/\/+$/, '') : ''
}

function sameSshHost(a, b) {
  const { host, port } = a.server || {}
  const other = b.server || {}
  const hostname = (value) => String(value || '').trim().toLowerCase()
  return !!hostname(host) && hostname(host) === hostname(other.host) && (Number(port) || 22) === (Number(other.port) || 22)
}

/** 两个目标是否同一台服务器（同主机、端口、账号即同一 SSH 连接端点） */
function sameEndpoint(a, b) {
  return sameSshHost(a, b) && String(a.server.username || '').trim() === String(b.server.username || '').trim()
}

/** 校验源环境与目标环境，返回两个目标与阻塞项（不连接服务器） */
function promoteEnvironments(project, sourceTargetId, destTargetId) {
  const targets = Array.isArray(project.targets) ? project.targets : []
  const source = targets.find((t) => t && t.id === sourceTargetId)
  const dest = targets.find((t) => t && t.id === destTargetId)
  if (!source || !dest) throw new Error('部署环境不存在，请重新选择')
  if (source.id === dest.id) throw new Error('源环境与目标环境不能相同')
  const problems = []
  for (const [label, target] of [['源环境', source], ['目标环境', dest]]) {
    if (!(target.server && target.server.host)) problems.push(`${label}「${target.name}」未配置服务器`)
    if (!String(target.remotePath || '').trim()) problems.push(`${label}「${target.name}」未配置部署目录`)
  }
  if (sameSshHost(source, dest) && normalizeHome(source) === normalizeHome(dest)) {
    problems.push('源环境与目标环境是同一个部署目录')
  }
  // deployModeOf() 会把 auto 归并为 docker，这里必须看原始值
  if (project.deployMode !== 'docker' && project.deployMode !== 'script') {
    problems.push('自动发布形态的版本包含环境专属配置，暂不支持环境同步')
  }
  return { source, dest, problems }
}

/** 线上当前版本：docker 形态读 current 软链接，脚本形态读 CURRENT 指针文件 */
function currentVersionCommand(home, mode) {
  return mode === 'script'
    ? `cat ${quoteArg(ssh.remoteJoin(home, 'CURRENT'))} 2>/dev/null || true`
    : `readlink ${quoteArg(ssh.remoteJoin(home, 'current'))} 2>/dev/null || true`
}

async function readCurrentVersion(conn, home, mode) {
  const res = await ssh.exec(conn, currentVersionCommand(home, mode))
  if (res.code !== 0) throw new Error(`读取线上版本失败：${(res.stderr || '').trim().slice(0, 200) || `退出码 ${res.code}`}`)
  return (res.stdout || '').trim().split('/').pop() || ''
}

/**
 * 源环境版本的可搬运来源：留存的原始发布包优先（返回 { package }）；
 * 没有留存包时列出版本目录内指向源环境自身的绝对链接（这些链接搬到目标后仍指回源环境，必须拦下）。
 */
async function inspectSourceRelease(conn, home, release) {
  const dir = ssh.remoteJoin(home, 'releases', release)
  const pkgDir = ssh.remoteJoin(home, 'releases', '.packages')
  const res = await ssh.exec(conn, [
    `if [ -d ${quoteArg(dir)} ]; then echo __RELEASE_OK__; else echo __RELEASE_MISSING__; fi`,
    `pkg=''; for ext in zip tar.gz tgz; do f=${quoteArg(pkgDir)}/${release}."$ext"; if [ -f "$f" ]; then pkg="$f"; break; fi; done`,
    'printf \'__PKG__%s\\n\' "$pkg"',
  ].join('; '))
  const out = res.stdout || ''
  if (res.code !== 0 || !out.includes('__RELEASE_OK__')) return { missing: true, package: '', links: [] }
  const pkg = ((out.match(/__PKG__(.*)/) || [])[1] || '').trim()
  if (pkg) return { missing: false, package: pkg, links: [] }
  // deploy.sh 链接的 .env 指向本环境 shared/.env，重新打包时本就剔除，不算越界
  const links = await ssh.exec(conn, [
    `cd ${quoteArg(dir)} && find . -type l -printf '%p\\t%l\\n' 2>/dev/null`,
    `awk -F'\\t' -v home=${quoteArg(`${normalizeHome({ remotePath: home })}/`)} 'index($2, home) == 1 && $1 !~ /(^|\\/)\\.env$/ {print $1 " -> " $2}' | head -5`,
  ].join(' | ') + ' || true')
  return { missing: false, package: '', links: (links.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean) }
}

/** 源环境版本目录里的 Compose 文件：配置的文件存在则原样使用，否则按常见命名回退 */
async function findReleaseCompose(conn, dir, configured) {
  const candidates = [...new Set([String(configured || 'docker-compose.yml').trim() || 'docker-compose.yml', ...COMPOSE_CANDIDATES])]
  const res = await ssh.exec(conn, `for f in ${candidates.map(quoteArg).join(' ')}; do if [ -f ${quoteArg(dir)}/"$f" ]; then printf '%s\\n' "$f"; break; fi; done; true`)
  return (res.stdout || '').trim()
}

/** 读远端文本文件的内容；读不到返回空串 */
async function readRemoteText(conn, file) {
  try {
    const res = await ssh.exec(conn, `cat ${quoteArg(file)}`)
    return res.code === 0 ? String(res.stdout || '') : ''
  } catch {
    return ''
  }
}

/**
 * 读源环境版本目录里的 Compose 声明，找出发布流程不会创建、目标服务器必须预先具备的东西：
 * 声明为 external 的网络（缺少时服务启动必然失败）与绝对路径的宿主机挂载（缺少时只会被建成空目录）。
 * 读不到或解析失败返回 null，不因此阻塞同步。
 */
async function readReleasePrerequisites(conn, dir, composeFile) {
  try {
    const res = await ssh.exec(conn, `cat ${quoteArg(ssh.remoteJoin(dir, composeFile))}`)
    if (res.code !== 0 || !res.stdout.trim()) return null
    const doc = parseYaml(res.stdout)
    if (!doc || typeof doc !== 'object') return null
    const networks = []
    for (const [name, spec] of Object.entries(doc.networks || {})) {
      if (!spec || typeof spec !== 'object' || spec.external === undefined || spec.external === false) continue
      const external = spec.external
      networks.push(typeof external === 'string' ? external : (external && typeof external.name === 'string' ? external.name : spec.name || name))
    }
    const paths = new Set()
    for (const service of Object.values(doc.services || {})) {
      for (const volume of [].concat((service && service.volumes) || [])) {
        const source = typeof volume === 'string' ? volume.split(':')[0] : volume && volume.source
        // 含变量占位的来源运行时才确定，无法提前检查
        if (typeof source === 'string' && source.startsWith('/') && !source.includes('$')) paths.add(source.replace(/\/+$/, ''))
      }
    }
    return { networks, paths: [...paths] }
  } catch {
    return null
  }
}

/** 目标服务器是否已具备这些前提；返回缺失的外部网络与宿主机目录 */
async function checkDestPrerequisites(conn, prerequisites) {
  if (!prerequisites) return { networks: [], paths: [] }
  const networks = prerequisites.networks.filter((name) => /^[\w.-]+$/.test(name))
  const probe = [
    ...networks.map((name) => `docker network inspect ${quoteArg(name)} >/dev/null 2>&1 || echo ${quoteArg(`NET:${name}`)};`),
    ...prerequisites.paths.map((dir) => `[ -e ${quoteArg(dir)} ] || echo ${quoteArg(`PATH:${dir}`)};`),
  ].join(' ')
  if (!probe) return { networks: [], paths: [] }
  const res = await ssh.exec(conn, probe)
  if (res.code !== 0) throw new Error('无法检查目标服务器的 Compose 外部依赖')
  const out = new Set((res.stdout || '').split(/\r?\n/))
  return {
    networks: networks.filter((name) => out.has(`NET:${name}`)),
    paths: prerequisites.paths.filter((dir) => out.has(`PATH:${dir}`)),
  }
}

/**
 * 重新打包版本目录的命令：docker 形态平铺（与发布 ZIP 同形），脚本形态保留单一顶层目录（发布包契约）。
 * 剔除环境专属的 .env、socket/FIFO，以及运行期写入版本目录的
 * pid/日志/启动标记/字节码缓存（项目脚本把 pid 写进版本目录时，带到目标环境会让启动脚本误判已在运行）。
 */
function buildReleaseArchiveScript(home, release, output, { flat = false, toStdout = false } = {}) {
  const base = flat ? ssh.remoteJoin(home, 'releases', release) : ssh.remoteJoin(home, 'releases')
  const filter = `find ${quoteArg(flat ? '.' : release)} -name __pycache__ -type d -prune -o `
    + `\\( ! -name .env ! -type s ! -type p ! -name '*.pid' ! -name '*.log' ! -name '*.sock' ! -name .started \\) -print0`
  return [
    'set -uo pipefail',
    `cd ${quoteArg(base)}`,
    `{ ${filter} | tar --null --no-recursion -czf ${toStdout ? '-' : quoteArg(output)} -T -; }`,
    'rc=$?',
    // tar 退出码 1 只表示归档期间有文件变化（运行中的日志等），归档仍可用；更高退出码才是失败
    '[ "$rc" -eq 0 ] || [ "$rc" -eq 1 ] || exit "$rc"',
    toStdout ? 'echo __ARCHIVE_OK__ >&2' : 'echo __ARCHIVE_OK__',
  ].join('\n')
}

/**
 * 两侧 shared/.env 中同名的应用密钥（KEY / SECRET / TOKEN，不含数据库口令）取值是否一致。
 * 只返回「名称 + 取值哈希」，取值本身不出服务器；应用用它加密的数据换环境后要靠同一把密钥才能解开。
 */
async function secretEnvKeys(conn, home) {
  const file = ssh.remoteJoin(home, 'shared', '.env')
  const script = [
    `[ -f ${quoteArg(file)} ] || exit 0`,
    `grep -E '^[A-Za-z_][A-Za-z0-9_]*(KEY|SECRET|TOKEN)[A-Za-z0-9_]*=' ${quoteArg(file)} | while IFS= read -r line; do`,
    '  name="${line%%=*}"',
    `  printf '%s\\t%s\\n' "$name" "$(printf %s "\${line#*=}" | sha256sum | cut -c1-16)"`,
    'done',
  ].join('\n')
  const res = await ssh.exec(conn, `bash -c ${quoteArg(script)}`)
  const map = {}
  for (const line of (res.stdout || '').split(/\r?\n/)) {
    const [name, hash] = line.trim().split('\t')
    if (name && hash) map[name] = hash
  }
  return map
}

module.exports = {
  safeReleaseName, normalizeHome, sameSshHost, sameEndpoint, promoteEnvironments, currentVersionCommand,
  readCurrentVersion, inspectSourceRelease, findReleaseCompose, readRemoteText, readReleasePrerequisites,
  checkDestPrerequisites, buildReleaseArchiveScript, secretEnvKeys,
}
