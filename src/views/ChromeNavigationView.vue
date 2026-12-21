<template>
  <section class="quick-nav" :class="{ 'is-dragging': !!draggingId }" @click="menuId = null" @keydown.esc="onEscape">
    <Teleport v-if="topbarReady" to="#app-topbar-slot">
      <div class="topbar-page">
        <h1 class="topbar-page-title">快捷导航</h1>
        <div class="page-actions">
          <el-select class="browser-choice" aria-label="默认打开浏览器" title="选择快捷导航默认打开的浏览器"
            :model-value="browser" :disabled="loading || saving" @change="selectBrowser">
            <el-option v-for="option in data.browsers" :key="option.id" :value="option.id" :label="option.name" />
          </el-select>
          <el-input v-model="query" class="quick-search" clearable :prefix-icon="Search"
            :placeholder="sites ? '搜索榜内站点' : column ? '搜索专栏内的链接' : '搜索书签、网址或文件夹'" />
          <el-button :icon="Refresh" :loading="loading" :disabled="saving" @click="refresh">刷新</el-button>
        </div>
      </div>
    </Teleport>
    <div class="toolbar">
      <nav ref="nav" aria-label="快捷导航视图">
        <button v-for="tab in tabs" :key="tab.id" :aria-pressed="view === tab.id" :title="tab.label" @click="select(tab.id)">
          <el-icon v-if="tab.custom"><Collection /></el-icon><span>{{ tab.label }}</span>
        </button>
      </nav>
      <button class="create-column" :disabled="loading || saving" @click="edit('createColumn')"><el-icon><Plus /></el-icon>新建专栏</button>
      <button v-if="removed.length" class="removed" @click="showRemoved = true">已移除 ({{ removed.length }})</button>
      <div v-if="sites" class="periods" title="含今天，按主机名合并，显示访问最多的 20 个站点">
        <button v-for="n in [3,7,15,30]" :key="n" :aria-pressed="days === n" @click="days = n">{{ n }}天</button>
      </div>
      <div v-else-if="column" class="column-actions">
        <el-button type="primary" :icon="Plus" :disabled="loading || saving" @click="edit('add')">添加链接</el-button>
        <el-dropdown trigger="click" :disabled="loading || saving" @command="edit($event, column)">
          <el-button text aria-label="专栏操作" :icon="MoreFilled" />
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="renameColumn">重命名专栏</el-dropdown-item>
              <el-dropdown-item command="deleteColumn">删除专栏</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
      <div v-else class="summary">书签 {{ totals.count }}　今日活跃 {{ totals.today }}　访问 {{ totals.visits }} 次</div>
    </div>
    <el-alert v-if="error || data.warning" :title="error || data.warning" type="warning" :closable="false" />
    <template v-for="tab in tabs" :key="tab.id">
      <div v-if="visited.has(tab.id)" v-show="view === tab.id" class="listing" :key="query" :data-view="tab.id">
        <div v-if="!tab.listing.value.groups.length" class="empty">
          {{ loading ? '正在读取 Chrome 数据…' : query ? '没有匹配结果' : tab.empty }}
        </div>
        <section v-for="section in tab.listing.value.groups" :key="section.title" v-memo="[section.items, menuId, view === tab.id && menuId, draggingId, dragOverId]">
          <h2 v-if="section.title">{{ section.title }} <small>{{ section.count }}</small></h2>
          <div class="cards">
            <article v-for="item in section.items" :key="item.id" class="nav-card" :data-card-id="item.id"
              :class="{ expanded: menuId === item.id && view === tab.id, dragging: draggingId === item.id && dragTabId === tab.id, 'drag-over': dragOverId === item.id && dragTabId === tab.id }">
              <button class="open-card" :title="tab.custom && !query.trim() ? item.url + '\n长按拖动可调整顺序' : item.url"
                @pointerdown="startCardDrag($event, tab, item.id)" @click="openSite(item.url)">
                <span class="card-top">
                  <span class="icon-box" aria-hidden="true">
                    <span class="initial" :style="{ background: item.color }">{{ item.initial }}</span>
                    <img v-if="item.icon" :key="item.icon" :src="item.icon" alt="" loading="lazy" decoding="async"
                      referrerpolicy="no-referrer" @load="showImage" @error="hideImage" />
                  </span>
                  <strong>{{ item.name }}</strong>
                </span>
                <span class="tags">
                  <span class="tag">{{ item.tag }}</span>
                  <span v-if="item.bottom" class="bottom"><el-icon><Bottom /></el-icon>已置底</span>
                </span>
                <span v-if="tab.custom" class="address">{{ item.url }}</span>
                <template v-else>
                  <span class="numbers"><b>{{ item.period }} {{ item.count }} 次</b><span>{{ item.summary }}</span></span>
                  <span class="heat"><span :style="{ width: item.heat + '%' }" /></span>
                </template>
              </button>
              <button class="more" :aria-label="tab.id === 'sites' ? '站点操作' : tab.custom ? '链接操作' : '书签操作'"
                :aria-expanded="menuId === item.id && view === tab.id" @click.stop="menuId = menuId === item.id ? null : item.id"><el-icon><MoreFilled /></el-icon></button>
              <div v-if="menuId === item.id && view === tab.id" class="actions">
                <button @click="arrange(item.id, item.bottom ? 'unbottom' : 'bottom')">{{ item.bottom ? '取消置底' : '置底' }}</button>
                <button @click="arrange(item.id, 'remove')">从本栏移除</button>
                <template v-if="tab.id !== 'sites' && !tab.custom">
                  <button class="divider" @click="edit('rename', item)">重命名</button>
                  <button @click="edit('move', item)">移动到</button>
                  <button class="danger" @click="edit('delete', item)">从快捷导航删除</button>
                </template>
              </div>
            </article>
          </div>
        </section>
        <div v-if="tab.listing.value.more" :key="limits[tab.id]" v-more="tab.id" class="load-more" aria-hidden="true"></div>
      </div>
    </template>
    <el-dialog v-model="editing" :title="actionTitles[action]" width="460px" align-center :close-on-click-modal="false" append-to-body destroy-on-close>
      <p v-if="action === 'delete'">从快捷导航的所有栏目删除「{{ selected.name }}」？Chrome 原书签会保留。</p>
      <p v-else-if="action === 'deleteColumn'">删除专栏「{{ selected.name }}」及其全部链接？其他栏目和 Chrome 原书签会保留。</p>
      <el-select v-else-if="action === 'move'" v-model="value" filterable placeholder="选择文件夹">
        <el-option v-for="folder in data.folders" :key="folder" :label="folder" :value="folder" :disabled="folder === selected.folder" />
      </el-select>
      <div v-else-if="action === 'add'" class="link-form">
        <el-radio-group v-model="source" aria-label="链接来源">
          <el-radio-button value="bookmark">选择书签</el-radio-button>
          <el-radio-button value="manual">手动添加</el-radio-button>
        </el-radio-group>
        <el-select-v2 v-if="source === 'bookmark'" v-model="bookmarkIds" multiple filterable collapse-tags
          :options="bookmarkOptions" :reserve-keyword="false" :item-height="52" :max-collapse-tags="2"
          popper-class="bookmark-select-popper"
          placeholder="搜索书签名称、网址或文件夹，可多选" no-data-text="暂无可添加的网页书签">
          <template #label="{ value: id }">
            <span class="bookmark-tag">
              <span class="icon-box xs" aria-hidden="true">
                <span class="initial" :style="{ background: bookmarkMeta(id).color }">{{ bookmarkMeta(id).initial }}</span>
                <img v-if="bookmarkMeta(id).icon" :key="bookmarkMeta(id).icon" :src="bookmarkMeta(id).icon" alt="" loading="lazy"
                  decoding="async" referrerpolicy="no-referrer" @load="showImage" @error="hideImage" />
              </span>
              <span class="bookmark-tag-name">{{ bookmarkMeta(id).name }}</span>
            </span>
          </template>
          <template #default="{ item }">
            <div class="bookmark-option" :title="item.label">
              <span class="icon-box sm" aria-hidden="true">
                <span class="initial" :style="{ background: item.color }">{{ item.initial }}</span>
                <img v-if="item.icon" :key="item.icon" :src="item.icon" alt="" loading="lazy"
                  decoding="async" referrerpolicy="no-referrer" @load="showImage" @error="hideImage" />
              </span>
              <div class="bookmark-option-text">
                <span>{{ item.name }}</span>
                <small>{{ item.url }}</small>
              </div>
            </div>
          </template>
        </el-select-v2>
        <template v-else>
          <el-input v-model="linkUrl" aria-label="网址" placeholder="网址，如 https://example.com" @keyup.enter="save" />
          <el-input v-model="value" aria-label="显示名称" placeholder="显示名称，留空使用主机名" @keyup.enter="save" />
        </template>
      </div>
      <el-input v-else v-model="value" :maxlength="action === 'rename' ? undefined : 32"
        :placeholder="action === 'rename' ? '书签名称' : '专栏名称'" @keyup.enter="save" />
      <template #footer>
        <el-button @click="editing = false">取消</el-button>
        <el-button :type="deleting ? 'danger' : 'primary'" :loading="saving" :disabled="!canSave" @click="save">{{ deleting ? '删除' : action === 'add' ? '添加' : '确定' }}</el-button>
      </template>
    </el-dialog>
    <el-dialog v-model="showRemoved" title="本栏已移除" width="460px" align-center :close-on-click-modal="false" append-to-body>
      <div class="removed-list">
        <div v-for="item in removed" :key="item.id" class="removed-row">
          <div class="bookmark-option-text" :title="item.url || item.name">
            <span>{{ item.name }}</span><small v-if="item.url">{{ item.url }}</small>
          </div>
          <el-button link type="primary" :disabled="saving || loading" @click="arrange(item.id, 'restore')">恢复</el-button>
        </div>
      </div>
    </el-dialog>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Bottom, Collection, MoreFilled, Plus, Refresh, Search } from '@element-plus/icons-vue'
import { useTopbarReady } from '../composables/useTopbarReady'
import { columnLinks, navigationGroups } from '../utils/chrome-navigation'

const topbarReady = useTopbarReady()
const nav = ref(null)
const view = ref('sites'), days = ref(7), query = ref(''), visited = ref(new Set(['sites']))
const sites = computed(() => view.value === 'sites')
const layout = ref({}), columns = shallowRef([])
const column = computed(() => columns.value.find(c => c.id === view.value))
const loading = ref(false), error = ref(''), data = shallowRef({ ranked: [], folders: [] })
const menuId = ref(null), selected = ref({}), action = ref(''), value = ref(''), editing = ref(false), saving = ref(false)
const actionTitles = {
  rename: '重命名书签', move: '移动书签', delete: '删除书签',
  createColumn: '新建专栏', renameColumn: '重命名专栏', deleteColumn: '删除专栏', add: '添加链接',
}
const source = ref('bookmark'), linkUrl = ref(''), bookmarkIds = ref([]), showRemoved = ref(false)
const deleting = computed(() => ['delete', 'deleteColumn'].includes(action.value))
const canSave = computed(() => {
  if (action.value === 'add') return source.value === 'bookmark' ? bookmarkIds.value.length > 0 : !!linkUrl.value.trim()
  return deleting.value || !!value.value.trim()
})
const browser = ref('system')
const iconTasks = new Map(), highRes = ref({})
const colors = ['#476dcb', '#7365c6', '#20817f', '#b65b37', '#b55378']

function select(id) {
  if (id === view.value) return
  if (sites.value !== (id === 'sites') || column.value || columns.value.some(c => c.id === id)) query.value = ''
  visited.value.add(id)
  view.value = id
  nextTick(() => nav.value?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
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
  if (suppressClick) {
    suppressClick = false
    return
  }
  try { await window.gitReport.navigationOpen(url) }
  catch (e) { ElMessage.error(e.message) }
}

const draggingId = ref(null), dragTabId = ref(null), dragOverId = ref(null)
let dragSession = null, suppressClick = false, suppressTimer = null

function onEscape() {
  menuId.value = null
  if (dragSession) endCardDrag(false)
}

function clearDragListeners() {
  window.removeEventListener('pointermove', onCardDragMove)
  window.removeEventListener('pointerup', onCardDragEnd)
  window.removeEventListener('pointercancel', onCardDragCancel)
}

function startCardDrag(event, tab, itemId) {
  if (!tab.custom || query.value.trim() || loading.value || saving.value) return
  if (event.button !== 0 || dragSession) return
  const cardEl = event.currentTarget.closest('.nav-card')
  if (!cardEl) return
  menuId.value = null
  const session = {
    tab,
    itemId,
    cardEl,
    startX: event.clientX,
    startY: event.clientY,
    active: false,
    timer: setTimeout(() => {
      if (dragSession !== session) return
      session.active = true
      draggingId.value = itemId
      dragTabId.value = tab.id
      dragOverId.value = null
    }, 260),
  }
  dragSession = session
  window.addEventListener('pointermove', onCardDragMove)
  window.addEventListener('pointerup', onCardDragEnd)
  window.addEventListener('pointercancel', onCardDragCancel)
}

function onCardDragMove(event) {
  const session = dragSession
  if (!session) return
  const dx = event.clientX - session.startX
  const dy = event.clientY - session.startY
  if (!session.active) {
    if (Math.hypot(dx, dy) > 8) endCardDrag(false)
    return
  }
  event.preventDefault()
  session.cardEl.style.transform = `translate(${dx}px, ${dy}px) scale(1.03)`
  const over = document.elementFromPoint(event.clientX, event.clientY)?.closest('.nav-card[data-card-id]')
  const targetId = over?.dataset.cardId || null
  dragOverId.value = targetId && targetId !== session.itemId ? targetId : null
}

function onCardDragEnd() {
  endCardDrag(true)
}

function onCardDragCancel() {
  endCardDrag(false)
}

async function endCardDrag(commit) {
  const session = dragSession
  if (!session) return
  dragSession = null
  clearTimeout(session.timer)
  clearDragListeners()
  session.cardEl.style.transform = ''
  const targetId = dragOverId.value
  const wasActive = session.active
  draggingId.value = null
  dragTabId.value = null
  dragOverId.value = null
  if (!wasActive) return
  suppressClick = true
  clearTimeout(suppressTimer)
  suppressTimer = setTimeout(() => { suppressClick = false }, 50)
  if (!commit || !targetId || targetId === session.itemId) return
  const order = session.tab.listing.value.groups.flatMap(g => g.items.map(i => i.id))
  const from = order.indexOf(session.itemId)
  const to = order.indexOf(targetId)
  if (from < 0 || to < 0 || from === to) return
  order.splice(from, 1)
  order.splice(to, 0, session.itemId)
  saving.value = true
  try {
    const result = await window.gitReport.navigationUpdate({ view: session.tab.id, action: 'reorderColumn', value: order })
    columns.value = result.columns
    layout.value = result.layout
  } catch (e) { ElMessage.error(e.message || String(e)) }
  finally { saving.value = false }
}

onBeforeUnmount(() => {
  clearTimeout(suppressTimer)
  if (dragSession) endCardDrag(false)
})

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
    layout.value = result.layout
    columns.value = result.columns
    data.value = result
    if (!tabs.value.some(tab => tab.id === view.value)) select('sites')
  } catch { error.value = '读取 Chrome 数据失败，请检查默认配置和文件访问权限。' }
  finally { loading.value = false }
}
onMounted(refresh)

const bookmarks = computed(() => new Map(data.value.ranked.map(b => [b.id, b])))
const activeLinks = computed(() => columnLinks(column.value?.items || [], bookmarks.value))
const removed = computed(() => {
  const ids = layout.value[view.value]?.removed || []
  if (!ids.length) return []
  if (sites.value) return ids.map(id => ({ id, name: id }))
  const entries = column.value ? new Map(activeLinks.value.map(item => [item.id, item])) : bookmarks.value
  return ids.map(id => entries.get(id)).filter(Boolean)
})
function siteMeta(url, label) {
  const name = label || url || ''
  const origin = /^https?:\/\//i.test(url) && URL.canParse(url) ? new URL(url).origin + '/' : ''
  const icon = highRes.value[origin] || data.value.siteIcons?.[origin] || (origin ? origin + 'favicon.ico' : '')
  return {
    icon,
    initial: name.replace(/^www\./, '').slice(0, 1).toUpperCase(),
    color: colors[name.charCodeAt(0) % colors.length],
  }
}
function bookmarkMeta(id) {
  const item = bookmarks.value.get(id)
  const name = item?.name || item?.url || ''
  return { name, ...siteMeta(item?.url || '', name) }
}
const bookmarkOptions = computed(() => {
  const hidden = new Set(removed.value.map(item => item.id))
  const used = new Set(activeLinks.value.filter(item => !hidden.has(item.id) && URL.canParse(item.url)).map(item => new URL(item.url).href))
  const groups = new Map()
  for (const { id, url, name, folder } of data.value.ranked) {
    if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) continue
    const address = new URL(url)
    if (address.username || address.password || used.has(address.href)) continue
    const displayName = name || address.hostname
    const groupName = folder || '未分类'
    if (!groups.has(groupName)) groups.set(groupName, [])
    groups.get(groupName).push({ value: id, name: displayName, url, folder: groupName, label: [name, groupName, url].join(' · '), ...siteMeta(url, displayName) })
  }
  return [...groups.keys()].sort().map(label => ({ label, options: groups.get(label) }))
})

async function arrange(id, action) {
  if (saving.value || loading.value) return
  const scope = view.value
  saving.value = true
  try {
    const result = await window.gitReport.navigationUpdate({ view: scope, id, action })
    layout.value[scope] = result.layout[scope]
    if (!removed.value.length) showRemoved.value = false
    // 仅站点移除或恢复会改变前 20 名的入榜范围，其余操作直接更新当前列表。
    if (scope === 'sites' && (action === 'remove' || action === 'restore')) await refresh()
  } catch (e) { ElMessage.error(e.message || String(e)) }
  finally { saving.value = false }
}

function edit(type, item = {}) {
  if (saving.value || loading.value) return
  selected.value = item
  action.value = type
  value.value = type === 'rename' || type === 'renameColumn' ? item.name : ''
  if (type === 'add') {
    bookmarkIds.value = []
    linkUrl.value = ''
    source.value = bookmarkOptions.value.length ? 'bookmark' : 'manual'
  }
  editing.value = true
}

async function save() {
  if (saving.value || !canSave.value) return
  saving.value = true
  try {
    const change = { action: action.value, value: value.value.trim() }
    if (['rename', 'move', 'delete'].includes(action.value)) change.id = selected.value.id
    else if (action.value !== 'createColumn') change.view = view.value
    if (action.value === 'add') {
      const fromBookmarks = source.value === 'bookmark'
      change.action = fromBookmarks ? 'addBookmarks' : 'addLink'
      change.value = fromBookmarks ? [...bookmarkIds.value] : { name: value.value.trim(), url: linkUrl.value.trim() }
    }
    const result = await window.gitReport.navigationUpdate(change)
    editing.value = false
    if (change.id) {
      await refresh()
      return
    }
    columns.value = result.columns
    layout.value = result.layout
    if (action.value === 'createColumn') select(columns.value.at(-1).id)
    if (action.value === 'deleteColumn') {
      visited.value.delete(change.view)
      select(columns.value.at(-1)?.id || 'sites')
    }
    if (action.value === 'add') query.value = ''
  } catch (e) { ElMessage.error(e.message || String(e)) }
  finally { saving.value = false }
}

const totals = computed(() => {
  const hidden = new Set(layout.value[view.value]?.removed)
  const rows = data.value.ranked.filter(b => !hidden.has(b.id) && (view.value !== 'yesterday' || b.yesterdayVisits))
  const counts = new Map(rows.map(b => [b.url, b.totalVisits || 0]))
  return { count: rows.length, today: rows.filter(b => b.todayVisits > 0).length, visits: [...counts.values()].reduce((a,b) => a + b, 0) }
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


function card(b, mode, index, bottom) {
  const site = mode === 'sites', yesterday = mode === 'yesterday'
  const name = b.name || b.hostname || b.url
  const count = (site ? b.visits : yesterday ? b.yesterdayVisits : b.todayVisits) || 0
  return {
    id: site ? b.hostname : b.id, name, url: b.url, folder: b.folder, ...siteMeta(b.url, name), bottom,
    tag: site ? '第 ' + (index + 1) + ' 名' : b.folder?.replace(/^(书签栏|移动设备书签)\//, '') || '手动添加',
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

function createTab(mode, label, links) {
  const matches = computed(() => {
    const rows = links ? columnLinks(links, bookmarks.value) : mode === 'sites' ? siteList.value : data.value.ranked
    return navigationGroups(mode, rows, layout.value[mode], query.value)
  })
  const listing = computed(() => {
    let left = limits.value[mode] || batch
    const groups = []
    for (const { title, rows } of matches.value) {
      if (!left) return { groups, more: true }
      const items = rows.slice(0, left).map(({ b, index, position }) => card(b, mode, index, position > 0))
      groups.push({ title, items, count: rows.length })
      if (items.length < rows.length) return { groups, more: true }
      left -= items.length
    }
    return { groups, more: false }
  })
  const empty = links ? '点击「添加链接」选择书签或手动输入网址'
    : mode === 'sites' ? '该时段暂无访问记录' : mode === 'yesterday' ? '昨日没有访问过的书签' : '暂无书签'
  return { id: mode, label, custom: !!links, listing, empty }
}
const standardTabs = [
  createTab('sites', '常访站点'), createTab('rank', '书签排行'),
  createTab('group', '分组视图'), createTab('yesterday', '昨日排行'),
]
const tabs = computed(() => [...standardTabs, ...columns.value.map(c => createTab(c.id, c.name, c.items))])
</script>
<style scoped>
.quick-nav { display:flex; flex-direction:column; height:100%; min-height:0; padding:0 var(--page-gutter); color:var(--brand-text); }
.quick-search { width:218px; }
.browser-choice { width:172px; }
.toolbar, nav, nav button, .create-column, .column-actions, .periods, .numbers, .tags, .bottom, .card-top, .removed-row { display:flex; align-items:center; }
.toolbar { flex:none; height:54px; gap:14px; border-bottom:1px solid var(--line); margin-bottom:16px; white-space:nowrap; }
.quick-nav :where(button:not(.el-button)) { font:inherit; color:inherit; background:none; border:0; cursor:pointer; }
nav { height:100%; min-width:0; gap:20px; overflow-x:auto; scrollbar-width:thin; }
.quick-nav nav button { flex:none; height:100%; gap:5px; padding:0; color:var(--ink-soft); border-bottom:2px solid transparent; font-size:13px; }
nav button span { max-width:144px; overflow:hidden; text-overflow:ellipsis; }
.quick-nav nav button[aria-pressed=true] { color:var(--accent-strong); border-color:var(--accent-strong); font-weight:600; }
.quick-nav .create-column, .quick-nav .removed { flex:none; gap:4px; color:var(--accent-strong); padding:5px 8px; border-radius:6px; }
.quick-nav .create-column { margin-right:auto; }
.quick-nav .removed { font-size:12px; color:var(--ink-soft); }
.quick-nav .create-column:hover, .quick-nav .removed:hover { background:var(--accent-soft); }
.column-actions { gap:6px; }
.periods { flex:none; background:var(--surface-subtle); padding:3px; border-radius:8px; }
.periods button { font-size:12px; border-radius:6px; height:28px; width:54px; color:var(--ink-soft); }
.periods button[aria-pressed=true] { background:var(--surface); color:var(--accent-strong); box-shadow:0 1px 4px #16254417; font-weight:600; }
.summary, small, .empty { color:var(--text-muted); font-size:12px; }
.listing { flex:1; min-height:0; overflow:auto; scrollbar-gutter:stable; padding:2px 6px 24px 1px; }
.load-more { height:1px; }
.empty { padding:64px 0; text-align:center; }
h2 { font-size:15px; margin:16px 0 12px; }
h2 small { margin-left:6px; }
.cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(275px,1fr)); gap:14px; }
.nav-card { position:relative; min-width:0; border-radius:14px; border:1px solid var(--line); background:var(--surface); content-visibility:auto; contain-intrinsic-height:auto 200px; }
.nav-card:hover,.nav-card:focus-within { border-color:var(--accent-strong); box-shadow:0 3px 12px #1625440d; }
.nav-card.expanded { content-visibility:visible; z-index:2; }
.nav-card.dragging { content-visibility:visible; z-index:20; pointer-events:none; border-color:var(--accent-strong); box-shadow:0 12px 28px #1625442b; opacity:.96; will-change:transform; }
.nav-card.drag-over { border:2px dashed var(--accent-strong); background:var(--accent-soft); }
.quick-nav.is-dragging { user-select:none; cursor:grabbing; }
.nav-card .open-card { display:flex; flex-direction:column; text-align:left; padding:20px 17px; gap:12px; width:100%; height:200px; border-radius:inherit; }
.card-top { width:100%; gap:13px; padding-right:12px; box-sizing:border-box; }
.icon-box { flex:none; position:relative; width:64px; height:64px; border-radius:13px; background:#edf1f8; overflow:hidden; display:grid; place-items:center; }
.initial { display:grid; place-items:center; position:absolute; inset:0; color:white; font-weight:700; font-size:24px; }
.icon-box img { width:48px; height:48px; object-fit:contain; opacity:0; }
.icon-box img.ready { opacity:1; }
.icon-box:has(.ready) .initial { display:none; }
strong { font-size:15px; line-height:1.45; overflow-wrap:anywhere; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.tag { align-self:flex-start; font-size:12px; line-height:24px; padding:0 10px; max-width:100%; box-sizing:border-box; background:var(--accent-soft); border-radius:12px; color:var(--accent-strong); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.tags { max-width:100%; gap:8px; }
.bottom { flex:none; gap:3px; font-size:12px; color:var(--text-muted); }
.address { margin-top:auto; font-size:12px; color:var(--ink-soft); overflow-wrap:anywhere; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.numbers { justify-content:space-between; font-size:12px; line-height:20px; color:var(--ink-soft); width:100%; margin-top:auto; font-variant-numeric:tabular-nums; }
.numbers b { color:var(--accent-strong); font-weight:600; }
.heat { height:4px; background:var(--surface-subtle); width:100%; border-radius:4px; }
.heat span { display:block; height:100%; background:linear-gradient(90deg,#18b696,#e8b844,#ec825a); border-radius:inherit; }
.nav-card .more { position:absolute; right:6px; top:6px; color:var(--text-muted); width:28px; height:28px; border-radius:6px; }
.more:hover,.actions button:hover { background:var(--surface-subtle); }
.actions { position:absolute; top:34px; right:9px; padding:5px; border-radius:8px; border:1px solid var(--line); background:var(--surface); box-shadow:0 6px 18px #15244420; }
.actions button { display:block; border-radius:5px; height:30px; padding:0 12px; width:100%; text-align:left; font-size:13px; }
.actions .divider { border-top:1px solid var(--line); border-radius:0; }
.actions .danger { color:var(--danger); }
.link-form { display:grid; grid-template-columns:minmax(0,1fr); gap:14px; }
.icon-box.sm { width:28px; height:28px; border-radius:7px; }
.icon-box.sm .initial { font-size:13px; }
.icon-box.sm img { width:20px; height:20px; }
.icon-box.xs { width:14px; height:14px; border-radius:3px; }
.icon-box.xs .initial { font-size:9px; }
.icon-box.xs img { width:14px; height:14px; }
.bookmark-tag { display:inline-flex; align-items:center; gap:5px; max-width:100%; min-width:0; vertical-align:middle; }
.bookmark-tag-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.bookmark-option { display:flex; align-items:center; gap:10px; min-width:0; height:100%; }
.bookmark-option-text { display:flex; flex-direction:column; justify-content:center; flex:1; min-width:0; line-height:20px; }
.bookmark-option-text > * { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.removed-list { max-height:50vh; overflow:auto; }
.removed-row { justify-content:space-between; gap:16px; padding:10px 0; border-bottom:1px solid var(--line); }
</style>
<style>
.bookmark-select-popper .el-select-group__title {
  color: var(--accent-strong);
  background: var(--surface-subtle);
  font-size: 12px;
  font-weight: 600;
  padding: 0 16px;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
