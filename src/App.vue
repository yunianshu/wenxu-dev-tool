<template>
  <div
    class="app-shell"
    :class="{
      'is-immersive': state.ui.fullscreen,
      'is-sidebar-collapsed': state.ui.sidebarCollapsed,
      'is-sidebar-animatable': sidebarAnimatable,
    }"
  >
    <AppTitlebar v-if="!state.ui.fullscreen">
      <span v-if="backendDown" class="statusbar-error">后台连接中断</span>
      <span v-else-if="state.scan.scanning || state.scan.collecting">正在同步 Git 活动…</span>
      <button v-if="updateHasBadge" type="button" class="statusbar-update-badge" :class="{ ready: updateState.phase === 'ready' }"
        :title="updateState.phase === 'ready' ? '更新包已就绪，点击重启安装' : '查看新版本'" @click="updateCtl.openDialog()">
        <i aria-hidden="true" />{{ updateBadgeText }}
      </button>
    </AppTitlebar>
    <AppSidebar
      v-if="!state.ui.fullscreen"
      :model-value="view"
      @update:model-value="navigate"
      :collapsed="state.ui.sidebarCollapsed"
      @toggle-collapse="toggleSidebar"
    >
      <button type="button" class="statusbar-version" title="查看版本更新日志" aria-haspopup="dialog"
        :aria-label="`v${appVersion}，查看版本更新日志`" @click="changelogVisible = true">
        <el-icon v-if="state.ui.sidebarCollapsed"><InfoFilled /></el-icon>
        <template v-else>v{{ appVersion }}</template>
      </button>
    </AppSidebar>
    <section class="shell-main">
      <!-- 各页面通过 Teleport 将页头投递到顶栏 -->
      <header v-if="!state.ui.fullscreen && view && view !== 'plugins'" class="app-topbar">
        <div id="app-topbar-slot" class="topbar-slot" />
      </header>
      <main class="content-area" :class="{ 'content-area--flush': view === 'terminal', 'content-area--terminal': view === 'terminal' }">
        <transition name="view-fade" mode="out-in">
          <PluginCenterView v-if="view === 'plugins'" key="plugins" />
          <SettingsView v-else-if="view === 'settings'" key="settings" :initial-section="settingsSection" @navigate="navigate" @open-wizard="setupWizardVisible = true" />
          <component v-else-if="hasPlugin(view)" :is="pluginViews[view]" :key="view" ref="pluginView" v-on="pluginEvents[view] || {}" />
        </transition>
      </main>
      <!-- 后台不可用：所有数据操作都无法执行，必须给出可读原因与重试/退出入口，
           否则界面只是「点了没反应」，连窗口都可能关不掉 -->
      <div v-if="backendDown" class="backend-down">
        <div class="backend-down-card">
          <h3 class="backend-down-title">后台服务未运行</h3>
          <p class="backend-down-text">项目、填报、部署与终端都依赖本机后台进程，当前操作无法执行。</p>
          <p class="backend-down-text">请关闭应用后重新打开；若反复出现，检查杀毒软件是否拦截了应用目录下的 node.exe。</p>
          <div class="backend-down-actions">
            <el-button type="primary" :loading="backendRetrying" @click="retryBackend">重试连接</el-button>
            <el-button @click="closeApp">关闭应用</el-button>
          </div>
        </div>
      </div>
    </section>

    <ChangelogDialog v-model="changelogVisible" />
    <UpdateDialog />
    <SetupWizardDialog v-model="setupWizardVisible" @navigate="navigate" />
    <ProjectEditor v-model:visible="editorVisible" :project="editingProject" :saving="editorSaving" @saved="saveEditorProject" />
  </div>
</template>

<script setup>
import { defineAsyncComponent, ref, h, nextTick, onMounted, onBeforeUnmount, watch } from 'vue'
import { ElMessage, ElMessageBox, ElCheckbox } from 'element-plus'
import AppSidebar from './components/AppSidebar.vue'
import ChangelogDialog from './components/ChangelogDialog.vue'
import UpdateDialog from './components/UpdateDialog.vue'
import SetupWizardDialog from './components/SetupWizardDialog.vue'
import AppTitlebar from './components/AppTitlebar.vue'
import ProjectEditor from './components/ProjectEditor.vue'
import PluginCenterView from './views/PluginCenterView.vue'
import { plugins, resolveWorkspace } from './utils/workspace'
import { state, hasPlugin, hasSetting, deployEventRun, finishDeployRun } from './store'
import { useProjects } from './composables/useProjects'
import { toPlain } from './utils/ipc'
import { saveUiPrefs, getTerminalFontRevision, restoreTerminalFontPrefs, getThemeRevision, restoreThemePrefs } from './utils/ui-prefs'
import { shortPath } from './utils/path'
import { ITALENT_URL, ITALENT_LABEL } from './italent-url'
import { useAppUpdate } from './composables/useAppUpdate'

const SettingsView = defineAsyncComponent(() => import('./views/SettingsView.vue'))
const pluginViews = Object.fromEntries(plugins.map(item => [item.id, defineAsyncComponent(item.load)]))
const pluginEvents = {
  projects: { navigate, createProject: () => openProjectEditor(), editProject: openProjectEditor },
  fillreport: { navigate },
  deploy: { navigate },
}
const view = ref('')
const pluginView = ref(null)
const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : ''
const changelogVisible = ref(false)
const setupWizardVisible = ref(false)
const settingsSection = ref('ui')
const editorVisible = ref(false)
const updateCtl = useAppUpdate({ shouldSuppressDialog: () => setupWizardVisible.value || editorVisible.value })
const { state: updateState, hasBadge: updateHasBadge, badgeText: updateBadgeText } = updateCtl
onBeforeUnmount(() => updateCtl.cleanup())
const editorSaving = ref(false)
const editingProject = ref(null)
const { loadProjects, selectProject, saveProject } = useProjects()

// 首次升级依据项目列表确定默认插件。已做选择的员工仅在需要项目数据时读取。
const needsProjects = () => !state.ui.workspace || ['projects', 'terminal', 'deploy', 'fillreport'].some(hasPlugin)
watch(needsProjects, needed => {
  if (needed && view.value) loadProjects()
})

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
      const prefs = await window.gitReport.uiPrefsLoad()
      backendDown.value = false
      return prefs || {}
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
  try {
    if (await probeBackend(1) && !view.value) window.location.reload()
  } finally { backendRetrying.value = false }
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
async function restoreUiPrefs() {
  const fontRevision = getTerminalFontRevision()
  const themeRevision = getThemeRevision()
  const saved = await probeBackend()
  if (!saved) return null
  // 主进程繁忙时这个回包可能晚于用户点击：用户已经点过就以用户为准，
  // 否则会把刚切换的状态倒回磁盘上的旧值（侧栏自己弹回去）
  if (!sidebarTouched) state.ui.sidebarCollapsed = saved?.sidebarCollapsed === true
  restoreTerminalFontPrefs(saved, fontRevision)
  restoreThemePrefs(saved, themeRevision)
  state.ui.lastProjectId = saved?.lastProjectId || ''
  return saved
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
  if (target === 'leave' && view.value === target) pluginView.value?.checkAttendanceRange?.()
  const id = typeof target === 'string' ? target : target?.target
  const sections = { settings: 'ui', 'settings-ai': 'ai', 'settings-identity': 'identity', 'activity-sources': 'git', 'fill-settings': 'fill' }
  if (Object.hasOwn(sections, id)) {
    settingsSection.value = sections[id]
    view.value = 'settings'
    return
  }
  if (id !== 'plugins' && !hasPlugin(id)) {
    view.value = 'plugins'
    return
  }
  state.deploy.pendingTarget = null
  if (target?.projectId) {
    const project = state.projects.items.find(row => row.id === target.projectId)
    if (!project) return
    selectProject(project.id)
    if (id === 'deploy' && target.targetId) {
      state.deploy.pendingTarget = { projectId: project.id, targetId: target.targetId }
    }
  }
  view.value = id
}

function openProjectEditor(project = null) {
  editingProject.value = project ? JSON.parse(JSON.stringify(project)) : null
  editorVisible.value = true
}

watch(() => state.ui.workspace, () => {
  // 移除写盘期间用户可能已经进入该页。
  if (view.value && !['plugins', 'settings'].includes(view.value) && !hasPlugin(view.value)) view.value = 'plugins'
})

/** 切走全屏页面时恢复应用外壳 */
watch(view, () => {
  if (state.ui.fullscreen) window.gitReport.winSetFullScreen(false).catch(() => {})
})

async function saveEditorProject(project) {
  editorSaving.value = true
  try {
    await saveProject(project)
    editorVisible.value = false
    navigate('projects')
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
        '最小化后程序会继续在后台运行，可随时从系统托盘图标重新打开窗口或彻底退出。'),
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
  updateCtl.init()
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

  // 先恢复整份偏好，避免项目选中写回时抹掉员工的插件选择。
  const saved = await restoreUiPrefs()
  if (!saved) return
  if (saved.workspace) state.ui.workspace = resolveWorkspace(saved.workspace)
  if (needsProjects()) await loadProjects()
  state.ui.workspace ??= resolveWorkspace(null, state.projects.items.length > 0)
  try {
    const cfg = await window.gitReport.configLoad()
    if (cfg) {
      let migrated = false
      // 兼容旧版单身份配置。
      if (cfg.myIdentity && (cfg.myIdentity.name || cfg.myIdentity.email) && (!cfg.identities || !cfg.identities.length)) {
        cfg.identities = [cfg.myIdentity]
        migrated = true
      }
      if (hasSetting('git') && !cfg.identities?.length) {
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
    watch(() => hasPlugin('leave') || hasPlugin('fillreport'), async needed => {
      // 填报按项目分配也会读取北森首打卡。
      if (!needed || !window.__TAURI_INTERNALS__) return
      try {
        const { WebviewWindow, getAllWebviewWindows } = await import('@tauri-apps/api/webviewWindow')
        if (!(await getAllWebviewWindows()).some(item => item.label === ITALENT_LABEL)) {
          const win = new WebviewWindow(ITALENT_LABEL, { url: ITALENT_URL, title: '北森 · 一键请假', width: 1180, height: 800, center: true, visible: false })
          win.once('tauri://error', () => { /* 连接北森时可重建 */ })
        }
      } catch { /* 预建失败不影响主流程 */ }
    }, { immediate: true })
    const needsGit = () => hasPlugin('projects') || (hasSetting('git') && ['fillreport', 'settings'].includes(view.value))
    watch(needsGit, async needed => {
      if (!needed || warmupActive || state.scan.warmupDone) return
      await afterFirstPaint()
      if (!needsGit() || warmupActive || state.scan.warmupDone) return
      warmupActive = true
      window.gitReport.appUiReady?.()
      window.gitReport.reposSnapshot().then(syncDiscoveredRepos).catch(() => {})
      try {
        syncDiscoveredRepos(await window.gitReport.warmup())
      } catch { /* 仍允许手动扫描 */ }
      finally {
        warmupActive = false
        state.scan.collecting = false
        state.scan.warmupDone = true
      }
    }, { immediate: true })
  } catch (error) {
    console.error('初始化应用失败', error)
  } finally {
    view.value = state.ui.workspace.start
  }
})
</script>
