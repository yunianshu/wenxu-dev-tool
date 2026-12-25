const assert = require('assert')
const path = require('path')
const { pathToFileURL } = require('url')
const { workMinutes, windowHours, hm } = require('../electron/fill-hours')

async function main() {
  const m = await import(pathToFileURL(path.join(__dirname, '../src/components/settings/settingsModel.js')).href)

  // 1. 版式映射覆盖全部旧 initialSection 枚举
  const legacy = ['guide', 'ai', 'git', 'identity', 'fill', 'ui', 'about']
  for (const v of legacy) {
    const r = m.mapLegacySection(v)
    assert.ok(['ai', 'fill', 'source', 'appearance'].includes(r.nav), `unknown nav for ${v}`)
  }
  assert.deepStrictEqual(m.mapLegacySection('identity'), { nav: 'source', focus: 'identity' })
  assert.deepStrictEqual(m.mapLegacySection('guide'), { nav: 'ai', focus: '' })

  // 2. 默认填报方式 6 个值与主进程白名单完全一致
  const allowedModes = ['hanprint', 'hanprint-projects', 'zentao', 'zentao-manual', 'combined', 'combined-manual']
  assert.deepStrictEqual(m.FILL_MODES.map(x => x.value).sort(), [...allowedModes].sort())

  // 3. 半小时档位范围与 SettingsView el-time-select 配置一致
  assert.strictEqual(m.WORK_START_OPTIONS[0], '06:00')
  assert.strictEqual(m.WORK_START_OPTIONS.at(-1), '21:00')
  assert.strictEqual(m.WORK_START_OPTIONS.length, 31)
  assert.strictEqual(m.LUNCH_START_OPTIONS.length, 7)
  assert.strictEqual(m.LUNCH_END_OPTIONS[0], '11:30')

  // 4. 工时窗口预览公式与 electron/fill-hours.js 同口径（固定种子 1000 组对照）
  let seed = 20261226
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
  const pad = (n) => String(n).padStart(2, '0')
  for (let i = 0; i < 1000; i++) {
    const ws = `${pad(6 + Math.floor(rnd() * 6))}:${rnd() < 0.5 ? '00' : '30'}`
    const ls = `${pad(11 + Math.floor(rnd() * 3))}:${rnd() < 0.5 ? '00' : '30'}`
    const le = `${pad(12 + Math.floor(rnd() * 3))}:${rnd() < 0.5 ? '00' : '30'}`
    const nh = Math.floor(rnd() * 24)
    const nm = rnd() < 0.5 ? 0 : 30
    const now = new Date(2026, 11, 26, nh, nm, 0)
    const st = m.workWindowStats({ zentao: { workStart: ws, lunchStart: ls, lunchEnd: le } }, now)
    const endHM = `${pad(nh)}:${pad(nm)}`
    const crossDay = hm(endHM) < hm(ws)
    const expectedHours = windowHours({ startTime: ws, endTime: endHM, lunchStart: ls, lunchEnd: le, crossDay })
    assert.strictEqual(st.hours, expectedHours, `hours mismatch at case ${i}: ${ws} ${endHM} ${ls}-${le}`)
    assert.strictEqual(st.hours, Math.floor(workMinutes(hm(ws), hm(endHM) + (crossDay ? 1440 : 0), hm(ls), hm(le)) / 30) / 2)
  }

  console.log('settings-sections-selftest OK (mapping, modes, time options, 1000 work-window formula cases)')
}

main().catch((e) => { console.error(e); process.exit(1) })
