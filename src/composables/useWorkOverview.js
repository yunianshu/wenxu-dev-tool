import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import { hasPlugin } from '../store'

/** 只读取后台事实；终端会话不等同于业务服务健康。 */
export function useWorkOverview(project) {
  const sessions = ref([])
  const history = ref([])
  const terminalError = ref('')
  const historyError = ref('')
  const error = computed(() => [terminalError.value, historyError.value].filter(Boolean).join('；'))
  const loading = ref(true)
  let disposed = false
  let timer
  let request = 0
  let refreshing = false
  async function refresh() {
    if (refreshing) return
    refreshing = true
    const id = project.value?.id
    const token = ++request
    const [terminal, releases] = await Promise.allSettled([
      Promise.resolve().then(() => id && hasPlugin('terminal') ? window.gitReport.terminalList() : { ok: true, sessions: [] }),
      Promise.resolve().then(() => id && hasPlugin('deploy') ? window.gitReport.deployHistoryList(id) : []),
    ])
    if (token !== request || disposed) return
    refreshing = false
    const live = terminal.status === 'fulfilled' && terminal.value?.ok === true ? terminal.value.sessions : null
    const records = releases.status === 'fulfilled' ? releases.value : null
    terminalError.value = Array.isArray(live) ? '' : '终端状态读取失败'
    historyError.value = Array.isArray(records) ? '' : '发布历史读取失败'
    sessions.value = terminalError.value ? [] : live
    history.value = historyError.value ? [] : records
    loading.value = false
  }
  watch(() => project.value?.id, () => {
    sessions.value = []
    terminalError.value = ''
    history.value = []
    historyError.value = ''
    loading.value = true
    refreshing = false
    refresh()
  }, { flush: 'sync' })
  onMounted(() => {
    refresh()
    if (hasPlugin('terminal') || hasPlugin('deploy')) timer = setInterval(refresh, 5000)
  })
  onUnmounted(() => { disposed = true; clearInterval(timer) })
  return { sessions, history, error, terminalError, historyError, loading, refresh }
}
