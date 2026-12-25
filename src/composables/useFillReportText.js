import { ElMessage } from 'element-plus'

/** 活动报告文本：手动分配 / 按项目草案的文本报告与复制。 */
export function useFillReportText({ activeDraft, platformTitle, showsHanprint, showsZentao, totalHours }) {

  function manualReportText(p, preview) {
    const sections = []
    if (p.mode !== 'hanprint') {
      const lines = [`禅道工时 · ${p.date} · 合计 ${p.hours} 小时`]
      for (const [i, row] of p.rows.entries()) {
        const result = preview?.results[i]
        const action = result ? (result.updated ? ' · 更新' : ' · 新增') : ''
        lines.push(`#${row.taskId} ${result?.taskName || row.taskName}    ${result?.consumed ?? row.consumed}h（${row.amount}%）${action}`, row.work.trim())
      }
      sections.push(lines.join('\n'))
    }
    if (p.mode !== 'zentao') {
      const rows = p.mode === 'combined' ? p.hpShares : p.rows
      const lines = preview ? preview.hp.json.map(item => `${item.TaskName} · ${item.ProjectName}    ${item.Percent}%    ${item.Id ? '更新' : '新增'}`)
        : rows.map(row => `${row.taskName} · ${row.projectName}  ${row.amount ?? row.percent}%`)
      sections.push([`汉印工时 · ${p.date} · 合计 ${p.total}%`, ...lines].join('\n'))
    }
    return sections.join('\n\n')
  }

  function buildReportText() {
    const p = activeDraft.value
    if (p.manual) return manualReportText(p)
    const lines = [`${platformTitle.value} · ${p.date}`, `${p.rangeStart}–${p.crossDay ? '次日 ' : ''}${p.rangeEnd} · 共 ${p.commitCount} 条提交 · ${p.planned.length} 个项目 · 合计 ${totalHours.value}h`, '']
    if (p.timeAllocationError) lines.unshift('草案未通过工时校验 · ' + p.timeAllocationError, '')
    for (const item of p.planned) {
      lines.push(`${item.hours}h  [${item.projectName}]（${item.commitCount} 条提交）`)
      lines.push(item.work)
      lines.push('')
    }
    if (showsHanprint.value && p.hpItems?.length) {
      lines.push('汉印占比分配')
      for (const item of p.hpItems) lines.push(`${item.ProjectName} · ${item.TaskName}  ${item.Percent}%`)
    }
    if (showsZentao.value) {
      lines.push('禅道任务汇总')
      for (const t of p.tasks) {
        lines.push(`#${t.taskId} ${t.taskName}  ${t.consumed}h${t.taskLeft !== null ? `（剩余 ${t.taskLeft}h → ${t.left}h）` : ''}`)
      }
    }
    return lines.join('\n')
  }

  async function copyReport() {
    try {
      await window.gitReport.copyText(buildReportText())
      ElMessage.success('已复制到剪贴板')
    } catch (e) {
      ElMessage.error('复制失败')
    }
  }

  return { manualReportText, buildReportText, copyReport }
}
