/**
 * 服务器体检（SSH）—— 工具链、资源、部署目录现状、已有部署与容器、端口占用。
 * 任一步失败都返回 { ok:false, error }，不阻断本地结论。
 */
const projects = require('./deploy-projects')
const ssh = require('./ssh-service')

function quoteArg(v) {
  return `'${String(v).replace(/'/g, `'\\''`)}'`
}

/**
 * 服务器体检（SSH）：工具链、资源、部署目录现状、已有部署与容器、端口占用。
 * 任一步失败都返回 { ok:false, error }，不阻断本地结论。
 */
async function scanRemote(project, target) {
  if (!target || !target.server || !target.server.host) {
    return { ok: false, error: '当前环境未配置服务器地址' }
  }
  const home = String(target.remotePath || '').trim()
  const creds = projects.getCredentials(project.id, target.id) || { password: '', passphrase: '' }
  let conn
  try {
    conn = await ssh.connect({
      host: target.server.host,
      port: target.server.port,
      username: target.server.username,
      authType: target.server.authType,
      password: creds.password,
      keyPath: target.server.keyPath,
      passphrase: creds.passphrase,
    })
    const cmd = [
      'echo __SEC_OS__', 'uname -srm', 'id -un',
      'echo __SEC_TOOLS__',
      'docker --version 2>&1 || echo MISSING',
      'docker compose version 2>&1 || echo MISSING',
      'for c in unzip tar curl sha256sum git java pg_dump ss lsof nc; do printf "%s=%s\\n" "$c" "$(command -v $c >/dev/null 2>&1 && echo yes || echo no)"; done',
      'echo __SEC_RES__',
      'df -Ph "$HOME" 2>/dev/null | tail -1',
      'awk \'/MemTotal|MemAvailable/{printf "%s %s %s\\n", $1, $2, $3}\' /proc/meminfo 2>/dev/null',
      'echo __SEC_DIR__',
      home ? `if [ -d ${quoteArg(home)} ]; then echo DIR_EXISTS; ls -A ${quoteArg(home)} | head -60; else echo DIR_MISSING; fi` : 'echo DIR_UNSET',
      'echo __SEC_COMPOSE__',
      'docker compose ls -a --format "{{.Name}}|{{.Status}}|{{.ConfigFiles}}" 2>/dev/null | head -40',
      'echo __SEC_MANAGED__',
      home ? `cat ${quoteArg(ssh.remoteJoin(home, 'CURRENT'))} 2>/dev/null` : 'true',
      home ? `readlink ${quoteArg(ssh.remoteJoin(home, 'current'))} 2>/dev/null` : 'true',
      home ? `ls -1 ${quoteArg(ssh.remoteJoin(home, 'releases'))} 2>/dev/null | head -20` : 'true',
      'echo __SEC_DOCKER__',
      'docker ps -a --format "{{.Names}}|{{.Status}}|{{.Image}}" 2>/dev/null | head -120',
      'echo __SEC_VOLUMES__',
      'docker volume ls --format "{{.Name}}" 2>/dev/null | head -200',
      'echo __SEC_PORTS__',
      '(ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null) | awk \'NR>1{print $4}\' | head -120',
      'echo __SEC_END__',
    ].join('; ')
    const res = await ssh.exec(conn, cmd)
    return parseRemoteSections(res.stdout || '', home)
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) }
  } finally {
    ssh.close(conn)
  }
}

/** 解析 scanRemote 的分段输出 */
function parseRemoteSections(stdout, home) {
  const sec = {}
  let cur = ''
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '')
    const m = line.match(/^__SEC_(\w+)__$/)
    if (m) { cur = m[1]; sec[cur] = []; continue }
    if (cur && line !== '') sec[cur].push(line)
  }
  const one = (k, i = 0) => (sec[k] && sec[k][i]) || ''
  const tools = {}
  for (const line of sec.TOOLS || []) {
    const m = line.match(/^(\w+)=(yes|no)$/)
    if (m) tools[m[1]] = m[2] === 'yes'
  }
  const dockerVersion = (sec.TOOLS || []).find((l) => /^Docker version/i.test(l)) || ''
  const composeVersion = (sec.TOOLS || []).find((l) => /^Docker Compose version/i.test(l)) || ''
  // docker / compose 版本行单独解析，工具清单里补上二者的可用状态，便于界面统一判断
  tools.docker = !!dockerVersion
  tools.compose = !!composeVersion
  const dirLine = one('DIR')
  const reports = { ok: true, os: one('OS'), user: (sec.OS || [])[1] || '', docker: dockerVersion, compose: composeVersion, tools }
  reports.disk = one('RES')
  reports.memory = (sec.RES || [])[1] || ''
  reports.path = home
  reports.pathExists = dirLine === 'DIR_EXISTS'
  reports.pathEntries = reports.pathExists ? (sec.DIR || []).slice(1, 41) : []
  reports.composeProjects = (sec.COMPOSE || []).map((l) => {
    const [name, status, configFiles] = l.split('|')
    return { name, status, configFiles }
  })
  reports.managed = {
    current: one('MANAGED'),
    currentLink: one('MANAGED', 1),
    releases: (sec.MANAGED || []).slice(2).filter(Boolean),
  }
  reports.containers = (sec.DOCKER || []).map((l) => {
    const [name, status, image] = l.split('|')
    return { name, status, image }
  })
  reports.volumes = (sec.VOLUMES || []).slice()
  reports.listenPorts = (sec.PORTS || []).slice()
  return reports
}

module.exports = { scanRemote }
