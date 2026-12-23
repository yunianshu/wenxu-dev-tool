import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { state } from '../store'

export const HP_STEP = 5
export const HP_MAX_TASKS = 100 / HP_STEP

function amountOf(value) {
  return /^\d{1,3}$/.test(value) ? Number(value) : 0
}

// 先给不足一档的任务保留 5%，再按原比例分档。剩余档位依次补给小数部分最大的任务。
function distribute(weights, percent) {
  if (!weights.length) return []
  let available = percent / HP_STEP
  let total = weights.reduce((sum, weight) => sum + weight, 0)
  const slots = Array(weights.length).fill(1)
  const order = weights.map((_, i) => i).sort((a, b) => weights[a] - weights[b])
  while (order.length && weights[order[0]] * available < total) {
    total -= weights[order.shift()]
    available--
  }
  const fractions = order.map(i => {
    slots[i] = Math.floor(weights[i] * available / total)
    return { i, remainder: weights[i] * available % total }
  })
  const extra = percent / HP_STEP - slots.reduce((sum, n) => sum + n, 0)
  fractions.sort((a, b) => b.remainder - a.remainder || a.i - b.i)
  for (let i = 0; i < extra; i++) slots[fractions[i].i]++
  return slots.map(n => String(n * HP_STEP))
}

function rowWeight(row) {
  return Math.max(HP_STEP, Math.min(100, amountOf(row.percent)))
}

/** 手动分配只在当前会话内按账号、日期保存编辑内容，平台任务每次进入时重新核对。 */
export function useHanprintAllocation(enabled, date, accountScope) {
  const catalog = shallowRef(null)
  const loading = ref(false)
  const loadError = ref('')
  let requestId = 0

  async function loadTasks(refresh = false) {
    const request = ++requestId
    const day = date.value
    const account = accountScope.value
    const current = () => request === requestId && day === date.value && account === accountScope.value && enabled.value
    if (!refresh) catalog.value = null
    loadError.value = ''
    loading.value = false
    if (!enabled.value || !day) return
    loading.value = true
    try {
      const result = await window.gitReport.fillPlan({ platform: 'hanprint', manual: true, date: day, refresh })
      if (!current()) return
      if (!result.ok) throw new Error(result.error || '汉印任务加载失败')
      const tasks = new Map(result.hpTaskOptions.map((option) => [option.taskKey, option]))
      const existing = new Map()
      const unmatched = []
      for (const row of result.hpExisting) {
        if (!(row.percent > 0)) continue
        if (!tasks.has(row.taskKey) || existing.has(row.taskKey)) {
          unmatched.push(row.taskName || row.taskId)
          continue
        }
        existing.set(row.taskKey, row.percent)
      }
      const draftKey = `${result.hpScope}/${day}`
      const saved = state.fillReport.manualDrafts[draftKey]
      // 只有未编辑的草稿才跟随平台刷新，手工输入不被迟到的查询替换。
      if (!saved || !saved.edited) {
        const rows = [...existing].map(([taskKey, percent]) => ({ ...tasks.get(taskKey), percent: String(percent) }))
        const unchanged = saved && saved.rows.length === rows.length
          && saved.rows.every((row) => existing.get(row.taskKey) === Number(row.percent))
        state.fillReport.manualDrafts[draftKey] = { rows, submittedAt: unchanged ? saved.submittedAt : '' }
      }
      catalog.value = {
        tasks, existing, unmatched, draftKey, account, date: day, hpScope: result.hpScope,
        historyIncomplete: result.hpHistoryIncomplete,
      }
    } catch (error) {
      if (current()) loadError.value = error.message || String(error)
    } finally {
      if (request === requestId) loading.value = false
    }
  }

  watch([enabled, date, accountScope], () => { void loadTasks() }, { immediate: true })
  onBeforeUnmount(() => { requestId++ })

  const manualPlan = computed(() => {
    const data = catalog.value
    if (!enabled.value || !data || data.date !== date.value || data.account !== accountScope.value) return null
    const draft = state.fillReport.manualDrafts[data.draftKey]
    const maximum = Math.max(HP_STEP, 100 - Math.max(0, draft.rows.length - 1) * HP_STEP)
    const rows = draft.rows.map((row) => {
      const task = data.tasks.get(row.taskKey)
      const amount = amountOf(row.percent)
      const valid = amount > 0 && amount <= maximum && amount % HP_STEP === 0
      return {
        ...row, ...task, amount, valid, missing: !task,
        existingPercent: data.existing.get(row.taskKey),
      }
    })
    const total = rows.reduce((sum, row) => sum + row.amount, 0)
    return {
      manual: true, date: data.date, hpScope: data.hpScope, draftKey: data.draftKey,
      rows, total, maximum, submittedAt: draft.submittedAt, failedLogAt: draft.failedLogAt,
      unmatched: data.unmatched, historyIncomplete: data.historyIncomplete,
      valid: !loading.value && !loadError.value && total === 100 && rows.every((row) => row.valid && !row.missing),
    }
  })

  const manualTasks = computed(() => catalog.value ? [...catalog.value.tasks.values()] : [])

  function editRows(rows, adjustment) {
    if (!manualPlan.value || state.fillReport.submitting || loading.value) return
    state.fillReport.manualDrafts[manualPlan.value.draftKey] = { rows, edited: true, adjustment }
  }

  function addTask(taskKey) {
    const plan = manualPlan.value
    const task = catalog.value?.tasks.get(taskKey)
    if (!task || !plan || plan.rows.length >= HP_MAX_TASKS || plan.rows.some((row) => row.taskKey === taskKey)) return
    const rows = state.fillReport.manualDrafts[plan.draftKey].rows
    const remaining = 100 - plan.total
    if (remaining > 0 && plan.rows.every(row => row.valid)) {
      editRows([...rows, { ...task, percent: String(remaining) }])
      return
    }
    // 新任务按平均权重加入。整体乘以原任务数，使平均权重也用整数表示。
    const weights = rows.map(rowWeight)
    const shares = distribute([...weights.map(w => w * rows.length), weights.reduce((sum, w) => sum + w, 0)], 100)
    editRows([...rows, task].map((row, i) => ({ ...row, percent: shares[i] })))
  }

  function setPercent(taskKey, value) {
    const plan = manualPlan.value
    if (!plan) return
    const { rows, adjustment } = state.fillReport.manualDrafts[plan.draftKey]
    const percent = String(value).trim().replace(/[%％]$/, '').trim()
    if (!rows.some((row) => row.taskKey === taskKey && row.percent !== percent)) return
    const amount = amountOf(percent)
    // 拖动同一滑块或连续输入时始终按调整前的比例计算，防止逐次取整改变其他任务的权重。
    const weights = adjustment?.taskKey === taskKey
      ? adjustment.weights
      : rows.filter(row => row.taskKey !== taskKey).map(rowWeight)
    const valid = amount > 0 && amount <= plan.maximum && amount % HP_STEP === 0
    const shares = valid ? distribute(weights, 100 - amount) : []
    let index = 0
    editRows(rows.map(row => ({
      ...row, percent: row.taskKey === taskKey ? percent : shares[index++] ?? row.percent,
    })), { taskKey, weights })
  }

  function removeTask(taskKey) {
    if (!manualPlan.value) return
    const rows = state.fillReport.manualDrafts[manualPlan.value.draftKey].rows
    const kept = rows.filter((row) => row.taskKey !== taskKey)
    if (kept.length === rows.length) return
    const shares = distribute(kept.map(rowWeight), 100)
    editRows(kept.map((row, i) => ({ ...row, percent: shares[i] })))
  }

  function markSubmitted(plan, submittedAt) {
    const draft = state.fillReport.manualDrafts[plan.draftKey]
    draft.edited = false
    draft.adjustment = undefined
    draft.failedLogAt = ''
    draft.submittedAt = submittedAt
    if (catalog.value?.draftKey === plan.draftKey) {
      const existing = new Map(plan.rows.map((row) => [row.taskKey, row.amount]))
      const tasks = [...catalog.value.tasks.values()].map(task => existing.has(task.taskKey)
        ? { ...task, recentDate: plan.date } : task)
      tasks.sort((a, b) => Number(existing.has(b.taskKey)) - Number(existing.has(a.taskKey)))
      catalog.value = { ...catalog.value, tasks: new Map(tasks.map(task => [task.taskKey, task])), existing, unmatched: [] }
    }
  }

  return { manualPlan, manualTasks, loading, loadError, loadTasks, addTask, setPercent, removeTask, markSubmitted }
}
