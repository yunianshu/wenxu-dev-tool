import { ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { state } from '../store'
import { toPlain } from '../utils/ipc'

/** 提交与预览：组装提交载荷、提交前确认、旧工时清理确认后的二次提交、预览弹窗与提交后的草案状态回写。 */
export function useFillSubmit({ platform, showsZentao, showsHanprint, activeDraft, canSubmit, requestPlatform, fillDate, historyTab, totalHours, hpPercentTotal, ztExistingCount, hpExistingCount, markSubmitted, invalidateTasks, refreshRecordsIfActive, loadLogs, confirmCleanupLeftovers, showSubmitResult, manualReportText, leftoverLines }) {

  const previewDialog = ref({ visible: false, content: '' })

  async function submitFill(preview) {
    const p = activeDraft.value
    if (!canSubmit.value || (!preview && (p.submittedAt || p.partialFailure))) return
    const mode = platform.value
    const tasks = !p.manual && showsZentao.value ? p.tasks.map((t) => ({ taskId: t.taskId, taskName: t.taskName, rows: t.rows })) : []
    const hpItems = showsHanprint.value ? p.hpItems || [] : []
    const ztCount = p.manual && showsZentao.value ? p.rows.length : tasks.length
    const hpCount = p.manual && showsHanprint.value ? (mode === 'combined' ? p.hpShares.length : p.rows.length) : hpItems.length
    const targets = []
    if (ztCount) targets.push('zentao')
    if (hpCount) targets.push('hanprint')
    if (!preview) {
      const destination = [
        ztCount ? `禅道 ${ztCount} 个任务（${p.manual ? p.hours : totalHours.value} 小时）` : '',
        hpCount ? `汉印 ${hpCount} 条工时（占比合计 ${p.manual ? p.total : hpPercentTotal.value}%）` : '',
      ].filter(Boolean).join('、')
      const existing = p.manual
        ? p.rows.some((row) => row.existingPercent || row.existingHours)
        : (tasks.length && ztExistingCount.value) || (hpItems.length && hpExistingCount.value)
      const scope = mode === 'combined' && !hpCount ? '本次只提交禅道。' : ''
      try {
        await ElMessageBox.confirm(
          `确认提交 ${p.date} 的${destination}？${existing ? '匹配的当日记录将更新。' : ''}${scope}`,
          '确认提交',
          { type: 'warning', confirmButtonText: '提交', cancelButtonText: '取消' },
        )
      } catch {
        return
      }
    }
    if (platform.value !== mode || p !== activeDraft.value || !canSubmit.value) return
    state.fillReport.submitting = true
    try {
      const payload = { ...requestPlatform.value, date: p.date, dryRun: preview }
      if (p.manual) {
        payload.manual = true
        if (ztCount) {
          payload.zt = {
            scope: p.ztScope, hours: Number(p.hours),
            allocations: p.rows.map(row => ({
              taskId: row.taskId, percent: row.amount, work: row.work.trim(),
              ...(hpCount && { hpTaskKey: row.hpTaskKey }),
            })),
          }
          if (hpCount) payload.hp = { scope: p.hpScope }
        } else {
          payload.hp = {
            scope: p.hpScope,
            allocations: p.rows.map((row) => ({ taskKey: row.taskKey, percent: row.amount })),
          }
        }
      } else {
        payload.workWindow = { startTime: p.rangeStart, endTime: p.rangeEnd, crossDay: !!p.crossDay, ...p.workConfig }
      }
      if (tasks.length) payload.tasks = tasks
      if (hpItems.length) payload.hp = { items: hpItems }
      let r = await window.gitReport.fillSubmit(toPlain(payload))
      // 本次未包含但平台仍有本工具今日写入的旧工时：确认后删除这些记录再提交
      if (!preview && !r.ok && r.code === 'leftovers' && Array.isArray(r.leftovers) && r.leftovers.length) {
        if (!await confirmCleanupLeftovers(r.leftovers)) return
        if (p !== activeDraft.value || mode !== platform.value || p.date !== fillDate.value) return
        r = await window.gitReport.fillSubmit(toPlain({ ...payload, cleanupLeftovers: true }))
      }
      if (p.manual && !preview && r.logAt && (!r.ok || r.hp?.error)) {
        state.fillReport.manualDrafts[p.draftKey].failedLogAt = r.logAt
      }
      if (!r.ok) {
        ElMessage.error(r.error || '提交失败')
        return
      }
      if (p.manual && ztCount && r.results?.length !== ztCount) {
        ElMessage.error('禅道填报结果不完整，请核对平台工时记录')
        return
      }
      if (p.manual && hpCount && !r.hp) {
        ElMessage.error('未收到汉印填报结果，请核对平台工时记录')
        return
      }
      if (preview) {
        if (r.hp?.error) {
          ElMessage.error(`汉印预览失败 · ${r.hp.error}`)
          return
        }
        const sections = p.manual ? [manualReportText(p, r)] : [
          tasks.length ? `【禅道工时】\n${JSON.stringify(r.results, null, 2)}` : '',
          hpItems.length ? `【汉印工时】\n${JSON.stringify(r.hp?.json ?? hpItems, null, 2)}` : '',
        ].filter(Boolean)
        const cleanupNote = Array.isArray(r.leftovers) && r.leftovers.length
          ? `\n\n【提交时将先删除的旧工时】\n${leftoverLines(r.leftovers).join('\n')}`
          : ''
        previewDialog.value = {
          visible: true,
          content: sections.join('\n\n') + cleanupNote,
        }
      } else {
        if (showSubmitResult(r, '已提交')) {
          const submittedAt = new Date().toTimeString().slice(0, 5)
          if (p.manual) markSubmitted(p, submittedAt)
          else state.fillReport.plans[mode] = { ...p, submittedAt }
        } else if (r.results?.length) {
          if (p.manual) state.fillReport.manualDrafts[p.draftKey].partialFailure = true
          else state.fillReport.plans[mode] = { ...p, partialFailure: true, failedLogAt: r.logAt }
          historyTab.value = 'logs'
        }
      }
    } catch (e) {
      ElMessage.error(`提交失败：${e?.message || e}`)
    } finally {
      state.fillReport.submitting = false
      if (!preview) {
        invalidateTasks()
        refreshRecordsIfActive(targets)
        loadLogs()
      }
    }
  }

  return { previewDialog, submitFill }
}
