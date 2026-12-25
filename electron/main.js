/**
 * 主进程入口：数据目录与单实例、应用就绪后的装配（窗口 / 托盘 / IPC / 冒烟钩子）与退出清理。
 * 窗口与托盘见 main-window.js，仓库预热与 Git 活动源 IPC 见 git-activity.js，
 * 各功能的 IPC 按通道前缀放在 ipc/ 目录，冒烟钩子见 smoke-hooks.js。
 */
const { app, BrowserWindow, Menu } = require('electron')
const path = require('path')
const fs = require('fs')
const gitService = require('./git-client')
const ptyService = require('./pty-service')
const { createWindow, createTray, showMainWindow, getMainWindow, markQuitting, registerWindowIpc } = require('./main-window')
const { startBackgroundTasks, registerGitIpc } = require('./git-activity')
const { installSmokeHooks } = require('./smoke-hooks')
const { registerConfigIpc } = require('./ipc/config-ipc')
const { registerReportIpc } = require('./ipc/report-ipc')
const { registerAiIpc } = require('./ipc/ai-ipc')
const { registerProjectsIpc } = require('./ipc/projects-ipc')
const { registerTerminalIpc } = require('./ipc/terminal-ipc')
const { registerDeployIpc } = require('./ipc/deploy-ipc')
const { registerLeaveIpc } = require('./ipc/leave-ipc')
const { registerFillIpc } = require('./ipc/fill-ipc')

// 统一数据目录为 ASCII 固定值，与产品显示名（productName，可中文）解耦：
// dev / 打包 GUI / 无头 CLI 三模式共用同一份配置，改名或换产品名不丢数据
app.setPath('userData', process.env.PROJECT_MANAGER_USER_DATA || path.join(app.getPath('appData'), 'dev-project-manager'))

// 冒烟自动化依赖稳定的定时器时序：窗口被遮挡/失焦时 Chromium 会强制节流渲染层
// 的链式 setTimeout（最严 1 次/分钟），SMOKE_EVAL 的轮询会停滞到超出退出时限，
// 表现为「取不到渲染层结果」。必须在 app ready 前关闭这些节流（仅冒烟模式）。
if (process.env.SMOKE_EXIT_MS) {
  app.commandLine.appendSwitch('disable-background-timer-throttling')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
}

// 一次性迁移：旧版本默认数据目录 %APPDATA%/git-report-desktop（更名前）。
// 仅在新目录还没有任何配置、且未通过 PROJECT_MANAGER_USER_DATA 显式指定数据目录时，
// 把旧数据文件复制过来（复制而非移动，旧目录保留作备份）。
if (!process.env.PROJECT_MANAGER_USER_DATA) {
  try {
    const legacyDir = path.join(app.getPath('appData'), 'git-report-desktop')
    const currentDir = app.getPath('userData')
    const legacyFiles = ['config.json', 'deploy-projects.json', 'deploy-history.json', 'reports.json']
    const legacyDirs = ['reports', 'deploy-logs']
    if (legacyDir !== currentDir && fs.existsSync(path.join(legacyDir, 'config.json')) && !fs.existsSync(path.join(currentDir, 'config.json'))) {
      fs.mkdirSync(currentDir, { recursive: true })
      for (const f of legacyFiles) {
        const src = path.join(legacyDir, f)
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(currentDir, f))
      }
      for (const d of legacyDirs) {
        const src = path.join(legacyDir, d)
        if (fs.existsSync(src)) fs.cpSync(src, path.join(currentDir, d), { recursive: true })
      }
      console.log('[migrate] 已从旧数据目录 git-report-desktop 迁移配置')
    }
  } catch (e) {
    console.error('[migrate] 旧数据目录迁移失败（不影响启动）', e.message)
  }
}

// 关闭行为（最小化到托盘）配套单实例锁：进程常驻托盘后再次启动应唤起已有窗口，
// 而不是双开第二个实例（冒烟自动化同样参与抢锁，保持与真实运行一致的行为）。
const gotSingleLock = app.requestSingleInstanceLock()
if (!gotSingleLock) {
  app.quit()
} else {
  // 已有实例常驻（含最小化到托盘）时，再次启动直接唤起已有窗口
  app.on('second-instance', () => showMainWindow())
}

/** 接线全部 IPC。顺序沿用原先 registerIpc 内的先后：各功能模块的 setEventSink / setEmitter 等接线次序不变。 */
function registerIpc() {
  registerWindowIpc()
  registerConfigIpc()
  registerGitIpc()
  registerReportIpc()
  registerAiIpc()
  registerProjectsIpc()
  registerTerminalIpc()
  registerDeployIpc()
  registerLeaveIpc()
  registerFillIpc()
}

app.whenReady().then(() => {
  // 抢锁失败的第二实例已在上方 app.quit()，不再初始化任何窗口/服务
  if (!gotSingleLock) return
  // 移除默认应用菜单栏（File/Edit/View/Window/Help）
  Menu.setApplicationMenu(null)
  registerIpc()
  createWindow({ startBackgroundTasks })
  createTray() // 托盘常驻入口：窗口最小化到托盘后从这里恢复/退出
  // 仓库预热与内置 Harness 都不在这里启动：统一推迟到「渲染层首帧已绘制」之后
  // （渲染层经 app:uiReady 上报，见 startBackgroundTasks），避免与首屏渲染抢占主进程
  installSmokeHooks(getMainWindow())
  app.on('activate', () => {
    // macOS Dock 点击：窗口在（可能被最小化到托盘）则唤起，没有则新建
    if (BrowserWindow.getAllWindows().length === 0) createWindow({ startBackgroundTasks })
    else showMainWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// 关闭软件即关闭 git 工作进程与终端会话（stop 均为同步的进程终止，可安全用于退出钩子）
// before-quit 同时标记退出中（markQuitting）：此后各窗口的 close 事件直接放行，不再弹询问框
app.on('before-quit', () => { markQuitting(); gitService.stop(); ptyService.stop() })
app.on('will-quit', () => { gitService.stop(); ptyService.stop() })
process.on('exit', () => { gitService.stop(); ptyService.stop() })
