import { ref, computed, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'
import { toPlain } from '../utils/ipc'
import { pathKey } from '../utils/path'

/** 自动查找 Git 项目：监听主进程的发现进度与结果，按父目录归并出可一键添加的根目录；停止与卸载时清理监听。 */
export function useRepoDiscovery({ saveCurrentConfig }) {

  const discovering = ref(false)
  const discoverMode = ref('quick')
  const discoverScanned = ref(0)
  const discoverCurrent = ref('')
  const discoverDone = ref(false)
  const discoverCancelled = ref(false)
  const discoverRepos = ref([])
  const discoverCheckedKeys = ref(new Set())
  const discoverSuggestedRoots = ref([])
  let activeDiscoverId = ''
  let offDiscoverProgress = null
  let offDiscoverRepoFound = null

  function parentDirOf(p) {
    const s = String(p || '').replace(/[\\/]+$/, '')
    const idx = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
    if (idx <= 0) return s
    // 保留盘符根路径如 D:\
    if (idx === 2 && /^[a-zA-Z]:/.test(s)) return s.slice(0, 3)
    return s.slice(0, idx)
  }

  function repoBaseName(p) {
    const s = String(p || '').replace(/[\\/]+$/, '')
    const idx = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'))
    return idx >= 0 ? s.slice(idx + 1) : s
  }

  const existingRootKeySet = computed(() => new Set((state.config.roots || []).map((r) => pathKey(r))))

  const discoverRepoItems = computed(() => discoverRepos.value.map((repo) => {
    const key = pathKey(repo)
    const parent = parentDirOf(repo)
    const rootAdded = existingRootKeySet.value.has(pathKey(parent))
    return {
      key,
      repo,
      parent,
      name: repoBaseName(repo),
      rootAdded,
      checked: !rootAdded && discoverCheckedKeys.value.has(key),
    }
  }))

  const selectedDiscoverRepos = computed(() => discoverRepoItems.value.filter((item) => item.checked))

  const selectedDiscoverRoots = computed(() => {
    const seen = new Set()
    const roots = []
    for (const item of selectedDiscoverRepos.value) {
      const k = pathKey(item.parent)
      if (!item.parent || seen.has(k) || existingRootKeySet.value.has(k)) continue
      seen.add(k)
      roots.push(item.parent)
    }
    return roots
  })

  function cleanupDiscoverListeners() {
    if (offDiscoverProgress) { offDiscoverProgress(); offDiscoverProgress = null }
    if (offDiscoverRepoFound) { offDiscoverRepoFound(); offDiscoverRepoFound = null }
  }

  function stopDiscover() {
    if (!discovering.value && !activeDiscoverId) return
    const scanId = activeDiscoverId
    activeDiscoverId = ''
    discovering.value = false
    discoverCancelled.value = true
    discoverDone.value = true
    cleanupDiscoverListeners()
    window.gitReport.cancelDiscoverRepos?.(scanId)?.catch?.(() => {})
  }

  onBeforeUnmount(() => {
    stopDiscover()
  })

  function toggleDiscoverRepo(key, checked) {
    const next = new Set(discoverCheckedKeys.value)
    if (checked) next.add(key)
    else next.delete(key)
    discoverCheckedKeys.value = next
  }

  function selectAllDiscover() {
    const next = new Set()
    for (const item of discoverRepoItems.value) {
      if (!item.rootAdded) next.add(item.key)
    }
    discoverCheckedKeys.value = next
  }

  function clearDiscoverSelection() {
    discoverCheckedKeys.value = new Set()
  }

  async function addSelectedDiscoverRoots() {
    const toAdd = selectedDiscoverRoots.value
    if (!toAdd.length) return
    if (!state.config.roots) state.config.roots = []
    let added = 0
    for (const dir of toAdd) {
      const k = pathKey(dir)
      if (state.config.roots.some((r) => pathKey(r) === k)) continue
      state.config.roots.push(dir)
      added += 1
    }
    if (!added) return
    await saveCurrentConfig(false)
    window.gitReport.scanRepos?.(toPlain(state.config.roots), toPlain(state.config.excludes || []), true)?.catch?.(() => {})
    ElMessage.success(`已添加 ${added} 个代码根目录`)
  }

  async function startDiscover(mode = 'quick') {
    if (discovering.value) return
    if (!window.gitReport.discoverRepos) {
      ElMessage.warning('当前环境暂不支持自动查找 Git 项目')
      return
    }
    cleanupDiscoverListeners()
    const scanId = `discover-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    activeDiscoverId = scanId
    discovering.value = true
    discoverMode.value = mode
    discoverScanned.value = 0
    discoverCurrent.value = ''
    discoverDone.value = false
    discoverCancelled.value = false
    discoverRepos.value = []
    discoverCheckedKeys.value = new Set()
    discoverSuggestedRoots.value = []

    const seenKeys = new Set()
    const appendRepo = (repoPath) => {
      if (!repoPath) return
      const key = pathKey(repoPath)
      if (seenKeys.has(key)) return
      seenKeys.add(key)
      discoverRepos.value.push(repoPath)
      const parentAdded = existingRootKeySet.value.has(pathKey(parentDirOf(repoPath)))
      if (!parentAdded) {
        const next = new Set(discoverCheckedKeys.value)
        next.add(key)
        discoverCheckedKeys.value = next
      }
    }

    offDiscoverProgress = window.gitReport.onDiscoverProgress?.((progress) => {
      if (!progress || progress.scanId !== scanId) return
      discoverScanned.value = progress.scanned || 0
      discoverCurrent.value = progress.current || ''
    }) || null

    offDiscoverRepoFound = window.gitReport.onDiscoverRepoFound?.((payload) => {
      if (!payload || payload.scanId !== scanId) return
      appendRepo(payload.repo)
    }) || null

    try {
      const result = await window.gitReport.discoverRepos({
        mode,
        excludes: toPlain(state.config.excludes || []),
        scanId,
      })
      if (activeDiscoverId !== scanId) return
      discoverScanned.value = result?.scanned ?? discoverScanned.value
      discoverCancelled.value = !!result?.cancelled
      discoverSuggestedRoots.value = Array.isArray(result?.suggestedRoots) ? result.suggestedRoots : []
      for (const repoPath of result?.repos || []) appendRepo(repoPath)
      discoverDone.value = true
    } catch (e) {
      if (activeDiscoverId === scanId) {
        ElMessage.error(`自动查找失败：${e?.message || e}`)
        discoverDone.value = true
      }
    } finally {
      if (activeDiscoverId === scanId) {
        activeDiscoverId = ''
        discovering.value = false
        cleanupDiscoverListeners()
      }
    }
  }

  return { discovering, discoverMode, discoverScanned, discoverCurrent, discoverDone, discoverCancelled, discoverRepos, discoverCheckedKeys, discoverSuggestedRoots, discoverRepoItems, selectedDiscoverRepos, selectedDiscoverRoots, stopDiscover, toggleDiscoverRepo, selectAllDiscover, clearDiscoverSelection, addSelectedDiscoverRoots, startDiscover }
}
