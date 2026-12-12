<template>
  <el-dialog v-model="open" title="写复盘" modal-class="bookshelf-overlay" class="review-dialog"
    width="min(940px, 94vw)" align-center :close-on-click-modal="false"
    :show-close="!review.saving" :close-on-press-escape="!review.saving" @closed="$emit('closed')">
    <template #header="{ titleId, titleClass }">
      <div class="review-heading">
        <span :id="titleId" :class="titleClass">写复盘</span>
        <span class="review-project" :title="project.name">{{ project.name }}</span>
      </div>
    </template>
    <div class="review-layout">
      <section class="review-proof" aria-label="工作证据">
        <div class="review-heading">
          <h3>工作证据</h3>
          <span class="selection-count" role="status">已选 {{ draft.evidence.length }} 条</span>
        </div>
        <p class="hint">勾选与本次复盘有关的记录，保存时附上出处。</p>
        <div class="proof-sources" role="group" aria-label="证据来源">
          <button v-for="(label, kind) in reviewSources" :key="kind" type="button" :aria-pressed="source === kind"
            @click="source = kind">{{ label }}<i v-if="draft.evidence.some(row => row.kind === kind)" /></button>
        </div>
        <el-input v-if="available.length > 6" v-model="query" clearable :prefix-icon="Search" placeholder="筛选当前来源" aria-label="筛选当前来源" />
        <div :key="source" class="proof-list">
          <p v-if="sourceHint" class="source-hint" role="status">{{ sourceHint }}</p>
          <p v-if="!visible.length && !sourceHint" class="proof-empty">{{ query.trim() ? '没有匹配的记录' : emptyText[source] }}</p>
          <label v-for="row in visible" :key="row.key" class="proof-row" :class="{ chosen: selected.has(row.key) }">
            <input type="checkbox" :disabled="review.saving" :checked="selected.has(row.key)" @change="toggle(row)" />
            <span class="proof-copy">
              <strong>{{ row.title }}</strong>
              <span>{{ row.detail }}</span>
              <span v-if="row.warning" class="proof-warning">{{ row.warning }}</span>
              <span v-if="row.summary" class="proof-summary">{{ row.summary }}</span>
              <small>{{ row.ref }}</small>
            </span>
          </label>
        </div>
      </section>
      <section class="review-form" aria-label="复盘内容">
        <label for="shelf-review">结果与经验</label>
        <el-input id="shelf-review" v-model="draft.text" type="textarea" :rows="4" :disabled="review.saving"
          placeholder="解决了什么问题？实际结果如何？写一句也可以。" />
        <label for="review-feedback">后续反馈与出处 <span class="optional">选填 · 人工核对</span></label>
        <el-input id="review-feedback" v-model="draft.feedback" type="textarea" :rows="2" :disabled="review.saving"
          placeholder="例如简报编号和行号、转待办后 72 小时内的进展或阻塞。证据不足可写待核实。" />
        <h3>下一步决定 <span class="optional">选填</span></h3>
        <div class="review-decisions" role="group" aria-label="下一步决定">
          <button v-for="item in reviewDecisions" :key="item" type="button" :disabled="review.saving"
            :aria-pressed="draft.decision === item" @click="draft.decision = draft.decision === item ? '' : item">{{ item }}</button>
        </div>
        <label for="review-check">验证方式 <span class="optional">选填</span></label>
        <el-input id="review-check" v-model="draft.check" type="textarea" :rows="2" :disabled="review.saving"
          placeholder="用什么证据判断是否有效？" />
        <div class="review-date">
          <label for="review-date">复查日期</label>
          <el-date-picker id="review-date" type="date" :model-value="draft.date" :disabled="review.saving"
            placeholder="选填" value-format="YYYY-MM-DD" @update:model-value="draft.date = $event || ''" />
        </div>
        <p v-if="review.error || saveError" role="alert" class="proof-warning">{{ saveError || review.error }}</p>
      </section>
    </div>
    <template #footer>
      <div class="review-actions">
        <el-button text :disabled="review.saving" @click="$emit('records')">查看项目记录</el-button>
        <span v-if="review.hasDraft && !review.error" class="hint">草稿已暂存到本机</span>
        <el-button type="primary" :loading="review.saving" :disabled="!draft.text.trim()" @click="saveReview">保存复盘</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { Search } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'
import { useKnowledge } from '../composables/useKnowledge'
import { reposForProject } from '../utils/project-context'
import { reviewSources, reviewDecisions, releaseEvidence, commitEvidence, fillEvidence, recordEvidence } from '../utils/work-review'

const props = defineProps({
  project: { type: Object, required: true },
  history: { type: Array, required: true },
  loading: Boolean,
  historyError: String,
})
defineEmits(['closed', 'records'])
const open = ref(true)
const knowledge = useKnowledge()
const projectId = props.project.id
const { review, backup, save } = knowledge.reviewFor(projectId)
const draft = computed(() => review.draft)
const saveError = ref('')
watch(review.draft, backup, { deep: true, flush: 'sync' })

const source = ref(draft.value.evidence[0]?.kind || (props.history.length || props.loading ? 'release' : 'commit'))
const query = ref('')
watch(source, () => { query.value = '' })
const releases = computed(() => releaseEvidence(props.history, projectId))
const records = computed(() => recordEvidence(knowledge.data.records, projectId))
const commits = ref([])
const fills = ref([])
const gitHint = ref('')
const fillHint = ref('正在读取本机填报记录…')
const emptyText = {
  release: '本机没有该项目的发布记录。可以参考 Git 提交。',
  commit: '没有可用的近期提交。',
  fill: '没有能确认项目归属的填报。旧记录不按当前任务绑定推算。',
  record: '这个项目还没有知识记录。',
}
const sourceHint = computed(() => ({
  release: props.loading ? '正在读取发布记录…' : props.historyError,
  commit: gitHint.value,
  fill: fillHint.value,
  record: knowledge.data.loading ? '正在读取知识记录…' : knowledge.data.error || (knowledge.data.warnings.length ? '部分知识记录未能读取' : ''),
})[source.value])

// 仅在查看时读取提交。扫描到无关项目时不重跑 Git，已离开的页面不接收旧响应。
const repoPaths = computed(() => reposForProject(props.project, state.discoveredRepos).map(row => row.path))
let loadedPaths = ''
watch(() => source.value === 'commit' ? JSON.stringify(repoPaths.value) : '', async (paths, _, onCleanup) => {
  if (!paths || paths === loadedPaths) return
  let active = true
  onCleanup(() => { active = false })
  loadedPaths = ''
  commits.value = []
  const current = repoPaths.value
  if (!current.length) { gitHint.value = '尚未发现这个项目的 Git 仓库。'; return }
  gitHint.value = '正在读取近期提交…'
  try {
    const groups = await window.gitReport.recentCommits(current, 30)
    if (!active) return
    commits.value = commitEvidence(groups, current)
    loadedPaths = paths
    gitHint.value = ''
  } catch { if (active) gitHint.value = 'Git 提交暂时无法读取。' }
}, { immediate: true })

let loadingFill = false
watch(source, async kind => {
  if (kind !== 'fill' || loadingFill || !fillHint.value) return
  loadingFill = true
  fillHint.value = '正在读取本机填报记录…'
  try {
    const result = await window.gitReport.fillLog({ projectId })
    if (!result?.ok) throw new Error()
    fills.value = fillEvidence(result.entries, projectId)
    fillHint.value = ''
  } catch { fillHint.value = '填报历史暂时无法读取。' }
  finally { loadingFill = false }
}, { immediate: true })

// 新的轮询结果不得替换已勾选的证据；离开后再回来也能查看或移除原快照。
const selected = computed(() => new Map(draft.value.evidence.map(row => [row.key, row])))
const available = computed(() => {
  const current = { release: releases, commit: commits, fill: fills, record: records }[source.value].value
  const byKey = new Map(current.map(row => [row.key, row]))
  for (const row of draft.value.evidence) if (row.kind === source.value) byKey.set(row.key, row)
  return [...byKey.values()]
})
const visible = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return needle && available.value.length > 6 ? available.value.filter(row =>
    [row.title, row.detail, row.warning, row.summary, row.ref].join(' ').toLowerCase().includes(needle)) : available.value
})
function toggle(row) {
  const rows = draft.value.evidence
  draft.value.evidence = selected.value.has(row.key) ? rows.filter(item => item.key !== row.key) : [...rows, row]
}
async function saveReview() {
  saveError.value = ''
  try {
    const row = await save(props.project)
    if (!row) return
    open.value = false
    ElMessage.success('复盘已保存到项目记录')
  } catch (error) { saveError.value = error?.message || '保存复盘失败，请重试。' }
}
</script>

<style scoped>
.review-heading, .review-actions, .review-date { display: flex; align-items: center; gap: 12px; }
.review-heading > :first-child, .review-date label { flex: none; }
.review-project { border-left: 1px solid var(--line-strong); padding-left: 12px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--ink-soft); font-size: 14px; }
.review-layout { display: grid; grid-template-columns: minmax(0, 1.04fr) minmax(0, 1fr); max-height: calc(100vh - 165px); overflow-y: auto; border-block: 1px solid var(--line); }
.review-layout h3, .review-form label { margin: 0; color: var(--brand-text); font-size: 14px; font-weight: 600; }
.review-layout p { margin: 0; line-height: 1.6; }
.review-proof, .review-form { display: flex; flex-direction: column; min-width: 0; gap: 9px; padding: 18px; }
.review-proof { background: var(--brand-bg); border-right: 1px solid var(--line); }
.selection-count { margin-left: auto; font-size: 12px; font-weight: 600; color: var(--accent-strong); }
.optional, .hint, .proof-empty, .source-hint { color: var(--text-muted); font-size: 12px; font-weight: 400; }
.optional { margin-left: 4px; }
.proof-sources, .review-decisions { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
.review-layout button { min-height: 34px; padding: 0 3px; font: 13px var(--el-font-family); color: var(--ink-soft); background: var(--surface); border: 1px solid var(--line-strong); border-radius: 5px; cursor: pointer; }
.review-layout button:enabled:hover, .proof-row:hover { border-color: var(--accent-strong); }
.review-layout button[aria-pressed=true] { color: var(--accent-strong); background: var(--accent-soft); border-color: var(--accent-strong); font-weight: 600; }
.proof-sources i { display: inline-block; width: 5px; height: 5px; border-radius: 50%; vertical-align: middle; margin-left: 5px; background: var(--accent-strong); }
.proof-list { flex: 1 1 0; height: 0; min-height: 145px; overflow-y: auto; overscroll-behavior: contain; }
.proof-list > * + * { margin-top: 7px; }
.proof-row { display: flex; align-items: flex-start; gap: 9px; padding: 10px; border-radius: 6px; border: 1px solid var(--line); background: var(--surface); cursor: pointer; }
.proof-row.chosen { border-color: var(--accent-strong); }
.proof-row input { flex: none; margin: 3px 0 0; width: 15px; height: 15px; cursor: pointer; accent-color: var(--brand-accent); }
.proof-copy { display: grid; gap: 3px; min-width: 0; color: var(--ink-soft); overflow-wrap: anywhere; font-size: 12px; line-height: 1.55; }
.proof-copy strong { font-size: 13px; font-weight: 600; color: var(--brand-text); }
.proof-copy small { font: 11px/1.5 var(--brand-mono); color: var(--text-muted); }
.proof-warning { color: var(--warning); font-size: 12px; overflow-wrap: anywhere; }
.review-form { padding-right: 4px; }
.review-form h3, .review-form > label:not(:first-child), .review-date { margin-top: 8px; }
.review-date :deep(.el-date-editor) { width: 164px; }
.review-actions { justify-content: space-between; flex-wrap: wrap; }
.review-actions .hint { margin-left: auto; }
.review-actions .el-button + .el-button { margin-left: 0; }
@media (max-width: 760px) {
  .review-layout { grid-template-columns: minmax(0, 1fr); max-height: calc(100vh - 200px); }
  .review-proof { border: 0; border-bottom: 1px solid var(--line); }
  .review-form, .review-proof { padding: 12px; }
  .proof-list { min-height: 180px; }
}
</style>
