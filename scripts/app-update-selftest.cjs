const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { buildSync } = require('esbuild')

function loadControllerModule() {
  const filename = path.resolve(__dirname, '../src/composables/useAppUpdate.js')
  const result = buildSync({
    entryPoints: [filename],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['vue', '@tauri-apps/*'],
  })
  const mod = new Module(filename, module)
  mod.filename = filename
  mod.paths = Module._nodeModulePaths(path.dirname(filename))
  mod._compile(result.outputFiles[0].text, filename)
  return mod.exports
}

function makeMemoryStorage() {
  const map = new Map()
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  }
}

async function main() {
  const { createAppUpdateController, getInstallBlockReason, IGNORED_VERSION_KEY } = loadControllerModule()
  const storeState = { fillReport: { submitting: false, running: false }, deploy: { runs: new Map() } }

  // 1. 非 Tauri 环境：静默检查完全不发请求；手动检查给出可读提示
  {
    const calls = []
    const ctl = createAppUpdateController({ supported: false, appState: storeState, storage: makeMemoryStorage(), invoke: async (cmd) => { calls.push(cmd) } })
    await ctl.check({ manual: false })
    assert.deepEqual(calls, [])
    const r = await ctl.check({ manual: true })
    assert.equal(r.ok, false)
    assert.equal(ctl.state.dialogVisible, true)
    assert.ok(ctl.state.error.includes('桌面安装版'))
  }

  // 2. 自动检查到更新：弹窗出现；引导期间只显示徽标不抢弹窗；忽略版本后不再自动打扰
  {
    const storage = makeMemoryStorage()
    let suppress = true
    let progressCb = null
    const ctl = createAppUpdateController({
      supported: true,
      appState: storeState,
      storage,
      shouldSuppressDialog: () => suppress,
      listen: async (_event, cb) => { progressCb = cb; return () => { progressCb = null } },
      invoke: async (cmd) => {
        if (cmd === 'updater_check') return { status: 'available', currentVersion: '1.4.193', version: '1.4.200', notes: '- 新功能', pubDate: '' }
        if (cmd === 'updater_download') {
          progressCb?.({ payload: { downloaded: 50, total: 100 } })
          assert.equal(ctl.state.downloaded, 50)
          return { status: 'available', currentVersion: '1.4.193', version: '1.4.200', notes: '', pubDate: '' }
        }
        if (cmd === 'updater_install_and_restart') return undefined
        throw new Error('未知命令 ' + cmd)
      },
    })
    ctl.init()
    await ctl.check({ manual: false })
    assert.equal(ctl.state.dialogVisible, false, '引导打开时不自动弹更新窗')
    assert.equal(ctl.hasBadge.value, true, '引导打开时仍显示状态栏徽标')
    assert.equal(ctl.badgeText.value, '新版本 v1.4.200')

    ctl.openDialog()
    assert.equal(ctl.state.dialogVisible, true)
    ctl.ignoreVersion()
    assert.equal(ctl.state.dialogVisible, false)
    assert.equal(ctl.hasBadge.value, false, '忽略后隐藏徽标')
    assert.equal(storage.getItem(IGNORED_VERSION_KEY), '1.4.200')

    await ctl.check({ manual: false })
    assert.equal(ctl.state.dialogVisible, false, '忽略版本再次自动检查发现同一版本不弹窗')
    assert.equal(ctl.hasBadge.value, false)

    // 手动检查不受忽略影响
    await ctl.check({ manual: true })
    assert.equal(ctl.state.dialogVisible, true)
    assert.equal(ctl.hasBadge.value, true)

    suppress = false
    ctl.state.dialogVisible = true
    await ctl.download()
    assert.equal(ctl.state.phase, 'ready')
    assert.equal(ctl.progressPercent.value, 100)
    assert.equal(ctl.badgeText.value, '重启安装更新')
    assert.equal(ctl.state.dialogVisible, true)

    // 部署/填报进行中禁止重启安装
    storeState.deploy.runs.set('p1', { running: true })
    assert.ok(getInstallBlockReason(storeState).includes('部署'))
    let r = await ctl.installAndRestart()
    assert.equal(r.ok, false)
    assert.equal(ctl.state.phase, 'ready')
    storeState.deploy.runs.clear()
    storeState.fillReport.submitting = true
    r = await ctl.installAndRestart()
    assert.equal(r.ok, false)
    assert.ok(ctl.state.error.includes('工时'))
    storeState.fillReport.submitting = false

    r = await ctl.installAndRestart()
    assert.equal(r.ok, true)
    assert.equal(ctl.state.phase, 'installing')
    ctl.cleanup()
  }

  // 3. 下载失败可重试、检查失败可恢复
  {
    let failDownload = true
    const ctl = createAppUpdateController({
      supported: true,
      appState: storeState,
      storage: makeMemoryStorage(),
      invoke: async (cmd) => {
        if (cmd === 'updater_check') return { status: 'available', currentVersion: '1.4.193', version: '1.4.201' }
        if (cmd === 'updater_download') {
          if (failDownload) throw new Error('网络连接中断')
          return { status: 'available', currentVersion: '1.4.193', version: '1.4.201' }
        }
      },
    })
    await ctl.check({ manual: false })
    let r = await ctl.download()
    assert.equal(r.ok, false)
    assert.equal(ctl.state.phase, 'error')
    assert.equal(ctl.primaryAction.value, 'download')
    failDownload = false
    r = await ctl.download()
    assert.equal(r.ok, true)
    assert.equal(ctl.state.phase, 'ready')
    assert.equal(ctl.state.error, '')

    // 4. 定时器与清理
    const fakeTimers = { timeouts: [], intervals: [], clearedT: 0, clearedI: 0 }
    let checkCount = 0
    const timerCtl = createAppUpdateController({
      supported: true,
      appState: storeState,
      storage: makeMemoryStorage(),
      timers: {
        setTimeout: (fn, ms) => { fakeTimers.timeouts.push({ fn, ms }); return fakeTimers.timeouts.length },
        clearTimeout: () => { fakeTimers.clearedT++ },
        setInterval: (fn, ms) => { fakeTimers.intervals.push({ fn, ms }); return fakeTimers.intervals.length },
        clearInterval: () => { fakeTimers.clearedI++ },
      },
      listen: async () => () => {},
      invoke: async (cmd) => { if (cmd === 'updater_check') checkCount++; return { status: 'up-to-date', currentVersion: '1.4.193' } },
    })
    timerCtl.init()
    assert.equal(fakeTimers.timeouts.length, 1)
    assert.equal(fakeTimers.intervals.length, 1)
    await fakeTimers.timeouts[0].fn()
    assert.equal(checkCount, 1)
    assert.equal(timerCtl.state.phase, 'up-to-date')
    timerCtl.cleanup()
    assert.equal(fakeTimers.clearedT, 0, '已触发的一次性定时器不再重复清理')
    assert.equal(fakeTimers.clearedI, 1, '周期定时器在销毁时清理')
    ctl.cleanup()
  }

  console.log('app-update 自测通过：静默/手动检查、忽略版本、下载进度与重试、防忙重启门禁与定时清理均符合预期。')
}

main().catch((err) => { console.error(err); process.exit(1) })
