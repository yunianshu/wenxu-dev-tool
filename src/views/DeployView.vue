<template>
  <div class="deploy-page">
    <!-- 页头上提到应用顶栏；部署目标就是项目，所以把项目下拉挂在标题旁
         （读作「部署 · 自测项目 1」），既显示当前部署哪个项目也保留了切换入口 -->
    <Teleport v-if="topbarReady" to="#app-topbar-slot">
      <div class="topbar-page">
        <div class="topbar-title-group">
          <h1 class="topbar-page-title">部署</h1>
          <TopbarProjectSelect show-deploy-status />
        </div>
        <div class="header-actions">
          <el-button v-if="currentProject" :disabled="projectBusy" @click="aiOpen = true"><el-icon><MagicStick /></el-icon>AI 部署助手</el-button>
          <el-button @click="serverManagerOpen = true"><el-icon><Coin /></el-icon>服务器管理</el-button>
          <el-button v-if="currentProject" :disabled="projectBusy" @click="configOpen = true"><el-icon><Setting /></el-icon>部署设置</el-button>
          <el-button v-if="currentProject && state.deploy.projects.length > 1" @click="addPublishOpen = true">增加发布</el-button>
        </div>
      </div>
    </Teleport>
    <ServerManagerDialog v-model="serverManagerOpen" :servers="servers" :busy="deployBusy" @changed="onServersChanged" />
    <DeployAddPublish
      v-model="addPublishOpen"
      :current-project-id="form.id"
      :current-target-id="activeTargetId"
      :current-dirty="dirty"
    />
    <DeployEnvSyncDialog
      v-model="envSyncOpen"
      :form="form"
      :active-target-id="activeTargetId"
      @done="onPromoted"
    />

    <DeployActiveReleases />

    <EmptyState
      v-if="!currentProject" icon="Promotion" title="还没有部署项目"
      :description="hasPlugin('projects') ? '请在「项目」中新建项目' : '请先到插件中心添加「项目」'"
    />

    <template v-else>
    <!-- 当前部署目标与连接状态 -->
    <section class="deploy-target-bar">
      <div class="bar">
        <span class="bar-label">{{ quickMode ? '极简配置' : (form.deployMode === 'auto' ? '自动发布' : '部署环境') }}</span>
        <!-- 多环境项目在任何配置方式下都要能看到并切换当前环境：下面的服务器下拉框改的就是当前环境，
             极简配置下想发到另一台服务器时只能改当前环境的服务器（项目地址不会跟着变，环境就此错位） -->
        <el-select
          v-if="multiEnv || (form.deployMode !== 'auto' && !quickMode)"
          v-model="activeTargetId"
          placeholder="选择环境"
          class="environment-select"
          :disabled="projectBusy"
        >
          <el-option v-for="target in form.targets" :key="target.id" :value="target.id" :label="target.name || '未命名环境'" />
        </el-select>
        <el-select :model-value="activeTarget?.serverId || ''" placeholder="选择部署服务器" class="server-select" :disabled="projectBusy || dirty" @change="selectDeploymentServer">
          <el-option v-for="server in servers" :key="server.id" :value="server.id" :label="`${server.name} · ${server.host}`" />
        </el-select>
        <span class="target-host mono">{{ activeTarget?.server?.host || '未配置主机' }} → {{ activeTarget?.remotePath || '未配置部署目录' }}</span>
        <div class="spacer" />
        <el-tag v-if="dirty" type="warning" effect="plain" size="small">有未保存修改</el-tag>
        <el-tag v-else-if="activeTarget?.server?.host" type="info" effect="plain" size="small">发布时自动检查</el-tag>
        <el-tag v-else type="info" effect="plain" size="small">需要配置</el-tag>
        <el-button text :loading="testing" :disabled="!form.id || dirty" @click="testConnection"><el-icon><Link /></el-icon>测试连接</el-button>
      </div>
      <el-alert v-if="connResult" :type="connResult.ok ? 'success' : 'error'" :closable="true" class="conn-alert" @close="connResult = null">
        <template #title>
          <span v-if="connResult.ok">
            连接成功 · {{ connResult.os || '未知系统' }} · Docker: {{ connResult.docker || '未安装' }} ·
            Compose: {{ connResult.compose || '未安装' }} · unzip: {{ connResult.unzip || '未安装' }} ·
            tar: {{ connResult.tar || '未安装' }} · java: {{ connResult.java || '未安装' }} ·
            根分区已用 {{ connResult.disk || '未知' }}
          </span>
          <span v-else>连接失败：{{ connResult.error }}</span>
        </template>
      </el-alert>
    </section>

    <el-alert v-if="form.deployMode === 'auto' && !quickMode" class="auto-deploy-hint" title="自动发布将检查服务器环境并构建上线；安装目录、端口和数据按项目隔离。" type="info" :closable="false" />

    <DeployConfigDrawer
      ref="configDrawerRef"
      v-model="configOpen"
      v-model:active-target-id="activeTargetId"
      :form="form"
      :detected="detected"
      :projects="state.deploy.projects"
      :servers="servers"
      :busy="projectBusy"
      @save="saveProject"
      @copy-config="onCopyConfig"
      @reset-conn="connResult = null"
    />

    <DeployAiAssistant
      v-model="aiOpen"
      :form="form"
      :active-target-id="activeTargetId"
      @applied="onPlanApplied"
    />

      <div class="deploy-main-column">
        <DeployRunPanel
          ref="runPanelRef"
          :form="form"
          :active-target="activeTarget"
          :active-target-id="activeTargetId"
          :publish-version="publishVersion"
          :dirty="dirty"
          @history-changed="reloadHistory"
          @set-version="onNewVersion"
          @promote="envSyncOpen = true"
        />
        <DeployHistoryTable
          ref="historyRef"
          :project-id="form.id"
          :target-id="activeTarget?.id || ''"
          :target-name="activeTarget?.name || ''"
          @rollback="onHistoryRollback"
          @cleared="runPanelRef?.clearHistoryVersions()"
        />
      </div>
    </template>
  </div>
</template>

<script setup>
import { reactive, ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { state, hasPlugin, deployRunFor, setDeployOnlineVersion } from '../store'
import { useTopbarReady } from '../composables/useTopbarReady'
import { useProjects } from '../composables/useProjects'
import EmptyState from '../components/EmptyState.vue'
import TopbarProjectSelect from '../components/TopbarProjectSelect.vue'
import DeployConfigDrawer from '../components/deploy/DeployConfigDrawer.vue'
import DeployAiAssistant from '../components/deploy/DeployAiAssistant.vue'
import DeployAddPublish from '../components/deploy/DeployAddPublish.vue'
import DeployEnvSyncDialog from '../components/deploy/DeployEnvSyncDialog.vue'
import DeployActiveReleases from '../components/deploy/DeployActiveReleases.vue'
import DeployRunPanel from '../components/deploy/DeployRunPanel.vue'
import DeployHistoryTable from '../components/deploy/DeployHistoryTable.vue'
import ServerManagerDialog from '../components/deploy/ServerManagerDialog.vue'
import { emptyTarget, emptyProject, fmtDur, preferredDeployTarget, refreshTargetServer } from '../components/deploy/deploy-form'

defineEmits(['navigate'])
const { currentProject, loadProjects: loadSharedProjects, selectProject } = useProjects()
const topbarReady = useTopbarReady()

const form = reactive(emptyProject())
const addPublishOpen = ref(false)
const envSyncOpen = ref(false)
const configOpen = ref(false)
const serverManagerOpen = ref(false)
const servers = ref([])
const aiOpen = ref(false)
const configDrawerRef = ref(null)
const activeTargetId = ref('')
const detected = ref({ version: '', source: '' })
const loadedConfig = ref(null)
const testing = ref(false)
const connResult = ref(null)
const runPanelRef = ref(null)
const historyRef = ref(null)
let offDone = null
let detectTimer = null
let versionRequest = 0
let connectionRequest = 0
let disposed = false

/** 极简配置：派生配置由发布流程按项目生成 */
const quickMode = computed(() => form.configMode === 'quick')
/** 环境同步要求项目配两个以上环境，极简配置的项目也会有多环境 */
const multiEnv = computed(() => form.targets.length > 1)
const projectBusy = computed(() => deployRunFor(form.id).running)
const deployBusy = computed(() => [...state.deploy.runs.values()].some((run) => run.running))

/** 当前编辑的部署目标（响应式：切换目标后服务器/健康检查卡随之切换） */
const activeTarget = computed(() => {
  const t = form.targets.find((x) => x.id === activeTargetId.value)
  return t || form.targets[0] || null
})

/** 表单是否与已保存配置不一致（忽略脱敏表示，计入待保存凭据） */
const dirty = computed(() => {
  const saved = loadedConfig.value
  if (!form.id || saved?.id !== form.id) return false
  // 键序无关的稳定序列化：form 由 emptyProject() 展开、selectedRaw 由主进程 normalizeProject 产出，
  // 两者字段相同但键顺序可能不同，直接 JSON.stringify 会误判为脏
  const stable = (v) => {
    if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
    return JSON.stringify(v)
  }
  const norm = (o) => {
    const c = JSON.parse(JSON.stringify(o))
    for (const t of c.targets || []) {
      const s = t.server || {}
      for (const k of ['secret', 'passphrase', 'clearSecret', 'clearPassphrase', 'secretConfigured', 'secretMasked', 'secretNeedsReentry', 'passphraseConfigured', 'passphraseNeedsReentry']) delete s[k]
      // 数据同步导入凭据同规则排除：list() 脱敏后无 importSecret/clearImportSecret 键，
      // 而 fillForm 合并默认值会补回（''/false），不排除则加载后恒报脏、测试连接被禁用
      const ds = t.dataSync || {}
      for (const k of ['importSecret', 'clearImportSecret', 'importSecretConfigured', 'importSecretMasked', 'importSecretNeedsReentry']) delete ds[k]
    }
    return stable(c)
  }
  // 新凭据和清除标记都是待保存变更，不能在缓存草稿时遗漏。
  const hasPendingCredentials = form.targets.some((t) =>
    t.server?.clearSecret || t.server?.clearPassphrase || t.dataSync?.clearImportSecret
    || t.server?.secret || t.server?.passphrase || t.dataSync?.importSecret)
  return norm(form) !== norm(saved) || hasPendingCredentials
})

const publishVersion = computed(() => {
  if (form.version.strategy === 'manual' && form.version.manual) return form.version.manual
  return detected.value.version || ''
})

// ─── 数据加载 ───
async function loadProjects({ preserveDraft = false, pendingTarget } = {}) {
  const beforeReload = JSON.stringify(form)
  if (preserveDraft) rememberDraft()
  try {
    // 磁盘是唯一真源：复制配置、删除项目、保存都直接改 deploy-projects.json，
    // 这里必须重新拉取。曾因「state.projects.items 非空就跳过拉取」而复用改动前的缓存，
    // 表现为「复制项目配置后界面毫无变化」——环境列表与服务器卡片都停在旧数据上。
    await loadSharedProjects()
    servers.value = await window.gitReport.deployServersList()
    state.deploy.projects = state.projects.items
  } catch { state.deploy.projects = [] }
  if (disposed) return
  // 完成事件的读取期间用户可能又编辑了表单，不能只保留请求发起时的草稿。
  if (preserveDraft && JSON.stringify(form) !== beforeReload) rememberDraft()
  state.deploy.currentProjectId = state.projects.currentId
  const selected = state.deploy.projects.find((project) => project.id === state.deploy.currentProjectId)
  if (selected) {
    const requested = pendingTarget?.projectId === selected.id ? pendingTarget.targetId : ''
    fillForm(selected, selected.id === form.id ? activeTargetId.value : '', requested)
  }
}

/** preferredTargetId：填充后尽量停留的环境（保存/换版本等流程不得把用户悄悄切到环境 1） */
function fillForm(p, preferredTargetId = '', requestedTargetId = '') {
  const previousProjectId = form.id
  const base = emptyProject()
  const merged = { ...base, ...JSON.parse(JSON.stringify(p || {})) }
  merged.version = { ...base.version, ...(p && p.version || {}) }
  merged.deploy = { ...base.deploy, ...(p && p.deploy || {}) }
  merged.scriptMode = { ...base.scriptMode, ...(p && p.scriptMode || {}) }
  // 目标数组：至少一个；密钥输入框每次填充后清空（留空＝保持已保存的凭据）
  merged.targets = (p && Array.isArray(p.targets) && p.targets.length)
    ? p.targets.map((t) => {
        const et = emptyTarget()
        const server = { ...et.server, ...(t.server || {}) }
        server.secret = ''
        server.passphrase = ''
        server.clearSecret = false
        server.clearPassphrase = false
        const dataSync = { ...et.dataSync, ...(t.dataSync || {}) }
        dataSync.importSecret = ''
        dataSync.clearImportSecret = false
        // db 显式合并默认值：旧配置（数据库备份在项目级）或字段缺失时保证环境级结构完整，
        // 否则与主进程 normalizeProject 产出的键集不一致，dirty 会恒为真
        const db = { ...et.db, ...(t.db || {}) }
        return { ...et, ...t, server, health: { ...et.health, ...(t.health || {}) }, db, dataSync,
          openclaw: { ...et.openclaw, ...(t.openclaw || {}) } }
      })
    : base.targets
  Object.assign(form, merged)
  loadedConfig.value = p
  const draft = state.deploy.configDrafts[p?.id]
  if (draft) Object.assign(form, JSON.parse(JSON.stringify(draft.form)))
  if (draft) preferredTargetId = draft.targetId
  // 从发布详情进入时只覆盖本次选择。保留配置草稿及项目的默认环境。
  if (requestedTargetId) {
    if (form.targets.some(target => target.id === requestedTargetId)) preferredTargetId = requestedTargetId
    else ElMessage.warning('发布记录对应的环境已移除，请重新核对当前部署环境')
  }
  if (!draft || previousProjectId !== form.id) configDrawerRef.value?.rebaseline()
  activeTargetId.value = preferredDeployTarget(form, preferredTargetId).id
  detectVersion()
}

function reloadHistory() {
  historyRef.value?.reload()
}

function onHistoryRollback(version, targetId) {
  runPanelRef.value?.doRollback(version, targetId)
}

/** 环境同步结束：目标环境按项目重新生成过派生配置，重新拉取并回填，当前环境保持不变 */
async function onPromoted() {
  await loadProjects({ preserveDraft: true })
  reloadHistory()
}

function rememberDraft() {
  if (!form.id) return
  if (dirty.value) state.deploy.configDrafts[form.id] = { form: JSON.parse(JSON.stringify(form)), targetId: activeTargetId.value }
  else delete state.deploy.configDrafts[form.id]
}

function onSelectProject(id) {
  rememberDraft()
  addPublishOpen.value = false
  envSyncOpen.value = false
  configOpen.value = false
  aiOpen.value = false
  detected.value = { version: '', source: '' }
  const p = state.deploy.projects.find((x) => x.id === id)
  runPanelRef.value?.resetSelection()
  connResult.value = null
  if (p) fillForm(p)
  else { Object.assign(form, emptyProject()); activeTargetId.value = form.targets[0].id }
  // 发布历史由 DeployHistoryTable 自行 watch projectId 刷新（同步调用会读到旧 props）
}

function newProject() {
  state.deploy.currentProjectId = ''
  Object.assign(form, emptyProject())
  activeTargetId.value = form.targets[0].id
  detected.value = { version: '', source: '' }
  runPanelRef.value?.resetSelection()
  connResult.value = null
}

/** 复制服务器连接（含加密凭据），完成后选中新追加的第一个环境。 */
async function onCopyConfig(fromProjectId) {
  if (projectBusy.value) return ElMessage.warning('部署任务进行中，请完成后修改配置')
  // 复制前已存在的环境 id：复制后据此找出新追加的环境。
  // 不能用下标（prevTargetCount）判定——抽屉里可能有尚未保存的新增环境，下标会对不上
  const knownIds = new Set(form.targets.map((t) => t.id))
  try {
    const r = await window.gitReport.deployProjectsCopyConfig({ fromProjectId, toProjectId: form.id })
    if (!r || !r.ok) return ElMessage.error((r && r.error) || '复制失败')
    delete state.deploy.configDrafts[form.id]
    // 复制改的是磁盘：loadProjects 必须重新拉取列表并回填，否则界面停在复制前
    await loadProjects()
    const p = state.deploy.projects.find((x) => x.id === form.id)
    if (p) {
      fillForm(p)
      state.deploy.currentProjectId = form.id
      const firstNew = form.targets.find((t) => !knownIds.has(t.id))
      if (firstNew) activeTargetId.value = firstNew.id
    }
    connResult.value = null
    runPanelRef.value?.resetSelection()
    // 复制已落盘不可撤销：重置抽屉的取消快照，避免用户接着点「取消」把界面回滚成复制前
    configDrawerRef.value?.rebaseline()
    ElMessage.success(`已复制 ${r.copiedTargets} 个环境的部署配置`)
  } catch (e) {
    ElMessage.error(e.message || String(e))
  }
}

/** AI 部署助手把方案写回磁盘后：重新拉取并回填表单，当前环境保持不变 */
async function onPlanApplied() {
  delete state.deploy.configDrafts[form.id]
  await loadProjects()
  const p = state.deploy.projects.find((x) => x.id === form.id)
  if (p) fillForm(p, activeTargetId.value)
  connResult.value = null
  runPanelRef.value?.resetSelection()
}

async function saveProject(successMsg = '配置已保存') {
  if (projectBusy.value) { ElMessage.warning('部署任务进行中，请完成后保存配置'); return false }
  if (!form.name) { ElMessage.warning('请填写项目名称'); return false }
  const payload = JSON.parse(JSON.stringify(form))
  const oldTargets = loadedConfig.value?.targets || []
  const oldDefaultTargetId = loadedConfig.value?.defaultTargetId || ''
  if (!payload.targets.length) payload.targets = [emptyTarget()]
  // 部署目录留空时按目标随名称自动建议，用户仍可随时修改
  for (const t of payload.targets) {
    if ((form.deployMode !== 'auto' || quickMode.value) && !t.remotePath && form.name) t.remotePath = `/opt/apps/${form.name}-${form.id.slice(-6)}`
  }
  const r = await window.gitReport.deployProjectsSave(payload)
  if (r && r.ok) {
    for (const target of payload.targets) {
      const old = oldTargets.find((item) => item.id === target.id)
      if (old && (old.serverId !== target.serverId || old.remotePath !== target.remotePath)) {
        setDeployOnlineVersion(payload.id, target.id, '')
      }
    }
    delete state.deploy.configDrafts[payload.id]
    ElMessage.success(successMsg)
    await loadSharedProjects()
    await loadProjects()
    selectProject(r.id) // 保存后切到该项目，并同步写回「上次选中」偏好
    const p = state.deploy.projects.find((x) => x.id === r.id)
    if (p) {
      fillForm(p, p.defaultTargetId === oldDefaultTargetId ? activeTargetId.value : '')
    }
    configOpen.value = false
    return true
  }
  ElMessage.error(r?.error || '保存失败')
  return false
}

async function selectDeploymentServer(serverId) {
  const server = servers.value.find((s) => s.id === serverId)
  if (!server || !activeTarget.value) return
  const target = activeTarget.value
  // 极简配置的部署目录由用户填写，不随服务器切换清空；自动发布模式才收回自动分配
  if (target.serverId !== serverId && form.deployMode === 'auto' && !quickMode.value) { target.remotePath = ''; delete target.autoSudo; delete target.autoHealth; delete target.autoDb }
  target.serverId = serverId
  target.server = { ...server }; delete target.server.projects
  if (form.deployMode === 'auto' && !quickMode.value) { target.name = '正式环境'; form.productionTargetId = target.id }
  connResult.value = null
  await saveProject('已选择服务器，可以一键发布')
}

async function onServersChanged() {
  // 只刷新共享连接，保留部署抽屉中尚未保存的项目路径等编辑。
  servers.value = await window.gitReport.deployServersList()
  await loadSharedProjects()
  state.deploy.projects = state.projects.items
  loadedConfig.value = state.deploy.projects.find((p) => p.id === form.id) || null
  for (const target of form.targets) {
    const server = servers.value.find((s) => s.id === target.serverId)
    if (server) refreshTargetServer(target, server, form.deployMode === 'auto' && !quickMode.value)
  }
  configDrawerRef.value?.refreshServerSnapshot(servers.value)
  connResult.value = null
}

/** 发布卡「新版本」（spec R7）：切手动版本并保存，发布按钮立即生效 */
async function onNewVersion(version) {
  if (projectBusy.value) { ElMessage.warning('部署任务进行中，请完成后修改版本'); return }
  if (dirty.value) { ElMessage.warning('请先保存部署设置中的修改'); return }
  const projectId = form.id
  if (!projectId) return
  try {
    // 版本操作只写版本，准备命令等配置始终以磁盘中的最新值为准。
    const r = await window.gitReport.deployProjectsSave({ id: projectId, version: { strategy: 'manual', manual: version } })
    if (!r?.ok) { ElMessage.error(r?.error || '版本保存失败'); return }
    if (disposed || form.id !== projectId) return
    await loadProjects({ preserveDraft: true })
    if (disposed || form.id !== projectId) return
    ElMessage.success(`新版本 ${version} 已保存，可直接发布`)
    // 进入新一轮发布准备，复位上一轮的阶段、日志与进度展示。
    if (!projectBusy.value) state.deploy.runs.delete(projectId)
  } catch (error) {
    ElMessage.error(error.message || '版本保存失败')
  }
}

async function removeProject() {
  try {
    await ElMessageBox.confirm(`确认删除项目「${form.name}」？仅删除本地配置，不影响服务器。`, '删除项目', { type: 'warning' })
  } catch { return }
  await window.gitReport.deployProjectsRemove(form.id)
  state.deploy.currentProjectId = ''
  Object.assign(form, emptyProject())
  activeTargetId.value = form.targets[0].id
  await loadProjects()
  ElMessage.success('已删除')
}

// ─── 版本识别（防抖） ───
async function detectVersion() {
  const request = ++versionRequest
  const { id, localPath } = form
  const isCurrent = () => !disposed && request === versionRequest && form.id === id
    && form.localPath === localPath && form.version.strategy !== 'manual'
  if (form.version.strategy === 'manual') return
  detected.value = { version: '', source: '' }
  if (!localPath) return
  try {
    const r = await window.gitReport.deployDetectVersion({ localPath, version: { strategy: 'auto' } })
    if (isCurrent() && r) detected.value = r
  } catch { /* 版本无法识别时保留空值 */ }
}
watch(() => form.localPath, () => {
  clearTimeout(detectTimer)
  detectTimer = setTimeout(detectVersion, 400)
})

// ─── 连接测试（当前目标） ───
async function testConnection() {
  const request = ++connectionRequest
  const projectId = form.id
  const targetId = activeTargetId.value
  const isCurrent = () => !disposed && request === connectionRequest && form.id === projectId && activeTargetId.value === targetId
  testing.value = true
  connResult.value = null
  try {
    const result = await window.gitReport.deployTestConnection(projectId, targetId)
    if (isCurrent()) connResult.value = result
  } catch (e) {
    if (isCurrent()) connResult.value = { ok: false, error: e.message || String(e) }
  } finally {
    if (isCurrent()) testing.value = false
  }
}
watch(() => [form.id, activeTargetId.value], () => {
  connectionRequest += 1
  testing.value = false
  connResult.value = null
}, { flush: 'sync' })

onMounted(() => {
  const pendingTarget = state.deploy.pendingTarget
  state.deploy.pendingTarget = null
  loadProjects({ preserveDraft: true, pendingTarget }) // 发布历史由 DeployHistoryTable 的 immediate watch 驱动首载
  // 发布完成事件：刷新历史 + 结果汇总（App.vue 已更新 running/stages）
  offDone = window.gitReport.onDeployDone(async (d) => {
    const r = d && d.record
    if (!r) return
    if (r.projectId === form.id) reloadHistory()
    if (r.type !== 'deploy' || deployRunFor(r.projectId).requestId !== d.requestId) return
    const project = state.deploy.projects.find((p) => p.id === r.projectId)
    if (r.requestedVersion || (r.status !== 'canceled' && (project?.deployMode === 'auto' || project?.configMode === 'quick'))) {
      if (r.projectId === form.id) await loadProjects({ preserveDraft: true })
      else await loadSharedProjects()
    }
    if (disposed) return
    if (r.projectId !== form.id || r.targetId !== activeTargetId.value) {
      if (r.gitTagError && r.status === 'success') return ElMessage.warning(`${r.projectName} · 发布成功，自动打标签失败`)
      const result = { success: '发布成功', failed: '发布失败', rolled_back: '已自动回滚', canceled: '发布已取消' }[r.status]
      const level = { success: 'success', failed: 'error', rolled_back: 'warning', canceled: 'info' }[r.status]
      if (result) ElMessage[level](`${r.projectName} · ${result}`)
      return
    }
    const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))
    const head = `<b>${esc(r.projectName)}</b>${r.targetName ? ` · ${esc(r.targetName)}` : ''} ${esc(r.version)} → ${esc(r.host)}`
    if (r.status === 'success') {
      await ElMessageBox.alert(
        `${head}<br/>耗时 ${fmtDur(r.durationMs)}<br/><br/>✓ 发布成功${r.gitTagError ? '<br/>自动打标签失败，请核实提交与标签' : ''}${r.serviceUrl ? `<br/>访问地址：${esc(r.serviceUrl)}` : ''}`,
        '发布成功',
        { dangerouslyUseHTMLString: true, confirmButtonText: '好的' },
      )
    } else if (r.status === 'failed') {
      await ElMessageBox.alert(
        `${head}<br/>版本 ${esc(r.version)}（原版本 ${esc(r.oldVersion) || '无'}）<br/><br/>✗ 发布失败<br/>${esc(r.message) || ''}`,
        '发布失败',
        { dangerouslyUseHTMLString: true, type: 'error', confirmButtonText: '知道了' },
      )
    } else if (r.status === 'rolled_back') {
      await ElMessageBox.alert(
        `${head}<br/>版本 ${esc(r.version)} 发布失败，已自动回滚到 <b>${esc(r.oldVersion) || '旧版本'}</b>。<br/><br/>原因：${esc(r.message) || ''}`,
        '已自动回滚',
        { dangerouslyUseHTMLString: true, type: 'warning', confirmButtonText: '知道了' },
      )
    } else if (r.status === 'canceled') {
      ElMessage.info(r.message || '发布已取消')
    }
  })
})

watch(() => state.projects.currentId, (projectId) => {
  if (projectId === state.deploy.currentProjectId && form.id === projectId) return
  state.deploy.currentProjectId = projectId || ''
  onSelectProject(projectId || '')
})

onUnmounted(() => {
  rememberDraft()
  disposed = true
  if (offDone) offDone()
  clearTimeout(detectTimer)
})
</script>

<style scoped>
.deploy-page { display: flex; flex-direction: column; gap: 0; min-height: 100%; padding: 0 24px 20px; color: var(--brand-text); background: var(--surface); }
.header-actions > .el-button + .el-button { margin-left: 0; }
.deploy-target-bar { padding: 16px 0; border-bottom: 1px solid var(--line); }
.bar { display: flex; align-items: center; gap: 12px; min-height: 32px; flex-wrap: wrap; }
.bar-label { color: var(--text-muted); font-size: 12px; }
.environment-select { width: 172px; }
.server-select { width: 224px; }
.target-host { flex: 1; min-width: 120px; max-width: none; font-size: 12px; }
.bar .spacer { flex: 1; }
.bar .el-tag { flex: none; }
.conn-alert { margin-top: 12px; }
.auto-deploy-hint { margin-top: 12px; }
.deploy-main-column { min-width: 0; display: flex; flex-direction: column; gap: 24px; align-items: stretch; }
@media (max-width: 1280px) {
  .deploy-page { padding: 0 16px 16px; }
  .bar { gap: 8px; }
  .environment-select { width: 160px; }
  .server-select { width: 200px; }
  .bar .spacer { display: none; }
}
</style>
