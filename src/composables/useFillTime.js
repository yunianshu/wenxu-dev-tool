import { ref, computed } from 'vue'
import { state } from '../store'
import { todayStr } from '../utils/date'

/** 填报日期与上下班时间：日期快捷项、上班时间候选（按使用次数排序）与北森首打卡带出、区间预览、重算用的终点与跨夜判定。 */
export function useFillTime({ manualMode, plan }) {

  const dateShortcuts = [
    { text: '今天', value: new Date() },
    { text: '昨天', value: new Date(Date.now() - 86400000) },
  ]

  /** 跨视图保留：日期与计划存共享状态，切换视图再回来不丢 */
  const fillDate = computed({
    get: () => state.fillReport.date || todayStr(),
    set: (v) => { state.fillReport.date = v },
  })
  /** 上班时间候选：06:00–21:00 每 30 分钟，与原来的时间选择器范围一致 */
  const START_TIME_VALUES = (() => {
    const values = []
    for (let minutes = 6 * 60; minutes <= 21 * 60; minutes += 30) {
      values.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`)
    }
    return values
  })()
  const START_TIME_USAGE_KEY = 'fill-report:start-time-usage'

  /** 使用次数只存本机，用于把最常选的上班时间排到最前面；存不下时退化为时间顺序 */
  function readStartTimeUsage() {
    try {
      const raw = JSON.parse(window.localStorage?.getItem(START_TIME_USAGE_KEY) || '{}')
      const usage = {}
      for (const value of START_TIME_VALUES) {
        const count = Number(raw?.[value])
        if (Number.isFinite(count) && count > 0) usage[value] = count
      }
      return usage
    } catch {
      return {}
    }
  }
  const startTimeUsage = ref(readStartTimeUsage())
  function rememberStartTime(value) {
    if (!START_TIME_VALUES.includes(value)) return
    startTimeUsage.value = { ...startTimeUsage.value, [value]: (startTimeUsage.value[value] || 0) + 1 }
    try { window.localStorage?.setItem(START_TIME_USAGE_KEY, JSON.stringify(startTimeUsage.value)) } catch { /* 存不下只影响排序 */ }
  }
  /** 下拉顺序：按使用次数降序，次数相同保持时间顺序；最常选的前三个各用一种底色 */
  const startTimeOptions = computed(() => {
    const ranked = START_TIME_VALUES
      .map((value, index) => ({ value, index, count: startTimeUsage.value[value] || 0 }))
      .sort((a, b) => b.count - a.count || a.index - b.index)
    let tone = 0
    return ranked.map((item) => ({ value: item.value, tone: item.count > 0 && tone < 3 ? ++tone : 0 }))
  })

  /** 实际上班时间（默认取设置页配置，可按天临时调整；进页面、改日期时按北森首打卡自动带出） */
  const startTime = computed({
    get: () => state.fillReport.startTime || (state.config.zentao?.workStart || '08:30'),
    set: (v) => { state.fillReport.startTime = v },
  })

  /** 手动选择上班时间：当天以此为准，不再被北森首打卡覆盖 */
  function pickStartTime(value) {
    rememberStartTime(value)
    state.fillReport.startTimePickedFor = fillDate.value
    state.fillReport.startTimeAuto = null
  }

  /**
   * 下班/加班结束时间（留空则取点击「生成报告」的当前时刻，与填报日期无关）。
   * 早于上班时间时按次日跨夜计算——例如昨天 08:30 上班、今天凌晨 00:30 收工，
   * 选昨天日期 + 填 00:30 即 15h。
   */
  const endTime = computed({
    get: () => state.fillReport.endTime || '',
    set: (v) => { state.fillReport.endTime = v || '' },
  })
  const endPlaceholder = '当前时间'

  function hmOf(s) {
    const [h, m] = String(s || '').split(':').map(Number)
    return (h || 0) * 60 + (m || 0)
  }
  function nowHM() {
    const d = new Date()
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  /** 与主进程 distributeByProject 同口径：区间分钟数扣午休、0.5h 向下取整 */
  function previewMinutes(start, end, crossDay) {
    const s = hmOf(start)
    let e = hmOf(end)
    if (crossDay) e += 24 * 60
    if (e <= s) return 0
    const lunchS = hmOf(state.config.zentao?.lunchStart || '12:00')
    const lunchE = hmOf(state.config.zentao?.lunchEnd || '13:00')
    return (e - s) - Math.max(0, Math.min(e, lunchE) - Math.max(s, lunchS))
  }
  /** 工具条实时预览：区间与预计工时，让跨夜/误填立刻可见 */
  const rangePreview = computed(() => {
    const start = startTime.value || '08:30'
    const end = effectiveEnd()
    const crossDay = effectiveCrossDay()
    const min = previewMinutes(start, end, crossDay)
    const hours = (Math.floor(min / 30) * 30 / 60).toFixed(1)
    return `${start}–${crossDay ? '次日 ' : ''}${end} · 预计 ${hours}h`
  })

  const samePlanDate = computed(() => plan.value?.date === fillDate.value)

  /**
   * 重算用的终点：显式填写优先，留空时沿用计划里已解析的终点。
   * 留空语义是「生成那一刻」，只解析一次——否则每次重算都取当前时刻，工时随挂机时间悄悄变多。
   */
  function effectiveEnd() {
    return endTime.value || (samePlanDate.value && plan.value.rangeEnd) || nowHM()
  }
  /** 跨夜判定：显式填写的终点早于上班时间才是用户表达的「次日」；终点留空时沿用上次判定 */
  function effectiveCrossDay() {
    const start = startTime.value || '08:30'
    if (endTime.value) return hmOf(endTime.value) < hmOf(start)
    return samePlanDate.value ? !!plan.value.crossDay : hmOf(effectiveEnd()) < hmOf(start)
  }

  return { dateShortcuts, fillDate, startTime, startTimeOptions, pickStartTime, rememberStartTime, endTime, endPlaceholder, rangePreview, samePlanDate, effectiveEnd, effectiveCrossDay }
}
