/**
 * 发布取消（真实 Bash + 真实 deploy.sh，Docker 为替身）：
 *   node scripts/deploy-cancel-shell-selftest.cjs
 *
 * 覆盖 2026-12-10 的问题：客户端「取消」只断开 SSH 连接，服务器上的镜像构建继续跑完，发布还会继续
 * 切换版本；构建进程被结束后，发布脚本又按「发布被中断」整套回滚，把运行正常的旧版本重启一遍。
 *   - 构建阶段取消：构建进程被结束，发布以「已取消」退出；旧版本不被停止或重启，未启用的版本目录被清理
 *   - 切换服务开始后取消：答复无法取消，发布继续完成
 *   - 构建本身失败：仍按原样失败，旧版本保持运行
 *   - 构建阶段收到中断信号：与取消相同，不回滚
 *   - 没有发布在进行、锁已过期、正在执行的是回滚：各自如实答复
 */
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { setTimeout: delay } = require('node:timers/promises')
const { buildPackage } = require('../electron/deploy/packager')

const tempRoot = fs.realpathSync.native(os.tmpdir())
const root = fs.mkdtempSync(path.join(tempRoot, 'deploy-cancel-'))
const posix = (p) => path.resolve(p).replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase())
const bash = process.platform === 'win32' && fs.existsSync('C:/Program Files/Git/bin/bash.exe') ? 'C:/Program Files/Git/bin/bash.exe' : 'bash'
const deploy = fs.readFileSync(path.join(__dirname, '../electron/deploy/scripts/deploy.sh'), 'utf8').replace(/\r\n/g, '\n')
const lib = path.join(root, 'functions.sh')
const library = deploy.slice(0, deploy.lastIndexOf('case "$CMD" in'))
fs.writeFileSync(lib, library)
// 完整脚本（含子命令分发）落成 LF 的临时副本：工作区可能被检出为 CRLF，bash 遇到 \r 会语法错误
const script = path.join(root, 'deploy.sh')
fs.writeFileSync(script, deploy)
const env = { ...process.env, MSYS: process.platform === 'win32' ? 'winsymlinks:nativestrict' : undefined }
const packages = []
let passed = 0
function step(title) { passed += 1; console.log(`  ✓ ${title}`) }
function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}
const read = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
const trace = (f) => read(f.trace).split(/\r?\n/).filter(Boolean)
const stageOf = (home) => read(path.join(home, '.deploy.lock', 'stage')).trim()
const history = (home) => read(path.join(home, 'deploy-history.jsonl'))
const describe = (r) => `status=${r.status} signal=${r.signal} error=${r.error ? r.error.message : ''}\n${r.stdout}${r.stderr}`

/** 一台已有运行版本 stable 的服务器，上传好了新版本 1.0.0 的发布包 */
async function fixture(name) {
  const dir = path.join(root, name)
  const home = path.join(dir, 'home')
  const source = path.join(dir, 'source')
  write(path.join(source, 'docker-compose.yml'), 'services:\n  app:\n    image: busybox\n')
  write(path.join(source, 'app.js'), 'console.log("1.0.0")\n')
  const pkg = await buildPackage({ projectDir: source, appName: `cancel-${name}`, version: '1.0.0' })
  packages.push(pkg.zipPath)
  write(path.join(home, 'uploads/bundle.zip'), fs.readFileSync(pkg.zipPath))
  write(path.join(home, 'releases/stable/docker-compose.yml'), 'services:\n  app:\n    image: busybox\n')
  return { dir, home, trace: path.join(dir, 'trace') }
}

/** 真实执行 deploy.sh 的 do_deploy；Docker 为替身，compose 子命令按第四个参数记入跟踪文件 */
function startDeploy(f, { build = 'ok', up = 'ok', signal = false } = {}) {
  const runner = path.join(f.dir, 'run.sh')
  const lines = [
    // 参数一次性传给 source：部署脚本在顶层解析位置参数
    "source '" + posix(lib) + "' deploy --app cancel-app --home '" + posix(f.home) + "' --package bundle.zip --version 1.0.0 --compose docker-compose.yml"
      + ' --no-backup-code --no-backup-db --auto-rollback --no-health --keep-releases 10 --keep-backups 10 --delete-upload',
    "ln -sfn '" + posix(path.join(f.home, 'releases/stable')) + "' '" + posix(path.join(f.home, 'current')) + "'",
    "export CANCEL_TRACE='" + posix(f.trace) + "'",
    'DEPLOY_PID=$$; export DEPLOY_PID',
    'docker() {',
    '  echo "${4:-}" >> "$CANCEL_TRACE"',
    '  case "${4:-}" in',
    // 替身里的位置参数必须带默认值：部署脚本顶层有 set -u
    "    build) [ '" + build + "' = fail ] && return 1; [ '" + build + "' = slow ] || return 0",
    ...(signal ? ['      ( sleep 2; kill -TERM "$DEPLOY_PID" ) &'] : []),
    '      sleep 20; echo build-finished >> "$CANCEL_TRACE" ;;',
    "    up) [ '" + up + "' = slow ] && sleep 4; return 0 ;;",
    '    ps) printf "app-1\\n" ;;',
    '  esac',
    // 其余调用（含容器状态查询 docker inspect -f …）一律成功并回答运行中
    '  [ "${2:-}" = -f ] && printf "true\\n"',
    '  return 0',
    '}',
    'export -f docker',
    'do_deploy',
    '',
  ]
  fs.writeFileSync(runner, lines.join('\n'))
  let stdout = '', stderr = ''
  const child = spawn(bash, [posix(runner)], { env, windowsHide: true })
  child.stdout.on('data', (d) => { stdout += d })
  child.stderr.on('data', (d) => { stderr += d })
  const done = new Promise((resolve) => {
    child.on('exit', (status, signalName) => resolve({ status, signal: signalName, stdout, stderr, error: null }))
  })
  // 等待服务器进入某个阶段时用来查看已经产生的输出
  done.soFar = () => `${stdout}${stderr}`
  return done
}

/** 等待服务器进入某个阶段；超时时带上发布脚本到目前为止的输出 */
async function waitStage(running, predicate, what) {
  const deadline = Date.now() + 15000
  while (!predicate()) {
    assert.ok(Date.now() < deadline, `等待超时：${what}\n${running.soFar()}`)
    await delay(50)
  }
}

async function waitFor(predicate, what) {
  const deadline = Date.now() + 15000
  while (!predicate()) {
    assert.ok(Date.now() < deadline, `等待超时：${what}`)
    await delay(50)
  }
}

/** 在另一个会话里执行 cancel 子命令（客户端取消时走的就是这条路径）。
 *  必须是异步的：同步等待会挡住 Node 的事件循环，已经退出的发布进程得不到回收，被取消命令判成仍然存活。 */
function runCancel(home) {
  return new Promise((resolve) => {
    const child = spawn(bash, [posix(script), 'cancel', '--home', posix(home)], { env, windowsHide: true })
    const out = { stdout: '', stderr: '', status: null, signal: null, error: null }
    child.stdout.on('data', (d) => { out.stdout += d })
    child.stderr.on('data', (d) => { out.stderr += d })
    child.on('exit', (status, signalName) => resolve({ ...out, status, signal: signalName }))
  })
}

function assertOldVersionUntouched(f, detail) {
  assert.deepEqual(trace(f).filter((line) => line === 'down' || line === 'up'), [], `不得停止或重启运行中的版本：${detail}\n${trace(f).join(',')}`)
  const current = fs.realpathSync.native(path.join(f.home, 'current')).replace(/\\/g, '/').toLowerCase()
  assert(current.endsWith('/releases/stable'), `current 仍指向旧版本：${detail}\n${current}`)
}

async function main() {
  // ── 1. 构建阶段取消：结束构建，不回滚 ──
  const duringBuild = await fixture('during-build')
  let running = startDeploy(duringBuild, { build: 'slow' })
  await waitStage(running, () => stageOf(duringBuild.home) === 'build' && trace(duringBuild).includes('build'), '构建开始')
  let cancel = await runCancel(duringBuild.home)
  done = await running
  assert.match(cancel.stdout, /__CANCEL_OK__:发布已取消，运行中的版本未受影响/, `${describe(cancel)}\n${describe(done)}`)
  assert.equal(done.status, 2, describe(done))
  assert.match(done.stdout, /收到取消请求，正在结束镜像构建/, describe(done))
  assert.match(done.stdout, /__DEPLOY_CANCEL__:发布已取消：镜像构建已停止，运行中的版本未受影响/, describe(done))
  assert.doesNotMatch(done.stdout, /__DEPLOY_FAIL__|__DEPLOY_OK__|回滚/, describe(done))
  assertOldVersionUntouched(duringBuild, describe(done))
  assert.equal(fs.existsSync(path.join(duringBuild.home, 'releases/1.0.0')), false, `未启用的版本目录应删除：${describe(done)}`)
  assert.match(history(duringBuild.home), /"version":"1.0.0","status":"canceled"/)
  assert.equal(fs.existsSync(path.join(duringBuild.home, '.deploy.lock')), false)
  step('构建阶段取消：构建被结束，旧版本不被停止或重启，未启用的版本目录清理，服务器历史记为已取消')

  // ── 2. 切换服务开始后取消：如实答复无法取消，发布继续完成 ──
  const switching = await fixture('switching')
  running = startDeploy(switching, { up: 'slow' })
  await waitStage(running, () => stageOf(switching.home) === 'start' && trace(switching).includes('up'), '开始切换服务')
  cancel = await runCancel(switching.home)
  assert.match(cancel.stdout, /__CANCEL_LATE__:发布已开始切换服务，无法取消；本次发布会继续完成，失败时自动回滚/, describe(cancel))
  done = await running
  assert.equal(done.status, 0, describe(done))
  assert.match(done.stdout, /__DEPLOY_OK__:1.0.0/, describe(done))
  assert.equal(fs.existsSync(path.join(switching.home, '.deploy.lock', 'cancel')), false, '无法取消时不得留下取消请求')
  assert.match(history(switching.home), /"status":"success"/)
  step('切换服务开始后取消：答复无法取消，不留取消请求，发布继续完成')

  // ── 3. 构建本身失败：仍按原样失败，旧版本保持运行 ──
  const buildFailed = await fixture('build-failed')
  done = await startDeploy(buildFailed, { build: 'fail' })
  assert.equal(done.status, 1, describe(done))
  assert.match(done.stdout, /__DEPLOY_FAIL__:Docker 镜像构建失败（旧版本保持运行）/, describe(done))
  assert.doesNotMatch(done.stdout, /__DEPLOY_CANCEL__/, describe(done))
  assertOldVersionUntouched(buildFailed, describe(done))
  assert.equal(fs.existsSync(path.join(buildFailed.home, '.deploy.lock')), false)
  step('构建本身失败：仍按原样失败，旧版本保持运行')

  // ── 4. 构建阶段收到中断信号：与取消相同，不回滚 ──
  const signaled = await fixture('signaled')
  done = await startDeploy(signaled, { build: 'slow', signal: true })
  assert.equal(done.status, 2, describe(done))
  assert.match(done.stdout, /__DEPLOY_CANCEL__:发布被中断，已停止（运行中的版本未受影响）/, describe(done))
  assertOldVersionUntouched(signaled, describe(done))
  assert.equal(fs.existsSync(path.join(signaled.home, 'releases/1.0.0')), false, `未启用的版本目录应删除：${describe(done)}`)
  assert.match(history(signaled.home), /"status":"canceled"/)
  assert.equal(fs.existsSync(path.join(signaled.home, '.deploy.lock')), false)
  step('构建阶段收到中断信号：停止构建并清理，不回滚')

  // ── 5. 没有发布、锁已过期、正在执行回滚、构建不响应请求 ──
  const idle = await fixture('idle')
  cancel = await runCancel(idle.home)
  assert.match(cancel.stdout, /__CANCEL_NONE__/)
  write(path.join(idle.home, '.deploy.lock', 'pid'), '99999999\n')
  cancel = await runCancel(idle.home)
  assert.match(cancel.stdout, /__CANCEL_NONE__/, describe(cancel))
  assert.equal(fs.existsSync(path.join(idle.home, '.deploy.lock')), true, '过期锁留给下一次发布接管，取消子命令不删')
  // 另一个会话里的长驻进程占着锁：它不是发布脚本，不会响应取消请求
  const holderPid = path.join(idle.dir, 'holder.pid')
  const holder = spawn(bash, ['-c', "printf '%s\\n' \"$$\" > '" + posix(holderPid) + "'; sleep 120"], { env, windowsHide: true })
  try {
    await waitFor(() => read(holderPid).trim() !== '', '占锁进程启动')
    const lock = (...parts) => path.join(idle.home, '.deploy.lock', ...parts)
    write(lock('pid'), read(holderPid))
    write(lock('cmd'), 'rollback\n')
    cancel = await runCancel(idle.home)
    assert.match(cancel.stdout, /__CANCEL_LATE__:服务器上正在执行回滚，无法取消；请等待回滚完成/, describe(cancel))
    assert.equal(cancel.status, 3)
    write(lock('cmd'), 'deploy\n')
    write(lock('stage'), 'start\n')
    cancel = await runCancel(idle.home)
    assert.match(cancel.stdout, /__CANCEL_LATE__:发布已开始切换服务，无法取消；本次发布会继续完成，失败时自动回滚/, describe(cancel))
    assert.equal(cancel.status, 3)
    assert.equal(fs.existsSync(lock('cancel')), false, '无法取消时不得留下取消请求')
    // 等满上限后答复「已请求取消」：请求文件留给发布脚本在安全点读取（约 15 秒）
    write(lock('stage'), 'build\n')
    cancel = await runCancel(idle.home)
    assert.match(cancel.stdout, /__CANCEL_PENDING__:已请求取消，服务器会在当前步骤（镜像构建）结束后停止；运行中的版本未受影响/, describe(cancel))
    assert.equal(cancel.status, 4)
    assert.equal(fs.existsSync(lock('cancel')), true, '已请求取消时保留取消请求')
  } finally {
    holder.kill()
  }
  step('没有发布、锁已过期、正在执行回滚、发布不响应请求：各自如实答复')
  console.log(`发布取消自测通过（${passed} 组）`)
}

main().catch((error) => {
  console.error(error && error.stack || error)
  process.exitCode = 1
}).finally(() => {
  for (const file of packages) { try { fs.rmSync(file, { force: true }) } catch { /* 临时包已清理 */ } }
  try { if (path.dirname(root) === tempRoot && path.basename(root).startsWith('deploy-cancel-')) fs.rmSync(root, { recursive: true, force: true }) } catch { /* 留给系统清理 */ }
})
