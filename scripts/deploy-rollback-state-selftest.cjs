/** SSH 替身验证连接期互斥、取消、失败结果及历史服务器脚本更新。 */
const assert = require('assert/strict'), fs = require('fs'), path = require('path')
const { EventEmitter } = require('events')
const vm = require('vm')
const { compileWithStubs, REAL } = require('./selftest-helpers/compile-with-stubs.cjs')
const project = { id: 'fixture', name: '隔离项目', deployMode: 'script', targets: [{ id: 't', name: '测试', server: { host: 'fixture.invalid' }, remotePath: '/fixture', health: { enabled: false } }] }
let connect, commands = [], uploaded = [], records = [], events = [], executionFailed = false
const history = { writeLog: () => '隔离日志', add: record => records.push(structuredClone(record)) }
const ssh = {
  connect: () => new Promise((resolve, reject) => { connect = { resolve, reject } }),
  close: conn => { if (conn) conn.closed = true },
  mkdirp: async () => {}, remoteJoin: (...parts) => parts.join('/'),
  exec: async (conn, command, onLine) => {
    assert.equal(conn.closed, false)
    commands.push(command)
    if (!onLine) return { code: 0, stdout: 'stable\n' }
    onLine('__STAGE__:start\n__STAGE__:health\n' + (executionFailed ? '__DEPLOY_FAIL__:目标健康失败（已自动回滚到 stable）\n' : '__DEPLOY_OK__:target\n'))
    return { code: executionFailed ? 1 : 0, stdout: '' }
  },
}
function connection() {
  return { closed: false, sftp: cb => cb(null, { end() {}, createWriteStream(remote) {
    const stream = new EventEmitter()
    stream.end = content => { uploaded.push({ remote, content }); queueMicrotask(() => stream.emit('close')) }
    return stream
  } }) }
}
// 部署实现拆成了同目录的多个模块（deploy-service.js 只做聚合转发），替身要同样套到这些子模块上；
// deploy-script / local-command 是入口没有直接引用的内部模块（deploy.sh 读取与输出协议、本机命令执行），需要点名
const service = compileWithStubs('../electron/deploy/deploy-service.js', (name) => {
  if (name === './ssh-service') return ssh
  if (name === './deploy-projects') return { list: () => [project], getCredentials: () => ({}) }
  if (name === './history') return history
  if (name === './output-cleanup') return require('../electron/deploy/output-cleanup')
  if (name.startsWith('.')) return {}
  return REAL
}, { implementation: ['./deploy-script', './local-command'] })
service.setEmitter((channel, payload) => { if (channel === 'deploy:done') events.push(payload.record) })
// 执行真实 IPC 注册函数，验证项目页与部署页都不能绕过正在运行的任务。
const handlers = new Map(), writes = []
const backend = new Proxy({}, { get: (_, name) => () => { writes.push(name); return { ok: true } } })
// 运行期写入拦截的 IPC 处理段按功能拆在 electron/ipc/ 下（函数体逐字未变），仍按源码文本截取后单独求值
const ipcSources = ['deploy-ipc', 'projects-ipc'].map((name) => fs.readFileSync(path.resolve(__dirname, `../electron/ipc/${name}.js`), 'utf8'))
const context = { ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, deployService: service, deployProjects: backend, projectService: backend, aiDeploy: backend }
const ipcCases = [
  ['projects:save', { id: 'fixture' }], ['projects:remove', 'fixture'],
  ['deploy:projects:save', { id: 'fixture' }], ['deploy:projects:copyConfig', { fromProjectId: 'other-project', toProjectId: 'fixture' }], ['deploy:projects:remove', 'fixture'],
  ['deploy:ai:apply', { projectId: 'fixture', targetId: 't', plan: {} }],
]
for (const [name] of ipcCases) {
  const source = ipcSources.find((text) => text.includes(`ipcMain.handle('${name}'`))
  assert(source, name)
  const start = source.indexOf(`ipcMain.handle('${name}'`)
  assert(start >= 0, name)
  const end = name === 'deploy:ai:apply' ? source.indexOf('\n  })', start) + 5 : source.indexOf('\n', start)
  vm.runInNewContext(source.slice(start, end), context)
}
async function main() {
  let flight = service.rollback('fixture', 'target', 't')
  assert.equal(service.isBusy(), true)
  assert.equal(service.isBusy('fixture'), true)
  assert.equal(service.isBusy('other-project'), false)
  for (const [name, payload] of ipcCases) assert.equal(handlers.get(name)(null, payload).ok, false, name + ' 应拦截运行期写入')
  assert.equal(writes.length, 0)
  assert.equal(handlers.get('projects:save')(null, { id: 'other-project' }).ok, true, '其他项目的基础编辑不受影响')
  assert.equal(handlers.get('deploy:projects:save')(null, { id: 'other-project' }).ok, true, '其他项目的部署配置可以保存')
  assert.equal(handlers.get('deploy:projects:copyConfig')(null, { fromProjectId: 'fixture', toProjectId: 'other-project' }).ok, true, '读取运行项目配置可用于复制连接')
  await assert.rejects(service.rollback('fixture', 'target', 't'), /已有发布任务/)
  await assert.rejects(service.run('fixture', 't'), /已有发布任务/)
  await assert.rejects(service.restoreDbBackup('fixture', 't', 'db_fixture.sql'), /已有发布任务/)
  connect.resolve(connection())
  assert.equal((await flight).status, 'success')
  assert.equal(service.isBusy(), false)
  for (const [name, payload] of ipcCases) assert.equal(handlers.get(name)(null, payload).ok, true, name + ' 结束后应解锁')
  assert.equal(uploaded.length, 1)
  assert.match(uploaded[0].content, /do_rollback_script/)
  assert.doesNotMatch(uploaded[0].content, /\r/)
  const before = commands.length
  flight = service.rollback('fixture', 'target', 't')
  assert.equal(service.cancel().ok, true)
  const canceled = connection(); connect.resolve(canceled)
  assert.equal((await flight).status, 'canceled')
  assert.equal(canceled.closed, true)
  assert.equal(commands.length, before)
  assert.equal(service.isBusy(), false)
  flight = service.rollback('fixture', 'target', 't')
  connect.reject(new Error('隔离连接失败'))
  assert.equal((await flight).message, '隔离连接失败')
  assert.equal(service.isBusy(), false)
  executionFailed = true
  flight = service.rollback('fixture', 'target', 't'); connect.resolve(connection())
  const failed = await flight
  assert.equal(failed.status, 'failed')
  assert.match(failed.message, /已自动回滚到 stable/)
  assert.equal(failed.oldVersion, 'stable')
  assert.equal(failed.stages.health.status, 'failed')
  assert.equal(uploaded.length, 2, '每次实际回滚都更新服务器脚本')
  assert.equal(events.length, 4)
  assert.equal(records.length, 4)
  assert.equal(service.isBusy(), false)
  history.list = () => { throw new Error('历史格式异常') }
  const previousConnection = connect
  await assert.rejects(service.run('fixture', 't'), /历史格式异常/)
  assert.equal(connect, previousConnection, '发布前检测到坏历史，不能连接服务器')
  assert.equal(service.isBusy(), false)
  executionFailed = false
  history.add = () => { throw new Error('历史保存失败') }
  flight = service.rollback('fixture', 'target', 't')
  connect.resolve(connection())
  const completed = await flight
  assert.equal(completed.status, 'success', '远端已切换，不能因本地索引失败改为操作失败')
  assert.match(completed.historyError, /历史保存失败/)
  assert.deepEqual(events.at(-1), completed, '完成事件必须带出独立的记录异常')
  assert.equal(service.isBusy(), false)
  console.log('通过：连接期互斥、真实 IPC 写入门禁、取消零写入、连接失败解锁、失败详情、阶段及脚本更新')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
