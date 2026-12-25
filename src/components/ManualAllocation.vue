<template>
  <section class="manual-allocation" :class="{ 'with-hours': zentao, 'is-combined': combined }" :aria-busy="loading">
    <el-alert v-if="plan?.unmatched.length" type="warning" :closable="false" show-icon
      :title="'当天另有未匹配记录，请在汉印工时记录中核对 ' + plan.unmatched.join('、')" />
    <div v-if="!plan" class="allocation-empty standalone-panel" role="status">
      {{ loading ? '正在读取' + source + '任务…' : '任务读取失败，请刷新重试。' }}
    </div>
    <div v-else-if="!tasks.length && !rows.length" class="allocation-empty standalone-panel">
      {{ source }}账号暂无可选任务，可先刷新任务列表。
      <el-button text :loading="loading" :disabled="submitting" @click="emit('refresh')">刷新任务</el-button>
    </div>
    <div v-else class="quick-panes">
      <section class="task-picker" aria-label="选择填报任务">
        <header class="picker-head">
          <h2><el-icon><Tickets /></el-icon>{{ source }}任务</h2>
          <el-input v-model="query" size="small" clearable placeholder="搜索任务或项目" aria-label="筛选任务列表">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>
        </header>
        <div class="task-options" :aria-label="'可选' + source + '任务'">
          <template v-if="filteredRecent.length">
            <div class="group-label"><span>最近填报</span><span class="group-meta">近 7 天</span></div>
            <button v-for="task in filteredRecent" :key="task.taskKey" type="button" class="task-option"
              :class="{ chosen: selected.has(task.taskKey), 'is-finished': zentao && task.finished }"
              :disabled="disabled || (!selected.has(task.taskKey) && isFull)"
              :title="taskTitle(task)" :aria-label="taskTitle(task)" :aria-pressed="selected.has(task.taskKey)"
              @click="chooseTask(task.taskKey)">
              <span class="task-label">
                <strong>{{ task.taskName }}</strong>
                <span class="option-meta">
                  <template v-if="zentao">
                    <span class="meta-id">#{{ task.taskId }}</span>
                    <span v-if="task.existingHours" class="meta-existing">已填 {{ task.existingHours }}h</span>
                    <span class="meta-tag" :class="task.finished ? 'is-done' : 'is-active'">{{ task.finished ? '已完成' : `剩余 ${task.left}h` }}</span>
                  </template>
                  <template v-else><span class="meta-text">{{ taskOptionMeta(task) }}</span></template>
                </span>
              </span>
              <span class="option-icon" aria-hidden="true">
                <el-icon><Check v-if="selected.has(task.taskKey)" /><Plus v-else /></el-icon>
              </span>
            </button>
          </template>
          <template v-if="visibleRemaining.length">
            <div class="group-label"><span>{{ recent.length ? '其他任务' : '全部任务' }}</span><span class="group-meta">{{ filteredRemaining.length }}</span></div>
            <button v-for="task in visibleRemaining" :key="task.taskKey" type="button" class="task-option"
              :class="{ chosen: selected.has(task.taskKey), 'is-finished': zentao && task.finished }"
              :disabled="disabled || (!selected.has(task.taskKey) && isFull)"
              :title="taskTitle(task)" :aria-label="taskTitle(task)" :aria-pressed="selected.has(task.taskKey)"
              @click="chooseTask(task.taskKey)">
              <span class="task-label">
                <strong>{{ task.taskName }}</strong>
                <span class="option-meta">
                  <template v-if="zentao">
                    <span class="meta-id">#{{ task.taskId }}</span>
                    <span v-if="task.existingHours" class="meta-existing">已填 {{ task.existingHours }}h</span>
                    <span class="meta-tag" :class="task.finished ? 'is-done' : 'is-active'">{{ task.finished ? '已完成' : `剩余 ${task.left}h` }}</span>
                  </template>
                  <template v-else><span class="meta-text">{{ taskOptionMeta(task) }}</span></template>
                </span>
              </span>
              <span class="option-icon" aria-hidden="true">
                <el-icon><Check v-if="selected.has(task.taskKey)" /><Plus v-else /></el-icon>
              </span>
            </button>
          </template>
          <el-button v-if="visibleRemaining.length < filteredRemaining.length" text class="more-tasks" @click="visibleLimit += TASK_PAGE_SIZE">
            显示更多（剩余 {{ filteredRemaining.length - visibleRemaining.length }} 项）
          </el-button>
          <p v-if="!filteredRecent.length && !filteredRemaining.length" class="picker-empty">没有匹配「{{ query }}」的任务</p>
        </div>
        <footer class="picker-foot">
          <span>已选 {{ rows.length }} / {{ MAX_TASKS }} 项</span>
          <span>{{ isFull ? '已达上限，点选已选任务可移除' : '点选添加，再次点击移除' }}</span>
        </footer>
      </section>

      <section class="allocation-editor" aria-label="工时分配">
        <header class="pane-head">
          <h2>{{ combined ? '禅道工时分配' : '工时分配' }} <span class="count-badge">{{ rows.length }}</span></h2>
          <span class="head-hint">{{ zentao ? '按占比换算工时' : '每档 5%，其余自动分摊' }}</span>
        </header>

        <div class="allocation-overview" :class="{ ready: plan.valid && !plan.partialFailure, over: total > 100 }">
          <div class="overview-main">
            <div class="overview-total"><span>合计占比</span><strong>{{ total }}<small>%</small></strong></div>
            <div class="overview-tip" :class="{ ready: plan.valid && !plan.partialFailure, error: total > 100 || !!plan.issue }">
              <el-icon v-if="plan.valid && !plan.partialFailure"><CircleCheckFilled /></el-icon>
              <span>{{ tip }}</span>
            </div>
          </div>
          <div class="overview-track" role="progressbar" :aria-valuenow="Math.min(100, total)" aria-valuemin="0" aria-valuemax="100" aria-label="合计占比进度">
            <span v-for="(row, index) in rows" :key="row.taskKey"
              :style="{ width: barWidth(row) + '%', background: total > 100 ? 'var(--danger)' : rowColor(index) }" />
          </div>
        </div>

        <div v-if="!rows.length" class="allocation-empty">
          <el-icon><Pointer /></el-icon>
          <strong>从左侧点选要填报的{{ source }}任务</strong>
          <p>添加后自动均分 100% 占比，可用滑块、快捷值或输入框微调。</p>
        </div>
        <div v-else ref="editorRows" class="allocation-rows">
          <div v-for="(row, index) in rows" :key="row.taskKey" class="allocation-row" :style="{ '--row-color': rowColor(index) }">
            <div class="row-head">
              <i aria-hidden="true" />
              <span class="task-label" :title="row.taskName + ' · ' + taskMeta(row)">
                <strong>{{ row.taskName }}</strong>
                <span v-if="zentao" class="muted">{{ taskMeta(row) }}<template v-if="row.leftAfter != null && row.leftAfter !== row.left && !row.finished"> → {{ row.leftAfter }}h</template></span>
                <span v-else class="muted">{{ row.projectName || row.typeName }}<span v-if="row.existingPercent"> · 已填 {{ row.existingPercent }}%</span></span>
              </span>
              <strong v-if="zentao" class="row-hours">{{ row.consumed ? row.consumed + ' h' : '—' }}</strong>
              <el-input class="percent-input" :class="{ invalid: !row.valid }" :model-value="row.percent"
                inputmode="numeric" placeholder="占比" :disabled="disabled || row.missing"
                :aria-label="row.taskName + ' 工时占比'" :aria-invalid="!row.valid"
                @update:model-value="emit('percent', row.taskKey, $event)">
                <template #suffix>%</template>
              </el-input>
              <el-button text class="remove-task" :aria-label="'移除 ' + row.taskName" :disabled="disabled" @click="emit('remove', row.taskKey)">
                <el-icon><Close /></el-icon>
              </el-button>
            </div>
            <p v-if="row.missing" class="row-error">任务已不可用，请移除后重新选择。</p>
            <template v-else>
              <div class="row-controls">
                <div class="presets" role="group" :aria-label="row.taskName + ' 常用占比'">
                  <button v-for="percent in presets" :key="percent" type="button"
                    :disabled="disabled || percent > plan.maximum"
                    :title="percent > plan.maximum ? '其他任务各需保留 5%，本项最高 ' + plan.maximum + '%' : undefined"
                    :aria-pressed="row.amount === percent" @click="emit('percent', row.taskKey, percent)">{{ percent }}%</button>
                </div>
                <el-slider :model-value="Math.max(PERCENT_STEP, Math.min(plan.maximum, row.amount))"
                  :min="plan.maximum === PERCENT_STEP ? 0 : PERCENT_STEP" :max="plan.maximum" :step="PERCENT_STEP"
                  :disabled="disabled || plan.maximum === PERCENT_STEP" :format-tooltip="percentLabel"
                  :aria-label="'调整 ' + row.taskName + ' 工时占比'" :format-value-text="percentLabel"
                  @input="emit('percent', row.taskKey, $event)" />
              </div>
              <p v-if="!row.valid" class="row-error">每项至少 5%，当前最高 {{ plan.maximum }}%，请输入 5% 的倍数。</p>
              <template v-if="zentao">
                <div class="task-field">
                  <span>工作内容</span>
                  <el-input type="textarea" class="work-input" :class="{ invalid: !row.work.trim() }"
                    :autosize="{ minRows: 1, maxRows: 3 }" resize="none" :model-value="row.work" :disabled="disabled"
                    :aria-label="row.taskName + ' 工作内容'" placeholder="填写本次禅道工作内容"
                    @update:model-value="emit('edit', row.taskKey, { work: $event })" />
                </div>
                <div v-if="combined" class="task-field">
                  <span>汉印任务</span>
                  <el-select-v2 :model-value="row.hpTask?.taskKey" :options="hpOptions" :disabled="disabled"
                    class="hp-choice" :class="{ invalid: !row.hpTask }" filterable
                    :aria-label="row.taskName + ' 对应的汉印任务'" placeholder="选择对应的汉印任务"
                    @update:model-value="emit('edit', row.taskKey, { hpTaskKey: $event })">
                    <template #default="{ item }">
                      <span v-if="item.recent" class="hp-recent">{{ item.recent }}</span>{{ item.label }}
                    </template>
                  </el-select-v2>
                </div>
                <p v-if="row.existingCount > 1" class="row-error">当天已有多条工时，请在禅道核对后再填。</p>
                <p v-else-if="row.historyError" class="row-error">无法核对当天工时，请刷新任务。</p>
              </template>
            </template>
          </div>
        </div>

        <div v-if="combined" class="hp-shares">
          <span class="hp-shares-title">汉印同步占比</span>
          <div class="hp-shares-list">
            <span v-for="item in plan.hpShares" :key="item.taskKey" class="hp-chip" :title="item.projectName">
              {{ item.taskName }} <b>{{ item.percent }}%</b>
            </span>
            <span v-if="!plan.hpShares.length" class="muted">为禅道任务选择对应的汉印任务后显示</span>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { MAX_TASKS, PERCENT_STEP } from '../../electron/manual-allocation.mjs'

const props = defineProps({
  mode: { type: String, required: true },
  tasks: { type: Array, required: true },
  hpChoices: { type: Array, required: true },
  plan: Object,
  loading: Boolean,
  submitting: Boolean,
})
const emit = defineEmits(['refresh', 'add', 'remove', 'percent', 'edit'])
const zentao = computed(() => props.mode !== 'hanprint')
const combined = computed(() => props.mode === 'combined')
const source = computed(() => zentao.value ? '禅道' : '汉印')
const hpOptions = computed(() => props.hpChoices.map(task => ({
  value: task.taskKey, label: [task.taskName, task.projectName, task.typeName].filter(Boolean).join(' · '),
  recent: task.recentDate?.slice(5).replace('-', '/'),
})))
const presets = [5, 10, 20, 25, 30, 50, 100]
const query = ref('')
const editorRows = ref(null)
const disabled = computed(() => props.loading || props.submitting)
const rows = computed(() => props.plan?.rows || [])
const total = computed(() => props.plan?.total || 0)
const selected = computed(() => new Set(rows.value.map(row => row.taskKey)))
const isFull = computed(() => rows.value.length >= MAX_TASKS)
// 最近四项归入同一列表顶部，其余按最近填报顺序完整列出。
const recent = computed(() => props.tasks.slice(0, 4).filter(task => task.recentDate))
const remaining = computed(() => props.tasks.slice(recent.value.length))
function matches(task) {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return true
  return [task.taskName, task.taskId, task.typeName, task.projectName].join(' ').toLowerCase().includes(keyword)
}
const filteredRecent = computed(() => recent.value.filter(matches))
const filteredRemaining = computed(() => remaining.value.filter(matches))
const TASK_PAGE_SIZE = 40
const visibleLimit = ref(TASK_PAGE_SIZE)
const visibleRemaining = computed(() => filteredRemaining.value.slice(0, visibleLimit.value))
watch(query, () => { visibleLimit.value = TASK_PAGE_SIZE })
const tip = computed(() => {
  if (props.plan.historyIncomplete) return '部分近期记录未读取，可刷新任务重试'
  if (props.loading) return '正在刷新任务…'
  if (props.plan.submittedAt) return (combined.value ? '双平台' : source.value) + '工时已提交'
  if (props.plan.partialFailure) return '汉印提交失败，请在记录中重试'
  if (props.plan.issue) return props.plan.issue
  if (props.plan.valid) return zentao.value ? `工时与占比有效，可提交` : '占比合计 100%，可以提交'
  if (!rows.value.length) return '选中任务后自动分配占比'
  return rows.value.length === 1 ? '可继续添加任务，或点选「100%」用满今日占比' : '继续调整，使合计占比达到 100%'
})
function barWidth(row) {
  if (!row.valid) return 0
  return Math.max(0, Math.min(100, row.amount))
}
function percentLabel(value) {
  return value + '%'
}
function taskMeta(task) {
  if (zentao.value) {
    const status = task.finished ? '已完成' : '剩余 ' + task.left + 'h'
    return [`#${task.taskId}`, task.existingHours ? '已填 ' + task.existingHours + 'h' : '', status].filter(Boolean).join(' · ')
  }
  return [task.typeName, task.projectName].filter(Boolean).join(' · ')
}
function taskOptionMeta(task) {
  const meta = taskMeta(task)
  return task.recentDate ? `${task.recentDate.slice(5).replace('-', '/')} · ${meta}` : meta
}
function taskTitle(task) {
  const action = selected.value.has(task.taskKey) ? '移除' : '添加'
  return [action + ' ' + task.taskName, taskMeta(task), task.recentDate].filter(Boolean).join(' · ')
}
const colors = ['var(--accent-strong)', ...[1, 3, 4, 7, 2, 5, 6, 8].map(n => 'var(--task-c' + n + ')')]
function rowColor(index) {
  return colors[index % colors.length]
}
async function chooseTask(key) {
  if (disabled.value) return
  if (selected.value.has(key)) {
    emit('remove', key)
    return
  }
  if (isFull.value) return
  emit('add', key)
  await nextTick()
  const row = editorRows.value?.lastElementChild
  if (editorRows.value && row) editorRows.value.scrollTop = editorRows.value.scrollHeight
  const input = row?.querySelector(zentao.value ? 'textarea' : 'input')
  input?.focus({ preventScroll: true })
  input?.select()
}
</script>

<style scoped>
.manual-allocation {
  container: allocation / inline-size; --gap: 18px; --pad: 20px; --list-height: 380px;
  --slot-bg: #eef1f3; --card-shadow: 0 1px 3px rgba(16, 24, 40, .07), 0 4px 12px rgba(16, 24, 40, .04);
  --panel-shadow: 0 2px 10px rgba(16, 24, 40, .05);
}
:root[data-theme='dark'] .manual-allocation {
  --slot-bg: #111316; --card-shadow: 0 2px 8px rgba(0, 0, 0, .35); --panel-shadow: 0 2px 10px rgba(0, 0, 0, .25);
}
.manual-allocation .el-alert { margin-bottom: 12px; }
h2 { margin: 0; font-size: 14px; font-weight: 650; display: flex; align-items: center; gap: 7px; color: var(--brand-text); white-space: nowrap; }
h2 > .el-icon { color: var(--accent-strong); font-size: 16px; }
.muted { font-size: 12px; font-weight: 400; line-height: 1.5; color: var(--text-muted); }

.quick-panes { display: grid; grid-template-columns: minmax(290px, 340px) minmax(0, 1fr); gap: var(--gap); align-items: start; }
.standalone-panel { min-width: 0; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; }
.task-picker { display: flex; flex-direction: column; min-width: 0; height: calc(var(--list-height) + 96px); background: transparent; }

.picker-head { display: flex; align-items: center; gap: 12px; padding: 0 2px 12px; flex-shrink: 0; }
.picker-head h2 { flex-shrink: 0; }
.picker-head .el-input { flex: 1; min-width: 0; }
.task-options { flex: 1; min-height: 0; overflow: auto; padding: 0 4px 10px 0; scrollbar-gutter: stable; }
.group-label { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; justify-content: space-between; margin: 2px 0 4px; padding: 7px 6px 7px; background: var(--brand-bg); font-size: 11px; font-weight: 600; letter-spacing: .3px; color: var(--text-muted); }
.group-label:first-child { margin-top: 0; }
.group-meta { font-size: 11px; font-weight: 600; color: var(--ink-soft); background: var(--surface); border: 1px solid var(--line); border-radius: 99px; padding: 0 7px; line-height: 17px; }

.task-option {
  width: 100%; display: flex; align-items: center; gap: 10px; padding: 9px 11px; margin-bottom: 4px;
  border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--brand-text);
  text-align: left; cursor: pointer; font: inherit; transition: background-color .15s ease, border-color .15s ease, box-shadow .15s ease;
}
.task-option:hover:not(:disabled):not(.chosen) { background: var(--surface); box-shadow: 0 1px 3px rgba(16, 24, 40, .05); }
.task-option:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: -2px; }
.task-option:disabled { cursor: not-allowed; }
.task-option.chosen { background: var(--surface); border-color: color-mix(in srgb, var(--accent-strong) 45%, var(--line)); box-shadow: var(--card-shadow); }
.task-label { display: flex; flex: 1; flex-direction: column; min-width: 0; gap: 4px; }
.task-label strong { font-size: 13px; line-height: 1.4; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--brand-text); }
.task-option.is-finished:not(.chosen) .task-label strong { color: var(--ink-soft); font-weight: 500; }
.option-meta { display: flex; align-items: center; flex-wrap: nowrap; gap: 6px; min-width: 0; overflow: hidden; white-space: nowrap; font-size: 11px; line-height: 1.3; color: var(--text-muted); }
.meta-text { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.option-meta > .meta-id { flex-shrink: 0; font-variant-numeric: tabular-nums; color: var(--text-muted); }
.meta-tag { flex-shrink: 0; display: inline-flex; align-items: center; padding: 0 6px; height: 18px; border-radius: 4px; font-size: 11px; }
.meta-tag.is-active { color: var(--accent-strong); background: color-mix(in srgb, var(--accent-strong) 11%, transparent); font-weight: 500; }
.meta-tag.is-done { color: var(--text-muted); border: 1px solid var(--line); background: transparent; }
.task-option.chosen .meta-tag.is-done { background: var(--surface-subtle); border-color: transparent; }
.meta-existing { flex-shrink: 0; color: var(--warning); font-variant-numeric: tabular-nums; }
.option-icon { width: 24px; height: 24px; border-radius: 6px; border: 1px solid var(--line-strong); background: var(--surface); display: grid; place-items: center; flex-shrink: 0; color: var(--accent-strong); font-size: 13px; transition: background-color .15s ease, color .15s ease, border-color .15s ease; }
.task-option:hover:not(:disabled):not(.chosen) .option-icon { background: var(--accent-strong); border-color: var(--accent-strong); color: var(--surface); }
.task-option.chosen .option-icon { background: var(--accent-strong); border-color: var(--accent-strong); color: var(--surface); font-size: 12px; }
.more-tasks { width: 100%; margin: 4px 0; }
.picker-empty { margin: 18px 0; text-align: center; font-size: 12px; color: var(--text-muted); }
.picker-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 4px 0; font-size: 11px; color: var(--text-muted); flex-shrink: 0; }

.allocation-editor { display: flex; flex-direction: column; min-width: 0; overflow: hidden; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--panel-shadow); }
.pane-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 52px; padding: 0 var(--pad); border-bottom: 1px solid var(--line-soft); flex-shrink: 0; }
.head-hint { font-size: 12px; color: var(--text-muted); white-space: nowrap; }
.count-badge { min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px; background: var(--accent-soft); color: var(--accent-strong); font-size: 12px; font-weight: 650; display: inline-grid; place-items: center; }

.allocation-overview { margin: 14px var(--pad); padding: 13px 16px 14px; border-radius: 10px; background: var(--slot-bg); border: 1px solid transparent; flex-shrink: 0; }
.allocation-overview.ready { background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent-strong) 28%, transparent); }
.allocation-overview.over { background: var(--danger-soft); border-color: color-mix(in srgb, var(--danger) 32%, transparent); }
.overview-main { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 11px; }
.overview-total { display: flex; align-items: baseline; gap: 10px; flex-shrink: 0; }
.overview-total > span { font-size: 13px; font-weight: 600; color: var(--brand-text); }
.overview-total strong { display: inline-flex; align-items: baseline; font-size: 28px; line-height: 1; font-weight: 700; color: var(--brand-text); font-variant-numeric: tabular-nums; }
.overview-total small { font-size: 15px; font-weight: 600; margin-left: 2px; }
.allocation-overview.ready .overview-total strong { color: var(--accent-strong); }
.allocation-overview.over .overview-total strong { color: var(--danger); }
.overview-tip { display: flex; align-items: center; justify-content: flex-end; gap: 5px; font-size: 12px; color: var(--text-muted); text-align: right; min-width: 0; }
.overview-tip.ready { color: var(--accent-strong); font-weight: 600; }
.overview-tip.error { color: var(--danger); font-weight: 500; }
.overview-track { height: 8px; border-radius: 99px; background: var(--surface); overflow: hidden; display: flex; }
.overview-track > span { display: block; height: 100%; transition: width .2s ease; }

.allocation-editor .allocation-empty { margin: 2px var(--pad) 18px; background: var(--slot-bg); border: 1px dashed var(--line-strong); border-radius: 10px; }
.allocation-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 224px; padding: 24px; color: var(--text-muted); text-align: center; }
.allocation-empty .el-icon { font-size: 22px; padding: 10px; width: 44px; height: 44px; border-radius: 11px; color: var(--accent-strong); background: var(--accent-soft); }
.allocation-empty strong { font-size: 14px; font-weight: 600; color: var(--brand-text); margin-top: 12px; }
.allocation-empty p { margin: 6px 0 0; font-size: 12px; line-height: 1.6; color: var(--text-muted); }
.standalone-panel { min-height: 180px; }
.standalone-panel .el-button { margin-top: 8px; }

.allocation-rows { overflow: auto; max-height: calc(var(--list-height) + 120px); padding: 14px var(--pad); background: var(--slot-bg); border-top: 1px solid var(--line-soft); scrollbar-gutter: stable; }
.allocation-row { min-width: 0; padding: 14px 15px 13px; margin-bottom: 12px; background: var(--surface); border: 1px solid var(--line-soft); border-radius: 10px; box-shadow: var(--card-shadow); }
.allocation-row:last-child { margin-bottom: 0; }
.row-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.row-head i:not(.el-icon) { background: var(--row-color); width: 9px; height: 9px; border-radius: 50%; flex-shrink: 0; }
.row-head .task-label strong { font-size: 14px; font-weight: 650; color: var(--brand-text); }
.row-head .task-label .muted { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.percent-input { width: 92px; flex-shrink: 0; }
.percent-input :deep(.el-input__wrapper) { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--row-color) 40%, var(--line-strong)); }
.percent-input :deep(input) { text-align: right; font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--row-color); }
.percent-input.invalid :deep(.el-input__wrapper) { box-shadow: inset 0 0 0 1px var(--danger); }
.remove-task { padding: 0; width: 26px; flex-shrink: 0; color: var(--text-muted); }
.remove-task:hover { color: var(--danger); }
.row-hours { font-size: 15px; font-weight: 650; font-variant-numeric: tabular-nums; color: var(--row-color); white-space: nowrap; }
.row-controls { display: flex; align-items: center; flex-wrap: wrap; margin: 11px 36px 0 19px; gap: 10px 16px; }
.presets { display: flex; flex-wrap: wrap; gap: 5px; order: 1; }
.presets button { font: inherit; font-size: 12px; font-variant-numeric: tabular-nums; line-height: 25px; border: 1px solid var(--line); background: var(--surface); min-width: 36px; padding: 0 6px; border-radius: 5px; color: var(--ink-soft); cursor: pointer; transition: background-color .15s ease, border-color .15s ease; }
.presets button:enabled:hover { color: var(--accent-strong); border-color: var(--accent-strong); background: var(--accent-soft); }
.presets button[aria-pressed=true] { color: var(--surface); border-color: var(--row-color); background: var(--row-color); font-weight: 600; }
.presets button:disabled:not([aria-pressed=true]) { cursor: default; background: var(--surface-subtle); color: var(--text-disabled); }
.row-controls .el-slider { order: 0; flex: 1 1 100px; min-width: 70px; height: 26px; --el-slider-main-bg-color: var(--row-color); --el-slider-runway-bg-color: var(--line-soft); --el-slider-height: 5px; --el-slider-button-size: 14px; }
.row-error { font-size: 12px; line-height: 1.5; color: var(--danger); margin: 8px 0 0; }

.task-field { display: flex; align-items: center; gap: 10px; margin: 9px 0 0 19px; }
.task-field > span { font-size: 12px; color: var(--text-muted); white-space: nowrap; }
.task-field .work-input, .task-field .hp-choice { flex: 1; min-width: 0; }
.work-input :deep(.el-textarea__inner) { padding-block: 5px; font-size: 13px; line-height: 20px; }
.task-field .invalid :deep(.el-textarea__inner), .task-field .invalid :deep(.el-select__wrapper) { box-shadow: inset 0 0 0 1px var(--danger); }
.hp-recent { font-size: 12px; color: var(--accent-strong); margin-right: 8px; }

.hp-shares { padding: 12px var(--pad) 14px; border-top: 1px solid var(--line-soft); display: flex; flex-direction: column; gap: 8px; background: var(--surface); }
.hp-shares-title { font-size: 12px; font-weight: 600; color: var(--text-muted); }
.hp-shares-list { display: flex; flex-wrap: wrap; gap: 6px; }
.hp-chip { font-size: 12px; padding: 3px 8px; border-radius: 5px; background: var(--surface-subtle); color: var(--ink-soft); }
.hp-chip b { color: var(--accent-strong); margin-left: 4px; }

.manual-allocation.with-hours { --list-height: 430px; }
.manual-allocation.is-combined { --list-height: 500px; }

@media (max-width: 1280px) {
  .manual-allocation { --gap: 14px; --pad: 16px; --list-height: 350px; }
  .quick-panes { grid-template-columns: minmax(272px, 316px) minmax(0, 1fr); }
  .presets button { min-width: 32px; padding: 0 4px; }
  .row-controls { margin-right: 32px; gap: 8px 12px; }
}
@media (max-height: 815px) {
  .manual-allocation { --list-height: 316px; }
  .pane-head { min-height: 46px; }
  .allocation-row { padding-block: 10px; margin-bottom: 9px; }
  .allocation-editor .allocation-empty { min-height: 200px; }
}
@container allocation (max-width: 860px) {
  .quick-panes { grid-template-columns: minmax(240px, 276px) minmax(0, 1fr); }
  .row-controls .el-slider { flex-basis: 100%; }
}
@container allocation (max-width: 640px) {
  .quick-panes { grid-template-columns: minmax(0, 1fr); }
  .task-picker { height: auto; }
  .task-options { max-height: 260px; min-height: 160px; flex: none; }
  .overview-main { flex-direction: column; align-items: flex-start; gap: 6px; }
  .overview-tip { text-align: left; justify-content: flex-start; }
}
</style>
