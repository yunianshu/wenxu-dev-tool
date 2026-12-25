/** 活动报告的导出（Markdown 另存为）与历史记录 IPC。 */
const { app, ipcMain, dialog } = require('electron')
const path = require('path')
const fs = require('fs')
const reportHistory = require('../report-history')
const { getMainWindow } = require('../main-window')

function registerReportIpc() {
  // 报告导出
  ipcMain.handle('report:save', async (_e, { defaultName, content }) => {
    const mainWindow = getMainWindow()
    const r = await dialog.showSaveDialog(mainWindow, {
      title: '保存 Markdown',
      defaultPath: path.join(app.getPath('documents'), defaultName),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    if (r.canceled || !r.filePath) return { saved: false }
    try {
      fs.writeFileSync(r.filePath, content, 'utf8')
      return { saved: true, path: r.filePath }
    } catch (err) {
      return { saved: false, error: err.message }
    }
  })

  // 报告历史
  ipcMain.handle('report:saveAuto', (_e, payload) => reportHistory.save(payload))
  ipcMain.handle('report:listHistory', () => reportHistory.list())
  ipcMain.handle('report:readHistory', (_e, id) => reportHistory.read(id))
  ipcMain.handle('report:deleteHistory', (_e, id) => reportHistory.remove(id))
}

module.exports = { registerReportIpc }
