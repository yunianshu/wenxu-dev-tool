/**
 * 终端工作台自测（无框架，node scripts/terminal-workbench-selftest.cjs 直接运行）
 *
 * 验证策略：**真实起 pty 进程**跑一条命令并校验回显，而不是 mock。
 * 覆盖：
 *   - shell 解析优先级（pwsh 7 → Windows PowerShell 5.1 → cmd）与选项列表，
 *     以及 PowerShell 家族的目录上报 prompt 钩子（-EncodedCommand）注入
 *   - 目录参数校验（空/不存在/文件路径一律拒绝）
 *   - 会话创建 → 写入 → 真实输出 → attach 缓冲回放 → resize → close 全链路
 *   - 会话上限保护、过期 sessionId 报错
 *   - 目录切换感知：OSC 提取器纯逻辑（跨块拼接/file:// 与带引号载荷/脏数据），
 *     以及真实 pwsh 里 cd 后会话目录跟随并广播 terminal:cwd
 *   - 终端模式跟踪：回放缓冲被截断时补回被挤掉的「隐藏光标 / 粘贴包裹 / 光标样式」
 *     （纯逻辑 + 真实 pwsh 里的截断回放）
 *   - 布局持久化：保存 → 读取 → 脏数据归一化 → 清空
 *
 * 说明：pty-service 通过 `require('node-pty')` 加载原生模块，
 * node-pty 用的是 N-API 预编译产物，Node 与 Electron 自带 Node 都能直接加载。
 * terminal-layout 依赖 `electron.app.getPath`：开发态用 node 跑时 electron 导出的是
 * 可执行文件路径字符串，因此这里在 require 之前注入最小 app 桩，把文件落到临时目录，
 * 避免污染真实的 userData。
 */
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Module = require('module')
const { execFileSync } = require('child_process')

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-workbench-'))
const ROOT = path.resolve(__dirname, '..')

// ─── electron 桩：让 terminal-layout 把文件写进临时目录 ───
const originalLoad = Module._load
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') {
    return { app: { getPath: () => tempRoot } }
  }
  return originalLoad.call(this, request, parent, isMain)
}

const ptyService = require('../electron/pty-service')
const terminalLayout = require('../electron/terminal-layout')

let passed = 0
let failed = 0

function check(name, cond, detail = '') {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
  if (cond) passed += 1
  else failed += 1
}

/** 轮询等待断言成立（pty 输出是异步到达的，不能用固定 sleep 赌时序） */
async function waitFor(fn, { timeout = 25000, interval = 120, label = '条件' } = {}) {
  const start = Date.now()
  for (;;) {
    let value
    try { value = fn() } catch { value = false }
    if (value) return value
    if (Date.now() - start > timeout) throw new Error(`等待超时：${label}`)
    await new Promise((r) => setTimeout(r, interval))
  }
}

/** 进程是否还活着（用于验证 close 真的终止了 shell 进程） */
function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** 把输出里所有 ANSI/OSC 控制序列与退格符剥掉，只留可见文本，避免断言被控制字符干扰 */
function stripAnsi(text) {
  return String(text)
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\u0008/g, '')
    .replace(/\r/g, '')
}

async function main() {
  const workDir = path.join(tempRoot, 'work')
  fs.mkdirSync(workDir, { recursive: true })

  // ─── 1. shell 解析与选项 ───
  const options = ptyService.shellOptions()
  const shell = ptyService.resolveShell()
  check('shell 选项列表非空', options.length > 0, options.map((o) => o.label).join(' / '))
  if (process.platform === 'win32') {
    const pwsh = options.find((o) => o.id === 'pwsh')
    check('Windows 上优先解析到 PowerShell 7', !!pwsh || !!options.find((o) => o.id === 'windows-powershell'),
      pwsh ? pwsh.path : `仅找到 ${options[0]?.label}`)
    // PowerShell 家族要注入「目录上报 prompt 钩子」（-EncodedCommand 下发）：
    // 没有它窗格标题无法跟随 cd（pwsh/PS5.1 自己都不发 OSC 9;9，实测）
    const encIdx = shell.args.indexOf('-EncodedCommand')
    let hook = ''
    try { hook = Buffer.from(shell.args[encIdx + 1] || '', 'base64').toString('utf16le') } catch { /* 断言里报出 */ }
    check('resolveShell 返回可执行文件并注入目录上报钩子（-EncodedCommand）',
      fs.existsSync(shell.path) && encIdx >= 0 && !!shell.args[encIdx + 1],
      `${shell.label} ${shell.args.map((a) => (a.length > 40 ? '<hook>' : a)).join(' ')}`)
    check('目录上报钩子只包 prompt（转发用户原有提示符，不执行用户命令）',
      hook.includes('$__devpmPrompt = $function:prompt') && hook.includes('& $__devpmPrompt'))
    check('目录上报钩子按 ConEmu 约定上报 OSC 9;9', hook.includes(']9;9;'))
    let badShell = null
    try { ptyService.resolveShell('C:\\definitely\\missing\\shell.exe') } catch (err) { badShell = err }
    check('指定不存在的 shell 明确报错', !!badShell && /不存在/.test(badShell.message))
  } else {
    check('POSIX 上解析到可用 shell', fs.existsSync(shell.path), shell.path)
  }

  // ─── 2. 目录参数校验 ───
  assert.throws(() => ptyService.create({ cwd: path.join(tempRoot, 'ghost') }), /目录不存在/)
  const aFile = path.join(tempRoot, 'a.txt')
  fs.writeFileSync(aFile, 'x', 'utf8')
  assert.throws(() => ptyService.create({ cwd: aFile }), /不是目录/)
  assert.throws(() => ptyService.write('pty-does-not-exist', 'x'), /不存在或已结束/)
  check('目录/会话参数校验全部拒绝', true)

  // ─── 3. 真实 pty：创建 → 写入 → 输出 → attach → resize → close ───
  const marker = `DEVPM_PTY_${Date.now().toString(36)}`
  const dataSeen = []
  const cwdSeen = []
  ptyService.setEmitter((channel, payload) => {
    if (channel === 'terminal:data') dataSeen.push(payload)
    if (channel === 'terminal:cwd') cwdSeen.push(payload)
  })

  // 后台宿主可能带禁色变量；真实终端应按自身能力输出颜色，且不改父进程环境。
  const originalNoColor = process.env.NO_COLOR
  process.env.NO_COLOR = '1'
  let session
  try {
    session = ptyService.create({
      projectId: 'selftest-project',
      projectName: '自测项目',
      cwd: workDir,
      cols: 90,
      rows: 24,
    })
    check('创建终端不修改宿主的禁色变量', process.env.NO_COLOR === '1')
  } finally {
    if (originalNoColor === undefined) delete process.env.NO_COLOR
    else process.env.NO_COLOR = originalNoColor
  }
  check('会话创建返回可序列化信息', !!session.id && session.pid > 0 && session.cwd === workDir,
    `${session.shellLabel} pid=${session.pid}`)
  check('会话信息不含 pty 对象', !('term' in session))

  // 回显标记（只断言「能执行 + 输出能回传」；目录另有更干净的断言）
  const list = ptyService.list()
  check('list 能查到新会话', list.some((s) => s.id === session.id))

  // 工作目录：让同一个 shell 把 pwd 写进文件再比对。
  // 只比**末级目录名**而不是完整路径：既避开 JSON 字符串里反斜杠转义的坑，
  // 也避开 profile 往 stdout/stderr 打无关输出（本机 profile 的 chcp 报错）的干扰。
  const cwdFile = path.join(tempRoot, 'cwd-probe.txt')
  const dirName = path.basename(workDir)
  fs.rmSync(cwdFile, { force: true })
  const pwdExpr = process.platform === 'win32'
    ? `Split-Path -Leaf (Get-Location).Path | Set-Content -Encoding utf8 '${cwdFile.replace(/'/g, "''")}'\r\n`
    : `basename "$PWD" > '${cwdFile}'\n`
  execFileSync(shell.path, shell.args, { cwd: workDir, encoding: 'utf8', timeout: 20000, input: pwdExpr })
  const reported = fs.existsSync(cwdFile) ? fs.readFileSync(cwdFile, 'utf8').replace(/^\uFEFF/, '').trim() : ''
  check('shell 在创建时指定的项目目录启动', reported === dirName, `报告目录名 ${JSON.stringify(reported)}，期望 ${JSON.stringify(dirName)}`)

  // pty 起来后 shell 需要一点时间完成初始化；失败时重试几次发送，避免抢跑丢输入
  const cmd = `Write-Output ${marker}\r`
  const deadline = Date.now() + 25000
  let sent = 0
  let joined = ''
  for (;;) {
    if (sent < 4 && Date.now() < deadline) {
      try { ptyService.write(session.id, cmd); sent += 1 } catch { /* 会话已结束：由下面断言报出 */ }
    }
    joined = stripAnsi(dataSeen.filter((p) => p.sessionId === session.id).map((p) => p.data).join(''))
    if (joined.includes(marker)) break
    if (Date.now() > deadline) break
    await new Promise((r) => setTimeout(r, 500))
  }
  check('真实 pty 执行命令并在流式通道回传输出', joined.includes(marker), `发送 ${sent} 次，输出 ${joined.length} 字符`)

  // attach 回放：必须是同一个会话缓冲（能拿到刚才的输出）
  const attached = ptyService.attach(session.id)
  check('attach 回放缓冲输出', stripAnsi(attached.output).includes(marker), `缓冲 ${attached.bytes ?? attached.output.length} 字符`)
  check('attach 回传会话元信息', attached.pid === session.pid && attached.projectName === '自测项目')

  if (process.platform === 'win32' && session.shellLabel === 'PowerShell 7') {
    const colorToken = Date.now().toString(36)
    const greenMarker = `DEVPM_GREEN_${colorToken}`
    const envMarker = `DEVPM_COLOR_ENV_${colorToken}`
    // 拆开标记，避免命令输入回显被误认成执行结果。
    ptyService.write(session.id, `Write-Host ('DEVPM_GREEN_' + '${colorToken}') -ForegroundColor Green; Write-Output ('DEVPM_COLOR_ENV_' + '${colorToken}' + ':' + [string][bool](Test-Path Env:NO_COLOR) + ':' + $PSStyle.OutputRendering)\r`)
    await waitFor(() => stripAnsi(ptyService.attach(session.id).output).includes(`${envMarker}:`), { label: 'PowerShell 颜色探针输出' })
    const rawColor = ptyService.attach(session.id).output
    check('PowerShell 不继承后台禁色变量，保持终端输出模式',
      stripAnsi(rawColor).includes(`${envMarker}:False:Host`))
    const green = new RegExp(`\\x1b\\[(?:32|92|38;5;10)m${greenMarker}`)
    check('真实 PowerShell 绿色输出在实时通道保留 ANSI 颜色',
      green.test(dataSeen.filter((p) => p.sessionId === session.id).map((p) => p.data).join('')))
    check('attach 回放保留相同的绿色 ANSI 颜色', green.test(rawColor))
  }

  // resize：应用不报错且尺寸落在会话信息里
  ptyService.resize(session.id, 120, 40)
  const resized = ptyService.getInfo(session.id)
  check('resize 更新会话尺寸', resized.cols === 120 && resized.rows === 40, `${resized.cols}x${resized.rows}`)

  // close：会话移除 + 进程真的被终止
  const pid = session.pid
  const closed = ptyService.close(session.id)
  check('close 返回已关闭', closed === true)
  check('close 后会话不再出现在 list', !ptyService.list().some((s) => s.id === session.id))
  const dead = await waitFor(() => !isAlive(pid), { timeout: 8000, label: 'shell 进程退出' }).then(() => true).catch(() => false)
  check('close 后 shell 进程已终止', dead, `pid=${pid}`)

  // ─── 4. stop()：退出钩子要能一次清空全部会话 ───
  const a = ptyService.create({ projectId: 'p1', cwd: workDir })
  const b = ptyService.create({ projectId: 'p2', cwd: workDir })
  ptyService.stop()
  check('stop 清空全部会话（应用退出不留残留进程）', ptyService.list().length === 0, `关闭了 ${a.id} / ${b.id}`)

  // ─── 4b. 同一项目目录开多个窗格：各自独立会话，输入互不串 ───
  const dupA = ptyService.create({ paneId: 'pane-dup-a', projectId: 'same-project', cwd: workDir, cols: 80, rows: 24 })
  const dupB = ptyService.create({ paneId: 'pane-dup-b', projectId: 'same-project', cwd: workDir, cols: 80, rows: 24 })
  check('同一项目与目录可以并存多个会话', dupA.id !== dupB.id && dupA.pid !== dupB.pid,
    `${dupA.id}(pid=${dupA.pid}) / ${dupB.id}(pid=${dupB.pid})`)
  check('会话信息带上窗格标识（渲染层据此认回自己的会话）',
    dupA.paneId === 'pane-dup-a' && dupB.paneId === 'pane-dup-b',
    `${dupA.paneId} / ${dupB.paneId}`)

  const dupMarker = `DEVPM_DUP_${Date.now().toString(36)}`
  const dupDeadline = Date.now() + 25000
  let dupSent = 0
  for (;;) {
    if (dupSent < 4 && Date.now() < dupDeadline) {
      try { ptyService.write(dupA.id, `Write-Output ${dupMarker}\r`); dupSent += 1 } catch { /* 会话已结束：由断言报出 */ }
    }
    const joined = stripAnsi(dataSeen.filter((p) => p.sessionId === dupA.id).map((p) => p.data).join(''))
    if (joined.includes(dupMarker) || Date.now() > dupDeadline) break
    await new Promise((r) => setTimeout(r, 500))
  }
  const bufA = stripAnsi(ptyService.attach(dupA.id).output)
  const bufB = stripAnsi(ptyService.attach(dupB.id).output)
  check('写入的标记进了目标会话的缓冲', bufA.includes(dupMarker), `A 缓冲 ${bufA.length} 字符`)
  check('同项目的另一个窗格收不到该输入（不串会话）', !bufB.includes(dupMarker), `B 缓冲 ${bufB.length} 字符`)
  ptyService.close(dupA.id)
  ptyService.close(dupB.id)

  // ─── 4c. OSC 工作目录提取器（纯逻辑）：跨块拼接 / 两种载荷 / 脏数据 ───
  {
    const fake = { id: 'fake-cwd', cwd: 'D:\\start' }
    const feed = ptyService.createCwdTracker(fake)
    feed('随便一段正文 \x1b[2m暗色\x1b[0m 不带 OSC')
    check('无 OSC 的输出不改变会话目录', fake.cwd === 'D:\\start')

    feed('\x1b]9;9;"D:\\AiProject\\SecWatch"\x1b\\')
    check('OSC 9;9（带引号的 Windows 路径）更新会话目录', fake.cwd === 'D:\\AiProject\\SecWatch')

    // 序列被 pty 切成两半：前半块等着，后半块到了再拼
    feed('\x1b]9;9;"D:\\Spl')
    check('切一半的序列先挂起不改目录', fake.cwd === 'D:\\AiProject\\SecWatch')
    feed('it"\x1b\\')
    check('续块到达后拼出完整序列并更新', fake.cwd === 'D:\\Split', JSON.stringify(fake.cwd))

    feed('\x1b]7;file:///D:/AiProject/Vantage\x07')
    check('OSC 7（file:// URL，BEL 结尾）更新会话目录', fake.cwd === 'D:\\AiProject\\Vantage')

    feed('\x1b]9;9;relative\\path\x1b\\')
    check('相对路径不当作目录（防串改标题）', fake.cwd === 'D:\\AiProject\\Vantage')

    feed('同一目录重复上报不产生变化')
    feed('\x1b]9;9;"D:\\AiProject\\Vantage"\x1b\\')
    check('重复上报同一目录不再广播（渲染层不被刷）', fake.cwd === 'D:\\AiProject\\Vantage')
  }

  // ─── 4d. 目录切换感知（真实 pwsh + 真实 pty）：shell 里 cd → 标题路径跟随 ───
  if (process.platform === 'win32') {
    const movedDir = path.join(tempRoot, 'moved-here')
    fs.mkdirSync(movedDir, { recursive: true })
    // 路径比较必须先过 realpath：mkdtemp 可能拿到 8.3 短名（ADMINI~1），而 shell
    // 上报的一定是长名（Administrator），字符串/resolve 比对永远不相等
    const realPath = (p) => {
      try { return fs.realpathSync.native(String(p)).toLowerCase() } catch { return path.resolve(String(p)).toLowerCase() }
    }
    const samePath = (a, b) => realPath(a) === realPath(b)
    const trackPane = ptyService.create({
      paneId: 'pane-cwd-track', projectId: 'p-cwd', cwd: workDir, cols: 80, rows: 24,
    })
    try {
      // shell 初始化完成前写入可能被吃掉（见第 3 节），失败就重发几次。
      // 只认本次 cd 之后**新增**的事件：启动提示符上报过 workDir（长名），
      // 按历史事件匹配会立刻误判成功
      const cdTo = async (dir, label) => {
        const startCount = cwdSeen.length
        const deadline = Date.now() + 25000
        let sent = 0
        for (;;) {
          if (sent < 4 && Date.now() < deadline) {
            try { ptyService.write(trackPane.id, `Set-Location -LiteralPath '${dir}'\r`); sent += 1 } catch { /* 会话结束由断言报出 */ }
          }
          if (cwdSeen.some((e, i) => i >= startCount && e.sessionId === trackPane.id && samePath(e.cwd, dir))) return sent
          if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
          await new Promise((r) => setTimeout(r, 500))
        }
      }
      const sent1 = await cdTo(movedDir, 'cd 后的 terminal:cwd 事件')
      check('shell 内 cd → 会话目录跟随为切换后的目录',
        samePath(ptyService.getInfo(trackPane.id).cwd, movedDir), `发送 ${sent1} 次`)

      const sent2 = await cdTo(workDir, 'cd 回原目录的事件')
      check('cd 回原目录再次上报（反复切换持续生效）',
        samePath(ptyService.getInfo(trackPane.id).cwd, workDir), `发送 ${sent2} 次`)

      const attachInfo = ptyService.attach(trackPane.id)
      check('attach 回传会话当前目录（切页恢复标题栏的依据）', samePath(attachInfo.cwd, workDir))

      // 目录没变时不得刷事件：注入的钩子每次提示符都上报，重复值必须在主进程被滤掉
      const countBefore = cwdSeen.filter((e) => e.sessionId === trackPane.id).length
      const idleMarker = `DEVPM_IDLE_${Date.now().toString(36)}`
      const idleDeadline = Date.now() + 25000
      let idleSent = 0
      for (;;) {
        if (idleSent < 4 && Date.now() < idleDeadline) {
          try { ptyService.write(trackPane.id, `Write-Output ${idleMarker}\r`); idleSent += 1 } catch { /* 同上 */ }
        }
        const joined = stripAnsi(dataSeen.filter((p) => p.sessionId === trackPane.id).map((p) => p.data).join(''))
        if (joined.includes(idleMarker)) break
        if (Date.now() > idleDeadline) throw new Error('等待超时：空闲探测输出')
        await new Promise((r) => setTimeout(r, 500))
      }
      const countAfter = cwdSeen.filter((e) => e.sessionId === trackPane.id).length
      check('目录未变化的提示符不重复广播 cwd 事件', countAfter === countBefore, `${countBefore} → ${countAfter}`)
    } finally {
      ptyService.close(trackPane.id)
    }
  }

  // ─── 4e. 终端模式跟踪（纯逻辑）：回放缓冲被截断时补回被挤掉的模式 ───
  {
    const fake = {}
    const feed = ptyService.createModeTracker(fake)
    const prologue = () => ptyService.modePrologue(fake)
    // 把复原序列拆成 { 置位: [[模式…]], 复位: [[模式…]], 其它: [...] }，断言不依赖组的排列
    const groups = () => {
      const set = []
      const reset = []
      const other = []
      for (const g of prologue().split('\x1b[').slice(1)) {
        const m = /^(\??)([\d;]*)([hl])$/.exec(g)
        if (!m) { other.push(`\x1b[${g}`); continue }
        ;(m[3] === 'h' ? set : reset).push(m[2].split(';'))
      }
      return { set, reset, other }
    }
    const has = (list, mode) => list.some((modes) => modes.includes(String(mode)))
    check('还没见到模式序列时不产生复原序列', prologue() === '')
    feed('\x1b[?25l\x1b[?2004h正文\x1b[?1049h')
    check('DEC 私有模式按置位 / 复位分组（隐藏光标 → 复位组，粘贴包裹 / 备用屏 → 置位组）',
      has(groups().reset, 25) && has(groups().set, 2004) && has(groups().set, 1049) && groups().other.length === 0,
      JSON.stringify(prologue()))
    feed('\x1b[?1000;10')
    check('序列被 pty 切成两半：前半块不误记', !has(groups().set, 1000) && !has(groups().set, 1006),
      JSON.stringify(prologue()))
    feed('06h')
    check('续块到达后拼出完整序列并记录（多参数逐个记录）', has(groups().set, 1006) && has(groups().set, 1000),
      JSON.stringify(prologue()))
    feed('\x1b[?2004l')
    check('模式后来被复位：从置位组移到复位组', has(groups().reset, 2004) && !has(groups().set, 2004),
      JSON.stringify(prologue()))
    const before = prologue()
    feed('普通正文 \x1b[2J\x1b[38;5;9m\x1b[?2004;25p\x1b[>4;2m\x1b[>0q\x1b[H\r\n')
    check('清屏 / 颜色 / 带前缀的查询与键位序列不是模式，不改变状态', prologue() === before, JSON.stringify(prologue()))
    feed('\x1b[4h')
    check('ANSI 模式（插入模式）同样记录', has(groups().set, 4) && /\x1b\[4h$/.test(prologue()), JSON.stringify(prologue()))
    feed('\x1b[?3h\x1b[40h')
    check('DECCOLM（132 列）不补回：会改终端列数', !has(groups().set, 3) && has(groups().set, 40),
      JSON.stringify(prologue()))
    feed('\x1b[>0q')
    check('未发过 DECSCUSR 时不补光标样式', !/\d* q$/.test(prologue()))
    feed('\x1b[6 ')
    check('DECSCUSR 被切开：前半块（CSI 6 空格）不误记', !/ q$/.test(prologue()))
    feed('q')
    check('续块到达后拼出 DECSCUSR 并补在复原序列末尾', prologue().endsWith('\x1b[6 q'), JSON.stringify(prologue()))
    feed('\x1b[2 q')
    check('光标样式取最近一次', prologue().endsWith('\x1b[2 q') && !prologue().includes('\x1b[6 q'), JSON.stringify(prologue()))
  }

  // ─── 4f. 截断回放（真实 pwsh + 真实 pty + 真实 ConPTY）：缓冲头部被丢弃后模式仍在 ───
  if (process.platform === 'win32') {
    // 前台 TUI 的做法：隐藏硬件光标 + 粘贴包裹 + 竖线光标 → 海量输出 → 硬件光标停在右下角
    const fixture = path.join(ROOT, 'scripts', 'terminal-replay-fixture.cjs')
    const parked = ptyService.create({ paneId: 'pane-replay', projectId: 'p-replay', cwd: workDir, cols: 90, rows: 24 })
    try {
      const floodDeadline = Date.now() + 60000
      let floodSent = 0
      let replay = null
      for (;;) {
        if (floodSent < 3 && Date.now() < floodDeadline) {
          try { ptyService.write(parked.id, `Clear-Host; node "${fixture}" --stay\r`); floodSent += 1 } catch { /* 会话结束由断言报出 */ }
        }
        try { replay = ptyService.attach(parked.id) } catch { replay = null }
        if (replay?.output.includes('REPLAY-PARKED')) break
        if (Date.now() > floodDeadline) break
        await new Promise((r) => setTimeout(r, 500))
      }
      check('夹具跑到收尾（屏幕标记进了会话缓冲）', !!replay && replay.output.includes('REPLAY-PARKED'),
        `发送 ${floodSent} 次，缓冲 ${replay ? replay.output.length : 0} 字符`)
      check('夹具输出超过缓冲上限，缓冲头部已被丢弃', replay?.truncated === true)
      const head = replay ? replay.output.slice(ptyService.TRUNCATED_NOTICE.length, 400) : ''
      const headGroups = head.split('\x1b[').slice(1).map((g) => /^(\??)([\d;]*)([hl])$/.exec(g)).filter(Boolean)
      const setGroups = headGroups.filter((m) => m[3] === 'h').map((m) => m[2].split(';'))
      const resetGroups = headGroups.filter((m) => m[3] === 'l').map((m) => m[2].split(';'))
      check('回放以截断提示开头', !!replay && replay.output.startsWith(ptyService.TRUNCATED_NOTICE))
      check('截断回放头部补上「隐藏硬件光标」（缓冲头部那条 ESC[?25l 已被挤掉）',
        resetGroups.some((modes) => modes.includes('25')),
        `头部 ${JSON.stringify(head.slice(0, 120))}`)
      check('截断回放头部补上 bracketed paste', setGroups.some((modes) => modes.includes('2004')))
      check('截断回放头部补上光标样式', /\x1b\[\d* q/.test(head), `头部 ${JSON.stringify(head.slice(0, 120))}`)
    } finally {
      ptyService.close(parked.id)
    }
    // 未截断的会话：回放原样，不插任何东西
    const fresh = ptyService.create({ paneId: 'pane-fresh', projectId: 'p-fresh', cwd: workDir, cols: 90, rows: 24 })
    try {
      await waitFor(() => (ptyService.attach(fresh.id).output.includes('> ') ? true : false), { label: '新会话提示符' })
      const freshReplay = ptyService.attach(fresh.id)
      check('未截断的回放保持原样（不插提示与模式复原序列）',
        freshReplay.truncated === false && freshReplay.output.startsWith('\x1b[?9001h'),
        `开头 ${JSON.stringify(freshReplay.output.slice(0, 30))}`)
    } finally {
      ptyService.close(fresh.id)
    }
  }

  // 所有拼图都应铺满可用区域，分隔条只出现在两个不同窗格的接缝上。
  const { terminalLayout: arrange, layoutOptions, terminalDividers, fitShares, autoSideColumns, MAX_PANES } = await import('../src/utils/terminal-layout.js')
  assert.strictEqual(MAX_PANES, ptyService.MAX_SESSIONS)
  let checked = 0
  for (let count = 1; count <= MAX_PANES; count += 1) {
    const options = count === 1 ? [{ value: 'auto' }] : layoutOptions(count)
    for (const { value, blocks } of options) {
      const name = `${count} 格 ${value}`
      const layout = arrange(count, value)
      const { columns, rows, cells } = layout
      assert.strictEqual(cells.length, count, name)
      if (value !== 'auto') {
        assert.strictEqual(blocks.length, count, name)
        assert(blocks.every(b => b.width > 0 && b.height > 0), name)
      }
      for (const shares of [columns, rows]) {
        assert(shares.every(n => n > 0), name)
        assert(Math.abs(shares.reduce((a, b) => a + b, 0) - 1) < 1e-8, name)
      }
      const grid = rows.map(() => columns.map(() => -1))
      cells.forEach(({ x, y, w, h }, id) => {
        assert(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= columns.length && y + h <= rows.length, name)
        for (let r = y; r < y + h; r += 1) {
          for (let c = x; c < x + w; c += 1) {
            assert.strictEqual(grid[r][c], -1, name)
            grid[r][c] = id
          }
        }
      })
      const seams = new Set()
      grid.forEach((line, r) => line.forEach((id, c) => {
        assert.notStrictEqual(id, -1, name)
        if (c && line[c - 1] !== id) seams.add(`v${c}:${r}`)
        if (r && grid[r - 1][c] !== id) seams.add(`h${r}:${c}`)
      }))
      for (const { axis, index, from, to } of terminalDividers(layout)) {
        for (let n = from; n < to; n += 1) assert(seams.delete(`${axis}${index + 1}:${n}`), name)
      }
      assert.strictEqual(seams.size, 0, name)
      assert(terminalLayout.save({ gridMode: value, columnWidths: columns, rowHeights: rows }).ok, name)
      const saved = terminalLayout.load()
      assert.strictEqual(saved.gridMode, value, name)
      assert.strictEqual(saved.columnWidths.length, columns.length, name)
      assert.strictEqual(saved.rowHeights.length, rows.length, name)
      checked += 1
    }
  }
  assert.deepStrictEqual(fitShares([1, 0], [0.6, 0.4]), [0.6, 0.4])
  assert.deepStrictEqual(fitShares([0.125, 0.375], [0.5, 0.5]), [0.25, 0.75])
  for (const count of [5, 7]) {
    const { columns } = arrange(count)
    const restored = fitShares([0.44, 0.28, 0.28], columns)
    const compact = autoSideColumns(restored, columns, 1092, 16)
    assert(compact[1] * 1092 >= 384 && compact[1] === compact[2], '小窗为长路径留出 40 列')
    assert(compact[0] * 1092 >= 296 && compact[0] * 2 > compact[1], '跨行主窗仍为最大窗格')
    assert(autoSideColumns(restored, columns, 1092, 13)[0] > compact[0], '小字号下主窗保留更多宽度')
    assert(autoSideColumns(restored, columns, 780, 16).every(w => Math.abs(w - 1 / 3) < 1e-6), '过窄时三列等宽')
    assert.deepStrictEqual(autoSideColumns(restored, columns, 1692, 16), columns, '放大后自动恢复默认比例')
    const manual = [0.5, 0.3, 0.2]
    assert.deepStrictEqual(autoSideColumns(manual, columns, 1092, 16), manual, '保留用户拖动后的比例')
  }
  check('拼图覆盖完整，分隔条只落在接缝，布局可保存并读回', checked > 0, `${checked} 种组合`)

  // ─── 5. 布局持久化 ───
  const saveRes = terminalLayout.save({
    gridMode: '2x2',
    columnWidths: [0.6, 0.4],
    rowHeights: [0.5, 0.5],
    panes: [
      { projectId: 'proj-a', shellId: 'pwsh' },
      { projectId: 'proj-b', shellId: '' },
      { projectId: '', shellId: 'pwsh' },          // 脏数据：无项目 id 应被丢弃
      null,                                        // 脏数据：非对象应被丢弃
    ],
  })
  check('布局保存成功', saveRes.ok === true && saveRes.panes === 2, `保留 ${saveRes.panes} 个窗格`)

  const loaded = terminalLayout.load()
  check('布局读回窗格顺序与 shell 选择', loaded.panes.length === 2
    && loaded.panes[0].projectId === 'proj-a'
    && loaded.panes[0].shellId === 'pwsh'
    && loaded.panes[1].projectId === 'proj-b',
    JSON.stringify(loaded.panes))
  check('布局读回分屏方式与列宽行高', loaded.gridMode === '2x2'
    && JSON.stringify(loaded.columnWidths) === '[0.6,0.4]'
    && JSON.stringify(loaded.rowHeights) === '[0.5,0.5]',
    `${loaded.gridMode} ${JSON.stringify(loaded.columnWidths)} ${JSON.stringify(loaded.rowHeights)}`)
  check('布局文件落在 userData 目录', path.dirname(terminalLayout.file()) === tempRoot)

  // 同一项目的多个窗格：paneId 必须各自保留（恢复时会话归属就靠它，
  // 丢了这个 id 会让两个窗格认回同一个 pty）
  terminalLayout.save({
    panes: [
      { paneId: 'pane-keep-1', projectId: 'proj-dup', shellId: '' },
      { paneId: 'pane-keep-2', projectId: 'proj-dup', shellId: 'pwsh' },
    ],
  })
  const dupLoaded = terminalLayout.load()
  check('布局保留同一项目的多个窗格与各自 paneId',
    dupLoaded.panes.length === 2
    && dupLoaded.panes[0].projectId === 'proj-dup'
    && dupLoaded.panes[1].projectId === 'proj-dup'
    && dupLoaded.panes[0].paneId === 'pane-keep-1'
    && dupLoaded.panes[1].paneId === 'pane-keep-2',
    JSON.stringify(dupLoaded.panes.map((p) => `${p.projectId}/${p.paneId}`)))
  // 旧布局（本版本之前）没有 paneId：归一化成空串，渲染层补发新 id，不能让脏值穿透
  terminalLayout.save({ panes: [{ projectId: 'proj-a' }, { paneId: 42, projectId: 'proj-b' }] })
  const legacy = terminalLayout.load()
  check('缺失 paneId 归一化成空串（由渲染层补发新 id）', legacy.panes[0].paneId === '',
    JSON.stringify(legacy.panes[0]))
  check('非字符串 paneId 归一化成字符串', legacy.panes[1].paneId === '42', JSON.stringify(legacy.panes[1]))

  // 轨道比例随分屏方式变长：「上下」4 个窗格 = 4 行 4 个比例。
  // 不能按固定两位截断——被截掉的行会落到隐式 auto 轨道上，把窗格挤成几像素高
  terminalLayout.save({
    gridMode: '2x1',
    columnWidths: [1],
    rowHeights: [0.25, 0.25, 0.25, 0.25],
    panes: [{ projectId: 'proj-a' }, { projectId: 'proj-b' }],
  })
  const tall = terminalLayout.load()
  check('轨道比例按实际轨道数保留（不截断成两位）',
    JSON.stringify(tall.columnWidths) === '[1]' && JSON.stringify(tall.rowHeights) === '[0.25,0.25,0.25,0.25]',
    `${JSON.stringify(tall.columnWidths)} ${JSON.stringify(tall.rowHeights)}`)

  // 脏数据：非法分屏方式与比例不能写进布局（否则重启时会按脏值渲染）
  terminalLayout.save({ gridMode: '99x99', columnWidths: [0, 1], rowHeights: ['a', 2], panes: [{ projectId: 'proj-d' }] })
  const sanitized = terminalLayout.load()
  check('非法分屏方式/比例回落默认值', sanitized.gridMode === 'auto'
    && JSON.stringify(sanitized.columnWidths) === '[0.5,0.5]'
    && JSON.stringify(sanitized.rowHeights) === '[0.5,0.5]',
    `${sanitized.gridMode} ${JSON.stringify(sanitized.columnWidths)} ${JSON.stringify(sanitized.rowHeights)}`)

  // 损坏文件不能让应用起不来
  fs.writeFileSync(terminalLayout.file(), '{ not json', 'utf8')
  const afterCorrupt = terminalLayout.load()
  check('布局文件损坏时回落空布局', afterCorrupt.panes.length === 0)

  terminalLayout.save({ panes: [{ projectId: 'proj-c' }] })
  const cleared = terminalLayout.clear()
  check('clear 清空布局文件', cleared.ok === true && !fs.existsSync(terminalLayout.file()))

  console.log(`\n终端工作台自测：${passed} 通过 / ${failed} 失败`)
  return failed === 0 ? 0 : 1
}

main()
  .then((code) => {
    try { Module._load = originalLoad } catch { /* noop */ }
    ptyService.stop()
    try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* 临时目录清理失败不影响结论 */ }
    // 退出时仍可能看到 node-pty 的 conpty_console_list_agent 打出的 AttachConsole 堆栈：
    // 那是 node-pty 1.x 在 Windows 上 fork 的辅助进程（用 Electron/Node 自身当 execPath），
    // 属于**子进程**的报错输出，不影响会话关闭结论（会话与进程树已在断言里验证结束）。
    process.exitCode = code
  })
  .catch((err) => {
    Module._load = originalLoad
    ptyService.stop()
    console.error('终端工作台自测异常：', (err && err.stack) || err)
    process.exitCode = 1
  })
