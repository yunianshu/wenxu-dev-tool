/**
 * 一键填报 · 项目与平台任务绑定 —— 项目 → 禅道任务 / 汉印任务的绑定表（userData 下的 JSON，
 * 汉印绑定按账号范围分区保存），以及按名称包含关系给出的绑定建议（不自动绑定）。
 */
const fs = require('fs')
const path = require('path')
const { app } = require('electron')
const { writeHistoryFile } = require('./history-file')
const { fillPlatform, submissionScope } = require('./fill-common')

// ─── 项目与各平台的任务绑定 ───

function bindingsFile(platform) {
  const filename = platform === 'hanprint' ? 'fill-hanprint-bindings.json' : 'fill-bindings.json'
  return path.join(app.getPath('userData'), filename)
}

function listBindings(platform) {
  try {
    const map = JSON.parse(fs.readFileSync(bindingsFile(platform), 'utf8')) || {}
    return platform === 'hanprint' ? (map[submissionScope().hanprint] || {}) : map
  } catch {
    return {}
  }
}

function saveBindings(map, platform) {
  const file = bindingsFile(platform)
  if (platform === 'hanprint') {
    let scopes
    try { scopes = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      scopes = {}
    }
    scopes[submissionScope().hanprint] = map
    map = scopes
  }
  writeHistoryFile(file, map)
}

function bindProject(projectId, taskId, taskName, platform, taskKey) {
  if (!projectId) throw new Error('缺少项目 ID')
  fillPlatform(platform)
  const isHanprint = platform === 'hanprint'
  if (!taskId || (isHanprint && !taskKey)) throw new Error(isHanprint ? '缺少汉印任务' : '缺少禅道任务 ID')
  const map = listBindings(platform)
  const binding = {
    taskId: isHanprint ? String(taskId) : Number(taskId),
    taskName: String(taskName || ''),
    boundAt: new Date().toISOString(),
    ...(isHanprint && { taskKey: String(taskKey) }),
  }
  map[String(projectId)] = binding
  saveBindings(map, platform)
  return binding
}

function unbindProject(projectId, platform) {
  if (!projectId) throw new Error('缺少项目 ID')
  fillPlatform(platform)
  const map = listBindings(platform)
  // 汉印明确解除绑定后不再套用旧禅道绑定作为初始建议。
  if (platform === 'hanprint') map[String(projectId)] = null
  else delete map[String(projectId)]
  saveBindings(map, platform)
  return true
}

/** 按名称互相包含给出绑定建议（KnowMore 匹配规则的项目名部分；不自动绑定） */
function suggestTask(projectName, tasks) {
  const name = String(projectName || '')
  if (!name) return null
  for (const t of tasks || []) {
    if (name.includes(t.name) || t.name.includes(name)) return t.id
  }
  return null
}

module.exports = { listBindings, bindProject, unbindProject, suggestTask }
