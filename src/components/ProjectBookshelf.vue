<template>
  <section aria-labelledby="bookshelf-title">
    <header class="shelf-heading">
      <h2 id="bookshelf-title">项目书架</h2>
      <div class="shelf-count">
        <template v-if="pageCount > 1">
          <button type="button" aria-label="上一组项目" :disabled="page === 0" @click="page--"><el-icon><ArrowLeft /></el-icon></button>
          <span>{{ page * pageSize + 1 }}–{{ Math.min((page + 1) * pageSize, projects.length) }} / {{ projects.length }} 个项目</span>
          <button type="button" aria-label="下一组项目" :disabled="page + 1 >= pageCount" @click="page++"><el-icon><ArrowRight /></el-icon></button>
        </template>
        <span v-else>{{ projects.length }} 个项目</span>
      </div>
    </header>

    <div v-if="projects.length" ref="shelf" class="shelf" role="group" aria-label="项目封面">
      <button v-for="book in books" :key="book.project.id" type="button" class="book"
        :aria-label="book.name" :aria-pressed="book.project.id === currentId"
        :title="[book.project.name, book.project.description].filter(Boolean).join(' · ')"
        aria-controls="shelf-project" @click="selectProject(book.project.id)" @keydown="onBookKey($event, book.project.id)">
        <span :class="['cover', book.style, { automatic: book.tint }]" :style="book.tint && { '--tint': book.tint }" aria-hidden="true">
          <img :src="book.image" alt="" draggable="false" />
          <span class="cover-title"><span v-for="(line, index) in book.lines" :key="index">{{ line }}</span></span>
        </span>
        <span class="caption" aria-hidden="true">
          <span class="description">{{ book.project.description || book.project.name }}</span>
          <span class="choice">
            <el-icon><Check v-if="book.project.id === currentId" /><Switch v-else /></el-icon>
            {{ book.project.id === currentId ? '当前项目' : '切换' }}
          </span>
        </span>
      </button>
    </div>
  </section>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { useProjects } from '../composables/useProjects'
import assembly from '../assets/bookshelf/assembly.svg'
import documents from '../assets/bookshelf/documents.svg'
import aperture from '../assets/bookshelf/aperture.svg'
import paperRoll from '../assets/bookshelf/paper-roll.svg'
import folder from '../assets/bookshelf/folder.svg'

const props = defineProps({
  projects: { type: Array, required: true },
  currentId: { type: String, default: '' },
})
const { selectProject } = useProjects()
const pageSize = 4
const page = ref(0)
const shelf = ref(null)
const pageCount = computed(() => Math.ceil(props.projects.length / pageSize))
const selectedIndex = computed(() => props.projects.findIndex(project => project.id === props.currentId))

watch(selectedIndex, index => {
  if (index >= 0) page.value = Math.floor(index / pageSize)
}, { immediate: true })
watch(pageCount, count => { page.value = Math.min(page.value, Math.max(0, count - 1)) })

// 项目 ID 由本机生成。具名封面按名称识别，其余项目的纸色由稳定 ID 决定。
const covers = new Map([
  ['plminsight', { style: 'assembly', image: assembly }],
  ['shopmetrics', { style: 'documents', image: documents, split: 4 }],
  ['secwatch', { style: 'aperture', image: aperture, split: 3 }],
  ['printermanager', { style: 'paper-roll', image: paperRoll, split: 7 }],
])
const automaticCovers = [...covers.values(), { style: 'folder', image: folder }]
const books = computed(() => props.projects.slice(page.value * pageSize, (page.value + 1) * pageSize).map(project => {
  const name = String(project.name || '').trim() || '未命名项目'
  const cover = covers.get(name.toLowerCase())
  if (cover) {
    const lines = cover.split ? [name.slice(0, cover.split), name.slice(cover.split)] : [name]
    return { project, name, ...cover, lines }
  }
  let hash = 2166136261
  for (const char of String(project.id || name)) hash = Math.imul(hash ^ char.codePointAt(0), 16777619)
  hash = (hash ^ (hash >>> 16)) >>> 0
  const design = automaticCovers[hash % automaticCovers.length]
  return { project, name, ...design, lines: [name], tint: ((hash >>> 12) % 91 - 45) + 'deg' }
}))

async function onBookKey(event, id) {
  const index = props.projects.findIndex(project => project.id === id)
  const columns = getComputedStyle(shelf.value).gridTemplateColumns.split(' ').length
  const targets = {
    ArrowLeft: index - 1, ArrowRight: index + 1,
    ArrowUp: index - columns, ArrowDown: index + columns,
    Home: 0, End: props.projects.length - 1,
  }
  if (!Object.hasOwn(targets, event.key)) return
  event.preventDefault()
  const next = Math.min(props.projects.length - 1, Math.max(0, targets[event.key]))
  selectProject(props.projects[next].id)
  page.value = Math.floor(next / pageSize)
  await nextTick()
  shelf.value?.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true })
}
</script>

<style scoped>
.shelf-heading, .shelf-count, .caption, .choice { display: flex; align-items: center; }
.shelf-heading { justify-content: space-between; gap: 12px; margin-bottom: 18px; }
.shelf-heading h2 { margin: 0; font-size: clamp(27px, 3.25cqi, 43px); line-height: 1.18; letter-spacing: -.055em; }
.shelf-count { gap: 6px; font-size: 12px; color: var(--book-muted); white-space: nowrap; }
.shelf-count button { display: grid; place-items: center; width: 32px; height: 32px; border: 1px solid var(--book-line); border-radius: 3px; background: transparent; color: var(--book-ink); cursor: pointer; }
.shelf-count button:disabled { opacity: .4; cursor: default; }
.shelf { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px clamp(10px, 1.65cqi, 26px); }
.book { display: flex; flex-direction: column; align-items: stretch; gap: 8px; min-width: 0; margin: 0; padding: 0; border: 0; background: none; color: inherit; text-align: left; font: inherit; cursor: pointer; }
.cover { container-type: inline-size; position: relative; isolation: isolate; display: block; width: 100%; aspect-ratio: 240 / 266; overflow: hidden; background: var(--stock); color: var(--print); border: 1px solid color-mix(in srgb, var(--print) 29%, var(--stock)); border-radius: 1px 2px 1px 1px; box-shadow: 1px 2px 0 #8c8e7b80, 2px 4px 4px #373c2119; transform-origin: 8% 97%; transition: transform .18s ease, box-shadow .18s ease; }
.cover::before { content: ''; position: absolute; inset: 0 auto 0 0; width: 3.8%; z-index: 2; background: color-mix(in srgb, var(--print) 9%, transparent); border-right: 1px solid color-mix(in srgb, var(--print) 24%, transparent); }
.cover::after { content: ''; position: absolute; inset: 0; opacity: .1; pointer-events: none; mix-blend-mode: multiply; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='115' height='115'%3E%3Cfilter id='g'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.83' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Cpath fill='%23545146' filter='url(%23g)' d='M0 0h115v115H0z'/%3E%3C/svg%3E"); }
.cover img { display: block; position: absolute; inset: 0; width: 100%; height: 100%; }
.cover-title { position: absolute; display: block; top: 7.4%; left: 8.3%; max-width: 89%; font: 750 17.2cqi/.9 Inter, Arial, sans-serif; letter-spacing: -.083em; }
.assembly { --stock: #d4ed76; --print: #203d30; }
.documents { --stock: #ef765b; --print: #4b1521; }
.aperture { --stock: #39377a; --print: #e7e5ff; }
.paper-roll { --stock: #f1dcb1; --print: #263f8c; }
.folder { --stock: #b6ded7; --print: #244c55; }
.documents .cover-title { top: 6.2%; font: italic 400 22.2cqi/.745 Baskervville, Georgia, "Times New Roman", serif; letter-spacing: -.075em; }
.documents .cover-title span, .paper-roll .cover-title span { display: block; }
.aperture .cover-title { font: 600 16.6cqi/.9 Bahnschrift, Arial, sans-serif; letter-spacing: -.067em; }
.aperture .cover-title span + span { font-weight: 350; }
.paper-roll .cover-title { top: auto; bottom: 8.5%; font-size: 19.9cqi; line-height: .795; font-weight: 850; }
.cover.automatic { filter: hue-rotate(var(--tint)); }
.automatic .cover-title { max-width: 85%; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; font: 700 13cqi/1.04 var(--el-font-family); letter-spacing: -.045em; }
.caption { justify-content: space-between; gap: 5px; min-height: 29px; padding-bottom: 5px; border-bottom: 1px solid var(--book-line); }
.description { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; }
.choice { flex: none; gap: 4px; min-height: 22px; padding: 1px 6px; font-size: 12px; color: var(--book-muted); }
.book[aria-pressed=true] .caption { border-bottom: 3px solid var(--book-ink); padding-bottom: 3px; }
.book[aria-pressed=true] .choice { background: var(--book-ink); color: var(--book-paper); border-radius: 2px; }
@media (hover: hover) {
  .book:hover .cover { transform: translateY(-3px) rotate(-.4deg); box-shadow: 2px 5px 6px #373c2133; }
}
@container bookshelf (max-width: 700px) {
  .shelf { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 15px 12px; }
  .shelf-heading { margin-bottom: 14px; }
}
@media (prefers-reduced-motion: reduce) {
  .cover { transition: none; }
  .book:hover .cover { transform: none; }
}
</style>
