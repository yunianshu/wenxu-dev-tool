/**
 * SSH 会话辅助 —— 按项目环境取凭据并连接（connectTarget / connectProjectTarget）、
 * 建好远端目录并确认可写、把内存文本写到远端；测试连接与版本列表这两个只读查询也在这里。
 */
const ssh = require('./ssh-service')
const projects = require('./deploy-projects')
const { deployModeOf, getTarget, quoteArg } = require('./deploy-config')

/**
 * 建好远程目录，并确认登录账号能往里写。mkdirp 对「已存在」和「建不出来」拿到的是同一种失败、分不出来：
 * 建不出来（环境选成了别的服务器而项目地址还是原服务器的、目录不属于登录账号）以前要到上传部署脚本时
 * 才报一句 No such file。建完后探测一次，只有服务器明确回报目录缺失或不可写才中止，并指出卡在哪一级。
 */
async function ensureRemoteDirs(conn, target, dirs) {
  for (const dir of dirs) await ssh.mkdirp(conn, dir)
  // 可用的目录不输出；不可用的输出一行 __DIR_BAD__ <目录>|<最近的现存上级>|<归属>|<可写 w / 不可写 rw>
  const probe = dirs.map((dir) => [
    `if [ -d ${quoteArg(dir)} ] && [ -w ${quoteArg(dir)} ]; then :;`,
    `else p=${quoteArg(dir)}; while [ "$p" != "/" ] && [ ! -d "$p" ]; do p=$(dirname "$p"); done;`,
    'if [ -w "$p" ]; then w=w; else w=rw; fi;',
    `printf '__DIR_BAD__ %s\\n' ${quoteArg(`${dir}|`)}"$p"'|'"$(stat -c %U "$p" 2>/dev/null)"'|'"$w"; fi`,
  ].join(' ')).join('; ')
  const bad = String((await ssh.exec(conn, probe)).stdout || '').split(/\r?\n/)
    .map((line) => line.match(/^__DIR_BAD__ (.+)\|([^|]*)\|([^|]*)\|(w|rw)$/)).find(Boolean)
  if (!bad) return
  const [, dir, ancestor, ownerName, writable] = bad
  const owner = ownerName || '未知'
  const detail = ancestor === dir
    ? `对 ${dir} 没有写权限（归属 ${owner}）`
    : writable === 'w'
      ? `无法创建 ${dir}（上级目录 ${ancestor} 可写，归属 ${owner}，但目录未能创建）`
      : `无法创建 ${dir}（上级目录 ${ancestor} 归属 ${owner}，当前账号不可写）`
  throw new Error(`部署目录不可用：${target.server?.username || ''}@${target.server?.host || ''} ${detail}；请核对该环境选择的部署服务器与项目地址`)
}

/** 上传内存文本到远端（用于 deploy.sh 等；asar 内文件需先读内容再写） */
function uploadTextFile(conn, text, remotePath) {
  return new Promise((resolve, reject) => {
    conn.sftp((err, sftp) => {
      if (err) return reject(err)
      const stream = sftp.createWriteStream(remotePath, { mode: 0o600 })
      const done = (fn) => (v) => { sftp.end(); fn(v) } // 及时释放通道
      stream.on('error', done(reject))
      stream.on('close', done(() => resolve(remotePath)))
      stream.end(text, 'utf8')
    })
  })
}

/** 按目标连接服务器（公共取配置+连接逻辑） */
async function connectTarget(projectId, targetId) {
  const list = projects.list()
  const project = list.find((p) => p.id === projectId)
  if (!project) throw new Error('项目配置不存在，请先保存')
  const target = getTarget(project, targetId)
  if (!target) throw new Error('项目缺少部署目标，请先在配置中添加')
  const conn = await connectProjectTarget(project, target)
  return { project, target, conn }
}

function connectProjectTarget(project, target) {
  const creds = projects.getCredentials(project.id, target.id) || { password: '', passphrase: '' }
  return ssh.connect({
    host: target.server.host,
    port: target.server.port,
    username: target.server.username,
    authType: target.server.authType,
    password: creds.password,
    keyPath: target.server.keyPath,
    passphrase: creds.passphrase,
  })
}

/** 测试连接：返回服务器环境信息（Docker/Compose/unzip/tar/java/磁盘） */
async function testConnection(projectId, targetId) {
  const { project, target, conn } = await connectTarget(projectId, targetId)
  try {
    const cmd = [
      'echo __CONN_OK__',
      'uname -srm',
      'docker --version 2>&1 || echo DOCKER_MISSING',
      'docker compose version 2>&1 || echo COMPOSE_MISSING',
      'unzip -v 2>/dev/null | head -1 || echo UNZIP_MISSING',
      'tar --version 2>/dev/null | head -1 || echo TAR_MISSING',
      'java -version 2>&1 | head -1 || echo JAVA_MISSING',
      'df -h / | tail -1',
    ].join('; ')
    const res = await ssh.exec(conn, cmd)
    const out = res.stdout || ''
    const grab = (re) => { const m = out.match(re); return m ? m[1].trim() : '' }
    return {
      ok: /__CONN_OK__/.test(out) && res.code === 0,
      os: grab(/__CONN_OK__\s*\n(.+)/),
      docker: /DOCKER_MISSING/.test(out) ? '' : grab(/(Docker version [^\n]+)/),
      compose: /COMPOSE_MISSING/.test(out) ? '' : grab(/(Docker Compose version [^\n]+)/),
      unzip: /UNZIP_MISSING/.test(out) ? '' : '已安装',
      tar: /TAR_MISSING/.test(out) ? '' : '已安装',
      java: /JAVA_MISSING/.test(out) ? '' : (out.match(/(openjdk|java) version[^\n]*/i) || [''])[0],
      disk: grab(/(\d+%)\s+\/\s*$/m) || grab(/\/\s+(\d+%)$/m),
    }
  } finally {
    ssh.close(conn)
  }
}

/** 服务器 releases 目录列表 + 当前指向（方案 §19/§20 的版本管理基础）
 *  docker 形态：current 软链接；script 形态：CURRENT 指针文件（内容 = release 目录名） */
async function listReleases(projectId, targetId) {
  const { project, target, conn } = await connectTarget(projectId, targetId)
  const home = target.remotePath
  const mode = deployModeOf(project)
  try {
    const curCmd = mode === 'script'
      ? `cat ${quoteArg(ssh.remoteJoin(home, 'CURRENT'))} 2>/dev/null`
      : `readlink ${quoteArg(ssh.remoteJoin(home, 'current'))} 2>/dev/null`
    const res = await ssh.exec(conn,
      `ls -1 ${quoteArg(ssh.remoteJoin(home, 'releases'))} 2>/dev/null; echo __CUR__$(${curCmd})`)
    const lines = (res.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    const curIdx = lines.findIndex((l) => l.startsWith('__CUR__'))
    const current = curIdx >= 0 ? lines[curIdx].replace('__CUR__', '').split('/').pop() : ''
    return { releases: lines.slice(0, curIdx < 0 ? lines.length : curIdx).filter(Boolean), current }
  } finally {
    ssh.close(conn)
  }
}

module.exports = { ensureRemoteDirs, uploadTextFile, connectTarget, connectProjectTarget, testConnection, listReleases }
