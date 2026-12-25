/**
 * 部署任务登记 —— 同项目互斥；共用宿主机或本地目录的操作按提交顺序排队。
 * withRun 负责一次任务从登记、排队、取消、断连到写历史的完整生命周期，
 * 各业务流程（发布 / 回滚 / 数据库恢复 / 环境同步）只实现传入的 execute。
 */
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const ssh = require('./ssh-service')
const projects = require('./deploy-projects')
const history = require('./history')
const outputCleanup = require('./output-cleanup')
const releaseNotes = require('./release-notes')
const { emit, ts } = require('./deploy-events')
const { getTarget, safeVersion } = require('./deploy-config')
const { killTree } = require('./local-command')

/** 发布阶段；直接挂载的数据在启动前同步，导入钩子在应用健康后执行。 */
const STAGES = [
  { id: 'check', label: '检查项目' },
  { id: 'package', label: '项目打包' },
  { id: 'upload', label: '上传文件' },
  { id: 'backup', label: '备份服务器' },
  { id: 'extract', label: '解压新版本' },
  { id: 'build', label: 'Docker构建' },
  { id: 'start', label: '启动服务' },
  { id: 'health', label: '健康检查' },
  { id: 'openclaw', label: 'OpenClaw 同步' },
  { id: 'datasync', label: '数据同步' },
]

const activeRuns = new Map()
const cleanups = new Map()

function newStageTracker(publish) {
  const state = Object.fromEntries(STAGES.map((s) => [s.id, { status: 'waiting', durationMs: 0 }]))
  const order = STAGES.map((s) => s.id)
  const stage = (id, status, durationMs = 0) => publish('deploy:stage', { stage: id, status, durationMs })
  const end = (id, status, startedAt) => {
    if (state[id]) {
      state[id].status = status
      if (startedAt) state[id].durationMs = Date.now() - startedAt
      stage(id, status, state[id].durationMs)
    }
  }
  const begin = (id) => {
    if (!state[id]) return
    // 服务器脚本只发「阶段开始」标记、不发结束标记：后一阶段开始即说明排在前面的阶段已经完成。
    // 不在此收尾的话，前面所有阶段都会一直挂着 running，运行面板的「当前阶段」停在最先开始的那个
    for (const previous of order.slice(0, order.indexOf(id))) {
      if (state[previous].status === 'running') end(previous, 'success')
    }
    state[id].status = 'running'
    stage(id, 'running')
  }
  return { state, begin, end }
}

/** 断开一次任务用到的全部连接 */
function disconnect(operation) {
  ssh.close(operation.conn)
  for (const conn of operation.auxConns || []) ssh.close(conn)
}

/** 无项目 id 的旧调用仅在任务唯一时可取消，避免误伤其他项目。 */
function cancel(projectId, runId) {
  if (!projectId && activeRuns.size > 1) return { ok: false, error: '请指定要取消发布的项目' }
  const operation = projectId ? activeRuns.get(projectId) : activeRuns.values().next().value
  if (!operation || (runId && operation.id !== runId)) return { ok: false, error: '该发布任务已结束' }
  if (operation.controller.signal.aborted) return { ok: true }
  operation.controller.abort()
  if (operation.pkgChild) killTree(operation.pkgChild)
  // 服务器脚本执行中改为向服务器发取消请求：只断开连接并不能停掉服务器上的构建，发布脚本还会继续切换版本。
  // 等到答复再决定是否断开（见 runDeployment 的 requestRemoteCancel）。
  if (operation.requestCancel) requestCancel(operation)
  else disconnect(operation)
  return { ok: true }
}

/** 请求服务器在安全点停止发布；operation.requestCancel 由 runDeployment 在服务器脚本执行期间提供。 */
function requestCancel(operation) {
  if (!operation.requestCancel) return
  operation.cancelSettled = Promise.resolve(operation.requestCancel()).catch((error) => {
    operation.log('warn', `取消请求处理失败：${(error && error.message) || error}`)
  })
}

function isBusy(projectId) {
  return projectId ? activeRuns.has(projectId) : activeRuns.size > 0
}

function workspaceKey(dir) {
  if (!dir) return ''
  let resolved = path.resolve(dir)
  try { resolved = fs.realpathSync.native(resolved) } catch { /* 路径错误由项目检查报告 */ }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** 发布结果先交付。仅传递目录和版本信息，后台任务不接触 SSH 配置和部署凭据。 */
async function cleanAfterRelease({ dir, record, publish, localArtifact }) {
  const started = Date.now()
  let job
  let report
  try {
    if (record.historyError || !dir || [...activeRuns.values()].some(run => run.dir === dir)) {
      throw new Error('无法独占项目目录或核实发布历史')
    }
    const configs = projects.list().map(p => ({ id: p.id, dir: workspaceKey(p.localPath), targets: p.targets, archiveOutput: p.deploy?.archiveOutput }))
    const shared = configs.filter(p => p.dir === dir)
    const ids = new Set(shared.map(p => p.id))
    if (!ids.has(record.projectId)) throw new Error('项目目录已变化')
    const protectedPaths = [
      ...configs.filter(p => !ids.has(p.id)).map(p => p.dir),
      ...shared.flatMap(p => p.targets.filter(t => t.dataSync?.enabled === true).map(t => t.dataSync.localDir)),
    ].filter(Boolean)
    const rows = history.list().filter(r => ids.has(r.projectId))
    if (!rows.some(r => r.id === record.id)) throw new Error('发布记录已清除')
    job = outputCleanup.start(dir, rows, protectedPaths, {
      localArtifact, archiveOutput: shared.every(p => p.archiveOutput === true),
    })
    cleanups.set(dir, job)
    report = await job.done
  } catch {
    report = { warning: '项目正忙、历史不可用或后台检查未完成' }
  } finally {
    if (job && cleanups.get(dir) === job) cleanups.delete(dir)
  }
  const level = report.warning ? 'warn' : 'info'
  const time = ts()
  const text = outputCleanup.summary(report, Date.now() - started)
  publish('deploy:log', { cleanup: true, level, text, ts: time })
  try {
    history.appendLog(record.logFile, `${time} [${level.toUpperCase()}] ${text}`)
    publish('deploy:history:updated', { cleanup: true, id: record.id })
  } catch { /* 用户已清空历史或磁盘不可写时，仍显示本次实时日志 */ }
}

/** 同项目互斥。共用宿主机或本地目录的操作按提交顺序执行。 */
async function withRun(projectId, targetId, type, execute, { version = '', requestId, releasePlan } = {}) {
  if (activeRuns.has(projectId)) throw new Error('该项目已有发布任务进行中，请等待完成或取消')
  const project = projects.list().find((p) => p.id === projectId)
  if (!project) throw new Error('项目配置不存在，请重新保存')
  const target = getTarget(project, targetId)
  if (!target) throw new Error('项目缺少部署目标，请先在配置中添加')
  if (releasePlan) {
    if (releasePlan.localPath !== project.localPath || releasePlan.host !== target.server.host
      || releasePlan.port !== (Number(target.server.port) || 22) || releasePlan.username !== (target.server.username || '')
      || releasePlan.remotePath !== target.remotePath) {
      throw new Error('部署地址或项目目录已变化，请刷新后重新确认发布')
    }
    if (releasePlan.versionOverride && (typeof releasePlan.versionOverride !== 'string' || !safeVersion(releasePlan.versionOverride))) {
      throw new Error('发布版本号无效')
    }
  }

  // 发布依赖本地历史确定提交范围，应在准备构建、连接服务器前发现损坏的历史。
  const anchor = type === 'deploy' ? releaseNotes.anchorFromRecords(history.list(projectId), projectId, target.id) : null
  const host = String(target.server.host || '').trim().toLowerCase().replace(/\.$/, '')
  const dir = type === 'db-restore' ? '' : workspaceKey(project.localPath)
  const blockers = [...activeRuns.values()].filter((other) =>
    (host && other.host === host) || (dir && other.dir === dir))
  const id = crypto.randomBytes(6).toString('hex')
  const controller = new AbortController()
  let release
  let clean = false
  const released = new Promise((resolve) => { release = resolve })
  const publish = (channel, payload) => emit(channel, { ...payload, projectId, targetId: target.id, runId: id, requestId })
  const tracker = type === 'db-restore' ? null : newStageTracker(publish)
  const record = {
    id, projectId, projectName: project.name, type, targetId: target.id, targetName: target.name,
    version, oldVersion: '', status: 'running', startedAt: Date.now(), finishedAt: 0, durationMs: 0,
    host: `${target.server.host}:${target.server.port}`, remotePath: target.remotePath,
    message: '', logFile: '', ...(tracker && { stages: tracker.state }),
  }
  const lines = []
  const operation = {
    id, host, dir, controller, released, conn: null, queued: blockers.length > 0,
    // 环境同步会同时连接源环境服务器；取消与收尾时一并关闭
    auxConns: [],
    project, target, record, tracker, publish, releasePlan, anchor,
    log(level, text) {
      const safeText = operation.redact ? operation.redact(text) : text
      const time = ts()
      lines.push(`${time} [${level.toUpperCase()}] ${safeText}`)
      publish('deploy:log', { level, text: safeText, ts: time })
    },
    finish(status, message) {
      record.status = status
      record.message = message && operation.redact ? operation.redact(message) : message || ''
    },
  }
  const notifyStatus = () => publish('deploy:status', { type, queued: operation.queued, startedAt: record.startedAt, targetName: target.name })
  activeRuns.set(projectId, operation)
  try {
    notifyStatus()
    if (operation.queued) {
      const { signal } = controller
      let wake
      const aborted = new Promise((resolve) => { wake = resolve })
      signal.addEventListener('abort', wake, { once: true })
      try {
        if (!signal.aborted) await Promise.race([Promise.all(blockers.map((other) => other.released)), aborted])
      } finally {
        signal.removeEventListener('abort', wake)
      }
      if (signal.aborted) operation.finish('canceled', '已取消排队，任务尚未执行')
      else {
        operation.queued = false
        notifyStatus()
      }
    }
    // 如上次清理仍在进行，让它在当前安全点让出目录，避免与新构建或回滚交叉删除。
    const cleanup = cleanups.get(dir)
    if (cleanup && record.status === 'running') {
      await cleanup.stop()
    }
    if (record.status === 'running') await execute(operation)
    clean = outputCleanup.isNewRelease(record) ||
      (project.deploy?.archiveOutput === true && type === 'deploy' && record.status === 'success')
    if (clean) {
      operation.log('info', '本地历史产物将在后台检查，清理结果将追加到本次发布日志')
    }
    record.finishedAt = Date.now()
    record.durationMs = record.finishedAt - record.startedAt
    // 远端操作已经结束，本地留痕故障不能改变部署结果或吞掉完成事件。
    try { record.logFile = history.writeLog(id, lines.join('\n')) }
    catch { record.historyError = '部署日志保存失败，请检查磁盘空间和文件权限' }
    try { history.add(record) }
    catch (error) { record.historyError = error.message }
  } finally {
    if (operation.cancelDrop) clearTimeout(operation.cancelDrop)
    disconnect(operation)
    activeRuns.delete(projectId)
    release()
  }

  if (!record.historyError && type === 'deploy' && record.status === 'success' && record.gitCommits?.length) {
    releaseNotes.enrichRecord(id, () => publish('deploy:history:updated', { id }))
  }
  const result = JSON.parse(JSON.stringify(record))
  publish('deploy:done', { record: result })
  if (clean) setImmediate(() => cleanAfterRelease(operation))
  return result
}

module.exports = { STAGES, activeRuns, newStageTracker, disconnect, cancel, requestCancel, isBusy, withRun }
