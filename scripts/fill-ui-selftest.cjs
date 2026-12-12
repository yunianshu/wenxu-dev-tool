/**
 * 挂载真实 Vue setup，核对一键填报按北森首打卡自动带出上班时间的状态流转：
 * 进页面带出、手动选择优先、改日期重取、读不到回退默认、过期响应作废。全部使用隔离状态与桩 IPC。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const vue = require('vue')
const { parse, compileScript } = require('@vue/compiler-sfc')
const { transformSync } = require('esbuild')

async function main() {
  const messages = []
  let confirm = async () => { throw new Error('cancel') }
  const modules = new Map()
  function load(relative) {
    const filename = path.resolve(__dirname, '..', relative)
    if (modules.has(filename)) return modules.get(filename).exports
    const mod = new Module(filename, module)
    modules.set(filename, mod)
    mod.filename = filename
    mod.paths = Module._nodeModulePaths(path.dirname(filename))
    mod.require = id => {
      if (id === 'element-plus') return {
        ElMessage: Object.fromEntries(['success', 'warning', 'error'].map(kind => [kind, message => { messages.push(message) }])),
        ElMessageBox: { confirm: () => confirm() },
      }
      if (id.startsWith('.')) {
        let file = path.resolve(path.dirname(filename), id)
        if (!path.extname(file)) file += '.js'
        return load(path.relative(path.resolve(__dirname, '..'), file))
      }
      return Module.prototype.require.call(mod, id)
    }
    let source = fs.readFileSync(filename, 'utf8')
    if (filename.endsWith('.vue')) {
      const { descriptor, errors } = parse(source, { filename }); assert.equal(errors.length, 0)
      source = compileScript(descriptor, { id: filename }).content
    }
    mod._compile(transformSync(source, { format: 'cjs', target: 'node20' }).code, filename)
    return mod.exports
  }
  const { state } = load('src/store.js')
  const DAY = '2026-12-03'
  const PREV = '2026-12-02'
  const BLANK = '2026-12-01'
  // 北森侧数据：日期 → 首打卡与主进程换算好的上班时间档位；不在表里的日期视为读不到
  const cards = { [DAY]: { firstCard: '08:47', startTime: '09:00' } }
  const firstCardCalls = []
  const plans = []
  const originalWindow = global.window
  const originalDocument = global.document
  global.document = new EventTarget()
  const offline = () => ({ ok: false, error: '请先点击「连接北森」打开北森窗口' })
  global.window = Object.assign(new EventTarget(), {
    gitReport: {
      fillFirstCard: async (date) => { firstCardCalls.push(date); const hit = cards[date]; return hit ? { ok: true, date, ...hit } : offline() },
      fillLog: async () => ({ ok: true, entries: [] }),
      fillBindings: async () => ({}),
      projectsList: async () => [],
      uiPrefsLoad: async () => ({}),
      uiPrefsSave: async () => ({ ok: true }),
      fillPlan: async (payload) => {
        plans.push(payload)
        const { lunchStart, lunchEnd } = state.config.zentao
        return { ok: true, date: payload.date, rangeStart: payload.startTime, rangeEnd: payload.endTime || '18:00', crossDay: false, workConfig: { lunchStart, lunchEnd }, planned: [], tasks: [], dayProjects: [], selectedIds: [], bindings: {}, hpItems: [] }
      },
    },
  })
  const renderer = vue.createRenderer({ createComment: () => ({}), insert() {}, remove() {}, parentNode() {}, nextSibling() {} })
  let setup
  const component = load('src/views/FillReportView.vue').default
  const mount = () => { const app = renderer.createApp({ setup() { setup = component.setup({}, { expose() {} }); return () => null } }); app.mount({}); return app }
  // 用户在下拉里选时间：el-select 先经 v-model 写入 startTime，再触发 @change
  const choose = (value) => { setup.startTime.value = value; setup.pickStartTime(value) }
  const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise(resolve => setImmediate(resolve)); await vue.nextTick() } }
  state.config.zentao = { workStart: '08:30', lunchStart: '12:00', lunchEnd: '13:00' }
  Object.assign(state.fillReport, { date: DAY, startTime: '', startTimePickedFor: '', startTimeAuto: null })
  let app = mount()
  try {
    await settle()
    assert.deepEqual(firstCardCalls, [DAY], '进页面按填报日期读取北森首打卡')
    assert.equal(setup.startTime.value, '09:00', '首打卡 08:47 带出 09:00')
    assert.equal(setup.startTimeTitle.value, '北森首打卡 08:47', '悬停可见首打卡原值')
    assert.match(setup.rangePreview.value, /^09:00–/, '工具条预览按带出的上班时间刷新')

    // 手动选择后，当天不再被北森覆盖（再次触发、切回页面都不覆盖）
    choose('10:00')
    assert.equal(setup.startTime.value, '10:00')
    assert.equal(setup.startTimeTitle.value, '', '手动选择不冒充北森带出')
    await setup.autoStartTime()
    app.unmount(); app = mount(); await settle()
    assert.equal(firstCardCalls.length, 1, '当天手动选过，不再请求北森')
    assert.equal(setup.startTime.value, '10:00')

    // 改填报日期：按新日期重新带出
    cards[PREV] = { firstCard: '09:20', startTime: '09:30' }
    setup.fillDate.value = PREV
    await settle()
    assert.equal(firstCardCalls.at(-1), PREV)
    assert.equal(setup.startTime.value, '09:30', '前一天的自动值按新日期重新带出')
    assert.equal(setup.startTimeTitle.value, '北森首打卡 09:20')

    // 新日期读不到（未连接北森 / 还没有首打卡）：回到默认值，不沿用别的日期的自动值，也不提示
    const before = messages.length
    setup.fillDate.value = BLANK
    await settle()
    assert.equal(setup.startTime.value, '08:30', '读不到首打卡时回到默认上班时间')
    assert.equal(setup.startTimeTitle.value, '', '默认值不冒充北森带出')
    assert.equal(state.fillReport.startTimeAuto, null)
    assert.equal(messages.length, before, '读不到不弹提示')

    // 页面开着放了一天才来生成：点「生成报告」先把刚打上的首打卡带进上班时间
    cards[BLANK] = { firstCard: '13:31', startTime: '13:30' }
    await setup.generate()
    assert.equal(setup.startTime.value, '13:30')
    assert.equal(plans.at(-1).date, BLANK)
    assert.equal(plans.at(-1).startTime, '13:30', '生成报告使用带出的上班时间')
    const known = firstCardCalls.length
    await setup.autoStartTime()
    app.unmount(); app = mount(); await settle()
    await setup.generate()
    assert.equal(firstCardCalls.length, known, '已带出当天的值，不重复请求北森')

    // 新日期的打卡不能拿来重算旧日期的计划。
    plans.length = 0
    setup.fillDate.value = PREV
    await new Promise(resolve => setTimeout(resolve, 450))
    assert.equal(plans.length, 0, '日期不同时不混用旧计划与新打卡')
    assert.equal(state.fillReport.plan.date, BLANK)
    assert.equal(state.fillReport.plan.rangeStart, '13:30')
    assert.equal(setup.startTime.value, '09:30')

    // 请求期间改了日期：旧日期的响应作废
    const replies = []
    window.gitReport.fillFirstCard = (date) => new Promise(resolve => { replies.push({ date, resolve }) })
    setup.fillDate.value = DAY; await settle()
    setup.fillDate.value = BLANK; await settle()
    assert.deepEqual(replies.map(item => item.date), [DAY, BLANK])
    replies[0].resolve({ ok: true, date: DAY, firstCard: '08:47', startTime: '09:00' })
    await settle()
    assert.equal(setup.startTime.value, '08:30', '旧日期的响应不能改写当前日期的上班时间')
    assert.equal(state.fillReport.startTimeAuto, null)
    replies[1].resolve({ ok: true, date: BLANK, firstCard: '13:31', startTime: '13:30' })
    await settle()
    assert.equal(setup.startTime.value, '13:30', '当前日期的响应照常带出')
    assert.equal(setup.startTimeTitle.value, '北森首打卡 13:31')

    // 请求期间手动选了时间：响应不再覆盖
    replies.length = 0
    setup.fillDate.value = PREV; await settle()
    choose('07:30')
    replies[0].resolve({ ok: true, date: PREV, firstCard: '09:20', startTime: '09:30' })
    await settle()
    assert.equal(setup.startTime.value, '07:30', '手动选择保留')
    assert.equal(state.fillReport.startTimePickedFor, PREV)

    // 接口不可用（纯浏览器调试）时静默跳过
    const withApi = window.gitReport.fillFirstCard
    delete window.gitReport.fillFirstCard
    await setup.autoStartTime()
    assert.equal(setup.startTime.value, '07:30')
    window.gitReport.fillFirstCard = withApi

    Object.assign(state.config.zentao, { baseUrl: 'https://example.invalid', account: '测试', pwdConfigured: true })
    const submissions = []
    window.gitReport.fillSubmit = async payload => { submissions.push(payload); return { ok: true, results: [] } }
    const workConfig = { lunchStart: '12:00', lunchEnd: '13:00' }
    state.fillReport.plan = {
      date: PREV, rangeStart: '07:30', rangeEnd: '08:00', crossDay: false, workConfig,
      tasks: [{ taskId: 42, rows: [{ projectId: 'p1', consumed: 0.5, date: PREV }] }], planned: [{ taskId: 42, hours: 0.5 }],
      timeAllocationError: '所选项目所需时间超过窗口',
    }
    assert.equal(setup.canSubmit.value, false)
    assert.match(setup.buildReportText(), /^草案未通过工时校验/)
    await setup.submitFill(true)
    assert.equal(submissions.length, 0, '窗口不足不能通过预览调用提交')
    state.fillReport.plan.timeAllocationError = ''
    assert.equal(setup.canSubmit.value, true)
    await setup.submitFill(true)
    assert.equal(submissions.length, 1)
    assert.equal(submissions[0].tasks[0].rows[0].projectId, 'p1', '保留项目归属供主进程记录')
    assert.deepEqual(submissions[0].workWindow, { startTime: '07:30', endTime: '08:00', crossDay: false, ...workConfig })
    let approve
    confirm = () => new Promise(resolve => { approve = resolve })
    const submitting = setup.submitFill(false)
    setup.fillDate.value = DAY
    assert.equal(setup.canSubmit.value, false, '日期刚切换、首打卡响应前也不可提交旧计划')
    approve()
    await submitting
    assert.equal(submissions.length, 1, '确认框期间切换日期不能写入旧日期的工时')
    await setup.submitFill(true)
    assert.equal(submissions.length, 1)
    await settle()
    assert.equal(setup.startTime.value, '08:30', '上个日期手动选的时间不能代替新日期的默认值')
    setup.fillDate.value = PREV
    await settle()
    choose('07:30')
    assert.equal(setup.canSubmit.value, true)
    state.config.zentao.lunchEnd = '13:30'
    assert.equal(setup.canSubmit.value, false, '午休变化后不可提交旧工时')
    await setup.submitFill(true)
    assert.equal(submissions.length, 1)
    plans.length = 0
    choose('08:30')
    assert.equal(setup.canSubmit.value, false, '重算开始前禁止提交旧窗口的工时')
    await setup.submitFill(true)
    assert.equal(submissions.length, 1)
    await settle()
    app.unmount(); app = mount()
    await new Promise(resolve => setTimeout(resolve, 450))
    assert.equal(plans.length, 1, '修改时段立刻切页，返回后只补算一次')
    assert.equal(plans[0].date, PREV)
    assert.equal(plans[0].startTime, '08:30')
    assert.equal(plans[0].reuse, true)
    assert.equal(state.fillReport.plan.workConfig.lunchEnd, '13:30')
    assert.equal(setup.planTimeChanged.value, false)

    replies.length = 0
    plans.length = 0
    state.fillReport.startTimePickedFor = ''
    const generating = setup.generate()
    setup.fillDate.value = DAY
    await settle()
    replies[0].resolve(offline())
    await generating
    assert.equal(plans.length, 0, '等待打卡期间切换日期不能按另一天继续生成')
    replies[1].resolve({ ok: true, date: DAY, ...cards[DAY] })
    await settle()
    let finish
    window.gitReport.fillPlan = () => new Promise(resolve => { finish = resolve })
    const previous = state.fillReport.plan
    const late = setup.generate()
    await settle()
    setup.fillDate.value = BLANK
    finish({ ...previous, ok: true, date: DAY })
    await late
    assert.equal(state.fillReport.plan, previous, '迟到的其他日期计划不能替换保留的明细')
    assert.equal(setup.canSubmit.value, false)
    app.unmount()
    console.log('一键填报界面自测通过，覆盖打卡、手选、跨日期保护、确认期间切换、午休变化、切页补算和迟到响应。')
  } finally { app.unmount(); global.window = originalWindow; global.document = originalDocument }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
