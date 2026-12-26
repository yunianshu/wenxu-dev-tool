/**
 * E2E：终端工作台工具栏（真实 Electron + 真实终端会话）
 *
 * 验收标准：
 *   T1 终端工作台工具栏只剩「新建终端」与分屏方式两组控件
 *   T2 工具栏内不再出现「字体」「关闭全部」按钮，也不再弹出终端字体对话框
 *   T3 工具栏内各控件高度一致
 *   T4 多窗格显示无外框的布局缩略图，图标可访问，按钮位置不随数量变化
 *   T5 字体仍在「设置 → 界面」可调，改完切回终端页即时生效（字体链路未被删除按钮破坏）
 *   T6 窗格自带的关闭按钮仍能关掉窗格并结束该会话（关闭能力仍在）
 *
 * 使用独立项目与偏好，按可访问名定位插件，菜单顺序不限。
 *
 * 用法：node scripts/terminal-toolbar-e2e.cjs
 */
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-toolbar-'))
const USER_DATA = path.join(SANDBOX, 'appdata')
const PREFS = path.join(USER_DATA, 'ui-prefs.json')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'cli.js')

let failed = 0
function assert(name, cond, detail) {
  if (cond) console.log(`  PASS  ${name}`)
  else { console.log(`  FAIL  ${name}  ${detail || ''}`); failed += 1 }
}

function prepare() {
  fs.mkdirSync(USER_DATA)
  fs.writeFileSync(PREFS, JSON.stringify({
    terminalFontSize: 14, workspace: { enabled: ['terminal'], start: 'terminal' },
  }))
  fs.writeFileSync(path.join(USER_DATA, 'deploy-projects.json'), JSON.stringify({
    projects: [{ id: 'toolbar', name: '终端工具栏', localPath: path.join(ROOT, 'src'), tags: [], status: 'active' }],
  }))
}

const PROBE = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const out = {}
  // 探针里任何一步抛错都要把现场带回去（否则只剩一句 eval-err，查不出是哪一步）
  try {
  const navigate = label => document.querySelector('.app-menu .el-menu-item[aria-label="' + label + '"]').click()
  /** 页面/窗格是异步挂载的：命中不到就轮询，别用固定 sleep 赌时序 */
  const waitFor = async (read, label, limit = 15000) => {
    const start = Date.now()
    for (;;) {
      const value = await read()
      if (value) return value
      if (Date.now() - start > limit) throw new Error('等待超时：' + label)
      await sleep(150)
    }
  }
  const readXterm = () => {
    const rows = document.querySelector('.xterm-rows')
    if (!rows) return null
    return Math.round(Number(getComputedStyle(rows).fontSize.replace('px', ''))) || null
  }
  const activeSessions = async () => ((await window.gitReport.terminalList()).sessions || []).filter((s) => !s.exited)
  out.contentBefore = (document.querySelector('.content-area > *') || {}).className || ''

  const toolbar = await waitFor(() => document.querySelector('.terminal-toolbar'), '终端工作台工具栏')
  out.toolbarPresent = true
  out.fontSizeControlInToolbar = !!document.querySelector('.terminal-font-size')

  // T1/T2：工具栏只剩「新建终端」+ 分屏方式；「字体」「关闭全部」连同对话框一起不再存在
  out.toolbarButtons = [...toolbar.querySelectorAll('button')].map((el) => el.textContent.trim())
  out.toolbarGroups = toolbar.querySelectorAll('.el-radio-group').length
  out.fontDialogPresent = [...document.querySelectorAll('.el-dialog')]
    .some((el) => el.querySelector('.el-dialog__title')?.textContent.trim() === '终端字体')
  out.fontComponentInWorkbench = !!document.querySelector('.terminal-toolbar .terminal-font-settings')

  // 从设置返回时顶栏会重新挂载，不能沿用已卸载的按钮。
  const add = () => document.querySelector('.terminal-add-button:enabled')
  await waitFor(add, '恢复完成')
  const anchor = () => Math.round(add().getBoundingClientRect().x)
  out.positions = [anchor()]
  const createPane = async count => {
    const button = await waitFor(add, '新建按钮可用')
    button.click()
    const item = await waitFor(() => [...document.querySelectorAll('.terminal-project-menu .el-dropdown-menu__item')]
      .find(el => el.getBoundingClientRect().width > 0 && el.textContent.includes('终端工具栏')), '项目选项')
    item.click()
    await waitFor(async () => document.querySelectorAll('.term-pane-head[aria-busy="false"]').length === count
      && (await activeSessions()).length === count, '会话就绪 ' + count)
    await waitFor(() => !document.querySelector('.terminal-project-menu')?.getBoundingClientRect().width, '菜单收起')
    out.positions.push(anchor())
  }
  await createPane(1)
  out.singleGroups = toolbar.querySelectorAll('.el-radio-group').length
  await createPane(2)
  const group = toolbar.querySelector('.terminal-layout-control')
  out.pairGroups = toolbar.querySelectorAll('.el-radio-group').length
  out.heights = [add(), group].map(el => Math.round(el.getBoundingClientRect().height))
  const options = [...group.querySelectorAll('.el-radio-button')]
  out.labels = options.map(el => el.getAttribute('aria-label'))
  out.icons = options.slice(1).map(el => el.querySelectorAll('svg.grid-icon rect').length)
  out.widths = options.slice(1).map(el => Math.round(el.getBoundingClientRect().width))
  out.frameless = [group, ...group.querySelectorAll('.el-radio-button__inner')].every(el => {
    const style = getComputedStyle(el)
    return ['Top', 'Right', 'Bottom', 'Left'].every(side => style['border' + side + 'Width'] === '0px')
      && style.boxShadow === 'none' && style.outlineStyle === 'none'
  })
  const chosen = group.querySelector('input:checked + .el-radio-button__inner')
  out.activeMarker = getComputedStyle(chosen, '::after').height
  out.xtermBefore = readXterm()
  document.querySelectorAll('.term-pane')[1].querySelector('button[title="关闭这个窗格"]:enabled').click()
  await waitFor(async () => !toolbar.querySelector('.terminal-layout-control') && (await activeSessions()).length === 1, '返回单格')

  // T5：切到设置页调字号，再切回来
  navigate('设置')
  const ctrl = await waitFor(() => document.querySelector('.l-step[aria-label="终端字号"]'), '界面偏好的终端字号')
  const val = () => Number(ctrl.querySelector('span').textContent)
  out.settingsBefore = val()
  ctrl.querySelector('button[title="放大终端字号"]').click()
  await waitFor(async () => (await window.gitReport.uiPrefsLoad()).terminalFontSize === out.settingsBefore + 1, '保存终端字号')
  out.settingsAfter = val()

  navigate('终端工作台')
  out.xtermAfter = await waitFor(() => {
    const size = readXterm()
    return size === out.settingsAfter ? size : null
  }, '窗格按新字号 ' + out.settingsAfter + ' 渲染')

  // T6 切页恢复后立即关闭，确认对应会话释放。
  await waitFor(async () => (await activeSessions()).length === 1, '切页回来后窗格会话就绪')
  const sessionBefore = ((await window.gitReport.terminalList()).sessions || [])[0] || {}
  out.sessionBeforePageSwitchClose = { id: sessionBefore.id, paneId: sessionBefore.paneId, pid: sessionBefore.pid }
  const closedEvents = []
  window.gitReport.onTerminalClosed((payload) => closedEvents.push(payload?.sessionId || ''))
  const firstClose = await waitFor(() => [...document.querySelectorAll('.terminal-grid .term-pane')][0]
    ?.querySelector('button[title="关闭这个窗格"]:enabled'), '切页回来的窗格标题栏关闭按钮')
  firstClose.click()
  await waitFor(() => document.querySelectorAll('.terminal-grid .term-pane').length === 0, '切页回来的窗格关闭')
  await waitFor(() => closedEvents.includes(sessionBefore.id), '恢复的会话关闭事件')
  out.closedEventsOnPageSwitchClose = closedEvents.slice()
  out.leftoverAfterPageSwitchClose = ((await window.gitReport.terminalList()).sessions || [])
    .map((s) => ({ id: s.id, paneId: s.paneId, pid: s.pid, exited: s.exited }))

  // T6 断言：刚新建、未切页的窗格，点自带的 × 后它名下的会话必须结束
  //   （按 paneId 判定，而不是数会话总数：上一步的残留不该影响这一步的结论）
  const paneIdsBefore = new Set(((await window.gitReport.terminalList()).sessions || []).map((s) => s.paneId))
  await createPane(1)
  const addedSession = await waitFor(async () => {
    const list = (await window.gitReport.terminalList()).sessions || []
    return list.find((s) => !paneIdsBefore.has(s.paneId)) || null
  }, '新建窗格的会话')
  out.addedPaneId = addedSession.paneId
  out.addedSessionId = addedSession.id
  out.panesBeforeClose = document.querySelectorAll('.terminal-grid .term-pane').length
  out.sessionsBeforeClose = (await activeSessions()).length
  const closeBtn = await waitFor(() => [...document.querySelectorAll('.terminal-grid .term-pane')][0]
    ?.querySelector('button[title="关闭这个窗格"]:enabled'), '新窗格标题栏的关闭按钮')
  const markBeforeNewClose = closedEvents.length
  closeBtn.click()
  await waitFor(() => document.querySelectorAll('.terminal-grid .term-pane').length === 0, '新窗格关闭')
  await waitFor(() => closedEvents.includes(addedSession.id), '新建的会话关闭事件')
  out.closedEventsOnNewPaneClose = closedEvents.slice(markBeforeNewClose)
  out.sessionsAfterNewPaneClose = ((await window.gitReport.terminalList()).sessions || [])
    .map((s) => ({ id: s.id, paneId: s.paneId, pid: s.pid, exited: s.exited }))
  out.sessionsAfterClose = out.sessionsAfterNewPaneClose.length
  // 断言点：关掉那个窗格后，它名下的会话必须结束（按 paneId 判定，不受其他残留干扰）
  out.closedPaneSessionEnded = out.closedEventsOnNewPaneClose.includes(addedSession.id)
    && !out.sessionsAfterNewPaneClose.some((s) => s.paneId === addedSession.paneId)
  out.panesAfterClose = document.querySelectorAll('.terminal-grid .term-pane').length
  } catch (error) { out.error = error.message }
  return out
})()`

async function run() {
  prepare()
  const child = spawn(process.execPath, [ELECTRON, '.'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      PROJECT_MANAGER_USER_DATA: USER_DATA,
      SMOKE_WIDTH: '1400',
      SMOKE_HEIGHT: '900',
      SMOKE_EXIT_MS: '30000',
      SMOKE_HIDDEN: '1',
      SMOKE_VIEW: '终端工作台',
      SMOKE_CLICK_MS: '30000',
      SMOKE_EVAL: PROBE,
      SMOKE_EVAL_MS: '3500',
      // SHOT=1 时顺带截图（探针结束时停在终端工作台）供人工核对工具栏排版
      ...(process.env.SHOT
        ? { SMOKE_SHOT_MS: '17000', SMOKE_SCREENSHOT_PATH: path.join(SANDBOX, 'toolbar.png') }
        : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  await new Promise((resolve) => child.on('exit', resolve))

  const line = out.split('\n').find((l) => l.includes('[SMOKE][eval]'))
  if (!line) throw new Error('终端工具栏探针未返回')
  const r = JSON.parse(line.slice(line.indexOf('[SMOKE][eval]') + '[SMOKE][eval]'.length).trim())
  if (r.error) { console.log(`  FAIL  ${r.error}`); console.log(JSON.stringify(r)); failed += 1; return }

  assert('T1 工具栏存在', r.toolbarPresent === true)
  assert('T1 工具栏里已无字号控件', r.fontSizeControlInToolbar === false, `实得 ${r.fontSizeControlInToolbar}`)
  assert('T1 空白和单格只显示新建，打开第二格后出现布局选择', r.toolbarGroups === 0 && r.singleGroups === 0 && r.pairGroups === 1
    && (r.toolbarButtons || []).length === 1 && r.toolbarButtons[0] === '新建终端', JSON.stringify(r.toolbarButtons))
  assert('T2 工具栏不再有「字体」按钮', !(r.toolbarButtons || []).includes('字体'), JSON.stringify(r.toolbarButtons))
  assert('T2 工具栏不再有「关闭全部」按钮', !(r.toolbarButtons || []).includes('关闭全部'), JSON.stringify(r.toolbarButtons))
  assert('T2 工作台不再弹出终端字体对话框', r.fontDialogPresent === false, `实得 ${r.fontDialogPresent}`)
  assert('T2 工作台内没有字体设置组件', r.fontComponentInWorkbench === false, `实得 ${r.fontComponentInWorkbench}`)
  const hs = r.heights || []
  assert('T3 两个控件都量到高度', hs.length === 2, `实得 ${JSON.stringify(hs)}`)
  assert('T3 各控件等高', new Set(hs).size === 1, `高度 ${JSON.stringify(hs)}`)
  assert('T3 新建按钮在零到两个窗格时位置保持不变', new Set(r.positions).size === 1, JSON.stringify(r.positions))
  assert('T4 布局组和各选项无外框与阴影', r.frameless)
  assert('T4 选中布局有独立指示线', parseFloat(r.activeMarker) > 0, r.activeMarker)
  assert('T4 双格提供自动及六种方向，均有可访问名', r.labels.length === 7
    && r.labels[0] === '自动' && r.labels.every(Boolean) && new Set(r.labels).size === 7, JSON.stringify(r.labels))
  assert('T4 六个缩略图等宽且都准确显示两个窗格', new Set(r.widths).size === 1
    && r.icons.length === 6 && r.icons.every(count => count === 2), JSON.stringify(r.icons))
  assert('T6 切页恢复后关闭也释放会话', r.leftoverAfterPageSwitchClose.length === 0
    && r.closedEventsOnPageSwitchClose.includes(r.sessionBeforePageSwitchClose.id))
  assert('T5 改动前窗格用偏好里的 14', r.xtermBefore === 14, `实得 ${r.xtermBefore}`)
  assert('T5 设置页 +1 后为 15', r.settingsAfter === r.settingsBefore + 1, `${r.settingsBefore} → ${r.settingsAfter}`)
  assert('T5 回到终端页窗格按新字号渲染', r.xtermAfter === r.settingsAfter, `xterm=${r.xtermAfter} 期望=${r.settingsAfter}`)
  assert('T6 关闭前有窗格与会话', r.panesBeforeClose === 1 && r.sessionsBeforeClose === 1,
    `窗格=${r.panesBeforeClose} 会话=${r.sessionsBeforeClose}`)
  assert('T6 窗格 × 关掉窗格并结束该会话', r.closedPaneSessionEnded === true && r.panesAfterClose === 0,
    '错误：被关窗格 ' + r.addedPaneId + ' 的会话仍在；剩余会话 ' + JSON.stringify(r.leftoverAfterPageSwitchClose))
  console.log('  INFO  切页回来的窗格关闭前会话：' + JSON.stringify(r.sessionBeforePageSwitchClose))
  console.log('  INFO  该次关闭收到的关闭事件：' + JSON.stringify(r.closedEventsOnPageSwitchClose))
  console.log('  INFO  该次关闭后仍存活的会话：' + JSON.stringify(r.leftoverAfterPageSwitchClose))
  console.log('  INFO  新建窗格会话：' + r.addedPaneId + ' / ' + r.addedSessionId)
  console.log('  INFO  关闭该窗格收到的关闭事件：' + JSON.stringify(r.closedEventsOnNewPaneClose))
  console.log('  INFO  关闭该窗格后剩余的会话：' + JSON.stringify(r.sessionsAfterNewPaneClose))

  const saved = JSON.parse(fs.readFileSync(PREFS, 'utf8'))
  assert('T5 字号已落盘', saved.terminalFontSize === r.settingsAfter, `文件=${saved.terminalFontSize}`)

  console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
}

run().catch((e) => { console.error(e); process.exit(1) }).finally(() => {
  console.log(`沙箱可清理：${SANDBOX}`)
  process.exit(failed ? 1 : 0)
})
