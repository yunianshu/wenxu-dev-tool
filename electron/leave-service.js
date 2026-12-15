const fs = require('node:fs')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')

const MINUTE = 60000
const PLAN_TTL = 10 * MINUTE
const DEFAULT_WORK_START = '08:30'
// 迟到请假口径：08:30–08:45 的迟到优先走每月 5 次/50 分钟额度，额度不够才请 0.5 小时；
// 08:46–09:15 请上班后 0.5 小时（09:00 后余量计入额度，不足升级为覆盖到岗的整段请假）；
// 09:16 起一律按到达时刻向上取整到半小时请假，一天最多 8 小时，超出部分不再多请。
// 假种按天级联：调休 → 年假 → 调休+年假分段拼够；两者合计不足则该日先不处理。
const LEAVE_BLOCK = 30 * MINUTE
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const EARLY_TOLERANCE = 15 * MINUTE
const LATE_GRACE = 15 * MINUTE
const MAX_TOLERATED_DAYS_PER_MONTH = 5
const MAX_TOLERATED_MINUTES_PER_MONTH = 50
const MAX_LEAVE_HOURS_PER_DAY = 8
// 午休 12:00–13:00 不计入请假时长：跨午休的请假按有效工时计算时长与终点。
const LUNCH = ['12:00', '13:00']
const lunchOverlap = (a, b, ls, le) => Math.max(0, Math.min(b, le) - Math.max(a, ls))
const effectiveMs = (a, b, ls, le) => Math.max(0, b - a - lunchOverlap(a, b, ls, le))
/** 从 from 起累计 ms 有效工时对应的墙钟时刻（跨午休自动跳过）。 */
const advanceMs = (from, ms, ls, le) => {
  if (from >= le) return from + ms
  const base = from >= ls ? le : from
  const morningLeft = Math.max(0, ls - base)
  if (ms <= morningLeft) return base + ms
  return le + (ms - morningLeft)
}
const stamp = (s) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(s || ''))
  if (!match) return NaN
  const [, y, m, d, h, mi, sec = '0'] = match
  if (+h > 23 || +mi > 59 || +sec > 59) return NaN
  const result = Date.UTC(+y, +m - 1, +d, +h, +mi, +sec)
  return new Date(result).toISOString().slice(0, 10) === `${y}-${m}-${d}` ? result : NaN
}
const formatStamp = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
// 北森请假按完整分钟判断：30 分 59 秒仍按 30 分钟，不把秒数进到下一分钟。
const minuteStamp = (s) => Math.floor(stamp(s) / MINUTE) * MINUTE
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && Number.isFinite(stamp(`${s} 00:00`))
const validTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s || '')

/** 已有请假记录的时长；按天申请时用配置的每日有效工时换算，无法识别时返回 null。 */
function leaveHours(leave, dailyHours) {
  const match = /^(\d+(?:\.\d+)?)\s*(小时|天)$/.exec(String(leave.hoursText || '').trim())
  if (!match) return null
  return match[2] === '小时' ? Number(match[1]) : Number(match[1]) * dailyHours
}

/** 一天内的有效工时（扣除午休），用于把按天申请的时长换算成小时。 */
function dailyWorkHours(options) {
  const date = options.until
  const from = stamp(`${date} ${options.workStart}`)
  const to = stamp(`${date} ${options.workEnd}`)
  const lunchStart = stamp(`${date} ${LUNCH[0]}`)
  const lunchEnd = stamp(`${date} ${LUNCH[1]}`)
  return effectiveMs(from, to, lunchStart, lunchEnd) / HOUR
}

const shanghaiDate = (ms = Date.now()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))
const RANGE_MODES = new Set(['month', 'today', 'through-today', 'fixed'])

function normalizeOptions(input = {}, now = Date.now()) {
  const today = shanghaiDate(now)
  const result = { since: input.since || `${today.slice(0, 7)}-01`, until: input.until || today, workStart: input.workStart || DEFAULT_WORK_START, workEnd: input.workEnd || '17:30' }
  if (!validDate(result.since) || !validDate(result.until) || result.since > result.until || result.until > today) throw new Error('请选择有效的历史日期范围，截止日期不能晚于今天')
  const defaultMode = (input.monthToDate ?? (!input.since && !input.until)) ? 'month' : 'fixed'
  result.rangeMode = RANGE_MODES.has(input.rangeMode) ? input.rangeMode : defaultMode
  if (!validTime(result.workStart) || !validTime(result.workEnd) || result.workStart >= result.workEnd) throw new Error('上下班时间应为同一天内的有效时间，且下班晚于上班')
  return result
}

// 额度以自然月统计；选区只控制本次申请，不缩小核对范围。
function monthlyOptions(options, now = Date.now()) {
  const month = options.until.slice(0, 7)
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10)
  return { ...options, since: `${options.since.slice(0, 7)}-01`, until: last < shanghaiDate(now) ? last : shanghaiDate(now) }
}

async function readLeaveRecords(adapter, input, now = Date.now()) {
  const month = input?.month
  const since = `${month}-01`
  if (typeof month !== 'string' || !validDate(since) || since > shanghaiDate(now)) throw new Error('请选择有效的请假记录月份')
  const range = monthlyOptions({ since, until: since }, now)
  const leaves = await adapter.records(range)
  return {
    month,
    records: leaves
      .filter(leave => ['1', '3'].includes(leave.documentType) && stamp(leave.start) < stamp(leave.end))
      .sort((a, b) => b.start.localeCompare(a.start) || a.id.localeCompare(b.id))
      .map(({ id, typeName, start, end, hoursText, statusText, status, revocation }) => ({
        id, typeName, start, end, hoursText,
        status: revocation === '已销假' ? revocation : statusText || ({ '1': '审批中', '2': '已通过' })[status] || '状态待核对',
      })),
  }
}

function activeLeave(leave) {
  return ['1', '2'].includes(leave.status) && leave.revocation !== '已销假'
}

/**
 * 某天的考勤首打卡 HH:MM（供一键填报自动带出上班时间）：只读当天出勤列表。
 * 当天没有记录、还没打卡，或首打卡不在当天（跨夜班次）时返回空串，由调用方沿用默认值。
 */
async function readFirstCard(adapter, date, now = Date.now()) {
  if (!validDate(date) || date > shanghaiDate(now)) throw new Error('请选择有效的考勤日期')
  const { attendance } = await adapter.attendance({ since: date, until: date })
  const rows = (Array.isArray(attendance) ? attendance : []).filter((row) => row?.date === date)
  if (rows.length > 1) throw new Error('同一天存在多条出勤记录，请在北森核对')
  const firstCard = String(rows[0]?.firstCard || '')
  return firstCard.slice(0, 10) === date && validTime(firstCard.slice(11, 16)) ? firstCard.slice(11, 16) : ''
}
const overlap = (a, b, c, d) => a < d && c < b
const entryKey = (staffId, entry) => [staffId, entry.typeId, entry.start, entry.end].join('|')
const preparedKey = (entry) => JSON.stringify([entry.typeId, entry.start, entry.end, entry.hours])
const markerId = (entry) => createHash('sha256').update(entry.key).digest('hex')
const matchesMarker = (leave, entry) => activeLeave(leave) && leave.typeId === (entry.typeId || entry.key.split('|')[1]) && leave.start.slice(0, 16) === entry.start && leave.end.slice(0, 16) === entry.end && /^\d+(?:\.\d+)?\s*小时$/.test(leave.hoursText) && Number.parseFloat(leave.hoursText) === entry.hours

// 北森明确标记迟到、但按所选上班时间会漏算时，仅该日按默认班次核算。
// 当日状态可能尚未结算，其他记录仍按所选班次和首卡计算。
function attendanceStart(record, workStart) {
  if (workStart > DEFAULT_WORK_START && record.dayType === '1' && String(record.status || '').trim() === '迟到') {
    const first = minuteStamp(record.firstCard)
    if (first > stamp(`${record.date} ${DEFAULT_WORK_START}`) && first <= stamp(`${record.date} ${workStart}`)) return DEFAULT_WORK_START
  }
  return workStart
}

function buildPlan(source, options, blocked = {}, banned = new Set(), overrides = {}) {
  if (!source?.staffId || !Array.isArray(source.attendance) || !Array.isArray(source.leaves) || !Array.isArray(source.balances)) throw new Error('北森出勤或余额数据不完整')
  const balances = source.balances.map((item) => {
    if (item.unlimited) {
      if (item.available !== false && !item.id) throw new Error(`${item.name}假种标识不完整`)
      return { ...item, hours: null, usable: item.available === false ? 0 : Infinity, used: 0, remaining: null }
    }
    if (!Number.isFinite(item.hours) || item.hours < 0 || (item.hours > 0 && !item.id)) throw new Error(`${item.name}余额数据不完整`)
    return { ...item, usable: Math.floor((item.hours + 1e-8) * 2) / 2, used: 0 }
  })
  if (!balances.some((item) => item.name === '调休假')) throw new Error('调休假余额数据不完整')
  if (!balances.some((item) => item.name === '年假')) throw new Error('年假余额数据不完整')
  // 调休条目（加班获得日 + 有效期）：请假日只能使用获得日更早且未过期的条目；
  // 未提供条目时（旧数据/隔离夹具）退回总额限制。
  const compEntries = Array.isArray(source.compEntries)
    ? source.compEntries
      .filter((entry) => entry && Number.isFinite(entry.hours) && entry.hours > 0 && validDate(entry.earnedDate) && validDate(entry.expires))
      .map((entry) => ({ ...entry, usable: Math.floor((entry.hours + 1e-8) * 2) / 2, used: 0 }))
      .sort((a, b) => a.expires.localeCompare(b.expires) || a.earnedDate.localeCompare(b.earnedDate))
    : null
  const rows = []
  const candidates = []
  const coveredResiduals = []
  const dates = new Set()
  if (source.leaves.some((leave) => !leave.status || (activeLeave(leave) && (!Number.isFinite(stamp(leave.start)) || !Number.isFinite(stamp(leave.end)) || stamp(leave.start) >= stamp(leave.end))))) throw new Error('已有请假记录不完整，请在北森核对')
  for (const record of [...source.attendance].sort((a, b) => b.date.localeCompare(a.date))) {
    if (record.date.slice(0, 7) < options.since.slice(0, 7) || record.date.slice(0, 7) > options.until.slice(0, 7)) continue
    const selected = record.date >= options.since && record.date <= options.until
    if (!validDate(record.date) || dates.has(record.date)) throw new Error('出勤日期无效或同一天存在多条记录，请在北森核对')
    dates.add(record.date)
    const row = { date: record.date, firstCard: record.firstCard || '', lateMinutes: 0, hours: 0, status: 'skipped', reason: '', allocations: [] }
    if (selected) rows.push(row)
    if (record.dayType !== '1') { row.reason = record.dayType ? '非工作日' : '班次类型不明，请在北森核对'; continue }
    if (!record.firstCard) { row.reason = '缺少首打卡，需手动核对'; continue }
    const first = minuteStamp(record.firstCard)
    const start = stamp(`${record.date} ${attendanceStart(record, options.workStart)}`)
    const end = stamp(`${record.date} ${options.workEnd}`)
    if (!Number.isFinite(first) || record.firstCard.slice(0, 10) !== record.date || first >= end) { row.status = 'blocked'; row.reason = '首打卡超出当天工作时间，需手动核对'; continue }
    if (first <= start) { row.reason = '未迟到'; continue }
    row.lateMinutes = (first - start) / MINUTE
    // 已有申请只需覆盖到请假块结束；9:00 后的余量按规则允许不请。
    const leaveEnd = start + LEAVE_BLOCK
    const graceEnd = leaveEnd + LATE_GRACE
    const coverageEnd = first <= graceEnd ? Math.min(first, leaveEnd) : first
    const overlaps = source.leaves.filter((leave) => activeLeave(leave) && overlap(start, coverageEnd, stamp(leave.start), stamp(leave.end)))
    if (overlaps.length) {
      let covered = start
      for (const leave of overlaps.sort((a, b) => a.start.localeCompare(b.start))) {
        if (stamp(leave.start) <= covered && !/部分/.test(leave.revocation || '') && ['1', '3'].includes(leave.documentType)) covered = Math.max(covered, stamp(leave.end))
      }
      const isCovered = covered >= coverageEnd
      row.status = isCovered ? 'covered' : 'blocked'
      row.reason = isCovered ? '已有审批中或已通过的请假覆盖' : '存在重叠或部分销假的申请，请在北森核对'
      if (isCovered) {
        // 已有请假覆盖终点之后仍迟到的分钟是既成事实，计入当月迟到额度且不可调整。
        const coveredEnd = Math.min(covered, first)
        const coveredResidual = first <= graceEnd ? Math.max(0, (first - coveredEnd) / MINUTE) : 0
        if (coveredResidual > 0) {
          row.residualLate = coveredResidual
          row.remainingLate = coveredResidual
          row.reason = `已有请假覆盖，${formatStamp(coveredEnd).slice(11)} 后 ${coveredResidual} 分钟计入本月迟到额度`
          coveredResiduals.push(row)
        }
      }
      continue
    }
    if (/(?:假|出差|外出|补签)/.test(record.remark || '')) { row.status = 'blocked'; row.reason = '考勤备注已有相关申请，需手动核对'; continue }
    if (!selected) {
      // 选区外不假设将来会补请假，只统计已经发生的额度内迟到。
      if (first - start <= EARLY_TOLERANCE) {
        row.residualLate = row.lateMinutes
        coveredResiduals.push(row)
      }
      continue
    }
    if (blocked[record.date]) { row.status = 'blocked'; row.reason = blocked[record.date]; continue }
    // 基础请假：08:30–08:45 为 0（可只计迟到）；08:46–09:15 为 0.5 小时；
    // 09:16 起按有效迟到（扣除午休）向上取整。是否计算迟到由额度或用户选择决定：
    // 计算迟到用基础请假并把余量计入额度；不计算则多请 0.5 小时覆盖余量。
    const ls = stamp(`${record.date} ${LUNCH[0]}`)
    const le = stamp(`${record.date} ${LUNCH[1]}`)
    const firstWindowEnd = start + EARLY_TOLERANCE
    const longLeave = first > graceEnd
    const baseHours = longLeave ? Math.ceil(effectiveMs(start, first, ls, le) / LEAVE_BLOCK) / 2 : first <= firstWindowEnd ? 0 : 0.5
    const residualLate = longLeave ? 0 : first <= firstWindowEnd ? row.lateMinutes : Math.max(0, (first - leaveEnd) / MINUTE)
    row.leaveStart = formatStamp(start)
    row.baseHours = baseHours
    row.residualLate = residualLate
    row.residualKind = first <= firstWindowEnd ? 'early' : residualLate > 0 ? 'grace' : ''
    row.countLate = false
    row.mandatory = first > firstWindowEnd
    row.status = 'candidate'
    candidates.push(row)
  }
  // 每月迟到额度三条件同时成立：最多 5 次、合计 50 分钟、每次 ≤15 分钟（窗口已保证）。
  // 默认额度够就计算迟到（少请假）；不够（含用户手动勾选）一律强制多请 0.5 小时，不产生超额方案。
  const quota = new Map()
  const quotaFor = (month) => quota.get(month) || { days: 0, minutes: 0 }
  // 已覆盖日期的余量是既成事实，优先占额（可能超限，卡片如实展示）。
  for (const row of coveredResiduals.sort((a, b) => b.date.localeCompare(a.date))) {
    const used = quotaFor(row.date.slice(0, 7))
    used.days += 1
    used.minutes += row.residualLate
    quota.set(row.date.slice(0, 7), used)
  }
  const tryConsume = (row) => {
    const month = row.date.slice(0, 7)
    const used = quotaFor(month)
    if (used.days + 1 > MAX_TOLERATED_DAYS_PER_MONTH || used.minutes + row.residualLate > MAX_TOLERATED_MINUTES_PER_MONTH) return false
    used.days += 1
    used.minutes += row.residualLate
    quota.set(month, used)
    return true
  }
  const residualRows = candidates.filter((row) => row.residualLate > 0)
  const explicit = (row) => typeof overrides[row.date]?.countLate === 'boolean'
  const byDate = (a, b) => b.date.localeCompare(a.date)
  const explicitRows = residualRows.filter(explicit).sort(byDate)
  const graceRows = residualRows.filter((row) => !explicit(row) && row.residualKind === 'grace').sort(byDate)
  const earlyRows = residualRows.filter((row) => !explicit(row) && row.residualKind === 'early').sort(byDate)
  for (const row of explicitRows) row.countLate = overrides[row.date].countLate && tryConsume(row)
  for (const row of [...graceRows, ...earlyRows]) row.countLate = tryConsume(row)
  const lunchOf = (row) => [stamp(`${row.date} ${LUNCH[0]}`), stamp(`${row.date} ${LUNCH[1]}`)]
  for (const row of candidates) {
    // 余量为 0（08:46–09:00 到岗，含 9 点整）没有可计迟到，固定基础请假，忽略 countLate。
    const rawHours = row.baseHours + (!row.countLate && row.residualLate > 0 ? 0.5 : 0)
    row.hours = Math.min(rawHours, MAX_LEAVE_HOURS_PER_DAY)
    row.cappedDay = rawHours > MAX_LEAVE_HOURS_PER_DAY
    row.remainingLate = row.countLate ? row.residualLate : 0
    if (row.hours > 0) row.leaveEnd = formatStamp(advanceMs(stamp(row.leaveStart), row.hours * 60 * MINUTE, ...lunchOf(row)))
    if (row.hours === 0) {
      row.status = 'tolerated'
      row.reason = `15 分钟内迟到 ${row.lateMinutes} 分钟，计入本月迟到额度，不申请`
    }
  }
  // 假种按天级联：整段调休 → 整段年假 → 调休+年假拼够 → 事假补差额；
  // 用户可在 overrides 里指定单日假种（余额不足则阻断）。分段按有效工时首尾相接。
  const comp = balances.find((item) => item.name === '调休假')
  const annual = balances.find((item) => item.name === '年假')
  const fallback = balances.find((item) => item.unlimited && item.available !== false)
  // 调休可用性按请假日计算：获得日 ≤ 请假日 ≤ 有效期（当天加班可用于当天迟到，之前的日期不可）。
  const compValid = (entry, date) => entry.earnedDate <= date && date <= entry.expires
  const compFor = (date) => {
    if (comp.available === false || banned.has(`${date}|${comp.id}`)) return 0
    if (!compEntries) return Math.max(0, comp.usable - comp.used)
    return Math.min(Math.max(0, comp.usable - comp.used), compEntries.reduce((sum, entry) => sum + (compValid(entry, date) ? entry.usable - entry.used : 0), 0))
  }
  const compConsume = (date, take) => {
    if (!compEntries) return
    let left = take
    for (const entry of compEntries) {
      if (left <= 1e-9) break
      if (!compValid(entry, date)) continue
      const use = Math.min(entry.usable - entry.used, left)
      if (use <= 0) continue
      entry.used = Math.round((entry.used + use) * 1000000) / 1000000
      left = Math.round((left - use) * 1000000) / 1000000
    }
  }
  const compPoolLeft = () => Math.min(Math.max(0, comp.usable - comp.used), compEntries ? compEntries.reduce((sum, entry) => sum + entry.usable - entry.used, 0) : Infinity)
  const available = (row, balance) => {
    if (!balance || balance.available === false || banned.has(`${row.date}|${balance.id}`)) return 0
    if (balance === comp) return compFor(row.date)
    return balance.unlimited ? Infinity : Math.max(0, balance.usable - balance.used)
  }
  const push = (row, balance, take, cursor) => {
    const end = advanceMs(cursor, take * 60 * MINUTE, ...lunchOf(row))
    row.allocations.push({ id: `${row.date}:${balance.id}`, date: row.date, firstCard: row.firstCard, start: formatStamp(cursor), end: formatStamp(end), hours: take, typeId: balance.id, typeName: balance.name })
    balance.used = Math.round((balance.used + take) * 1000000) / 1000000
    if (balance === comp) compConsume(row.date, take)
    return end
  }
  const reasonFor = (row, segments) => {
    if (row.typeFallback) return `${row.typeFallback}余额不足，自动改用 ${segments.map((item) => item.balance.name).join('+')}`
    if (row.compRestricted) return `调休获得日晚于请假日或已过期，改用 ${segments.map((item) => item.balance.name).join('+')}`
    if (!row.countLate && row.residualLate > 0) return '不计算迟到，多请 0.5 小时'
    if (row.remainingLate > 0) return `${row.leaveEnd.slice(11)} 后仍有 ${row.remainingLate} 分钟迟到，计入本月额度`
    if (segments.length > 1) return `${segments.map((item) => item.balance.name).join('+')} 分段拼够`
    if (row.cappedDay) return '一天最多请 8 小时，已按 8 小时申请'
    if (row.hours > 0.5) return `${row.leaveStart.slice(11)}–${row.leaveEnd.slice(11)} 请 ${row.hours} 小时`
    return '待确认'
  }
  const leaveRows = candidates.filter((row) => row.hours > 0)
  // 按最早日期优先分配：最早一天可用的调休条目子集最小（获得日 ≤ 请假日），晚的日期先拿会把获得日早的条目消耗掉，导致最早一天拿不到调休。
  for (const row of [...leaveRows].sort((a, b) => a.date.localeCompare(b.date))) {
    const override = overrides[row.date] || {}
    const cursor = stamp(row.leaveStart)
    // 指定假种只在余额足够时生效；不足（含取消“计算迟到”多请 0.5 小时后）自动回退级联，
    // 调休与年假都严格按余额限制，差额由事假补足。
    const forced = balances.find((item) => item.id === override.typeId)
    const forcedReady = forced && forced.available !== false && !banned.has(`${row.date}|${forced.id}`) && available(row, forced) + 1e-8 >= row.hours
    // 指定调休但当天不可用（获得日晚于当天或已过期）与余额不足分别说明。
    if (forced && !forcedReady && forced === comp && compPoolLeft() > 0 && compFor(row.date) === 0) row.compRestricted = true
    else if (forced && !forcedReady) row.typeFallback = forced.name
    if (forcedReady) {
      push(row, forced, row.hours, cursor)
      row.status = 'ready'
      row.reason = reasonFor(row, [{ balance: forced }])
      continue
    }
    const segments = []
    let remaining = row.hours
    let next = cursor
    const add = (balance, take) => {
      if (take <= 0) return
      segments.push({ balance, take })
      remaining = Math.round((remaining - take) * 1000000) / 1000000
    }
    const compAvailable = available(row, comp)
    const annualAvailable = available(row, annual)
    if (compAvailable + 1e-8 >= remaining) add(comp, remaining)
    else if (annualAvailable + 1e-8 >= remaining) add(annual, remaining)
    else {
      if (compAvailable > 0) add(comp, Math.min(compAvailable, remaining))
      if (remaining > 0 && annualAvailable > 0) add(annual, Math.min(annualAvailable, remaining))
      const fallbackAvailable = available(row, fallback)
      if (remaining > 0 && fallbackAvailable > 0) add(fallback, Math.min(fallbackAvailable === Infinity ? remaining : fallbackAvailable, remaining))
    }
    if (remaining > 1e-8) {
      row.status = 'blocked'
      row.reason = '调休假、年假与事假合计不足以覆盖当天请假时长，先不处理'
      continue
    }
    for (const segment of segments) next = push(row, segment.balance, segment.take, next)
    // 调休有余额但当天用不了（获得日晚于当天或已过期）时说明原因，避免误解。
    if (!segments.some((segment) => segment.balance === comp) && compPoolLeft() > 0 && available(row, comp) === 0) row.compRestricted = true
    row.status = 'ready'
    row.reason = reasonFor(row, segments)
  }
  for (const row of candidates) {
    if (row.leaveStart.slice(11) !== options.workStart) row.reason += `（北森标记迟到，按 ${row.leaveStart.slice(11)} 起算）`
  }
  // 范围内已有申请（审批中/已通过）按假种汇总：只用于「总共请假」卡片与分布弹层，不参与方案计算。
  // 多天记录按落在选区内外的天数比例折算；时长单位无法识别的记录单独计数，界面提示核对。
  const dailyHours = dailyWorkHours(options)
  const existingByType = new Map()
  let existingHours = 0
  let existingCount = 0
  let existingUnknown = 0
  for (const leave of source.leaves) {
    if (!activeLeave(leave) || !['1', '3'].includes(leave.documentType)) continue
    const startDay = String(leave.start || '').slice(0, 10)
    const endDay = String(leave.end || '').slice(0, 10)
    if (!validDate(startDay) || !validDate(endDay) || endDay < startDay) continue
    const from = startDay < options.since ? options.since : startDay
    const to = endDay > options.until ? options.until : endDay
    if (from > to) continue
    const hours = leaveHours(leave, dailyHours)
    if (!Number.isFinite(hours) || hours <= 0) { existingUnknown += 1; continue }
    const days = (stamp(`${endDay} 00:00`) - stamp(`${startDay} 00:00`)) / DAY + 1
    const inRange = (stamp(`${to} 00:00`) - stamp(`${from} 00:00`)) / DAY + 1
    const take = Math.round(hours * inRange / days * 100) / 100
    if (!(take > 0)) continue
    const typeName = leave.typeName || '未知假种'
    const item = existingByType.get(typeName) || { typeName, hours: 0, count: 0 }
    item.hours = Math.round((item.hours + take) * 100) / 100
    item.count += 1
    existingByType.set(typeName, item)
    existingHours = Math.round((existingHours + take) * 100) / 100
    existingCount += 1
  }
  const compLeftEntries = compEntries ? compEntries.filter((entry) => entry.usable - entry.used > 0 && entry.expires >= options.until) : []
  return {
    staffId: source.staffId, staffName: source.staffName, options, rows, overrides,
    entries: rows.flatMap((row) => row.allocations).sort((a, b) => a.date === b.date ? a.start.localeCompare(b.start) : a.date.localeCompare(b.date)),
    balances: balances.map(({ usable, ...item }) => ({ ...item, remaining: item.unlimited ? null : Math.round((item.hours - item.used) * 1000000) / 1000000 })),
    totalHours: rows.reduce((sum, row) => sum + row.allocations.reduce((total, entry) => total + entry.hours, 0), 0),
    existing: { hours: existingHours, count: existingCount, unknown: existingUnknown, byType: [...existingByType.values()].sort((a, b) => b.hours - a.hours) },
    quota: Object.fromEntries([...quota.entries()].map(([month, used]) => [month, { ...used }])),
    quotaLimits: { days: MAX_TOLERATED_DAYS_PER_MONTH, minutes: MAX_TOLERATED_MINUTES_PER_MONTH },
    compEntries: compEntries ? compEntries.map(({ id, earnedDate, expires, hours, usable, used }) => ({ id, earnedDate, expires, hours, remaining: Math.round((usable - used) * 1000000) / 1000000 })) : [],
    compValidUntil: compLeftEntries.length ? compLeftEntries.reduce((min, entry) => entry.expires < min ? entry.expires : min, compLeftEntries[0].expires) : null,
  }
}

function normalizeOverrides(input, plan) {
  if (input == null) return {}
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('请假调整格式不正确')
  const dates = new Set(plan.rows.map((row) => row.date))
  const balances = new Map(plan.balances.map((item) => [item.id, item]))
  const result = {}
  for (const [date, value] of Object.entries(input)) {
    if (!dates.has(date)) throw new Error('所选日期不在本次方案中')
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请假调整格式不正确')
    const item = {}
    if (typeof value.countLate === 'boolean') item.countLate = value.countLate
    if (value.typeId != null) {
      const balance = balances.get(String(value.typeId))
      if (!balance || balance.available === false) throw new Error('所选假种不可用')
      item.typeId = balance.id
      item.typeName = balance.name
    }
    if (Object.keys(item).length) result[date] = item
  }
  return result
}

function fingerprint(source) {  const attendance = source.attendance.map(({ id, date, firstCard, dayType, remark }) => ({ id, date, firstCard: Number.isFinite(minuteStamp(firstCard)) ? minuteStamp(firstCard) : firstCard, dayType, remark })).sort((a, b) => a.date.localeCompare(b.date))
  const leaves = source.leaves.filter(activeLeave).sort((a, b) => a.id.localeCompare(b.id))
  const balances = [...source.balances].sort((a, b) => a.name.localeCompare(b.name))
  const compEntries = (source.compEntries || []).map(({ id, earnedDate, expires, hours }) => ({ id, earnedDate, expires, hours })).sort((a, b) => String(a.id).localeCompare(String(b.id)))
  return createHash('sha256').update(JSON.stringify({ staffId: source.staffId, attendance, leaves, balances, compEntries })).digest('hex')
}

/** 只保存结果待核对的请求，不保存表单、Cookie 或签名；重启后仍防止盲目重发。 */
function createFileLedger(directory) {
  const file = path.join(directory, 'leave-pending.json')
  return {
    load() {
      if (!fs.existsSync(file)) return []
      const data = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!Array.isArray(data)) throw new Error('请假待核对记录无法读取，请检查本地数据')
      return data
    },
    save(data) {
      fs.mkdirSync(directory, { recursive: true })
      const temp = `${file}.${randomUUID()}.tmp`
      try { fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600 }); fs.renameSync(temp, file) }
      finally { if (fs.existsSync(temp)) fs.unlinkSync(temp) }
    },
  }
}

/** 当前待确认方案的本地留存：重启应用后可恢复，不必重新生成；提交/解除后清除。 */
function createPlanStore(directory) {
  const file = path.join(directory, 'leave-active-plan.json')
  return {
    load() {
      if (!fs.existsSync(file)) return null
      const data = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!data || typeof data !== 'object' || !data.publicPlan?.id) throw new Error('请假方案留存无法读取，请重新生成')
      return data
    },
    save(data) {
      fs.mkdirSync(directory, { recursive: true })
      const temp = `${file}.${randomUUID()}.tmp`
      try { fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600 }); fs.renameSync(temp, file) }
      finally { if (fs.existsSync(temp)) fs.unlinkSync(temp) }
    },
    clear() {
      try { if (fs.existsSync(file)) fs.unlinkSync(file) } catch { /* 清理失败不影响主流程 */ }
    },
  }
}

class LeaveService {
  constructor({ adapter, ledger, planStore, now = Date.now, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
    this.adapter = adapter
    this.ledger = ledger || { load: () => [], save() {} }
    this.planStore = planStore || { load: () => null, save() {}, clear() {} }
    this.now = now
    this.pause = pause
    this.busy = false
    this.pending = null
  }

  async exclusive(fn) {
    if (this.busy) throw new Error('请假操作进行中，请等待完成')
    this.busy = true
    try { return await fn() } finally { this.busy = false }
  }

  connect() { return this.exclusive(() => { this.pending = null; this.planStore.clear(); return this.adapter.connect() }) }

  readSource(options) { return this.adapter.read(monthlyOptions(options, this.now())) }

  /** 恢复上次未提交的方案（重启后台后）；按当前规则用留存快照重算，旧版本生成的行自动纠正。 */
  restore() {
    return this.exclusive(() => {
      if (this.pending) return { plan: this.pending.publicPlan }
      const saved = this.planStore.load()
      if (!saved) return { plan: null }
      if (!saved.monthlyCoverage) {
        this.planStore.clear()
        return { plan: null, notice: '旧方案未核对完整月份，请重新生成请假方案' }
      }
      const options = { ...saved.publicPlan.options }
      delete options.reason
      if (!RANGE_MODES.has(options.rangeMode)) {
        // 旧版将「今天」和手选都保存为固定范围，且每次恢复会刷新生成时间。
        const now = this.now()
        const generatedDay = Number.isFinite(saved.publicPlan.createdAt) ? shanghaiDate(saved.publicPlan.createdAt) : ''
        const endedOnGeneratedDay = options.until === generatedDay
        const restoredYesterdayRangeToday = generatedDay === shanghaiDate(now) && options.until === shanghaiDate(now - DAY)
        if (options.monthToDate || (options.monthToDate == null && endedOnGeneratedDay && options.since === `${generatedDay.slice(0, 7)}-01`)) {
          options.rangeMode = 'month'
        } else if (endedOnGeneratedDay || restoredYesterdayRangeToday) {
          options.rangeMode = options.since === options.until ? 'today' : 'through-today'
        } else {
          options.rangeMode = 'fixed'
        }
      }
      delete options.monthToDate
      const rebuilt = buildPlan(saved.source, options, saved.blocked, new Set(saved.banned || []), saved.overrides || {})
      const publicPlan = { ...rebuilt, id: saved.publicPlan.id, createdAt: this.now(), expiresAt: this.now() + PLAN_TTL, unresolved: saved.publicPlan.unresolved || [] }
      this.pending = { ...saved, publicPlan }
      this.planStore.save(this.pending)
      return { plan: publicPlan }
    })
  }

  /** 从台账算待核对记录与阻断原因；平台已入库的申请自动核销本地标记（生成方案与提交后刷新共用）。 */
  unresolvedFrom(source, options) {
    const previous = this.ledger.load()
    // 平台迟到入库的申请可以自动核销本地标记；查不到记录时仍需本人确认。
    const ledger = previous.filter((entry) => entry.staffId !== source.staffId || !source.leaves.some((leave) => matchesMarker(leave, entry)))
    if (ledger.length !== previous.length) this.ledger.save(ledger)
    const unresolved = ledger.filter((entry) => entry.staffId === source.staffId && entry.date >= options.since && entry.date <= options.until).map((entry) => ({
      id: markerId(entry), date: entry.date, typeName: entry.typeName, start: entry.start, end: entry.end, hours: entry.hours, at: entry.at,
      message: entry.message || '旧版只保留了待核对标记，未记录具体错误', canRetry: this.now() - Date.parse(entry.at) >= MINUTE,
    }))
    const blocked = {}
    for (const entry of unresolved) blocked[entry.date] = '上次提交结果待核对，请先核查下方记录'
    return { unresolved, blocked }
  }

  plan(input) {
    return this.exclusive(async () => {
      this.pending = null
      const options = normalizeOptions(input, this.now())
      const source = await this.readSource(options)
      const { unresolved, blocked } = this.unresolvedFrom(source, options)
      // 不在生成阶段逐笔做平台表单预校验（每笔 4–6 次请求，多天时极慢）；
      // 提交时仍逐笔 prepare + 比对时长，不一致会安全中止。
      const plan = buildPlan(source, options, blocked)
      const createdAt = this.now()
      const publicPlan = { ...plan, unresolved, id: randomUUID(), createdAt, expiresAt: createdAt + PLAN_TTL }
      this.pending = { publicPlan, fingerprint: fingerprint(source), blocked, source, banned: [], monthlyCoverage: true }
      this.planStore.save(this.pending)
      return { plan: publicPlan }
    })
  }

  /** 按确认弹窗的调整重算方案（不重新读北森，提交时仍逐笔重新校验）。 */
  replan(input = {}) {
    return this.exclusive(async () => {
      const pending = this.pending
      const plan = pending?.publicPlan
      if (!plan || input.planId !== plan.id) throw new Error('请假方案已变化，请重新生成')
      if (this.now() > plan.expiresAt) { this.pending = null; this.planStore.clear(); throw new Error('请假方案已过期，请重新生成') }
      const overrides = normalizeOverrides(input.overrides, plan)
      const next = buildPlan(pending.source, plan.options, pending.blocked, new Set(pending.banned), overrides)
      const publicPlan = { ...next, id: plan.id, createdAt: plan.createdAt, expiresAt: plan.expiresAt, unresolved: plan.unresolved }
      pending.publicPlan = publicPlan
      pending.overrides = overrides
      this.planStore.save(pending)
      return { plan: publicPlan }
    })
  }

  verifyPrepared(entry, result) {
    if (!result?.key || result.start !== entry.start || result.end !== entry.end || result.hours !== entry.hours || result.typeId !== entry.typeId) throw new Error('北森表单与预览方案不一致')
  }

  resolve(input = {}) {
    return this.exclusive(async () => {
      if (input.confirmedMissing !== true) throw new Error('请先在北森核查，并确认没有审批中或已通过的对应申请')
      const plan = this.pending?.publicPlan
      if (!plan || input.planId !== plan.id || this.now() > plan.expiresAt) throw new Error('核对方案已失效，请重新生成')
      if (!plan.unresolved.some((entry) => entry.id === input.markerId)) throw new Error('待核对记录已变化，请重新生成')
      const ledger = this.ledger.load()
      const marker = ledger.find((entry) => entry.staffId === plan.staffId && markerId(entry) === input.markerId)
      if (!marker) throw new Error('待核对记录已变化，请重新生成')
      if (!(this.now() - Date.parse(marker.at) >= MINUTE)) throw new Error('提交不足一分钟，请稍后重新生成并核对，避免平台仍在处理')
      const current = await this.readSource({ ...plan.options, staffId: plan.staffId })
      if (current.staffId !== plan.staffId) throw new Error('北森登录账号已变化，请重新生成')
      const overlaps = current.leaves.filter((leave) => activeLeave(leave) && overlap(stamp(marker.start), stamp(marker.end), stamp(leave.start), stamp(leave.end)))
      if (overlaps.length && !overlaps.some((leave) => matchesMarker(leave, marker))) throw new Error('北森已存在重叠申请，请先在平台核对后重新生成')
      this.ledger.save(ledger.filter((entry) => entry !== marker))
      this.pending = null
      this.planStore.clear()
      return { resolved: true, found: overlaps.length > 0 }
    })
  }

  submit(input = {}) {
    return this.exclusive(async () => {
      if (input.confirmed !== true) throw new Error('请先核对并确认请假方案')
      const pending = this.pending
      if (!pending || input.planId !== pending.publicPlan.id) throw new Error('请假方案已变化，请重新生成并确认')
      if (this.now() > pending.publicPlan.expiresAt) { this.pending = null; this.planStore.clear(); throw new Error('请假方案已过期，请重新生成并确认') }
      const plan = pending.publicPlan
      if (!plan.entries.length) throw new Error('没有可提交的请假记录')
      // 可只提交部分日期：按天整选（同一天的调休+年假分段必须一起提交），只认方案内日期。
      let chosen = plan.entries
      if (input.dates !== undefined) {
        if (!Array.isArray(input.dates) || input.dates.some((date) => typeof date !== 'string')) throw new Error('请选择要提交的日期')
        const wanted = new Set(input.dates)
        const known = new Set(plan.entries.map((entry) => entry.date))
        if (input.dates.some((date) => !known.has(date))) throw new Error('所选日期不在本次方案中，请重新生成')
        chosen = plan.entries.filter((entry) => wanted.has(entry.date))
        if (!chosen.length) throw new Error('请至少选择一天提交')
      }
      // 确认时按天填写请假事由，兼容按条目 ID 传入。
      const reasons = {}
      if (input.reasons != null) {
        if (typeof input.reasons !== 'object' || Array.isArray(input.reasons)) throw new Error('请假事由格式不正确')
        for (const entry of chosen) {
          const text = String(input.reasons[entry.date] ?? input.reasons[entry.id] ?? '').trim()
          if (text.length > 1000) throw new Error('请假事由不能超过 1000 字')
          reasons[entry.id] = text
        }
      }
      this.pending = null
      this.planStore.clear()
      const options = { ...plan.options, staffId: plan.staffId }
      const source = await this.readSource(options)
      // 旧方案的指纹不含北森考勤状态。按快照复核整月起算时间，忽略不影响方案的状态变化。
      const plannedStarts = new Map(pending.source.attendance.map(record => [record.date, attendanceStart(record, options.workStart)]))
      const startChanged = record => attendanceStart(record, options.workStart) !== plannedStarts.get(record.date)
      if (fingerprint(source) !== pending.fingerprint || source.attendance.some(startChanged)) throw new Error('出勤、已有请假或余额发生变化，请重新生成并确认方案')
      const results = chosen.map((entry) => ({ ...entry, status: 'notSubmitted', message: '尚未提交' }))
      let ledger = this.ledger.load()
      for (const result of results) {
        const key = entryKey(plan.staffId, result)
        if (ledger.some((item) => item.key === key)) { result.status = 'blocked'; result.message = '存在待核对的提交记录，已停止后续申请'; break }
        let attempted = false
        try {
          const current = await this.readSource(options)
          const record = current.attendance.find((item) => item.date === result.date)
          if (current.staffId !== plan.staffId || !record || minuteStamp(record.firstCard) !== minuteStamp(result.firstCard)) throw new Error('登录账号或首打卡发生变化，请重新生成方案')
          if (startChanged(record)) throw new Error('考勤起算时间发生变化，请重新生成方案')
          if (current.leaves.some((leave) => activeLeave(leave) && overlap(stamp(result.start), stamp(result.end), stamp(leave.start), stamp(leave.end)))) throw new Error('该时段已有请假申请，请重新生成方案')
          const balance = current.balances.find((item) => item.id === result.typeId)
          if (!balance) throw new Error('假期余额已变化，请重新生成方案')
          if (!balance.unlimited && (balance.hours ?? -1) < result.hours) throw new Error('假期余额已不足，请重新生成方案')
          const prepared = await this.adapter.prepare({ staffId: plan.staffId, entry: result, reason: reasons[result.id] ?? '' })
          this.verifyPrepared(result, prepared)
          const marker = { key, staffId: plan.staffId, typeId: result.typeId, date: result.date, typeName: result.typeName, start: result.start, end: result.end, hours: result.hours, at: new Date(this.now()).toISOString() }
          ledger.push(marker)
          this.ledger.save(ledger)
          attempted = true
          await this.adapter.apply({ staffId: plan.staffId, key: prepared.key, confirmed: true })
          let found = null
          for (let attempt = 0; attempt < 6; attempt++) {
            if (attempt) await this.pause(1500)
            try {
              const check = await this.readSource(options)
              if (check.staffId !== plan.staffId) throw new Error('北森登录账号已变化')
              found = check.leaves.find((leave) => activeLeave(leave) && leave.typeId === result.typeId && leave.start.slice(0, 16) === result.start && leave.end.slice(0, 16) === result.end && /^\d+(?:\.\d+)?\s*小时$/.test(leave.hoursText) && Number.parseFloat(leave.hoursText) === result.hours)
              if (found) break
            } catch { /* 回查暂时失败时只重查，不重复发送。 */ }
          }
          if (!found) throw new Error('平台尚未确认申请结果，请先到北森核对；后续记录已停止')
          result.status = 'success'
          result.message = '已提交，平台记录回查确认'
          result.recordId = found.id
          ledger = ledger.filter((item) => item.key !== key)
          this.ledger.save(ledger)
        } catch (error) {
          const uncertain = attempted && error.submissionState !== 'notSubmitted'
          result.status = uncertain ? 'unknown' : 'failed'
          result.message = error.message
          if (attempted) {
            ledger = uncertain ? ledger.map((entry) => entry.key === key ? { ...entry, message: result.message } : entry) : ledger.filter((entry) => entry.key !== key)
            try { this.ledger.save(ledger) } catch { result.message += '；本地核对状态保存失败，请先核对北森记录' }
          }
          break
        }
      }
      const completed = results.every((item) => item.status === 'success')
      // 有成功笔时回读平台重算方案并顶替 pending：界面待申请/余额随之更新，剩余日期无需重新生成即可继续提交。
      let nextPlan = null
      if (results.some((item) => item.status === 'success')) {
        try {
          const fresh = await this.readSource(options)
          if (fresh.staffId === plan.staffId) {
            const { unresolved, blocked } = this.unresolvedFrom(fresh, plan.options)
            const rebuilt = buildPlan(fresh, plan.options, blocked, new Set(pending.banned || []), pending.overrides || {})
            const createdAt = this.now()
            nextPlan = { ...rebuilt, unresolved, id: randomUUID(), createdAt, expiresAt: createdAt + PLAN_TTL }
            this.pending = { publicPlan: nextPlan, fingerprint: fingerprint(fresh), blocked, source: fresh, banned: pending.banned || [], overrides: pending.overrides || {}, monthlyCoverage: true }
            this.planStore.save(this.pending)
          }
        } catch { /* 刷新失败不影响提交结果；界面保持旧方案，重新生成即可 */ }
      }
      return { results, completed, plan: nextPlan }
    })
  }
}

module.exports = { LeaveService, createFileLedger, createPlanStore, buildPlan, normalizeOptions, readLeaveRecords, readFirstCard, stamp, fingerprint }
