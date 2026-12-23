import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { state } from '../store'
import { PERCENT_STEP, MAX_TASKS, allocateHours, validHours, mergeHanprintShares } from '../../electron/manual-allocation.mjs'

function amountOf(value) {
  return /^\d{1,3}$/.test(value) ? Number(value) : 0
}

// 先给不足一档的任务保留 5%，再按原比例分档。剩余档位依次补给小数部分最大的任务。
function distribute(weights, percent) {
  if (!weights.length) return []
  let available = percent / PERCENT_STEP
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
  const extra = percent / PERCENT_STEP - slots.reduce((sum, n) => sum + n, 0)
  fractions.sort((a, b) => b.remainder - a.remainder || a.i - b.i)
  for (let i = 0; i < extra; i++) slots[fractions[i].i]++
  return slots.map(n => String(n * PERCENT_STEP))
}

function rowWeight(row) {
  return Math.max(PERCENT_STEP, Math.min(100, amountOf(row.percent)))
}

function zentaoRow(task) {
  return { ...task, work: task.existingWork || task.taskName || '' }
}

/** 只在能精确还原当天工时的情况下自动选入，避免把平台原值悄悄改成相邻的百分比档位。 */
function initialZentaoDraft(tasks) {
  const today = [...tasks.values()].filter(task => task.existingHours > 0)
  const total = today.reduce((sum, task) => sum + Math.round(task.existingHours * 100), 0)
  const rows = today.map(task => ({
    ...zentaoRow(task), percent: String(Math.round(task.existingHours * 100) * 100 / total),
  }))
  if (!validHours(total / 100) || rows.some(row => row.existingCount !== 1 || Number(row.percent) % PERCENT_STEP)) {
    return { rows: [], hours: '8' }
  }
  return { rows, hours: String(total / 100) }
}

/** 仅在本次会话内保存编辑内容。平台为空时停止加载，按平台、账号和日期隔离草稿。 */
export function useManualAllocation(platform, date, accountScope) {
  const catalog = shallowRef(null)
  const loading = ref(false)
  const loadError = ref('')
  const requests = new Map()
  let requestId = 0

  function invalidateTasks() {
    requests.clear()
  }

  async function loadTasks(refresh = false) {
    const request = ++requestId
    const day = date.value
    const account = accountScope.value
    const mode = platform.value
    const current = () => request === requestId && day === date.value && account === accountScope.value && mode === platform.value
    loadError.value = ''
    loading.value = false
    let entry = requests.get(mode)
    if (entry && (refresh || entry.day !== day || entry.account !== account || Date.now() >= entry.expiresAt)) entry = null
    // 切回同一账号和日期时直接复用已整理的任务和草稿，不再重建索引和已填记录。
    if (!refresh) catalog.value = entry?.catalog || null
    if (!mode || !day || entry?.catalog) return
    loading.value = true
    try {
      if (!entry) {
        // 让新页签和加载提示先绘制。连点时跳过尚未发出的中间页请求。
        if (!refresh && window.requestAnimationFrame && !document.hidden) {
          await new Promise(resolve => window.requestAnimationFrame(() => setTimeout(resolve, 0)))
          if (!current()) return
        }
        const promise = window.gitReport.fillPlan({
          ...(mode === 'combined' ? {} : { platform: mode }), manual: true, date: day, refresh,
        })
        entry = { day, account, promise, catalog: null, expiresAt: Infinity }
        requests.set(mode, entry)
      }
      const result = await entry.promise
      if (!result.ok) throw new Error(result.error || '任务加载失败')
      if (entry.expiresAt === Infinity) entry.expiresAt = Date.now() + 60000
      if (!current()) return
      const hanprintOnly = mode === 'hanprint'
      const tasks = new Map((hanprintOnly ? result.hpTaskOptions : result.ztTaskOptions).map(task => [task.taskKey, task]))
      const hpTasks = hanprintOnly ? tasks : new Map((result.hpTaskOptions || []).map(task => [task.taskKey, task]))
      const existing = new Map()
      const unmatched = []
      for (const row of result.hpExisting || []) {
        if (!(row.percent > 0)) continue
        if (!hpTasks.has(row.taskKey) || existing.has(row.taskKey)) {
          unmatched.push(row.taskName || row.taskId)
          continue
        }
        existing.set(row.taskKey, row.percent)
      }
      const draftKey = [mode, result.ztScope, result.hpScope, day].join('/')
      const saved = state.fillReport.manualDrafts[draftKey]
      if (!saved?.edited && !saved?.partialFailure) {
        if (hanprintOnly) {
          const rows = [...existing].map(([taskKey, percent]) => ({ ...tasks.get(taskKey), percent: String(percent) }))
          const unchanged = saved && saved.rows.length === rows.length
            && saved.rows.every(row => existing.get(row.taskKey) === Number(row.percent))
          state.fillReport.manualDrafts[draftKey] = { rows, submittedAt: unchanged ? saved.submittedAt : '' }
        } else if (!saved?.submittedAt) {
          state.fillReport.manualDrafts[draftKey] = initialZentaoDraft(tasks)
        }
      }
      entry.catalog = {
        tasks, hpTasks, existing, unmatched, draftKey, mode, account, date: day, hpScope: result.hpScope, ztScope: result.ztScope,
        taskList: [...tasks.values()], hpChoices: mode === 'combined' ? [...hpTasks.values()] : [],
        historyIncomplete: result.hpHistoryIncomplete || result.ztTaskOptions?.some(task => task.historyError),
      }
      catalog.value = entry.catalog
    } catch (error) {
      if (requests.get(mode) === entry) requests.delete(mode)
      if (current()) loadError.value = error.message || String(error)
    } finally {
      if (request === requestId) loading.value = false
    }
  }

  watch([platform, date, accountScope], () => { void loadTasks() }, { immediate: true })
  onBeforeUnmount(() => { requestId++ })

  const manualPlan = computed(() => {
    const data = catalog.value
    if (!data || data.mode !== platform.value || data.date !== date.value || data.account !== accountScope.value) return null
    const draft = state.fillReport.manualDrafts[data.draftKey]
    const zentao = data.mode !== 'hanprint'
    const combined = data.mode === 'combined'
    const maximum = Math.max(PERCENT_STEP, 100 - Math.max(0, draft.rows.length - 1) * PERCENT_STEP)
    const hours = Number(draft.hours)
    const hoursValid = !zentao || (/^\d{1,2}(?:\.\d{1,2})?$/.test(draft.hours) && validHours(hours))
    const percentages = draft.rows.map(row => amountOf(row.percent))
    const total = percentages.reduce((sum, n) => sum + n, 0)
    const allocated = zentao && hoursValid ? allocateHours(hours, percentages) : []
    const rows = draft.rows.map((row, i) => {
      const task = data.tasks.get(row.taskKey)
      const amount = percentages[i]
      const valid = amount > 0 && amount <= maximum && amount % PERCENT_STEP === 0
      const hpTask = combined ? data.hpTasks.get(row.hpTaskKey) : null
      const consumed = allocated[i]
      return {
        ...row, ...task, amount, valid, missing: !task, consumed,
        leftAfter: consumed && task ? Math.max(0, Math.round((task.left + (task.existingHours || 0) - consumed) * 100) / 100) : null,
        hpTaskKey: row.hpTaskKey, hpTask, existingPercent: data.existing.get(combined ? row.hpTaskKey : row.taskKey),
      }
    })
    const hpShares = combined ? mergeHanprintShares(rows.filter(row => row.hpTask).map(row => ({
      hpTaskKey: row.hpTaskKey, percent: row.amount,
    }))).map(share => ({ ...data.hpTasks.get(share.taskKey), percent: share.percent })) : []
    let issue = ''
    if (!hoursValid) issue = '总工时应大于 0 且不超过 24，最多两位小数'
    else if (rows.some(row => row.missing)) issue = '请移除已失效的任务'
    else if (rows.some(row => !row.valid)) issue = '请核对各项占比'
    else if (rows.some(row => row.existingCount > 1)) issue = '同一任务当天有多条工时，请先核对'
    else if (rows.some(row => row.historyError)) issue = '已有工时读取失败，请刷新任务'
    else if (zentao && rows.some(row => !row.work.trim())) issue = '请填写每项任务的工作内容'
    else if (allocated.some(n => n <= 0)) issue = '单项工时不足 0.01 小时，请调整分配'
    else if (combined && rows.some(row => !row.hpTask)) issue = '请为每项禅道任务选择汉印任务'
    return {
      manual: true, date: data.date, hpScope: data.hpScope, ztScope: data.ztScope, draftKey: data.draftKey,
      mode: data.mode, hours: draft.hours, hoursValid, rows, total, maximum, issue, hpShares,
      submittedAt: draft.submittedAt, failedLogAt: draft.failedLogAt, partialFailure: draft.partialFailure,
      unmatched: data.unmatched, historyIncomplete: data.historyIncomplete,
      valid: !loading.value && !loadError.value && !issue && total === 100,
    }
  })

  const manualTasks = computed(() => catalog.value?.taskList || [])
  const hpChoices = computed(() => catalog.value?.hpChoices || [])

  function editRows(rows, adjustment, hours = manualPlan.value?.hours) {
    if (!manualPlan.value || state.fillReport.submitting || loading.value) return
    state.fillReport.manualDrafts[manualPlan.value.draftKey] = { rows, hours, edited: true, adjustment }
  }

  function setHours(hours) {
    const draft = state.fillReport.manualDrafts[manualPlan.value?.draftKey]
    if (draft && draft.hours !== hours) editRows(draft.rows, draft.adjustment, hours)
  }

  function editTask(taskKey, changes) {
    const draft = state.fillReport.manualDrafts[manualPlan.value?.draftKey]
    if (!draft) return
    editRows(draft.rows.map(row => row.taskKey === taskKey ? { ...row, ...changes } : row), draft.adjustment)
  }

  function addTask(taskKey) {
    const plan = manualPlan.value
    const option = catalog.value?.tasks.get(taskKey)
    if (!option || !plan || plan.rows.length >= MAX_TASKS || plan.rows.some((row) => row.taskKey === taskKey)) return
    const rows = state.fillReport.manualDrafts[plan.draftKey].rows
    const task = plan.mode === 'hanprint' ? option : zentaoRow(option)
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
    const valid = amount > 0 && amount <= plan.maximum && amount % PERCENT_STEP === 0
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
    draft.partialFailure = false
    draft.submittedAt = submittedAt
    if (catalog.value?.draftKey === plan.draftKey) {
      const selected = new Map(plan.rows.map(row => [row.taskKey, row]))
      const existing = new Map((plan.mode === 'combined' ? plan.hpShares : plan.rows).map(row => [row.taskKey, row.amount ?? row.percent]))
      const tasks = [...catalog.value.tasks.values()].map(task => {
        const row = selected.get(task.taskKey)
        if (!row) return task
        const saved = plan.mode === 'hanprint' ? {} : {
          existingHours: row.consumed, existingWork: row.work, existingCount: 1, left: row.leftAfter,
        }
        return { ...task, ...saved, recentDate: plan.date }
      })
      tasks.sort((a, b) => Number(selected.has(b.taskKey)) - Number(selected.has(a.taskKey)))
      catalog.value = { ...catalog.value, tasks: new Map(tasks.map(task => [task.taskKey, task])), taskList: tasks, existing, unmatched: [] }
    }
  }

  return { manualPlan, manualTasks, hpChoices, loading, loadError, loadTasks, invalidateTasks, addTask, setPercent, removeTask, setHours, editTask, markSubmitted }
}
