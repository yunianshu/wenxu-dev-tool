/**
 * 一键填报 · 工时计算 —— 时间解析、工作窗口分钟数、按项目分配工时；
 * 计划生成、提交校验与汉印条目共用这里的取整（round2）与时间格式校验（validHM）。
 */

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

module.exports = {
  hm, validHM, round2, workMinutes, resolveEndTime, isCrossDay, workStartForCard,
  stripPrefix, MIN_PROJECT_HOURS, windowHours, distributeByProject,
}
