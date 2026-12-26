<template>
  <section class="release-page" aria-labelledby="project-releases-title">
    <header class="releases-heading">
      <h3 id="project-releases-title">最近发布</h3>
      <el-button v-if="rows.length" text @click="showHistory">全部发布</el-button>
      <el-button text type="primary" @click="$emit('deploy')">前往部署<el-icon><TopRight /></el-icon></el-button>
    </header>
    <p v-if="emptyText" class="release-empty" role="status">{{ emptyText }}</p>
    <template v-else>
      <div class="release-grid release-labels" aria-hidden="true">
        <span>版本</span><span>发布时间</span><span>环境</span><span>状态</span>
      </div>
      <button v-for="row in recent" :key="row.id" type="button" class="release-grid release" @click="showRecord(row)">
        <strong>{{ row.version || '未标记版本' }}<small v-if="row.gitHead">{{ String(row.gitHead).slice(0, 8) }}</small></strong>
        <span class="clock">{{ fmtTime(row.startedAt) || '—' }}</span>
        <span>{{ row.targetName || '环境未标明' }}<small v-if="row.type && row.type !== 'deploy'">{{ releaseTypes[row.type] || row.type }}</small></span>
        <span>
          <span class="result" :data-status="row.status">{{ statusText(row.status) }}</span>
          <small v-if="row.gitTagError" class="anomaly">标签异常</small>
          <small v-else-if="evidence.differentHeads(row)" class="anomaly">同版不同提交</small>
          <small v-else-if="evidence.ambiguous(row)" class="anomaly">实例待核实</small>
        </span>
      </button>
    </template>

    <el-dialog v-model="dialog" :title="selected ? '发布详情' : '全部发布'" append-to-body width="min(640px, 92vw)">
      <p class="dialog-project">{{ project.name }}</p>
      <el-descriptions v-if="selected" :column="1">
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
        <el-button v-if="selectedId" type="primary" :disabled="missingTarget" @click="$emit('deploy', selected?.targetId)">前往部署</el-button>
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
.release-page { margin-top: 20px; }
.releases-heading { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; }
.releases-heading h3 { margin: 0 auto 0 0; font-size: 16px; font-weight: 650; }
.releases-heading .el-button { margin: 0; padding-inline: 4px; }
.release-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(145px, 1.2fr) minmax(0, 1fr) minmax(80px, .7fr); align-items: center; gap: 12px; }
.release-grid > :last-child { text-align: right; }
.release-labels { height: 32px; font-size: 12px; color: var(--text-muted); }
.release { min-height: 48px; width: 100%; padding: 6px 0; background: transparent; border: 0; text-align: left; font: inherit; color: inherit; cursor: pointer; }
.release:hover { background: var(--brand-bg); }
.release > * { min-width: 0; overflow-wrap: anywhere; }
.clock { color: var(--text-muted); font-size: 13px; }
.release small, .anomaly { display: block; font-size: 12px; font-weight: 400; }
.release small { color: var(--text-muted); }
.release .anomaly, .anomaly { color: var(--warning); }
.result { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; white-space: nowrap; }
.result::before { content: ''; width: 7px; height: 7px; flex: none; border-radius: 50%; background: currentColor; }
.result[data-status=success] { color: var(--accent-strong); }
.result[data-status=failed] { color: var(--danger); }
.result[data-status=failed]::before { border-radius: 0; transform: rotate(45deg); }
.result[data-status=running] { color: var(--accent-strong); }
.result[data-status=rolled_back] { color: var(--warning); }
.release-empty { margin: 0; padding-block: 16px; color: var(--text-muted); }
.dialog-project { margin: 0 0 12px; color: var(--brand-text); font-weight: 600; overflow-wrap: anywhere; }
.release-warning { color: var(--warning); font-size: 13px; margin-right: 8px; }
</style>
