// 手动分配在页面和主进程使用同一套换算规则。这里不依赖平台、文件或运行时。
export const PERCENT_STEP = 5
export const MAX_TASKS = 100 / PERCENT_STEP

export function validHours(hours) {
  return Number.isFinite(hours) && hours > 0 && hours <= 24 && Math.round(hours * 100) / 100 === hours
}

/** 以 0.01 小时为单位，按余数从大到小补齐尾差，保证明细与输入总量相等。 */
export function allocateHours(hours, percentages) {
  if (!validHours(hours) || !percentages.length || percentages.reduce((sum, n) => sum + n, 0) !== 100) return []
  const units = Math.round(hours * 100)
  const weights = percentages.map(n => units * n)
  const assigned = weights.map(n => Math.floor(n / 100))
  const extra = units - assigned.reduce((sum, n) => sum + n, 0)
  const order = weights.map((_, i) => i).sort((a, b) => weights[b] % 100 - weights[a] % 100 || a - b)
  for (let i = 0; i < extra; i++) assigned[order[i]]++
  return assigned.map(n => n / 100)
}

/** 多条禅道任务可以归入同一条汉印工时，保留用户分配的占比之和。 */
export function mergeHanprintShares(allocations) {
  const shares = new Map()
  for (const { hpTaskKey, percent } of allocations) {
    shares.set(hpTaskKey, (shares.get(hpTaskKey) || 0) + percent)
  }
  return [...shares].map(([taskKey, percent]) => ({ taskKey, percent }))
}
