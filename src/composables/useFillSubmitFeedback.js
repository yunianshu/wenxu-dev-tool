import { ElMessage, ElMessageBox } from 'element-plus'

/** 提交反馈（正式提交与失败重放共用）：旧工时清理确认、提交结果提示。 */
export function useFillSubmitFeedback({ plan }) {

  /** 本次未包含的旧工时：平台 + 任务编号 + 计划里的项目名 + 条数/工时或占比 */
  function leftoverLines(leftovers) {
    const dayProjects = plan.value?.dayProjects || []
    return (leftovers || []).map((item) => {
      const project = dayProjects.find((p) => item.taskKey ? p.taskKey === item.taskKey : String(p.taskId) === String(item.taskId))
      const name = item.projectName || project?.projectName
      const amount = item.platform === 'hanprint' ? `${item.count} 条 · ${item.percent}%` : `${item.count} 条 · ${item.hours}h`
      const platform = item.platform === 'hanprint' ? '汉印' : '禅道'
      return `${platform} #${item.taskId}${name ? ` ${name}` : ''} · ${amount}`
    })
  }

  /** 确认清理本工具今日写入、本次未包含的旧工时（删除不可恢复，主进程只删内容/工时完全匹配的记录） */
  async function confirmCleanupLeftovers(leftovers) {
    try {
      await ElMessageBox.confirm(
        `填报日期内已有本工具写入的记录\n${leftoverLines(leftovers).join('\n')}\n\n继续提交会先删除这些记录，再按本次分配写入。删除后无法恢复。`,
        '清理旧工时',
        { type: 'warning', confirmButtonText: '删除并提交', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger', customClass: 'fill-cleanup-confirm' },
      )
      return true
    } catch {
      return false
    }
  }

  function showSubmitResult(result, verb) {
    if (result.historyError) ElMessage.warning({ message: result.historyError, duration: 8000 })
    const tasks = result.results || []
    const hp = result.hp
    if (hp?.error) {
      const message = `汉印提交失败 · ${hp.error}`
      if (tasks.length) ElMessage.warning({ message: `禅道已提交，${message}。可在提交记录中重试汉印。`, duration: 8000 })
      else ElMessage.error(message)
      return false
    }
    const updated = tasks.reduce((sum, task) => sum + (task.updated || 0), 0)
    const appended = tasks.reduce((sum, task) => sum + (task.appended || 0), 0)
    const changes = [
      tasks.length ? `禅道 ${tasks.length} 个任务（更新 ${updated} 行 / 新增 ${appended} 行）` : '',
      hp ? `汉印工时（更新 ${hp.updated || 0} 条 / 新增 ${hp.appended || 0} 条）` : '',
    ].filter(Boolean)
    ElMessage.success(changes.length ? `${verb} ${changes.join('、')}` : verb)
    return true
  }

  return { leftoverLines, confirmCleanupLeftovers, showSubmitResult }
}
