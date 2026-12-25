/**
 * 部署事件发射 —— 主进程经 setEmitter 注入发射函数（转发给渲染进程）。
 * 部署各模块只依赖这里，不直接接触窗口；任务登记、互斥与收尾在 deploy-runner.js。
 */

let emitFn = null

function setEmitter(fn) {
  emitFn = fn
}

function emit(channel, payload) {
  if (emitFn) { try { emitFn(channel, payload) } catch { /* 窗口销毁时忽略 */ } }
}

function ts() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function emitStandaloneLog(level, text) {
  emit('deploy:log', { level, text, ts: ts() })
}

module.exports = { setEmitter, emit, ts, emitStandaloneLog }
