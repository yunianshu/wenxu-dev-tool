/** 终端 IPC：在项目目录打开系统终端、终端工作台（pty 会话与布局）、本地调试脚本与「打开所在目录」。 */
const { ipcMain, shell } = require('electron')
const fs = require('fs')
const terminalService = require('../terminal-service')
const ptyService = require('../pty-service')
const terminalLayout = require('../terminal-layout')
const localDebugService = require('../local-debug-service')
const { broadcast } = require('../main-window')

function registerTerminalIpc() {
  // 在项目目录打开系统终端（Windows 为 PowerShell）
  ipcMain.handle('terminal:open', (_e, dir) => {
    try {
      // 只回传可克隆字段（child 进程对象不可结构化克隆）
      const { cwd, child } = terminalService.openTerminal(dir)
      return { ok: true, cwd, pid: child?.pid }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })

  // ─── 终端工作台（内嵌真终端：一窗格 = 一个会话，同一项目可开多窗格） ───
  ptyService.setEmitter((ch, payload) => broadcast(ch, payload))
  // 会话表在主进程常驻，渲染层切页只销毁视图，进程与输出都还在
  ipcMain.handle('terminal:shellOptions', () => {
    try {
      return { ok: true, options: ptyService.shellOptions() }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err), options: [] }
    }
  })
  ipcMain.handle('terminal:create', (_e, options) => {
    try {
      return { ok: true, session: ptyService.create(options || {}) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('terminal:list', () => {
    try {
      return { ok: true, sessions: ptyService.list() }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err), sessions: [] }
    }
  })
  // attach 一次性取回会话信息 + 回放输出（切回页面恢复画面用）
  ipcMain.handle('terminal:attach', (_e, sessionId) => {
    try {
      return { ok: true, ...ptyService.attach(sessionId) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('terminal:write', (_e, { sessionId, data }) => {
    try {
      ptyService.write(sessionId, data)
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('terminal:resize', (_e, { sessionId, cols, rows }) => {
    try {
      return { ok: true, applied: ptyService.resize(sessionId, cols, rows) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('terminal:close', (_e, sessionId) => {
    try {
      return { ok: true, closed: ptyService.close(sessionId) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  // 多窗口布局：窗格顺序 + 绑定项目 + shell 选择 + 分屏比例，独立文件持久化
  ipcMain.handle('terminal:layoutGet', () => {
    try {
      return { ok: true, layout: terminalLayout.load() }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('terminal:layoutSave', (_e, layout) => {
    try {
      return terminalLayout.save(layout)
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('terminal:layoutClear', () => {
    try {
      return terminalLayout.clear()
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })

  // 本地调试：探测 / 运行 / 生成项目根目录 start.bat
  ipcMain.handle('debug:status', (_e, dir) => {
    try {
      return { ok: true, ...localDebugService.status(dir) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('debug:run', (_e, dir) => {
    try {
      const { cwd, batPath } = localDebugService.run(dir)
      return { ok: true, cwd, batPath }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('debug:generate', (_e, dir) => {
    try {
      return { ok: true, ...localDebugService.generate(dir) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })

  // 系统
  ipcMain.handle('shell:openPath', (_e, p) => {
    if (p && fs.existsSync(p)) {
      shell.showItemInFolder(p)
      return { ok: true }
    }
    return { ok: false } // 目标不存在时必须告知调用方，否则点击「打开目录」毫无反馈
  })
}

module.exports = { registerTerminalIpc }
