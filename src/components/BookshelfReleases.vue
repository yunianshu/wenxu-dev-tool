<template>
  <section class="release-page" aria-labelledby="shelf-releases-title">
    <header class="releases-heading">
      <h3 id="shelf-releases-title">最近发布</h3>
      <span class="release-day">本机部署记录{{ singleDay ? ' · ' + singleDay : '' }}</span>
      <button type="button" class="book-link" @click="showHistory">全部发布 <el-icon><ArrowRight /></el-icon></button>
    </header>
    <p v-if="emptyText" class="release-empty" role="status"><el-icon><Document /></el-icon>{{ emptyText }}</p>
    <ul v-else class="recent-releases">
      <li v-for="(row, index) in recent" :key="row.id">
        <span v-if="!singleDay && day(row) !== day(recent[index - 1])" class="release-day">{{ day(row) }}</span>
        <button type="button" class="release" @click="showRecord(row)">
          <span class="clock">{{ fmtTime(row.startedAt).split(' ')[1] || '—' }}</span>
          <strong>{{ row.version || '未标记版本' }}<small v-if="row.gitHead" class="commit-id">{{ String(row.gitHead).slice(0, 8) }}</small></strong>
          <span class="environment">{{ row.targetName || '环境未标明' }}<small v-if="row.type && row.type !== 'deploy'">{{ releaseTypes[row.type] || row.type }}</small></span>
          <span>
            <span class="result" :data-status="row.status">{{ statusText(row.status) }}</span>
            <small v-if="row.gitTagError" class="anomaly">标签异常</small>
            <small v-else-if="evidence.differentHeads(row)" class="anomaly">同版不同提交</small>
            <small v-else-if="evidence.ambiguous(row)" class="anomaly">实例待核实</small>
          </span>
          <el-icon><ArrowRight /></el-icon>
        </button>
      </li>
    </ul>

    <el-dialog v-model="dialog" :title="selected ? '发布详情' : '全部发布'" modal-class="bookshelf-overlay" width="min(640px, 92vw)">
      <p class="dialog-project">{{ project.name }}</p>
      <el-descriptions v-if="selected" :column="1" border>
        <el-descriptions-item label="版本">{{ selected.version || '未标记版本' }}</el-descriptions-item>
        <el-descriptions-item label="环境">{{ selected.targetName || '环境未标明' }}</el-descriptions-item>
        <el-descriptions-item label="操作">{{ releaseTypes[selected.type] || '发布' }}</el-descriptions-item>
        <el-descriptions-item label="发布时间">{{ fmtTime(selected.startedAt) }}</el-descriptions-item>
        <el-descriptions-item label="结果">{{ statusText(selected.status) }}</el-descriptions-item>
        <el-descriptions-item v-if="selected.gitHead" label="提交">{{ String(selected.gitHead).slice(0, 12) }}</el-descriptions-item>
        <el-descriptions-item v-if="selected.releaseId" label="发布实例">{{ selected.releaseId }}</el-descriptions-item>
        <el-descriptions-item v-if="selected.gitTagError || selected.gitTag" label="Git 标签">
          <span v-if="selected.gitTagError" class="release-warning">自动打标签失败</span>
          <span v-else>{{ selected.gitTag }}</span>
        </el-descriptions-item>
        <el-descriptions-item v-if="evidence.differentHeads(selected) || evidence.ambiguous(selected)" label="待核实">
          {{ evidence.differentHeads(selected) ? '同一环境的同一版本包含不同提交。' : '同一版本目录对应多次发布。' }}请核实实际运行的构建。
        </el-descriptions-item>
        <el-descriptions-item v-if="selected.message" label="说明">{{ selected.message }}</el-descriptions-item>
      </el-descriptions>
      <p v-else-if="emptyText" role="status">{{ emptyText }}</p>
      <el-table v-else :data="rows" row-key="id" max-height="45vh" size="small" :scrollbar-tabindex="0" aria-label="当前项目全部发布">
        <el-table-column label="时间" min-width="145"><template #default="{ row }">{{ fmtTime(row.startedAt) }}</template></el-table-column>
        <el-table-column label="版本" min-width="90"><template #default="{ row }"><el-button link type="primary" @click="showRecord(row)">{{ row.version || '未标记版本' }}</el-button></template></el-table-column>
        <el-table-column label="环境" min-width="100"><template #default="{ row }">{{ row.targetName || '环境未标明' }}</template></el-table-column>
        <el-table-column label="结果" width="94"><template #default="{ row }">{{ statusText(row.status) }}<small v-if="row.gitTagError" class="anomaly">标签异常</small></template></el-table-column>
      </el-table>
      <template #footer>
        <span v-if="missingTarget" class="release-warning">记录未关联有效环境，请先核对部署设置。</span>
        <el-button v-if="selected" text @click="showHistory">全部发布</el-button>
        <el-button type="primary" :disabled="missingTarget" @click="$emit('deploy', selected?.targetId)">前往部署</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { fmtTime } from './deploy/deploy-form'
import { analyzeReleases, releaseTypes, releaseStatuses } from '../utils/release-evidence'

const props = defineProps({
  project: { type: Object, required: true },
  history: { type: Array, required: true },
  loading: Boolean,
  error: String,
})
defineEmits(['deploy'])
const dialog = ref(false)
const selectedId = ref(null)
const rows = computed(() => props.history
  .filter(row => row.projectId === props.project.id)
  .sort((a, b) => new Date(b.startedAt || 0) - new Date(a.startedAt || 0)))
const recent = computed(() => rows.value.slice(0, 4))
const selected = computed(() => rows.value.find(row => row.id === selectedId.value))
const missingTarget = computed(() => !!selectedId.value && (!selected.value?.targetId
  || !props.project.targets?.some(target => target.id === selected.value.targetId)))
const evidence = computed(() => analyzeReleases(rows.value))
const emptyText = computed(() => {
  if (props.loading) return '正在读取发布记录…'
  if (props.error) return '发布记录暂不可用'
  return rows.value.length ? '' : '暂无发布记录'
})
const statusText = status => releaseStatuses[status] || '未知状态'
const dayFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
function day(row) {
  if (!row) return ''
  if (!row.startedAt) return '日期未知'
  const date = new Date(row.startedAt)
  return Number.isNaN(date.getTime()) ? '日期未知' : dayFormat.format(date)
}
const singleDay = computed(() => {
  const first = day(recent.value[0])
  return recent.value.every(row => day(row) === first) ? first : ''
})
function showRecord(row) {
  selectedId.value = row.id
  dialog.value = true
}
function showHistory() {
  selectedId.value = null
  dialog.value = true
}
</script>

<style scoped>
.release-page { min-width: 0; border-left: 1px solid var(--book-line); padding: 14px 0 0 clamp(17px, 2.65cqi, 38px); }
.releases-heading { display: flex; align-items: baseline; gap: 6px 13px; flex-wrap: wrap; min-height: 44px; }
.releases-heading h3 { margin: 0; font-size: 20px; font-weight: 750; letter-spacing: -.045em; }
.releases-heading button { margin-left: auto; }
.release-day, .clock { color: var(--book-muted); font-size: 12px; }
.recent-releases { padding: 0; margin: 0; list-style: none; border-top: 1px solid var(--book-line); }
.recent-releases li > .release-day { display: block; padding-top: 8px; }
.release { display: grid; grid-template-columns: 48px minmax(55px, .85fr) minmax(65px, 1.1fr) minmax(48px, .62fr) 12px; align-items: center; gap: 8px; min-height: 44px; width: 100%; padding: 4px 1px; background: transparent; border: 0; border-bottom: 1px solid var(--book-line-soft); text-align: left; font: inherit; color: inherit; cursor: pointer; }
.release:hover { background: var(--book-hover); }
.clock { font-family: var(--brand-mono); font-variant-numeric: tabular-nums; }
.release strong, .environment { min-width: 0; overflow-wrap: anywhere; }
.release strong { font-size: 15px; }
.release small, .anomaly { display: block; font-size: 11px; font-weight: 400; }
.commit-id { color: var(--book-muted); font-family: var(--brand-mono); }
.anomaly { color: var(--warning); }
.environment { color: var(--book-muted); font-size: 13px; }
.release > .el-icon { color: var(--book-muted); font-size: 12px; }
.result { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; white-space: nowrap; }
.result::before { content: ''; width: 7px; height: 7px; flex: none; border-radius: 50%; background: currentColor; }
.result[data-status=success] { color: var(--book-success); }
.result[data-status=failed] { color: var(--danger); }
.result[data-status=failed]::before { border-radius: 0; transform: rotate(45deg); }
.result[data-status=running] { color: var(--accent-strong); }
.result[data-status=rolled_back] { color: var(--warning); }
.release-empty { margin: 0; display: flex; align-items: center; gap: 12px; min-height: 95px; border-block: 1px solid var(--book-line); color: var(--book-muted); }
.release-empty .el-icon { font-size: 24px; }
.dialog-project { margin: 0 0 12px; color: var(--brand-text); font-weight: 600; overflow-wrap: anywhere; }
.release-warning { color: var(--warning); font-size: 13px; margin-right: 8px; }
@container bookshelf (max-width: 700px) {
  .release-page { padding: 8px 0 0; border-left: 0; border-top: 1px solid var(--book-line); }
  .release { grid-template-columns: 40px minmax(45px,.85fr) minmax(56px,1.1fr) 47px 10px; gap: 5px; }
}
</style>
