<template>
  <div class="page terminal-page">
    <!-- 标题栏投递到应用顶栏：该页与「当前项目」无关，顶栏原本闲置；
         投递后既省下一条标题栏的高度给终端，也让顶栏承载真实操作。
         沉浸全屏时顶栏整体不存在（v-if），所以用 v-if 而不是 disabled。 -->
    <Teleport v-if="topbarReady" to="#app-topbar-slot">
      <div class="topbar-page terminal-topbar-page">
        <div class="topbar-title-group">
          <h1 class="topbar-page-title">终端工作台</h1>
          <span v-if="panes.length" class="topbar-context terminal-pane-total">{{ panes.length }} 个窗格</span>
        </div>
        <div class="terminal-toolbar">
          <el-radio-group v-if="options.length" :model-value="visibleMode" class="terminal-layout-control" aria-label="拼图布局"
            @change="gridMode = $event" @click="onLayoutClick" @keydown.enter.prevent="focusActivePane">
            <el-tooltip v-for="opt in options" :key="opt.value" :content="opt.label" placement="bottom"
              :trigger-keys="[]" :enterable="false" :show-after="300" :hide-after="0">
              <el-radio-button :value="opt.value" :aria-label="opt.label">
                <span v-if="opt.value === 'auto'">自动</span>
                <svg v-else class="grid-icon" viewBox="0 0 30 22" aria-hidden="true">
                  <rect v-for="(block, i) in opt.blocks" :key="i" v-bind="block" rx="1" />
                </svg>
              </el-radio-button>
            </el-tooltip>
          </el-radio-group>

          <el-button v-if="!hasProjectChoice" ref="addButton" class="terminal-add-button" type="primary"
            :disabled="!canAddPane" :title="addHint" @click="addPane(DEFAULT_PROJECT_ID)">
            <el-icon><Plus /></el-icon>新建终端
          </el-button>
          <el-dropdown v-else trigger="click" placement="bottom-end" max-height="min(405px, 60vh)"
            :disabled="!canAddPane" @command="addPane">
            <el-button ref="addButton" class="terminal-add-button" type="primary" :disabled="!canAddPane" :title="addHint">
              <el-icon><Plus /></el-icon>新建终端
              <el-icon class="el-icon--right"><ArrowDown /></el-icon>
            </el-button>
            <template #dropdown>
              <el-dropdown-menu class="terminal-project-menu">
                <el-dropdown-item v-for="(project, index) in addableProjects" :key="project.id"
                  :command="project.id" :divided="index === 1"
                  :title="project.localPath ? project.name + '\n' + project.localPath : undefined">
                  <span class="terminal-project-name">{{ project.id === DEFAULT_PROJECT_ID ? '默认目录' : project.name }}</span>
                  <span v-if="openPaneCount[project.id]" class="pane-count">已开 {{ openPaneCount[project.id] }}</span>
                </el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>
    </Teleport>

    <div v-if="!panes.length" class="terminal-empty">
      <p v-if="restoreDone">{{ hasProjectChoice ? '从右上角新建终端，选择项目或默认目录' : '从右上角新建终端' }}</p>
    </div>

    <div v-else ref="gridRef" class="terminal-grid" :style="gridStyle" :class="{ 'is-moving': movingId }"
      @pointermove="movePointer" @pointerup="finishPointer" @pointercancel="cancelPointer"
      @lostpointercapture="cancelPointer" @keydown.esc="cancelPointer">
      <TerminalPane
        v-for="(pane, index) in panes"
        :key="pane.paneId"
        :ref="(el) => setPaneRef(pane.paneId, el)"
        :style="cellStyle(index)"
        :pane="pane"
        :closing="pane.closing"
        :movable="panes.length > 1"
        :class="{ 'is-moving-source': movingId === pane.paneId, 'is-swap-target': targetId === pane.paneId }"
        @move-start="startSwap(pane.paneId, $event)"
        @move-key="moveByKey(index, $event)"
        :data-pane-id="pane.paneId"
        :focused="index === activeIndex"
        :drop-target="dropPaneId === pane.paneId"
        :shell-options="shellOptions"
        :font-size="state.ui.terminalFontSize"
        :font-family="state.ui.terminalFontFamily"
        @focus="activeIndex = index"
        @close="removePane(index)"
        @session="onSession"
        @update:shell="onShellChange"
      />
      <div
        v-for="sep in dividers" :key="sep.key"
        class="term-splitter" :class="'term-splitter--' + sep.axis"
        :style="dividerStyle(sep)" role="separator" tabindex="0"
        :aria-orientation="sep.axis === 'v' ? 'vertical' : 'horizontal'"
        :aria-label="sep.axis === 'v' ? '调整窗格宽度' : '调整窗格高度'"
        :aria-valuenow="dividerPercent(sep)" aria-valuemin="0" aria-valuemax="100"
        title="拖动或按方向键调整，双击还原比例"
        @pointerdown.prevent="startResize(sep, $event)" @keydown="resizeByKey(sep, $event)"
        @dblclick="resetSizes"
      />
    </div>
  </div>
</template>

<script setup>
/**
 * 终端工作台 —— 多窗格平铺（一窗格 = 一个绑定了项目目录的会话，同一项目可开多个）
 *
 * 窗格列表存在 store 里（跨视图保留）：切页只卸载视图，pty 会话留在主进程，
 * 窗格身份（paneId）与它一一对应，必须活得一样久，切回来才认得回自己的会话。
 *
 * 布局持久化：窗格顺序 / 窗格标识 / 绑定的项目 / shell 选择 / 分屏方式与列宽行高比例
 * 全部写入 userData/terminal-layout.json，下次启动自动恢复同样排布。
 * 进程本身不跨应用重启（pty 随应用退出结束），恢复时按项目目录重新拉起会话。
 */
import { computed, nextTick, onBeforeMount, onBeforeUnmount, onMounted, ref, toRefs, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { ArrowDown, Plus } from '@element-plus/icons-vue'
import TerminalPane from '../components/TerminalPane.vue'
import { state } from '../store'
import { useProjects } from '../composables/useProjects'
import { useTopbarReady } from '../composables/useTopbarReady'
import { MAX_PANES, terminalLayout, layoutOptions, layoutMode, fitShares, terminalDividers, autoSideColumns } from '../utils/terminal-layout'
/** 无项目时的通用终端标识：传空 cwd 给后台，默认落到用户主目录 */
const DEFAULT_PROJECT_ID = '__default__'
const DEFAULT_PROJECT = Object.freeze({ id: DEFAULT_PROJECT_ID, name: '终端', localPath: '' })

/** 窗格运行期字段的初值（不落盘）：会话 id / shell 展示名 / 退出状态 / 会话实时目录。
 *  切页回来时要靠它把窗格恢复成「尚未认领会话」的状态，才会重新 attach 自己的会话；
 *  sessionCwd 清空后标题回落到项目目录，attach 成功再取会话的当前目录 */
const IDLE_PANE = { sessionId: '', shellLabel: '', pid: 0, exited: false, exitCode: null, sessionCwd: '' }

/** 窗格列表存在 store 里（跨视图保留）：切页只卸载视图，会话在主进程常驻，
 *  窗格身份必须活得和会话一样久，否则切回来认不回自己的会话 */
const panes = computed({
  get: () => state.terminal.panes,
  set: (list) => { state.terminal.panes = list },
})
const { gridMode, columnWidths, rowHeights, activeIndex } = toRefs(state.terminal)
const { loadProjects } = useProjects()
const shellOptions = ref([])
// ─── 系统文件拖放 ───
// Tauri 在 Windows 上默认把文件拖放拦在原生层，页面收不到 HTML5 drop，
// 必须订阅 Tauri 的拖放事件；落点按物理坐标反查 DOM，再把路径插进对应窗格。
const paneRefs = new Map()
const dropPaneId = ref('')
let unlistenFileDrop = null
let dropDisposed = false

function setPaneRef(paneId, el) {
  if (el) paneRefs.set(paneId, el)
  else paneRefs.delete(paneId)
}

const addButton = ref(null)

function focusActivePane() {
  if (dropDisposed) return
  const pane = panes.value[activeIndex.value]
  if (pane) paneRefs.get(pane.paneId)?.focusTerminal()
  else addButton.value?.$el.focus()
}

// 鼠标点完布局可接着输入命令。键盘用户仍能连续按方向键选布局，回车返回终端。
function onLayoutClick(event) {
  if (!event.detail) return
  const group = event.currentTarget
  requestAnimationFrame(() => {
    if (group.contains(document.activeElement)) focusActivePane()
  })
}

/** 物理坐标 → CSS 像素后命中的窗格 id（落在窗格外返回空串） */
function paneIdAt(position) {
  const scale = window.devicePixelRatio || 1
  const x = Number(position?.x) / scale
  const y = Number(position?.y) / scale
  if (!Number.isFinite(x) || !Number.isFinite(y)) return ''
  return document.elementFromPoint(x, y)?.closest?.('.term-pane')?.dataset?.paneId || ''
}

async function setupFileDrop() {
  try {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview')
    const unlisten = await getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter' || payload.type === 'over') {
        dropPaneId.value = paneIdAt(payload.position)
        return
      }
      const paneId = payload.type === 'drop' ? paneIdAt(payload.position) : ''
      dropPaneId.value = ''
      if (payload.type !== 'drop' || !paneId) return
      paneRefs.get(paneId)?.insertPaths?.(payload.paths)
    })
    // 注册是异步的，期间视图可能已经切走
    if (dropDisposed) unlisten()
    else unlistenFileDrop = unlisten
  } catch { /* 非 Tauri 宿主（浏览器预览）没有原生拖放事件 */ }
}
const gridRef = ref(null)
/** 顶栏是否在位（沉浸全屏时整个顶栏被卸载，此时不投递标题栏） */
const topbarReady = useTopbarReady()

// 拼图只改网格位置。终端组件始终以 paneId 为键，换位不重建会话。
const options = computed(() => layoutOptions(panes.value.length))
const visibleMode = computed(() => layoutMode(gridMode.value, panes.value.length))
const layout = computed(() => terminalLayout(panes.value.length, visibleMode.value))
const dividers = computed(() => terminalDividers(layout.value))

function resetSizes() {
  columnWidths.value = [...layout.value.columns]
  rowHeights.value = [...layout.value.rows]
}

watch([gridMode, () => panes.value.length], () => {
  cancelPointer()
  if (!restoring) resetSizes()
})

// 自动适配和拖动预览只改变显示尺寸，窗口缩放、取消拖动都不改动持久化比例。
const autoGrid = computed(() => visibleMode.value === 'auto' && [5, 7].includes(panes.value.length) ? gridRef.value : null)
const autoWidth = ref(0)
watch(autoGrid, (grid, _, onCleanup) => {
  if (!grid) return
  const gaps = 2 * parseFloat(getComputedStyle(grid).columnGap)
  // 首次适配要赶在终端写入提示符之前，否则首行可能已按旧列宽换行。
  autoWidth.value = grid.clientWidth - gaps
  const observer = new ResizeObserver(([entry]) => { autoWidth.value = entry.contentRect.width - gaps })
  observer.observe(grid)
  onCleanup(() => observer.disconnect())
})
const previewColumns = ref(null)
const previewRows = ref(null)
const shownColumns = computed(() => previewColumns.value || (autoGrid.value
  ? autoSideColumns(columnWidths.value, layout.value.columns, autoWidth.value, state.ui.terminalFontSize)
  : columnWidths.value))
const shownRows = computed(() => previewRows.value || rowHeights.value)

// 某条轨道触及最小值后，剩下的 fr 总和若小于 1，CSS Grid 会留白。按百分数设置权重。
const gridStyle = computed(() => ({
  gridTemplateColumns: shownColumns.value.map(w => `minmax(160px, ${100 * w}fr)`).join(' '),
  gridTemplateRows: shownRows.value.map(h => `minmax(96px, ${100 * h}fr)`).join(' '),
}))

function cellStyle(index) {
  const { x, y, w, h } = layout.value.cells[index]
  return { gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}` }
}

function dividerStyle({ axis, index, from, to }) {
  const tracks = `${from + 1} / ${to + 1}`
  return axis === 'v'
    ? { gridColumn: String(index + 1), gridRow: tracks }
    : { gridColumn: tracks, gridRow: String(index + 1) }
}

/** 可添加的项目：只要关联了本地目录就能开窗格。
 *  同一个项目允许重复添加（一个项目开多个终端盯不同命令），所以不再排除已开的项目 */
const addableProjects = computed(() => [DEFAULT_PROJECT, ...state.projects.items.filter(p => p.localPath)])
const hasProjectChoice = computed(() => addableProjects.value.length > 1)

/** 各项目已开的窗格数：下拉里标出来，让「已开过也还能再加一个」一眼可见 */
const openPaneCount = computed(() => {
  const counts = Object.create(null)
  for (const pane of panes.value) counts[pane.projectId] = (counts[pane.projectId] || 0) + 1
  return counts
})

/** 磁盘布局读取完成前不许新建：恢复会整体替换 panes，期间新建的窗格会被顶掉，
 *  而恢复若被跳过（panes 非空），紧接着的防抖落盘会把磁盘布局永久覆盖成这一个窗格 */
const restoreDone = ref(false)

const canAddPane = computed(() => restoreDone.value && panes.value.length < MAX_PANES)
const addHint = computed(() => panes.value.length >= MAX_PANES ? '窗格已达上限，请先关闭不用的窗格' : undefined)

/** 窗格标识：随窗格落盘，切页/重启后据它认回自己的 pty 会话 */
function newPaneId() {
  return `pane-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function makePane(project, saved = {}) {
  return {
    // 恢复时沿用上次的 id，新增时现生成：会话归属靠它，不能每次挂载都换
    paneId: saved.paneId || newPaneId(),
    projectId: project.id,
    projectName: project.name,
    cwd: project.localPath,
    shellId: saved.shellId || '',
    closing: false,
    ...IDLE_PANE,
  }
}

function resolvePaneTarget(projectId) {
  if (!projectId || projectId === DEFAULT_PROJECT_ID) return DEFAULT_PROJECT
  return state.projects.items.find((p) => p.id === projectId) || null
}

function addPane(projectId) {
  if (!canAddPane.value) {
    if (restoreDone.value) ElMessage.warning('窗格已达上限，请先关闭不用的窗格')
    return
  }
  const project = resolvePaneTarget(projectId)
  if (!project) {
    ElMessage.warning('未找到对应项目，无法打开终端')
    return
  }
  if (project.id !== DEFAULT_PROJECT_ID && !project.localPath) {
    ElMessage.warning('该项目未关联本地目录，无法打开终端')
    return
  }
  panes.value.push(makePane(project))
  activeIndex.value = panes.value.length - 1
}

async function removePane(index) {
  const pane = panes.value[index]
  if (!pane || pane.closing) return
  pane.closing = true
  try {
    // 附加失败时前端还没有 sessionId，但后台可能仍有这格的会话。不能按项目猜测。
    let id = pane.sessionId
    if (!id) {
      const result = await window.gitReport.terminalList()
      if (!result?.ok) throw new Error('无法确认会话状态')
      id = result.sessions.find(session => session.paneId === pane.paneId)?.id
    }
    if (id && !(await window.gitReport.terminalClose(id))?.ok) throw new Error('会话未关闭')
  } catch {
    pane.closing = false
    ElMessage.error('关闭终端失败，请重试')
    if (document.activeElement === document.body) nextTick(focusActivePane)
    return
  }
  // 等待后台关闭期间可能已换位，按窗格标识删除。
  const position = panes.value.indexOf(pane)
  if (position < 0) return
  const current = panes.value[activeIndex.value]
  const needsFocus = current === pane && (document.activeElement === document.body ||
    document.activeElement?.closest('.term-pane')?.dataset.paneId === pane.paneId)
  panes.value.splice(position, 1)
  activeIndex.value = current === pane ? Math.max(0, Math.min(position, panes.value.length - 1)) : Math.max(0, panes.value.indexOf(current))
  // 若关闭完成前已切走，原视图的布局监听已停止。
  if (dropDisposed) {
    resetSizes()
    writeLayout()
  } else if (needsFocus) nextTick(focusActivePane)
}

/** 子组件回传会话状态（含进程退出），落到对应窗格 */
function onSession(payload) {
  const pane = panes.value.find((p) => p.paneId === payload.paneId)
  if (!pane) return
  Object.assign(pane, payload)
}

watch(() => panes.value[activeIndex.value]?.projectId, id => {
  state.terminal.focusedProjectId = id || ''
}, { immediate: true })

function onShellChange({ paneId, shellId }) {
  const pane = panes.value.find((p) => p.paneId === paneId)
  if (pane) pane.shellId = shellId
}

// 标题与分隔条使用指针捕获，拖出窗格时仍可继续操作。文件拖放由宿主独立处理。
let gesture = null
const movingId = ref('')
const targetId = ref('')

function startSwap(id, event) {
  if (panes.value.length < 2 || event.button !== 0 || !event.isPrimary) return
  event.currentTarget.setPointerCapture(event.pointerId)
  gesture = { pointer: event.pointerId, id, x: event.clientX, y: event.clientY }
}

function swapPanes(from, to) {
  const list = [...panes.value]
  if (from === to || !list[from] || !list[to]) return
  const pane = list[from]
  list[from] = list[to]
  list[to] = pane
  panes.value = list
  activeIndex.value = to
}

function moveByKey(index, event) {
  const key = event.key
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return
  event.preventDefault()
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
  const reverse = key === 'ArrowLeft' || key === 'ArrowUp'
  const { cells } = layout.value
  const a = cells[index]
  const to = cells.findIndex(b => horizontal
    ? (reverse ? b.x + b.w === a.x : a.x + a.w === b.x) && a.y < b.y + b.h && b.y < a.y + a.h
    : (reverse ? b.y + b.h === a.y : a.y + a.h === b.y) && a.x < b.x + b.w && b.x < a.x + a.w)
  if (to === -1) return
  const title = event.currentTarget
  swapPanes(index, to)
  nextTick(() => title.focus())
}

function dividerPercent({ axis, index }) {
  const shares = axis === 'v' ? shownColumns.value : shownRows.value
  return Math.round(100 * shares.slice(0, index + 1).reduce((sum, value) => sum + value, 0))
}

function resizeInfo({ axis, index }) {
  const vertical = axis === 'v'
  const target = vertical ? columnWidths : rowHeights
  const preview = vertical ? previewColumns : previewRows
  // 小窗口下 minmax 可能已撑开某列，以实际像素为起点，避免首次拖动时跳变。
  const style = getComputedStyle(gridRef.value)
  const tracks = (vertical ? style.gridTemplateColumns : style.gridTemplateRows).split(' ').map(parseFloat)
  const size = Math.max(1, tracks.reduce((sum, px) => sum + px, 0))
  const start = tracks.map(px => px / size)
  return { target, preview, start, index, size, vertical }
}

function resizedTracks({ start, index, size, vertical }, delta) {
  const pair = start[index] + start[index + 1]
  const min = Math.min(pair / 2, (vertical ? 160 : 96) / size)
  const value = Math.min(Math.max(start[index] + delta / size, min), pair - min)
  if (Math.abs(value - start[index]) * size < 0.1) return null
  const next = [...start]
  next[index] = value
  next[index + 1] = pair - value
  return next
}

function startResize(sep, event) {
  if (event.button !== 0 || !event.isPrimary) return
  event.currentTarget.setPointerCapture(event.pointerId)
  gesture = { pointer: event.pointerId, x: event.clientX, y: event.clientY, ...resizeInfo(sep) }
  // 拖动时焦点仍在终端，须在 xterm 收到 Esc 前取消，避免把按键发给正在运行的任务。
  window.addEventListener('keydown', cancelResizeOnEscape, true)
}

function cancelResizeOnEscape(event) {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  cancelPointer()
}

function resizeByKey(sep, event) {
  if (gesture) return
  const keys = sep.axis === 'v' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
  if (!keys.includes(event.key)) return
  event.preventDefault()
  const info = resizeInfo(sep)
  const next = resizedTracks(info, event.key === keys[0] ? -16 : 16)
  if (next) info.target.value = next
}

function movePointer(event) {
  if (gesture?.pointer !== event.pointerId) return
  const dx = event.clientX - gesture.x
  const dy = event.clientY - gesture.y
  if (!gesture.id) {
    gesture.preview.value = resizedTracks(gesture, gesture.vertical ? dx : dy)
    return
  }
  if (!movingId.value && Math.hypot(dx, dy) < 5) return
  movingId.value = gesture.id
  const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest('.term-pane')
  const id = hit?.dataset.paneId
  targetId.value = id && id !== gesture.id ? id : ''
}

function finishPointer(event) {
  if (gesture?.pointer !== event.pointerId) return
  if (!gesture.id) {
    movePointer(event)
    if (gesture.preview.value) gesture.target.value = gesture.preview.value
  } else if (movingId.value) {
    movePointer(event)
    const from = panes.value.findIndex(pane => pane.paneId === movingId.value)
    const to = panes.value.findIndex(pane => pane.paneId === targetId.value)
    swapPanes(from, to)
    if (from >= 0 && to >= 0) nextTick(focusActivePane)
  }
  cancelPointer()
}

function cancelPointer() {
  window.removeEventListener('keydown', cancelResizeOnEscape, true)
  if (gesture?.preview) gesture.preview.value = null
  gesture = null
  movingId.value = ''
  targetId.value = ''
}

// ─── 布局持久化：任何结构性变化都落盘（项目、shell、分屏方式、列宽行高） ───
let saveTimer = null
/** 恢复期间抑制落盘：恢复顺带会改分屏方式/列宽，若因此写盘，
 *  会把「因项目当前不可用而跳过的窗格」覆盖成永久丢失 */
let restoring = false

function buildLayout() {
  return {
    gridMode: gridMode.value,
    // 轨道比例按实际轨道数存（「上下」4 窗格就是 4 个数），数量随分屏方式变化。
    // 必须浅拷贝成普通数组：Vue 的响应式数组是 Proxy，直接传进 contextBridge
    // 暴露的接口会在克隆阶段抛 "An object could not be cloned"（preload 的 toPlain 拦不住）
    columnWidths: [...columnWidths.value],
    rowHeights: [...rowHeights.value],
    panes: panes.value.map((p) => ({
      // 会话归属：同一项目可以开多个窗格，恢复时靠这个 id 各自认回自己的 pty
      paneId: p.paneId,
      projectId: p.projectId,
      shellId: p.shellId,
      title: '',
      width: 0.5,
    })),
  }
}

/** 立即落盘（切页/卸载时用，绕过 400ms 防抖） */
function writeLayout() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null }
  window.gitReport.terminalLayoutSave(buildLayout()).catch(() => {})
}

function scheduleSave() {
  if (restoring) return
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(writeLayout, 400)
}

watch(
  [
    // paneId 也要进 key：同一个项目的两个窗格，项目与 shell 完全相同，只靠它们区分不出变化
    () => panes.value.map((p) => `${p.paneId}:${p.projectId}:${p.shellId}`).join('|'),
    gridMode,
    columnWidths,
    rowHeights,
  ],
  scheduleSave,
  { deep: true },
)

/** 启动恢复：读上次布局 → 只保留项目仍存在且有本地目录的窗格 */
async function restoreLayout() {
  const res = await window.gitReport.terminalLayoutGet().catch(() => null)
  const saved = res?.layout
  if (dropDisposed || !saved?.panes?.length) return
  // 从空插件清单直接添加终端时，项目请求可能仍在途中。复用该请求再判断项目是否存在。
  if (state.projects.loading && saved.panes.some(p => p.projectId !== DEFAULT_PROJECT_ID)) {
    await loadProjects()
    if (dropDisposed) return
  }
  restoring = true
  try {
    const restored = []
    let missing = 0
    const seen = new Set()
    for (const item of saved.panes) {
      const isDefault = item.projectId === DEFAULT_PROJECT_ID
      const project = isDefault
        ? DEFAULT_PROJECT
        : state.projects.items.find((p) => p.id === item.projectId)
      if (!project || (!isDefault && !project.localPath)) { missing += 1; continue }
      const pane = makePane(project, item)
      // 同一项目可以有多个窗格，但 paneId 必须唯一：布局被改坏出现重复 id 时，
      // 两个窗格会认回同一个 pty（输出互串），给后来者补一个新 id
      if (seen.has(pane.paneId)) pane.paneId = newPaneId()
      seen.add(pane.paneId)
      // 上次的 shell 选择也要恢复（该 id 在当前机器上不存在时回落自动）
      if (item.shellId && shellOptions.value.some((o) => o.id === item.shellId)) pane.shellId = item.shellId
      restored.push(pane)
    }
    gridMode.value = layoutMode(saved.gridMode)
    panes.value = restored
    columnWidths.value = fitShares(saved.columnWidths, layout.value.columns)
    rowHeights.value = fitShares(saved.rowHeights, layout.value.rows)
    if (missing) ElMessage.warning(`上次有 ${missing} 个窗格的项目已不可用，已跳过`)
  } finally {
    // 等 watch 回调跑完再解除抑制：恢复动作本身不落盘，避免把跳过的窗格写没
    await nextTick()
    restoring = false
  }
}

/** 重新进入本视图：窗格对象还在 store 里（会话也在主进程活着），
 *  只需把运行期字段清回初值——每个窗格会重新 attach 自己的会话并回放缓冲
 *  （切走期间的输出都在，画面照旧连上）。
 *  必须放在 onBeforeMount：子组件的挂载钩子早于父组件的 onMounted，
 *  放到 onMounted 再清就来不及了（窗格会拿着过期的 sessionId 直接跳过 attach） */
onBeforeMount(() => {
  if (!panes.value.length) return
  pruneMissingProjects()
  for (const pane of panes.value) Object.assign(pane, IDLE_PANE)
})

onMounted(async () => {
  const opt = await window.gitReport.terminalShellOptions().catch(() => null)
  if (dropDisposed) return
  shellOptions.value = opt?.options || []
  void setupFileDrop()
  // 首次进入才从磁盘恢复布局；切页回来直接复用内存里的窗格（id 不变才能认回会话）
  if (!panes.value.length) await restoreLayout()
  if (dropDisposed) return
  restoreDone.value = true
  await nextTick()
  activeIndex.value = Math.max(0, Math.min(activeIndex.value, panes.value.length - 1))
  // 从项目页「在终端工作台打开」跳转过来：优先聚焦该项目
  const wantId = state.terminal.pendingFocusProjectId
  state.terminal.pendingFocusProjectId = ''
  if (wantId) focusProject(wantId)
})

/** 切到其他页面会卸载本视图：立即落盘（不等 400ms 防抖）。
 *  否则「改完布局就切页、紧接着关掉应用」时，防抖里那次改动会随进程一起消失 */
onBeforeUnmount(() => {
  dropDisposed = true
  dropPaneId.value = ''
  if (unlistenFileDrop) { unlistenFileDrop(); unlistenFileDrop = null }
  cancelPointer()
  if (saveTimer) writeLayout()
})

/** 项目被删除时同步移除对应窗格，避免留一个死窗格（切页回来时也要再剪一次：
 *  本视图不在场时删掉的项目，没有 watcher 替它收尾） */
function pruneMissingProjects() {
  // 项目列表正在加载/尚未就绪时不能剪：此时 items 为空，会把窗格全部误删
  if (state.projects.loading) return
  const ids = new Set(state.projects.items.map((p) => p.id))
  const kept = panes.value.filter((p) => p.projectId === DEFAULT_PROJECT_ID || ids.has(p.projectId))
  if (kept.length === panes.value.length) return
  for (const pane of panes.value) {
    if (pane.projectId !== DEFAULT_PROJECT_ID && !ids.has(pane.projectId) && pane.sessionId) {
      window.gitReport.terminalClose(pane.sessionId).catch(() => {})
    }
  }
  const current = panes.value[activeIndex.value]
  panes.value = kept
  activeIndex.value = Math.max(0, kept.indexOf(current))
}

watch(() => state.projects.items.map((p) => p.id).join('|'), pruneMissingProjects)

/** 切到指定项目：已有窗格则聚焦第一个，没有则新增一个
 *  （同一项目可以开多个窗格，但「从项目页切过来」的语义是定位，不再叠加新窗格） */
function focusProject(projectId) {
  const project = state.projects.items.find((p) => p.id === projectId)
  if (!project?.localPath) {
    ElMessage.warning('该项目未关联本地目录，无法打开终端')
    return
  }
  const index = panes.value.findIndex((p) => p.projectId === projectId)
  if (index >= 0) {
    activeIndex.value = index
    nextTick(focusActivePane)
    return
  }
  addPane(projectId)
}
</script>

<style scoped>
/* 工具栏交给顶栏，工作区铺满窗口，窗格之间只留可拖动的分隔线。 */
.terminal-page {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface);
}

.terminal-topbar-page { justify-content: space-between; }
.terminal-pane-total { font-variant-numeric: tabular-nums; }
.terminal-toolbar { display: flex; align-items: center; gap: 18px; }
.terminal-grid.is-moving { user-select: none; cursor: grabbing; }
.terminal-add-button { font-weight: 600; }
.terminal-layout-control { gap: 2px; flex-wrap: nowrap; }
.terminal-layout-control :deep(.el-radio-button__inner) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  min-width: 36px;
  padding: 0 7px;
  color: var(--text-muted);
  border-radius: 5px;
}
.terminal-layout-control :deep(.el-radio-button:not(.is-disabled) .el-radio-button__inner:hover) {
  background: var(--surface-subtle);
}
.terminal-layout-control :deep(.el-radio-button .el-radio-button__original-radio:focus-visible + .el-radio-button__inner) {
  outline-color: transparent;
  background: var(--accent-soft);
}
@media (forced-colors: active) {
  .terminal-layout-control :deep(.el-radio-button .el-radio-button__original-radio:focus-visible + .el-radio-button__inner) {
    outline-color: Highlight;
  }
}
/* 下划线与选中颜色并用，和侧栏一样不包外框。 */
.terminal-layout-control :deep(.is-active .el-radio-button__inner::after) {
  content: '';
  position: absolute;
  inset: auto 9px 0;
  height: 2px;
  background: currentColor;
  border-radius: 1px;
}
.grid-icon { display: block; width: 21px; height: 16px; fill: currentColor; }
.terminal-layout-control :deep(.is-active .grid-icon rect:not(:first-child)) { opacity: .65; }

/* 没有项目时菜单仅占一行，长名称省略，计数始终可见。 */
.terminal-project-menu { min-width: 216px; max-width: min(360px, 75vw); }
.terminal-project-name { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pane-count {
  flex-shrink: 0;
  margin-left: auto;
  padding-left: 16px;
  color: var(--text-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.terminal-empty {
  margin: auto;
  padding-bottom: 64px;
  font-size: 13px;
  color: var(--text-muted);
}

/* 平铺网格：间隙由分隔条填充，分隔条本身可拖拽。
   --splitter-hit 同时决定间隙宽度与分隔条命中区，两者必须一致：
   分隔条只有正好压在间隙上，才不会侵占两侧窗格的鼠标事件。 */
.terminal-grid {
  --splitter-hit: 7px;
  overflow: auto;
  flex: 1;
  min-height: 0;
  display: grid;
  /* 轨道尺寸必须立即生效。系统减少动画时全局的极短过渡也会令首帧按旧列宽建会话。 */
  transition-property: none;
  gap: var(--splitter-hit);
  background: #12161d;
  grid-auto-rows: minmax(96px, 1fr);
  grid-auto-columns: minmax(160px, 1fr);
}

/* 分隔条：只占间隙那一小条，hover 时高亮提示可拖动 */
.term-splitter {
  position: relative;
  touch-action: none;
  z-index: 2;
  background: transparent;
}

.term-splitter::before { content: ''; position: absolute; background: #303944; }
.term-splitter--v::before { width: 1px; inset: 0 auto 0 50%; }
.term-splitter--h::before { height: 1px; inset: 50% 0 auto; }
.term-splitter:focus-visible { outline: 2px solid transparent; outline-offset: -2px; }

/* 竖向：占左侧那一列，向右溢出一个间隙宽，正好压在两列之间 */
.term-splitter--v {
  align-self: stretch;
  justify-self: end;
  width: var(--splitter-hit);
  margin-right: calc(-1 * var(--splitter-hit));
  cursor: col-resize;
}

/* 横向：占上方那一行，向下溢出一个间隙高，正好压在两行之间 */
.term-splitter--h {
  justify-self: stretch;
  align-self: end;
  height: var(--splitter-hit);
  margin-bottom: calc(-1 * var(--splitter-hit));
  cursor: row-resize;
}

.term-splitter::after {
  content: '';
  position: absolute;
  inset: 0;
  margin: auto;
  background: var(--line-strong);
  opacity: 0;
  transition: opacity .15s ease;
}

.term-splitter--v::after {
  width: 2px;
  height: 100%;
}

.term-splitter--h::after {
  width: 100%;
  height: 2px;
}

.term-splitter:hover::after, .term-splitter:focus-visible::after {
  opacity: 1;
  background: var(--brand-accent);
}

/* 网格里的窗格自己撑满单元格 */
.terminal-grid :deep(.term-pane) {
  min-width: 0;
  min-height: 0;
}
</style>
