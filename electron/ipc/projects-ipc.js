/** 项目中心与快捷导航的 IPC。 */
const { app, ipcMain, shell } = require('electron')
const path = require('path')
const projectService = require('../project-service')
const deployService = require('../deploy/deploy-service')

function registerProjectsIpc() {
  // 项目中心：项目是 AI、活动报告与部署共享的一等上下文
  ipcMain.handle('projects:list', () => projectService.list())
  ipcMain.handle('projects:save', (_e, project) => project?.id && deployService.isBusy(project.id) ? { ok: false, error: '该项目的部署任务进行中，请完成后修改项目' } : projectService.save(project))
  ipcMain.handle('projects:remove', (_e, projectId) => deployService.isBusy(projectId) ? { ok: false, error: '该项目的部署任务进行中，请完成后删除项目' } : projectService.remove(projectId))

  // 快捷导航仅在打开页面时读取本机 Chrome 数据。
  const navigation = require('../chrome-navigation')
  const navigationFile = path.join(app.getPath('userData'), 'chrome-navigation.json')
  ipcMain.handle('navigation:load', () => navigation.loadNavigation(navigationFile))
  ipcMain.handle('navigation:update', (_event, change) => navigation.updateNavigation(navigationFile, change))
  ipcMain.handle('navigation:open', (_event, url) => navigation.openSite(navigationFile, url, shell))
}

module.exports = { registerProjectsIpc }
