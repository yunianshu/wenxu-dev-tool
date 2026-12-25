import { ref, computed, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'

/** 项目 → 平台任务的关联：绑定表（按平台缓存）、关联弹窗的检索与键盘导航、保存 / 解除绑定，以及绑定变化后让草案重新生成。 */
export function useTaskBinding({ platform, bindingSaving, workspaceBusy, manualMode, bindingPlatform, plan, dayProjects, canBindTask, projectTask, showsZentao, hanprintOnly, loadProjects, recomputePlan, generate }) {

  const bindingsByPlatform = ref({ hanprint: {}, zentao: {} })
  const bindings = computed(() => bindingsByPlatform.value[bindingPlatform.value])
  const bindDialog = ref({ visible: false, projectId: '', projectName: '', taskId: null, boundTaskId: null, options: [], loading: false })
  const bindSearch = ref('')
  const bindStatus = ref('all')
  const bindTaskList = ref(null)
  const selectedBindTask = computed(() => bindDialog.value.options.find((task) => task.id === bindDialog.value.taskId))
  const filteredBindTasks = computed(() => {
    const search = bindSearch.value.trim().toLocaleLowerCase()
    return (bindDialog.value.options || []).filter((task) =>
      (!search || [task.taskId ?? task.id, task.name, task.projectName, task.typeName].join(' ').toLocaleLowerCase().includes(search)) &&
      (bindStatus.value === 'all' || (bindStatus.value === 'finished' ? task.finished : !task.finished)),
    )
  })
  function moveBindTaskFocus(event) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !filteredBindTasks.value.length) return
    event.preventDefault()
    const tasks = filteredBindTasks.value
    const index = tasks.findIndex((task) => task.id === bindDialog.value.taskId)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tasks.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + tasks.length) % tasks.length
    bindDialog.value.taskId = tasks[next].id
    bindTaskList.value?.querySelectorAll('button')[next]?.focus()
  }

  watch([manualMode, bindingPlatform], async ([manual, target]) => {
    if (manual) return
    void loadProjects()
    try {
      bindingsByPlatform.value[target] = await window.gitReport.fillBindings(target) || {}
    } catch { /* noop */ }
  }, { immediate: true })

  /** 复用当前草案里的平台任务，禅道任务列表缺失时可以单独刷新。 */
  async function openBind(projectId) {
    if (workspaceBusy.value || !canBindTask.value) return
    bindSearch.value = ''
    bindStatus.value = 'all'
    const project = state.projects.items.find((p) => p.id === projectId)
    const bound = dayProjects.value.find((p) => p.projectId === projectId)
    const boundTaskId = bound ? projectTask(bound) : null
    bindDialog.value = {
      visible: true,
      projectId,
      projectName: project?.name || projectId,
      taskId: boundTaskId || (showsZentao.value ? plan.value?.suggested?.[projectId] : null),
      boundTaskId,
      options: hanprintOnly.value
        ? plan.value.hpTaskOptions.map((task) => ({ ...task, id: task.taskKey, name: task.taskName }))
        : plan.value?.ztTaskOptions || plan.value?.ztTasks || [],
      loading: false,
    }
    if (showsZentao.value && !bindDialog.value.options.length) {
      const requestDialog = bindDialog.value
      requestDialog.loading = true
      try {
        const r = await window.gitReport.fillZtTasks()
        if (bindDialog.value !== requestDialog) return
        if (r.ok) requestDialog.options = r.tasks
        else ElMessage.error(r.error || '禅道任务获取失败')
      } catch (e) {
        if (bindDialog.value === requestDialog) ElMessage.error(`禅道任务获取失败：${e?.message || e}`)
      } finally {
        requestDialog.loading = false
      }
    }
  }

  async function doBind() {
    const { projectId } = bindDialog.value
    const task = selectedBindTask.value
    if (!projectId || !task || workspaceBusy.value) return
    bindingSaving.value = true
    try {
      const r = await window.gitReport.fillBind(projectId, task.taskId ?? task.id, task.name, bindingPlatform.value, task.taskKey)
      if (!r.ok) throw new Error(r.error || '保存失败')
      bindingsByPlatform.value[bindingPlatform.value] = { ...bindings.value, [projectId]: r.binding }
      bindDialog.value.visible = false
      ElMessage.success(`已关联「${task.name}」`)
    } catch (error) {
      ElMessage.error(`任务关联失败 · ${error.message || error}`)
      return
    } finally {
      bindingSaving.value = false
    }
    await updateDraftAfterBinding()
  }

  async function unbindProject(projectId) {
    if (!projectId || workspaceBusy.value) return
    const name = state.projects.items.find((p) => p.id === projectId)?.name || projectId
    bindingSaving.value = true
    try {
      const r = await window.gitReport.fillUnbind(projectId, bindingPlatform.value)
      if (!r?.ok) throw new Error(r?.error || '解除失败')
      const next = { ...bindings.value }
      delete next[projectId]
      bindingsByPlatform.value[bindingPlatform.value] = next
      bindDialog.value.visible = false
      ElMessage.success(`已解除「${name}」的任务关联`)
    } catch (e) {
      ElMessage.error(`解除绑定失败：${e?.message || e}`)
      return
    } finally {
      bindingSaving.value = false
    }
    await updateDraftAfterBinding()
  }

  function doUnbind() {
    return unbindProject(bindDialog.value.projectId)
  }

  async function updateDraftAfterBinding() {
    const mode = platform.value
    if (showsZentao.value) {
      state.fillReport.plans[mode === 'zentao' ? 'combined' : 'zentao'] = null
      state.fillReport.plans.hanprint = null // 旧禅道绑定可作为汉印同源任务的默认建议
    }
    // 旧草案立即停止提交。刷新失败时也不会写入已解除或更换的任务。
    if (!plan.value) return
    const draft = { ...plan.value, bindingChanged: true }
    state.fillReport.plans[mode] = draft
    if (hanprintOnly.value) await recomputePlan()
    else await generate()
  }

  return { bindingsByPlatform, bindings, bindDialog, bindSearch, bindStatus, bindTaskList, selectedBindTask, filteredBindTasks, moveBindTaskFocus, openBind, doBind, unbindProject, doUnbind }
}
