/** 填报总量与并发回归：仅用隔离目录和虚构平台，不连接真实服务。 */
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fill-consistency-test-'))
const electronPath = require.resolve('electron')
require.cache[electronPath] = { id: electronPath, filename: electronPath, loaded: true, exports: {
  app: { getPath: () => root }, safeStorage: { isEncryptionAvailable: () => false },
} }
const fill = require('../electron/fill-service')
const store = require('../electron/store')
const zentao = require('../electron/zentao-service')
const hanprint = require('../electron/hanprint-service')
const date = '2026-09-21'
let cfg = { zentao: { baseUrl: 'https://zt.example.invalid', account: 'review' }, hanprint: { baseUrl: 'https://hp.example.invalid', account: 'review' } }
store.load = () => cfg
store.getHanprintPwd = () => '模拟凭据'
const manualGroups = [
  { type: 1, typeName: '日常事务', projectId: 'A', projectName: '团队事务', tasks: [{ Key: '15', Name: '会议' }] },
  { type: 3, typeName: '研发', projectId: 'B', projectName: '研发支持', tasks: [{ Key: '15', Name: '开发', ProductKey: 'product' }] },
]
hanprint.getGroups = async () => manualGroups
let efforts, hpRows, writes, nextId, failWrite, failHpWrite, queryGate, hpItemsSent, zentaoQueries, hanprintQueries
const logPath = path.join(root, 'fill-log.json')
function reset() {
  efforts = new Map([[1, []], [2, []]])
  hpRows = []; writes = []; nextId = 100; failWrite = false; failHpWrite = false; queryGate = null; hpItemsSent = []
  zentaoQueries = 0; hanprintQueries = 0
  fs.writeFileSync(logPath, '[]')
}
zentao.ensureClient = async () => ({
  myTasks: async () => { zentaoQueries++; if (queryGate) await queryGate; return [{ id: 1, left: 8 }, { id: 2, left: 8 }] },
  getTaskEfforts: async (id) => (efforts.get(id) || []).map((row) => ({ ...row })),
  recordEfforts: async (id, rows, dryRun) => {
    if (dryRun) return { dryRun: true }
    if (failWrite) throw new Error('模拟平台写入失败')
    writes.push(`zt:${id}`)
    for (const row of rows) {
      const old = efforts.get(id).find((item) => item.id === row.effortId)
      if (old) Object.assign(old, row)
      else efforts.get(id).push({ ...row, id: nextId++ })
    }
    return { status: 200 }
  },
  deleteEstimate: async (id) => {
    for (const rows of efforts.values()) {
      const index = rows.findIndex((row) => row.id === id)
      if (index >= 0) rows.splice(index, 1)
    }
  },
})
hanprint.ensureClient = async () => ({
  getByDate: async () => { hanprintQueries++; return hpRows.map((row) => ({ ...row })) },
  del: async (id) => {
    const index = hpRows.findIndex((row) => row.Id === id)
    if (index >= 0) hpRows.splice(index, 1)
  },
  add: async (rows, dryRun) => {
    if (dryRun) return { dryRun: true, json: rows }
    if (failHpWrite) throw new Error('模拟汉印写入失败')
    hpItemsSent.push(rows.map((row) => ({ ...row })))
    writes.push('hp')
    for (const row of rows) {
      const old = hpRows.find((item) => item.Id === row.Id)
      if (old) Object.assign(old, row)
      else hpRows.push({ ...row, Id: nextId++ })
    }
    return { status: 'ok' }
  },
})
function payload(ids = [1, 2]) {
  return { date, tasks: ids.map((id) => ({ taskId: id, rows: [{ date, work: `项目 ${id}`, consumed: 8 / ids.length }] })),
    hp: { items: ids.map((id) => ({ TaskId: String(id), ProjectType: 3, WorkDate: date, Percent: 100 / ids.length })) } }
}
let passed = 0
async function test(name, fn) { reset(); await fn(); passed++; console.log(`  ✓ ${name}`) }
async function main() {
  await test('取消已写入项目时，预览只提示、提交需确认后清理旧记录再写入', async () => {
    await fill.submit(payload())
    const count = writes.length
    hpRows = [] // 汉印旧记录另行处理，隔离本次禅道清理验证
    // 预览带出待清理记录，不删除、不写入
    const preview = await fill.submit({ ...payload([1]), dryRun: true })
    assert.deepStrictEqual(preview.leftovers.map((item) => item.taskId), [2])
    assert.strictEqual(preview.leftovers[0].hours, 4)
    assert.strictEqual(writes.length, count)
    assert.strictEqual(efforts.get(2).length, 1)
    // 未确认：正式提交仍阻止，旧记录保留
    await assert.rejects(() => fill.submit(payload([1])), /任务 #2.*4h.*本次未包含/)
    assert.strictEqual(efforts.get(2).length, 1)
    // 确认后：只删本工具写入的旧记录，再写入当前计划
    await fill.submit({ ...payload([1]), cleanupLeftovers: true })
    assert.strictEqual(efforts.get(2).length, 0)
    assert.strictEqual(efforts.get(1).length, 1)
    assert.strictEqual(efforts.get(1)[0].consumed, 8)
    assert.notStrictEqual(writes.length, count)
  })
  await test('同一任务减少工时行时，保留原记录并明确提示', async () => {
    efforts.set(1, [{ id: 21, date, consumed: 4 }, { id: 22, date, consumed: 4 }])
    await assert.rejects(() => fill.submit(payload([1])), /已有 2 条工时，本次只有 1 条/)
    assert.strictEqual(writes.length, 0)
    assert.strictEqual(efforts.get(1).length, 2)
  })
  await test('来源不明的汉印记录不删除，也不能连同新计划突破占比总量', async () => {
    hpRows = [{ Id: 80, TaskId: '99', ProjectType: 3, Percent: 25, WorkDate: date }]
    for (const dryRun of [true, false]) await assert.rejects(() => fill.submit({ ...payload([1]), dryRun }), /#99（25%）.*两个平台均未写入/)
    assert.strictEqual(writes.length, 0)
    assert.strictEqual(hpRows.length, 1)
  })
  await test('完整重新提交仍复用记录 ID，平台总量保持不变', async () => {
    await fill.submit(payload()); await fill.submit(payload())
    assert.strictEqual([...efforts.values()].flat().length, 2)
    assert.strictEqual(hpRows.length, 2)
    assert.strictEqual(hpRows.reduce((sum, row) => sum + row.Percent, 0), 100)
    const log = JSON.parse(fs.readFileSync(logPath, 'utf8'))[0]
    assert.match(log.platformScope.zentao, /^[a-f0-9]{64}$/)
    assert.ok(!JSON.stringify(log.platformScope).includes('review'))
  })
  await test('汉印更新已有记录时带回本人归属字段，不能被判成修改他人记录', async () => {
    hpRows = [{ Id: 80, TaskId: '1', ProjectType: 3, Percent: 50, UserId: 1395, UserNo: 'review', UserName: '本人', DepartId: 154, DepartName: '系统开发一科' }]
    await fill.submit(payload([1]))
    const sent = hpItemsSent.at(-1).find((item) => String(item.TaskId) === '1')
    assert.strictEqual(sent.Id, 80)
    assert.strictEqual(sent.UserId, 1395)
    assert.strictEqual(sent.UserNo, 'review')
    assert.strictEqual(sent.UserName, '本人')
    assert.strictEqual(sent.DepartId, 154)
    assert.strictEqual(sent.DepartName, '系统开发一科')
  })
  await test('先前写过汉印却在新计划完全省略时，确认后按记录 ID 清理再提交', async () => {
    await fill.submit(payload([1]))
    const count = writes.length
    const withoutHp = payload([1]); delete withoutHp.hp
    // 未确认：仍阻止，旧记录保留
    await assert.rejects(() => fill.submit(withoutHp), /汉印任务 #1.*100%/)
    assert.strictEqual(hpRows.length, 1)
    // 确认后：只删本工具写入的那条，再按当前计划提交
    await fill.submit({ ...withoutHp, cleanupLeftovers: true })
    assert.strictEqual(hpRows.length, 0)
    assert.notStrictEqual(writes.length, count)
  })
  await test('取消已写入的汉印项目时，预览只提示、确认后清理记录再提交', async () => {
    await fill.submit(payload()) // 汉印 50% / 50%
    efforts.set(2, []) // 禅道旧记录另行处理，隔离汉印清理验证
    const preview = await fill.submit({ ...payload([1]), dryRun: true })
    assert.deepStrictEqual(preview.leftovers.map((item) => item.platform), ['hanprint'])
    assert.strictEqual(preview.leftovers[0].percent, 50)
    assert.strictEqual(hpRows.length, 2)
    await assert.rejects(() => fill.submit(payload([1])), /汉印任务 #2.*50%/)
    assert.strictEqual(hpRows.length, 2)
    await fill.submit({ ...payload([1]), cleanupLeftovers: true })
    assert.strictEqual(hpRows.length, 1)
    assert.strictEqual(String(hpRows[0].TaskId), '1')
    assert.strictEqual(hpRows[0].Percent, 100)
  })
  await test('旧版无账号摘要的留痕仍可凭实际内容识别遗漏任务', async () => {
    await fill.submit(payload())
    const logs = JSON.parse(fs.readFileSync(logPath, 'utf8'))
    delete logs[0].platformScope
    fs.writeFileSync(logPath, JSON.stringify(logs))
    hpRows = [] // 汉印旧记录另行处理，隔离禅道遗漏识别
    const count = writes.length
    await assert.rejects(() => fill.submit(payload([1])), /任务 #2.*本次未包含/)
    assert.strictEqual(writes.length, count)
  })
  await test('平台账号变更后不采用其他账号的历史任务范围', async () => {
    await fill.submit(payload())
    const previous = cfg
    cfg = { zentao: { ...cfg.zentao, account: 'other' }, hanprint: { ...cfg.hanprint, account: 'other' } }
    efforts.set(1, []); hpRows = []
    try { await fill.submit(payload([1])) } finally { cfg = previous }
    assert.strictEqual(efforts.get(1).length, 1)
  })
  await test('并发普通提交只执行一次；锁释放后同内容重试仍不重复', async () => {
    let release
    queryGate = new Promise((resolve) => { release = resolve })
    const first = fill.submit(payload([1]))
    await assert.rejects(() => fill.submit(payload([1])), /已有填报正在处理/)
    release(); await first; queryGate = null
    await fill.submit(payload([1]))
    assert.strictEqual(efforts.get(1).length, 1)
    assert.strictEqual(hpRows.length, 1)
  })
  await test('失败重放与普通提交共用互斥，失败后锁也会释放', async () => {
    failWrite = true
    await assert.rejects(() => fill.submit(payload([1])), /模拟平台写入失败/)
    const failed = fill.listLog().find((entry) => entry.failed)
    failWrite = false
    let release
    queryGate = new Promise((resolve) => { release = resolve })
    const first = fill.submit(payload([1]))
    await assert.rejects(() => fill.resubmit(failed.at), /已有填报正在处理/)
    release(); await first; queryGate = null
    await fill.resubmit(failed.at)
    assert.strictEqual(efforts.get(1).length, 1)
    assert.strictEqual(hpRows.length, 1)
  })
  await test('汉印独立提交无需禅道工时，禅道独立提交仍略过已有汉印记录', async () => {
    const { hp } = payload([1])
    const hanprintResult = await fill.submit({ platform: 'hanprint', date, hp })
    assert.deepStrictEqual(hanprintResult.results, [])
    assert.strictEqual(zentaoQueries, 0)
    assert.strictEqual(hpRows.length, 1)
    assert.strictEqual(fill.listLog()[0].at, hanprintResult.logAt)
    assert.deepStrictEqual(fill.listLog()[0].platforms, ['hanprint'])
    const queries = hanprintQueries
    const zentaoResult = await fill.submit({ ...payload([2]), platform: 'zentao' })
    assert.strictEqual(zentaoResult.hp, null)
    assert.strictEqual(hanprintQueries, queries)
    assert.strictEqual(hpRows.length, 1)
    assert.strictEqual(fill.listLog()[0].platform, 'zentao')
    assert.deepStrictEqual(writes, ['hp', 'zt:2'])
  })
  await test('手动分配直接读取汉印任务，按原百分比预览、更新和重试，不依赖 Git 或工时窗口', async () => {
    hpRows = [
      { Id: 55, ProjectType: 1, TaskId: '15', Percent: 100, WorkDate: date },
      { Id: 56, ProjectType: -2, TaskId: '15', Percent: 20, WorkDate: date },
    ]
    const request = { platform: 'hanprint', date, manual: true }
    const draft = await fill.plan(request)
    assert.deepStrictEqual(draft.hpTaskOptions.map((task) => task.taskName), ['会议', '开发'])
    const [first, second] = draft.hpTaskOptions
    assert.strictEqual(draft.hpExisting.length, 1)
    assert.strictEqual(draft.hpExisting[0].taskKey, first.taskKey, '早期缺项目编号的记录可唯一匹配')
    const allocations = [{ taskKey: first.taskKey, percent: 35 }, { taskKey: second.taskKey, percent: 65 }]
    const manual = { ...request, hp: { scope: draft.hpScope, allocations } }
    const preview = await fill.submit({ ...manual, dryRun: true })
    assert.deepStrictEqual(preview.hp.json.map((row) => [row.Id, row.TaskName, row.ProjectId, row.Percent]),
      [[55, '会议', 'A', 35], [0, '开发', 'B', 65]])
    assert.strictEqual(preview.hp.json[1].ProductId, 'product')
    assert.deepStrictEqual(writes, [])
    failHpWrite = true
    const failed = await fill.submit(manual)
    assert.ok(failed.hp.error)
    failHpWrite = false
    await fill.resubmit(failed.logAt, { platform: 'hanprint' })
    assert.strictEqual(zentaoQueries, 0)
    assert.deepStrictEqual(writes, ['hp'])
    assert.deepStrictEqual(hpItemsSent[0], preview.hp.json)
    const log = JSON.parse(fs.readFileSync(logPath, 'utf8')).at(-1)
    assert.strictEqual(log.payload.workWindow, undefined)
    assert.deepStrictEqual(log.payload.tasks, [])
    const changed = { ...manual, hp: { ...manual.hp, allocations: [{ taskKey: first.taskKey, percent: 100 }] } }
    const cleanup = await fill.submit({ ...changed, dryRun: true })
    assert.strictEqual(cleanup.leftovers[0].taskKey, second.taskKey)
    await assert.rejects(() => fill.submit(changed), /请确认/)
    assert.strictEqual(hpRows.length, 3)
    await fill.submit({ ...changed, cleanupLeftovers: true })
    assert.deepStrictEqual(hpRows.map((row) => row.Id), [55, 56])
    assert.strictEqual(hpRows[0].Percent, 100)
  })
  await test('近七天的汉印任务按最近一次填报日期排前，同编号不串项，换账号或刷新后重新核对', async () => {
    const client = hanprint.ensureClient
    const previous = cfg
    const request = { platform: 'hanprint', date, manual: true }
    const queries = []
    const earlier = { ProjectType: 1, TaskId: '15', Percent: 100 }
    const latest = { ProjectType: 3, ProjectId: 'B', TaskId: '15', Percent: 100 }
    const history = {
      '2026-09-20': [latest, { ...earlier, Percent: 0 }, { ...earlier, ProjectType: '-2' }],
      '2026-09-18': [earlier],
      '2026-09-15': [latest],
    }
    try {
      hanprint.ensureClient = async () => ({
        getByDate: async day => {
          queries.push(day)
          if (day === '2026-09-19') throw new Error('单日查询失败')
          return cfg === previous ? history[day] || [] : []
        },
      })
      const draft = await fill.plan({ ...request, refresh: true })
      assert.strictEqual(draft.hpHistoryIncomplete, true)
      assert.deepStrictEqual(draft.hpTaskOptions.map(t => [t.taskName, t.recentDate]), [['开发', '2026-09-20'], ['会议', '2026-09-18']])
      assert.deepStrictEqual(draft.hpExisting, [], '近期任务不会自动计入今日工时')
      assert.strictEqual(new Set(queries).size, 7)
      assert.strictEqual(queries.length, 7, '当日记录只读一次')
      history[date] = [earlier]
      assert.strictEqual((await fill.plan(request)).hpTaskOptions[0].taskName, '会议', '当日已填记录优先')
      assert.strictEqual(queries.length, 8)
      history['2026-09-20'] = []
      assert.strictEqual((await fill.plan({ ...request, refresh: true })).hpTaskOptions[1].recentDate, '2026-09-15')
      cfg = { ...previous, hanprint: { ...previous.hanprint, account: 'second' } }
      assert.deepStrictEqual((await fill.plan(request)).hpTaskOptions.map(t => t.recentDate), ['', ''])
      assert.strictEqual(zentaoQueries, 0)
    } finally { cfg = previous; hanprint.ensureClient = client }
  })
  await test('手动分配拦截非法占比、重复任务、失效任务及切换账号后的草稿', async () => {
    const request = { platform: 'hanprint', date, manual: true }
    const draft = await fill.plan(request)
    const [first, second] = draft.hpTaskOptions
    const submit = (allocations) => fill.submit({ ...request, hp: { scope: draft.hpScope, allocations } })
    await assert.rejects(() => fill.plan({ ...request, platform: 'zentao' }), /仅适用于汉印/)
    await assert.rejects(() => fill.plan({ ...request, date: '2026-02-30' }), /日期/)
    await assert.rejects(() => submit([]), /选择汉印任务/)
    for (const percent of [-5, 0, 7, 15.5, 105, '5', null]) {
      await assert.rejects(() => submit([{ taskKey: first.taskKey, percent }, { taskKey: second.taskKey, percent: 100 }]), /倍数/)
    }
    await assert.rejects(() => submit([{ taskKey: first.taskKey, percent: 95 }]), /合计/)
    await assert.rejects(() => submit([{ taskKey: first.taskKey, percent: 95 }, { taskKey: second.taskKey, percent: 10 }]), /合计/)
    await assert.rejects(() => submit([first, first].map(({ taskKey }) => ({ taskKey, percent: 50 }))), /重复/)
    await assert.rejects(() => submit([{ taskKey: '过期', percent: 100 }]), /不可用/)
    const previous = cfg
    try {
      cfg = { ...cfg, hanprint: { ...cfg.hanprint, account: 'second' } }
      await assert.rejects(() => submit([{ taskKey: first.taskKey, percent: 100 }]), /当前汉印账号/)
    } finally { cfg = previous }
    assert.deepStrictEqual(writes, [])
    assert.strictEqual(zentaoQueries, 0)
  })
  await test('汉印同任务 ID 跨项目按复合键更新，预览不清理记录', async () => {
    const item = { ProjectType: 1, TaskId: 'task-guid', WorkDate: date }
    const items = [{ ...item, ProjectId: 'project-a', Percent: 50 }, { ...item, ProjectId: 'project-b', ProjectName: '独立项目 B', Percent: 50 }]
    const original = { platform: 'hanprint', date, hp: { items } }
    await fill.submit(original)
    const expectedIds = new Map(hpRows.map((row) => [row.ProjectId, row.Id]))
    await fill.submit({ ...original, hp: { items: [...items].reverse() } })
    assert.deepStrictEqual(hpItemsSent.at(-1).map((row) => row.Id), [expectedIds.get('project-b'), expectedIds.get('project-a')])
    const next = { ...original, hp: { items: [{ ...items[0], Percent: 100 }] }, cleanupLeftovers: true }
    const preview = await fill.submit({ ...next, dryRun: true })
    assert.strictEqual(preview.logAt, undefined)
    assert.deepStrictEqual(preview.leftovers[0].recordIds, [expectedIds.get('project-b')])
    assert.strictEqual(preview.leftovers[0].taskId, 'task-guid')
    assert.strictEqual(preview.leftovers[0].taskKey, JSON.stringify([1, 'project-b', 'task-guid']))
    assert.strictEqual(preview.leftovers[0].projectName, '独立项目 B')
    assert.strictEqual(hpRows.length, 2)
    assert.strictEqual(writes.length, 2)
    await fill.submit(next)
    assert.deepStrictEqual(hpRows.map((row) => [row.Id, row.Percent]), [[expectedIds.get('project-a'), 100]])
  })
  await test('合并提交中汉印失败只重试汉印，换账号仍保留失败平台标记', async () => {
    failHpWrite = true
    const first = await fill.submit(payload([1]))
    assert.ok(first.hp.error)
    assert.deepStrictEqual(writes, ['zt:1'])
    const failed = fill.listLog()[0]
    assert.strictEqual(failed.at, first.logAt)
    assert.deepStrictEqual(failed.failedPlatforms, ['hanprint'])
    assert.deepStrictEqual(failed.retryPlatforms, ['hanprint'])
    await assert.rejects(() => fill.resubmit(failed.at, { platform: 'zentao' }), /无可重提/)
    const previous = cfg
    try {
      cfg = { ...cfg, hanprint: { ...cfg.hanprint, account: 'other' } }
      assert.deepStrictEqual(fill.listLog()[0].failedPlatforms, ['hanprint'])
      assert.deepStrictEqual(fill.listLog()[0].retryPlatforms, [])
      await assert.rejects(() => fill.resubmit(failed.at), /账号已切换/)
    } finally { cfg = previous }
    const queries = zentaoQueries
    failHpWrite = false
    const retry = await fill.resubmit(failed.at)
    assert.strictEqual(zentaoQueries, queries)
    assert.deepStrictEqual(writes, ['zt:1', 'hp'])
    assert.strictEqual(fill.listLog()[0].at, retry.logAt)
    assert.strictEqual(fill.listLog()[0].platform, 'hanprint')
    assert.deepStrictEqual(fill.listLog()[0].failedPlatforms, [])
  })
  console.log(`\n结果：${passed} 通过，0 失败（未调用真实平台）`)
}
main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => {
  const expected = path.resolve(os.tmpdir()) + path.sep
  const resolved = path.resolve(root)
  if (!resolved.startsWith(expected) || !path.basename(resolved).startsWith('fill-consistency-test-')) throw new Error('测试临时目录范围不正确')
  fs.rmSync(resolved, { recursive: true, force: true })
})
