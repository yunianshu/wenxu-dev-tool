/**
 * 一键填报 · 提交留痕 —— 无论成败追加一条到 userData/fill-log.json（分项结果 + 提交载荷，
 * 载荷用于失败后重新提交），以及「提交记录」面板的列表、可重提平台判定与删除。
 */
const path = require('path')
const { app } = require('electron')
const { readHistoryFile, writeHistoryFile } = require('./history-file')
const { FILL_PLATFORMS, submissionScope } = require('./fill-common')

/** 提交留痕：无论成败追加一条到 userData/fill-log.json（上限 200 条，超出丢最旧；
 * 条目含分项结果与提交载荷，载荷用于失败后从「提交记录」重新提交）。
 * 汉印/禅道失败现场此前无法回溯（应用无日志、平台无失败记录），这里落明文 JSON 便于排查。 */
function appendFillLog(entry) {
  try {
    const list = readFillLog()
    if (!validFillEntry(entry)) return '本次填报数据格式异常，未写入历史'
    list.push(entry)
    writeFillLog(list.slice(-200))
    return ''
  } catch (error) {
    // 平台可能已经写入，单独报告留痕故障，避免误导用户重新提交。
    return error.message
  }
}

// 兼容没有载荷的早期记录。参与归属核对的数组破损时必须在调用平台前停止。
function validFillEntry(entry) {
  const objectList = rows => rows == null || (Array.isArray(rows) && rows.every(row => row && typeof row === 'object' && !Array.isArray(row)))
  const payload = entry.payload
  return objectList(entry.tasks) && (!payload || (
    typeof payload === 'object' && !Array.isArray(payload) && objectList(payload.tasks)
    && (payload.tasks || []).every(task => objectList(task.rows)) && objectList(payload.hp?.items)
  ))
}

function readFillLog() {
  return readHistoryFile(path.join(app.getPath('userData'), 'fill-log.json'), { id: 'at', validate: validFillEntry })
}

function writeFillLog(list) {
  writeHistoryFile(path.join(app.getPath('userData'), 'fill-log.json'), list)
}

/** 失败记录：禅道中断（error）或汉印未写入（hp.error）。成功记录整体写入且已核实，
 * 重放只会原样覆盖，没有补交意义——「重新提交」只对失败记录开放。 */
function isFailedLog(e) {
  return !!(e && (e.error || (e.hp && e.hp.error)))
}

function logPlatforms(entry) {
  const platform = entry.payload?.platform
  if (FILL_PLATFORMS.includes(platform)) return [platform]
  const zentaoCount = entry.payload?.tasks?.length || entry.ztTasks || entry.tasks?.length
  const hanprintCount = entry.payload?.hp?.items?.some((item) => Number(item.Percent) > 0) || entry.hp?.sent || entry.hpSent
  return FILL_PLATFORMS.filter((key) => key === 'hanprint' ? hanprintCount : zentaoCount)
}

function logFailedPlatforms(entry) {
  if (entry.error) return logPlatforms(entry)
  return entry.hp?.error ? ['hanprint'] : []
}

function logRetryPlatforms(entry, scope) {
  const payload = entry.payload
  if (entry.dryRun || !payload || !isFailedLog(entry)) return []
  return logFailedPlatforms(entry).filter((platform) => {
    if (entry.platformScope && entry.platformScope[platform] !== scope[platform]) return false
    if (platform === 'zentao') return !!entry.error && !!payload.tasks?.length
    return !!(entry.error || entry.hp?.error) && !!payload.hp?.items?.some((item) => Number(item.Percent) > 0)
  })
}

/**
 * 提交记录（渲染层「提交记录」面板数据）：倒序最近 limit 条，不含提交载荷全文
 * （载荷只在主进程按 at 索引取，重新提交用）；resubmittable=失败且有存档载荷。
 */
function listLog(limit = 30) {
  const all = readFillLog()
  // 复盘沿用提交记录接口。按存档行确认归属，不传其他项目、平台账号、报文或错误原文。
  if (limit && typeof limit === 'object') {
    if (typeof limit.projectId !== 'string' || !limit.projectId) return []
    return all.reverse().filter(entry => !entry.dryRun).flatMap(entry => {
      const projects = (entry.payload?.tasks || []).flatMap(task => {
        const result = entry.tasks?.find(row => String(row.taskId) === String(task.taskId))
        return (task.rows || []).filter(row => row.projectId === limit.projectId).map(row => ({
          projectId: row.projectId, taskId: task.taskId, hours: row.consumed, verified: result?.verified === true,
        }))
      })
      if (!projects.length) return []
      const win = entry.payload.workWindow
      return [{ at: entry.at, date: entry.date, failed: isFailedLog(entry), projects,
        workWindow: win && { startTime: win.startTime, endTime: win.endTime, crossDay: !!win.crossDay },
      }]
    })
  }
  const scope = submissionScope()
  return all
    .slice(-Math.max(1, Number(limit) || 30))
    .reverse()
    .map((e) => {
      const retryPlatforms = logRetryPlatforms(e, scope)
      return {
        at: e.at,
        date: e.date,
        dryRun: !!e.dryRun,
        tasks: Array.isArray(e.tasks) ? e.tasks : [],
        // 失败条目的 tasks 只含已写入项，总数以存档载荷为准。
        ztTotal: e.payload?.tasks?.length ?? e.tasks?.length ?? 0,
        hp: e.hp || null,
        ztTasks: e.ztTasks,
        hpSent: e.hpSent,
        error: e.error,
        stage: e.stage,
        failed: isFailedLog(e),
        platform: e.payload?.platform || null,
        platforms: logPlatforms(e),
        failedPlatforms: logFailedPlatforms(e),
        retryPlatforms,
        resubmittable: retryPlatforms.length > 0,
      }
    })
}

/** 删除一条提交记录（仅移除留痕，不动已写入平台的工时）：按 at 唯一定位 */
function removeLog(at) {
  if (!at) throw new Error('缺少提交记录标识')
  const list = readFillLog()
  const next = list.filter((e) => !e || e.at !== at)
  if (next.length === list.length) throw new Error('没有这条提交记录')
  writeFillLog(next)
  return { removed: list.length - next.length, remaining: next.length }
}

let lastFillTime = 0

function localStamp() {
  lastFillTime = Math.max(Date.now(), lastFillTime + 1)
  const d = new Date(lastFillTime)
  const p = (n) => String(n).padStart(2, '0')
  // 带毫秒：同一秒内可能连发多条留痕（失败后立刻重放），秒级时间戳会撞键导致
  // resubmit 匹配到错误的条目；显示层自行截断到秒
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`
}

module.exports = { appendFillLog, readFillLog, isFailedLog, logPlatforms, logRetryPlatforms, listLog, removeLog, localStamp }
