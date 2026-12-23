<template>
  <div
    class="app-shell"
    :class="{
      'is-immersive': state.ui.fullscreen,
      'is-work-overview': view === 'dashboard',
      'is-sidebar-collapsed': state.ui.sidebarCollapsed,
      'is-sidebar-animatable': sidebarAnimatable,
    }"
  >
    <AppTitlebar v-if="!state.ui.fullscreen" />
    <AppSidebar
      v-if="!state.ui.fullscreen"
      :model-value="view"
      @update:model-value="selectSidebarView"
      :collapsed="state.ui.sidebarCollapsed"
      @toggle-collapse="toggleSidebar"
    />
    <section class="shell-main">
      <!-- 各页面通过 Teleport 将页头投递到顶栏 -->
      <AppTopbar
        v-if="!state.ui.fullscreen && view !== 'dashboard'"
        :terminal="view === 'terminal'"
        :projects="state.projects.items"
        :current-id="state.projects.currentId"
        hide-project-switcher
        @select-project="selectProject"
      />
      <main class="content-area" :class="{ 'content-area--flush': view === 'harness' || view === 'terminal', 'content-area--terminal': view === 'terminal' }">
        <transition name="view-fade" mode="out-in">
          <WorkOverviewView v-if="view === 'dashboard'" key="dashboard" @navigate="navigate" @edit-project="openProjectEditor" />
          <AIWorkbenchView v-else-if="view === 'knowledge'" key="knowledge" @navigate="navigate" />
          <ProjectsView v-else-if="view === 'projects'" key="projects" @navigate="navigate" @create-project="openProjectEditor()" @edit-project="openProjectEditor" />
          <TerminalWorkbenchView v-else-if="view === 'terminal'" key="terminal" />
          <HarnessView v-else-if="view === 'harness'" key="harness" />
          <FillReportView v-else-if="view === 'fillreport'" key="fillreport" @navigate="navigate" />
          <LeaveView v-else-if="view === 'leave'" ref="leaveView" key="leave" />
          <DeployView v-else-if="view === 'deploy'" key="deploy" @navigate="navigate" />
          <ChromeNavigationView v-else-if="view === 'navigation'" key="navigation" />
          <ExtensionsView v-else-if="view === 'extensions'" key="extensions" />
          <SettingsView v-else key="settings" :initial-section="settingsSection" />
        </transition>
      </main>
      <!-- 后台不可用：所有数据操作都无法执行，必须给出可读原因与重试/退出入口，
           否则界面只是「点了没反应」，连窗口都可能关不掉 -->
      <div v-if="backendDown" class="backend-down">
        <div class="backend-down-card">
          <h3 class="backend-down-title">后台服务未运行</h3>
          <p class="backend-down-text">知识库、项目、填报、部署与终端都依赖本机后台进程，当前操作无法执行。</p>
          <p class="backend-down-text">请关闭应用后重新打开；若反复出现，检查杀毒软件是否拦截了应用目录下的 node.exe。</p>
          <div class="backend-down-actions">
            <el-button type="primary" :loading="backendRetrying" @click="retryBackend">重试连接</el-button>
            <el-button @click="closeApp">关闭应用</el-button>
          </div>
        </div>
      </div>
    </section>

    <footer v-if="!state.ui.fullscreen" class="app-statusbar">
      <span>
        Personnel PLM
        <button type="button" class="statusbar-version" title="查看版本更新日志" aria-haspopup="dialog"
          :aria-label="`v${appVersion}，查看版本更新日志`" @click="changelogVisible = true">v{{ appVersion }}</button>
      </span>
      <span v-if="backendDown" class="statusbar-error">后台连接中断</span>
      <span v-else-if="state.scan.scanning || state.scan.collecting">正在同步 Git 活动…</span>
      <span v-else>所有数据保存在本机</span>
    </footer>

    <ChangelogDialog v-model="changelogVisible" />
    <ProjectEditor v-model:visible="editorVisible" :project="editingProject" :saving="editorSaving" @saved="saveEditorProject" />
  </div>
</template>

<script setup>
import { ref, h, nextTick, onMounted, watch } from 'vue'
import { ElMessage, ElMessageBox, ElNotification, ElCheckbox } from 'element-plus'
import AppSidebar from './components/AppSidebar.vue'
import ChangelogDialog from './components/ChangelogDialog.vue'
import AppTopbar from './components/AppTopbar.vue'
import AppTitlebar from './components/AppTitlebar.vue'
import ProjectEditor from './components/ProjectEditor.vue'
import AIWorkbenchView from './views/AIWorkbenchView.vue'
import WorkOverviewView from './views/WorkOverviewView.vue'
import { useKnowledge } from './composables/useKnowledge'
import ProjectsView from './views/ProjectsView.vue'
import TerminalWorkbenchView from './views/TerminalWorkbenchView.vue'
import HarnessView from './views/HarnessView.vue'
import FillReportView from './views/FillReportView.vue'
import LeaveView from './views/LeaveView.vue'
import DeployView from './views/DeployView.vue'
import ChromeNavigationView from './views/ChromeNavigationView.vue'
import ExtensionsView from './views/ExtensionsView.vue'
import SettingsView from './views/SettingsView.vue'
import { state, deployEventRun, finishDeployRun } from './store'
import { useProjects } from './composables/useProjects'
import { toPlain } from './utils/ipc'
import { saveUiPrefs, getTerminalFontRevision, restoreTerminalFontPrefs, getThemeRevision, restoreThemePrefs } from './utils/ui-prefs'
import { shortPath } from './utils/path'
import { ITALENT_URL, ITALENT_LABEL } from './italent-url'

const view = ref('dashboard')
const leaveView = ref(null)
function selectSidebarView(target) {
  if (target === 'leave' && view.value === target) leaveView.value?.checkAttendanceRange()
  view.value = target
}
const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : ''
const changelogVisible = ref(false)
const settingsSection = ref('ai')
const editorVisible = ref(false)
const editorSaving = ref(false)
const editingProject = ref(null)
const { loadProjects, selectProject, saveProject } = useProjects()

/** 首帧已绘制：连续两次 requestAnimationFrame 之后，浏览器已完成第一次绘制。
 *  窗口被遮挡/锁屏时 rAF 会被 Chromium 节流，因此加一个上限兜底，
 *  保证后台任务最多晚 1.5 秒启动（主进程侧还有 did-finish-load 兜底）。 */
function afterFirstPaint() {
  return Promise.race([
    new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ])
}

/** 首次用户操作后才启用侧栏动画，恢复磁盘偏好不播放过渡。 */
const sidebarAnimatable = ref(false)
/** 用户是否已手动开合过侧栏：用于压过迟到的偏好读取（见 restoreSidebarPref） */
let sidebarTouched = false

/**
 * 后台可用性。Tauri 版全部数据都经随包 Node 后台（IPC 桥只转发），
 * 后台进程被杀软拦下、崩溃或被外部结束时，界面不会报错、只是每个操作都没反应——
 * 这里主动探测并给出可读提示，同时让用户能重试或直接关闭应用。
 */
const backendDown = ref(false)
const backendRetrying = ref(false)

async function probeBackend(retries = 3) {
  for (let i = 0; i <= retries; i += 1) {
    try {
      await window.gitReport.uiPrefsLoad()
      backendDown.value = false
      return true
    } catch {
      // 冷启动时后台可能仍在拉起，退避重试后再判定
      await new Promise((resolve) => setTimeout(resolve, 1200))
    }
  }
  backendDown.value = true
  return false
}

async function retryBackend() {
  backendRetrying.value = true
  try { await probeBackend(1) } finally { backendRetrying.value = false }
}

/** 后台已停时不能走 IPC 关窗（同一条链路已断），直接调窗口 API */
async function closeApp() {
  if (!window.__TAURI_INTERNALS__) {
    await window.gitReport.winClose?.()
    return
  }
  const { getCurrentWindow } = await import('@tauri-apps/api/window')
  await getCurrentWindow().close()
}

/** 侧栏收起状态（外观偏好）：按上次退出时的状态恢复。
 *  恢复过程本身不加动画（见 sidebarAnimatable），避免每次启动都看到侧栏滑一次 */
async function restoreSidebarPref() {
  const fontRevision = getTerminalFontRevision()
  const themeRevision = getThemeRevision()
  let saved = null
  try {
    saved = await window.gitReport.uiPrefsLoad?.()
  } catch { /* 主进程未就绪：保持默认展开 */ }
  // 主进程繁忙时这个回包可能晚于用户点击：用户已经点过就以用户为准，
  // 否则会把刚切换的状态倒回磁盘上的旧值（侧栏自己弹回去）
  if (!sidebarTouched) state.ui.sidebarCollapsed = saved?.sidebarCollapsed === true
  restoreTerminalFontPrefs(saved, fontRevision)
  if (saved) restoreThemePrefs(saved, themeRevision)
}

/** 侧栏收起/展开：外观偏好即时生效并落盘，下次启动按收起状态恢复 */
function toggleSidebar() {
  sidebarTouched = true
  sidebarAnimatable.value = true
  state.ui.sidebarCollapsed = !state.ui.sidebarCollapsed
  // 落盘失败不阻断交互（下次启动回落到展开态），仅记录，不打扰用户
  saveUiPrefs()?.catch((error) => console.error('侧栏偏好保存失败', error))
}

/** 将页面导航意图集中映射；活动源列表复用设置页的 Git 活动分区。 */
function navigate(target) {
  state.deploy.pendingTarget = null
  if (target && typeof target === 'object') {
    const project = state.projects.items.find(row => row.id === target.projectId)
    if (!project) return
    selectProject(project.id)
    if (target.target === 'deploy' && target.targetId) {
      state.deploy.pendingTarget = { projectId: project.id, targetId: target.targetId }
    }
    if (target.target === 'terminal') {
      if (!project.localPath) return
      state.terminal.pendingFocusProjectId = project.id
    }
    if (target.target === 'knowledge') {
      const knowledge = useKnowledge()
      knowledge.workspace.projectId = project.id
      knowledge.workspace.view = 'all'
      knowledge.workspace.selectedId = ''
      knowledge.workspace.query = ''
      knowledge.workspace.type = ''
    }
    target = target.target
  }
  if (target === 'settings') settingsSection.value = 'ai'
  if (target === 'activity-sources') {
    settingsSection.value = 'git'
    view.value = 'settings'
    return
  }
  if (target === 'fill-settings') {
    settingsSection.value = 'fill'
    view.value = 'settings'
    return
  }
  view.value = target
}

function openProjectEditor(project = null) {
  editingProject.value = project ? JSON.parse(JSON.stringify(project)) : null
  editorVisible.value = true
}

/** 全屏只属于 Harness 视图：任何原因切走后立即恢复应用外壳（侧栏被隐藏时用户无法自行切走） */
watch(view, (next) => {
  if (next !== 'harness' && state.ui.fullscreen) window.gitReport.winSetFullScreen(false).catch(() => {})
})

async function saveEditorProject(project) {
  editorSaving.value = true
  try {
    await saveProject(project)
    editorVisible.value = false
    view.value = 'projects'
    ElMessage.success(project.id ? '项目已更新' : '项目已创建')
  } catch (error) {
    ElMessage.error(error?.message || '保存项目失败')
  } finally {
    editorSaving.value = false
  }
}

/** 关闭询问（主进程 close 拦截后广播触发）：默认按钮=最小化到托盘（不杀死程序），
 *  「退出程序」彻底关闭，右上角 × / ESC 取消保留窗口；勾选「记住」后按选择落盘不再询问 */
let closeAsking = false
function showCloseAsk() {
  if (closeAsking) return // 主进程已防重入，渲染层再兜一层
  closeAsking = true
  const remember = ref(false)
  ElMessageBox.confirm(
    // message 用渲染函数：ElCheckbox 的勾选状态（remember ref）变化时弹窗内容同步重渲染
    () => h('div', { class: 'close-ask' }, [
      h('p', { class: 'close-ask-text' },
        '最小化后程序会继续在后台运行（包括内置 Harness 服务），可随时从系统托盘图标重新打开窗口或彻底退出。'),
      h(ElCheckbox, {
        modelValue: remember.value,
        'onUpdate:modelValue': (v) => { remember.value = v },
      }, () => '记住我的选择，下次不再询问'),
    ]),
    '关闭「Personnel PLM」',
    {
      type: 'warning',
      confirmButtonText: '最小化到托盘',
      cancelButtonText: '退出程序',
      distinguishCancelAndClose: true, // 「退出程序」按钮=cancel，×/ESC=close（取消）
      closeOnClickModal: false,
      autofocus: true, // 焦点落在「最小化到托盘」，回车即默认动作
    },
  ).then(() => window.gitReport.winCloseConfirm?.({ action: 'minimize', remember: remember.value }))
    .catch((act) => {
      // cancel=退出程序；close（×/ESC）= 取消，窗口保留。
      // ×/ESC 也必须回传：主进程有 8s 兜底（渲染层无响应时按默认语义最小化），
      // 不回传就清不掉它，会变成「点了取消、窗口 8s 后仍被收进托盘」
      if (act === 'cancel') window.gitReport.winCloseConfirm?.({ action: 'quit', remember: remember.value })
      else window.gitReport.winCloseConfirm?.({ action: 'cancel' })
    })
    .finally(() => { closeAsking = false })
}

onMounted(async () => {
  // 外壳已进文档：此后各视图投递页头到顶栏插槽才能找到目标（初始视图挂载时还在文档外）
  state.ui.shellMounted = true
  // 发布事件在读取启动配置前接线，保留首个任务的实时状态。
  window.gitReport.onDeployStatus((status) => {
    const run = deployEventRun(status)
    if (run) Object.assign(run, { queued: status.queued, startedAt: status.startedAt, targetName: status.targetName })
  })
  window.gitReport.onDeployLog((log) => {
    const run = deployEventRun(log)
    if (!run) return
    run.logs.push({ ts: log.ts, level: log.level, text: log.text })
    if (run.logs.length > 2000) run.logs.splice(0, run.logs.length - 2000)
  })
  window.gitReport.onDeployStage((stage) => {
    const run = deployEventRun(stage)
    if (run) run.stages[stage.stage] = { status: stage.status, durationMs: stage.durationMs || 0 }
  })
  window.gitReport.onDeployProgress((progress) => {
    const run = deployEventRun(progress)
    if (!run) return
    if (progress.kind === 'package') run.packageCount = progress.count || 0
    if (progress.kind === 'upload') run.uploadPercent = progress.percent || 0
    if (progress.kind === 'datasync') run.datasyncPercent = progress.percent || 0
  })
  window.gitReport.onDeployDone((event) => {
    finishDeployRun(deployEventRun(event), event.record)
    if (event.record?.historyError) ElMessage.warning({ message: event.record.historyError, duration: 8000 })
  })

  // 预建隐藏的北森窗口：后台企微捕获登录的种子可直接注入，用户无感知。
  if (typeof window.__TAURI_INTERNALS__ !== 'undefined') {
    import('@tauri-apps/api/webviewWindow').then(async ({ WebviewWindow, getAllWebviewWindows }) => {
      try {
        if (!(await getAllWebviewWindows()).some((item) => item.label === ITALENT_LABEL)) {
          const view = new WebviewWindow(ITALENT_LABEL, { url: ITALENT_URL, title: '北森 · 一键请假', width: 1180, height: 800, center: true, visible: false })
          view.once('tauri://error', () => { /* 预建失败由「连接北森」兜底重建 */ })
        }
      } catch { /* 预建失败不影响主流程 */ }
    }).catch(() => {})
  }
  // 沉浸全屏：窗口全屏状态由主进程维护，渲染层只跟随（F11/Esc 等外部改变同样同步）
  window.gitReport.onWinFullscreen((value) => { state.ui.fullscreen = !!value })
  try { state.ui.fullscreen = !!(await window.gitReport.winIsFullScreen()) } catch { /* 主进程未就绪 */ }
  // 关闭询问：主进程 close 拦截后广播，这里弹与项目 UI 一致的询问框，结果回传执行
  window.gitReport.onWinAskClose?.(showCloseAsk)

  // 后台存活：起不来或被结束时给出可读提示（不阻塞首屏，探测结果出来才盖浮层）
  if (window.__TAURI_INTERNALS__) {
    import('@tauri-apps/api/event')
      .then(({ listen }) => listen('backend-exit', () => { backendDown.value = true }))
      .catch(() => { /* 环境不支持时只靠下面的探测 */ })
  }
  probeBackend()

  // 侧栏偏好不阻塞启动（与项目加载无关），独立恢复
  restoreSidebarPref()

  // 内置 Harness 更新：状态与安装进度由主进程广播（安装可达分钟级）；
  // 首次发现某个新版本时（notify）提示一次，点提示直接进 Harness 页更新
  window.gitReport.onHarnessUpdate?.((payload) => {
    if (!payload || typeof payload !== 'object') return
    Object.assign(state.harnessUpdate, payload)
    if (payload.notify && payload.latest) {
      ElNotification({
        title: `DeepSeek Harness 有新版本 ${payload.latest}`,
        message: `当前 ${payload.current}，点此进入 Harness 页更新`,
        type: 'info',
        duration: 10000,
        onClick: () => { view.value = 'harness' },
      })
    }
  })
  window.gitReport.harnessUpdateStatus?.()
    .then((status) => { if (status && typeof status === 'object') Object.assign(state.harnessUpdate, status) })
    .catch(() => { /* 主进程尚未就绪 */ })

  await loadProjects()
  try {
    const cfg = await window.gitReport.configLoad()
    if (cfg) {
      let migrated = false
      // 兼容旧版单身份配置。
      if (cfg.myIdentity && (cfg.myIdentity.name || cfg.myIdentity.email) && (!cfg.identities || !cfg.identities.length)) {
        cfg.identities = [cfg.myIdentity]
        migrated = true
      }
      if (!cfg.identities || !cfg.identities.length) {
        const identity = await window.gitReport.getIdentity()
        if (identity.name || identity.email) { cfg.identities = [identity]; migrated = true }
      }
      delete cfg.myIdentity
      if (!Array.isArray(cfg.identities)) cfg.identities = []
      // 仅迁移实际改动了配置时才写盘：每次启动都整份重写属无谓 I/O
      if (migrated) await window.gitReport.configSave(toPlain(cfg))
      state.config = { ...state.config, ...cfg }
    }

    // ─── Git 扫描全局接线：预热与手动扫描的事件都实时反映到工作台 ───
    const pathKey = (p) => String(p || '').replace(/\\/g, '/').toLowerCase()
    /** 用权威仓库路径列表同步发现列表（保留已加载的 info，避免详情重复请求）。
     *  空数组同样生效：根目录被删掉后列表要跟着收缩，否则报告/填报仍会查询已移除的仓库 */
    const syncDiscoveredRepos = (paths) => {
      if (!Array.isArray(paths)) return
      const known = new Map(state.discoveredRepos.map((row) => [pathKey(row.path), row]))
      state.discoveredRepos = paths.map((path) => known.get(pathKey(path)) || { path, shortName: shortPath(path), info: null })
    }
    window.gitReport.onScanProgress((progress) => {
      state.report.scanProgress = progress
      state.scan.scanning = true
      if (progress && progress.scanned) state.scan.scanned = progress.scanned
    })
    window.gitReport.onScanRepoFound((repoPath) => {
      // 发现即入列（按路径去重；设置页手动扫描同样监听，两边互不重复）
      if (!repoPath || state.discoveredRepos.some((repo) => pathKey(repo.path) === pathKey(repoPath))) return
      state.discoveredRepos.push({ path: repoPath, shortName: shortPath(repoPath), info: null })
    })
    window.gitReport.onScanDone(() => {
      state.scan.scanning = false
    })
    let warmupActive = false
    window.gitReport.onCollectProgress((progress) => {
      state.report.collectProgress = progress
      // 仅启动预热的收集才计入工作台进度（报告页生成报告的收集不属于预热）
      if (warmupActive && progress && progress.total) {
        state.scan.collecting = true
        state.scan.collectDone = progress.done || 0
        state.scan.collectTotal = progress.total
      }
    })
    warmupActive = true
    // 预热（仓库扫描 + 今日提交预收集）推迟到首帧绘制之后再发起：扫描与「每个仓库一个
    // git 子进程」都会占用主进程（Windows 建进程是同步阻塞调用线程的），在首帧前发起会
    // 拖慢「打开 → 主页可见」。首帧就绪后先通知主进程启动后台任务，再取快照与预热结果。
    await afterFirstPaint()
    window.gitReport.appUiReady?.()
    // 预热早于本组件挂载启动时，接线前广播的发现事件已丢失：先用快照补齐，
    // 否则收集期间的「Git 活动源」数量会小于「正在加载今日活动 x/y」的总数
    window.gitReport.reposSnapshot().then(syncDiscoveredRepos).catch(() => {})
    window.gitReport.warmup().then((repos) => {
      warmupActive = false
      state.scan.collecting = false
      // 预热结果为权威列表：按路径合并（保留已有项的 info，补齐事件流可能漏掉的）
      syncDiscoveredRepos(repos)
      // 权威标记放列表替换之后：工作台据此发起今日提交收集，读到的必是完整列表
      state.scan.warmupDone = true
    }).catch(() => {
      warmupActive = false
      state.scan.collecting = false
      // 失败同样放行：不让工作台的「今日提交」永远等在加载态
      state.scan.warmupDone = true
    })
  } catch (error) {
    console.error('初始化应用失败', error)
  }
})
</script>
