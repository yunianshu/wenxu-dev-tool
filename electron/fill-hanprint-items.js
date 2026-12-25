/**
 * 一键填报 · 汉印条目构造（移植 KnowMore buildHp/buildPayload）—— 工时按任务换算为百分比条目（Σ=100），
 * 任务目录与「禅道任务 ↔ 汉印软件项目任务」的唯一匹配；手动分配与按项目分配共用。
 */
const { PERCENT_STEP: HP_PERCENT_STEP } = require('./manual-allocation.mjs')
const { round2 } = require('./fill-hours')
const { listBindings } = require('./fill-bindings')

// ─── 汉印条目构造（移植 KnowMore buildHp/buildPayload：工时 → 百分比，Σ=100） ───

const HP_PERCENT_SLOTS = 100 / HP_PERCENT_STEP

function hpTaskKey(type, projectId, taskId) {
  return JSON.stringify([Number(type), String(projectId ?? ''), String(taskId ?? '')])
}

function hpEntryKey(item) {
  return hpTaskKey(item.ProjectType, item.ProjectId, item.TaskId)
}

/** 早期接口/留痕可能缺项目 ID，只有类型和任务能唯一确定项目时才回退匹配。 */
function hpRecordKeyFor(rows) {
  const projectsByTask = new Map()
  for (const item of rows) {
    if (item.ProjectId == null || item.ProjectId === '') continue
    const task = hpTaskKey(item.ProjectType, '', item.TaskId)
    if (!projectsByTask.has(task)) projectsByTask.set(task, new Set())
    projectsByTask.get(task).add(hpEntryKey(item))
  }
  return (item) => {
    if (item.ProjectId != null && item.ProjectId !== '') return hpEntryKey(item)
    const task = hpEntryKey(item)
    const keys = projectsByTask.get(task)
    if (keys?.size > 1) return null
    return keys ? keys.values().next().value : task
  }
}

function hpAllocationError(count) {
  return count > HP_PERCENT_SLOTS
    ? `汉印每个有工时的任务至少占 ${HP_PERCENT_STEP}%，本次 ${count} 项超过 ${HP_PERCENT_SLOTS} 项，请减少勾选后再提交。`
    : ''
}

/** 正份额先按 5% 进位。超出总量时逐档扣减进位偏差最大的条目，每项至少保留一档。 */
function allocateHpPercentages(weights, total) {
  const allocations = weights.map((weight) => {
    const exact = (weight / total) * HP_PERCENT_SLOTS
    return { exact, slots: Math.max(1, Math.ceil(exact - 1e-10)) }
  })
  let remaining = HP_PERCENT_SLOTS - allocations.reduce((sum, item) => sum + item.slots, 0)
  if (remaining > 0) {
    const largest = allocations.reduce((best, item) => item.exact > best.exact ? item : best)
    largest.slots += remaining
  }
  while (remaining < 0) {
    let target = null
    for (const item of allocations) {
      if (item.slots > 1 && (!target || item.slots - item.exact >= target.slots - target.exact)) target = item
    }
    target.slots -= 1
    remaining += 1
  }
  return allocations.map(({ slots }) => slots * HP_PERCENT_STEP)
}

/**
 * 按禅道任务聚合工时换算为汉印百分比条目。只在「软件项目(type=3)」分组中按
 * 「任务 Key === 禅道任务 ID」查找（两系统数据同源）；未匹配任务的工时占比
 * 份额并入余数，补给占比最大的一条。正工时保底 5%，总占比为 100%。
 * 工时为 0 的条目不产生报工记录，超过可分配档数时由 allocationError 提示。
 */
function buildHpItems(tasks, groups, date) {
  const total = round2((tasks || []).reduce((s, t) => s + (t.consumed || 0), 0))
  const list = []
  const unmatched = []
  for (const t of tasks || []) {
    const group = (groups || []).find(
      (g) => Number(g.type) === 3 && (g.tasks || []).some((x) => String(x.Key) === String(t.taskId)),
    )
    if (!group) {
      unmatched.push(t.taskId)
      continue // eslint-disable-line no-continue
    }
    const task = group.tasks.find((x) => String(x.Key) === String(t.taskId))
    const consumed = Number(t.consumed) || 0
    list.push({ group, task, consumed })
  }
  return allocateHpItems(list, unmatched, total, date)
}

function allocateHpItems(list, unmatched, total, date) {
  if (!(total > 0) || !Number.isFinite(total)) return { items: [], unmatched: [], zeroSkipped: 0 }
  const kept = list.filter((item) => item.consumed > 0)
  const zeroSkipped = list.length - kept.length
  if (!kept.length) return { items: [], unmatched, zeroSkipped }
  const allocationError = hpAllocationError(kept.length)
  if (allocationError) return { items: [], unmatched, zeroSkipped, allocationError }
  const percentages = allocateHpPercentages(kept.map(({ consumed }) => consumed), total)
  const items = kept.map(({ group, task }, index) => hpWorkItem(group, task, date, percentages[index]))
  return { items, unmatched, zeroSkipped }
}

/** 手动和自动分配共用平台字段，只有占比来源不同。 */
function hpWorkItem(group, task, date, percent) {
  return {
    Id: 0,
    ProjectType: group.type,
    ProjectTypeName: group.typeName,
    TaskTypeName: '',
    ProjectId: String(group.projectId),
    ProjectName: group.projectName,
    TaskId: String(task.Key),
    TaskName: task.Name,
    GlProjectId: task.GlProjectGuid || '',
    GlProjectName: task.GlprojectName || '',
    BigProjectId: task.BigKey || '',
    BigProjectName: task.BigName || '',
    ProductId: task.ProductKey || '',
    ProductName: task.ProductName || '',
    Percent: percent,
    PlanStartTime: task.StartTime || null,
    PlanEndTime: task.EndTime || null,
    ActualStartTime: task.StartTime2 || null,
    ActualEndTime: task.EndTime2 || null,
    UserNo: '',
    IsOp: !!task.IsOp,
    PlmTotalHour: task.PlmTotalHour || 0,
    ProductTime: task.ProductTime || null,
    Syqz: '',
    Status: 0,
    Remark: '',
    TaskRemark: '',
    DivisionName: task.DivisionName || '',
    WorkDate: date,
    AddType: 0,
  }
}

function hanprintTaskCatalog(groups) {
  const options = new Map()
  for (const group of groups) {
    for (const task of group.tasks || []) {
      if (task.Key == null || task.Key === '') continue
      const taskId = String(task.Key)
      const taskKey = hpTaskKey(group.type, group.projectId, taskId)
      const option = { taskKey, taskId, taskName: task.Name || taskId, projectName: group.projectName, typeName: group.typeName, projectType: group.type }
      options.set(taskKey, { group, task, option })
    }
  }
  return options
}

/** 仅同编号的软件项目任务能自动匹配。跨项目重号时留给用户明确选择。 */
function uniqueSoftwareTasks(options) {
  const matches = new Map()
  for (const option of options) {
    if (Number(option.projectType) !== 3) continue
    matches.set(option.taskId, matches.has(option.taskId) ? null : option)
  }
  return matches
}

/** 优先采用汉印绑定；旧禅道绑定只在唯一命中汉印的软件项目任务时作默认值。 */
function hanprintPlanBindings(projects, groups) {
  const stored = listBindings('hanprint')
  const legacy = listBindings()
  const options = hanprintTaskCatalog(groups)
  const legacyTasks = uniqueSoftwareTasks([...options.values()].map(entry => entry.option))
  const bindings = {}
  for (const project of projects) {
    const id = String(project.id)
    const taskKey = Object.hasOwn(stored, id) ? stored[id]?.taskKey : legacyTasks.get(String(legacy[id]?.taskId))?.taskKey
    const entry = options.get(taskKey)
    if (entry) bindings[id] = entry.option
  }
  return { bindings, options }
}

function buildIndependentHpItems(planned, options, date) {
  const entries = new Map()
  const unmatched = []
  for (const project of planned) {
    const entry = options.get(project.taskKey)
    if (!entry) {
      unmatched.push(project.projectId)
      continue
    }
    const consumed = project.hours + (entries.get(project.taskKey)?.consumed || 0)
    entries.set(project.taskKey, { ...entry, consumed })
  }
  if (unmatched.length) return { items: [], unmatched, zeroSkipped: 0 }
  const total = round2(planned.reduce((sum, project) => sum + project.hours, 0))
  return allocateHpItems([...entries.values()], unmatched, total, date)
}

module.exports = {
  hpTaskKey, hpEntryKey, hpRecordKeyFor, hpAllocationError, allocateHpPercentages, buildHpItems,
  hpWorkItem, hanprintTaskCatalog, uniqueSoftwareTasks, hanprintPlanBindings, buildIndependentHpItems,
}
