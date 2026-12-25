/** 一键部署（OneDeploy）IPC：服务器与部署配置、发布 / 回滚 / 发布历史、数据库备份，以及 AI 部署助手。 */
const { ipcMain } = require('electron')
const deployService = require('../deploy/deploy-service')
const deployProjects = require('../deploy/deploy-projects')
const deployHistory = require('../deploy/history')
const releaseNotes = require('../deploy/release-notes')
const aiDeploy = require('../deploy/ai-deploy')
const { broadcast } = require('../main-window')

function registerDeployIpc() {
  // ─── 一键部署模块（OneDeploy） ───
  deployService.setEmitter((ch, payload) => broadcast(ch, payload))
  ipcMain.handle('deploy:projects:list', () => deployProjects.list())
  ipcMain.handle('deploy:projects:save', (_e, p) => p?.id && deployService.isBusy(p.id) ? { ok: false, error: '该项目的部署任务进行中，请完成后保存配置' } : deployProjects.save(p))
  ipcMain.handle('deploy:projects:copyConfig', (_e, args) => args?.toProjectId && deployService.isBusy(args.toProjectId) ? { ok: false, error: '该项目的部署任务进行中，请完成后复制配置' } : deployProjects.copyConfig(args))
  ipcMain.handle('deploy:projects:remove', (_e, id) => id && deployService.isBusy(id) ? { ok: false, error: '该项目的部署任务进行中，请完成后删除配置' } : deployProjects.remove(id))
  ipcMain.handle('deploy:servers:list', () => deployProjects.listServers())
  ipcMain.handle('deploy:servers:save', (_e, server) => deployService.isBusy() ? { ok: false, error: '发布进行中，请完成后修改服务器' } : deployProjects.saveServer(server))
  ipcMain.handle('deploy:servers:remove', (_e, id) => deployService.isBusy() ? { ok: false, error: '发布进行中，请完成后修改服务器' } : deployProjects.removeServer(id))
  ipcMain.handle('deploy:detectVersion', (_e, project) => deployService.resolveVersion(project || {}))
  ipcMain.handle('deploy:testConnection', async (_e, { projectId, targetId }) => {
    try {
      const info = await deployService.testConnection(projectId, targetId)
      return { ok: true, ...info }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:run', async (_e, { projectId, targetId, requestId, releasePlan }) => {
    try {
      const record = await deployService.run(projectId, targetId, requestId, releasePlan)
      return { ok: record.status === 'success', record }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:cancel', (_e, args) => deployService.cancel(args?.projectId, args?.runId))
  ipcMain.handle('deploy:releases', async (_e, { projectId, targetId }) => {
    try {
      const info = await deployService.listReleases(projectId, targetId)
      return { ok: true, ...info }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:rollback', async (_e, { projectId, targetId, version, requestId }) => {
    try {
      const record = await deployService.rollback(projectId, version, targetId, requestId)
      return { ok: record.status === 'success', record }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:history:list', (_e, projectId) => deployHistory.list(projectId))
  // 环境同步：把源环境（如测试）正在运行的版本发布到目标环境（如正式），可选同步数据库
  ipcMain.handle('deploy:promote:preview', async (_e, { projectId, sourceTargetId, destTargetId } = {}) => {
    try {
      return await deployService.promotePreview(projectId, { sourceTargetId, destTargetId })
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:promote', async (_e, { projectId, sourceTargetId, destTargetId, options, requestId } = {}) => {
    try {
      const record = await deployService.promote(projectId, { sourceTargetId, destTargetId, options, requestId })
      return { ok: record.status === 'success', record }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:history:readLog', (_e, logFile) => deployHistory.readLog(logFile))
  ipcMain.handle('deploy:history:clear', (_e, { projectId, targetId } = {}) => deployHistory.clear(projectId, targetId))
  // 更新内容：按提交记录生成通俗中文说明（AI 优先、失败退回本地整理）
  ipcMain.handle('deploy:history:summarize', async (_e, { recordId, refresh } = {}) => {
    try {
      return await releaseNotes.summarizeRecord(recordId, { refresh: refresh === true })
    } catch (err) {
      return { ok: false, summary: '', source: '', error: (err && err.message) || String(err) }
    }
  })
  // 给某次发布打 Git 标签（标签名默认 v+版本号；已存在同名标签时如实返回 existed，不覆盖）
  ipcMain.handle('deploy:history:tag', async (_e, { recordId, tag } = {}) => {
    try {
      const record = deployHistory.get(recordId)
      if (!record) return { ok: false, error: '发布记录不存在' }
      const project = deployProjects.list().find((p) => p.id === record.projectId)
      if (!project) return { ok: false, error: '项目配置不存在，无法定位本地仓库' }
      const name = String(tag || '').trim() || releaseNotes.defaultTagName(record.version)
      if (!name) return { ok: false, error: '版本号为空，无法自动生成标签名，请手动填写' }
      const r = await releaseNotes.createTag(project.localPath, name, record.gitHead)
      // 打标签成功后把标签写回历史：下一次发布可直接以该标签为采集起点，界面也据此显示
      if (r && r.ok) deployHistory.update(recordId, { gitTag: r.tag, gitTagError: '' })
      return r
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  // 数据库备份：列出服务器 backups/ 下的 pg_dump 备份并支持一键恢复
  ipcMain.handle('deploy:dbBackups', async (_e, { projectId, targetId }) => {
    try {
      return { ok: true, ...(await deployService.listDbBackups(projectId, targetId)) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:dbRestore', async (_e, { projectId, targetId, fileName, requestId }) => {
    try {
      const record = await deployService.restoreDbBackup(projectId, targetId, fileName, requestId)
      return { ok: record.status === 'success', record }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  // AI 部署助手（新项目首次接入部署：体检 → 生成部署文件 → 套用配置）
  ipcMain.handle('deploy:ai:scanLocal', (_e, { projectId }) => {
    try {
      const project = deployProjects.list().find((p) => p.id === projectId)
      if (!project) return { ok: false, error: '项目配置不存在，请先保存项目' }
      return { ok: true, local: aiDeploy.scanLocal(project) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:ai:scanRemote', async (_e, { projectId, targetId }) => {
    try {
      const project = deployProjects.list().find((p) => p.id === projectId)
      if (!project) return { ok: false, error: '项目配置不存在，请先保存项目' }
      const target = (project.targets || []).find((t) => t.id === targetId) || project.targets[0]
      const remote = await aiDeploy.scanRemote(project, target)
      return { ok: true, remote }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:ai:diagnose', async (_e, { projectId, targetId }) => {
    try {
      return { ok: true, ...(await aiDeploy.diagnose(projectId, targetId)) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:ai:writeFiles', (_e, { projectId, files, options }) => {
    try {
      if (projectId && deployService.isBusy(projectId)) return { ok: false, error: '该项目的部署任务进行中，请完成后写入文件' }
      return { ok: true, ...aiDeploy.writeFiles(projectId, files, options) }
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:ai:generateFiles', async (_e, { projectId, targetId, plan }) => {
    try {
      return await aiDeploy.generateFiles(projectId, targetId, plan)
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:ai:generateFile', async (_e, { projectId, targetId, req }) => {
    try {
      return await aiDeploy.generateFileContent(projectId, targetId, req)
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
  ipcMain.handle('deploy:ai:apply', (_e, { projectId, targetId, plan }) => {
    try {
      if (projectId && deployService.isBusy(projectId)) return { ok: false, error: '该项目的部署任务进行中，请完成后套用方案' }
      return aiDeploy.applyPlan(projectId, targetId, plan)
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) }
    }
  })
}

module.exports = { registerDeployIpc }
