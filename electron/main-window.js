/**
 * 主窗口与托盘：窗口创建、关闭行为（询问 / 最小化到托盘 / 直接退出）、托盘菜单、向渲染层广播，
 * 以及窗口控制 / 目录与文件选择 / 剪贴板的 IPC。窗口实例由本模块持有，其他模块经 getMainWindow() 读取。
 */
const { app, BrowserWindow, ipcMain, dialog, Menu, clipboard, Tray, nativeImage } = require('electron')
const path = require('path')
const store = require('./store')

let mainWindow

/** 真正退出中（托盘退出 / 关闭对话框选退出 / app.quit）：close 事件直接放行 */
let isQuitting = false
/** 系托盘实例（关闭最小化后窗口的唯一常驻入口） */
let tray = null

/** 显示并聚焦主窗口（托盘双击 / 菜单 / 二次启动唤起） */
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  if (process.env.SMOKE_EXIT_MS) console.log('[SMOKE][win-shown]')
}

/** 隐藏窗口到托盘（关闭行为的默认动作；程序继续后台运行） */
function hideToTray() {
  mainWindow.hide()
  if (process.env.SMOKE_EXIT_MS) console.log('[SMOKE][win-hidden]')
}

/** 关闭询问状态：渲染层弹 Element Plus 风格询问框（与项目 UI 一致），结果经 win:closeConfirm 回传 */
let pendingAskClose = false
let askCloseTimer = null

/** 关闭窗口前询问用户：默认最小化到托盘（程序继续后台运行），可选直接退出（close 事件已 preventDefault） */
function askOnClose() {
  // 防重入：询问框已开着时（用户连续点 × / Alt+F4）只保留一次询问
  if (pendingAskClose) return
  pendingAskClose = true
  // 渲染层无响应兜底（页面卡死/未就绪）：按默认语义最小化，绝不直接杀死程序
  askCloseTimer = setTimeout(() => {
    if (!pendingAskClose) return
    pendingAskClose = false
    hideToTray()
  }, 8000)
  broadcast('win:askClose')
}

/** 创建系统托盘：最小化到托盘后的常驻入口（显示窗口 / 退出） */
function createTray() {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'tray-icon.png')
    : path.join(__dirname, '../build/icon.png')
  try {
    const image = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
    if (image.isEmpty()) throw new Error(`托盘图标为空：${iconPath}`)
    tray = new Tray(image)
    tray.setToolTip('Personnel PLM（后台运行中）')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => showMainWindow() },
      { type: 'separator' },
      { label: '退出程序', click: () => { isQuitting = true; app.quit() } },
    ]))
    // Windows 习惯：双击托盘图标直接唤起窗口
    tray.on('double-click', () => showMainWindow())
  } catch (e) {
    // Linux 无托盘支持等场景：不创建托盘，二次启动实例仍可通过单实例锁唤起窗口
    console.error('[tray] 托盘创建失败（最小化功能仍可用）', e.message)
  }
}

/** 向主窗口广播事件（预热等主进程主动任务无 sender，统一走此通道） */
function broadcast(channel, payload) {
  const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null
  if (wc) { try { wc.send(channel, payload) } catch { /* noop */ } }
}

/**
 * 创建主窗口。startBackgroundTasks 由入口注入：窗口加载完成后的兜底计时要用它启动仓库预热
 * （后台任务模块反过来依赖本模块的 broadcast，这里不能再依赖它，否则成环）。
 */
function createWindow({ startBackgroundTasks }) {
  const smokeWidth = Number(process.env.SMOKE_WIDTH) || 1320
  const smokeHeight = Number(process.env.SMOKE_HEIGHT) || 860
  mainWindow = new BrowserWindow({
    // 仅在隔离的界面验收中隐藏窗口，截图不抢占用户桌面。
    show: !(process.env.SMOKE_EXIT_MS && process.env.SMOKE_HIDDEN === '1'),
    width: smokeWidth,
    height: smokeHeight,
    frame: false, // 无边框：原生标题栏隐藏，最小化/最大化/关闭由顶栏自定义按钮承担
    minWidth: 1080,
    minHeight: 700,
    title: 'Personnel PLM',
    icon: app.isPackaged
      ? path.join(process.resourcesPath, 'tray-icon.png')
      : path.join(__dirname, '../build/icon.png'),
    autoHideMenuBar: true,
    backgroundColor: '#f5f7fa',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  // 最大化状态同步给渲染层（自定义标题栏按钮图标切换）
  mainWindow.on('maximize', () => broadcast('win:maximized', true))
  mainWindow.on('unmaximize', () => broadcast('win:maximized', false))

  // 关闭行为拦截：ask（默认，弹询问框）/ minimize（直接最小化到托盘）/ quit（直接退出）；
  // 真正退出（托盘退出 / 询问框选退出 / app.quit）时 isQuitting 已置位，直接放行
  mainWindow.on('close', (event) => {
    if (isQuitting) return
    const action = store.load().closeAction
    if (action === 'quit') return
    event.preventDefault()
    if (action === 'minimize') {
      hideToTray()
      return
    }
    askOnClose()
  })

  // 沉浸全屏：窗口全屏状态是唯一真源，渲染层据此隐藏应用外壳
  mainWindow.on('enter-full-screen', () => broadcast('win:fullscreen', true))
  mainWindow.on('leave-full-screen', () => broadcast('win:fullscreen', false))

  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) {
    mainWindow.loadURL(devUrl)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }

  // 兜底：渲染层首帧上报缺失（页面异常/无渲染层场景）时，窗口加载完成后自行启动后台任务，
  // 不能因为少了一个上报就让预热永不启动
  mainWindow.webContents.once('did-finish-load', () => {
    const timer = setTimeout(() => startBackgroundTasks('兜底计时'), BACKGROUND_FALLBACK_MS)
    if (timer.unref) timer.unref()
  })
}

/** 渲染层首帧兜底等待上限：渲染层异常未上报时，主进程自行启动后台任务（可注入，便于自测） */
const BACKGROUND_FALLBACK_MS = Number(process.env.BACKGROUND_FALLBACK_MS) > 0
  ? Number(process.env.BACKGROUND_FALLBACK_MS)
  : 8000

/** 当前主窗口（可能尚未创建或已销毁，调用方自行判空） */
function getMainWindow() {
  return mainWindow
}

/** 标记真正退出中：此后各窗口的 close 事件直接放行，不再弹询问框 */
function markQuitting() {
  isQuitting = true
}

/** 窗口控制、目录与文件选择、剪贴板 */
function registerWindowIpc() {
  // 窗口控制（无边框窗口的自定义标题栏按钮）
  ipcMain.handle('win:minimize', () => mainWindow && mainWindow.minimize())
  ipcMain.handle('win:toggleMaximize', () => {
    if (!mainWindow) return false
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
    return mainWindow.isMaximized()
  })
  ipcMain.handle('win:close', () => mainWindow && mainWindow.close())
  // 渲染层询问框（win:askClose 广播）的结果回传：action=minimize|quit，remember 时写入偏好
  ipcMain.handle('win:closeConfirm', (_e, payload) => {
    clearTimeout(askCloseTimer)
    const wasPending = pendingAskClose
    pendingAskClose = false
    const action = payload && payload.action
    // 非 pending（超时兜底已执行 / 伪造回传）一律忽略，不重复执行
    if (!wasPending) return { ok: false }
    // 取消（询问框 × / ESC）：只清掉上面的超时兜底，窗口原样保留
    if (action === 'cancel') return { ok: true }
    if (action !== 'minimize' && action !== 'quit') return { ok: false }
    if (payload.remember) {
      const cfg = store.load()
      cfg.closeAction = action
      if (store.save(cfg) !== true) console.error('[close] 关闭行为偏好写入失败（下次仍会询问）')
    }
    if (action === 'minimize') hideToTray()
    else { isQuitting = true; app.quit() }
    return { ok: true }
  })
  ipcMain.handle('win:isMaximized', () => !!(mainWindow && mainWindow.isMaximized()))
  // 全屏开关（Harness 沉浸模式）：返回窗口实际状态，避免渲染层与窗口状态不一致
  ipcMain.handle('win:setFullScreen', (_e, flag) => {
    if (!mainWindow) return false
    mainWindow.setFullScreen(!!flag)
    return mainWindow.isFullScreen()
  })
  ipcMain.handle('win:isFullScreen', () => !!(mainWindow && mainWindow.isFullScreen()))

  // 目录选择
  ipcMain.handle('dialog:pickDirectory', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  })

  // 文件选择（如 SSH 私钥）
  ipcMain.handle('dialog:pickFile', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'] })
    return r.canceled ? null : r.filePaths[0]
  })

  // 剪贴板（写：选区复制等；读：终端 Ctrl+V 粘贴 —— 无菜单 Electron 下浏览器
  // 不派发原生 paste 事件，宿主要自己读剪贴板喂给 xterm，见 TerminalPane）
  ipcMain.handle('clipboard:write', (_e, text) => {
    if (text) clipboard.writeText(String(text))
    return true
  })
  ipcMain.handle('clipboard:read', () => clipboard.readText())
}

module.exports = { createWindow, createTray, showMainWindow, broadcast, getMainWindow, markQuitting, registerWindowIpc }
