/**
 * 挂载真实 Vue setup，核对一键填报的独立平台、联报兼容和时间校验。
 * 全部使用隔离状态与桩 IPC。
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
        ElMessage: Object.fromEntries(['success', 'warning', 'error'].map(kind => [kind, message => { messages.push({ kind, message }) }])),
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
  const project = { id: 'p1', name: '测试项目', localPath: 'D:/fixtures/project' }
  // 北森侧数据：日期 → 首打卡与主进程换算好的上班时间档位；不在表里的日期视为读不到
  const cards = { [DAY]: { firstCard: '08:47', startTime: '09:00' } }
  const firstCardCalls = []
  const plans = []
  const manualRequests = []
  const manualSubmits = []
  let manualTasks = [
    { taskKey: 'a', taskName: '会议', projectName: '团队事务', taskId: '15', typeName: '日常', recentDate: PREV },
    { taskKey: 'b', taskName: '开发', projectName: '研发支持', taskId: '15', typeName: '研发' },
  ]
  let projectCalls = 0
  const recordRequests = []
  const originalWindow = global.window
  const originalDocument = global.document
  global.document = new EventTarget()
  const offline = () => ({ ok: false, error: '请先点击「连接北森」打开北森窗口' })
  global.window = Object.assign(new EventTarget(), {
    gitReport: {
      fillFirstCard: async (date) => { firstCardCalls.push(date); const hit = cards[date]; return hit ? { ok: true, date, ...hit } : offline() },
      fillLog: async () => ({ ok: true, entries: [] }),
      fillBindings: async () => ({}),
      fillRecords: async (payload) => {
        recordRequests.push(payload)
        return { ok: true, zt: { records: [] }, hp: { records: [] } }
      },
      projectsList: async () => { projectCalls++; return [project] },
      uiPrefsLoad: async () => ({}),
      uiPrefsSave: async () => ({ ok: true }),
      fillPlan: async (payload) => {
        if (payload.manual) {
          manualRequests.push(payload)
          return {
            ok: true, manual: true, date: payload.date, hpScope: state.config.hanprint.account,
            hpTaskOptions: manualTasks, hpExisting: payload.date === PREV ? [{ taskKey: 'a', percent: 100 }] : [],
          }
        }
        plans.push(payload)
        const { lunchStart, lunchEnd } = state.config.zentao
        return { ok: true, date: payload.date, rangeStart: payload.startTime, rangeEnd: payload.endTime || '18:00', crossDay: false, workConfig: { lunchStart, lunchEnd }, planned: [], tasks: [], dayProjects: [], selectedIds: [], bindings: {}, hpItems: [] }
      },
      fillSubmit: async (payload) => {
        manualSubmits.push(payload)
        const json = payload.hp.allocations.map(({ taskKey, percent }) => {
          const task = manualTasks.find(t => t.taskKey === taskKey)
          return { TaskName: task.taskName, ProjectName: task.projectName, Percent: percent }
        })
        return { ok: true, results: [], hp: payload.dryRun ? { json } : { appended: json.length } }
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
  Object.assign(state.config.hanprint, { baseUrl: 'https://example.invalid', account: '汉印测试', pwdConfigured: true })
  state.config.identities = []
  state.discoveredRepos = []
  Object.assign(state.fillReport, { date: DAY, startTime: '', startTimePickedFor: '', startTimeAuto: null })
  let app = mount()
  try {
    await settle()
    assert.equal(setup.platform.value, 'hanprint', '默认打开汉印工时')
    assert.deepEqual(setup.platformOrder.value, ['hanprint', 'zentao', 'combined'])
    assert.deepEqual(recordRequests, [], '打开一键填报时不预取平台工时记录')
    assert.equal(setup.manualMode.value, true)
    assert.deepEqual(manualRequests, [{ platform: 'hanprint', manual: true, date: DAY, refresh: false }])
    assert.deepEqual([projectCalls, firstCardCalls.length, plans.length], [0, 0, 0], '手动填报无需项目、打卡或 Git 提交')
    assert.equal(setup.canSubmit.value, false)
    setup.addTask('a')
    setup.addTask('a')
    assert.deepEqual(setup.manualPlan.value.rows.map(row => row.percent), ['100'], '任务不重复添加')
    setup.setPercent('a', '35％')
    setup.addTask('b')
    assert.deepEqual(setup.manualPlan.value.rows.map(row => row.percent), ['35', '65'], '只给新行带入余量')
    assert.equal(setup.canSubmit.value, true)
    for (const value of ['', '0', '-5', '33', '35.0', '100', '105']) {
      setup.setPercent('a', value)
      assert.equal(setup.manualPlan.value.rows[0].percent, value, '输入原值保留供修改')
      assert.equal(setup.canSubmit.value, false)
      await setup.submitFill(true)
    }
    assert.equal(manualSubmits.length, 0)
    const shares = () => setup.manualPlan.value.rows.map(row => row.amount)
    setup.setPercent('b', 80)
    assert.deepEqual(shares(), [20, 80], '调整任一任务后其余份额自动补齐')
    const twoTasks = manualTasks
    manualTasks = [...twoTasks, ...Array.from({ length: 19 }, (_, i) => ({ taskKey: 't' + i, taskName: '其他任务' + i }))]
    await setup.loadTasks(true)
    setup.setPercent('a', 60)
    setup.addTask('t0')
    assert.deepEqual(shares(), [40, 25, 35], '新增任务参与分配，原有任务等比例让出份额')
    setup.setPercent('t0', 15)
    assert.deepEqual(shares(), [50, 35, 15])
    setup.setPercent('a', 90)
    assert.deepEqual(shares(), [90, 5, 5], '其他任务各保留至少 5%')
    setup.setPercent('a', 5)
    setup.setPercent('a', 50)
    assert.deepEqual(shares(), [50, 35, 15], '反复拖动同一项不积累舍入误差')
    setup.setPercent('a', 60)
    assert.deepEqual(shares(), [60, 30, 10], '余档分给小数部分最大的任务')
    for (let i = 1; i <= 18; i++) {
      setup.addTask('t' + i)
      const count = Math.min(3 + i, 20)
      assert.equal(shares().length, count)
      assert.equal(setup.manualPlan.value.total, 100)
      for (let value = 5; value <= 100 - (count - 1) * 5; value += 5) {
        setup.setPercent('b', value)
        assert.equal(shares()[1], value)
        assert.equal(setup.manualPlan.value.total, 100)
        assert.ok(shares().every(n => n > 0 && n % 5 === 0))
      }
    }
    assert.deepEqual(shares(), Array(20).fill(5), '20 项时每项恰好 5%，不能再添加第 21 项')
    for (let i = 17; i >= 0; i--) {
      setup.removeTask('t' + i)
      assert.equal(setup.manualPlan.value.total, 100)
      assert.ok(setup.canSubmit.value)
    }
    manualTasks = twoTasks
    await setup.loadTasks(true)
    setup.setPercent('a', '35')
    setup.fillDate.value = PREV
    assert.equal(setup.canSubmit.value, false, '日期切换时不能提交上一个草稿')
    await settle()
    assert.equal(setup.manualPlan.value.rows[0].existingPercent, 100, '带入当日已有记录')
    setup.fillDate.value = DAY
    await settle()
    state.config.hanprint.account = '另一账号'
    await settle()
    assert.equal(setup.manualPlan.value.rows.length, 0)
    state.config.hanprint.account = '汉印测试'
    await settle()
    assert.deepEqual(setup.manualPlan.value.rows.map(row => row.percent), ['35', '65'], '按日期与账号恢复编辑')
    const previousTasks = manualTasks
    manualTasks = [previousTasks[0]]
    await setup.loadTasks(true)
    assert.ok(setup.manualPlan.value.rows[1].missing, '任务失效时保留编辑并要求处理')
    assert.equal(setup.canSubmit.value, false)
    manualTasks = previousTasks
    await setup.loadTasks(true)
    assert.equal(setup.canSubmit.value, true)
    assert.match(setup.buildReportText(), /会议.*35%/)
    await setup.submitFill(true)
    assert.deepEqual(manualSubmits[0], {
      platform: 'hanprint', date: DAY, dryRun: true, manual: true,
      hp: { scope: '汉印测试', allocations: [{ taskKey: 'a', percent: 35 }, { taskKey: 'b', percent: 65 }] },
    })
    assert.match(setup.previewDialog.value.content, /开发.*65%/)
    let proceed
    confirm = () => new Promise(resolve => { proceed = resolve })
    const pending = setup.submitFill(false)
    setup.setPercent('a', 50)
    setup.setPercent('b', 50)
    proceed()
    await pending
    assert.equal(manualSubmits.length, 1, '确认前改动百分比则作废先前的提交')
    confirm = async () => {}
    await setup.submitFill(false)
    assert.ok(setup.manualPlan.value.submittedAt)
    await setup.submitFill(false)
    assert.equal(manualSubmits.length, 2, '同一份成功草稿防重复提交')
    setup.removeTask('a')
    assert.ok(!setup.manualPlan.value.submittedAt)
    assert.deepEqual(shares(), [100], '移除一项后剩余一项自动占满')
    assert.equal(setup.manualPlan.value.rows[0].existingPercent, 50)
    assert.deepEqual(firstCardCalls, [])
    const retryAt = '2026-12-03 16:30:00.000'
    window.gitReport.fillSubmit = async () => ({ ok: true, results: [], hp: { error: '模拟汉印写入失败' }, logAt: retryAt })
    window.gitReport.fillResubmit = async (at, options) => {
      assert.equal(at, retryAt)
      assert.deepEqual(options, { platform: 'hanprint' })
      return { ok: true, results: [], hp: { updated: 1 } }
    }
    await setup.submitFill(false)
    assert.equal(setup.manualPlan.value.failedLogAt, retryAt)
    assert.ok(!setup.manualPlan.value.submittedAt)
    await setup.doResubmit({ at: retryAt, date: DAY, resubmittable: true, retryPlatforms: ['hanprint'] })
    assert.ok(setup.manualPlan.value.submittedAt, '重试与当前手动草稿关联的失败记录后标记成功')
    setup.addTask('a')
    assert.deepEqual(shares(), [50, 50])

    // 故意让旧日期晚返回，不能覆盖已恢复的手动草稿。
    const normalPlan = window.gitReport.fillPlan
    let releasePrevious
    window.gitReport.fillPlan = payload => payload.date === PREV
      ? new Promise(resolve => { releasePrevious = () => resolve(normalPlan(payload)) })
      : normalPlan(payload)
    setup.fillDate.value = PREV
    await settle()
    setup.fillDate.value = DAY
    await settle()
    releasePrevious()
    await settle()
    assert.deepEqual(shares(), [50, 50])
    assert.equal(setup.manualPlan.value.date, DAY)
    window.gitReport.fillPlan = normalPlan

    // 不提供本地项目或个人身份，直接通过禅道任务生成手动草稿。
    const ztOptions = [
      { taskId: 15, taskKey: '15', taskName: '开发', left: 8, existingHours: 0, recentDate: PREV, hpTaskKey: 'b' },
      { taskId: 21, taskKey: '21', taskName: '需求评审', left: 4, existingHours: 0, recentDate: BLANK },
    ]
    const submitted = []
    window.gitReport.fillPlan = async payload => {
      if (!payload.manual || payload.platform === 'hanprint') return normalPlan(payload)
      manualRequests.push(payload)
      const ztTaskOptions = payload.date === PREV
        ? [{ ...ztOptions[0], existingHours: 3, existingCount: 1, existingWork: '当天原文' },
          { ...ztOptions[1], existingHours: 2, existingCount: 1, existingWork: '复核' }]
        : ztOptions
      return {
        ok: true, date: payload.date, manual: true, ztScope: state.config.zentao.account, ztTaskOptions,
        ...(!payload.platform && { hpScope: state.config.hanprint.account, hpExisting: [], hpTaskOptions: manualTasks }),
      }
    }
    window.gitReport.fillSubmit = async payload => {
      submitted.push(payload)
      const results = payload.zt.allocations.map(row => ({ taskId: row.taskId, consumed: payload.zt.hours * row.percent / 100 }))
      if (payload.platform === 'zentao') return { ok: true, results }
      if (!payload.dryRun) return { ok: true, results, hp: { error: '模拟汉印写入失败' }, logAt: retryAt }
      return { ok: true, results, hp: { json: [{ TaskName: '开发', ProjectName: '研发支持', Percent: 100 }] } }
    }
    Object.assign(state.config.zentao, { baseUrl: 'https://example.invalid', account: '禅道测试', pwdConfigured: true })
    state.config.hanprint.pwdConfigured = false
    setup.selectPlatform('zentao')
    await settle()
    assert.ok(setup.manualMode.value && setup.manualPlan.value, '首次切到禅道默认可手动填报，不依赖汉印')
    assert.deepEqual(manualRequests.at(-1), { platform: 'zentao', manual: true, date: DAY, refresh: false })
    assert.deepEqual(setup.manualTasks.value.map(task => task.taskKey), ['15', '21'])
    setup.addTask('15')
    setup.addTask('21')
    setup.setPercent('15', '35')
    assert.deepEqual(shares(), [35, 65])
    assert.deepEqual(setup.manualPlan.value.rows.map(row => row.consumed), [2.8, 5.2])
    assert.equal(setup.manualPlan.value.rows[0].leftAfter, 5.2)
    for (const value of ['', '-1', '0', '25', '1.555']) {
      setup.setHours(value)
      assert.equal(setup.canSubmit.value, false)
    }
    setup.setHours('7.5')
    setup.editTask('15', { work: '  ' })
    assert.equal(setup.canSubmit.value, false, '不能提交空白工作内容')
    setup.editTask('15', { work: '补充单元测试' })
    assert.deepEqual(setup.manualPlan.value.rows.map(row => row.consumed), [2.63, 4.87])
    assert.equal(setup.canSubmit.value, true)
    await setup.submitFill(true)
    assert.deepEqual(submitted[0], {
      platform: 'zentao', date: DAY, manual: true, dryRun: true,
      zt: { scope: '禅道测试', hours: 7.5, allocations: [
        { taskId: 15, work: '补充单元测试', percent: 35 }, { taskId: 21, work: '需求评审', percent: 65 },
      ] },
    })
    assert.match(setup.previewDialog.value.content, /补充单元测试/)
    assert.doesNotMatch(setup.buildReportText(), /汉印/)
    setup.fillDate.value = PREV
    await settle()
    assert.equal(setup.manualPlan.value.hours, '5')
    assert.deepEqual(shares(), [60, 40])
    assert.equal(setup.manualPlan.value.rows[0].work, '当天原文')
    setup.fillDate.value = DAY
    await settle()
    assert.equal(setup.manualPlan.value.hours, '7.5')
    await setup.submitFill(false)
    assert.ok(setup.manualPlan.value.submittedAt, '禅道手动提交成功不要求汉印结果')
    setup.selectPlatform('combined')
    await settle()
    assert.equal(setup.manualPlan.value, null, '联报手动分配同时需要两边配置')
    state.config.hanprint.pwdConfigured = true
    await settle()
    assert.deepEqual(manualRequests.at(-1), { manual: true, date: DAY, refresh: false })
    assert.deepEqual(shares(), [], '双报不继承单报草稿')
    setup.selectPlatform('hanprint')
    await settle()
    const beforeSwitching = manualRequests.length
    const cachedTasks = setup.manualTasks.value
    for (const target of ['combined', 'hanprint', 'combined']) {
      setup.selectPlatform(target)
      await vue.nextTick()
      assert.ok(setup.manualPlan.value, '切回已加载的页签时直接显示任务')
      if (target === 'hanprint') assert.strictEqual(setup.manualTasks.value, cachedTasks, '切回汉印复用整理好的列表')
    }
    assert.equal(manualRequests.length, beforeSwitching, '切回页签不重复查任务')
    await setup.loadTasks(true)
    assert.equal(manualRequests.length, beforeSwitching + 1, '刷新任务仍重新查询')
    assert.equal(manualRequests.at(-1).refresh, true)

    // 模拟在浏览器下一次绘制前连续切换，过路页不应启动任务查询。
    const frames = []
    window.requestAnimationFrame = callback => frames.push(callback)
    setup.invalidateTasks()
    for (const target of ['zentao', 'hanprint', 'combined']) {
      setup.selectPlatform(target)
      await vue.nextTick()
      assert.equal(setup.platform.value, target)
      assert.ok(setup.manualLoading.value && !setup.canSubmit.value && !setup.manualPlan.value)
      assert.equal(manualRequests.length, beforeSwitching + 1, '先切换页签，再查询任务')
    }
    for (const draw of frames) draw()
    delete window.requestAnimationFrame
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    assert.deepEqual(manualRequests.slice(beforeSwitching + 1), [{ manual: true, date: DAY, refresh: false }])
    assert.ok(setup.manualPlan.value && !setup.manualLoading.value)
    setup.addTask('15')
    setup.addTask('21')
    assert.equal(setup.manualPlan.value.rows[0].hpTask.taskName, '开发')
    assert.equal(setup.canSubmit.value, false, '缺少汉印对应项不能只写禅道')
    setup.editTask('21', { hpTaskKey: 'a' })
    setup.setPercent('15', 70)
    assert.deepEqual(setup.manualPlan.value.hpShares.map(item => item.percent), [70, 30])
    setup.editTask('21', { hpTaskKey: 'b' })
    assert.deepEqual(setup.manualPlan.value.hpShares.map(item => item.percent), [100])
    assert.equal(setup.canSubmit.value, true)
    assert.match(setup.buildReportText(), /禅道工时[\s\S]*汉印工时[\s\S]*开发.*100%/)
    await setup.submitFill(true)
    assert.strictEqual(submitted.at(-1).platform, undefined)
    assert.deepEqual(submitted.at(-1).hp, { scope: '汉印测试' })
    assert.equal(submitted.at(-1).zt.allocations[1].hpTaskKey, 'b')
    assert.match(setup.previewDialog.value.content, /禅道工时[\s\S]*汉印工时/)
    await setup.submitFill(false)
    assert.ok(setup.manualPlan.value.partialFailure)
    assert.equal(state.fillReport.plans.combined, null, '部分失败不会污染按项目分配的草案')
    const submittedCount = submitted.length
    await setup.submitFill(false)
    assert.equal(submitted.length, submittedCount)
    setup.selectPlatform('hanprint')
    await settle()
    await setup.doResubmit({ at: retryAt, date: DAY, resubmittable: true, retryPlatforms: ['hanprint'] })
    assert.ok(!setup.manualPlan.value.submittedAt, '补交联报的汉印数据不改变当前单报草稿')
    setup.selectPlatform('combined')
    await settle()
    assert.ok(setup.manualPlan.value.submittedAt, '补交成功后联报手动草稿恢复成功状态')
    assert.equal(setup.manualPlan.value.partialFailure, false)
    state.config.zentao.account = '其他账号'
    await settle()
    assert.deepEqual(shares(), [])
    state.config.zentao.account = '禅道测试'
    await settle()
    assert.deepEqual(shares(), [70, 30], '切回双报账号后恢复对应草稿')
    assert.deepEqual([projectCalls, firstCardCalls.length, plans.length], [0, 0, 0])
    for (const mode of ['zentao-manual', 'combined-manual']) {
      app.unmount()
      state.config.defaultFillMode = mode
      app = mount(); await settle()
      assert.equal(setup.platform.value, mode.split('-')[0])
      assert.equal(setup.platformOrder.value[0], setup.platform.value, '默认手动填报方式排在首位')
      assert.equal(setup.manualMode.value, true)
    }
    window.gitReport.fillPlan = normalPlan
    state.config.zentao.pwdConfigured = false

    // 默认方式用于每次进入，临时切换不能覆盖设置。
    app.unmount()
    state.config.defaultFillMode = 'combined'
    app = mount(); await settle()
    assert.equal(setup.platform.value, 'combined')
    assert.deepEqual(setup.platformOrder.value, ['combined', 'hanprint', 'zentao'])
    assert.equal(setup.manualMode.value, false, '旧联报偏好保留按项目分配')
    setup.selectPlatform('hanprint')
    await settle()
    assert.deepEqual(setup.platformOrder.value, ['combined', 'hanprint', 'zentao'], '临时切换不调整页签顺序')
    assert.deepEqual(shares(), [50, 50], '切换方式后恢复各自草稿')
    app.unmount(); app = mount(); await settle()
    assert.equal(setup.platform.value, 'combined')
    app.unmount()
    state.config.defaultFillMode = 'zentao'
    app = mount(); await settle()
    assert.equal(setup.platform.value, 'zentao')
    assert.deepEqual(setup.platformOrder.value, ['zentao', 'hanprint', 'combined'])
    assert.equal(setup.manualMode.value, false, '旧禅道偏好保留按项目分配')
    app.unmount()
    state.config.defaultFillMode = 'hanprint-projects'
    state.config.identities = [{ name: '测试', email: 'test@example.invalid' }]
    state.discoveredRepos = [{ path: project.localPath }]
    Object.assign(state.fillReport, { startTime: '', startTimePickedFor: '', startTimeAuto: null })
    firstCardCalls.length = 0
    app = mount(); await settle()
    assert.equal(setup.platform.value, 'hanprint')
    assert.deepEqual(setup.platformOrder.value, ['hanprint', 'zentao', 'combined'])
    assert.equal(setup.manualMode.value, false)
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
    assert.equal(plans.at(-1).platform, 'hanprint', '默认生成汉印专用计划')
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
    assert.equal(state.fillReport.plans.hanprint.date, BLANK)
    assert.equal(state.fillReport.plans.hanprint.rangeStart, '13:30')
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

    const submissions = []
    let submitResponse = { ok: true, results: [] }
    window.gitReport.fillSubmit = async payload => { submissions.push(payload); return submitResponse }
    const workConfig = { lunchStart: '12:00', lunchEnd: '13:00' }
    const currentWindow = { date: PREV, rangeStart: '07:30', rangeEnd: '08:00', crossDay: false, workConfig }
    const hpItem = { ProjectType: 3, ProjectId: 'hp-p1', TaskId: 'hp-42', ProjectName: '汉印项目', TaskName: '汉印任务', Percent: 100, WorkDate: PREV }
    const hpProject = {
      projectId: 'p1', projectName: '测试项目', taskId: hpItem.TaskId, taskName: hpItem.TaskName,
      taskKey: JSON.stringify([hpItem.ProjectType, hpItem.ProjectId, hpItem.TaskId]), hours: 0.5, selected: true,
    }
    const boundHpPlan = {
      ...currentWindow,
      tasks: [],
      planned: [hpProject],
      dayProjects: [hpProject],
      selectedIds: ['p1'],
      hpItems: [hpItem],
      hpTaskOptions: [{ taskId: hpProject.taskId, taskKey: hpProject.taskKey, taskName: hpItem.TaskName, projectName: hpItem.ProjectName }],
    }
    const unboundHpProject = { ...hpProject, taskKey: '', taskId: null, taskName: '' }
    state.fillReport.selectedIdsByPlatform.hanprint = ['p1']
    state.fillReport.plans.hanprint = { ...boundHpPlan, planned: [unboundHpProject], dayProjects: [unboundHpProject], hpItems: [] }
    assert.equal(setup.zentaoConfigured.value, false)
    assert.equal(setup.canSubmit.value, false, '所选项目需关联汉印任务才能提交')
    const bindingCalls = []
    window.gitReport.fillBind = async (...args) => {
      bindingCalls.push(args)
      return { ok: true, binding: { taskId: hpProject.taskId, taskKey: hpProject.taskKey, taskName: hpItem.TaskName } }
    }
    const previousFillPlan = window.gitReport.fillPlan
    window.gitReport.fillPlan = async (payload) => {
      plans.push(payload)
      return { ...boundHpPlan, ok: true }
    }
    await setup.openBind(project.id)
    assert.deepEqual(setup.filteredBindTasks.value.map(task => task.name), [hpItem.TaskName])
    setup.bindDialog.value.taskId = hpProject.taskKey
    await setup.doBind()
    window.gitReport.fillPlan = previousFillPlan
    assert.deepEqual(bindingCalls, [[project.id, hpProject.taskId, hpItem.TaskName, 'hanprint', hpProject.taskKey]])
    assert.equal(plans.at(-1).platform, 'hanprint', '关联汉印任务只重算汉印计划')
    assert.equal(plans.at(-1).reuse, true)
    assert.equal(setup.canSubmit.value, true, '仅配置汉印即可预览和提交')
    setup.historyTab.value = 'hanprint'
    await settle()
    assert.deepEqual(recordRequests.map(({ date, platform }) => ({ date, platform })), [{ date: PREV, platform: 'hanprint' }])

    submitResponse = { ok: true, results: [], hp: { json: [hpItem] } }
    await setup.submitFill(true)
    assert.equal(submissions.length, 1, '汉印预览调用一次填报接口')
    assert.equal(submissions[0].platform, 'hanprint')
    assert.equal(submissions[0].dryRun, true)
    assert.deepEqual(submissions[0].hp.items, [hpItem])
    assert.deepEqual(submissions[0].tasks || [], [], '汉印预览没有禅道任务')
    assert.match(setup.previewDialog.value.content, /汉印任务/)
    assert.doesNotMatch(setup.previewDialog.value.content, /禅道/)

    confirm = async () => {}
    submitResponse = { ok: true, results: [], hp: { error: '汉印模拟写入失败' } }
    await setup.submitFill(false)
    assert.equal(submissions.length, 2)
    assert.equal(submissions[1].dryRun, false)
    assert.equal(submissions[1].platform, 'hanprint')
    assert.ok(!state.fillReport.plans.hanprint.submittedAt, '汉印写入失败时可继续重新提交')
    assert.notEqual(messages.at(-1).kind, 'success')
    submitResponse = { ok: true, results: [], hp: { updated: 0, appended: 1 } }
    await setup.submitFill(false)
    assert.equal(submissions.length, 3)
    assert.ok(state.fillReport.plans.hanprint.submittedAt, '汉印写入成功时标记当前计划')
    assert.equal(messages.at(-1).kind, 'success')
    const hanprintPlan = state.fillReport.plans.hanprint
    const originalAccount = state.config.hanprint.account
    state.config.hanprint.account = '另一个汉印账号'
    assert.equal(setup.canSubmit.value, false, '切换汉印账号后禁止提交旧草案')
    state.config.hanprint.account = originalAccount

    Object.assign(state.config.zentao, { baseUrl: 'https://example.invalid', account: '禅道测试', pwdConfigured: true })
    setup.selectPlatform('zentao')
    setup.methods.value.zentao = 'projects'
    assert.equal(setup.plan.value, null, '禅道页不显示汉印计划')
    assert.deepEqual(state.fillReport.selectedIdsByPlatform.hanprint, ['p1'])
    assert.equal(state.fillReport.selectedIdsByPlatform.zentao, null, '禅道不继承汉印项目选择')
    setup.historyTab.value = 'zentao'
    await settle()
    assert.equal(recordRequests.at(-1).platform, 'zentao')
    assert.ok(recordRequests.slice(0, -1).every(({ platform }) => platform === 'hanprint'), '汉印工作区只查询汉印工时记录')

    const ztTask = { taskId: 42, rows: [{ projectId: 'p1', consumed: 0.5, date: PREV }] }
    const ztProject = { projectId: 'p1', taskId: 42, hours: 0.5, selected: true }
    setup.selectPlatform('combined')
    setup.methods.value.combined = 'projects'
    assert.equal(setup.plan.value, null, '双平台联报有独立草案')
    await setup.generate()
    assert.equal(plans.at(-1).platform, undefined, '双平台联报沿用现有接口契约')
    state.fillReport.selectedIdsByPlatform.combined = ['p1']
    state.fillReport.plans.combined = {
      ...currentWindow, tasks: [ztTask], planned: [ztProject], dayProjects: [ztProject], selectedIds: ['p1'], hpItems: [hpItem],
    }
    await setup.submitFill(true)
    assert.equal(submissions.length, 4, '双平台联报可预览')
    assert.equal(submissions[3].platform, undefined)
    assert.equal(submissions[3].tasks[0].taskId, ztTask.taskId)
    assert.deepEqual(submissions[3].hp.items, [hpItem])
    const logAt = '2026-12-02 08:00:00'
    submitResponse = { ok: true, logAt, results: [{ taskId: ztTask.taskId, appended: 1 }], hp: { error: '汉印模拟写入失败' } }
    await setup.submitFill(false)
    assert.ok(state.fillReport.plans.combined.partialFailure, '联报中的禅道成功、汉印失败需通过记录重试')
    assert.ok(!state.fillReport.plans.combined.submittedAt)
    assert.equal(messages.at(-1).kind, 'warning')
    const retryCalls = []
    window.gitReport.fillResubmit = async (...args) => {
      retryCalls.push(args)
      return { ok: true, results: [], hp: { appended: 1 } }
    }
    const retryLog = { at: logAt, date: PREV, resubmittable: true, retryPlatforms: ['hanprint'] }
    await setup.doResubmit({ ...retryLog, at: '2026-12-02 07:30:00' })
    assert.ok(state.fillReport.plans.combined.partialFailure, '重试同日其他记录不会修改草案的状态')
    await setup.doResubmit(retryLog)
    assert.deepEqual(retryCalls.at(-1), [logAt, { platform: 'hanprint' }], '联报重试不重写已成功的禅道工时')
    assert.ok(state.fillReport.plans.combined.submittedAt, '重试草案对应的失败记录成功后标记已提交')
    setup.selectPlatform('hanprint')
    assert.equal(setup.plan.value, hanprintPlan, '切回汉印保留其计划和提交结果')
    setup.selectPlatform('zentao')

    submissions.length = 0
    submitResponse = { ok: true, results: [] }
    state.fillReport.plans.zentao = {
      ...currentWindow, tasks: [ztTask], planned: [ztProject],
      timeAllocationError: '所选项目所需时间超过窗口',
    }
    assert.equal(setup.canSubmit.value, false)
    assert.match(setup.buildReportText(), /^草案未通过工时校验/)
    await setup.submitFill(true)
    assert.equal(submissions.length, 0, '窗口不足不能通过预览调用提交')
    state.fillReport.plans.zentao.timeAllocationError = ''
    assert.equal(setup.canSubmit.value, true)
    await setup.submitFill(true)
    assert.equal(submissions.length, 1)
    assert.equal(submissions[0].platform, 'zentao')
    assert.equal(submissions[0].hp, undefined, '禅道预览没有汉印条目')
    assert.equal(submissions[0].tasks[0].rows[0].projectId, 'p1', '保留项目归属供主进程记录')
    assert.deepEqual(submissions[0].workWindow, { startTime: '07:30', endTime: '08:00', crossDay: false, ...workConfig })
    let approve
    confirm = () => new Promise(resolve => { approve = resolve })
    const switchDuringConfirm = setup.submitFill(false)
    setup.selectPlatform('hanprint')
    approve()
    await switchDuringConfirm
    assert.equal(submissions.length, 1, '确认框期间切换平台不能提交先前平台的工时')
    setup.selectPlatform('zentao')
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
    setup.selectPlatform('zentao')
    setup.methods.value.zentao = 'projects'
    await new Promise(resolve => setTimeout(resolve, 450))
    assert.equal(plans.length, 1, '修改时段立刻切页，返回后只补算一次')
    assert.equal(plans[0].date, PREV)
    assert.equal(plans[0].startTime, '08:30')
    assert.equal(plans[0].reuse, true)
    assert.equal(state.fillReport.plans.zentao.workConfig.lunchEnd, '13:30')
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
    const previous = state.fillReport.plans.zentao
    const late = setup.generate()
    await settle()
    setup.fillDate.value = BLANK
    finish({ ...previous, ok: true, date: DAY })
    await late
    assert.equal(state.fillReport.plans.zentao, previous, '迟到的其他日期计划不能替换保留的明细')
    assert.equal(setup.canSubmit.value, false)
    app.unmount()
    console.log('一键填报界面自测通过，覆盖手动分配与占比联动、默认填报方式、独立提交、联报入口、计划隔离、工时记录、北森首打卡和时间校验。')
  } finally { app.unmount(); global.window = originalWindow; global.document = originalDocument }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
