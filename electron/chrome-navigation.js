const fs = require('node:fs')
const os = require('node:os')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads')

function chromeProfile() {
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Google/Chrome/User Data/Default')
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library/Application Support/Google/Chrome/Default')
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'google-chrome/Default')
}

function extractBookmarks(node, folder) {
  const results = [];
  if (!node || !node.children) return results;
  const currentFolder = folder || '';
  for (const child of node.children) {
    if (child.type === 'url') {
      results.push({
        id: child.id,
        name: child.name,
        url: child.url,
        folder: currentFolder,
      });
    } else if (child.type === 'folder') {
      const subFolder = currentFolder
        ? currentFolder + '/' + child.name
        : child.name;
      results.push(...extractBookmarks(child, subFolder));
    }
  }
  return results;
}

function loadAllBookmarks(profile) {
  if (!fs.existsSync(path.join(profile, "Bookmarks"))) return [];
  const raw = JSON.parse(fs.readFileSync(path.join(profile, "Bookmarks"), 'utf8'));
  return [
    ...extractBookmarks(raw.roots.bookmark_bar, '书签栏'),
    ...extractBookmarks(raw.roots.other, '其他书签'),
    ...extractBookmarks(raw.roots.synced || {}, '移动设备书签'),
  ];
}

/* ==================== 历史查询 ==================== */

const periods = [3, 7, 15, 30];

function readChromeDb(source, read) {
  // Chrome 独占数据库，快照仅放在系统临时目录，避免通过静态文件服务暴露。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fasttag-'));
  const snapshot = path.join(dir, path.basename(source));
  let db;
  try {
    fs.copyFileSync(source, snapshot);
    if (fs.existsSync(source + '-wal')) {
      fs.copyFileSync(source + '-wal', snapshot + '-wal');
    }
    db = new DatabaseSync(snapshot, { readOnly: true });
    return read(db);
  } finally {
    db?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function siteIcons(profile, topSites) {
  const icons = Object.create(null);
  const sources = Object.create(null);
  const source = path.join(profile, 'Favicons');
  if (!fs.existsSync(source)) return { siteIcons: icons, siteIconSources: sources };
  try {
    readChromeDb(source, db => {
      // 使用页面映射，兼容自定义图标路径和托管在其他域名的图标。
      const lookup = db.prepare(`
        SELECT f.url, b.image_data FROM (
          SELECT icon_id, MAX(page_url = :root) AS home FROM icon_mapping
          WHERE page_url >= :root AND page_url < :end GROUP BY icon_id
        ) m
        JOIN favicons f ON f.id = m.icon_id
        JOIN favicon_bitmaps b ON b.id = (
          SELECT id FROM favicon_bitmaps WHERE icon_id = m.icon_id AND length(image_data) > 0
          ORDER BY width DESC, last_updated DESC LIMIT 1
        )
        ORDER BY m.home DESC, b.last_updated DESC, b.width DESC
        LIMIT 6`);
      for (const url of new Set(Object.values(topSites).flat().map(site => site.url))) {
        // '/' 的下一个字符是 '0'，限定在同一协议、主机和端口下。
        const alternate = url.startsWith('https:') ? url.replace('https:', 'http:') : url.replace('http:', 'https:');
        let rows = lookup.all({ root: url, end: url.slice(0, -1) + '0' });
        if (!rows.length) rows = lookup.all({ root: alternate, end: alternate.slice(0, -1) + '0' });
        if (!rows.length) continue;
        icons[url] = 'data:image/png;base64,' + Buffer.from(rows[0].image_data).toString('base64');
        // 只返回图标资源，排除带凭据的地址和可能包含会话信息的查询参数。
        sources[url] = rows.map(row => row.url).filter(src => {
          if (/^data:image\/(svg\+xml|png|webp)[;,]/i.test(src)) return src.length <= 131072;
          if (!URL.canParse(src)) return false;
          const u = new URL(src);
          return (u.protocol === 'https:' || (u.protocol === 'http:' && u.origin + '/' === url))
            && !u.username && !u.password && !u.search && !u.hash
            && /\.(svg|png|webp|ico)$/i.test(u.pathname);
        });
      }
    });
  } catch {
    // 图标缓存不可用时由页面回退到站点资源。
  }
  return { siteIcons: icons, siteIconSources: sources };
}

function rankVisits(db, bookmarks, now, removedSites = []) {
  // 按本地自然日统计，包含今天。Chrome 时间以 1601 年起的微秒表示。
  const midnight = daysAgo => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
  const today = midnight(0), yesterday = midnight(1);
  const starts = periods.map(days => midnight(days - 1));
  const sites = new Map(), counts = new Map();
  const hidden = new Set(removedSites);
  for (const bm of bookmarks) {
    counts.set(bm.url, { todayVisits: 0, yesterdayVisits: 0, totalVisits: 0 });
  }

  // 只计主页面导航的最终落点，排除子框架和重定向中间页。
  const rows = db.prepare(`
    SELECT u.url, u.title, v.visit_time / 1000 - 11644473600000 AS time
    FROM visits v JOIN urls u ON u.id = v.url
    WHERE (v.transition & 255) NOT IN (3, 4)
      AND (v.transition & 0x20000000) != 0
      AND v.visit_time < ?`);
  const endExclusive = (now.getTime() + 1 + 11644473600000) * 1000;
  for (const { url, title, time } of rows.iterate(endExclusive)) {
    const count = counts.get(url);
    if (count) {
      count.totalVisits++;
      if (time >= today) count.todayVisits++;
      else if (time >= yesterday) count.yesterdayVisits++;
    }
    if (time < starts.at(-1) || !/^https?:\/\//i.test(url) || !URL.canParse(url)) continue;
    const { host, hostname, origin, port } = new URL(url);
    // 同一主机的不同端口可能运行不同服务，统计、书签和卡片操作共用 host。
    if (hidden.has(host)) continue;
    if (port === '29527' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname)) continue;
    let site = sites.get(host);
    if (!site) {
      site = { id: host, hostname, url: origin + '/', latest: time, visits: periods.map(() => 0) };
      sites.set(host, site);
    }
    if (time > site.latest) {
      site.latest = time;
      site.url = origin + '/';
    }
    const home = url === origin + '/';
    if (title?.trim() && !/^https?:\/\//i.test(title) && title.trim() !== hostname &&
        (!site.title || (home && !site.home) || (home === site.home && time > site.titleTime))) {
      Object.assign(site, { title: title.trim(), titleTime: time, home });
    }
    starts.forEach((start, i) => { if (time >= start) site.visits[i]++; });
  }

  // 同站优先采用首页书签，其余取访问最多的书签。标题不参与统计或跳转。
  for (const bm of bookmarks) {
    const name = bm.name?.trim();
    if (!name || !/^https?:\/\//i.test(bm.url) || !URL.canParse(bm.url)) continue;
    const { host, hostname, origin } = new URL(bm.url);
    const site = sites.get(host);
    if (!site || name === hostname || /^https?:\/\//i.test(name)) continue;
    const home = bm.url === origin + '/';
    const visits = counts.get(bm.url).totalVisits;
    const prev = site.bookmark;
    if (!prev || (home && !prev.home) || (home === prev.home && visits > prev.visits)) {
      site.bookmark = { name, home, visits };
    }
  }
  const topSites = {};
  periods.forEach((days, i) => {
    topSites[days] = [...sites.values()].filter(site => site.visits[i])
      .sort((a, b) => b.visits[i] - a.visits[i] || b.latest - a.latest || a.id.localeCompare(b.id))
      .slice(0, 20)
      .map(site => ({
        name: site.bookmark?.name || site.title || site.hostname.split('.').find(part => part !== 'www'),
        id: site.id, hostname: site.hostname, url: site.url, visits: site.visits[i],
      }));
  });
  const ranked = bookmarks.map(bm => ({ ...bm, ...counts.get(bm.url) }))
    .sort((a,b) => b.todayVisits - a.todayVisits || b.totalVisits - a.totalVisits)
  return { ranked, topSites }
}

// 自定义记录保存在工作台用户目录，不写入 Chrome。
const builtinViews = { sites: '常访站点', rank: '书签排行', group: '分组视图', yesterday: '昨日排行' }

function readState(file) {
  const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { deleted: [], renamed: {}, moved: {} }
  state.layout ??= {}
  state.columns ??= []
  if (!Array.isArray(state.deleted) || !state.renamed || !state.moved ||
      typeof state.layout !== 'object' || Array.isArray(state.layout) ||
      Object.values(state.layout).some(entry => !Array.isArray(entry?.bottom) || !Array.isArray(entry?.removed)) ||
      !Array.isArray(state.columns) || state.columns.some(c => !c?.id || !c.name || !Array.isArray(c.items))) {
    throw new Error('快捷导航配置格式错误')
  }
  return state
}

// 只允许后台识别到的浏览器，渲染层不能指定可执行路径或启动参数。
function browsers() {
  const options = [
    ['chrome', 'Google Chrome', 'Google/Chrome/Application/chrome.exe', 'google-chrome'],
    ['edge', 'Microsoft Edge', 'Microsoft/Edge/Application/msedge.exe', 'microsoft-edge'],
    ['firefox', 'Firefox', 'Mozilla Firefox/firefox.exe', 'firefox'],
    ['brave', 'Brave Browser', 'BraveSoftware/Brave-Browser/Application/brave.exe', 'brave-browser'],
    ['vivaldi', 'Vivaldi', 'Vivaldi/Application/vivaldi.exe', 'vivaldi'],
    ['opera', 'Opera', 'Programs/Opera/opera.exe', 'opera'],
  ]
  const result = [{ id: 'system', name: '系统默认浏览器' }]
  for (const [id, name, win, linux] of options) {
    const paths = process.platform === 'win32'
      ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean).map(root => path.join(root, win))
      : process.platform === 'darwin'
        ? ['/Applications', path.join(os.homedir(), 'Applications')].map(root => path.join(root, name + '.app'))
        : ['/usr/bin', '/usr/local/bin', '/snap/bin'].map(root => path.join(root, linux))
    const executable = paths.find(p => fs.existsSync(p))
    if (executable) result.push({ id, name, executable })
  }
  return result
}

function webAddress(input) {
  if (typeof input !== 'string' || !/^https?:\/\//i.test(input) || !URL.canParse(input)) throw new Error('请输入完整的 HTTP 或 HTTPS 网址')
  const url = new URL(input)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('仅支持普通 HTTP 或 HTTPS 网页')
  return url
}

async function openSite(file, input, shell) {
  const url = webAddress(input)
  const id = readState(file).browser || 'system'
  if (id === 'system') return shell.openExternal(url.href)
  const browser = browsers().find(item => item.id === id)
  if (!browser) throw new Error('所选浏览器不可用，请重新选择')
  const mac = process.platform === 'darwin'
  await new Promise((resolve, reject) => {
    const child = spawn(mac ? '/usr/bin/open' : browser.executable, mac ? ['-a', browser.executable, url.href] : [url.href],
      { detached: true, stdio: 'ignore', shell: false })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

function updateLayout(state, { view, id, action }, profile) {
  const column = state.columns.find(c => c.id === view)
  if (typeof view !== 'string' || (!Object.hasOwn(builtinViews, view) && !column)) throw new Error('栏目不存在，请刷新后重试')
  const layout = state.layout[view] ??= { bottom: [], removed: [] }
  if (action === 'restore') {
    layout.removed = layout.removed.filter(key => key !== id)
    return
  }
  // 站点按主机和非默认端口跨时段生效，书签按 ID 区分同址的不同标签。
  const valid = view === 'sites'
    ? typeof id === 'string' && ['https://', 'http://'].some(prefix =>
      URL.canParse(prefix + id) && new URL(prefix + id).host === id)
    : column ? column.items.some(item => item.id === id)
      : !state.deleted.includes(id) && loadAllBookmarks(profile).some(b => b.id === id)
  if (!valid || layout.removed.includes(id)) throw new Error('此项已变化，请刷新后重试')
  layout.bottom = layout.bottom.filter(key => key !== id)
  if (action === 'bottom') layout.bottom.push(id)
  if (action === 'remove') layout.removed.push(id)
}

function updateColumn(state, { view, action, value }, profile) {
  const column = action === 'createColumn' ? null : state.columns.find(c => c.id === view)
  if (action !== 'createColumn' && !column) throw new Error('专栏不存在，请刷新后重试')
  if (action === 'deleteColumn') {
    state.columns = state.columns.filter(c => c !== column)
    delete state.layout[view]
    return
  }
  if (action === 'reorderColumn') {
    if (!Array.isArray(value) || !value.length) throw new Error('无效的排序数据')
    const byId = new Map(column.items.map(item => [item.id, item]))
    if (new Set(value).size !== value.length || value.some(id => typeof id !== 'string' || !byId.has(id))) {
      throw new Error('此项已变化，请刷新后重试')
    }
    const chosen = new Set(value)
    column.items = [...value.map(id => byId.get(id)), ...column.items.filter(item => !chosen.has(item.id))]
    if (state.layout[view]?.bottom?.length) {
      state.layout[view].bottom = state.layout[view].bottom.filter(id => !chosen.has(id))
    }
    return
  }
  if (action === 'createColumn' || action === 'renameColumn') {
    const name = typeof value === 'string' && value.trim()
    if (!name || name.length > 32) throw new Error('请输入 1 至 32 个字符的专栏名称')
    if (Object.values(builtinViews).includes(name) || state.columns.some(c => c.name === name && c !== column)) {
      throw new Error('栏目名称已存在')
    }
    if (action === 'createColumn') state.columns.push({ id: randomUUID(), name, items: [] })
    else column.name = name
    return
  }

  // 只保存所选书签的 ID，名称、网址及文件夹随 Chrome 和本地整理结果更新。
  const bookmarks = new Map(loadAllBookmarks(profile).filter(b => !state.deleted.includes(b.id)).map(b => [b.id, b]))
  const existing = new Map()
  for (const item of column.items) {
    const url = item.url || bookmarks.get(item.id)?.url
    if (url && URL.canParse(url)) existing.set(new URL(url).href, item.id)
  }
  function add(item, url) {
    const previous = existing.get(url)
    if (previous) {
      const layout = state.layout[view]
      if (!layout?.removed.includes(previous)) throw new Error('该网址已在专栏中')
      layout.removed = layout.removed.filter(id => id !== previous)
      column.items = column.items.filter(entry => entry.id !== previous)
    }
    column.items.push(item)
    existing.set(url, item.id)
  }
  if (action === 'addBookmarks') {
    if (!Array.isArray(value) || !value.length) throw new Error('请选择书签')
    for (const id of value) {
      const bookmark = bookmarks.get(id)
      if (!bookmark) throw new Error('书签已变化，请刷新后重试')
      add({ id }, webAddress(bookmark.url).href)
    }
  } else {
    const url = webAddress(typeof value?.url === 'string' ? value.url.trim() : '')
    const name = typeof value.name === 'string' ? value.name.trim() : ''
    add({ id: randomUUID(), name: name || url.hostname, url: url.href }, url.href)
  }
}

function updateNavigation(file, change, profile = chromeProfile()) {
  const { id, action, value } = change
  const state = readState(file)
  if (action === 'browser') {
    if (!browsers().some(item => item.id === value)) throw new Error('请选择已安装的浏览器')
    state.browser = value
  } else if (['bottom', 'unbottom', 'remove', 'restore'].includes(action)) {
    updateLayout(state, change, profile)
  } else if (['createColumn', 'renameColumn', 'deleteColumn', 'addBookmarks', 'addLink', 'reorderColumn'].includes(action)) {
    updateColumn(state, change, profile)
  } else {
    if (!/^\d+$/.test(id) || !loadAllBookmarks(profile).some(b => b.id === id)) throw new Error('书签已变化，请刷新后重试')
    if (action === 'delete') {
      if (!state.deleted.includes(id)) state.deleted.push(id)
    } else {
      if (!['rename', 'move'].includes(action) || typeof value !== 'string' || !value.trim()) throw new Error('无效的书签操作')
      state[action === 'rename' ? 'renamed' : 'moved'][id] = value.trim()
    }
  }
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
  return { layout: state.layout, columns: state.columns }
}

function snapshot(file, profile = chromeProfile()) {
  const state = readState(file)
  const choices = browsers().map(({ id, name }) => ({ id, name }))
  const settings = { browsers: choices, browser: state.browser || 'system', layout: state.layout, columns: state.columns }
  const original = loadAllBookmarks(profile)
  const folders = [...new Set([...original.map(b => b.folder), ...Object.values(state.moved)])].sort()
  const bookmarks = original.filter(b => !state.deleted.includes(b.id))
    .map(b => ({ ...b, name: state.renamed[b.id] || b.name, folder: state.moved[b.id] || b.folder }))
  const history = path.join(profile, 'History')
  if (!fs.existsSync(history)) return { ...settings, ranked: bookmarks, folders, warning: '未找到 Chrome 默认配置的浏览历史' }
  const result = readChromeDb(history, db => rankVisits(db, bookmarks, new Date(), state.layout.sites?.removed))
  return { ...settings, ...result, folders, ...siteIcons(profile, result.topSites) }
}

// 文件复制和 SQLite 扫描在工作线程进行，避免阻塞其他桌面操作。
if (!isMainThread && workerData?.navigationFile) {
  parentPort.postMessage(snapshot(workerData.navigationFile))
}

function loadNavigation(file) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { navigationFile: file } })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', code => { if (code) reject(new Error('读取 Chrome 数据失败')) })
  })
}

module.exports = { loadNavigation, updateNavigation, openSite, snapshot, rankVisits }
