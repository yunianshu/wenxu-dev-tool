/**
 * 服务器部署脚本 deploy.sh 的读取与输出协议 —— 脚本随应用分发（asar 内也可 readFileSync），
 * 执行时把原始输出按行分流：控制标记（__STAGE__ / __DEPLOY_OK__ 等）驱动阶段与结果，其余按等级写日志。
 */
const fs = require('fs')
const path = require('path')
const ssh = require('./ssh-service')

/** 服务端脚本随应用分发（asar 内也可 readFileSync） */
const DEPLOY_SCRIPT_PATH = path.join(__dirname, 'scripts', 'deploy.sh')

/** 解析脚本输出的控制标记，返回应显示的行或 null */
function parseMarker(line, tracker, resultBox, log) {
  const m = line.match(/^__STAGE__:([\w-]+)$/)
  if (m) {
    const map = {
      'backup-code': 'backup', 'backup-db': 'backup', extract: 'extract',
      build: 'build', start: 'start', health: 'health', rollback: 'rollback', datasync: 'datasync', openclaw: 'openclaw',
    }
    const sid = map[m[1]]
    if (sid === 'rollback') {
      log('warn', '发布失败，正在自动回滚……')
    } else if (sid) {
      if (sid === 'datasync') tracker.end('build', 'success')
      if (sid === 'openclaw') {
        for (const id of ['backup', 'extract', 'build', 'start', 'health']) {
          if (tracker.state[id]?.status === 'running') tracker.end(id, 'success')
        }
      }
      tracker.begin(sid)
    }
    return null
  }
  if (line === '__STAGE_OK__:datasync') {
    resultBox.dataSynced = true
    tracker.end('datasync', 'success')
    return null
  }
  const guard = line.match(/^__DB_GUARD__:(db_guard_[\w.-]+\.sql)$/)
  if (guard) { resultBox.dataGuard = guard[1]; return null }
  if (line === '__STAGE_OK__:openclaw') {
    resultBox.openclawSynced = true
    tracker.end('openclaw', 'success')
    return null
  }
  if (line === '__STAGE_SKIP__:openclaw') { tracker.end('openclaw', 'skipped'); return null }
  if (line === '__STAGE_FAIL__:openclaw') { tracker.end('openclaw', 'failed'); return null }
  const okM = line.match(/^__DEPLOY_OK__:(.*)$/)
  if (okM) { resultBox.ok = true; resultBox.message = okM[1] || '发布成功'; return null }
  const failM = line.match(/^__DEPLOY_FAIL__:(.*)$/)
  if (failM) { resultBox.ok = false; resultBox.message = failM[1] || '发布失败'; resultBox.rolledBack = /已自动回滚到/.test(resultBox.message); return null }
  // 服务器在切换服务前停止了发布（取消或被中断）：运行中的版本没有被碰过，不需要回滚
  const cancelM = line.match(/^__DEPLOY_CANCEL__:(.*)$/)
  if (cancelM) { resultBox.canceled = true; resultBox.ok = false; resultBox.message = cancelM[1] || '发布已取消'; return null }
  return line
}

/** 将脚本原始输出按行分流：控制标记解析 + 带等级的日志行 */
function pipeScriptOutput(chunk, tracker, resultBox, log) {
  for (const raw of String(chunk).split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '')
    if (!line) continue
    const display = parseMarker(line, tracker, resultBox, log)
    if (display === null) continue
    let level = 'info'
    if (/^\[ERROR\]/.test(display)) level = 'error'
    else if (/^\[WARN\]/.test(display)) level = 'warn'
    else if (/^\[OK\]/.test(display)) level = 'success'
    log(level, display)
  }
}

/** SSH 数据包不等于完整行，分别缓冲两条流，避免结果标记被拆开后漏报。
 *  progress（可选）只读脚本输出来判断镜像构建的进度，见 build-progress.js。 */
async function execDeployScript(conn, command, tracker, resultBox, log, progress) {
  const pending = { stdout: '', stderr: '' }
  const report = (text) => {
    pipeScriptOutput(text, tracker, resultBox, log)
    if (progress) progress.observe(tracker.state.build.status, text)
  }
  const result = await ssh.exec(conn, command, (chunk, stream = 'stdout') => {
    pending[stream] += String(chunk)
    const end = pending[stream].lastIndexOf('\n')
    if (end < 0) return
    report(pending[stream].slice(0, end + 1))
    pending[stream] = pending[stream].slice(end + 1)
  })
  for (const tail of Object.values(pending)) if (tail) report(tail)
  return result
}

/** 读取随应用分发的 deploy.sh 内容（强制 LF：git autocrlf 可能把工作区文件
 *  检出为 CRLF，Linux bash 遇 \r 会直接语法错误，上传前必须规范化） */
function readDeployScript() {
  return fs.readFileSync(DEPLOY_SCRIPT_PATH, 'utf8').replace(/\r\n/g, '\n')
}

module.exports = { readDeployScript, parseMarker, pipeScriptOutput, execDeployScript }
