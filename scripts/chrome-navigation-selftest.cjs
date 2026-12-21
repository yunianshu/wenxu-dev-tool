const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { snapshot, rankVisits, updateNavigation } = require('../electron/chrome-navigation')
const { columnLinks, navigationGroups } = require('../src/utils/chrome-navigation.js')

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-nav-test-'))
const file = path.join(profile, 'chrome-navigation.json')
const url = 'https://example.test/a?x=1'
const original = JSON.stringify({ roots: { bookmark_bar: { children: [
  { type: 'url', name: '示例', id: '1', url },
  { type: 'url', name: '其他', id: '2', url: 'https://example.test/a?x=2' },
] } } })
try {
  fs.writeFileSync(path.join(profile, 'Bookmarks'), original)
  // 已有配置升级后仍能读写；所有测试仅操作临时目录。
  fs.writeFileSync(file, JSON.stringify({ deleted: [], renamed: { 2: '原别名' }, moved: {}, browser: 'system' }))
  const change = request => updateNavigation(file, request, profile)
  const read = () => snapshot(file, profile)
  const ids = (mode, rows, layout, query) => navigationGroups(mode, rows, layout, query)
    .map(group => group.rows.map(({ b }) => b.id || b.hostname))
  assert.equal(snapshot(file, profile).ranked.length, 2)
  assert.equal(read().ranked[1].name, '原别名')
  assert.deepEqual(read().columns, [])
  const db = new DatabaseSync(path.join(profile, 'History'))
  try {
    db.exec('CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT); CREATE TABLE visits(url INTEGER, visit_time INTEGER, transition INTEGER)')
    const now = new Date(2026, 5, 5, 12)
    const add = (address, ago, transition = 0x20000000) => {
      const id = db.prepare('INSERT INTO urls(url) VALUES(?)').run(address).lastInsertRowid
      const date = new Date(2026, 5, 5 - ago)
      db.prepare('INSERT INTO visits VALUES(?,?,?)').run(id, BigInt(date.getTime()+11644473600000)*1000n, transition)
    }
    for (const d of [0,1,2,3,6,7,14,15,29,30]) add(url, d)
    add(url, 0, 0)
    add(url, 0, 0x20000003)
    add(url, -1)
    add('https://example.test/b', 0)
    for (let i=0; i<24; i++) add('https://example' + i + '.test/', 0)
    db.exec("UPDATE urls SET title='历史标题'")
    const { ranked, topSites } = rankVisits(db, snapshot(file, profile).ranked, now)
    assert.equal(topSites[7][0].name, '示例')
    assert.equal(topSites[7][1].name, '历史标题')
    assert.equal(rankVisits(db, [{ name: '首页别名', url: 'https://example.test/' }], now).topSites[7][0].name, '首页别名')
    assert.deepEqual(ranked.map(b => [b.todayVisits,b.yesterdayVisits,b.totalVisits]), [[1,1,10],[0,0,0]])
    assert.deepEqual(Object.values(topSites).map(list => list[0].visits), [4,6,8,10])
    assert.ok(Object.values(topSites).every(list => list.length === 20 && list[0].url === 'https://example.test/'))
    const site = { view: 'sites', id: 'example.test' }
    change({ ...site, action: 'bottom' })
    assert.equal(ids('sites', topSites[7], read().layout.sites)[0].at(-1), site.id)
    change({ ...site, action: 'remove' })
    const filtered = rankVisits(db, ranked, now, read().layout.sites.removed)
    assert.deepEqual(filtered.ranked, ranked)
    for (const list of Object.values(filtered.topSites)) {
      assert.equal(list.length, 20)
      assert.ok(!list.some(s => s.hostname === site.id))
    }
    change({ ...site, action: 'restore' })
    assert.deepEqual(read().layout.sites, { bottom: [], removed: [] })
  } finally { db.close() }

  const rows = [
    { id:'1', name:'示例', folder:'A', totalVisits:8, yesterdayVisits:1 },
    { id:'2', name:'其他', folder:'A', totalVisits:4, yesterdayVisits:2 },
    { id:'3', name:'第三项', folder:'B', totalVisits:1, yesterdayVisits:0 },
  ]
  change({ view:'group', id:'1', action:'bottom' })
  change({ view:'rank', id:'1', action:'remove' })
  const { layout } = read()
  assert.deepEqual(ids('group', rows, layout.group), [['2','1'],['3']])
  assert.deepEqual(ids('rank', rows, layout.rank), [['2','3']])
  assert.deepEqual(ids('rank', rows, layout.rank, '示例'), [])
  assert.deepEqual(ids('yesterday', rows, layout.yesterday), [['2','1']])
  change({ view:'group', id:'1', action:'unbottom' })
  assert.deepEqual(ids('group', rows, read().layout.group), [['1','2'],['3']])
  assert.throws(() => change({ view:'unknown', id:'1', action:'remove' }))
  assert.throws(() => change({ view:'rank', id:'99', action:'bottom' }))

  const view = change({ action:'createColumn', value:' 工具 ' }).columns[0].id
  const second = change({ action:'createColumn', value:'收藏' }).columns[1].id
  for (const value of ['工具', '书签排行', '  ']) assert.throws(() => change({ action:'createColumn', value }))
  assert.throws(() => change({ view, action:'addBookmarks', value:['1','99'] }))
  assert.deepEqual(read().columns[0].items, [])
  change({ view, action:'addBookmarks', value:['1','2'] })
  change({ view:second, action:'addBookmarks', value:['1'] })
  for (const address of ['javascript:void(0)', 'file:///test', 'https://user@example.test/', 'https://', url]) {
    assert.throws(() => change({ view, action:'addLink', value:{ url:address } }))
  }
  change({ view, action:'addLink', value:{ url:'https://manual.test' } })
  change({ view, action:'bottom', id:'2' })
  change({ view, action:'remove', id:'1' })
  change({ view, action:'renameColumn', value:'工作' })
  const saved = read()
  const bookmarks = new Map(saved.ranked.map(b => [b.id, b]))
  const links = columnLinks(saved.columns[0].items, bookmarks)
  assert.equal(saved.columns[0].name, '工作')
  assert.deepEqual(links.map(b => b.name), ['示例','原别名','manual.test'])
  assert.deepEqual(ids(view, links, saved.layout[view]), [[links[2].id, '2']])
  assert.deepEqual(ids(second, columnLinks(saved.columns[1].items, bookmarks), saved.layout[second]), [['1']])
  change({ view, action:'addBookmarks', value:['1'] })
  assert.equal(read().columns[0].items.length, 3)
  assert.deepEqual(read().layout[view].removed, [])
  const currentIds = read().columns[0].items.map(item => item.id)
  change({ view, action:'reorderColumn', value:[currentIds[2], currentIds[0], currentIds[1]] })
  assert.deepEqual(read().columns[0].items.map(item => item.id), [currentIds[2], currentIds[0], currentIds[1]])
  assert.deepEqual(read().layout[view].bottom, [])
  assert.throws(() => change({ view, action:'reorderColumn', value:[currentIds[0], currentIds[0]] }))
  assert.throws(() => change({ view, action:'reorderColumn', value:['missing'] }))
  change({ view, action:'deleteColumn' })
  assert.equal(read().layout[view], undefined)
  assert.deepEqual(read().columns.map(c => c.id), [second])
  updateNavigation(file, { id:'1', action:'rename', value:'名称' }, profile)
  updateNavigation(file, { id:'1', action:'move', value:'其他书签' }, profile)
  updateNavigation(file, { id:'2', action:'delete' }, profile)
  assert.throws(() => updateNavigation(file, { id:'3', action:'delete' }, profile))
  assert.throws(() => updateNavigation(file, { action:'browser', value:'unknown' }))
  updateNavigation(file, { action:'browser', value:'system' })
  const result = snapshot(file, profile)
  assert.equal(result.browser, 'system')
  assert.deepEqual(result.ranked.map(b => [b.name,b.folder]), [['名称','其他书签']])
  assert.equal(columnLinks(result.columns[0].items, new Map(result.ranked.map(b => [b.id, b])))[0].name, '名称')
  assert.throws(() => change({ view:second, action:'addBookmarks', value:['2'] }))
  assert.equal(fs.readFileSync(path.join(profile, 'Bookmarks'),'utf8'), original)
  console.log('快捷导航统计、按栏目置底与移除、专栏及本地书签操作通过')
} finally {
  fs.rmSync(profile, { recursive:true, force:true })
}
