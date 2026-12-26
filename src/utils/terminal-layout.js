// 与主进程的会话上限一致，由终端自测校验。
export const MAX_PANES = 12

// 坐标从 0 开始。每块窗格占一个完整矩形，最后一行的余量归最后一个窗格。
const names = {
  auto: '自动', '1x2': '左右', '2x1': '上下', '2x2': '四宫格', '3x1': '三宫格',
  left: '左侧主窗格', right: '右侧主窗格', top: '上方主窗格', bottom: '下方主窗格',
}

export function layoutMode(mode, count) {
  if (!Object.hasOwn(names, mode)) return 'auto'
  if (count === 2 && ['2x2', '3x1'].includes(mode)) return '1x2'
  if (count === 3 && mode === '2x2') return 'left'
  if (count === 3 && mode === '3x1') return '1x2'
  return mode
}

const equal = count => Array(count).fill(1 / count)

export function terminalLayout(count, mode = 'auto') {
  if (count <= 1) return { columns: [1], rows: [1], cells: count ? [{ x: 0, y: 0, w: 1, h: 1 }] : [] }
  mode = layoutMode(mode, count)
  // 三、五、七格优先给一个长任务留大窗，其余任务紧邻排开。
  if (mode === 'auto' && [3, 5, 7].includes(count)) mode = 'left'
  const side = mode === 'left' || mode === 'right'
  const stacked = mode === 'top' || mode === 'bottom'
  const rest = count - Number(side || stacked)
  const fixed = { '1x2': Math.min(count, 4), '2x1': 1, '2x2': 2, '3x1': 3 }
  const cols = side ? Math.min(3, Math.ceil(rest / 3))
    : stacked ? Math.min(3, rest)
    : fixed[mode] || Math.ceil(Math.sqrt(rest))
  const lines = Math.ceil(rest / cols)
  const columns = equal(cols)
  const rows = equal(lines)
  const cells = []
  if (side || stacked) {
    const tracks = side ? columns : rows
    const main = count === 2 ? 0.64 : tracks.length === 1 ? 0.56 : 0.44
    tracks.fill((1 - main) / tracks.length)
    if (mode === 'left' || mode === 'top') tracks.unshift(main)
    else tracks.push(main)
    cells.push(side
      ? { x: mode === 'left' ? 0 : cols, y: 0, w: 1, h: lines }
      : { x: 0, y: mode === 'top' ? 0 : lines, w: cols, h: 1 })
  }
  for (let i = 0; i < rest; i += 1) {
    const col = i % cols
    cells.push({
      x: col + Number(mode === 'left'),
      y: Math.floor(i / cols) + Number(mode === 'top'),
      w: i === rest - 1 ? cols - col : 1,
      h: 1,
    })
  }
  return { columns, rows, cells }
}

/** 预览直接取自拼图几何，切换布局时不移动会话本身。 */
export function layoutOptions(count) {
  if (count < 2) return []
  const options = Object.keys(names).filter(key => key === layoutMode(key, count))
  return options.map(value => {
    const label = count > 4
      ? ({ '1x2': '四列', '2x2': '两列', '3x1': '三列' }[value] || names[value])
      : names[value]
    if (value === 'auto') return { value, label, blocks: [] }
    const { columns, rows, cells } = terminalLayout(count, value)
    const offsets = shares => shares.reduce((values, share) => [...values, values.at(-1) + share], [0])
    const x = offsets(columns)
    const y = offsets(rows)
    const gap = Math.min(2, 10 / Math.max(columns.length, rows.length))
    const blocks = cells.map(cell => ({
      x: x[cell.x] * 32, y: y[cell.y] * 24,
      width: (x[cell.x + cell.w] - x[cell.x]) * 32 - gap,
      height: (y[cell.y + cell.h] - y[cell.y]) * 24 - gap,
    }))
    return { value, label, blocks }
  })
}

/** 仅合并相邻小窗格的公共边，避免整行分隔条横穿跨行的大窗格。 */
export function terminalDividers({ columns, rows, cells }) {
  const edges = new Map()
  function add(axis, line, from, to) {
    const key = axis + line
    const edge = edges.get(key)
    if (edge) {
      edge.from = Math.min(edge.from, from)
      edge.to = Math.max(edge.to, to)
    } else {
      edges.set(key, { key, axis, index: line - 1, from, to })
    }
  }
  for (const { x, y, w, h } of cells) {
    if (x + w < columns.length) add('v', x + w, y, y + h)
    if (y + h < rows.length) add('h', y + h, x, x + w)
  }
  return Array.from(edges.values())
}

export function fitShares(saved, defaults) {
  if (!Array.isArray(saved) || saved.length !== defaults.length ||
      !saved.every(value => Number.isFinite(value) && value > 0 && value <= 1)) return [...defaults]
  const sum = saved.reduce((total, value) => total + value, 0)
  return saved.map(value => value / sum)
}

/** 自动五格和七格：主窗跨行，小窗可借用部分宽度。手调过的比例保持原样。 */
export function autoSideColumns(shares, defaults, width, fontSize) {
  if (!(width > 0) || shares.length !== 3 || shares.some((w, i) => Math.abs(w - defaults[i]) > 1e-6)) return shares
  // 默认等宽字体每列约 0.55em，左右留白和滚动条共约 32px。
  // 小窗争取容纳 40 列路径和光标。主窗至少留 30 列，放不下时三列平分。
  const cell = fontSize * 0.55
  const mainMin = Math.min(width / 3, Math.ceil(cell * 30) + 32)
  const side = Math.min((width - mainMin) / 2, Math.ceil(cell * 40) + 32) / width
  return side > shares[1] ? [1 - 2 * side, side, side] : shares
}
