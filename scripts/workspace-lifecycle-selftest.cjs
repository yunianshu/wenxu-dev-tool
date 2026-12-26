/** 使用真实插件状态与 Git 活动入口，只替换仓库、文件和 IPC 边界。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function gitActivity(state) {
  const handlers = new Map()
  const scans = []
  const dependencies = {
    electron: { ipcMain: { handle: (name, handle) => handlers.set(name, handle) } },
    './git-client': {
      setEventSink() {},
      async scanReposCached(roots) { scans.push(roots); return [] },
    },
    './main-window': { broadcast() {} },
    './store': { load: () => ({ roots: ['示例仓库'] }) },
    './ui-prefs': { load: () => ({ workspace: state.ui.workspace }) },
  }
  const sandbox = { module: {}, process: { env: {} }, require: id => dependencies[id] }
  const file = path.join(__dirname, '../electron/git-activity.js')
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file })
  const activity = sandbox.module.exports
  activity.registerGitIpc()
  return { activity, scans, handlers }
}

async function main() {
  const { state, hasSetting, pluginBusy } = await import('../src/store.js')
  const { resolveWorkspace } = await import('../src/utils/workspace.js')
  const firstRun = gitActivity(state)
  firstRun.activity.startBackgroundTasks('首次启动兜底')
  assert.equal(firstRun.scans.length, 0, '未确定员工需要哪些插件时不提前扫描仓库')
  await firstRun.handlers.get('git:warmup')()
  assert.equal(firstRun.scans.length, 1, '旧用户仍可在发现本地项目后按需预热')

  state.ui.workspace = resolveWorkspace({ enabled: [] })
  const { activity, scans, handlers } = gitActivity(state)
  activity.startBackgroundTasks('窗口兜底')
  handlers.get('app:uiReady')()
  assert.equal(scans.length, 0, '全部移除后，首帧通知和兜底计时器都不应扫描项目')
  assert.equal(hasSetting('git'), false)
  assert.equal(hasSetting('fill'), false)
  assert.equal(hasSetting('ai'), false)
  state.ui.workspace = resolveWorkspace({ enabled: ['projects'] })
  handlers.get('app:uiReady')()
  activity.startBackgroundTasks('窗口兜底')
  await handlers.get('git:warmup')()
  assert.equal(scans.length, 1, '添加项目后可以预热，多入口共享一次扫描')
  assert.equal(hasSetting('identity'), true)
  console.log('  ✓ 空清单不自动扫描，添加项目后预热只执行一次')

  state.ui.workspace = resolveWorkspace({ enabled: ['fillreport'] })
  assert.equal(hasSetting('fill'), true)
  assert.equal(hasSetting('git'), false, '仅手动填报不依赖 Git')
  state.projects.items = [{ id: 'demo' }]
  assert.equal(hasSetting('git'), true)
  const manual = gitActivity(state)
  manual.activity.startBackgroundTasks('窗口兜底')
  assert.equal(manual.scans.length, 0)
  await manual.handlers.get('git:warmup')()
  assert.equal(manual.scans.length, 1, '按项目分配工时可以主动查询代码源')
  state.ui.workspace = resolveWorkspace({ enabled: ['deploy'] })
  assert.equal(hasSetting('ai'), true)
  assert.equal(hasSetting('git'), false)
  assert.equal(state.projects.items[0].id, 'demo', '更换插件不应移除项目')
  console.log('  ✓ 填报与部署设置随插件、项目联动，按需扫描保留')

  for (const [id, task] of [['fillreport', state.fillReport], ['leave', state.leave]]) {
    for (const stage of ['running', 'submitting']) {
      task[stage] = true
      assert.equal(pluginBusy(id), true)
      assert.equal(pluginBusy('navigation'), false)
      task[stage] = false
      assert.equal(pluginBusy(id), false)
    }
  }
  state.deploy.runs.set('甲', { running: false })
  state.deploy.runs.set('乙', { running: true })
  assert.equal(pluginBusy('deploy'), true)
  state.deploy.runs.get('乙').running = false
  assert.equal(pluginBusy('deploy'), false)
  console.log('  ✓ 生成或提交期间锁定对应插件，最后一项部署完成后才解除锁定')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
