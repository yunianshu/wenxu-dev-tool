/**
 * Harness 的 Windows 兼容补丁（构建期与运行时热更新共用同一份实现）
 *
 * 为什么需要：dsh 的 Windows Job 子进程路径用 CreateProcessW 创建目标进程（pwsh 等）
 * 时不带 CREATE_NO_WINDOW，而内置运行时以 ELECTRON_RUN_AS_NODE 跑 dsh——进程链上
 * 没有任何控制台，Windows 只能为每个控制台程序新分配一个，默认终端（Windows Terminal）
 * 就会弹窗：Harness 会话每执行一次命令弹一个空白终端窗口。
 *
 * 补丁给三处创建标志位补上 CREATE_NO_WINDOW(0x08000000)：
 *   - 普通目标 CreateProcessW：   1028（SUSPENDED|UNICODE_ENV）→ 134218756
 *   - 受限令牌 Job：              4（SUSPENDED）→ 134217732
 *   - 受限令牌探测（管道版）：    0 → 134217728
 *
 * 期望字面量必须恰好命中 1 次，否则抛错：dsh 升级若改了这三处代码，构建（或热更新）
 * 会直接失败而不是静默出一个带弹窗问题的版本。
 */
const fs = require('fs')
const path = require('path')

/**
 * 沿用已有的 Windows 补丁号，v2 增加交付卡片菜单定位修复。写进随包版本标记与热更新标记，
 * 值不同会触发客户端重新解包/拒绝复用旧树。
 */
const WIN32_NO_WINDOW_PATCH = process.platform === 'win32' ? 2 : 1

/** 补丁后文件中必然出现的字面量（用于判断是否已打过补丁） */
const PATCH_MARKER = '134218756'

/** dsh-win32-process 相对运行时目录的路径（运行时目录 → dsh/node_modules/...） */
const RELATIVE_FILE = ['dsh', 'node_modules', '@deepseek-ai', 'dsh-win32-process', 'lib', 'index.js']

const REPLACEMENTS = [
  ['null, null, 1, 1028, environment', 'null, null, 1, 134218756, environment'],
  ['createRestrictedProcess(api, options, commandLine, 4, startupInfo, processInfo)',
    'createRestrictedProcess(api, options, commandLine, 134217732, startupInfo, processInfo)'],
  ['options.args), 0, startupInfo, processInfo) === 0', 'options.args), 134217728, startupInfo, processInfo) === 0'],
]

/**
 * 给一个 dsh-win32-process 的 index.js 打补丁（幂等）
 * @returns {{ patched: boolean, reason?: string }}
 */
function patchFile(file) {
  if (!fs.existsSync(file)) throw new Error(`未找到 dsh-win32-process 的入口文件：${file}`)
  const source = fs.readFileSync(file, 'utf8')
  if (source.includes(PATCH_MARKER)) return { patched: false, reason: 'already' }
  let patched = source
  for (const [from, to] of REPLACEMENTS) {
    const count = patched.split(from).length - 1
    if (count !== 1) {
      throw new Error(`dsh-win32-process 补丁点期望出现 1 次实际 ${count} 次：「${from}」——dsh 版本可能已变化，请核对进程创建标志`)
    }
    patched = patched.replace(from, to)
  }
  fs.writeFileSync(file, patched)
  return { patched: true }
}

/**
 * WebView2 135 在长会话滚动后会把 max() 内的锚点位置再次减去滚动距离。
 * 只调整交付卡片展开的菜单，使用线性锚点，向上放不下时翻到下方。
 * 复用菜单自带的滚动区和固定页脚，确保「显示文件位置」可见。
 */
function patchFileMenu(runtimeDir) {
  const root = path.join(runtimeDir, 'dsh', 'node_modules', '@deepseek-ai')
  const client = (name) => path.join(root, 'dsh-client-ui-' + name, 'lib', 'client.js')
  const file = client('open-in-app')
  const start = '"src/client/OpenTargetButton.module.css":{text:context=>`'
  const rule = 'body:has([data-presented-files-row] [data-open-path-more][aria-expanded=true])'
    + '>[role=menu][data-anchor-side=bottom][data-anchor-align=end]'
    + '{--dsh-menu-visible-rows:5;top:auto;bottom:calc(anchor(top) + 4px);position-try-fallbacks:flip-block}'
  // 先核对卡片、弹层和按钮。上游改版时让构建或热更新在切换前报错，保留当前可用版本。
  const readClient = (name, markers) => {
    const entry = client(name)
    if (!fs.existsSync(entry)) throw new Error(`缺少 dsh 文件菜单组件 ${name}，请检查运行时版本`)
    const content = fs.readFileSync(entry, 'utf8')
    if (!markers.every((key) => content.includes(key))) {
      throw new Error(`dsh 文件菜单组件 ${name} 的结构已变化，请更新 Personnel PLM 后重试`)
    }
    return content
  }
  readClient('deliverables', ['data-presented-files-row'])
  readClient('primitives', ['data-anchor-side', 'data-anchor-align', '--dsh-menu-visible-rows'])
  const source = readClient('open-in-app', ['"data-open-path-more"', '"aria-expanded"'])
  if (source.split(start).length !== 2) throw new Error('无法唯一定位 dsh 文件菜单样式，请更新 Personnel PLM 后重试')
  if (source.includes(start + rule)) return false
  fs.writeFileSync(file, source.replace(start, start + rule))
  if (!fs.readFileSync(file, 'utf8').includes(start + rule)) throw new Error('dsh 文件菜单补丁写入校验失败')
  return true
}

/** 运行时目录（含 dsh/）→ 打补丁；非 Windows 无需补丁，直接返回 skipped */
function patchRuntime(runtimeDir) {
  if (process.platform !== 'win32') return { patched: false, reason: 'not-win32' }
  const result = patchFile(path.join(runtimeDir, ...RELATIVE_FILE))
  return patchFileMenu(runtimeDir) ? { patched: true } : result
}

/** 运行时目录内的 dsh-win32-process 是否已带补丁（文件缺失返回 false） */
function isRuntimePatched(runtimeDir) {
  try {
    return fs.readFileSync(path.join(runtimeDir, ...RELATIVE_FILE), 'utf8').includes(PATCH_MARKER)
  } catch {
    return false
  }
}

module.exports = {
  WIN32_NO_WINDOW_PATCH,
  patchFile,
  patchRuntime,
  isRuntimePatched,
  RELATIVE_FILE,
}
