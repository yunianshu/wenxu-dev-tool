/**
 * 一键填报 · 生成填报计划 —— 先采集「当天全部项目」的原始数据（本人提交、禅道任务与当日已有工时、
 * 汉印任务字典与当日记录），只缓存原始数据，工时与占比每次按所选项目子集重新计算；
 * 手动填报只取当前账号的任务字典与近期记录。平台写入后由提交入口清掉近期缓存（dropManualCaches）。
 */
const store = require('./store')
const zentao = require('./zentao-service')
const hanprint = require('./hanprint-service')
const { addDaysLocal, fillPlatform, runPool, submissionScope, validFillDate } = require('./fill-common')
const { collectTimedCommits } = require('./fill-commits')
const { listBindings, suggestTask } = require('./fill-bindings')
const { MIN_PROJECT_HOURS, distributeByProject, isCrossDay, resolveEndTime, round2, validHM, windowHours } = require('./fill-hours')
const { buildHpItems, buildIndependentHpItems, hanprintPlanBindings, hanprintTaskCatalog, hpEntryKey, hpRecordKeyFor, uniqueSoftwareTasks } = require('./fill-hanprint-items')
const { RECORD_DAYS, readHanprintRecords } = require('./fill-records')

// ─── 提交汇总（剩余 + 被覆盖记录的旧消耗 − 本次消耗，最低为 0） ───

function buildSubmitTasks(planned, ztTasks, date, efforts = {}) {
  const byId = new Map((ztTasks || []).map((t) => [String(t.id), t]))
  const byTask = new Map()
  for (const p of planned || []) {
    if (!p.taskId) continue
    const key = String(p.taskId)
    if (!byTask.has(key)) byTask.set(key, { taskName: '', rows: [] })
    const entry = byTask.get(key)
    if (!entry.taskName && p.taskName) entry.taskName = p.taskName
    entry.rows.push({ date, work: p.work, consumed: p.hours, projectId: p.projectId })
  }
  const tasks = []
  for (const [key, { taskName, rows }] of byTask) {
    const t = byId.get(key)
    const consumed = round2(rows.reduce((s, r) => s + r.consumed, 0))
    const existing = (efforts[key] && efforts[key].records) || []
    const replaced = existing.slice(0, rows.length).reduce((s, r) => s + r.consumed, 0)
    const left = Math.max(0, round2((t ? t.left : 0) + replaced - consumed))
    for (const r of rows) r.left = left
    tasks.push({
      taskId: Number(key),
      taskName: t ? t.name : taskName,
      taskLeft: t ? t.left : null, // 禅道当前剩余（null=任务已不在我的任务列表）
      consumed,
      left,
      rows,
    })
  }
  return tasks
}

// ─── 编排：生成工时计划 ───

/**
 * 当天采集结果缓存：切换所选项目时复用（不重复跑 git / 禅道 / 汉印接口）。
 * 只缓存「原始数据」，工时与占比每次按所选子集重新计算。
 */
const rawCache = new Map()

/** 仓库路径规范化（Windows 大小写不敏感），用于缓存签名 */
function repoKey(p) {
  const s = String(p || '').replace(/\\/g, '/')
  return process.platform === 'win32' ? s.toLowerCase() : s
}

function projectsSignature(projects) {
  return projects.map((p) => [String(p.id), p.name, p.repos.map(repoKey).sort()])
}

async function collectHanprint(date, cfg, force = false) {
  const data = { hpGroups: [], hpExisting: [], hpReady: false, hpError: '' }
  if (!cfg.hanprint?.baseUrl || !cfg.hanprint.account || !store.getHanprintPwd()) {
    data.hpError = '汉印未配置，请到「设置 → 一键填报」配置汉印账号'
    return data
  }
  try {
    data.hpGroups = await hanprint.getGroups(force)
    data.hpReady = true
    const client = await hanprint.ensureClient()
    const saved = await client.getByDate(date)
    data.hpExisting = saved.filter((row) => row && Number(row.ProjectType) !== -2).map((row) => ({
      id: row.Id,
      taskId: String(row.TaskId),
      taskKey: hpEntryKey(row),
      taskName: String(row.TaskName || ''),
      projectType: row.ProjectType ?? null,
      projectId: row.ProjectId == null || row.ProjectId === '' ? null : String(row.ProjectId),
      percent: Number(row.Percent || 0),
    }))
  } catch (error) {
    data.hpError = error.message || String(error)
  }
  return data
}

// 汉印单报和双报共用近期历史。当天记录只合并同时进行的查询。
let recentHanprint = null
let pendingHanprint = null

/** 手动填报只依赖汉印任务和工时记录，不读取本地项目、绑定或 Git 提交。 */
async function manualHanprintPlan(date, cfg, force) {
  const hpScope = submissionScope(cfg).hanprint
  if (!force && pendingHanprint?.scope === hpScope && pendingHanprint.date === date) {
    return pendingHanprint.result
  }
  const result = collectManualHanprintPlan(date, cfg, force, hpScope)
  const entry = { scope: hpScope, date, result }
  pendingHanprint = entry
  try {
    return await result
  } finally {
    if (pendingHanprint === entry) pendingHanprint = null
  }
}

async function collectManualHanprintPlan(date, cfg, force, hpScope) {
  if (force || recentHanprint?.scope !== hpScope || recentHanprint.date !== date || Date.now() - recentHanprint.at > 60000) {
    recentHanprint = {
      scope: hpScope, date, at: Date.now(),
      records: readHanprintRecords(cfg, addDaysLocal(date, -1), RECORD_DAYS - 1),
    }
  }
  const [{ hpGroups, hpExisting, hpError }, history] = await Promise.all([
    collectHanprint(date, cfg, force), recentHanprint.records,
  ])
  if (hpError) throw new Error(hpError)
  if (hpScope !== submissionScope().hanprint) throw new Error('汉印账号已切换，请刷新任务')
  const catalog = hanprintTaskCatalog(hpGroups)
  // 旧记录有时缺少项目编号。仅当同类任务编号能唯一确定项目时才带入。
  const recordKey = hpRecordKeyFor([...catalog.values()].map(({ group, task }) => ({
    ProjectType: group.type, ProjectId: group.projectId, TaskId: task.Key,
  })))
  const recent = new Map()
  const keyOf = row => recordKey({ ProjectType: row.projectType, ProjectId: row.projectId, TaskId: row.taskId })
  for (const row of hpExisting) {
    row.taskKey = keyOf(row)
    if (row.percent > 0) recent.set(row.taskKey, date)
  }
  for (const row of history.records) {
    if (!(row.percent > 0)) continue
    const key = keyOf(row)
    if (!recent.has(key)) recent.set(key, row.date)
  }
  const hpTaskOptions = [...catalog.values()].map(({ option }) => ({
    ...option, recentDate: recent.get(option.taskKey) || '',
  })).sort((a, b) => b.recentDate.localeCompare(a.recentDate))
  return { platform: 'hanprint', manual: true, date, hpScope, hpTaskOptions, hpExisting, hpHistoryIncomplete: !!history.error }
}

// 禅道没有独立的本人报工列表。按当前可选任务限流读取，短时间切换禅道与双报复用同一份数据。
let recentZentao = null

async function manualZentaoTasks() {
  const cfg = store.load().zentao
  if (!cfg?.baseUrl || !cfg.account || !store.getZentaoPwd()) throw new Error('请先配置禅道账号')
  const client = await zentao.ensureClient()
  // 和按项目绑定一致，扩展任务列表不可用时仍可选择进行中的任务。
  let listError
  try {
    const options = await client.myTaskOptions()
    if (options.length) return { client, options }
  } catch (error) {
    listError = error
  }
  const options = await client.myTasks()
  if (listError && !options.length) throw listError
  return { client, options }
}

async function manualZentaoPlan(date, scope, force) {
  const key = `${scope}/${date}`
  if (!force && recentZentao?.key === key && Date.now() - recentZentao.at < 60000) return recentZentao.result
  const result = (async () => {
    const { client, options } = await manualZentaoTasks()
    const since = addDaysLocal(date, 1 - RECORD_DAYS)
    return runPool(options, async task => {
      const option = {
        taskKey: String(task.id), taskId: task.id, taskName: task.name, status: task.status,
        left: task.left, finished: task.finished, recentDate: '', existingHours: 0, existingCount: 0,
      }
      try {
        const efforts = await client.getTaskEfforts(task.id)
        for (const effort of efforts) {
          if (effort.date < since || effort.date > date || !(effort.consumed > 0)) continue
          if (effort.date > option.recentDate) option.recentDate = effort.date
          if (effort.date === date) {
            option.existingCount++
            option.existingHours = round2(option.existingHours + effort.consumed)
            option.existingWork = effort.work
          }
        }
      } catch {
        option.historyError = true
      }
      return option
    })
  })()
  recentZentao = { key, at: Date.now(), result }
  try {
    return await result
  } catch (error) {
    if (recentZentao?.result === result) recentZentao = null
    throw error
  }
}

/** 平台写入后清掉对应的手动填报近期缓存（提交入口在 finally 里调用），下次生成重新采集。 */
function dropManualCaches({ zentao = false, hanprint = false } = {}) {
  if (zentao) recentZentao = null
  if (hanprint) {
    pendingHanprint = null
    recentHanprint = null
  }
}

async function manualPlan(date, platform, force) {
  const cfg = store.load()
  if (platform === 'hanprint') return manualHanprintPlan(date, cfg, force)
  const scope = submissionScope(cfg)
  const [options, hp] = await Promise.all([
    manualZentaoPlan(date, scope.zentao, force),
    platform === 'zentao' ? null : manualHanprintPlan(date, cfg, force),
  ])
  const current = submissionScope()
  if (current.zentao !== scope.zentao || (hp && current.hanprint !== scope.hanprint)) throw new Error('填报账号已切换，请刷新任务')
  const matches = uniqueSoftwareTasks(hp?.hpTaskOptions || [])
  const ztTaskOptions = options.map(task => {
    const match = matches.get(task.taskKey)
    return {
      ...task, hpTaskKey: match?.taskKey || '',
      recentDate: match?.recentDate > task.recentDate ? match.recentDate : task.recentDate,
    }
  }).sort((a, b) => b.recentDate.localeCompare(a.recentDate))
  return { ...hp, platform, manual: true, date, ztScope: scope.zentao, ztTaskOptions }
}

/**
 * 采集当天原始数据：本人提交 + 禅道我的任务 + 各绑定任务的当日已有工时 + 汉印任务字典/当日记录。
 * 容错口径与旧实现一致：禅道/汉印任一失败都不阻断计划，只回报错误文本。
 */
async function collectRaw({ date, projects, cfg, identities, win, signature, platform }) {
  const identitiesMissing = !identities.length
  const commits = identitiesMissing ? [] : await collectTimedCommits(projects, { date, identities })
  const queryZentao = platform !== 'hanprint'
  const zentaoConfigured = queryZentao && cfg.zentao?.baseUrl && cfg.zentao.account && store.getZentaoPwd()
  let ztTasks = []
  let ztTaskOptions = []
  let ztError = ''
  const ztEfforts = {}
  if (zentaoConfigured) {
    const bindings = listBindings()
    try {
      ztTasks = await zentao.ensureClient().then((c) => c.myTasks())
    } catch (e) {
      ztError = (e && e.message) || String(e)
    }
    // 绑定任务的选择列表：进行中 + 近一个月完成的（完成后仍可能要补填工时）；单独取，
    // 失败只影响选择列表，不阻断计划——提交链路用的仍是上面的未完成列表
    try {
      ztTaskOptions = await zentao.ensureClient().then((c) => c.myTaskOptions())
    } catch {
      ztTaskOptions = []
    }
    // 当日已有工时挂在任务上，缓存后切换所选项目不必重查；并发查询（内网接口串行延迟线性叠加）
    const taskIds = [...new Set(commits.map((c) => (bindings[String(c.projectId)] || {}).taskId).filter(Boolean))]
    await Promise.all(taskIds.map(async (taskId) => {
      try {
        const efforts = await zentao.ensureClient().then((c) => c.getTaskEfforts(taskId))
        const today = efforts.filter((e) => e.date === date)
        ztEfforts[String(taskId)] = { count: today.length, consumed: round2(today.reduce((s, e) => s + e.consumed, 0)), records: today }
      } catch (e) { ztError = `已有工时查询失败：${e.message || e}` }
    }))
  } else if (queryZentao) {
    ztError = '禅道未配置：请到「设置 → 一键填报」填写地址、账号与密码'
  }

  const hp = platform === 'zentao'
    ? { hpGroups: [], hpExisting: [], hpReady: false, hpError: '' }
    : await collectHanprint(date, cfg)

  return {
    signature,
    platform,
    date,
    win,
    commits,
    identitiesMissing,
    ztTasks,
    ztTaskOptions,
    ztError,
    ztEfforts,
    ...hp,
  }
}

/**
 * 按「所选项目子集」计算工时与汉印占比（纯计算，可反复调用）：
 * - 总工时 = 上班时间 → 终点（扣午休、0.5h 取整），按子集内各项目的提交条数占比分配
 * - dayProjects 列出当天所有有提交的项目（含未选择的，供页面勾选与绑定）
 * - 禅道汇总 / 汉印条目只覆盖所选子集
 */
function buildPlanResult({ raw, projects, selectedInput }) {
  const hanprintOnly = raw.platform === 'hanprint'
  const hpPlan = hanprintOnly ? hanprintPlanBindings(projects, raw.hpGroups) : null
  const bindings = hpPlan ? hpPlan.bindings : listBindings()
  const commits = raw.commits || []
  const allIds = [...new Set(commits.map((c) => String(c.projectId)))]
  // selectedIds 为 null = 用户从未手动选择过 → 默认勾选「当天有提交的全部项目」
  // （未绑定的也勾上并提示绑定，避免工时被静默漏报；提交仍会被未绑定拦截）
  const requested = selectedInput === null ? allIds : selectedInput
  const selected = []
  for (const id of requested) {
    if (allIds.includes(id) && !selected.includes(id)) selected.push(id)
  }
  const selSet = new Set(selected)

  const planned = distributeByProject(commits.filter((c) => selSet.has(String(c.projectId))), raw.win)
  const available = windowHours(raw.win)
  const minimum = planned.length * MIN_PROJECT_HOURS
  const timeAllocationError = minimum > available
    ? `所选 ${planned.length} 个项目至少需要 ${minimum} 小时，当前时段可分配 ${available} 小时。请减少项目或核对上下班时间后再提交。`
    : ''
  const dayPlanned = distributeByProject(commits, raw.win)
  const hoursOf = new Map(planned.map((p) => [String(p.projectId), p.hours]))
  for (const p of [...planned, ...dayPlanned]) {
    const binding = bindings[String(p.projectId)]
    p.taskId = binding ? binding.taskId : null
    p.taskName = binding ? binding.taskName : ''
    if (hanprintOnly) p.taskKey = binding ? binding.taskKey : ''
  }
  const dayProjects = dayPlanned.map((p) => {
    const id = String(p.projectId)
    return {
      projectId: p.projectId,
      projectName: p.projectName,
      commitCount: p.commitCount,
      work: p.work,
      taskId: p.taskId,
      taskName: p.taskName,
      ...(hanprintOnly && { taskKey: p.taskKey }),
      selected: selSet.has(id),
      // 未选择的项目不显示工时：勾选后会按新的子集重新分配
      hours: selSet.has(id) ? (hoursOf.has(id) ? hoursOf.get(id) : 0) : null,
    }
  })

  const tasks = hanprintOnly ? [] : buildSubmitTasks(planned, raw.ztTasks, raw.date, raw.ztEfforts)
  for (const t of tasks) {
    const existing = raw.ztEfforts[String(t.taskId)]
    if (existing) t.existingToday = existing
  }

  const projectById = new Map(projects.map((p) => [String(p.id), p]))
  const boundProjects = {}
  for (const [id] of Object.entries(bindings)) {
    if (projectById.has(id)) boundProjects[id] = bindings[id]
  }
  const suggested = {}
  for (const p of projects) {
    if (boundProjects[String(p.id)]) continue
    const s = suggestTask(p.name, raw.ztTasks)
    if (s) suggested[String(p.id)] = s
  }
  const unmatchedProjects = projects
    .filter((p) => allIds.includes(String(p.id)) && !boundProjects[String(p.id)])
    .map((p) => ({ id: p.id, name: p.name }))

  let built = { items: [], unmatched: [], zeroSkipped: 0 }
  if (raw.hpReady) {
    built = hanprintOnly
      ? buildIndependentHpItems(planned, hpPlan.options, raw.date)
      : buildHpItems(tasks, raw.hpGroups, raw.date)
  }

  return {
    platform: raw.platform,
    date: raw.date,
    timeAllocationError,
    workConfig: { lunchStart: raw.win.lunchStart, lunchEnd: raw.win.lunchEnd },
    rangeStart: raw.win.startTime,
    rangeEnd: raw.win.endTime,
    crossDay: raw.win.crossDay,
    endTimeManual: raw.win.endTimeManual,
    planned,
    dayProjects,
    selectedIds: selected,
    tasks,
    unmatchedProjects,
    bindings: boundProjects,
    suggested,
    ztTasks: raw.ztTasks,
    // 绑定弹窗的任务选择列表：进行中 + 近一个月完成的；取不到时退回未完成列表
    ztTaskOptions: raw.ztTaskOptions && raw.ztTaskOptions.length ? raw.ztTaskOptions : raw.ztTasks,
    ztError: raw.ztError,
    hpItems: built.items,
    hpTaskOptions: hpPlan ? [...hpPlan.options.values()].map((entry) => entry.option) : [],
    hpUnmatched: built.unmatched,
    hpZeroSkipped: built.zeroSkipped,
    hpAllocationError: built.allocationError || '',
    hpExisting: raw.hpExisting,
    hpError: raw.hpError,
    identitiesMissing: raw.identitiesMissing,
    commitCount: commits.length,
  }
}

/**
 * 生成填报计划：先采集「当天全部项目」的提交（不要求先选项目），再按所选项目子集
 * 计算工时与占比。payload:
 *   { date, startTime, endTime,
 *     projects: [{ id, name, repos }],  // 全部可填报项目（渲染层已剔除无仓库的）
 *     selectedIds: string[] | null,     // null=未手动选择过 → 默认勾选当天有提交的全部项目
 *     reuse: boolean,                   // true=复用上次采集（勾选项目子集时用，不重复跑 git/网络）
 *     crossDay: boolean }               // 可选：跨夜判定（复用采集且终点留空时沿用上次判定）
 */
async function plan(payload) {
  const { date, projects } = payload || {}
  if (!validFillDate(date)) throw new Error('请选择有效的填报日期')
  const platform = fillPlatform(payload.platform)
  if (payload.manual) return manualPlan(date, platform, payload.refresh === true)
  if (!Array.isArray(projects) || !projects.length) throw new Error('没有可填报的项目（项目需配置本地目录并识别到 Git 仓库）')
  for (const p of projects) {
    if (!p.id) throw new Error('项目缺少 ID')
    if (!Array.isArray(p.repos) || !p.repos.length) throw new Error(`项目「${p.name || p.id}」没有可识别的 Git 仓库`)
  }

  const cfg = store.load()
  const scope = submissionScope(cfg)
  const identities = cfg.identities || []
  const selectedInput = Array.isArray(payload.selectedIds) ? payload.selectedIds.map(String) : null
  const signature = JSON.stringify([date, platform, platform ? scope[platform] : scope, projectsSignature(projects), identities])
  const cached = rawCache.get(platform)
  const reused = !!payload.reuse && cached?.signature === signature

  // 总工时区间 = 页面填写的实际上班时间 → 终点（显式填写优先，否则取点击生成报告的
  // 当前时刻）；git 提交时刻只用于收集内容与计数，故区间不影响采集，复用采集时也按本次
  // 入参重算——页面改上班时间只重算工时，不必重跑 git。
  const workStart = String(payload.startTime || (cfg.zentao && cfg.zentao.workStart) || '08:30')
  if (!validHM(workStart)) throw new Error('实际上班时间格式不正确（应为 HH:MM）')
  const explicitEnd = String(payload.endTime || '').trim()
  if (explicitEnd && !validHM(explicitEnd)) throw new Error('下班时间格式不正确（应为 HH:MM）')
  const endTime = resolveEndTime(undefined, explicitEnd)
  // 终点早于上班时间即按次日跨夜——这是「显式填写的终点」表达的加班语义。终点留空（终点取
  // 生成那一刻）时跨夜与否由调用方传入：否则把上班时间改到晚于上次终点，同一时刻的终点会
  // 凭空变成「次日」而算出 20 多小时。
  const crossDay = typeof payload.crossDay === 'boolean' ? payload.crossDay : isCrossDay(workStart, endTime)
  const win = {
    startTime: workStart,
    endTime,
    crossDay,
    endTimeManual: !!explicitEnd,
    lunchStart: (cfg.zentao && cfg.zentao.lunchStart) || '12:00',
    lunchEnd: (cfg.zentao && cfg.zentao.lunchEnd) || '13:00',
  }

  let raw
  if (reused) {
    // 复用采集结果，但区间按本次入参覆盖（缓存里的 win 只记录首次生成时的区间）
    raw = { ...cached, win }
  } else {
    raw = await collectRaw({ date, projects, cfg, identities, win, signature, platform })
    rawCache.set(platform, raw)
  }

  return { ...buildPlanResult({ raw, projects, selectedInput }), reused }
}

module.exports = { plan, buildSubmitTasks, manualZentaoTasks, dropManualCaches }
