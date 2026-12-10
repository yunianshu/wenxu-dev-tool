/** 发布取消的客户端一侧（发布服务，SSH 与服务器为替身；服务器脚本的行为由 deploy-cancel-shell-selftest.cjs 用真实 Bash 验证）：
 *  node scripts/deploy-cancel-selftest.cjs
 *
 * 覆盖 2026-12-10 的问题：点「取消发布」只断开 SSH 连接，服务器上的镜像构建继续跑完，发布还会继续切换版本。
 *   - 服务器同意取消：保留连接等脚本收尾，任务按服务器报告的结果记为已取消，运行中的版本不受影响
 *   - 服务器已开始切换服务：如实提示无法取消，继续等发布完成，结果按成功记录
 *   - 服务器上已没有发布在跑、取消请求送不到：才断开连接
 *   - 服务器拒绝取消（已开始切换服务）而脚本恰好先结束：等答复后再判定，记为成功
 *   - 取消请求到达时服务器已完成切换：沿用「取消不打标签」的约定记为已取消，并提示线上已是新版本
 *   - 构建超过设定时限：自动走同一条取消链路，任务记为失败并说明原因
 *   - 配置项 docker.buildTimeoutMin 的默认值与归一化 */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto')
const { Writable } = require('stream')
const { setTimeout: delay } = require('node:timers/promises')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-cancel-client-'))
const electronPath = require.resolve('electron')
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: {
  app: { getPath: () => path.join(root, 'userdata') }, safeStorage: { isEncryptionAvailable: () => false },
} }
const projects = require('../electron/deploy/deploy-projects')

// 构建时限以分钟为单位；这里把它缩短到 150 毫秒，验证到点之后的取消链路（时机本身由 deploy-build-progress-selftest.cjs 覆盖）
const progressModule = require('../electron/deploy/build-progress')
const realCreate = progressModule.createBuildProgress
progressModule.createBuildProgress = (options) => realCreate({ ...options, timeoutMs: options.timeoutMs > 0 ? 150 : 0 })
const service = require('../electron/deploy/deploy-service')

const ssh = require('../electron/deploy/ssh-service')
const remote = new Map(), connections = [], closes = [], cancelCommands = []
const server = { deploy: null, onCancel: null }
ssh.connect = async (config) => {
  const conn = {
    host: config.host, port: config.port, __drop: null,
    sftp: (cb) => cb(null, { end() {}, createWriteStream(file, options) {
      assert.equal(options.mode, 0o600)
      const chunks = []
      return new Writable({ write(chunk, _, done) { chunks.push(chunk); done() }, final(done) { remote.set(file, Buffer.concat(chunks)); done() } })
    } }),
  }
  connections.push(conn)
  return conn
}
// 断开连接的效果：正在执行的命令立即失败（与真实 ssh-service 的断连处理一致）
ssh.close = (conn) => { closes.push(conn); if (conn && conn.__drop) conn.__drop() }
ssh.mkdirp = async () => {}
ssh.upload = async (_, local, target) => { remote.set(target, fs.readFileSync(local)) }
ssh.exec = async (conn, command, onLine) => {
  if (command.startsWith('sha256sum')) {
    const file = command.match(/^sha256sum '([^']+)'/)[1]
    assert(remote.has(file), `校验的文件必须已上传: ${file}`)
    return { code: 0, stdout: crypto.createHash('sha256').update(remote.get(file)).digest('hex') }
  }
  if (/\/deploy\.sh' 'deploy' /.test(command)) {
    return new Promise((resolve, reject) => {
      const ctx = {
        command,
        onLine,
        finish(code, text) { if (text) onLine(text); resolve({ code, stdout: text || '', stderr: '' }) },
        interrupt() { reject(new Error('SSH 连接已断开')) },
      }
      conn.__drop = ctx.interrupt
      server.deploy(ctx)
    })
  }
  if (/\/deploy\.sh' cancel --home /.test(command)) { cancelCommands.push(command); return server.onCancel() }
  return { code: 0, stdout: '', stderr: '' }
}

const logs = [], buildWaiters = []
service.setEmitter((channel, payload) => {
  if (channel === 'deploy:log') logs.push(`[${payload.level}] ${payload.text}`)
  if (channel === 'deploy:stage' && payload.stage === 'build' && payload.status === 'running') {
    for (const wake of buildWaiters.splice(0)) wake()
  }
})
const whenBuildRunning = () => new Promise((resolve) => { buildWaiters.push(resolve) })
async function until(predicate, what) {
  const deadline = Date.now() + 8000
  while (!predicate()) {
    assert.ok(Date.now() < deadline, `等待超时：${what}\n${logs.join('\n')}`)
    await delay(10)
  }
}
const logText = () => logs.join('\n')

const writeTree = (dir, files) => {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
}
const pkg = (version) => `${JSON.stringify({ name: 'app', version }, null, 2)}\n`
const COMPOSE = 'services:\n  app:\n    image: demo:latest\n    build: .\n'

/** 一台服务器上已有发布项目；buildTimeoutMin 为服务器镜像构建的时限（分钟） */
function seed(name, { buildTimeoutMin = 0 } = {}) {
  const dir = path.join(root, name)
  writeTree(dir, { 'docker-compose.yml': COMPOSE, 'package.json': pkg('1.0.0') })
  const project = projects.defaultProject()
  project.configMode = 'manual'
  project.deployMode = 'docker'
  project.name = name
  project.localPath = dir
  project.version = { strategy: 'manual', manual: '1.0.0' }
  project.docker.buildTimeoutMin = buildTimeoutMin
  Object.assign(project.targets[0], {
    server: { host: `${name}.example.invalid`, port: 22, username: 'root', authType: 'password', keyPath: '', secret: '', passphrase: '' },
    remotePath: `/home/test/${name}`,
    health: { strategy: 'manual', enabled: false, url: '', timeout: 90, interval: 3 },
    db: { strategy: 'manual', enabled: false, type: 'postgres', container: '', name: '', user: '' },
  })
  assert(projects.save(project).ok)
  return project.id
}
const targetOf = (id) => projects.list().find((p) => p.id === id).targets[0]
const cancelCommandFor = (name) => `bash '/home/test/${name}/deployer/deploy.sh' cancel --home '/home/test/${name}'`

/** 开始一次发布并等到服务器进入镜像构建阶段；返回 { run, ctx, conn } */
async function startBuild(name, options, opening) {
  logs.length = 0
  cancelCommands.length = 0
  closes.length = 0
  let ctx = null
  server.deploy = (c) => { ctx = c; if (opening) c.onLine(opening) }
  server.onCancel = options.onCancel
  const id = seed(name, options)
  const running = whenBuildRunning()
  const run = service.run(id, targetOf(id).id)
  await running
  assert(ctx, '服务器脚本应已开始执行')
  return { id, run, ctx, conn: connections.at(-1) }
}

let passed = 0
const step = (title) => { passed += 1; console.log(`  ✓ ${title}`) }
// 等待挂起而事件循环里又没有计时器时，进程会静默退出并返回 0；用看门狗把这种情况变成明确的失败
const watchdog = setTimeout(() => { console.error(`自测超时，已产生的日志：\n${logText()}`); process.exit(2) }, 30000)

;(async () => {
  const BUILDING = '__STAGE__:extract\n__STAGE__:build\n#10 2.474 (  1/222) Installing chromium-angle (158.0.8127.107-r0)\n'
  const CANCEL_MARK = '__DEPLOY_CANCEL__:发布已取消：镜像构建已停止，运行中的版本未受影响\n'

  // ── 1. 服务器同意取消：保留连接，按服务器报告的结果记为已取消 ──
  {
    const { id, run, ctx } = await startBuild('cancel-ok', { onCancel: () => ({ code: 0, stdout: '__CANCEL_OK__:发布已取消，运行中的版本未受影响\n' }) }, BUILDING)
    assert.deepEqual(await service.cancel(id), { ok: true }, '已受理')
    await until(() => cancelCommands.length === 1, '取消请求送达')
    assert.equal(cancelCommands[0], cancelCommandFor('cancel-ok'), '取消走 deploy.sh 的 cancel 子命令，部署目录与发布一致')
    assert.equal(closes.length, 0, '服务器同意取消后不得断开连接：结果要靠这条连接读回来')
    assert.match(logText(), /\[warn\] 发布已取消，运行中的版本未受影响/)
    ctx.finish(2, '[WARN]  收到取消请求，正在结束镜像构建……\n' + CANCEL_MARK)
    const record = await run
    assert.equal(record.status, 'canceled', `${record.status} ${record.message}`)
    assert.equal(record.message, '发布已取消：镜像构建已停止，运行中的版本未受影响')
    assert.equal(record.stages.build.status, 'failed')
    assert.equal(record.stages.start.status, 'waiting', '没有走到启动服务')
    assert.equal(record.stages.datasync.status, 'skipped')
    assert.equal(closes.length, 1, '脚本结束后才断开连接')
    assert.deepEqual(await service.cancel(id), { ok: false, error: '该发布任务已结束' })
    assert.equal(cancelCommands.length, 1)
    step('服务器同意取消：保留连接读到结果，任务记为已取消')
  }

  // ── 2. 服务器已开始切换服务：无法取消，继续等发布完成 ──
  {
    const LATE = '__CANCEL_LATE__:发布已开始切换服务，无法取消；本次发布会继续完成，失败时自动回滚'
    const { id, run, ctx } = await startBuild('cancel-late', { onCancel: () => ({ code: 3, stdout: LATE + '\n' }) }, '__STAGE__:extract\n__STAGE__:build\n__STAGE__:start\n')
    await service.cancel(id)
    await until(() => logs.some((line) => line.includes(LATE.slice('__CANCEL_LATE__:'.length))), '显示服务器的答复')
    assert.equal(closes.length, 0, '无法取消时不得断开连接')
    assert.deepEqual(await service.cancel(id), { ok: true })
    assert.equal(cancelCommands.length, 1, '同一次取消只向服务器请求一次')
    ctx.finish(0, '__STAGE__:health\n__DEPLOY_OK__:1.0.0\n')
    const record = await run
    assert.equal(record.status, 'success', `${record.status} ${record.message}`)
    assert.equal(record.message, '1.0.0')
    assert.equal(record.stages.health.status, 'success')
    assert.equal(closes.length, 1)
    step('服务器已开始切换服务：提示无法取消，不断开连接，发布完成后记为成功')
  }

  // ── 3. 服务器记下请求、当前步骤结束后才停止 ──
  {
    const { id, run, ctx } = await startBuild('cancel-pending', { onCancel: () => ({ code: 4, stdout: '__CANCEL_PENDING__:已请求取消，服务器会在当前步骤（镜像构建）结束后停止；运行中的版本未受影响\n' }) }, BUILDING)
    await service.cancel(id)
    await until(() => logs.some((line) => line.includes('已请求取消，服务器会在当前步骤')), '显示服务器的答复')
    assert.equal(closes.length, 0)
    ctx.finish(2, '__DEPLOY_CANCEL__:发布已取消：新版本尚未启用，运行中的版本未受影响\n')
    const record = await run
    assert.equal(record.status, 'canceled', `${record.status} ${record.message}`)
    assert.equal(record.message, '发布已取消：新版本尚未启用，运行中的版本未受影响')
    step('服务器记下请求：保留连接，按脚本最后报告的结果记为已取消')
  }

  // ── 4. 服务器上已没有发布在跑：才断开连接 ──
  {
    const { id, run, conn } = await startBuild('cancel-none', { onCancel: () => ({ code: 0, stdout: '__CANCEL_NONE__:服务器上没有正在进行的发布\n' }) }, BUILDING)
    assert.deepEqual(await service.cancel(id), { ok: true })
    await until(() => closes.includes(conn), '服务器上没有发布在跑时断开连接')
    const record = await run
    assert.equal(record.status, 'canceled', `${record.status} ${record.message}`)
    assert.match(record.message, /已取消并断开连接/)
    assert.doesNotMatch(record.message, /自动回滚$/, '不再一律声称服务器会自动回滚')
    assert.match(logText(), /服务器上没有正在进行的发布脚本/)
    step('服务器上已没有发布在跑：断开连接，任务记为已取消并说明服务器状态需确认')
  }

  // ── 5. 取消请求送不到服务器：断开连接 ──
  {
    const { id, run, conn } = await startBuild('cancel-undelivered', { onCancel: () => { throw new Error('Channel open failure') } }, BUILDING)
    await service.cancel(id)
    await until(() => closes.includes(conn), '取消请求送不到时断开连接')
    const record = await run
    assert.equal(record.status, 'canceled', `${record.status} ${record.message}`)
    assert.match(logText(), /取消请求未能送达服务器（Channel open failure），已断开连接/)
    step('取消请求送不到服务器：断开连接并说明原因')
  }

  // ── 6. 取消请求到达时服务器已完成切换：按「取消不打标签」的既有约定记为已取消，并说明线上其实是新版本 ──
  {
    const { id, run, ctx } = await startBuild('cancel-race', { onCancel: () => ({ code: 0, stdout: '__CANCEL_NONE__:服务器上没有正在进行的发布\n' }) }, '__STAGE__:extract\n__STAGE__:build\n__STAGE__:start\n')
    await service.cancel(id)
    await until(() => cancelCommands.length === 1, '取消请求送达')
    ctx.finish(0, '__STAGE__:health\n__DEPLOY_OK__:1.0.0\n')
    const record = await run
    assert.equal(record.status, 'canceled', `${record.status} ${record.message}`)
    assert.equal(record.message, '用户取消')
    assert.equal(record.gitTag, undefined, '取消的发布不打标签')
    assert.equal(closes.length, 1, '发布照常完成，脚本结束后才断开连接')
    assert.match(logText(), /取消请求到达时服务器已完成切换：新版本已在运行。本次记为已取消、不打标签，请查询线上版本确认/)
    step('取消请求到达时服务器已完成切换：记为已取消、不打标签，并提示线上已是新版本')
  }

  // ── 7. 服务器拒绝取消的答复比脚本结果晚到：仍按「无法取消」记为成功 ──
  {
    const opening = '__STAGE__:extract\n__STAGE__:build\n__STAGE__:start\n'
    const late = '__CANCEL_LATE__:发布已开始切换服务，无法取消；本次发布会继续完成，失败时自动回滚\n'
    const { id, run, ctx } = await startBuild('cancel-late-slow', { onCancel: () => new Promise((resolve) => setTimeout(() => resolve({ code: 3, stdout: late }), 300)) }, opening)
    await service.cancel(id)
    await until(() => cancelCommands.length === 1, '取消请求送达')
    ctx.finish(0, '__STAGE__:health\n__DEPLOY_OK__:1.0.0\n')
    const record = await run
    assert.equal(record.status, 'success', `服务器的答复是「无法取消」，发布已完成，不能记成已取消：${record.status} ${record.message}`)
    assert.equal(record.message, '1.0.0')
    assert.match(logText(), /发布已开始切换服务，无法取消；本次发布会继续完成，失败时自动回滚/)
    step('服务器拒绝取消的答复晚于脚本结果到达：等答复后再判定，记为成功')
  }

  // ── 7. 构建超过设定时限：自动取消，任务记为失败 ──
  {
    const opened = whenBuildRunning()
    logs.length = 0; cancelCommands.length = 0; closes.length = 0
    server.deploy = (ctx) => {
      ctx.onLine(BUILDING)
      // 服务器收到取消后结束构建并报告
      setTimeout(() => ctx.finish(2, CANCEL_MARK), 500).unref?.()
    }
    server.onCancel = () => ({ code: 0, stdout: '__CANCEL_OK__:发布已取消，运行中的版本未受影响\n' })
    const id = seed('build-timeout', { buildTimeoutMin: 20 })
    const run = service.run(id, targetOf(id).id)
    await opened
    await until(() => cancelCommands.length === 1, '超时后自动发出取消请求')
    assert.equal(cancelCommands[0], cancelCommandFor('build-timeout'))
    assert.equal(closes.length, 0, '超时取消不断开连接，等服务器报告结果')
    const record = await run
    assert.equal(record.status, 'failed', `${record.status} ${record.message}`)
    assert.equal(record.message, '镜像构建超过 20 分钟仍未完成，已自动停止；运行中的版本不受影响')
    assert.equal(record.stages.build.status, 'failed')
    assert.equal(record.stages.start.status, 'waiting')
    assert.equal(closes.length, 1, '脚本结束后才断开连接')
    // 提示里的分钟数取自计时器（自测把计时器缩短成了 150 毫秒，所以是 1 分钟）；任务结论里的分钟数取自配置
    assert.match(logText(), /\[error\] 镜像构建超过 \d+ 分钟仍未完成，正在取消本次发布；运行中的版本不受影响/)
    step('构建超过设定时限：自动请求服务器取消，任务记为失败并说明原因')
  }

  // ── 8. 构建超时且取消请求送不到：断开连接，仍记为失败 ──
  {
    const opened = whenBuildRunning()
    logs.length = 0; cancelCommands.length = 0; closes.length = 0
    server.deploy = (ctx) => ctx.onLine(BUILDING)
    server.onCancel = () => { throw new Error('Channel open failure') }
    const id = seed('build-timeout-lost', { buildTimeoutMin: 20 })
    const run = service.run(id, targetOf(id).id)
    await opened
    const conn = connections.at(-1)
    const record = await run
    assert.equal(record.status, 'failed', `${record.status} ${record.message}`)
    assert.equal(record.message, '镜像构建超过 20 分钟仍未完成，已停止本次发布；运行中的版本不受影响')
    assert.equal(closes.includes(conn), true, '取消请求送不到时断开连接')
    step('构建超时且取消请求送不到：断开连接，任务仍记为失败')
  }

  // ── 配置项：docker.buildTimeoutMin 默认不限，范围 0~720 ──
  {
    assert.equal(projects.defaultProject().docker.buildTimeoutMin, 0)
    for (const [input, expected] of [[45, 45], ['30', 30], [12.7, 12], [1000, 720], [1, 1], [0, 0], [-5, 0], ['abc', 0], [null, 0], ['', 0]]) {
      const project = projects.defaultProject()
      project.name = `timeout-${String(input)}`
      project.localPath = root
      project.docker.buildTimeoutMin = input
      assert(projects.save(project).ok)
      assert.equal(projects.list().find((p) => p.name === project.name)?.docker.buildTimeoutMin, expected, `buildTimeoutMin=${JSON.stringify(input)}`)
    }
    step('配置项 docker.buildTimeoutMin：默认不限，取整并限制在 0~720')
  }

  console.log(`发布取消（客户端）自测通过（${passed} 组）`)})().catch((e) => { console.error(e.stack); process.exitCode = 1 }).finally(() => {
  clearTimeout(watchdog)
  if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('deploy-cancel-client-')) fs.rmSync(root, { recursive: true, force: true })
})
