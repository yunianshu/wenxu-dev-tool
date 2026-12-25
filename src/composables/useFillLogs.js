import { ref, shallowRef, computed, watch, nextTick } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { state } from '../store'

/** 「提交记录」面板：留痕列表的加载、按平台筛选与状态、行菜单，以及按存档载荷重新提交 / 删除记录。 */
export function useFillLogs({ platform, hanprintOnly, workspaceBusy, historyTab, fillDate, manualMode, manualPlan, markSubmitted, loadTasks, invalidateTasks, confirmCleanupLeftovers, showSubmitResult, refreshRecordsIfActive, PLATFORM_TITLES }) {

  /** 提交记录（fill-log 留痕）与按记录重新提交 / 删除记录 */
  const submitLogs = shallowRef([])
  const logsLoading = ref(false)
  const logsError = ref('')
  const resubmitting = ref('')
  const deleting = ref('')
  const logActionsDisabled = computed(() => workspaceBusy.value || !!resubmitting.value || !!deleting.value)
  const visibleLogs = computed(() => submitLogs.value.filter((log) =>
    platform.value === 'combined' ? !log.platform : log.platforms?.includes(platform.value),
  ).map(row => ({ row, status: logStatus(row) })))

  const logScroll = ref(null)
  const logDropdown = ref(null)
  const logMenu = shallowRef(null)

  // 整张表只在点击时创建一个菜单，切换页签时释放旧行的引用。
  watch([platform, historyTab, submitLogs], () => { logMenu.value = null })
  watch(platform, () => { if (logScroll.value) logScroll.value.scrollTop = 0 })

  async function openLogMenu(row, event) {
    const trigger = event.currentTarget
    if (logActionsDisabled.value || logMenu.value?.trigger === trigger) return
    logMenu.value = { row, trigger }
    await nextTick()
    if (logMenu.value?.trigger === trigger) logDropdown.value?.handleOpen()
  }

  function runLogAction(command) {
    const row = logMenu.value?.row
    if (!row || logActionsDisabled.value) return
    if (command === 'retry') doResubmit(row)
    if (command === 'delete') doDeleteLog(row)
  }

  /** 提交记录面板：时间 + 状态 + 分项计数 + 错误原文；失败记录可按存档载荷重放，记录可删除 */
  async function loadLogs() {
    logsLoading.value = true
    logsError.value = ''
    try {
      const r = await window.gitReport.fillLog(200)
      if (r.ok) submitLogs.value = r.entries || []
      else logsError.value = r.error || '提交记录加载失败，请重试。'
    } catch { logsError.value = '提交记录加载失败，请重试。' }
    finally { logsLoading.value = false }
  }

  function logStatus(log) {
    const failed = platform.value === 'combined' ? log.failed : log.failedPlatforms?.includes(platform.value)
    if (!failed) return { className: 'is-success', text: '成功' }
    const error = hanprintOnly.value
      ? log.hp?.error || (log.platform === 'hanprint' || log.stage?.startsWith('hanprint') ? log.error : '')
      : log.error || log.hp?.error
    return { className: 'is-error', text: '失败', error }
  }

  function canRetryLog(log) {
    return log.resubmittable && (platform.value === 'combined' || log.retryPlatforms?.includes(platform.value))
  }

  /** 失败重试限定在当前方式可操作且仍待处理的平台。 */
  async function doResubmit(log) {
    if (workspaceBusy.value || !canRetryLog(log)) return
    const mode = platform.value
    const targets = mode === 'combined' ? log.retryPlatforms : [mode]
    const options = targets.length === 1 ? { platform: targets[0] } : {}
    try {
      await ElMessageBox.confirm(
        `重新提交 ${log.date} 的${targets.map((target) => PLATFORM_TITLES[target]).join('与')}？已有记录将按原提交内容更新。`,
        '重新提交',
        { type: 'warning', confirmButtonText: '提交', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
    if (workspaceBusy.value || platform.value !== mode) return
    resubmitting.value = log.at
    state.fillReport.submitting = true
    invalidateTasks()
    try {
      let r = await window.gitReport.fillResubmit(log.at, options)
      if (!r.ok && r.code === 'leftovers' && Array.isArray(r.leftovers) && r.leftovers.length) {
        if (!await confirmCleanupLeftovers(r.leftovers)) return
        r = await window.gitReport.fillResubmit(log.at, { ...options, cleanupLeftovers: true })
      }
      if (!r.ok) {
        ElMessage.error(r.error || '重新提交失败')
        return
      }
      const draft = state.fillReport.plans.combined
      if (showSubmitResult(r, '已重新提交')) {
        const submittedAt = new Date().toTimeString().slice(0, 5)
        if (draft?.failedLogAt === log.at) {
          state.fillReport.plans.combined = { ...draft, partialFailure: false, failedLogAt: '', submittedAt }
        }
        // 联报中的汉印失败也可从汉印单报页重试，成功状态应回到原草稿。
        const completed = log.retryPlatforms.every(target => targets.includes(target))
        if (completed && manualPlan.value?.failedLogAt === log.at) {
          markSubmitted(manualPlan.value, submittedAt)
        } else {
          const retryDraft = Object.values(state.fillReport.manualDrafts).find(item => item.failedLogAt === log.at)
          if (completed && retryDraft) Object.assign(retryDraft, { edited: false, failedLogAt: '', partialFailure: false, submittedAt })
          if (manualMode.value && log.date === fillDate.value) await loadTasks()
        }
      }
    } catch (e) {
      ElMessage.error(`重新提交失败：${e?.message || e}`)
    } finally {
      resubmitting.value = ''
      state.fillReport.submitting = false
      refreshRecordsIfActive(targets)
      loadLogs()
    }
  }

  /** 删除一条提交记录：只清本机留痕，平台上已写入的工时不受影响 */
  async function doDeleteLog(log) {
    try {
      await ElMessageBox.confirm(`删除 ${(log.at || '').slice(0, 19)} 这条提交记录？`, '删除记录', {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
      })
    } catch {
      return
    }
    deleting.value = log.at
    try {
      const r = await window.gitReport.fillLogDelete(log.at)
      if (!r.ok) {
        ElMessage.error(r.error || '删除记录失败')
        return
      }
      ElMessage.success('已删除这条提交记录')
    } catch (e) {
      ElMessage.error(`删除记录失败：${e?.message || e}`)
    } finally {
      deleting.value = ''
      loadLogs()
    }
  }

  return { submitLogs, logsLoading, logsError, resubmitting, deleting, logActionsDisabled, visibleLogs, logScroll, logDropdown, logMenu, openLogMenu, runLogAction, loadLogs, logStatus, canRetryLog, doResubmit, doDeleteLog }
}
