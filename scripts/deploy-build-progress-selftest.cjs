/** 构建进度提示（build-progress.js）：只读服务器脚本输出，用虚拟时钟验证提示时机与超时取消。
 *  node scripts/deploy-build-progress-selftest.cjs */
const assert = require('assert')
const { createBuildProgress, slowPackageHint, APK_PROGRESS } = require('../electron/deploy/build-progress')

/** 虚拟时钟：advance 依次触发到期计时器 */
function clock() {
  let now = 0
  let seq = 0
  const timers = new Map()
  return {
    now: () => now,
    setTimer(fn, ms) { const id = ++seq; timers.set(id, { at: now + ms, fn }); return { id } },
    clearTimer(handle) { timers.delete(handle.id) },
    advance(ms) {
      const target = now + ms
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        now = due[1].at
        timers.delete(due[0])
        due[1].fn()
      }
      now = target
    },
    pending: () => timers.size,
  }
}

// 2026-12-10 测试机真实构建日志里的两行：序号右对齐，括号内有空格
assert.match('#10 2.474 (  1/222) Installing chromium-angle (158.0.8127.107-r0)', APK_PROGRESS)
assert.match('#10 67.56 (100/222) Installing aom-libs (3.14.1-r0)', APK_PROGRESS)
assert.doesNotMatch('#10 2.5 DONE 0.0s', APK_PROGRESS)
assert.doesNotMatch('#12 [1/2] COPY package.json ./', APK_PROGRESS)
assert.doesNotMatch('#10 2.474 (  1/222) Executing mkinitfs', APK_PROGRESS)

const MIN = 60 * 1000
const apk = (elapsed, done, total) => `#10 ${elapsed} (${done}/${total}) Installing pkg${done} (1.0-r0)`

// ── 1. 软件包下载慢：按进度估算剩余时间，只提示一次 ──
{
  const lines = []
  let time = clock()
  const p = createBuildProgress({ log: (level, text) => lines.push([level, text]), onTimeout: () => { throw new Error('未配置时限不得超时') }, setTimer: time.setTimer, clearTimer: time.clearTimer })
  // 慢源（阿里云 HTTP/1.1）：约 6.5 秒一个包，222 个包要二十多分钟
  for (let done = 1; done <= 12; done++) p.observe('running', apk((2.4 + (done - 1) * 6.5).toFixed(3), done, 222) + '\n')
  assert.equal(lines.length, 1, `应恰好提示一次：${JSON.stringify(lines)}`)
  assert.equal(lines[0][0], 'warn')
  assert.match(lines[0][1], /^镜像构建正在安装系统软件包 11\/222：最近平均 6\.5 秒一个，按这个速度还需约 \d+ 分钟。/)
  assert(lines[0][1].includes('Alpine 的 apk 只走 HTTP/1.1'))
  assert(lines[0][1].includes('运行中的版本不受影响'))
  for (let done = 13; done <= 60; done++) p.observe('running', apk((2.4 + (done - 1) * 6.5).toFixed(3), done, 222) + '\n')
  assert.equal(lines.length, 1, '同一个构建不重复提示')
  // 剩余时间按当前进度计算，提示里给出量级：211 个包 × 6.5 秒 ≈ 23 分钟
  assert.match(lines[0][1], /还需约 23 分钟/)
  p.stop()
  assert.equal(time.pending(), 0, 'stop 后不残留计时器')
}
console.log('  ✓ 软件包安装慢：提示一次并给出预计剩余时间')

// ── 2. 下载快或剩余不多：不提示 ──
{
  const time = clock()
  for (const [name, feed] of [
    // 清华源：222 个包两分钟装完
    ['速度快', (done) => apk((2.4 + (done - 1) * 0.6).toFixed(3), done, 222)],
    // 虽然慢，但只剩几个包
    ['剩余不多', (done) => apk((2.4 + (done - 1) * 6.5).toFixed(3), done + 200, 222)],
  ]) {
    const lines = []
    const p = createBuildProgress({ log: (level, text) => lines.push(text), onTimeout: () => {}, setTimer: time.setTimer, clearTimer: time.clearTimer })
    for (let i = 1; i <= 20; i++) p.observe('running', feed(i) + '\n')
    assert.deepEqual(lines, [], `${name}不应提示`)
    p.stop()
  }
}
console.log('  ✓ 下载速度正常或剩余时间不长：不提示')

// ── 3. 构建超过 10 分钟、连续 5 分钟没有输出 ──
{
  let time = clock()
  const lines = []
  const p = createBuildProgress({ log: (level, text) => lines.push([level, text]), onTimeout: () => {}, setTimer: time.setTimer, clearTimer: time.clearTimer })
  p.observe('running', '#10 …\n')
  // 9 分钟里每半分钟都有输出：既没有长构建提示，也没有无输出提示
  for (let i = 0; i < 18; i++) { time.advance(0.5 * MIN); p.observe('running', apk((i * 30).toFixed(1), 1, 222) + '\n') }
  assert.deepEqual(lines, [], '持续输出时前 9 分钟不提示')
  time.advance(1.1 * MIN)
  assert.equal(lines.length, 1, `第 10 分钟提示一次：${JSON.stringify(lines)}`)
  assert.equal(lines[0][1], '镜像构建已进行 10 分钟。常见原因：基础镜像更新后各层全部重新安装、软件包下载慢、服务器负载高。日志还在推进就继续等待；需要中止请点「取消发布」，运行中的版本不受影响。')
  time.advance(3.5 * MIN)
  assert.equal(lines.length, 1, '距最后一次输出还不到 5 分钟，不算无输出')
  time.advance(0.6 * MIN)
  assert.equal(lines.length, 2, `连续 5 分钟无输出要提示：${JSON.stringify(lines)}`)
  assert.match(lines[1][1], /^镜像构建已 5 分钟没有新的输出/)
  time.advance(30 * MIN)
  assert.equal(lines.length, 2, '两类提示各一次，不刷屏')
  p.observe('running', '#10 …\n')
  time.advance(30 * MIN)
  assert.equal(lines.length, 2)
  p.stop()
}
console.log('  ✓ 构建超过 10 分钟、连续 5 分钟无输出：各提示一次')

// ── 4. 构建结束、阶段切换：停止计时，不再提示也不再超时 ──
{
  let time = clock()
  const lines = []
  const timeouts = []
  const p = createBuildProgress({ log: (level, text) => lines.push(text), onTimeout: () => timeouts.push(1), timeoutMs: 20 * MIN, setTimer: time.setTimer, clearTimer: time.clearTimer })
  p.observe('running', '#10 …\n')
  p.observe('running', '#10 …\n')
  assert.equal(time.pending(), 3, '进行中只保留：长构建、无输出、超时三个计时器')
  p.observe('success', '')
  assert.equal(time.pending(), 0, '构建阶段结束即清掉全部计时器')
  time.advance(60 * MIN)
  assert.deepEqual([lines.length, timeouts.length], [0, 0], '构建已结束：不提示、不超时')
  p.stop()
  assert.equal(time.pending(), 0)
}
console.log('  ✓ 构建阶段结束：计时停止，不提示也不超时')

// ── 5. 配置了时限：只在构建进行中超时才请求取消 ──
{
  let time = clock()
  const lines = []
  let cancels = 0
  const p = createBuildProgress({ log: (level, text) => lines.push([level, text]), onTimeout: () => { cancels += 1 }, timeoutMs: 30 * MIN, setTimer: time.setTimer, clearTimer: time.clearTimer })
  p.observe('running', '#10 …\n')
  time.advance(29 * MIN)
  assert.equal(cancels, 0)
  time.advance(1.1 * MIN)
  assert.equal(cancels, 1, '到点请求取消')
  assert.deepEqual(lines.pop(), ['error', '镜像构建超过 30 分钟仍未完成，正在取消本次发布；运行中的版本不受影响'])
  assert.equal(time.pending(), 0, '超时触发后不再保留计时器')
  time.advance(60 * MIN)
  assert.equal(cancels, 1, '只请求一次')
  p.stop()

  time = clock()
  const quick = createBuildProgress({ log: () => {}, onTimeout: () => { cancels += 1 }, timeoutMs: 30 * MIN, setTimer: time.setTimer, clearTimer: time.clearTimer })
  quick.observe('running', '#10 …\n')
  quick.stop()
  time.advance(60 * MIN)
  assert.equal(cancels, 1, '构建在时限内结束：不取消')
}
console.log('  ✓ 构建时限：到点请求取消一次，构建已结束则不取消')

// ── 6. 空输出不算有进度；提示文案 ──
{
  let time = clock()
  const lines = []
  const p = createBuildProgress({ log: (level, text) => lines.push(text), setTimer: time.setTimer, clearTimer: time.clearTimer })
  p.observe('running', '')
  p.observe('running', '\n\n')
  time.advance(5.1 * MIN)
  assert.equal(lines.length, 1, '空输出不能当作有进度')
  p.stop()
}
assert.equal(slowPackageHint(11, 222, 10 / 65, 21.1 * MIN), '镜像构建正在安装系统软件包 11/222：最近平均 6.5 秒一个，按这个速度还需约 21 分钟。Alpine 的 apk 只走 HTTP/1.1，镜像源慢时会拖很久；日志在推进就不是卡死。可以取消发布（运行中的版本不受影响），给镜像换成更快的软件源后再发。')
console.log('  ✓ 空输出不算进度；提示文案')
console.log('构建进度提示自测通过（6 组）')
