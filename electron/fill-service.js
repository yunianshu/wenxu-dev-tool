/**
 * 一键填报 —— 直接选任务手动分配，或从 Git 提交计算项目工时
 *
 * 按工作窗口计算总量，按各项目提交数估算份额。提交时间仅用于筛选日期和排序。
 */
const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')
const { app } = require('electron')
const store = require('./store')
const { execGit } = require('./git-service')
const zentao = require('./zentao-service')
const hanprint = require('./hanprint-service')
const { PERCENT_STEP: HP_PERCENT_STEP, validHours, allocateHours, mergeHanprintShares } = require('./manual-allocation.mjs')
const { readHistoryFile, writeHistoryFile } = require('./history-file')

// ─── 工时计算（纯函数） ───
// 语义：工时与 git 提交时刻完全无关——总工时 = 页面填写的实际上班时间 → 终点
//（显式下班时间优先，留空时取点击生成报告的时刻），扣午休后按
// 0.5 小时整体向下取整；各项目按提交条数占总数的比例分配总工时（0.5h 取整、总和守恒）。

function hm(s) {
  const [h, m] = String(s).split(':').map(Number)
  return h * 60 + m
}

/** HH:MM 合法性（IPC 可被直接调用，不能只依赖页面控件产生的值） */
function validHM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim())
  if (!m) return false
  const h = Number(m[1])
  const mi = Number(m[2])
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59
}

function round2(n) {
  return Math.round(n * 100) / 100
}

/** 两个时间点之间的工作分钟数，扣除与午休的重叠 */
function workMinutes(start, end, lunchS, lunchE) {
  if (end <= start) return 0
  const overlap = Math.max(0, Math.min(end, lunchE) - Math.max(start, lunchS))
  return (end - start) - overlap
}

/**
 * 尾段终点：页面显式填写的下班/加班结束时间优先（支持跨夜，如「00:30」表示次日凌晨）；
 * 未填写时一律取点击生成报告的当前时刻，不区分填报日期——补填历史日期时「现在」
 * 同样是已知的终点，设置页不再有固定下班时间。now 可注入以便自测。
 */
function resolveEndTime(now = new Date(), explicitEnd = '') {
  if (explicitEnd) return explicitEnd
  const p = (n) => String(n).padStart(2, '0')
  const nowMin = now.getHours() * 60 + now.getMinutes()
  return `${p(Math.floor(nowMin / 60))}:${p(nowMin % 60)}`
}

/**
 * 工时区间是否跨夜：终点早于上班时间即视为次日
 * （如 08:30 上班、次日 00:30 加班结束）。
 */
function isCrossDay(startTime, endTime) {
  return hm(endTime) < hm(startTime)
}

/**
 * 北森首打卡 → 上班时间档位（30 分钟）：尾数不满 16 分钟舍去、满 16 分钟进位
 * （08:45 到岗仍按 08:30，08:46 起按 09:00），且不早于默认上班时间——早到照旧从
 * 默认时间起算。firstCard 为空或非法时返回空串。
 */
function workStartForCard(firstCard, workStart) {
  if (!validHM(firstCard)) return ''
  const base = validHM(workStart) ? hm(workStart) : hm('08:30')
  const start = Math.min(Math.max(Math.floor((hm(firstCard) + 14) / 30) * 30, base), 23 * 60 + 30)
  return `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`
}

// ─── 按项目聚合（一个项目一条工时记录，内容为简洁编号列表） ───

/** Conventional Commits 前缀剥离（与活动报告「复制」按钮的口径一致） */
const PREFIX_RE = /^(feat|fix|refactor|docs|style|test|chore|perf|ci|build|revert|init|types?)(\([^)]*\))?\s*[:：]\s*/i

function stripPrefix(subject) {
  return String(subject || '').replace(PREFIX_RE, '').trim()
}

/**
 * 有提交的项目最低工时：只要一个项目当天有提交，就至少记 0.5h——
 * 原来按提交条数占比算出的份额不足 0.5h 时会被取整抹成 0，导致该项目白干。
 */
const MIN_PROJECT_HOURS = 0.5

function windowHours({ startTime, endTime, lunchStart, lunchEnd, crossDay = false }) {
  const start = hm(startTime || '08:30')
  const end = hm(endTime || '17:30') + (crossDay ? 24 * 60 : 0)
  const minutes = workMinutes(start, end, hm(lunchStart || '12:00'), hm(lunchEnd || '13:00'))
  return Math.floor(minutes / 30) / 2
}

/**
 * 工时分配（与提交时刻无关）：
 * - 总工时 = workMinutes(实际上班时间, endTime) 扣午休后按半小时整体取整；
 *   crossDay=true 表示终点在次日（加班跨夜，如 08:30 → 次日 00:30）
 * - 各项目工时 = 总工时 × 该项目提交数 / 总提交数，0.5h 向下取整，
 *   但有提交的项目保底 MIN_PROJECT_HOURS（0.5h）；
 *   余量补给提交最多的项目，超额按提交数从多到少依次扣回；
 *   窗口不足时保留最低份额供调整，由计划提示并阻止提交。
 * - 说明 = 去类型前缀的编号列表（同活动报告复制格式）
 */
function distributeByProject(commits, win = {}) {
  const sorted = [...(commits || [])].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
  if (!sorted.length) return []
  const totalHours = windowHours(win)

  const groups = new Map()
  for (const c of sorted) {
    const key = String(c.projectId === undefined ? '' : c.projectId)
    if (!groups.has(key)) groups.set(key, { projectId: c.projectId, projectName: c.projectName || key, commits: [] })
    groups.get(key).commits.push(c)
  }
  const total = sorted.length
  const list = [...groups.values()].map((g) => {
    const raw = totalHours * g.commits.length / total
    const hours = Math.max(MIN_PROJECT_HOURS, Math.floor(raw * 2) / 2) // 0.5h 向下取整，且有提交即保底 0.5h
    return { projectId: g.projectId, projectName: g.projectName, commits: g.commits, hours, rawHours: round2(raw) }
  })
  const assigned = round2(list.reduce((s, g) => s + g.hours, 0))
  let rest = totalHours - assigned
  if (rest !== 0) {
    for (const target of [...list].sort((a, b) => b.commits.length - a.commits.length)) {
      const change = Math.max(MIN_PROJECT_HOURS - target.hours, rest)
      target.hours += change
      rest -= change
      if (rest === 0) break
    }
  }
  for (const g of list) {
    g.commitCount = g.commits.length
    g.work = g.commits.map((c, i) => `${i + 1}. ${stripPrefix(c.msg)}`).join('\n')
    delete g.commits
  }
  return list
}

// ─── 提交收集（带 HH:MM） ───

const TIMED_LOG_FMT = '%H%x09%ad%x09%an%x09%ae%x09%s'

/** 解析 git log 输出行：hash ⇥ YYYY-MM-DD HH:MM ⇥ 作者名 ⇥ 邮箱 ⇥ 主题 */
function parseTimedLines(project, repo, stdout) {
  const list = []
  for (const line of String(stdout || '').split('\n')) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    if (parts.length < 5) continue
    const [hash, datetime, authorName, authorEmail, ...rest] = parts
    if (!hash || !datetime) continue
    list.push({
      hash: hash.slice(0, 10),
      datetime,
      time: datetime.length >= 16 ? datetime.slice(11, 16) : '',
      authorName,
      authorEmail,
      msg: rest.join('\t'),
      repo,
      projectId: project.id,
      projectName: project.name,
    })
  }
  return list
}

function isMine(commit, identities) {
  return (identities || []).some(
    (id) => (id.email && commit.authorEmail === id.email) || (id.name && commit.authorName === id.name),
  )
}

/** 本地时区日期加减天数（YYYY-MM-DD） */
function addDaysLocal(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00`)
  d.setDate(d.getDate() + days)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 收集多个项目全部仓库在指定日期的本人提交（并发，按时间升序稳定排序）。
 *
 * git log 的 --since 是「遍历剪枝」而非事后过滤：当分支头提交时间早于 since 时，
 * 整条链被剪掉，链上时间乱序（rebase/amend）的提交会漏。故 since 前推 7 天作
 * 保护窗，拉回后按作者日期（%ad）在内存中精确过滤到目标日；--until 同理交给
 * 内存过滤，避免 committer date 与 author date 口径不一致造成误差。
 */
/** 收集并发上限：仓库多时避免 Promise.all 同时 spawn 大量 git 进程（进程风暴） */
const COLLECT_CONCURRENCY = 8

/** 固定并发池：按序消费任务，保持结果顺序 */
async function runPool(tasks, job) {
  const results = new Array(tasks.length)
  let next = 0
  const workers = Math.max(1, Math.min(COLLECT_CONCURRENCY, tasks.length))
  await Promise.all(Array.from({ length: workers }, async () => {
    for (;;) {
      const i = next
      next += 1
      if (i >= tasks.length) return
      results[i] = await job(tasks[i]) // eslint-disable-line no-await-in-loop
    }
  }))
  return results
}

async function collectTimedCommits(projects, { date, identities }) {
  const seen = new Set()
  const repos = []
  for (const project of projects || []) {
    for (const repo of project.repos || []) {
      if (!repo) continue
      const key = process.platform === 'win32' ? String(repo).replace(/\\/g, '/').toLowerCase() : repo
      if (seen.has(key)) continue
      seen.add(key)
      repos.push({ repo, project })
    }
  }
  const lookbackDate = addDaysLocal(date, -7)
  const results = await runPool(repos, async ({ repo, project }) => {
    const res = await execGit(repo, [
      'log', '--all',
      `--since=${lookbackDate} 00:00:00`,
      '--no-merges',
      `--pretty=tformat:${TIMED_LOG_FMT}`,
      '--date=format:%Y-%m-%d %H:%M',
    ])
    return res.ok ? parseTimedLines(project, repo, res.stdout) : []
  })
  const all = results.flat().filter((c) => c.datetime.slice(0, 10) === date && c.time && isMine(c, identities))
  // 升序稳定排序：同时刻提交保持收集顺序（与 KnowMore parse_commits 的稳定排序一致）
  return all.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
}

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

// ─── 编排：生成工时计划与提交 ───

const FILL_PLATFORMS = ['hanprint', 'zentao']

function fillPlatform(platform) {
  if (platform == null) return null
  if (!FILL_PLATFORMS.includes(platform)) throw new Error('不支持的工时平台')
  return platform
}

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

function validateManualShares(rows, key, label) {
  if (!Array.isArray(rows) || !rows.length) throw new Error(`请先选择${label}任务`)
  if (rows.some((row) => !row?.[key] || !Number.isInteger(row.percent) || row.percent <= 0 || row.percent > 100 || row.percent % HP_PERCENT_STEP)) {
    throw new Error(`每项${label}工时占比须为 ${HP_PERCENT_STEP}% 到 100% 之间的 ${HP_PERCENT_STEP}% 倍数`)
  }
  if (new Set(rows.map(row => String(row[key]))).size !== rows.length) throw new Error(`请勿重复选择同一项${label}任务`)
  if (rows.reduce((sum, row) => sum + row.percent, 0) !== 100) throw new Error(`${label}工时占比合计必须为 100%`)
}

/** 使用当前账号的任务字典构造正式条目，保留用户选定的每一项百分比。 */
async function manualHanprintItems(date, rows) {
  validateManualShares(rows, 'taskKey', '汉印')
  const catalog = hanprintTaskCatalog(await hanprint.getGroups())
  return rows.map(({ taskKey, percent }) => {
    const entry = catalog.get(taskKey)
    if (!entry) throw new Error('所选汉印任务已不可用，请刷新后重新选择')
    return hpWorkItem(entry.group, entry.task, date, percent)
  })
}

/** 只信任用户选择的编号、占比和工作内容。任务名称、工时和汉印字段均在主进程生成。 */
async function manualSubmission(payload, platform, scope) {
  const { date, dryRun, cleanupLeftovers, zt, hp } = payload
  const submit = { platform, date, dryRun, cleanupLeftovers }
  if (platform !== 'hanprint' && zt?.scope !== scope.zentao) throw new Error('请刷新当前禅道账号的任务后再提交')
  if (platform !== 'zentao' && hp?.scope !== scope.hanprint) throw new Error('请刷新当前汉印账号的任务后再提交')
  if (platform !== 'hanprint') {
    const { allocations, hours } = zt
    validateManualShares(allocations, 'taskId', '禅道')
    if (!validHours(hours)) throw new Error('请填写大于 0 且不超过 24 的总工时，最多两位小数')
    if (allocations.some(row => typeof row.work !== 'string' || !row.work.trim())) throw new Error('请填写每项禅道任务的工作内容')
    if (!platform && allocations.some(row => !row.hpTaskKey)) throw new Error('请为每项禅道任务选择对应的汉印任务')
    const amounts = allocateHours(hours, allocations.map(row => row.percent))
    if (amounts.some(n => n <= 0)) throw new Error('分配后每项工时须大于 0，请调整总工时或占比')
    const { options } = await manualZentaoTasks()
    const tasks = new Map(options.map(task => [String(task.id), task]))
    submit.tasks = allocations.map((row, i) => {
      const task = tasks.get(String(row.taskId))
      if (!task) throw new Error('所选禅道任务已不可用，请刷新后重新选择')
      return { taskId: task.id, taskName: task.name, rows: [{ date, work: row.work.trim(), consumed: amounts[i] }] }
    })
  }
  if (platform !== 'zentao') {
    const shares = platform === 'hanprint' ? hp.allocations : mergeHanprintShares(zt.allocations)
    submit.hp = { items: await manualHanprintItems(date, shares) }
  }
  const current = submissionScope()
  if ((submit.tasks && current.zentao !== scope.zentao) || (submit.hp && current.hanprint !== scope.hanprint)) {
    throw new Error('填报账号已切换，请刷新任务')
  }
  return submit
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

function validFillDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

/**
 * 提交工时（已提交过则更新覆盖）。platform 省略时沿用双平台联报。
 * - 禅道：逐任务查询当日已有工时记录，本次行依次复用已有记录 ID（表单键=effortID →
 *   更新覆盖）；行数超过已有记录时，多出的行按行号键追加（同 KnowMore 行为）
 * - 汉印：GetByDate 取当日已填记录，TaskId 匹配的条目带原 Id 提交（更新占比）；
 *   不删除其他记录；遗漏已有记录或减少禅道行数时先阻止提交，避免总量残留
 * - dryRun=true 只回显将提交的表单/条目，不写入
 * - 日期必须与所有工时行一致；写入前刷新剩余工时与已有记录，任一查询失败即停止
 */
async function submitCore(payload, platformScope) {
  const { date, dryRun } = payload || {}
  const platform = fillPlatform(payload?.platform)
  const submitZentao = platform !== 'hanprint'
  const submitHanprint = platform !== 'zentao'
  const tasks = submitZentao ? payload?.tasks : []
  if (!validFillDate(date)) {
    throw new Error('请选择有效的填报日期')
  }
  if (submitZentao && (!Array.isArray(tasks) || !tasks.length)) throw new Error('没有可提交的禅道工时数据')
  const taskIds = new Set()
  for (const t of tasks) {
    if (!t.taskId || !Array.isArray(t.rows) || !t.rows.length) throw new Error('任务数据不完整（缺少 taskId 或工时行）')
    if (taskIds.has(String(t.taskId))) throw new Error('同一任务请合并后提交')
    taskIds.add(String(t.taskId))
    for (const row of t.rows) {
      if (row.date !== date) throw new Error('工时行日期与填报日期不一致')
      if (!Number.isFinite(row.consumed) || row.consumed <= 0) throw new Error('工时必须为大于零的数值')
    }
  }
  // 新计划保留原始计算窗口。旧版留痕没有窗口，重放时不猜测当日工时。
  if (payload.workWindow) {
    const { startTime, endTime, crossDay, lunchStart, lunchEnd } = payload.workWindow
    const total = tasks.flatMap(t => t.rows).reduce((sum, row) => sum + row.consumed, 0)
    const hours = windowHours(payload.workWindow)
    if (![startTime, endTime, lunchStart, lunchEnd].every(validHM) || typeof crossDay !== 'boolean'
      || hours <= 0 || (submitZentao && total !== hours)) {
      throw new Error('填报合计与工作时段不一致，请重新生成计划。本次未写入')
    }
  }
  const hp = submitHanprint ? payload.hp : null
  const hpItems = hp && Array.isArray(hp.items) ? hp.items.filter((it) => Number(it.Percent) > 0).map((it) => ({ ...it, Id: 0 })) : []
  if (platform === 'hanprint' && !hpItems.length) throw new Error('没有可提交的汉印工时数据')
  if (hpItems.some((it) => it.WorkDate !== date)) throw new Error('汉印工时日期与填报日期不一致')
  if (hpItems.length && (hpItems.some((it) => !Number.isFinite(Number(it.Percent)) || Number(it.Percent) > 100) || round2(hpItems.reduce((sum, it) => sum + Number(it.Percent), 0)) !== 100)) {
    throw new Error('汉印本次占比合计必须为 100%，请重新生成填报计划；本次未写入')
  }
  if (hpItems.some((item) => Number(item.Percent) % HP_PERCENT_STEP !== 0)) {
    throw new Error(`汉印占比必须按 ${HP_PERCENT_STEP}% 划分，请重新生成填报计划；本次未写入`)
  }
  if (hpItems.some((item) => item.TaskId == null || item.TaskId === '')) throw new Error('缺少汉印任务 ID，请重新生成填报计划；本次未写入')
  if (new Set(hpItems.map(hpEntryKey)).size !== hpItems.length) throw new Error('汉印同一任务存在重复条目，请重新生成填报计划；本次未写入')
  const history = readFillLog().filter((entry) => entry && !entry.dryRun && entry.date === date && entry.payload)
  // 分项进度：逐任务/汉印记录已写入的结果，失败时随错误带出（fill-log 分项留痕的数据源）
  const progress = { tasks: [], hp: null, stage: 'prepare' }
  // 预览时带出的「本次未包含、提交会清理」的旧工时，渲染层据此提示；正式提交走确认后删除
  let previewLeftovers = []
  try {
    if (submitZentao) progress.stage = 'zentao-query'
    const client = submitZentao ? await zentao.ensureClient() : null
    const latestTasks = client ? await client.myTasks() : []
    const prepared = []
    // 所有查询在写入前完成；不能把查询失败当成「没有记录」。
    for (const t of tasks) {
      // myTasks 只列未完成任务：已完成/已转交的任务回退任务详情取最新剩余（完成时禅道已把 left 置 0）
      let latest = latestTasks.find((item) => String(item.id) === String(t.taskId))
      if (!latest) latest = await client.getTaskById(t.taskId) // eslint-disable-line no-await-in-loop
      if (!latest || !Number.isFinite(latest.left)) throw new Error(`无法获取任务 #${t.taskId} 最新剩余工时，已停止提交`)
      // eslint-disable-next-line no-await-in-loop
      const today = (await client.getTaskEfforts(t.taskId)).filter((e) => e.date === date)
      if (today.slice(t.rows.length).some((row) => Number(row.consumed) > 0)) {
        throw new Error(`禅道任务 #${t.taskId} 在 ${date} 已有 ${today.length} 条工时，本次只有 ${t.rows.length} 条，会遗留旧工时。请保留原项目，或先在禅道核对处理多余记录后再提交；本次未写入`)
      }
      const consumed = round2(t.rows.reduce((s, row) => s + row.consumed, 0))
      const replaced = today.slice(0, t.rows.length).reduce((s, row) => s + row.consumed, 0)
      const left = Math.max(0, round2(latest.left + replaced - consumed))
      const rows = t.rows.map((row, i) => {
        const copy = { ...row, left }
        delete copy.projectId // 只用于本机复盘，不能发送到平台
        delete copy.effortId
        if (today[i]) copy.effortId = today[i].id
        return copy
      })
      prepared.push({ ...t, rows, consumed, updated: Math.min(today.length, rows.length), appended: Math.max(0, rows.length - today.length) })
    }
    // 旧工时归属：只按本工具留痕的工作内容与工时精确匹配，不猜测记录归属。
    // 本次未包含但平台仍有本工具写入的工时 → 预览只提示；正式提交需用户确认后先删除再写入。
    const previous = new Map()
    for (const entry of submitZentao ? history : []) {
      if (entry.platformScope && entry.platformScope.zentao !== platformScope.zentao) continue
      const written = new Set((entry.tasks || []).map((t) => String(t.taskId)))
      for (const task of entry.payload.tasks || []) {
        const id = String(task.taskId)
        if (taskIds.has(id) || (!written.has(id) && entry.stage !== `zentao#${id}`)) continue
        if (!previous.has(id)) previous.set(id, [])
        previous.get(id).push(...(task.rows || []))
      }
    }
    const ztLeftovers = []
    for (const [id, oldRows] of previous) {
      const existing = (await client.getTaskEfforts(Number(id))).filter((row) => row.date === date && Number(row.consumed) > 0) // eslint-disable-line no-await-in-loop
      const owned = existing.filter((row) => oldRows.some((old) => row.work === old.work && Number(row.consumed) === Number(old.consumed)))
      if (!owned.length) continue
      ztLeftovers.push({
        platform: 'zentao',
        taskId: Number(id),
        count: owned.length,
        hours: round2(owned.reduce((sum, row) => sum + Number(row.consumed), 0)),
        effortIds: owned.map((row) => row.id),
      })
    }
    let hpClient = null
    let hpUpdated = 0
    const hpLeftovers = []
    const hpHistory = submitHanprint ? history.filter((entry) => entry.hp?.sent
      && (!entry.platformScope || entry.platformScope.hanprint === platformScope.hanprint)) : []
    if (hpItems.length || hpHistory.length) {
      progress.stage = 'hanprint-query'
      if (submissionScope().hanprint !== platformScope.hanprint) throw new Error('汉印账号已切换，请重新生成填报计划')
      hpClient = await hanprint.ensureClient()
      const saved = (await hpClient.getByDate(date)).filter((r) => r && Number(r.ProjectType) !== -2)
      // 只有本工具写入成功且类型、项目、任务、占比吻合，才允许确认删除旧记录。
      const previouslyWritten = hpHistory.filter((entry) => !entry.hp.error).flatMap((entry) => entry.payload.hp?.items || [])
      const recordKey = hpRecordKeyFor([...hpItems, ...saved, ...previouslyWritten])
      const quota = new Map()
      for (const item of previouslyWritten) {
        const key = recordKey(item)
        if (key === null || Number(item.Percent) <= 0) continue
        const signature = `${key}|${Number(item.Percent)}`
        quota.set(signature, (quota.get(signature) || 0) + 1)
      }
      const matched = new Set()
      // 更新已有报工时平台会校验归属；不带本人归属字段会被判成「修改其他人的报工记录」
      // （2026-11-05 真实平台实测）。匹配到的记录一定来自当前账号的 GetByDate，原样带回。
      const OWNER_FIELDS = ['UserId', 'UserNo', 'UserName', 'DepartId', 'DepartName']
      for (const item of hpItems) {
        const key = recordKey(item)
        const candidates = key === null ? [] : saved.filter((row) => !matched.has(row) && recordKey(row) === key)
        const hit = candidates.find((row) => hpEntryKey(row) === hpEntryKey(item)) || candidates[0]
        if (hit) {
          item.Id = hit.Id
          for (const field of OWNER_FIELDS) {
            if (hit[field] !== undefined) item[field] = hit[field]
          }
          hpUpdated += 1
          matched.add(hit)
        }
      }
      const leftover = saved.filter((item) => !matched.has(item) && Number(item.Percent) > 0)
      const foreignHp = []
      for (const item of leftover) {
        const taskKey = recordKey(item)
        const key = `${taskKey}|${Number(item.Percent)}`
        const remain = quota.get(key) || 0
        if (remain > 0) {
          quota.set(key, remain - 1)
          hpLeftovers.push({
            platform: 'hanprint', taskId: String(item.TaskId), taskKey, projectName: String(item.ProjectName || ''),
            count: 1, percent: Number(item.Percent), recordIds: [item.Id],
          })
        } else {
          foreignHp.push(item)
        }
      }
      // 非本工具写入的记录不能删，仍按原有规则拦截
      if (foreignHp.length) {
        const details = foreignHp.map((item) => `#${item.TaskId}（${item.Percent}%）`).join('、')
        const status = platform === 'hanprint' ? '本次未写入汉印' : '本次两个平台均未写入'
        throw new Error(`汉印 ${date} 仍有本次未包含的记录：${details}。直接提交会遗留占比；请重新选中相应项目，或先在汉印核对处理这些记录后再提交。程序不会删除平台记录；${status}`)
      }
    }
    const results = []
    // 全部校验通过后才清理旧工时：避免删除后又被后续校验拦下，留下半成品状态。
    if (ztLeftovers.length || hpLeftovers.length) {
      const leftovers = [...ztLeftovers, ...hpLeftovers]
      const describe = (item) => item.platform === 'hanprint'
        ? `汉印任务 #${item.taskId} 在 ${date} 仍有本工具提交的 ${item.percent}% 占比`
        : `禅道任务 #${item.taskId} 在 ${date} 仍有本工具提交的 ${item.count} 条工时（${item.hours}h），本次未包含该任务`
      const detail = leftovers.map(describe).join('；')
      if (dryRun) {
        previewLeftovers = leftovers
      } else if (payload.cleanupLeftovers !== true) {
        const error = new Error(`${detail}。继续提交会先删除这些记录，请确认后重试`)
        error.code = 'leftovers'
        error.leftovers = leftovers
        throw error
      } else {
        progress.stage = 'cleanup'
        for (const item of leftovers) {
          if (item.platform === 'hanprint') {
            for (const recordId of item.recordIds) {
              await hpClient.del(recordId) // eslint-disable-line no-await-in-loop
            }
          } else {
            for (const effortId of item.effortIds) {
              await client.deleteEstimate(effortId) // eslint-disable-line no-await-in-loop
            }
          }
        }
        // 删除后回查：指定记录仍在则停止，不能再写入叠加
        if (hpLeftovers.length) {
          const saved = (await hpClient.getByDate(date)).filter((r) => r && Number(r.ProjectType) !== -2)
          const remaining = saved.filter((row) => hpLeftovers.some((item) => item.recordIds.includes(row.Id)))
          if (remaining.length) throw new Error(`汉印的旧报工删除未生效（仍有 ${remaining.length} 条），本次未写入`)
        }
        for (const item of ztLeftovers) {
          const remaining = (await client.getTaskEfforts(item.taskId)).filter((row) => item.effortIds.includes(row.id)) // eslint-disable-line no-await-in-loop
          if (remaining.length) throw new Error(`禅道任务 #${item.taskId} 的旧工时删除未生效（仍有 ${remaining.length} 条），本次未写入`)
        }
      }
    }
    for (const t of prepared) {
      progress.stage = `zentao#${t.taskId}`
      // eslint-disable-next-line no-await-in-loop
      const r = await client.recordEfforts(t.taskId, t.rows, !!dryRun)
      progress.tasks.push({
        taskId: t.taskId,
        taskName: t.taskName || '',
        consumed: t.consumed,
        verified: !!r.verified,
        updated: t.updated,
        appended: t.appended,
      })
      results.push({
        taskId: t.taskId,
        taskName: t.taskName || '',
        consumed: t.consumed,
        updated: t.updated,
        appended: t.appended,
        ...r,
      })
    }
    let hpResult = null
    if (hpItems.length) {
      progress.stage = 'hanprint'
      // 联报时保留之前已完成的禅道结果，单独记录汉印结果。
      try {
        hpResult = await hpClient.add(hpItems, !!dryRun)
        hpResult.updated = hpUpdated
        hpResult.appended = hpItems.length - hpUpdated
      } catch (e) {
        hpResult = { error: (e && e.message) || String(e), updated: hpUpdated, appended: hpItems.length - hpUpdated }
      }
      progress.hp = hpResult.error
        ? { sent: hpItems.length, error: hpResult.error }
        : { sent: hpItems.length, updated: hpResult.updated || 0, appended: hpResult.appended || 0 }
    }
    return { dryRun: !!dryRun, results, hp: hpResult, ...(previewLeftovers.length ? { leftovers: previewLeftovers } : {}) }
  } catch (e) {
    // 失败现场：已完成哪些任务、断在哪个环节、响应原文——随错误带出供日志留痕
    e.fillProgress = { tasks: progress.tasks, hp: progress.hp, stage: progress.stage, raw: e.rawBody }
    throw e
  }
}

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

/** 按留痕时间重新提交：取该条日志存档的提交载荷原样重放（复用 submit，重新留痕）。
 * 载荷里的 left 是旧值，submit 会按平台最新剩余重算；禅道/汉印已有记录按 ID 复用
 * 更新覆盖，不会重复写入。仅失败记录可重放（成功的已写入并核实，重放无意义）。 */
async function resubmit(at, options) {
  const entry = readFillLog().find((e) => e && e.at === at)
  if (!entry) throw new Error('没有这条提交记录')
  if (entry.dryRun) throw new Error('预览记录不能重新提交')
  if (!isFailedLog(entry)) throw new Error('该记录已提交成功，无需重新提交')
  if (!entry.payload) {
    throw new Error('该记录没有存档提交载荷，请在填报页重新提交')
  }
  const requestedPlatform = fillPlatform(options?.platform)
  const scope = submissionScope()
  const retryPlatforms = logRetryPlatforms(entry, scope)
  if (!retryPlatforms.length || (requestedPlatform && !retryPlatforms.includes(requestedPlatform))) {
    throw new Error('该平台无可重提的失败工时，或账号已切换，请在填报页重新生成')
  }
  const platform = requestedPlatform || entry.payload.platform
    || (retryPlatforms.length === 1 && (entry.hp?.error || logPlatforms(entry).length > 1) ? retryPlatforms[0] : null)
  const hp = platform === 'zentao' ? null : entry.payload.hp
  let replayHp = hp
  if (Array.isArray(hp?.items)) {
    const positive = hp.items.filter((item) => Number(item.Percent) > 0)
    const stored = positive.map((item) => Number(item.Percent))
    // 旧版按 1% 保存。合计有效时按新档位重分，原始留痕仍可用来核对旧记录的归属。
    if (stored.every((percent) => percent <= 100)
      && stored.some((percent) => percent % HP_PERCENT_STEP !== 0)
      && round2(stored.reduce((sum, percent) => sum + percent, 0)) === 100) {
      const allocationError = hpAllocationError(positive.length)
      if (allocationError) throw new Error(`${allocationError}请重新生成填报计划。`)
      const percentages = allocateHpPercentages(stored, 100)
      replayHp = { ...hp, items: positive.map((item, index) => ({ ...item, Percent: percentages[index] })) }
    }
  }
  return submit({ ...entry.payload, platform, hp: replayHp, dryRun: false, cleanupLeftovers: !!options?.cleanupLeftovers })
}

/** 本机当天日期（YYYY-MM-DD） */
function todayLocal() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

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

let lastFillTime = 0

function localStamp() {
  lastFillTime = Math.max(Date.now(), lastFillTime + 1)
  const d = new Date(lastFillTime)
  const p = (n) => String(n).padStart(2, '0')
  // 带毫秒：同一秒内可能连发多条留痕（失败后立刻重放），秒级时间戳会撞键导致
  // resubmit 匹配到错误的条目；显示层自行截断到秒
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`
}

/** 留痕只保存平台和账号的摘要，不包含密码、令牌，避免切换平台后误用旧记录。 */
function submissionScope(cfg = store.load()) {
  const scope = (key) => {
    const platform = cfg[key] || {}
    return createHash('sha256').update(JSON.stringify([String(platform.baseUrl || '').replace(/\/+$/, ''), platform.account || '', platform.clientId || ''])).digest('hex')
  }
  return { zentao: scope('zentao'), hanprint: scope('hanprint') }
}

let submissionRunning = false
/** 主进程统一互斥，普通提交、预览与失败重放都必须经过同一入口。 */
async function submit(payload) {
  if (submissionRunning) throw new Error('已有填报正在处理，请等待完成后再提交')
  submissionRunning = true
  try {
    return await submitLogged(payload)
  } finally {
    if (!payload?.dryRun && payload?.platform !== 'hanprint') recentZentao = null
    if (!payload?.dryRun && payload?.platform !== 'zentao') {
      pendingHanprint = null
      recentHanprint = null
    }
    submissionRunning = false
  }
}

/** 包住 submitCore 做成败留痕（分项结果 + 提交载荷），失败原样抛出。 */
async function submitLogged(payload) {
  const { date, dryRun } = payload || {}
  const platform = fillPlatform(payload?.platform)
  const platformScope = submissionScope()
  if (payload?.manual) {
    if (!validFillDate(date)) throw new Error('请选择有效的填报日期')
    payload = await manualSubmission(payload, platform, platformScope)
  }
  const hp = platform === 'zentao' ? null : payload?.hp
  const tasksIn = platform !== 'hanprint' && Array.isArray(payload?.tasks) ? payload.tasks : []
  const archive = {
    date, tasks: tasksIn, hp: hp && Array.isArray(hp.items) ? { items: hp.items } : null,
    ...(platform && { platform }),
    ...(payload?.workWindow && { workWindow: payload.workWindow }),
  }
  try {
    const r = await submitCore(payload, platformScope)
    if (!dryRun) {
      const sent = hp && Array.isArray(hp.items) ? hp.items.filter((it) => Number(it.Percent) > 0).length : 0
      const at = localStamp()
      const warning = appendFillLog({
        at,
        platformScope,
        date,
        dryRun: false,
        tasks: r.results.map((x) => ({ taskId: x.taskId, taskName: x.taskName, consumed: x.consumed, verified: !!x.verified, updated: x.updated, appended: x.appended })),
        hp: r.hp && r.hp.error
          ? { sent, error: r.hp.error }
          : (r.hp ? { sent, updated: r.hp.updated || 0, appended: r.hp.appended || 0 } : (sent ? { sent, updated: 0, appended: sent } : null)),
        ztTasks: r.results.length,
        hpSent: sent,
        payload: archive,
      })
      if (warning) r.historyError = warning
      else r.logAt = at
    }
    return r
  } catch (e) {
    const prog = e.fillProgress || { tasks: [], hp: null, stage: '' }
    if (!dryRun) {
      const total = tasksIn.length
      const done = prog.tasks.length
      if (done > 0) e.message += `（已写入 ${done}/${total} 个禅道任务）`
      // 待用户确认的旧工时清理不是失败：确认后同一动作会重新提交，不在这里留痕免得误导
      if (e.code !== 'leftovers') {
        const at = localStamp()
        const warning = appendFillLog({
          at,
          platformScope,
          date,
          dryRun: false,
          tasks: prog.tasks,
          hp: prog.hp,
          ztTasks: done,
          hpSent: prog.hp ? prog.hp.sent : 0,
          error: (e && e.message) || String(e),
          stage: prog.stage,
          raw: prog.raw,
          payload: archive,
        })
        if (!warning) e.logAt = at
        if (done > 0) e.message += warning ? '，请先到平台核对' : '，可在提交记录中重新提交'
        if (warning && warning !== e.message) e.message += `。本次记录未保存：${warning}`
      }
    }
    delete e.fillProgress
    throw e
  }
}

module.exports = {
  hm,
  workMinutes,
  resolveEndTime,
  isCrossDay,
  workStartForCard,
  stripPrefix,
  distributeByProject,
  parseTimedLines,
  isMine,
  collectTimedCommits,
  listBindings,
  bindProject,
  unbindProject,
  suggestTask,
  buildSubmitTasks,
  buildHpItems,
  plan,
  submit,
  listLog,
  resubmit,
  removeLog,
  records,
}
