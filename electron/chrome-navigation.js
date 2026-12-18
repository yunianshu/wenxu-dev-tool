const fs = require('node:fs')
const os = require('node:os')
const { spawn } = require('node:child_process')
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

function rankVisits(db, bookmarks, now) {
  // 按本地自然日统计，包含今天。Chrome 时间以 1601 年起的微秒表示。
  const midnight = daysAgo => new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime();
  const today = midnight(0), yesterday = midnight(1);
  const starts = periods.map(days => midnight(days - 1));
  const sites = new Map(), counts = new Map();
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
    const { hostname, origin, port } = new URL(url);
    if (port === '29527' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname)) continue;
    let site = sites.get(hostname);
    if (!site) {
      site = { hostname, url: origin + '/', latest: time, visits: periods.map(() => 0) };
      sites.set(hostname, site);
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
    const { hostname, origin } = new URL(bm.url);
    const site = sites.get(hostname);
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
      .sort((a, b) => b.visits[i] - a.visits[i] || b.latest - a.latest || a.hostname.localeCompare(b.hostname))
      .slice(0, 20)
      .map(site => ({
        name: site.bookmark?.name || site.title || site.hostname.split('.').find(part => part !== 'www'),
        hostname: site.hostname, url: site.url, visits: site.visits[i],
      }));
  });
  const ranked = bookmarks.map(bm => ({ ...bm, ...counts.get(bm.url) }))
    .sort((a,b) => b.todayVisits - a.todayVisits || b.totalVisits - a.totalVisits)
  return { ranked, topSites }
}

// 自定义记录保存在工作台用户目录，不写入 Chrome。
function readState(file) {
  if (!fs.existsSync(file)) return { deleted: [], renamed: {}, moved: {} }
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!Array.isArray(state.deleted) || !state.renamed || !state.moved) throw new Error('快捷导航配置格式错误')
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

async function openSite(file, input, shell) {
  const url = new URL(input)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('仅支持普通 HTTP 或 HTTPS 网页')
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

function updateNavigation(file, { id, action, value }, profile = chromeProfile()) {
  const state = readState(file)
  if (action === 'browser') {
    if (!browsers().some(item => item.id === value)) throw new Error('请选择已安装的浏览器')
    state.browser = value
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
}

function snapshot(file, profile = chromeProfile()) {
  const state = readState(file)
  const choices = browsers().map(({ id, name }) => ({ id, name }))
  const settings = { browsers: choices, browser: state.browser || 'system' }
  const original = loadAllBookmarks(profile)
  const folders = [...new Set([...original.map(b => b.folder), ...Object.values(state.moved)])].sort()
  const bookmarks = original.filter(b => !state.deleted.includes(b.id))
    .map(b => ({ ...b, name: state.renamed[b.id] || b.name, folder: state.moved[b.id] || b.folder }))
  const history = path.join(profile, 'History')
  if (!fs.existsSync(history)) return { ...settings, ranked: bookmarks, folders, warning: '未找到 Chrome 默认配置的浏览历史' }
  const result = readChromeDb(history, db => rankVisits(db, bookmarks, new Date()))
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
