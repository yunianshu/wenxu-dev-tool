/** 北森一键请假 IPC（方案与待核对请求由后台持有），以及复用同一通道的「填报页读取首打卡」。 */
const { app, ipcMain } = require('electron')
const { LeaveService, createFileLedger, createPlanStore, readLeaveRecords, readFirstCard } = require('../leave-service')
const { ItalentBrowser, ATTENDANCE_URL } = require('../italent-browser')
const { ItalentEmbedded, ItalentBookmarklet } = require('../italent-embedded')
const { ItalentAdapter } = require('../italent-adapter')
const { ChromeSSOWatcher } = require('../italent-history')
// Tauri 后台下与宿主共用的调用通道（entry.cjs 已加载同一模块实例）；旧 Electron 下未启用
const compatHost = require('../../backend/electron-compat.cjs').host
const store = require('../store')
const fillService = require('../fill-service')

function registerLeaveIpc() {
  // 北森一键请假：方案和待核对请求由后台持有，提交必须明确确认。
  // Tauri 桌面走通道链：已登录浏览器（Kimi 桥）> 书签桥（无扩展/账号依赖）> 内嵌登录窗口；
  // PLM_LEAVE_ADAPTER=browser|embedded 可强制通道；旧 Electron 通道即浏览器桥。
  const leaveAdapter = process.env.PLM_NODE_BACKEND === '1'
    ? new ItalentAdapter({ embedded: new ItalentEmbedded({ host: compatHost }), bookmarklet: new ItalentBookmarklet() })
    : new ItalentBrowser()
  // 企微捕获登录：后台常驻监听 Chrome 历史中新鲜的企业微信签名直登 URL（用户日常在企微
  // 点开汉印HR/北森消息即产生），捕获后自动为隐藏的内嵌窗口登入并完成门户→考勤会话迁移，
  // 由 probe 轮询核实后自动关窗——用户全程无额外操作。
  const leaveEmbedded = leaveAdapter.embedded || null
  let ssoWatcher = null
  const ensureSsoCapture = () => {
    if (ssoWatcher || !leaveEmbedded) return
    const watcher = new ChromeSSOWatcher({ timeoutMs: 0 })
    ssoWatcher = watcher
    void watcher.wait(async (captured) => {
      if (ssoWatcher !== watcher) return
      ssoWatcher = null
      // 正在执行请假操作时不打断，等下一次自然捕获。
      if (leaveService?.busy) return
      try { await leaveEmbedded.seedAndTransfer(captured.url, ATTENDANCE_URL) }
      catch { /* 静默：登录探测与手动入口兜底 */ }
      setTimeout(ensureSsoCapture, 15000)
    })
  }
  ensureSsoCapture()
  ipcMain.handle('leave:records', async (_event, payload) => {
    try { return { ok: true, ...(await readLeaveRecords(leaveAdapter, payload)) } }
    catch (error) { return { ok: false, error: error.message || String(error) } }
  })
  let leaveService
  for (const [channel, method] of [['leave:connect', 'connect'], ['leave:plan', 'plan'], ['leave:replan', 'replan'], ['leave:restore', 'restore'], ['leave:submit', 'submit'], ['leave:resolve', 'resolve']]) {
    ipcMain.handle(channel, async (_event, payload) => {
      try {
        if (!leaveService) {
          leaveService = new LeaveService({ adapter: leaveAdapter, ledger: createFileLedger(app.getPath('userData')), planStore: createPlanStore(app.getPath('userData')) })
          // 上次未提交的方案自动恢复，重新进入页面不必重新生成。
          const restored = await leaveService.restore()
          if (method === 'restore') return { ok: true, ...restored }
        }
        return { ok: true, ...(await leaveService[method](payload)) }
      }
      catch (error) { return { ok: false, error: error.message || String(error) } }
    })
  }

  // 读某天北森首打卡并换算成上班时间档位：填报页进页面、改日期时自动带出。
  // 复用一键请假的通道；未连接或读不到时由页面沿用默认值，不阻断填报。
  ipcMain.handle('fill:firstCard', async (_e, date) => {
    try {
      const firstCard = await readFirstCard(leaveAdapter, String(date || ''))
      const workStart = (store.load().zentao || {}).workStart
      return { ok: true, date: String(date || ''), firstCard, startTime: firstCard ? fillService.workStartForCard(firstCard, workStart) : '' }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
}

module.exports = { registerLeaveIpc }
