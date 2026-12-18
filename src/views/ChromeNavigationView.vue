<template>
  <section class="quick-nav" @click="menuId = null" @keydown.esc="menuId = null">
    <Teleport v-if="topbarReady" to="#app-topbar-slot">
      <div class="topbar-page">
        <h1 class="topbar-page-title">快捷导航</h1>
        <div class="page-actions">
          <el-select class="browser-choice" aria-label="默认打开浏览器" title="选择快捷导航默认打开的浏览器"
            :model-value="browser" :disabled="loading || saving" @change="selectBrowser">
            <el-option v-for="option in data.browsers" :key="option.id" :value="option.id" :label="option.name" />
          </el-select>
          <el-input v-model="query" class="quick-search" clearable :prefix-icon="Search"
            :placeholder="sites ? '搜索榜内站点' : '搜索书签、网址或文件夹'" />
          <el-button :icon="Refresh" :loading="loading" @click="refresh">刷新</el-button>
        </div>
      </div>
    </Teleport>
    <div class="toolbar">
      <nav aria-label="快捷导航视图">
        <button v-for="tab in tabs" :key="tab.id" :aria-pressed="view === tab.id" @click="select(tab.id)">{{ tab.label }}</button>
      </nav>
      <div v-if="sites" class="periods" title="含今天，按主机名合并，显示访问最多的 20 个站点">
        <button v-for="n in [3,7,15,30]" :key="n" :aria-pressed="days === n" @click="days = n">{{ n }}天</button>
      </div>
      <div v-else class="summary">书签 {{ data.ranked.length }}　今日活跃 {{ totals.today }}　访问 {{ totals.visits }} 次</div>
    </div>
    <el-alert v-if="error || data.warning" :title="error || data.warning" type="warning" :closable="false" />
    <template v-for="tab in tabs" :key="tab.id">
      <div v-if="visited.has(tab.id)" v-show="view === tab.id" class="listing" :key="query" :data-view="tab.id">
        <div v-if="!sections[tab.id].value.groups.length" class="empty">
          {{ loading ? '正在读取 Chrome 数据…' : query ? '没有匹配结果' : tab.id === 'sites' ? '该时段暂无访问记录' : tab.id === 'yesterday' ? '昨日没有访问过的书签' : '暂无书签' }}
        </div>
        <section v-for="section in sections[tab.id].value.groups" :key="section.title" v-memo="[section.items, menuId, view === tab.id && menuId]">
          <h2 v-if="section.title">{{ section.title }} <small>{{ section.count }}</small></h2>
          <div class="cards">
            <article v-for="item in section.items" :key="item.id" class="nav-card" :class="{ expanded: menuId === item.id && view === tab.id }">
              <button class="open-card" :title="item.url" @click="openSite(item.url)">
                <span class="card-top">
                  <span class="icon-box" aria-hidden="true">
                    <span class="initial" :style="{ background: item.color }">{{ item.initial }}</span>
                    <img v-if="item.icon" :key="item.icon" :src="item.icon" alt="" loading="lazy" decoding="async"
                      referrerpolicy="no-referrer" @load="showImage" @error="hideImage" />
                  </span>
                  <strong>{{ item.name }}</strong>
                </span>
                <span class="tag">{{ item.tag }}</span>
                <span class="numbers"><b>{{ item.period }} {{ item.count }} 次</b><span>{{ item.summary }}</span></span>
                <span class="heat"><span :style="{ width: item.heat + '%' }" /></span>
              </button>
              <template v-if="tab.id !== 'sites'">
                <button class="more" aria-label="书签操作" @click.stop="menuId = menuId === item.id ? null : item.id"><el-icon><MoreFilled /></el-icon></button>
                <div v-if="menuId === item.id && view === tab.id" class="actions">
                  <button @click="edit(item,'rename')">重命名</button>
                  <button @click="edit(item,'move')">移动到</button>
                  <button class="danger" @click="edit(item,'delete')">删除</button>
                </div>
              </template>
            </article>
          </div>
        </section>
        <div v-if="sections[tab.id].value.more" :key="limits[tab.id]" v-more="tab.id" class="load-more" aria-hidden="true"></div>
      </div>
    </template>
    <el-dialog v-model="editing" :title="actionTitles[action]" width="420px" append-to-body>
      <p v-if="action === 'delete'">从快捷导航中删除「{{ selected.name }}」？Chrome 原书签会保留。</p>
      <el-input v-else-if="action === 'rename'" v-model="value" @keyup.enter="save" />
      <el-select v-else v-model="value" filterable placeholder="选择文件夹">
        <el-option v-for="folder in data.folders" :key="folder" :label="folder" :value="folder" :disabled="folder === selected.folder" />
      </el-select>
      <template #footer>
        <el-button @click="editing = false">取消</el-button>
        <el-button :type="action === 'delete' ? 'danger' : 'primary'" :loading="saving" :disabled="action !== 'delete' && !value.trim()" @click="save">确定</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup>
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh, Search, MoreFilled } from '@element-plus/icons-vue'
import { useTopbarReady } from '../composables/useTopbarReady'

const topbarReady = useTopbarReady()
const tabs = [
  { id: 'sites', label: '常访站点' }, { id: 'rank', label: '书签排行' },
  { id: 'group', label: '分组视图' }, { id: 'yesterday', label: '昨日排行' },
]
const view = ref('sites'), days = ref(7), query = ref(''), visited = ref(new Set(['sites']))
const sites = computed(() => view.value === 'sites')
const loading = ref(false), error = ref(''), data = shallowRef({ ranked: [], folders: [] })
const menuId = ref(null), selected = ref({}), action = ref(''), value = ref(''), editing = ref(false), saving = ref(false)
const actionTitles = { rename: '重命名书签', move: '移动书签', delete: '删除书签' }
const browser = ref('system')
const iconTasks = new Map(), highRes = ref({})
const colors = ['#476dcb', '#7365c6', '#20817f', '#b65b37', '#b55378']

function select(id) {
  if (sites.value !== (id === 'sites')) query.value = ''
  visited.value.add(id)
  view.value = id
}

function showImage(event) {
  event.target.classList.add('ready')
}
function hideImage(event) {
  event.target.classList.remove('ready')
}

async function selectBrowser(id) {
  saving.value = true
  try {
    await window.gitReport.navigationUpdate({ action: 'browser', value: id })
    browser.value = id
  } catch (e) { ElMessage.error(e.message) }
  finally { saving.value = false }
}

async function openSite(url) {
  try { await window.gitReport.navigationOpen(url) }
  catch (e) { ElMessage.error(e.message) }
}

async function refresh() {
  if (loading.value) return
  loading.value = true
  error.value = ''
  menuId.value = null
  try {
    const result = await window.gitReport.navigationLoad()
    iconTasks.clear()
    highRes.value = {}
    browser.value = result.browser
    data.value = result
  } catch { error.value = '读取 Chrome 数据失败，请检查默认配置和文件访问权限。' }
  finally { loading.value = false }
}
onMounted(refresh)

function edit(item, type) {
  selected.value = item
  action.value = type
  value.value = type === 'rename' ? item.name : ''
  editing.value = true
}

async function save() {
  if (saving.value || (action.value !== 'delete' && !value.value.trim())) return
  saving.value = true
  try {
    await window.gitReport.navigationUpdate({ id: selected.value.id, action: action.value, value: value.value.trim() })
    editing.value = false
    await refresh()
  } catch (e) { ElMessage.error(e.message) }
  finally { saving.value = false }
}

const totals = computed(() => {
  const counts = new Map(data.value.ranked.map(b => [b.url, b.totalVisits || 0]))
  return { today: data.value.ranked.filter(b => b.todayVisits > 0).length, visits: [...counts.values()].reduce((a,b) => a + b, 0) }
})
const siteList = computed(() => data.value.topSites?.[days.value] || [])
watch(siteList, list => {
  for (const { url } of list) {
    if (iconTasks.has(url)) continue
    const task = bestSiteIcon(url)
    iconTasks.set(url, task)
    task.then(img => {
      if (img && task === iconTasks.get(url) && (img.naturalWidth >= 32 || !data.value.siteIcons?.[url] || /\.svg$|^data:image\/svg/i.test(img.src))) highRes.value[url] = img.src
    })
  }
})

// 只用图片元素解码站点原图，SVG 不插入页面文档。
async function bestSiteIcon(url){
  const vector=src=>/^data:image\/svg\+xml[;,]|\.svg$/i.test(src);
  // 搜索页缓存可能混入搜索结果的图标。有同源资源时只使用本站候选。
  const mapped=data.value.siteIconSources?.[url]||[];
  const local=mapped.filter(src=>src.startsWith(url));
  const sources=local.length?local:mapped.slice(0,1);
  const attempted=new Set();
  let best=null, size=0;
  async function tryImage(src){
    if(!src||attempted.has(src)) return;
    attempted.add(src);
    const img=new Image();
    img.referrerPolicy='no-referrer';
    img.src=src;
    const timer=setTimeout(()=>img.removeAttribute('src'),4000);
    try{
      await img.decode();
      const pixels=vector(src)?Infinity:Math.min(img.naturalWidth,img.naturalHeight);
      if(pixels>size){best=img;size=pixels}
    }catch{
      // 原图不可用时继续使用已加载的图标。
    }finally{clearTimeout(timer)}
  }
  const svg=sources.filter(vector);
  await tryImage(svg[0]);
  if(size===Infinity) return best;
  await Promise.all([
    tryImage(svg.find(src=>!attempted.has(src))),
    tryImage(sources.find(src=>!vector(src))),
    tryImage(new URL('/apple-touch-icon.png',url).href),
    tryImage(new URL('/favicon.svg',url).href)
  ]);
  if(size<128){
    await Promise.all([
      tryImage(sources.find(src=>!attempted.has(src)&&/\.(png|webp)$/i.test(src))),
      tryImage(new URL('/favicon.ico',url).href)
    ]);
  }
  return best;
}


function card(b, mode, index) {
  const site = mode === 'sites', yesterday = mode === 'yesterday'
  const name = b.name || b.hostname || b.url
  const count = (site ? b.visits : yesterday ? b.yesterdayVisits : b.todayVisits) || 0
  const origin = /^https?:\/\//i.test(b.url) && URL.canParse(b.url) ? new URL(b.url).origin + '/' : ''
  const icon = highRes.value[origin] || data.value.siteIcons?.[origin] || (origin ? origin + 'favicon.ico' : '')
  return {
    id: site ? b.hostname : b.id, name, url: b.url, folder: b.folder, icon,
    initial: name.replace(/^www\./, '').slice(0, 1).toUpperCase(),
    color: colors[name.charCodeAt(0) % colors.length],
    tag: site ? '第 ' + (index + 1) + ' 名' : b.folder.replace(/^(书签栏|移动设备书签)\//, ''),
    period: site ? '近 ' + days.value + ' 天' : yesterday ? '昨日' : '今日',
    count, summary: site ? '日均 ' + (count / days.value).toFixed(1) + ' 次' : '总计 ' + (b.totalVisits || 0),
    heat: Math.min(100, count * 100 / (site ? siteList.value[0].visits : 15)),
  }
}

// 每个视图独立缓存。接近列表底部才创建下一批卡片，隐藏的列表保留滚动位置。
const batch = 24
const limits = ref({})
watch([query, data], () => { limits.value = {} })
const vMore = {
  mounted(el, { value: id }) {
    const observer = new IntersectionObserver(entries => {
      if (el.isConnected && entries.at(-1).isIntersecting && view.value === id) {
        limits.value[id] = (limits.value[id] || batch) + batch
      }
    }, { root: el.parentElement, rootMargin: '600px 0px' })
    observer.observe(el)
    el.observer = observer
  },
  unmounted(el) { el.observer.disconnect() },
}

const sections = {}
for (const { id: mode } of tabs) {
  const matches = computed(() => {
    const q = query.value.trim().toLowerCase()
    let rows = mode === 'sites' ? siteList.value : data.value.ranked
    if (mode === 'yesterday') rows = rows.filter(b => b.yesterdayVisits).sort((a,b) => b.yesterdayVisits - a.yesterdayVisits)
    if (mode === 'group') rows = rows.slice().sort((a,b) => b.totalVisits - a.totalVisits)
    const groups = new Map()
    rows.forEach((b, index) => {
      if (q && ![b.name, b.hostname, b.url, b.folder].join(' ').toLowerCase().includes(q)) return
      const title = mode === 'group' ? b.folder : ''
      if (!groups.has(title)) groups.set(title, [])
      groups.get(title).push({ b, index })
    })
    return [...groups.keys()].sort().map(title => ({ title, rows: groups.get(title) }))
  })
  sections[mode] = computed(() => {
    let left = limits.value[mode] || batch
    const groups = []
    for (const { title, rows } of matches.value) {
      if (!left) return { groups, more: true }
      const items = rows.slice(0, left).map(({ b, index }) => card(b, mode, index))
      groups.push({ title, items, count: rows.length })
      if (items.length < rows.length) return { groups, more: true }
      left -= items.length
    }
    return { groups, more: false }
  })
}
</script>
<style scoped>
.quick-nav { display:flex; flex-direction:column; height:100%; min-height:0; padding:0 var(--page-gutter); color:var(--brand-text); }
.quick-search { width:218px; }
.browser-choice { width:172px; }
.toolbar, nav, .periods, .numbers, .card-top { display:flex; align-items:center; }
.toolbar { flex:none; justify-content:space-between; height:54px; gap:12px; border-bottom:1px solid var(--line); margin-bottom:16px; }
.quick-nav button { font:inherit; color:inherit; background:none; border:0; cursor:pointer; }
nav { height:100%; gap:22px; }
.quick-nav nav button { height:100%; padding:0; color:var(--ink-soft); border-bottom:2px solid transparent; font-size:13px; }
.quick-nav nav button[aria-pressed=true] { color:var(--accent-strong); border-color:var(--accent-strong); font-weight:600; }
.periods { background:var(--surface-subtle); padding:3px; border-radius:8px; }
.periods button { font-size:12px; border-radius:6px; height:28px; width:54px; color:var(--ink-soft); }
.periods button[aria-pressed=true] { background:var(--surface); color:var(--accent-strong); box-shadow:0 1px 4px #16254417; font-weight:600; }
.summary, small, .empty { color:var(--text-muted); font-size:12px; }
.listing { flex:1; min-height:0; overflow:auto; scrollbar-gutter:stable; padding:2px 6px 24px 1px; }
.load-more { height:1px; }
.empty { padding:64px 0; text-align:center; }
h2 { font-size:15px; margin:16px 0 12px; }
small { margin-left:6px; }
.cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(275px,1fr)); gap:14px; }
.nav-card { position:relative; min-width:0; border-radius:14px; border:1px solid var(--line); background:var(--surface); content-visibility:auto; contain-intrinsic-height:auto 200px; }
.nav-card:hover,.nav-card:focus-within { border-color:var(--accent-strong); box-shadow:0 3px 12px #1625440d; }
.nav-card.expanded { content-visibility:visible; z-index:2; }
.nav-card .open-card { display:flex; flex-direction:column; text-align:left; padding:20px 17px; gap:12px; width:100%; height:200px; border-radius:inherit; }
.card-top { width:100%; gap:13px; padding-right:12px; box-sizing:border-box; }
.icon-box { flex:none; position:relative; width:64px; height:64px; border-radius:13px; background:#edf1f8; overflow:hidden; display:grid; place-items:center; }
.initial { display:grid; place-items:center; position:absolute; inset:0; color:white; font-weight:700; font-size:24px; }
.icon-box img { width:48px; height:48px; object-fit:contain; opacity:0; }
.icon-box img.ready { opacity:1; }
.icon-box:has(.ready) .initial { display:none; }
strong { font-size:15px; line-height:1.45; overflow-wrap:anywhere; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.tag { align-self:flex-start; font-size:12px; line-height:24px; padding:0 10px; max-width:100%; box-sizing:border-box; background:var(--accent-soft); border-radius:12px; color:var(--accent-strong); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.numbers { justify-content:space-between; font-size:12px; line-height:20px; color:var(--ink-soft); width:100%; margin-top:auto; font-variant-numeric:tabular-nums; }
.numbers b { color:var(--accent-strong); font-weight:600; }
.heat { height:4px; background:var(--surface-subtle); width:100%; border-radius:4px; }
.heat span { display:block; height:100%; background:linear-gradient(90deg,#18b696,#e8b844,#ec825a); border-radius:inherit; }
.nav-card .more { position:absolute; right:6px; top:6px; color:var(--text-muted); width:28px; height:28px; border-radius:6px; }
.more:hover,.actions button:hover { background:var(--surface-subtle); }
.actions { position:absolute; top:34px; right:9px; padding:5px; border-radius:8px; border:1px solid var(--line); background:var(--surface); box-shadow:0 6px 18px #15244420; }
.actions button { display:block; border-radius:5px; padding:8px 14px; width:100%; text-align:left; font-size:13px; }
.actions .danger { color:var(--danger); }
</style>
