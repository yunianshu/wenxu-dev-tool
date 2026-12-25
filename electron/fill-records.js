/**
 * 一键填报 · 工时记录查询（只读，供填报页「禅道工时记录 / 汉印工时记录」页签）——
 * 禅道按绑定任务与留痕出现过的任务逐个查询；汉印按日查询窗口内的报工。单个任务或单日失败不阻断整体。
 */
const store = require('./store')
const zentao = require('./zentao-service')
const hanprint = require('./hanprint-service')
const { addDaysLocal, fillPlatform, runPool, submissionScope, todayLocal } = require('./fill-common')
const { listBindings } = require('./fill-bindings')
const { readFillLog } = require('./fill-log')

/** 汉印报工记录的查询窗口：基准日往前 7 天（协议只支持按日查询） */
const RECORD_DAYS = 7

/**
 * 工时记录（只读，供填报页「禅道工时记录 / 汉印工时记录」页签）：
 * - 禅道：当前绑定任务 + 提交留痕中出现过的任务（含已完成/已改绑）上，当前账号的全部
 *   工时（按日期倒序）——本实例无「我的工时」列表路由（实测 m=my&f=effort 返回空），
 *   只能按任务查询；只看当前绑定会让解绑/改绑前的记录整条消失。
 * - 汉印：基准日往前 days 天的报工（GetByDate 只接受单日），跳过 ProjectType=-2 的删除标记行。
 * 单个任务或单日失败不阻断整体：已取到的记录照常返回，错误按平台汇总回传。
 */
async function records({ date, days = RECORD_DAYS, platform: inputPlatform } = {}) {
  const end = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : todayLocal()
  const span = Math.min(31, Math.max(1, Number(days) || RECORD_DAYS))
  const cfg = store.load()
  const platform = fillPlatform(inputPlatform)
  const zt = platform === 'hanprint' ? { error: '', records: [] } : await readZentaoRecords(cfg)
  const hp = platform === 'zentao' ? { error: '', records: [] } : await readHanprintRecords(cfg, end, span)
  return { date: end, days: span, zt, hp }
}

async function readZentaoRecords(cfg) {
  const zt = { error: '', records: [] }
  const targets = []
  const seen = new Set()
  for (const b of Object.values(listBindings())) {
    const taskId = Number(b && b.taskId)
    if (!taskId || seen.has(taskId)) continue
    seen.add(taskId)
    targets.push({ taskId, taskName: String((b && b.taskName) || '') })
  }
  // 历史任务来自提交留痕：项目改绑/解绑或任务完成后绑定表里已查不到它们，
  // 但这些任务上的工时记录仍是本工具填过的历史。跨禅道账号的旧记录不纳入。
  const scope = submissionScope(cfg)
  for (const entry of readFillLog()) {
    if (!entry || entry.dryRun || !entry.payload || !Array.isArray(entry.payload.tasks)) continue
    if (entry.platformScope && entry.platformScope.zentao !== scope.zentao) continue
    for (const t of entry.payload.tasks) {
      const taskId = Number(t && t.taskId)
      if (!taskId || seen.has(taskId)) continue
      seen.add(taskId)
      targets.push({ taskId, taskName: String(t.taskName || '') })
    }
  }
  if (cfg.zentao && cfg.zentao.baseUrl && cfg.zentao.account && store.getZentaoPwd()) {
    const failures = []
    try {
      // 先取到已登录的客户端再并发查任务：登录失败按平台报错，不影响汉印那半边
      const client = await zentao.ensureClient()
      const lists = await runPool(targets, async (task) => {
        try {
          // 同一次请求带回任务状态/名称：工时记录行要显示状态图标（完成任务也有补填记录）
          const { status, taskName: platformName, efforts } = await client.getTaskEffortsMeta(task.taskId)
          const taskName = platformName || task.taskName
          return efforts.map((e) => ({
            taskId: task.taskId,
            taskName,
            status,
            date: e.date,
            work: e.work || '',
            consumed: e.consumed,
          }))
        } catch (e) {
          failures.push(`#${task.taskId} ${(e && e.message) || e}`)
          return []
        }
      })
      zt.records = lists.flat().sort((a, b) => (a.date === b.date ? b.taskId - a.taskId : (a.date < b.date ? 1 : -1)))
    } catch (e) {
      zt.error = (e && e.message) || String(e)
    }
    if (failures.length) zt.error = `${failures.length} 个任务查询失败：${failures[0]}${failures.length > 1 ? ' 等' : ''}`
  } else {
    zt.error = '禅道未配置，无法读取任务工时'
  }
  return zt
}

async function readHanprintRecords(cfg, end, span) {
  const hp = { error: '', records: [] }
  if (cfg.hanprint && cfg.hanprint.baseUrl && cfg.hanprint.account && store.getHanprintPwd()) {
    const failures = []
    try {
      const client = await hanprint.ensureClient()
      const perDay = await Promise.all(Array.from({ length: span }, (_, i) => addDaysLocal(end, -i)).map(async (day) => {
        try {
          const rows = await client.getByDate(day)
          return (rows || [])
            .filter((r) => r && Number(r.ProjectType) !== -2)
            .map((r) => ({
              date: String(r.WorkDate || day).slice(0, 10),
              projectType: r.ProjectType,
              projectId: r.ProjectId,
              projectName: String(r.ProjectName || ''),
              taskId: String(r.TaskId ?? ''),
              taskName: String(r.TaskName || ''),
              percent: Number(r.Percent || 0),
            }))
        } catch (e) {
          failures.push(`${day}：${(e && e.message) || e}`)
          return []
        }
      }))
      hp.records = perDay.flat()
    } catch (e) {
      hp.error = (e && e.message) || String(e)
    }
    if (failures.length) hp.error = `${failures.length} 天查询失败：${failures[0]}${failures.length > 1 ? ' 等' : ''}`
  } else {
    hp.error = '汉印未配置，无法读取报工记录'
  }

  return hp
}

module.exports = { RECORD_DAYS, records, readHanprintRecords }
