import { computed, reactive } from 'vue'
import { state as appState } from '../store'

export const IGNORED_VERSION_KEY = 'personnel-plm-update-ignored-version'
export const AUTO_CHECK_DELAY_MS = 15 * 1000
export const AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

export function getInstallBlockReason(storeState) {
  const fill = storeState?.fillReport || {}
  if (fill.submitting) return '工时正在提交中，请完成提交后再重启更新。'
  if (fill.running) return '正在生成工时计划，请完成后再重启更新。'
  const runs = storeState?.deploy?.runs
  const list = runs instanceof Map ? [...runs.values()] : Object.values(runs || {})
  if (list.some((run) => run?.running)) return '有部署任务正在执行，请完成后再重启更新。'
  return ''
}

function safeStorage(raw) {
  if (raw) return raw
  return {
    getItem(key) { try { return window.localStorage?.getItem(key) ?? null } catch { return null } },
    setItem(key, value) { try { window.localStorage?.setItem(key, value) } catch { /* 忽略 */ } },
    removeItem(key) { try { window.localStorage?.removeItem(key) } catch { /* 忽略 */ } },
  }
}

export function createAppUpdateController(options = {}) {
  const invoke = options.invoke || (async (cmd, args) => (await import('@tauri-apps/api/core')).invoke(cmd, args))
  const listen = options.listen || (async (event, cb) => (await import('@tauri-apps/api/event')).listen(event, cb))
  const storeState = options.appState || appState
  const storage = safeStorage(options.storage)
  const timers = options.timers || {
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
    setInterval: (...args) => setInterval(...args),
    clearInterval: (...args) => clearInterval(...args),
  }
  const delayMs = options.autoCheckDelayMs ?? AUTO_CHECK_DELAY_MS
  const intervalMs = options.autoCheckIntervalMs ?? AUTO_CHECK_INTERVAL_MS
  const supported = options.supported ?? (typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__)

  const state = reactive({
    supported,
    phase: 'idle', // idle | checking | up-to-date | available | downloading | ready | installing | error
    currentVersion: options.currentVersion || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : ''),
    version: '',
    notes: '',
    pubDate: '',
    downloaded: 0,
    total: 0,
    downloadedVersion: '',
    error: '',
    ignored: false,
    dialogVisible: false,
    lastCheckedAt: 0,
  })

  const blockReason = computed(() => getInstallBlockReason(storeState))
  const progressPercent = computed(() => {
    if (state.phase === 'ready') return 100
    if (!state.total) return 0
    return Math.min(100, Math.round((state.downloaded * 100) / state.total))
  })
  const hasBadge = computed(() => !state.ignored && (
    state.phase === 'available' || state.phase === 'downloading' || state.phase === 'ready'
  ))
  const badgeText = computed(() => {
    if (state.phase === 'downloading') return state.total ? `下载更新 ${progressPercent.value}%` : '下载更新中…'
    if (state.phase === 'ready') return '重启安装更新'
    return state.version ? `新版本 v${state.version}` : '新版本可用'
  })
  // 弹窗主操作：ready 走安装，检查失败走重新检查，其余走下载
  const primaryAction = computed(() => {
    if (state.phase === 'ready') return 'install'
    if (state.phase === 'up-to-date' || state.phase === 'idle') return 'check'
    if (state.phase === 'error' && !state.downloadedVersion && !state.version) return 'check'
    if (state.phase === 'error' && state.retryMode === 'check') return 'check'
    return 'download'
  })

  let closed = false
  let unlisten = null
  let initialTimer = null
  let intervalTimer = null

  function applyCheckResult(result, manual) {
    state.lastCheckedAt = Date.now()
    state.currentVersion = result.currentVersion || state.currentVersion
    state.error = ''
    if (result.status === 'up-to-date') {
      state.version = ''
      state.notes = ''
      state.ignored = false
      state.phase = state.downloadedVersion ? 'ready' : 'up-to-date'
      return
    }
    state.version = result.version || ''
    state.notes = result.notes || ''
    state.pubDate = result.pubDate || ''
    const ignoredStored = !manual && storage.getItem(IGNORED_VERSION_KEY) === state.version
    state.ignored = ignoredStored
    if (manual) storage.removeItem(IGNORED_VERSION_KEY)
    if (state.downloadedVersion && state.downloadedVersion === state.version) {
      state.phase = 'ready'
    } else if (state.downloadedVersion) {
      // 远端又发了更新的版本：丢弃本地已下载的旧包，重新走下载
      state.downloadedVersion = ''
      state.downloaded = 0
      state.total = 0
      state.phase = 'available'
    } else {
      state.phase = 'available'
    }
    if (!ignoredStored && (manual || !options.shouldSuppressDialog?.())) {
      state.dialogVisible = true
    }
  }

  async function check({ manual = false } = {}) {
    if (!state.supported) {
      if (manual) {
        state.error = '当前环境不支持应用内更新，请使用桌面安装版。'
        state.dialogVisible = true
      }
      return { ok: false, error: state.error }
    }
    if (state.phase === 'downloading' || state.phase === 'installing') {
      if (manual) state.dialogVisible = true
      return { ok: false, busy: true }
    }
    if (state.phase === 'checking') return { ok: false, checking: true }

    state.phase = 'checking'
    state.error = ''
    if (manual) state.dialogVisible = true
    try {
      const result = await invoke('updater_check')
      applyCheckResult(result, manual)
      return { ok: true, status: result.status }
    } catch (error) {
      const message = error?.message || String(error || '检查更新失败')
      state.retryMode = 'check'
      state.error = message
      state.phase = state.downloadedVersion ? 'ready' : 'error'
      if (manual) state.dialogVisible = true
      return { ok: false, error: message }
    }
  }

  async function download() {
    if (!state.supported) return { ok: false }
    if (state.phase === 'downloading' || state.phase === 'installing') return { ok: false }
    if (state.downloadedVersion && state.downloadedVersion === state.version) {
      state.phase = 'ready'
      return { ok: true }
    }
    state.phase = 'downloading'
    state.error = ''
    state.downloaded = 0
    state.total = 0
    try {
      const result = await invoke('updater_download')
      state.version = result.version || state.version
      state.downloadedVersion = state.version
      state.phase = 'ready'
      state.ignored = false
      return { ok: true }
    } catch (error) {
      const message = error?.message || String(error || '下载更新失败')
      state.retryMode = 'download'
      state.error = message
      state.phase = 'error'
      return { ok: false, error: message }
    }
  }

  async function installAndRestart() {
    if (!state.supported) return { ok: false }
    const busyError = getInstallBlockReason(storeState)
    if (busyError) {
      state.error = busyError
      return { ok: false, error: busyError }
    }
    if (state.phase !== 'ready') return { ok: false, error: '更新包尚未就绪' }
    state.phase = 'installing'
    state.error = ''
    try {
      await invoke('updater_install_and_restart')
      // Windows 成功时进程已退出；其他平台插件会重启应用。兜底保持 installing。
      return { ok: true }
    } catch (error) {
      const message = error?.message || String(error || '安装更新失败')
      state.retryMode = 'install'
      state.error = message
      state.phase = state.downloadedVersion ? 'ready' : 'error'
      return { ok: false, error: message }
    }
  }

  async function runPrimary() {
    switch (primaryAction.value) {
      case 'install': return installAndRestart()
      case 'check': return check({ manual: true })
      default: return download()
    }
  }

  function openDialog() {
    state.dialogVisible = true
  }

  function ignoreVersion() {
    if (state.version) storage.setItem(IGNORED_VERSION_KEY, state.version)
    state.ignored = true
    state.dialogVisible = false
  }

  function remindLater() {
    state.dialogVisible = false
  }

  function init() {
    if (!state.supported || closed) return cleanup
    listen('app-update-progress', (event) => {
      const payload = event?.payload || {}
      state.downloaded = Number(payload.downloaded || 0)
      state.total = Number(payload.total || 0)
    }).then((fn) => {
      if (closed) { if (typeof fn === 'function') fn() }
      else unlisten = fn
    }).catch(() => { /* 进度事件监听失败时下载完成仍会切到 ready */ })

    initialTimer = timers.setTimeout(() => {
      initialTimer = null
      if (!closed) void check({ manual: false })
    }, delayMs)
    if (intervalMs > 0) {
      intervalTimer = timers.setInterval(() => {
        if (!closed) void check({ manual: false })
      }, intervalMs)
    }
    return cleanup
  }

  function cleanup() {
    closed = true
    if (initialTimer) { timers.clearTimeout(initialTimer); initialTimer = null }
    if (intervalTimer) { timers.clearInterval(intervalTimer); intervalTimer = null }
    if (typeof unlisten === 'function') { unlisten(); unlisten = null }
  }

  return {
    state,
    blockReason,
    progressPercent,
    hasBadge,
    badgeText,
    primaryAction,
    check,
    download,
    installAndRestart,
    runPrimary,
    openDialog,
    ignoreVersion,
    remindLater,
    init,
    cleanup,
  }
}

let singleton = null

export function useAppUpdate(options) {
  if (!singleton || options) {
    singleton = createAppUpdateController(options)
  }
  return singleton
}
