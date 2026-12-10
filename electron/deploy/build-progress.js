/**
 * 镜像构建进度提示。服务器脚本执行期间只读它的输出：
 *   - 构建超过 10 分钟、或连续 5 分钟没有新输出时，说明常见原因和核对办法；
 *   - Alpine 软件包安装明显偏慢时，按日志里的进度估算剩余时间（apk 只走 HTTP/1.1，镜像源慢时看着像卡死）；
 *   - 配置了时限时，超过时限请求取消。
 * 只写日志和触发回调，不改变发布结果。
 */

const LONG_BUILD_MS = 10 * 60 * 1000
const STALL_MS = 5 * 60 * 1000
const SLOW_AFTER_PACKAGES = 10
const SLOW_REMAINING_MS = 5 * 60 * 1000
// BuildKit 纯文本进度的一行，如「#10 107.7 (160/222) Installing gtk4.0 (4.22.4-r0)」（序号右对齐，括号内有空格）
const APK_PROGRESS = /^#\d+\s+([\d.]+)\s+\(\s*(\d+)\s*\/\s*(\d+)\s*\)\s+Installing\s/

const LONG_BUILD_HINT = '镜像构建已进行 10 分钟。常见原因：基础镜像更新后各层全部重新安装、软件包下载慢、服务器负载高。日志还在推进就继续等待；需要中止请点「取消发布」，运行中的版本不受影响。'
const STALL_HINT = '镜像构建已 5 分钟没有新的输出，可能仍在下载或解压大文件。可登录服务器用 docker ps 查看构建进程是否还在；需要中止请点「取消发布」，运行中的版本不受影响。'

function wholeMinutes(ms) {
  return Math.max(1, Math.round(ms / 60000))
}

function slowPackageHint(done, total, perSecond, remainingMs) {
  return `镜像构建正在安装系统软件包 ${done}/${total}：最近平均 ${(1 / perSecond).toFixed(1)} 秒一个，按这个速度还需约 ${wholeMinutes(remainingMs)} 分钟。`
    + 'Alpine 的 apk 只走 HTTP/1.1，镜像源慢时会拖很久；日志在推进就不是卡死。'
    + '可以取消发布（运行中的版本不受影响），给镜像换成更快的软件源后再发。'
}

function createBuildProgress({ log, onTimeout, timeoutMs = 0, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let running = false
  let longTimer = null
  let timeoutTimer = null
  let stallTimer = null
  let stallHinted = false
  let firstPackage = null
  let slowHinted = false

  const later = (ms, fn) => {
    const timer = setTimer(fn, ms)
    if (timer && typeof timer.unref === 'function') timer.unref()
    return timer
  }
  const drop = (timer) => { if (timer) clearTimer(timer); return null }
  const clearStall = () => { stallTimer = drop(stallTimer) }
  const leave = () => {
    running = false
    longTimer = drop(longTimer)
    timeoutTimer = drop(timeoutTimer)
    clearStall()
  }
  const armStall = () => {
    clearStall()
    if (!running || stallHinted) return
    stallTimer = later(STALL_MS, () => {
      stallTimer = null
      if (!running) return
      stallHinted = true
      log('warn', STALL_HINT)
    })
  }
  const enter = () => {
    running = true
    stallHinted = false
    firstPackage = null
    slowHinted = false
    longTimer = later(LONG_BUILD_MS, () => { if (running) log('warn', LONG_BUILD_HINT) })
    if (timeoutMs > 0) {
      timeoutTimer = later(timeoutMs, () => {
        if (!running) return
        log('error', `镜像构建超过 ${wholeMinutes(timeoutMs)} 分钟仍未完成，正在取消本次发布；运行中的版本不受影响`)
        onTimeout()
      })
    }
    armStall()
  }
  const observePackage = (line) => {
    const match = APK_PROGRESS.exec(line)
    if (!match) return
    const elapsed = Number(match[1])
    const done = Number(match[2])
    const total = Number(match[3])
    if (!firstPackage) firstPackage = { done, elapsed }
    if (slowHinted || done - firstPackage.done < SLOW_AFTER_PACKAGES) return
    const perSecond = (done - firstPackage.done) / Math.max(elapsed - firstPackage.elapsed, 0.001)
    const remainingMs = ((total - done) / perSecond) * 1000
    if (perSecond >= 0.5 || remainingMs < SLOW_REMAINING_MS) return
    slowHinted = true
    log('warn', slowPackageHint(done, total, perSecond, remainingMs))
  }

  return {
    /** 每收到一段服务器输出调用一次：buildStatus 是「Docker构建」阶段的当前状态 */
    observe(buildStatus, text = '') {
      if (buildStatus !== 'running') { if (running) leave(); return }
      if (!running) enter()
      if (!text.trim()) return
      armStall()
      for (const line of text.split(/\r?\n/)) observePackage(line)
    },
    /** 服务器脚本结束后调用：停掉全部计时器 */
    stop() { leave() },
  }
}

module.exports = { createBuildProgress, wholeMinutes, slowPackageHint, APK_PROGRESS, LONG_BUILD_MS, STALL_MS, LONG_BUILD_HINT, STALL_HINT }
