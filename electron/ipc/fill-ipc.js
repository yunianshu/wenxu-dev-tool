/** 一键填报 IPC（Git 提交 → 工时计划 → 汉印或禅道工时）；首打卡读取在 leave-ipc.js（复用请假通道）。 */
const { ipcMain } = require('electron')
const fillService = require('../fill-service')
const zentaoService = require('../zentao-service')
const hanprintService = require('../hanprint-service')

function registerFillIpc() {
  // ─── 一键填报模块（Git 提交 → 工时计划 → 汉印或禅道工时） ───

  ipcMain.handle('fill:plan', async (_e, payload) => {
    try {
      return { ok: true, ...(await fillService.plan(payload)) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('fill:submit', async (_e, payload) => {
    try {
      return { ok: true, ...(await fillService.submit(payload)) }
    } catch (err) {
      // code/leftovers：本次未包含的旧工时需渲染层确认后带 cleanupLeftovers 重试
      return { ok: false, error: (err && err.message) || String(err), code: err && err.code, leftovers: err && err.leftovers, logAt: err && err.logAt }
    }
  })
  // 提交记录（fill-log 留痕摘要）与按记录重新提交（重放存档载荷，已有记录按 ID 更新覆盖）
  ipcMain.handle('fill:log', (_e, limit) => {
    try {
      return { ok: true, entries: fillService.listLog(limit) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('fill:resubmit', async (_e, input, legacyOptions) => {
    try {
      const { at, options } = typeof input === 'string' ? { at: input, options: legacyOptions } : input
      return { ok: true, ...(await fillService.resubmit(at, options)) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err), code: err && err.code, leftovers: err && err.leftovers, logAt: err && err.logAt }
    }
  })
  // 删除一条提交记录（仅移除留痕，已写入平台的工时不受影响）
  ipcMain.handle('fill:log:delete', (_e, at) => {
    try {
      return { ok: true, ...fillService.removeLog(at) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  // 工时记录页签：禅道（已绑定任务）/ 汉印（按日）只读查询
  ipcMain.handle('fill:records', async (_e, payload) => {
    try {
      return { ok: true, ...(await fillService.records(payload)) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('fill:ztTasks', async () => {
    try {
      // 绑定任务用：进行中 + 近一个月完成的（完成后仍可能要补填工时）
      const tasks = await zentaoService.ensureClient().then((c) => c.myTaskOptions())
      return { ok: true, tasks }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('fill:testLogin', async (_e, opts) => {
    try {
      await zentaoService.ensureClient(zentaoService.normalizeOverrides(opts))
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('fill:hpTest', async (_e, opts) => {
    try {
      await hanprintService.ensureClient(hanprintService.normalizeOverrides(opts))
      return { ok: true }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('fill:bindings', (_e, platform) => fillService.listBindings(platform))
  ipcMain.handle('fill:bind', (_e, { projectId, taskId, taskName, platform, taskKey }) => {
    try {
      return { ok: true, binding: fillService.bindProject(projectId, taskId, taskName, platform, taskKey) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('fill:unbind', (_e, input, legacyPlatform) => {
    try {
      const { projectId, platform } = typeof input === 'object' ? input : { projectId: input, platform: legacyPlatform }
      return { ok: fillService.unbindProject(projectId, platform) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
}

module.exports = { registerFillIpc }
