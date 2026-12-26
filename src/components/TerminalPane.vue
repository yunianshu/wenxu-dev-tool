<template>
  <div class="term-pane" :class="{ 'is-focused': focused, 'is-dead': pane.exited, 'is-drop-target': dropTarget }" @mousedown="emit('focus')" @focusin="emit('focus')">
    <header class="term-pane-head" :aria-busy="busy">
      <span class="term-dot" :class="statusClass" role="img" :aria-label="statusText" :title="statusText" />
      <button type="button" class="term-pane-title" :class="{ movable }"
        :title="titleHint" :aria-label="titleHint"
        @pointerdown="emit('move-start', $event)" @keydown="movable && emit('move-key', $event)" @click="focusTerminal">
        <strong>{{ currentDirName }}</strong>
        <small v-if="projectHint">{{ projectHint }}</small>
      </button>
      <div class="term-pane-actions">
        <el-dropdown v-if="shellOptions.length > 1" trigger="click" size="small" :disabled="busy" @command="restartWith">
          <button type="button" class="term-mini term-shell" :disabled="busy"
            :title="shellHint" :aria-label="shellHint">
            <span>{{ shellName }}</span><el-icon><ArrowDown /></el-icon>
            <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5">
              <path d="m2 3 5 5-5 5m6 0h6" />
            </svg>
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-for="opt in shellOptions" :key="opt.id" :command="opt.id">
                {{ opt.label }}
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <button v-if="!error && !pane.exited" type="button" class="term-mini" :disabled="busy" title="重新打开该项目的会话" @click="ensureSession({ reopen: true })">
          <el-icon><Refresh /></el-icon>
        </button>
        <button type="button" class="term-mini" :disabled="busy" title="关闭这个窗格" @click="emit('close')">
          <el-icon><Close /></el-icon>
        </button>
      </div>
    </header>
    <div ref="hostRef" class="term-host">
      <div ref="fitHostRef" class="term-fit" :inert="!ready" />
      <div v-if="!busy && (error || pane.exited)" class="term-overlay" role="status">
        <p>{{ error || (pane.exitCode == null ? '会话已结束' : `已退出（退出码 ${pane.exitCode}）`) }}</p>
        <button type="button" class="term-retry" @click="ensureSession({ reopen: true })">{{ error ? '重试' : '重新打开' }}</button>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * 终端窗格 —— 一个窗格一个 xterm 视图
 *
 * 生命周期要点：
 * - 视图只订阅自己 sessionId 的数据；切页时本组件卸载（pty 会话留在主进程），
 *   切回来重新挂载 → attach 取回缓冲输出 → 画面恢复
 * - 会话按 paneId 归属：同一个项目可以开多个窗格，各自认回自己的 pty
 * - 会话创建/附加在挂载时自动完成；退出后提供「重新打开」而不是自动重启，
 *   避免 dev server 崩溃后无限重启
 */
import { computed, onBeforeUnmount, onMounted, ref, watch, nextTick } from 'vue'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { ElMessage } from 'element-plus'
import { ArrowDown, Close, Refresh } from '@element-plus/icons-vue'
import '@xterm/xterm/css/xterm.css'
import { terminalFontStack } from '../utils/ui-prefs'
import { applyTerminalUnicode } from '../utils/terminal-unicode'

const props = defineProps({
  pane: { type: Object, required: true },        // { projectId, projectName, cwd, sessionCwd?, shellId, sessionId, shellLabel, exited, exitCode }
  focused: { type: Boolean, default: false },
  closing: { type: Boolean, default: false },
  movable: { type: Boolean, default: false },
  /** 拖入文件时悬停在本窗格：只做视觉提示，落点由父组件的 Tauri 拖放事件判定 */
  dropTarget: { type: Boolean, default: false },
  shellOptions: { type: Array, default: () => [] },
  /** 终端字号（px），由「设置 → 界面偏好」统一调整 */
  fontSize: { type: Number, default: 13 },
  fontFamily: { type: String, default: '' },
})
const emit = defineEmits(['focus', 'close', 'session', 'update:shell', 'move-start', 'move-key'])

const hostRef = ref(null)
const fitHostRef = ref(null)
const error = ref('')
const connecting = ref(true)
const busy = computed(() => connecting.value || props.closing)
const ready = computed(() => !busy.value && !error.value && !props.pane.exited && !!props.pane.sessionId)
// 会话的实时目录：shell 里 cd 后由主进程经 OSC 7 / OSC 9;9 上报（sessionCwd），
// 没上报过就回落到窗格绑定的项目目录（pane.cwd）。两者分开存：pane.cwd 是窗格
// 归属（项目目录改了要重开会话），不能被 cd 改写，否则挂载期的「目录变化→重开」
// watch 会误判成项目目录变更把会话关掉
const displayCwd = computed(() => props.pane.sessionCwd || props.pane.cwd || '')
const currentDirName = computed(() => displayCwd.value.split(/[\\/]/).filter(Boolean).at(-1) || props.pane.projectName || '未命名项目')
// 同名项目只显示一次目录；切换目录后仍能看出这一格属于哪个项目。
const projectHint = computed(() => {
  const project = props.pane.projectName || ''
  const normalize = name => name.toLowerCase().replace(/[\s._-]/g, '')
  return props.pane.cwd && normalize(project) !== normalize(currentDirName.value) ? project : ''
})
const titleHint = computed(() => [
  displayCwd.value || currentDirName.value, projectHint.value, props.movable && '拖动或用方向键交换窗格',
].filter(Boolean).join('\n'))
const shellName = computed(() => (props.pane.shellLabel || '自动').replace(/^Windows PowerShell /, 'PowerShell '))
const shellHint = computed(() => `切换终端，当前为 ${props.pane.shellLabel || '自动'}`)
const statusClass = computed(() => {
  if (busy.value) return 'is-pending'
  if (error.value) return 'is-error'
  if (props.pane.exited) return 'is-dead'
  return ready.value ? 'is-live' : 'is-pending'
})
const statusText = computed(() => props.closing ? '正在关闭' : ({
  'is-pending': '正在连接', 'is-error': '连接失败', 'is-dead': '会话已结束', 'is-live': '已连接',
})[statusClass.value])

let term = null
let fitAddon = null
let observer = null
let disposers = []
let fitTimer = null
/** attach 回放到达前先清屏，避免「实时数据 + 缓冲快照」重复显示 */
let pendingReplay = false
/**
 * 会话创建代际：卸载或重开会话都令在途请求作废。
 * 不作废就会留下「无人认领的 pty 会话」——窗格已关闭 / 已重开，迟到的 sessionId
 * 只被 emit 出去、没有窗格持有它，进程一直挂着，直到主进程 12 个会话上限后新终端全部失败。
 */
let sessionToken = 0
let disposed = false

// ─── 输出合并批写（防 TUI 帧被拆碎渲染） ───
// ConPTY 会把 TUI（codex 等 ratatui 应用）的一帧重绘拆成多个小包送来，实测帧内
// 间隔 p50=14ms / p90=34ms / 最长 78ms。逐包 write 会让 xterm 在包与包之间把
// 「帧中间的过渡态」真实画出来：codex 每帧多次 hide/show 光标，部分包以
// 「光标停在跳板位置（如行首左边缘）+ 显示」结尾，要等 3~80ms 后的下一个包
// 才落回输入框——被渲染出来就是用户看到的「光标漂移闪烁」（codex 上游
// #9081/#21828 每帧翻转可见性放大了它，Windows Terminal 同样受影响）。
// 这里把输出攒起来批写：TUI 帧滚动合并，一帧只解析/渲染一次，光标只呈现帧末
// 的合法状态（输入框插入点，与 Windows Terminal 的观感一致）。窗口按节奏自适应：
// 距上一帧 ≤300ms 是机器连发（spinner/流式重绘，帧距实测 12~80ms），用 120ms
// 滚动窗口把帧内撕裂全部吸收；孤立帧是人的打字回显（codex 输入框每键一帧），
// 只合并 25ms，回显手感不变。普通日志/回显不含可见性序列，12ms 快速刷。
const FLUSH_IDLE_MS = 12
const TUI_BURST_GAP_MS = 300
const TUI_BURST_HOLD_MS = 120
const TUI_LONE_HOLD_MS = 25
const FLUSH_HOLD_CAP_MS = 250
const FLUSH_MAX_BYTES = 256 * 1024
/** TUI 帧成分：光标可见性翻转 / 同步输出开关 / DECSCUSR。同步块若被当成普通
 *  内容走 12ms 快速通道，会在帧内提前切批，把「光标停在跳板位」的 A 块单独
 *  渲染出来（实测 38.9% 样本闪跳），必须与可见性序列同等待遇 */
const TUI_FRAME_RE = /\x1b\[\?(?:25[hl]|2026[hl])|\x1b\[\d* q/
let pendingChunks = []
let pendingBytes = 0
let flushAt = 0
let flushTimer = null
let holdStart = 0
let lastTuiChunkAt = 0

function flushPendingOutput() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
  flushAt = 0
  if (!pendingChunks.length || !term) return
  const batch = pendingChunks.join('')
  pendingChunks = []
  pendingBytes = 0
  if (pendingReplay) { term.reset(); pendingReplay = false }
  term.write(batch)
}

/** 丢弃未渲染的输出：会话重开/换绑时调用，避免旧会话的残尾印到新画面上 */
function discardPendingOutput() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null }
  flushAt = 0
  pendingChunks = []
  pendingBytes = 0
}

function queueOutput(data) {
  if (!data || !term) return
  // 帧边界：新的同步输出块 = 上一帧已完整发出，先刷出上一批（批尾 = 上一帧的
  // 帧末状态 = 光标落位），当前帧从空批开始攒。若按纯时间上限切批，切分点会
  // 锁相落在「帧间过渡态」（光标停在跳板位）之后，批尾 junk 被照常渲染——
  // 实测 8Hz 帧流下 100% 的批次都以 junk 块收尾，时间上限必须让位于帧边界。
  // 边界可能不在 chunk 头部：ConPTY 实测会把「上一帧落位块 + 下一帧 2026h」
  // 合并成一个 chunk 送达，所以在 chunk 内部找边界切开，界前归上一帧
  if (pendingChunks.length) {
    const idx = data.indexOf('\x1b[?2026h')
    if (idx > 0) {
      pendingChunks.push(data.slice(0, idx))
      pendingBytes += idx
      flushPendingOutput()
      data = data.slice(idx)
    } else if (idx === 0) {
      flushPendingOutput()
    }
  }
  const now = Date.now()
  if (!pendingChunks.length) holdStart = now
  pendingChunks.push(data)
  pendingBytes += data.length
  // 日志洪水不等合并窗口，立即落给 xterm（上限只可能被无渲染的极端场景触发）
  if (pendingBytes >= FLUSH_MAX_BYTES) { flushPendingOutput(); return }
  // 含 TUI 帧成分（可见性翻转/同步块/DECSCUSR）→ 整帧重绘的一部分：burst 节奏
  // 下延长合并窗口等帧的后续块到齐；持续帧流最多推到 holdStart+CAP，保证画面
  // 总会跟上。帧的收尾由上面的帧边界 junction 保证（批尾 = 帧末落位）
  if (TUI_FRAME_RE.test(data)) {
    const burst = lastTuiChunkAt && now - lastTuiChunkAt <= TUI_BURST_GAP_MS
    flushAt = Math.min(Math.max(flushAt, now + (burst ? TUI_BURST_HOLD_MS : TUI_LONE_HOLD_MS)), holdStart + FLUSH_HOLD_CAP_MS)
    lastTuiChunkAt = now
  } else {
    flushAt = flushAt || now + FLUSH_IDLE_MS
  }
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = setTimeout(flushPendingOutput, Math.max(1, flushAt - Date.now()))
}

function reportSession(patch) {
  emit('session', { paneId: props.pane.paneId, ...patch })
}

/** 终端选区复制：xterm 不内置剪贴板行为，宿主要自己把选区写进系统剪贴板 */
function copySelection() {
  const text = term?.getSelection?.() || ''
  if (!text) return
  window.gitReport.copyText(text).catch(() => {})
}

/** 终端粘贴：应用移除了菜单栏，Electron 无菜单时浏览器不会派发原生 paste 事件，
 *  Ctrl+V 放行只会被 xterm 翻成 0x16 发给 pty（表现为粘贴毫无反应）。
 *  这里自己读系统剪贴板喂给 term.paste —— 它与原生 paste 走同一链路，
 *  会按程序请求的 bracketed paste mode 包裹 200~/201~（kimi 等 TUI 依赖此语义） */
async function pasteFromClipboard() {
  try {
    const sid = props.pane.sessionId
    const text = await window.gitReport.readText()
    if (text && ready.value && sid === props.pane.sessionId) term?.paste(text)
  } catch { /* 剪贴板读取失败保持静默，不打断终端 */ }
}

function focusTerminal() {
  if (!term || !ready.value) return false
  term.focus()
  return true
}

/**
 * 从资源管理器拖入的文件路径：含空白或 shell 元字符时加双引号，
 * 多个路径以空格分隔。走 term.paste 与粘贴同一条链路，
 * 由程序自己请求的 bracketed paste mode（kimi 等 TUI）决定是否包裹。
 * 返回是否真的插入了（窗格已退出或视图未就绪时会失败，由父组件决定提示与否）。
 */
function shellQuotePath(p) {
  const text = String(p || '')
  return /[\s"'`$&|<>^()%!]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function insertPaths(paths) {
  if (!Array.isArray(paths) || !paths.length || !focusTerminal()) return false
  term.paste(paths.map(shellQuotePath).join(' '))
  return true
}

defineExpose({ insertPaths, focusTerminal })

/**
 * 复制/粘贴键约定（对齐 Windows Terminal）：
 * - Ctrl/Cmd+C 有选区 → 复制；无选区 → 照常发 ^C 中断进程
 * - Ctrl+Insert、Ctrl/Cmd+Shift+C → 无论有没有选区都执行复制
 * - Ctrl/Cmd+V、Ctrl+Shift+V、Shift+Insert → 粘贴（无菜单 Electron 不派发原生 paste，必须拦截自绘）
 * - Ctrl+Enter、Shift+Enter → 发 LF 换行（见下）
 */
function handleTermKey(ev) {
  if (!ev || ev.type !== 'keydown') return true
  const ctrl = ev.ctrlKey || ev.metaKey
  // 拦截的键要显式 preventDefault：customKeyEventHandler 返回 false 只是让 xterm
  // 短路（不会 preventDefault），放行默认动作会让 Chromium 再触发一次原生
  // paste/copy（粘贴发两份、空剪贴板也发空 bracketed 包裹都源于此）
  if (ev.code === 'KeyV' && ctrl && !ev.altKey) {
    ev.preventDefault()
    pasteFromClipboard()
    return false
  }
  if (ev.code === 'Insert' && ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
    ev.preventDefault()
    pasteFromClipboard()
    return false
  }
  if (ev.code === 'KeyC' && ctrl && !ev.altKey) {
    if (ev.shiftKey || term?.hasSelection()) {
      copySelection()
      return false
    }
  }
  if (ev.code === 'Insert' && ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey) {
    copySelection()
    return false
  }
  // Ctrl+Enter / Shift+Enter 换行：xterm 的 Enter 分支只区分 altKey，这两组
  // 修饰回车也被翻成 \r，TUI（claude 等）收到 \r 只会提交消息而不是换行。
  // 改发 LF（\n）——即 Claude Code 官方 Ctrl+J 的换行序列，任何 TUI 无需配置；
  // Alt+Enter 不拦，xterm 自带发 ESC+CR，同为 claude 认可的换行键。
  // isComposing 排除中文输入法选词回车（keyCode 229）
  if (ev.code === 'Enter' && !ev.altKey && !ev.metaKey && (ev.ctrlKey || ev.shiftKey) && !ev.isComposing && ev.keyCode !== 229) {
    ev.preventDefault()
    if (!props.pane.exited) term?.input('\n')
    return false
  }
  return true
}

/** 把当前单元格宽度写给 CSS：只含零步进字符的格子要靠它托底到一格（见样式里的 min-width） */
function syncCellWidth() {
  const screen = fitHostRef.value?.querySelector('.xterm-screen')
  if (!screen || !term?.cols) return
  const width = parseFloat(screen.style.width)
  if (width > 0) fitHostRef.value.style.setProperty('--term-cell-w', `${width / term.cols}px`)
}

/** 尺寸适配（防抖：拖动分屏/窗口缩放会连续触发） */
function scheduleFit() {
  if (fitTimer) clearTimeout(fitTimer)
  fitTimer = setTimeout(() => {
    fitTimer = null
    if (!fitAddon || !term || !hostRef.value || !hostRef.value.clientWidth) return
    try { fitAddon.fit() } catch { /* 尺寸过小等场景忽略 */ }
    syncCellWidth()
    const sid = props.pane.sessionId
    if (sid) window.gitReport.terminalResize(sid, term.cols, term.rows).catch(() => {})
  }, 60)
}

/** 字体变化只更新外观，重新适配并同步 pty 行列数，不重建会话。 */
watch(() => [props.fontSize, props.fontFamily], ([size, family]) => {
  if (!term || !size) return
  term.options.fontSize = size
  term.options.fontFamily = terminalFontStack(family)
  scheduleFit()
})

async function ensureSession({ reopen = false, shellId = props.pane.shellId } = {}) {
  const pane = props.pane
  if (disposed || props.closing || (pane.sessionId && !reopen)) return
  const token = ++sessionToken
  const previousFocus = document.activeElement
  connecting.value = true
  error.value = ''
  try {
    if (reopen) {
      if (pane.sessionId) {
        const closed = await window.gitReport.terminalClose(pane.sessionId)
        if (token !== sessionToken) return
        if (!closed?.ok) throw new Error(closed?.error || '关闭原会话失败')
      }
      reportSession({ sessionId: '', sessionCwd: '', shellLabel: '', pid: 0, exited: false, exitCode: null })
      discardPendingOutput()
      term.reset()
    }
    // 先按当前视图尺寸 fit 再建会话：term 刚 open 时是默认 80×24，
    // 用默认尺寸创建的 pty 要等防抖 fit 才会纠正，而那次 fit 的 resize
    // 上报可能早于 sessionId 落位被丢掉（见下方 watch），pty 就停在 80×24，
    // TUI 按旧列宽重绘全部错位（新加窗格显示乱的主因）
    try { fitAddon?.fit() } catch { /* 视图尚未就绪时按默认尺寸创建 */ }
    // 先 attach 已有会话：应用切页前留下的会话要复用，而不是另开一个进程。
    // 只认本窗格自己的会话（paneId 唯一）——一个项目可以开多个窗格，
    // 若按「项目 + 目录」匹配，第二个窗格会 attach 到第一个的 pty，两个视图互串。
    // 也不能拿目录当匹配条件：会话可能被用户 cd 到别的目录（cwd 跟随 shell 实时变），
    // 按目录匹配会把好好活着的会话误判成孤儿关掉
    const existing = await window.gitReport.terminalList()
    if (token !== sessionToken) return
    if (!existing?.ok) throw new Error(existing?.error || '读取终端会话失败')
    const mine = existing.sessions.filter((s) => s.paneId && s.paneId === pane.paneId)
    const hit = mine.find((s) => !s.exited)
    // 本窗格名下其余的只能是已退出未清走的残留，顺手清掉
    for (const stale of mine) {
      if (stale.id !== hit?.id) await window.gitReport.terminalClose(stale.id).catch(() => {})
      if (token !== sessionToken) return
    }
    let session
    if (hit) {
      pendingReplay = true
      const res = await window.gitReport.terminalAttach(hit.id)
      if (token !== sessionToken) return
      if (!res?.ok) throw new Error(res?.error || '恢复会话失败')
      term.reset()
      term.write(res.output || '')
      // 取附加时的目录和退出状态，避免覆盖读取列表后发生的变化。
      session = { ...hit, ...res }
    } else {
      const res = await window.gitReport.terminalCreate({
        paneId: pane.paneId,
        projectId: pane.projectId,
        projectName: pane.projectName,
        cwd: pane.cwd,
        cols: term.cols,
        rows: term.rows,
        shellId,
      })
      if (token !== sessionToken) {
        // 已被卸载或重开取代：就地回收，绝不留无人认领的会话
        if (res?.ok) window.gitReport.terminalClose(res.session.id).catch(() => {})
        return
      }
      if (!res?.ok) throw new Error(res?.error || '创建终端会话失败')
      session = res.session
      // 创建成功后才保存所选终端；失败重试仍沿用原配置。
      if (shellId !== pane.shellId) emit('update:shell', { paneId: pane.paneId, shellId })
    }
    reportSession({
      sessionId: session.id,
      sessionCwd: session.cwd,
      shellLabel: session.shellLabel,
      pid: session.pid,
      exited: !!session.exited,
      exitCode: session.exitCode ?? null,
    })
  } catch (err) {
    if (token !== sessionToken) return
    const message = err?.message || String(err)
    // 关闭失败时原会话仍可用，不清空画面或阻止继续操作。
    if (pane.sessionId && !pane.exited) ElMessage.error(message)
    else error.value = message
  } finally {
    if (token === sessionToken) {
      pendingReplay = false
      connecting.value = false
      // 等待输入区解除 inert。慢启动期间若用户已移到其他控件，不抢走焦点。
      await nextTick()
      const active = document.activeElement
      if (token === sessionToken && props.focused &&
        (active === document.body || active === previousFocus || hostRef.value?.parentElement?.contains(active))) {
        focusTerminal()
      }
    }
  }
}

/** 选择当前正在使用的 shell 只记录偏好，不中断正在运行的命令。 */
function restartWith(shellId) {
  if (busy.value) return
  const selected = props.shellOptions.find(opt => opt.id === shellId)
  if (ready.value && selected?.label === props.pane.shellLabel) {
    if (shellId !== props.pane.shellId) emit('update:shell', { paneId: props.pane.paneId, shellId })
    focusTerminal()
    return
  }
  ensureSession({ reopen: true, shellId })
}

onMounted(async () => {
  term = new Terminal({
    cursorBlink: true,
    fontSize: props.fontSize,
    fontFamily: terminalFontStack(props.fontFamily),
    scrollback: 5000,
    allowProposedApi: true,
    theme: {
      background: '#12161d',
      foreground: '#d7dde8',
      cursor: '#7dd3a0',
      selectionBackground: '#2d3a4d',
    },
  })
  // Windows 会话的排版权在 conhost：让 xterm 的格子与它逐格一致，否则 emoji 之后的内容
  // 与光标整体错位（见 terminal-unicode.js）。必须在写入任何输出之前换表
  applyTerminalUnicode(term)
  fitAddon = new FitAddon()
  term.loadAddon(fitAddon)
  term.attachCustomKeyEventHandler(handleTermKey)
  // 挂在内层适配层上：FitAddon 按父元素 computed 尺寸算行列，直接挂带 padding
  // 的 .term-host 会把 padding 算进可用空间，导致最右几列、最下一行被裁掉
  term.open(fitHostRef.value)
  scheduleFit()

  // 键盘输入原样透传（含 Ctrl+C 等控制字符）；会话不存在时静默丢弃
  term.onData((data) => {
    const sid = props.pane.sessionId
    if (!ready.value) return
    window.gitReport.terminalWrite(sid, data).catch(() => {})
  })

  const offData = window.gitReport.onTerminalData((payload) => {
    if (!payload || payload.sessionId !== props.pane.sessionId) return
    queueOutput(payload.data || '')
  })
  const offExit = window.gitReport.onTerminalExit((payload) => {
    if (!payload || payload.sessionId !== props.pane.sessionId) return
    reportSession({ exited: true, exitCode: payload.exitCode })
  })
  const offClosed = window.gitReport.onTerminalClosed((payload) => {
    if (!payload || payload.sessionId !== props.pane.sessionId) return
    reportSession({ sessionId: '', exited: true, exitCode: null })
  })
  // shell 里 cd → 主进程从输出流解出新目录 → 标题栏路径实时跟上
  const offCwd = window.gitReport.onTerminalCwd((payload) => {
    if (!payload || payload.sessionId !== props.pane.sessionId) return
    if (payload.cwd && payload.cwd !== props.pane.sessionCwd) reportSession({ sessionCwd: payload.cwd })
  })
  disposers = [offData, offExit, offClosed, offCwd]

  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => scheduleFit())
    observer.observe(hostRef.value)
  }
  // 关闭请求期间切走又回来：成功时父组件会移除本格，失败时才需恢复原会话。
  if (props.closing) {
    watch(() => props.closing, () => ensureSession(), { once: true, flush: 'post' })
    return
  }
  await nextTick()
  await ensureSession()
})

/** sessionId 落位后必补一次尺寸上报：挂载期间的 fit 可能早于会话创建/附加（当时
 *  sid 为空，terminalResize 被丢掉），pty 会停在创建时的默认尺寸，之后若视图尺寸
 *  不再变化就永远没人补报 —— TUI 按旧列宽重绘全部错位（新加窗格显示乱的主因） */
watch(() => props.pane.sessionId, (sid) => {
  if (sid) scheduleFit()
})

/** 窗格换了项目/目录（项目页改了本地目录）：旧会话作废，按新项目重开。
 *  只盯 pane.cwd（窗格归属）；shell 里 cd 走的是 sessionCwd，不会触发这里 */
watch(() => props.pane.cwd, (next, prev) => {
  if (!term || !prev || next === prev) return
  ensureSession({ reopen: true })
})

onBeforeUnmount(() => {
  // 只销毁视图，不关闭会话：切页后 CLI 继续在后台跑
  disposed = true
  sessionToken += 1 // 作废在途创建：迟到的会话由 ensureSession 就地回收
  if (fitTimer) clearTimeout(fitTimer)
  discardPendingOutput()
  observer?.disconnect()
  for (const off of disposers) { try { off() } catch { /* noop */ } }
  try { term?.dispose() } catch { /* noop */ }
  term = null
})
</script>

<style scoped>
/* 只改变活动窗格的标题底色，不在终端四周加描边。 */
.term-pane {
  container-type: inline-size;
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #12161d;
}

.term-pane.is-focused .term-pane-head {
  background: #193b3c;
}

/* 拖入文件时只改变底色，不遮挡终端内容。 */
.term-pane.is-drop-target::after {
  content: '';
  position: absolute;
  inset: 0;
  background: rgba(100, 203, 180, 0.08);
  pointer-events: none;
}

.term-pane-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  padding: 0 8px 0 12px;
  height: 34px;
  background: #1c232c;
}

.term-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: #93a1b2;
}

.term-dot.is-live { background: #64cbb4; }
.term-dot.is-dead { background: #ecc064; }
.term-dot.is-error { background: #ff8984; }

.term-pane-title {
  height: 100%;
  align-items: center;
  gap: 9px;
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  text-align: left;
  cursor: pointer;
  display: flex;
  min-width: 0;
  flex: 1;
  line-height: 1.25;
}

.term-pane-title.movable { cursor: grab; touch-action: none; user-select: none; }
.term-pane.is-moving-source .term-pane-title { cursor: grabbing; }
.term-pane.is-moving-source .term-pane-head { opacity: .55; }
.term-pane.is-swap-target::after {
  content: '';
  position: absolute;
  inset: 0;
  background: rgb(60 191 166 / 12%);
  pointer-events: none;
}
.term-pane.is-swap-target .term-pane-head { background: #214946; }

.term-pane-title strong,
.term-pane-title small,
.term-shell > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.term-pane-title strong {
  font-size: 13px;
  font-weight: 600;
  color: #edf2f5;
}

.term-pane-title small {
  max-width: 40%;
  font-size: 12px;
  color: #adbbc9;
}

.term-pane.is-focused .term-pane-title strong { color: #eafffa; }
.term-pane.is-focused .term-pane-title small { color: #afccc9; }

.term-pane-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.term-mini {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: #b8c6d4;
  font-size: 14px;
  cursor: pointer;
}

.term-shell { width: auto; max-width: 140px; padding: 0 5px; font-size: 12px; }
.term-shell > .el-icon { flex-shrink: 0; }
.term-shell > svg { display: none; width: 14px; height: 14px; }
.term-mini:disabled { cursor: default; opacity: .55; }
.term-mini:enabled:hover, .term-retry:hover {
  background: rgb(255 255 255 / 10%);
  color: #fff;
}
:is(.term-pane-title, .term-mini, .term-retry):focus-visible {
  outline: 2px solid transparent;
  outline-offset: -2px;
  box-shadow: inset 0 -2px #64cbb4;
}
@media (forced-colors: active) {
  :is(.term-pane-title, .term-mini, .term-retry):focus-visible { outline-color: Highlight; }
}

/* 依据窗格本身切换标题密度，最窄时仍给拖动和每个操作保留命中区。 */
@container (max-width: 448px) {
  .term-pane-title small { display: none; }
}
@container (max-width: 364px) {
  .term-pane-head { padding: 0 4px 0 8px; gap: 6px; }
  .term-shell { width: 26px; padding: 0; }
  .term-shell > span, .term-shell > .el-icon { display: none; }
  .term-shell > svg { display: block; }
}
@container (max-width: 215px) {
  .term-pane-head { padding: 0 4px 0 6px; gap: 4px; }
  .term-mini { width: 24px; height: 24px; }
}

.term-host {
  position: relative;
  flex: 1;
  min-height: 0;
  padding: 6px 8px 8px;
  overflow: hidden;
}

/* xterm 的挂载层：无 padding，FitAddon 按它的尺寸算行列才不会被 host 的
   padding 撑大（否则画布比可视区大，最右/最下内容被裁） */
.term-fit {
  width: 100%;
  height: 100%;
}

/* conhost 给变体选择符（FE0F）、ZWJ 这类零步进字符各留一格，xterm 的 DOM 渲染器靠
   letter-spacing 把每个格子撑到列宽，但浏览器不给这类字符算字距：只含它们的 span 会塌成
   0 宽，右边的格子整体左移（「❤️」「☕️」后面的光标与边框错位）。托底到一格：
   留 0.5px 余量，保证不比正常的单格 span 宽，不会逐格累积。
   连续多个这类格子会被 xterm 合并进同一个 span，只托得住一格——只出现在
   连续零步进字符（ZWJ 紧跟 VS16、旗帜的 tag 序列）里，属 conhost 与 TUI 排版本就对不上的场景 */
.term-host :deep(.xterm-rows span) {
  min-width: calc(var(--term-cell-w, 0px) - 0.5px);
}

/* xterm 自带样式：确保它撑满宿主容器 */
.term-host :deep(.xterm) {
  height: 100%;
}

.term-host :deep(.xterm-viewport) {
  background: transparent !important;
}

.term-overlay {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 10px;
  background: rgba(18, 22, 29, .94);
  color: #d7dde8;
  font-size: 13px;
  text-align: center;
}

.term-overlay p {
  margin: 0;
  line-height: 18px;
  overflow: auto;
  overflow-wrap: anywhere;
  max-width: 100%;
}

.term-retry {
  flex: 0 0 26px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: #81d8c2;
  font-size: 13px;
  cursor: pointer;
}

</style>
