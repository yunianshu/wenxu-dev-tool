/**
 * 本机命令执行 —— 在本机以 shell 运行一条项目命令：输出按字节缓冲成整行后写进发布日志
 * （Windows 工具链兼容 GBK），超时终止整棵进程树，用户取消时同样终止。
 * 打包命令与发布副本准备命令（local-build.js）共用这套进程管理。
 */
const { spawn } = require('child_process')

/** 终止进程树：Windows 下 child.kill() 不杀子进程（mvn→java / npm→node），用 taskkill */
function killTree(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32') {
    try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* noop */ }
  } else {
    try { child.kill('SIGTERM') } catch { /* noop */ }
  }
}

/**
 * 运行一条带日志的 shell 命令，返回 { ok, problem? }。
 *   subject / name   日志与错误文案里的叫法（如「打包」/「打包命令」）
 *   prefix           输出行的前缀（如 [打包]）
 *   exitHint         超时问题里给用户的处理建议
 *   env(tempDir)     计算子进程环境；tempDir 是 isolateTempDir 建出的临时目录（仅 Windows 且指定了 isolateTempDir 时有值）
 *   isolateTempDir   可选 { create, release }：给子进程单独的临时目录（如承接 JDK 套接字目录），命令结束后清理
 *   operation        可选，发布任务句柄：取消时终止命令，并登记子进程供 cancel() 结束
 */
function runLoggedShellCommand({ cmd, cwd, env, timeoutMs, operation, log, prefix, subject, name, exitHint, isolateTempDir = null }) {
  const isCanceled = () => operation?.controller.signal.aborted
  return new Promise((resolve) => {
    let child
    let tempDir
    const cleanupTemp = () => {
      if (!tempDir) return
      try { isolateTempDir.release(tempDir) } catch (e) {
        log('warn', `${subject}临时目录清理失败：${e.message || e}`)
      }
    }
    try {
      if (process.platform === 'win32' && isolateTempDir) tempDir = isolateTempDir.create()
      child = spawn(cmd, { shell: true, cwd, env: env(tempDir), windowsHide: true })
    } catch (e) {
      cleanupTemp()
      return resolve({ ok: false, problem: `${name}无法启动: ${(e && e.message) || e}` })
    }
    if (operation) operation.pkgChild = child
    let settled = false
    const finish = (r) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (operation?.pkgChild === child) operation.pkgChild = null
      resolve(r)
    }
    const timer = setTimeout(() => {
      log('error', `${subject}超时（>${timeoutMs / 1000}s），终止进程树……`)
      killTree(child)
      finish({ ok: false, problem: `${name}超时（>${Math.round(timeoutMs / 1000)} 秒）已终止，${exitHint}` })
    }, timeoutMs)
    // 按字节缓冲完整行，避免多字节字符跨数据块丢失；Windows 工具链兼容 GBK 输出。
    const utf8 = new TextDecoder('utf-8', { fatal: true })
    const legacy = process.platform === 'win32' ? new TextDecoder('gb18030') : null
    const decode = (bytes) => {
      try { return utf8.decode(bytes) } catch { return legacy ? legacy.decode(bytes) : bytes.toString('utf8') }
    }
    const writeLine = (bytes) => {
      const line = decode(bytes).replace(/\s+$/, '')
      if (line.trim()) log('info', `${prefix} ${line.slice(0, 500)}`)
    }
    const pending = { out: Buffer.alloc(0), err: Buffer.alloc(0) }
    const pump = (key, chunk) => {
      if (isCanceled()) { killTree(child); return }
      const bytes = Buffer.concat([pending[key], chunk])
      let start = 0
      let end
      while ((end = bytes.indexOf(10, start)) !== -1) {
        writeLine(bytes.subarray(start, end))
        start = end + 1
      }
      pending[key] = bytes.subarray(start)
    }
    child.stdout.on('data', (c) => pump('out', c))
    child.stderr.on('data', (c) => pump('err', c))
    child.on('error', (e) => finish({ ok: false, problem: `${name}执行失败: ${(e && e.message) || e}` }))
    child.on('close', (code) => {
      // 超时/取消时等子进程真正退出后清理，避免删除仍在使用的临时文件。
      cleanupTemp()
      for (const key of ['out', 'err']) {
        if (pending[key].length) writeLine(pending[key])
      }
      if (isCanceled()) return finish({ ok: false, problem: `${subject}已取消` })
      if (code === 0) {
        log('success', `${name}执行完成`)
        return finish({ ok: true })
      }
      finish({ ok: false, problem: `${name}退出码 ${code}（详见上方 ${prefix} 日志）` })
    })
  })
}

module.exports = { killTree, runLoggedShellCommand }
