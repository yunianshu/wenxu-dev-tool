const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { snapshot, rankVisits, updateNavigation } = require('../electron/chrome-navigation')

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'plm-nav-test-'))
const file = path.join(profile, 'chrome-navigation.json')
const url = 'https://example.test/a?x=1'
const original = JSON.stringify({ roots: { bookmark_bar: { children: [
  { type: 'url', name: '示例', id: '1', url },
  { type: 'url', name: '其他', id: '2', url: 'https://example.test/a?x=2' },
] } } })
try {
  fs.writeFileSync(path.join(profile, 'Bookmarks'), original)
  assert.equal(snapshot(file, profile).ranked.length, 2)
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
  } finally { db.close() }
  updateNavigation(file, { id:'1', action:'rename', value:'名称' }, profile)
  updateNavigation(file, { id:'1', action:'move', value:'其他书签' }, profile)
  updateNavigation(file, { id:'2', action:'delete' }, profile)
  assert.throws(() => updateNavigation(file, { id:'3', action:'delete' }, profile))
  assert.throws(() => updateNavigation(file, { action:'browser', value:'unknown' }))
  updateNavigation(file, { action:'browser', value:'system' })
  const result = snapshot(file, profile)
  assert.equal(result.browser, 'system')
  assert.deepEqual(result.ranked.map(b => [b.name,b.folder]), [['名称','其他书签']])
  assert.equal(fs.readFileSync(path.join(profile, 'Bookmarks'),'utf8'), original)
  console.log('快捷导航统计、排序和本地书签操作通过')
} finally {
  fs.rmSync(profile, { recursive:true, force:true })
}
