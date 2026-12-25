/** 配置读写 IPC：界面偏好（独立文件落盘）与应用配置；「显示汉印密码」只接受主窗口主框架的调用。 */
const { ipcMain } = require('electron')
const path = require('path')
const { pathToFileURL } = require('node:url')
const gitService = require('../git-client')
const store = require('../store')
const uiPrefs = require('../ui-prefs')
const { getMainWindow } = require('../main-window')
const { warmupPipeline } = require('../git-activity')

function registerConfigIpc() {
  // 界面偏好（侧栏收起等纯外观状态）：独立文件落盘，不被设置页的整份配置回写覆盖
  ipcMain.handle('ui:prefsLoad', () => uiPrefs.load())
  ipcMain.handle('ui:prefsSave', (_e, prefs) => uiPrefs.save(prefs))

  // 配置
  ipcMain.handle('config:load', () => store.load())
  ipcMain.handle('config:showHanprintPassword', (event) => {
    const mainWindow = getMainWindow()
    const denied = { ok: false, error: '请在主窗口查看汉印密码' }
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return denied
    // Tauri 在宿主校验调用窗口，Electron 只接受本应用的主框架。
    if (process.env.PLM_NODE_BACKEND !== '1') {
      const expected = new URL(process.env.ELECTRON_RENDERER_URL || pathToFileURL(path.join(__dirname, '../../dist/index.html')))
      if (!mainWindow.isFocused() || event.senderFrame !== event.sender.mainFrame ||
          event.senderFrame?.url.split(/[?#]/)[0] !== expected.href.split(/[?#]/)[0]) return denied
    }
    try {
      const password = store.getHanprintPwd()
      if (!password) return { ok: false, error: '未找到可用的汉印密码，请重新输入并保存' }
      return { ok: true, password }
    } catch {
      return { ok: false, error: '无法显示已保存的汉印密码' }
    }
  })
  ipcMain.handle('config:save', (_e, cfg) => {
    // 变更判定必须在写盘之前取基线：save 之后两次 load 读到的是同一份盘上内容，永远判定为「未变化」
    const before = store.load()
    const r = store.save(cfg)
    if (r !== true) return { ok: false, error: '配置写入失败（数据目录只读或磁盘异常），修改未保存' }
    // 根目录/排除规则变化 → 失效扫描缓存并重新预热（新配置的仓库列表与提交即时就绪）
    const sig = (c) => JSON.stringify([c.roots || [], (c.excludes || []).slice().sort()])
    if (sig(before) !== sig(store.load())) {
      gitService.invalidateScanCache().catch((err) => console.error('[git] 扫描缓存失效失败：', err.message))
      warmupPipeline()
    }
    return { ok: true }
  })
}

module.exports = { registerConfigIpc }
