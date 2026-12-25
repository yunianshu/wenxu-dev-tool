import { ref, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'
import { toPlain } from '../utils/ipc'
import { shortPath, pathKey } from '../utils/path'

/** Git 活动源：扫描根目录的增删、流式扫描事件接线、仓库详情并发加载池（带代际退出）、活动源转项目与手动重扫。 */
export function useActivitySources({ saveConfig, loadProjects }) {

  const newRoot = ref('')
  const pickingDir = ref(false)
  const scanning = ref(false)
  const progressText = ref('')
  const convertingRepoKeys = ref([])

  // 流式扫描事件
  let unsubProgress = null
  let unsubRepoFound = null
  let unsubScanDone = null

  // 仓库信息并发加载池
  const INFO_CONCURRENCY = 6
  let infoQueue = []
  let infoWorkers = []
  // 已入队路径：同一仓库在被多次发现（App.vue 与本页都监听同一事件）时只补一次详情
  const infoQueued = new Set()
  // worker 代际：重扫/卸载时递增，旧代循环检测到失配后立即退出
  // （否则旧 worker 在扫描期间不会退出，多次重扫后按 6 递增无限累积）
  let infoEpoch = 0

  /** 缺详情且未入队时排入详情队列（row 必须是响应式代理，写 info 才会触发刷新） */
  function enqueueInfo(row, key) {
    if (!row || row.info || infoQueued.has(key)) return
    infoQueued.add(key)
    infoQueue.push(row)
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

  onMounted(() => {
    // 排除目录为空是用户的显式选择（主进程默认值在配置缺字段时已由 store 补齐），不能当作首次启动重置
    unsubProgress = window.gitReport.onScanProgress((p) => {
      progressText.value = `扫描中… 已处理 ${p.scanned} 个目录`
    })
    unsubRepoFound = window.gitReport.onScanRepoFound((repoPath) => {
      if (!scanning.value) return
      const key = pathKey(repoPath)
      const existing = state.discoveredRepos.find((repo) => pathKey(repo.path) === key)
      if (existing) {
        // 同一事件在 App.vue 也有处理器（负责权威列表），两者顺序不确定：
        // 行已存在时仍要补进详情队列，否则远程地址/分支/最近提交三列长期为空
        enqueueInfo(existing, key)
        return
      }
      state.discoveredRepos.push({ path: repoPath, shortName: shortPath(repoPath), info: null })
      // 通过数组读回响应式代理：直接写本地原始对象不会触发依赖，表格不会刷新
      const row = state.discoveredRepos[state.discoveredRepos.length - 1]
      enqueueInfo(row, key)
    })
    unsubScanDone = window.gitReport.onScanDone(() => {
      scanning.value = false
      progressText.value = ''
    })
  })

  /** 按需补仓库详情：只在 Git 活动源列表真正挂载时调用，避免打开设置其他分区就预拉全部 repoInfo */
  function activateSourceInfo() {
    const queuedRows = new Set(infoQueue)
    for (const row of state.discoveredRepos) {
      if (row.info || queuedRows.has(row)) continue
      infoQueue.push(row)
      infoQueued.add(pathKey(row.path))
    }
    if (infoQueue.length) ensureInfoWorkers()
  }
  onBeforeUnmount(() => {
    infoEpoch += 1 // 让仍在轮询的 worker 退出
    if (unsubProgress) unsubProgress()
    if (unsubRepoFound) unsubRepoFound()
    if (unsubScanDone) unsubScanDone()
  })

  function ensureInfoWorkers() {
    const epoch = infoEpoch
    while (infoWorkers.length < INFO_CONCURRENCY) {
      const worker = (async () => {
        for (;;) {
          if (epoch !== infoEpoch) return // 已被新一轮扫描/卸载取代
          const row = infoQueue.shift()
          if (!row) {
            if (!scanning.value) return
            await sleep(80)
            continue
          }
          try {
            row.info = await window.gitReport.repoInfo(row.path)
          } catch {
            row.info = { remote: '-', branch: '-', lastCommit: '-' }
          }
          if (epoch !== infoEpoch) return // await 期间被取代，不再消费新队列
        }
      })()
      infoWorkers.push(worker)
    }
  }

  async function browseRoot() {
    if (pickingDir.value) return
    pickingDir.value = true
    try {
      const dir = await window.gitReport.pickDirectory()
      if (dir) addRootPath(dir)
    } finally {
      pickingDir.value = false
    }
  }
  function addRoot() {
    const v = newRoot.value.trim()
    addRootPath(v)
    newRoot.value = ''
  }
  /** 归一化判重（尾随分隔符/大小写差异视为同一目录），避免重复扫描同一根目录 */
  function addRootPath(v) {
    if (!v) return
    const key = pathKey(v)
    if (state.config.roots.some((r) => pathKey(r) === key)) {
      if (v === newRoot.value.trim()) ElMessage.info('该根目录已添加')
      return
    }
    state.config.roots.push(v)
    saveConfig()
    doScan() // 添加根目录后立即扫描并列出仓库
  }

  /** 该仓库是否已加入工作区项目（按 localPath 匹配） */
  function isRepoAdded(repoPath) {
    const key = pathKey(repoPath)
    return state.projects.items.some((p) => pathKey(p.localPath) === key)
  }
  function isRepoConverting(repoPath) {
    return convertingRepoKeys.value.includes(pathKey(repoPath))
  }
  /** 将单个活动源显式转换为项目；路径锁避免快速点击重复创建。 */
  async function convertRepoToProject(row) {
    const key = pathKey(row.path)
    if (!key || isRepoAdded(row.path) || convertingRepoKeys.value.includes(key)) return
    const name = String(row.path).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || row.shortName || '未命名项目'
    convertingRepoKeys.value.push(key)
    try {
      // 保存前再次检查，避免列表状态变化期间重复创建同目录项目。
      if (isRepoAdded(row.path)) return
      const r = await window.gitReport.projectsSave(toPlain({ name, localPath: row.path }))
      if (!r?.ok) throw new Error(r?.error || '保存失败')
      await loadProjects()
      ElMessage.success(`已将活动源「${name}」转换为项目`)
    } catch (e) {
      ElMessage.error(e?.message || '转换项目失败')
    } finally {
      convertingRepoKeys.value = convertingRepoKeys.value.filter((item) => item !== key)
    }
  }
  function removeRoot(i) {
    state.config.roots.splice(i, 1)
    saveConfig()
  }

  async function doScan() {
    if (!state.config.roots.length) {
      ElMessage.warning('请先添加至少一个扫描根目录')
      return
    }
    infoEpoch += 1 // 旧 worker 立即失效，避免重复扫描累积轮询循环
    state.discoveredRepos.length = 0
    infoQueue = []
    infoQueued.clear()
    infoWorkers = []
    scanning.value = true
    progressText.value = '开始扫描…'
    ensureInfoWorkers()
    try {
      // force=true：绕过主进程扫描缓存强制重扫（事件流式展示 + 更新缓存）
      await window.gitReport.scanRepos(toPlain(state.config.roots), toPlain(state.config.excludes), true)
    } catch (e) {
      console.error('扫描失败', e)
      scanning.value = false
    }
  }

  return { newRoot, pickingDir, scanning, progressText, convertingRepoKeys, browseRoot, addRoot, addRootPath, removeRoot, isRepoAdded, isRepoConverting, convertRepoToProject, doScan, activateSourceInfo }
}
