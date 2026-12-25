export const SKINS = [
  { key: 'ledger', label: '纸面清单', title: '纸面清单：手风琴状态行 + 右侧实时验证台' },
  { key: 'stage', label: '专注舞台', title: '专注舞台：大搜索直达 + 白纸场景舞台' },
  { key: 'signal', label: '深色信号', title: '深色信号：就绪读数带 + 深色横带长页' },
]
export const SKIN_STORAGE_KEY = 'personnel-plm-settings-skin'

export const SECTIONS = [
  { id: 'ai', label: 'AI 服务' },
  { id: 'fill', label: '工时填报' },
  { id: 'source', label: '代码与身份' },
  { id: 'appearance', label: '界面' },
]

export function mapLegacySection(value) {
  if (value === 'git') return { nav: 'source', focus: '' }
  if (value === 'identity') return { nav: 'source', focus: 'identity' }
  if (value === 'fill') return { nav: 'fill', focus: '' }
  if (value === 'ui') return { nav: 'appearance', focus: '' }
  if (value === 'about') return { nav: 'appearance', focus: 'version' }
  return { nav: 'ai', focus: '' }
}

export const FILL_MODES = [
  { value: 'hanprint', label: '汉印工时 · 手动分配', short: '汉印（手动）' },
  { value: 'hanprint-projects', label: '汉印工时 · 按项目分配', short: '汉印（按项目）' },
  { value: 'zentao-manual', label: '禅道工时 · 手动分配', short: '禅道（手动）' },
  { value: 'zentao', label: '禅道工时 · 按项目分配', short: '禅道（按项目）' },
  { value: 'combined-manual', label: '双平台联报 · 手动分配', short: '双平台（手动）' },
  { value: 'combined', label: '双平台联报 · 按项目分配', short: '双平台（按项目）' },
]

export const FONT_OPTIONS = [
  { value: '', label: '默认等宽字体' },
  ...['Consolas', 'Cascadia Mono', 'Cascadia Code', 'JetBrains Mono', 'Fira Code', 'Sarasa Mono SC', 'Maple Mono', 'Noto Sans Mono CJK SC', 'Menlo', 'Monaco', 'SFMono-Regular']
    .map((name) => ({ value: name, label: name })),
]

export const CLOSE_OPTIONS = [
  { label: '每次询问', value: 'ask' },
  { label: '最小化到托盘', value: 'minimize' },
  { label: '直接退出', value: 'quit' },
]

function pad2(n) { return String(n).padStart(2, '0') }

/** 与 el-time-select 的 start/end/step=00:30 口径一致生成候选 */
export function halfHourOptions(startMin, endMin) {
  const out = []
  for (let m = startMin; m <= endMin; m += 30) out.push(`${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`)
  return out
}

export const WORK_START_OPTIONS = halfHourOptions(6 * 60, 21 * 60)
export const LUNCH_START_OPTIONS = halfHourOptions(11 * 60, 14 * 60)
export const LUNCH_END_OPTIONS = halfHourOptions(11 * 60 + 30, 14 * 60 + 30)

export function withCurrent(list, val) {
  return val && !list.includes(val) ? [val, ...list] : list
}

export function hmToMin(s) {
  const [h, m] = String(s || '').split(':').map(Number)
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
}

/**
 * 与 electron/fill-hours.js 的 workMinutes + windowHours 同口径：
 * (end - start) - max(0, min(end, lunchE) - max(start, lunchS))，再 Math.floor(minutes / 30) / 2。
 */
export function workWindowStats(config, nowDate = new Date()) {
  const zt = config?.zentao || {}
  const startHM = zt.workStart || '08:30'
  const lunchStart = zt.lunchStart || '12:00'
  const lunchEnd = zt.lunchEnd || '13:00'
  const nowHM = `${pad2(nowDate.getHours())}:${pad2(nowDate.getMinutes())}`
  const start = hmToMin(startHM)
  const rawEnd = hmToMin(nowHM)
  const crossDay = rawEnd < start
  const end = rawEnd + (crossDay ? 1440 : 0)
  const ls = hmToMin(lunchStart)
  const le = hmToMin(lunchEnd)
  const overlap = end > start ? Math.max(0, Math.min(end, le) - Math.max(start, ls)) : 0
  const minutes = end > start ? (end - start) - overlap : 0
  const hours = Math.floor(Math.max(0, minutes) / 30) / 2
  return { start, end, rawEnd, crossDay, ls, le, overlap, minutes: Math.max(0, minutes), hours, nowHM, startHM, lunchStart, lunchEnd }
}

export function aiReadyOf(ai) {
  return Boolean(ai?.baseUrl && ai?.model && ai?.keyConfigured && !ai?.keyNeedsReentry)
}
export function hpReadyOf(hp) {
  return Boolean(hp?.baseUrl && hp?.account && hp?.pwdConfigured && !hp?.pwdNeedsReentry)
}
export function ztReadyOf(zt) {
  return Boolean(zt?.baseUrl && zt?.account && zt?.pwdConfigured && !zt?.pwdNeedsReentry)
}
