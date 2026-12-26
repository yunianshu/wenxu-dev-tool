/**
 * Git 活动源：仓库发现 / 扫描的 IPC、启动预热（扫描 + 预收集今日提交）与 git 工作进程事件的转发。
 * 预热任务与「已发现仓库」快照由本模块持有。
 */
const { ipcMain } = require('electron')
const gitService = require('./git-client')
const store = require('./store')
const { broadcast } = require('./main-window')

/**
 * 启动预热 —— 把「扫描 + 收集默认范围（今天）」提前到后台执行：
 * 用户点「生成报告」时，仓库列表与今日提交缓存均已就绪，报告近乎即时生成。
 * 幂等：预热进行中/已完成的重复触发直接复用（scanReposCached/collectCommits 内部去重）。
 */
let warmupTask = null

/**
 * 已发现仓库快照 —— 渲染层接线（onMounted 注册监听器）与预热启动之间没有严格先后：
 * 兜底路径（did-finish-load 后计时）或设置页手动扫描都可能早于监听器就绪，
 * 只靠事件累积会让「Git 活动源」数量少于收集进度的总数。渲染层接线后主动拉取本快照补齐。
 */
let knownRepos = []

/** 发现仓库：先入快照再广播，保证快照不落后于事件 */
function rememberRepo(repoPath) {
  if (repoPath && !knownRepos.includes(repoPath)) knownRepos.push(repoPath)
  broadcast('git:scanRepoFound', repoPath)
}

async function warmupPipeline() {
  const task = (async () => {
    const cfg = store.load()
    if (!cfg.roots || !cfg.roots.length) return []
    // 扫描与收集的实际执行都在 git 工作进程内（见 electron/git-worker.js）：
    // 进度/发现事件经 handleGitEvent 转发，主进程只做协调
    const repos = await gitService.scanReposCached(cfg.roots, cfg.excludes, { tag: 'broadcast' })
    knownRepos = [...repos] // 扫描结果为权威列表（缓存命中时不会触发 onRepo）
    // 预热路径同样广播 scanDone：渲染层扫描态复位不依赖用户手动扫描
    broadcast('git:scanDone', { total: repos.length })
    if (!repos.length) return repos
    // 预收集「日报=今天」范围（与报告页默认参数一致，可精确命中缓存）
    await gitService.collectCommits(repos, {
      since: gitService.todayLocal(),
      until: gitService.tomorrowLocal(),
      authors: [],
      includeMerges: false,
    }, { tag: 'broadcast' })
    return repos
  })()
  warmupTask = task.catch(() => {
    // 失败同样广播 scanDone，渲染层扫描态不得悬挂
    broadcast('git:scanDone', { total: 0 })
    warmupTask = null // 失败允许下次触发重试
  })
  return warmupTask
}

/** 后台任务（仓库预热）是否已启动；自身幂等 */
let backgroundStarted = false

/**
 * 启动后台任务（仓库预热）。
 *
 * 触发时机是「渲染层首帧已绘制」（渲染层经 app:uiReady 上报），而不是 app ready：
 * 预热要为每个仓库建 git 子进程，而 Windows 上建进程是同步阻塞调用线程的，放在首帧前
 * 会与首屏渲染抢主进程和磁盘（实测首屏 FCP 因此多花约 90~150ms，且打开后头 4 秒
 * 首页 IPC 往返被拖到 100~452ms）。did-finish-load 后仍未收到上报时由计时器兜底，
 * 保证渲染层异常或无渲染层的场景下预热不会缺席。
 */
function startBackgroundTasks(source) {
  if (backgroundStarted) return
  // 首次运行没有清单时，由渲染层判定是否有项目，按需调用 git:warmup。
  // 窗口的兜底计时器只为明确启用项目的员工扫描仓库。
  const workspace = require('./ui-prefs').load().workspace
  if (!workspace?.enabled.includes('projects')) return
  backgroundStarted = true
  if (process.env.SMOKE_EXIT_MS) console.log(`[startup] 后台任务启动（${source}）`)
  warmupPipeline()
}

/**
 * 转发 git 工作进程的进度事件到渲染层。
 * tag 为 `wc:<id>` 时只发给发起窗口（报告页生成报告自己的收集进度），其余一律广播。
 */
function handleGitEvent({ event, tag, payload }) {
  if (event === 'workerExit') {
    // 工作进程异常退出：立即复位扫描态，避免渲染层「正在扫描」永久悬挂
    broadcast('git:scanDone', { total: knownRepos.length })
    return
  }
  if (event === 'scanRepoFound') {
    rememberRepo(payload) // 内部已广播，保证快照不落后于事件
    return
  }
  const channel = `git:${event}`
  if (gitService.isWindowTag(tag)) {
    const wc = gitService.windowFromTag(tag)
    if (wc) { try { wc.send(channel, payload) } catch { /* noop */ } }
    return
  }
  broadcast(channel, payload)
}

/** git 服务与渲染层首帧上报；gitService.setEventSink 在这里接线 */
function registerGitIpc() {
  // git 服务（实际执行在 git 工作进程内，这里只转发调用与事件）
  // 扫描统一走 scanReposCached：同参数并发共享一次扫盘，预热完成后瞬时返回；
  // 进度/发现事件经 handleGitEvent 广播，无论预热还是用户触发，渲染端都能收到进度流
  gitService.setEventSink(handleGitEvent)
  ipcMain.handle('git:scanRepos', (_e, { roots, excludes, force }) => {
    return gitService.scanReposCached(roots, excludes, { force: !!force, tag: 'broadcast' })
      .then((result) => {
        knownRepos = [...result] // 命中缓存时不触发 onRepo，用返回值校准快照
        broadcast('git:scanDone', { total: result.length })
        return result
      })
  })
  ipcMain.handle('git:discoverRepos', (e, opts = {}) => {
    return gitService.discoverGitRepos({
      mode: opts.mode === 'full' ? 'full' : 'quick',
      excludes: opts.excludes || [],
      scanId: opts.scanId || '',
      tag: gitService.windowTag(e.sender.id),
    })
  })
  ipcMain.handle('git:cancelDiscoverRepos', (_e, opts = {}) => {
    return gitService.cancelDiscoverRepos(opts?.scanId || '')
  })
  ipcMain.handle('git:repoInfo', (_e, repo) => gitService.getRepoInfo(repo))
  // 每仓库最近提交（项目页「最近提交」；实际查询在 git 工作进程）
  ipcMain.handle('git:recentCommits', (_e, { repos, limit } = {}) => gitService.recentCommits(repos || [], limit))
  ipcMain.handle('git:collectCommits', async (e, payload) => {
    // 报告页自己的收集：进度只回发起窗口（预热走 broadcast，见 handleGitEvent）
    return gitService.collectCommits(payload.repos, payload.opts, { tag: gitService.windowTag(e.sender.id) })
  })
  ipcMain.handle('git:identity', () => gitService.getIdentity())

  // 启动预热：渲染端在配置就绪后调用（幂等，首次调用会拉起工作进程），返回预热到的仓库列表
  ipcMain.handle('git:warmup', () => {
    if (!warmupTask) warmupPipeline()
    return warmupTask
  })
  // 已发现仓库快照：渲染层接线晚于预热启动时，用它补齐错过的 git:scanRepoFound 事件
  ipcMain.handle('git:reposSnapshot', () => knownRepos)

  // 渲染层按需通知预热，窗口计时器仅为启用项目的用户兜底。
  ipcMain.handle('app:uiReady', () => {
    startBackgroundTasks('渲染层首帧')
    return true
  })
}

module.exports = { startBackgroundTasks, handleGitEvent, warmupPipeline, registerGitIpc }
