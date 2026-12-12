<template>
  <div class="page projects-page">
    <!-- 页头上提到应用顶栏（本页自带项目列表，不再需要顶栏那份额外的项目切换器） -->
    <Teleport v-if="topbarReady" to="#app-topbar-slot">
      <div class="topbar-page">
        <h1 class="topbar-page-title">项目</h1>
        <span class="projects-total">{{ state.projects.items.length }} 个项目</span>
        <el-button class="projects-create" type="primary" @click="$emit('create-project')"><el-icon><Plus /></el-icon>新建项目</el-button>
      </div>
    </Teleport>

    <div v-if="state.projects.items.length" class="projects-layout">
      <aside class="project-list-panel">
        <div class="project-list-tools">
          <el-input v-model="query" clearable placeholder="搜索项目" aria-label="搜索项目" :prefix-icon="Search" />
          <div class="project-list-filters">
            <el-select v-model="status" :empty-values="[null, undefined]" aria-label="筛选项目状态" class="project-status-filter">
              <el-option label="全部项目" value="" />
              <el-option label="进行中" value="active" />
              <el-option label="已暂停" value="paused" />
              <el-option label="已归档" value="archived" />
            </el-select>
            <el-dropdown trigger="click" @command="sortBy = $event">
              <el-button text aria-label="项目排序" title="项目排序"><el-icon><Sort /></el-icon></el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="default" :disabled="sortBy === 'default'">默认顺序</el-dropdown-item>
                  <el-dropdown-item command="name" :disabled="sortBy === 'name'">按项目名称</el-dropdown-item>
                  <el-dropdown-item command="updated" :disabled="sortBy === 'updated'">最近更新优先</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </div>
        <div ref="projectList" class="project-list" role="listbox" aria-label="项目列表" @keydown="onListKeydown">
          <button
            v-for="project in filteredProjects" :key="project.id" type="button"
            role="option" :aria-selected="project.id === selected?.id"
            :tabindex="project.id === selected?.id || (!filteredProjects.some(item => item.id === selected?.id) && project.id === filteredProjects[0]?.id) ? 0 : -1"
            :class="['project-list-item', { active: project.id === selected?.id }]"
            @click="selectProject(project.id)"
          >
            <el-icon class="project-folder"><Folder /></el-icon>
            <span class="project-list-main"><strong>{{ project.name }}</strong><small>{{ project.description || '暂无项目说明' }}</small></span>
            <el-icon v-if="project.id === selected?.id" class="project-selected-arrow"><ArrowRight /></el-icon>
            <span v-else-if="project.status !== 'active'" class="project-list-meta">{{ projectStatusLabel(project.status) }}</span>
          </button>
          <div v-if="!filteredProjects.length" class="project-search-empty">
            <span>没有匹配的项目</span>
            <el-button text @click="query = ''; status = ''">清除筛选</el-button>
          </div>
        </div>
        <div class="project-list-footer">{{ filteredProjects.length }} 个项目<span v-if="status"> · {{ projectStatusLabel(status) }}</span></div>
      </aside>

      <section v-if="selected" class="project-detail-panel">
        <div class="project-detail-head">
          <div>
            <div class="project-title-line"><h2>{{ selected.name }}</h2><span class="project-status" :class="{ 'is-active': selected.status === 'active' }"><i />{{ projectStatusLabel(selected.status) }}</span></div>
            <p>{{ selected.description || '尚未填写项目说明。' }}</p>
          </div>
          <div class="detail-actions">
            <el-button @click="$emit('edit-project', selected)"><el-icon><Edit /></el-icon>编辑</el-button>
            <el-button text type="danger" @click="confirmRemove">删除项目</el-button>
          </div>
        </div>

        <div v-if="selected.tags?.length" class="project-tags">
          <el-tag v-for="tag in selected.tags" :key="tag" type="info" effect="plain">{{ tag }}</el-tag>
        </div>

        <div class="project-quick-actions">
          <el-button :disabled="!canOpenTerminal" @click="openInWorkbench"><el-icon><Monitor /></el-icon>打开终端</el-button>
          <el-button :disabled="!canOpenTerminal" @click="openProjectPath"><el-icon><FolderOpened /></el-icon>打开目录</el-button>
          <el-button text :disabled="!canOpenTerminal" :title="debugCardHint" @click="onDebugCardClick"><el-icon><VideoPlay /></el-icon>本地调试<span v-if="isDebugOff" class="debug-status">已关闭</span></el-button>
          <el-button text :disabled="!canOpenTerminal" @click="openPowerShell"><el-icon><TopRight /></el-icon>外部 PowerShell</el-button>
        </div>

        <el-tabs v-model="detailTab" class="project-detail-tabs">
          <el-tab-pane label="概览" name="overview">
        <el-alert v-if="workError" :title="workError" type="warning" :closable="false"><el-button text @click="refreshWork">重试</el-button></el-alert>
        <ProjectWorkStatus :project="selected" :sessions="sessions" :history="history" :loading="workLoading" :error="workError" />
        <div class="project-quick-actions">
          <el-button @click="emit('navigate', { target: 'deploy', projectId: selected.id })">查看发布与日志</el-button>
          <el-button @click="emit('navigate', { target: 'knowledge', projectId: selected.id })">项目记录与复盘</el-button>
        </div>
        <dl class="project-facts">
          <div><dt>本地目录</dt><dd :title="selected.localPath">{{ selected.localPath || '未关联目录' }}</dd><el-icon><FolderOpened /></el-icon></div>
          <div><dt>Git 活动源</dt><dd>{{ matchedRepos.length ? `${matchedRepos.length} 个仓库` : '未发现' }}</dd><el-icon><Connection /></el-icon></div>
          <div><dt>部署</dt><dd>{{ deploymentConfigured(selected) ? '已配置' : '未配置' }}</dd><el-icon><SetUp /></el-icon></div>
          <div><dt>最后更新</dt><dd>{{ formatTime(selected.updatedAt) }}</dd><el-icon><Clock /></el-icon></div>
        </dl>

        <div class="project-section">
          <div class="section-heading"><div><h3>项目备注</h3></div></div>
          <div v-if="selected.notes" class="project-notes">{{ selected.notes }}</div>
          <div v-else class="inline-empty">暂无备注，可通过右上角「编辑」补充。</div>
        </div>

        <div class="project-section">
          <div class="section-heading">
            <div><h3>最近提交</h3></div>
            <el-button v-if="commitsError && !recentCommits.length" text @click="loadRecentCommits(selected)">重试</el-button>
          </div>
          <div v-if="commitsLoading && !recentCommits.length" class="inline-empty">正在读取提交…</div>
          <el-alert v-else-if="commitsError && !recentCommits.length" :title="commitsError" type="warning" :closable="false" />
          <div v-else-if="!matchedRepos.length" class="inline-empty">未发现关联仓库</div>
          <div v-else-if="!commitsByDate.length" class="inline-empty">暂无提交记录</div>
          <div v-else class="commit-feed">
            <div v-for="group in commitsByDate" :key="group.date" class="commit-date-group">
              <div class="project-commit-date">{{ group.date }}<span v-if="relativeDay(group.date)"> · {{ relativeDay(group.date) }}</span></div>
              <div v-for="commit in group.items" :key="`${commit.repo}\u0000${commit.hash}`" class="commit-row">
                <span class="commit-subject" :title="commit.subject">{{ commit.subject }}</span>
                <span class="commit-meta">{{ commit.hash }}</span>
              </div>
            </div>
            <div v-if="hasMoreCommits" class="commit-actions">
              <el-alert v-if="commitsError" :title="commitsError" type="warning" :closable="false" />
              <el-button v-if="commitsError" @click="loadRecentCommits(selected, visibleCommitCount + COMMIT_PAGE_SIZE)">重试加载更多</el-button>
              <span v-else-if="commitsLoading" class="inline-empty" role="status">正在读取更多提交…</span>
              <div v-else-if="detailTab === 'overview'" ref="commitListEnd" class="commit-list-end" aria-hidden="true" />
            </div>
          </div>
        </div>

          </el-tab-pane>
          <el-tab-pane label="知识记录" name="knowledge"><ProjectKnowledge v-if="detailTab === 'knowledge'" :project="selected" @navigate="$emit('navigate', $event)" /></el-tab-pane>
          <el-tab-pane :label="`Git 活动源 (${matchedRepos.length})`" name="sources">
            <div class="project-sources-heading"><span>关联本地目录发现的仓库</span><span>扫描范围在「设置 → Git 活动」管理</span></div>
            <el-table :data="matchedRepos" empty-text="未发现关联仓库，可到设置中检查扫描根目录" class="project-source-table">
              <el-table-column label="活动源" min-width="160" show-overflow-tooltip><template #default="{ row }">{{ row.shortName || row.path }}</template></el-table-column>
              <el-table-column prop="path" label="本地路径" min-width="200" show-overflow-tooltip />
              <el-table-column label="分支" width="100"><template #default="{ row }">{{ row.info?.branch || '—' }}</template></el-table-column>
              <el-table-column width="56"><template #default="{ row }"><el-button text title="打开目录" aria-label="打开仓库目录" @click="openProjectPath(row.path)"><el-icon><FolderOpened /></el-icon></el-button></template></el-table-column>
            </el-table>
          </el-tab-pane>
        </el-tabs>
      </section>
    </div>

    <EmptyState v-else icon="FolderAdd" title="还没有项目" description="点击右上角「新建项目」，把资料、AI、活动与部署放在同一个上下文中。" />
  </div>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import EmptyState from '../components/EmptyState.vue'
import ProjectKnowledge from '../components/knowledge/ProjectKnowledge.vue'
import ProjectWorkStatus from '../components/ProjectWorkStatus.vue'
import { useWorkOverview } from '../composables/useWorkOverview'
import { state } from '../store'
import { useTopbarReady } from '../composables/useTopbarReady'
import { useProjects } from '../composables/useProjects'
import { deploymentConfigured, projectStatusLabel, reposForProject } from '../utils/project-context'

const emit = defineEmits(['navigate', 'create-project', 'edit-project'])
const query = ref('')
const status = ref('')
const sortBy = ref('default')
const detailTab = ref('overview')
const projectList = ref(null)
const { currentProject, selectProject, removeProject, saveProject } = useProjects()
/** 顶栏是否在位（沉浸全屏时整个顶栏被卸载，此时不投递页头） */
const topbarReady = useTopbarReady()
const filteredProjects = computed(() => {
  const rows = state.projects.items.filter((project) => {
  const haystack = `${project.name} ${project.description} ${(project.tags || []).join(' ')}`.toLowerCase()
  return (!query.value || haystack.includes(query.value.toLowerCase())) && (!status.value || project.status === status.value)
  })
  if (sortBy.value === 'name') rows.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  if (sortBy.value === 'updated') rows.sort((a, b) => (new Date(b.updatedAt).getTime() || 0) - (new Date(a.updatedAt).getTime() || 0))
  return rows
})
const selected = computed(() => currentProject.value || filteredProjects.value[0] || null)
const { sessions, history, error: workError, loading: workLoading, refresh: refreshWork } = useWorkOverview(selected)
const matchedRepos = computed(() => reposForProject(selected.value, state.discoveredRepos))
const canOpenTerminal = computed(() => !!selected.value?.localPath)

function onListKeydown(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !filteredProjects.value.length) return
  event.preventDefault()
  const rows = filteredProjects.value
  const current = rows.findIndex(project => project.id === selected.value?.id)
  const index = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)))
  selectProject(rows[index].id)
  nextTick(() => projectList.value?.querySelectorAll('[role="option"]')[index]?.focus())
}

async function openProjectPath(path) {
  const target = typeof path === 'string' ? path : selected.value?.localPath
  if (!target) return
  try {
    const result = await window.gitReport.openPath(target)
    if (!result?.ok) ElMessage.error('目录不存在或无法打开')
  } catch (error) { ElMessage.error(error?.message || '打开目录失败') }
}

/** 在终端工作台的分屏窗格中打开该项目（切到工作台视图并聚焦对应窗格） */
function openInWorkbench() {
  const project = selected.value
  if (!project?.localPath) {
    ElMessage.warning('请先在编辑中关联本地目录')
    return
  }
  state.terminal.pendingFocusProjectId = project.id
  emit('navigate', 'terminal')
}

async function openPowerShell() {
  const dir = selected.value?.localPath
  if (!dir) {
    ElMessage.warning('请先在编辑中关联本地目录')
    return
  }
  const r = await window.gitReport.openTerminal(dir)
  if (!r?.ok) ElMessage.error(r?.error || '打开终端失败')
}

// ─── 本地调试（项目根目录 start.bat） ───
const hasStartBat = ref(false)
const isDebugOff = computed(() => selected.value?.debugMode === 'off')
const debugCardHint = computed(() => {
  if (!selected.value?.localPath) return '关联本地目录后可用'
  if (isDebugOff.value) return '点击重新开启'
  return hasStartBat.value ? '运行项目根目录的 start.bat' : '未找到 start.bat，点击生成模板'
})

watch(
  () => [selected.value?.id, selected.value?.localPath],
  async () => {
    hasStartBat.value = false
    const current = selected.value
    const dir = current?.localPath
    if (!dir) return
    try {
      const r = await window.gitReport.debugStatus(dir)
      // 异步竞态防护：晚到的旧项目结果不得覆盖当前项目的探测状态
      if (selected.value?.id !== current.id) return
      hasStartBat.value = !!(r && r.hasStartBat)
    } catch { /* 探测失败按未找到处理 */ }
  },
  { immediate: true }
)

/** 持久化本地调试开关 */
async function saveDebugMode(mode) {
  const project = selected.value
  if (!project) return
  try {
    await saveProject({ ...project, debugMode: mode })
  } catch (error) {
    ElMessage.error(error?.message || '保存项目失败')
  }
}

async function onDebugCardClick() {
  const project = selected.value
  const dir = project?.localPath
  if (!dir) {
    ElMessage.warning('请先在编辑中关联本地目录')
    return
  }
  if (isDebugOff.value) {
    await saveDebugMode('bat')
    ElMessage.success('已重新开启本地调试')
    return
  }
  let st = { hasStartBat: false }
  try {
    st = await window.gitReport.debugStatus(dir) || st
  } catch { /* 按未找到处理 */ }
  if (st.hasStartBat) {
    const r = await window.gitReport.debugRun(dir)
    if (r?.ok) ElMessage.success('已在项目目录启动 start.bat')
    else ElMessage.error(r?.error || '运行 start.bat 失败')
    return
  }
  try {
    await ElMessageBox.confirm(
      '项目目录未找到 start.bat。是否生成模板文件？生成后可编辑为项目实际的启动命令。',
      '本地调试',
      { distinguishCancelAndClose: true, confirmButtonText: '生成 start.bat', cancelButtonText: '本项目不需要', type: 'info' }
    )
    const g = await window.gitReport.debugGenerate(dir)
    if (g?.ok) {
      hasStartBat.value = true
      ElMessage.success('已生成 start.bat，编辑为实际启动命令后即可一键运行')
    } else {
      ElMessage.error(g?.error || '生成 start.bat 失败')
    }
  } catch (action) {
    if (action === 'cancel') {
      await saveDebugMode('off')
      ElMessage.success('已关闭本项目的本地调试，点击卡片可重新开启')
    }
    // close（右上角 ×）不做任何事
  }
}

// ─── 最近提交（按日期分组；数据来自所选项目关联仓库的实时 git log） ───
const recentCommits = ref([])
const commitsLoading = ref(false)
const commitsError = ref('')
const COMMIT_PAGE_SIZE = 12
const visibleCommitCount = ref(0)
const hasMoreCommits = ref(false)
const commitListEnd = ref(null)
let commitsRequest = 0

async function loadRecentCommits(project, limit = COMMIT_PAGE_SIZE) {
  const request = ++commitsRequest
  const repos = (project ? matchedRepos.value.map((row) => row.path) : [])
  commitsError.value = ''
  commitsLoading.value = repos.length > 0
  if (!repos.length) return
  try {
    const result = await window.gitReport.recentCommits(repos, limit + 1)
    // 竞态防护：晚到的旧项目结果不得覆盖当前选中项目
    if (request !== commitsRequest) return
    const flat = []
    for (const group of result || []) {
      for (const commit of group?.commits || []) flat.push({ ...commit, repo: group.repo })
    }
    flat.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    recentCommits.value = flat.slice(0, limit)
    visibleCommitCount.value = limit
    hasMoreCommits.value = flat.length > limit
  } catch (error) {
    if (request !== commitsRequest) return
    commitsError.value = error?.message || '最近提交读取失败'
  } finally {
    if (request === commitsRequest) commitsLoading.value = false
  }
}

// 请求结束后重新观察列表末尾，空间足够时继续加载，直到末尾离开可视区域。
watch(commitListEnd, (element, _previous, onCleanup) => {
  if (!element) return
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting || commitListEnd.value !== element ||
        commitsLoading.value || commitsError.value || !hasMoreCommits.value) return
    loadRecentCommits(selected.value, visibleCommitCount.value + COMMIT_PAGE_SIZE)
  }, { root: element.closest('.project-detail-panel') })
  observer.observe(element)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

/** 按日期（本地时区 YYYY-MM-DD）分组，日期内保持时间倒序 */
const commitsByDate = computed(() => {
  const groups = []
  const index = new Map()
  for (const commit of recentCommits.value) {
    const date = String(commit.date || '').slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    let group = index.get(date)
    if (!group) { group = { date, items: [] }; index.set(date, group); groups.push(group) }
    group.items.push(commit)
  }
  return groups
})

/** 今天 / 昨天（本地时区），用于日期标注 */
function relativeDay(dateText) {
  const today = new Date()
  const p = (n) => String(n).padStart(2, '0')
  const todayText = `${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}`
  if (dateText === todayText) return '今天'
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const yesterdayText = `${yesterday.getFullYear()}-${p(yesterday.getMonth() + 1)}-${p(yesterday.getDate())}`
  if (dateText === yesterdayText) return '昨天'
  return ''
}

watch(
  () => [selected.value?.id, matchedRepos.value.map((row) => row.path).join('\u0000')],
  () => {
    recentCommits.value = []
    visibleCommitCount.value = 0
    hasMoreCommits.value = false
    loadRecentCommits(selected.value)
  },
  { immediate: true }
)

function formatTime(timestamp) {
  if (!timestamp) return '—'
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

async function confirmRemove() {
  if (!selected.value) return
  const { id, name } = selected.value
  try {
    await ElMessageBox.confirm(
      `删除项目“${name}”及其本地管理配置？本地项目文件会保留。`,
      '删除项目',
      { confirmButtonText: '确认删除', cancelButtonText: '取消', type: 'warning' }
    )
    await removeProject(id)
    ElMessage.success('项目已删除，本地文件未受影响')
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(error?.message || '删除项目失败')
  }
}
</script>

<style scoped>
.projects-page { height: 100%; min-height: 0; overflow: hidden; color: var(--brand-text); }
.projects-total { font-size: 12px; color: var(--text-muted); }
.projects-create { margin-left: auto; }
.projects-layout { height: 100%; min-height: 0; display: grid; grid-template-columns: 280px minmax(0, 1fr); border: 0; border-radius: 0; background: var(--surface); }
.project-list-panel { display: flex; flex-direction: column; min-height: 0; background: var(--surface); border-right: 1px solid var(--line); }
.project-list-tools { display: flex; flex-direction: column; gap: 8px; padding: 12px 16px 8px; border: 0; }
.project-list-filters { display: flex; justify-content: space-between; align-items: center; height: 36px; }
.project-status-filter { width: 132px; }
.project-status-filter :deep(.el-select__wrapper) { padding-left: 0; background: transparent; box-shadow: none; }
.project-list { flex: 1; min-height: 0; max-height: none; overflow: auto; padding: 0; }
.project-list-item { width: 100%; height: 56px; min-height: 56px; padding: 8px 16px; display: flex; align-items: center; gap: 12px; border: 0; border-radius: 0; background: transparent; color: var(--brand-text); font: inherit; text-align: left; cursor: pointer; }
.project-list-item:hover { background: var(--surface-subtle); }
.project-list-item.active { background: var(--accent-soft); }
.project-list-item:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: -2px; }
.project-folder { color: var(--text-muted); font-size: 16px; flex-shrink: 0; }
.project-list-main { min-width: 0; display: flex; flex: 1; flex-direction: column; gap: 4px; }
.project-list-main strong { overflow: hidden; color: var(--brand-text); font-size: 13px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.project-list-main small { color: var(--text-muted); font-size: 11px; line-height: 16px; }
.active .project-folder, .active .project-list-main strong, .project-selected-arrow { color: var(--accent-strong); }
.project-selected-arrow { font-size: 12px; }
.project-list-meta { max-width: 48px; color: var(--text-muted); font-size: 11px; }
.project-list-footer { flex-shrink: 0; min-height: 32px; padding: 8px 16px; color: var(--text-muted); font-size: 11px; }
.project-search-empty { padding: 24px 16px; display: grid; gap: 8px; text-align: center; color: var(--text-muted); }
.project-detail-panel { min-width: 0; min-height: 0; padding: 24px; overflow: auto; }
.project-detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.project-title-line { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.project-title-line h2 { margin: 0; font-size: 22px; line-height: 28px; font-weight: 600; color: var(--brand-text); overflow-wrap: anywhere; }
.project-status { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-muted); white-space: nowrap; }
.project-status i { width: 4px; height: 4px; border-radius: 50%; background: currentColor; }
.project-status.is-active { color: var(--accent-strong); }
.project-detail-head p { margin: 8px 0 0; color: var(--text-muted); font-size: 13px; line-height: 20px; }
.detail-actions { display: flex; gap: 8px; flex-shrink: 0; }
.project-tags { margin-top: 12px; gap: 8px; }
.project-quick-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 24px 0 12px; }
.project-quick-actions .el-button + .el-button { margin-left: 0; }
.debug-status { margin-left: 4px; font-size: 11px; color: var(--text-muted); }
.project-detail-tabs :deep(.el-tabs__header) { margin-bottom: 0; }
.project-detail-tabs :deep(.el-tabs__item) { height: 44px; font-size: 13px; }
.project-detail-tabs :deep(.el-tabs__nav-wrap::after) { height: 1px; background: var(--line); }
.project-facts { display: block; margin: 0; border: 0; }
.project-facts > div { min-width: 0; min-height: 40px; padding: 0; display: grid; grid-template-columns: 120px minmax(0, 1fr) 20px; align-items: center; gap: 0; border: 0; border-bottom: 1px solid var(--line); }
.project-facts dt { margin: 0; color: var(--text-muted); font-size: 12px; }
.project-facts dd { margin: 0; color: var(--brand-text); font-size: 13px; }
.project-facts .el-icon { font-size: 16px; color: var(--text-muted); }
.project-section { margin-top: 24px; }
.project-section .section-heading { margin: 0 0 12px; padding: 0; border: 0; }
.project-section .section-heading h3 { font-size: 14px; line-height: 20px; color: var(--brand-text); }
.project-notes { min-height: 56px; padding: 12px 16px; color: var(--brand-text); font-size: 13px; background: var(--surface-subtle); border-radius: 6px; line-height: 1.7; overflow-wrap: anywhere; }
.commit-actions { display: grid; justify-items: center; gap: 8px; }
.commit-list-end { width: 100%; height: 1px; }
.commit-feed { display: flex; flex-direction: column; gap: 12px; }
.project-commit-date { white-space: nowrap; padding: 6px 0; color: var(--text-muted); font-size: 12px; border-bottom: 1px solid var(--line-soft); }
.commit-date-group { min-width: 0; }
.commit-row { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; padding: 8px 0; border-bottom: 1px solid var(--line-soft); }
.commit-row:last-child { border-bottom: 0; }
.commit-subject { min-width: 0; color: var(--brand-text); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.commit-meta { flex-shrink: 0; color: var(--text-muted); font-size: 11px; font-family: var(--brand-mono); }
.inline-empty { min-height: 56px; padding: 12px 16px; display: flex; align-items: center; justify-content: space-between; gap: 16px; border: 0; border-radius: 6px; background: var(--brand-bg); color: var(--text-muted); font: inherit; font-size: 12px; text-align: left; }
.project-sources-heading { min-height: 56px; display: flex; align-items: center; justify-content: space-between; color: var(--text-muted); font-size: 12px; }
.project-source-table :deep(.el-table__row) { height: 40px; }
@media (max-width: 1280px) {
  .projects-layout { grid-template-columns: 256px minmax(0, 1fr); }
  .project-list-item { height: 44px; min-height: 44px; padding-block: 4px; }
  .project-list-main { gap: 0; }
  .project-detail-panel { padding: 16px; }
  .project-quick-actions { margin-top: 16px; }
  .project-section { margin-top: 16px; }
}
</style>
