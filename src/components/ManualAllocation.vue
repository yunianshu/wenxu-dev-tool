<template>
  <section class="manual-allocation" :class="{ 'with-hours': zentao, 'is-combined': combined }" :aria-busy="loading">
    <header class="quick-header">
      <h2><el-icon><Clock v-if="recent.length" /><Tickets v-else /></el-icon>{{ recent.length ? '最近填报' : source + '任务' }}</h2>
      <span v-if="plan?.historyIncomplete" class="muted">部分近期记录未能读取，可从列表选取任务</span>
      <span v-else-if="recent.length" class="muted">近 7 天</span>
      <span v-else-if="!loading && tasks.length" class="muted">近 7 天暂无填报，直接从列表选任务</span>
      <el-button text :loading="loading" :disabled="submitting" @click="emit('refresh')">
        <el-icon v-if="!loading"><Refresh /></el-icon>刷新任务
      </el-button>
    </header>
    <div v-if="recent.length" class="quick-choices" :style="{ '--count': recent.length }">
      <button v-for="task in recent" :key="task.taskKey" type="button" class="quick-choice"
        :class="{ chosen: selected.has(task.taskKey) }" :disabled="cannotAdd(task.taskKey)"
        :title="taskTitle(task)" :aria-label="taskTitle(task)" @click="chooseTask(task.taskKey)">
        <span class="task-label">
          <strong>{{ task.taskName }}</strong>
          <span class="muted">{{ task.recentDate.slice(5).replace('-', '/') }} · {{ zentao ? taskMeta(task) : task.projectName || task.typeName }}</span>
        </span>
        <el-icon><Check v-if="selected.has(task.taskKey)" /><Plus v-else /></el-icon>
      </button>
    </div>
    <el-alert v-if="plan?.unmatched.length" type="warning" :closable="false" show-icon
      :title="'当天另有未匹配记录，请在汉印工时记录中核对 ' + plan.unmatched.join('、')" />
    <div v-if="!plan" class="allocation-empty" role="status">
      {{ loading ? '正在读取' + source + '任务…' : '任务读取失败，请刷新重试。' }}
    </div>
    <div v-else-if="!tasks.length && !rows.length" class="allocation-empty">当前{{ source }}账号暂无可选任务。</div>
    <div v-else class="quick-panes" :class="{ 'has-list': remaining.length }">
      <section v-if="remaining.length" class="task-picker">
        <header class="allocation-head">
          <h2>{{ recent.length ? '其他任务' : '全部任务' }} <span class="muted">{{ remaining.length }}</span></h2>
        </header>
        <el-input v-if="remaining.length > 8" v-model="query" size="small" clearable placeholder="筛选列表" aria-label="筛选任务列表">
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <div class="task-options" :aria-label="'可选' + source + '任务'">
          <button v-for="task in visibleTasks" :key="task.taskKey" type="button" class="task-option"
            :class="{ chosen: selected.has(task.taskKey) }" :disabled="cannotAdd(task.taskKey)"
            :title="taskTitle(task)" :aria-label="taskTitle(task)" @click="chooseTask(task.taskKey)">
            <span class="task-label">
              <strong>{{ task.taskName }}</strong>
              <span class="muted">{{ task.recentDate ? task.recentDate.slice(5).replace('-', '/') + ' · ' : '' }}{{ taskMeta(task) }}</span>
            </span>
            <el-icon><Check v-if="selected.has(task.taskKey)" /><Plus v-else /></el-icon>
          </button>
          <p v-if="!listed.length" class="muted">没有匹配的任务</p>
          <el-button v-if="visibleTasks.length < listed.length" text class="more-tasks" @click="visibleLimit += TASK_PAGE_SIZE">
            显示更多任务（剩余 {{ listed.length - visibleTasks.length }} 项）
          </el-button>
        </div>
      </section>

      <section class="allocation-editor">
        <header class="allocation-head">
          <h2>工时分配 <span class="muted">{{ rows.length }} 项任务</span></h2>
          <span class="muted">{{ rows.length >= MAX_TASKS ? '最多可选 20 项' : '每档 5%，其余任务自动分摊' }}</span>
        </header>
        <div v-if="!rows.length" class="allocation-empty">
          <el-icon><Tickets /></el-icon>
          <strong>选择要填报的{{ source }}任务</strong>
          <p>{{ combined ? '选择禅道任务后，可核对或更换对应的汉印任务。' : '点选任务后，可用快捷值、滑块或输入框调整占比。' }}</p>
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
      </section>

      <aside class="quick-summary">
        <h2>{{ combined ? '双平台汇总' : zentao ? '工时总览' : '占比总览' }}</h2>
        <div class="donut" :style="{ background: pie }" :class="{ invalid: total > 100 }" role="status">
          <div><b>{{ total }}%</b><span>{{ status }}</span></div>
        </div>
        <div class="quick-legend">
          <h3 v-if="combined">禅道工时</h3>
          <div v-for="(row, index) in rows" :key="row.taskKey">
            <i :style="{ background: rowColor(index) }" aria-hidden="true" />
            <span :title="row.taskName + ' · ' + taskMeta(row)">{{ row.taskName }}</span>
            <strong v-if="zentao">{{ row.consumed ? row.consumed + 'h' : '—' }}</strong>
            <b>{{ row.valid ? row.amount + '%' : '待调整' }}</b>
          </div>
          <template v-if="combined">
            <h3>汉印占比</h3>
            <div v-for="item in plan.hpShares" :key="item.taskKey">
              <span :title="item.taskName + ' · ' + item.projectName">{{ item.taskName }}</span>
              <b>{{ item.percent }}%</b>
            </div>
            <span v-if="!plan.hpShares.length" class="muted">待选择对应的汉印任务</span>
          </template>
        </div>
        <p class="quick-tip" :class="{ ready: plan.valid && !plan.partialFailure }">
          <el-icon v-if="plan.valid && !plan.partialFailure"><CircleCheckFilled /></el-icon>{{ tip }}
        </p>
      </aside>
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
// 同一任务只出现一次。最近四项放在顶部，其余按最近填报顺序完整列出。
const recent = computed(() => props.tasks.slice(0, 4).filter(task => task.recentDate))
const remaining = computed(() => props.tasks.slice(recent.value.length))
const listed = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword || remaining.value.length <= 8) return remaining.value
  return remaining.value.filter(task => [task.taskName, task.taskId, task.typeName, task.projectName].join(' ').toLowerCase().includes(keyword))
})
const TASK_PAGE_SIZE = 40
const visibleLimit = ref(TASK_PAGE_SIZE)
const visibleTasks = computed(() => listed.value.slice(0, visibleLimit.value))
watch(query, () => { visibleLimit.value = TASK_PAGE_SIZE })
const status = computed(() => {
  if (total.value > 100) return '超出 ' + (total.value - 100) + '%'
  if (total.value < 100) return '待分配 ' + (100 - total.value) + '%'
  if (zentao.value && props.plan.hoursValid) return props.plan.hours + ' 小时'
  return props.plan.valid ? '已分配' : '合计'
})
const tip = computed(() => {
  if (props.loading) return '正在刷新任务…'
  if (props.plan.submittedAt) return combined.value ? '双平台已提交' : source.value + '工时已提交'
  if (props.plan.partialFailure) return '汉印提交失败，请在记录中重试'
  if (props.plan.issue) return props.plan.issue
  if (props.plan.valid) return '占比合计 100%，可以提交'
  if (!rows.value.length) return '选中任务后自动分配占比'
  return rows.value.length === 1 ? '可继续添加任务，分配剩余占比' : '请将合计调整到 100%'
})
const pie = computed(() => {
  const scale = Math.max(100, total.value)
  let end = 0
  const stops = rows.value.map((row, i) => {
    const start = end
    end += row.amount * 100 / scale
    return rowColor(i) + ' ' + start + '% ' + end + '%'
  })
  stops.push('var(--line-soft) ' + end + '% 100%')
  return 'conic-gradient(' + stops.join(',') + ')'
})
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
function taskTitle(task) {
  const action = selected.value.has(task.taskKey) ? '已选' : '添加'
  return [action + ' ' + task.taskName, taskMeta(task), task.recentDate].filter(Boolean).join(' · ')
}
function cannotAdd(key) {
  return disabled.value || selected.value.has(key) || rows.value.length >= MAX_TASKS
}
const colors = ['var(--accent-strong)', ...[1, 3, 4, 7, 2, 5, 6, 8].map(n => 'var(--task-c' + n + ')')]
function rowColor(index) {
  return colors[index % colors.length]
}
async function chooseTask(key) {
  emit('add', key)
  await nextTick()
  const row = editorRows.value?.lastElementChild
  row?.scrollIntoView({ block: 'nearest' })
  const input = row?.querySelector(zentao.value ? 'textarea' : 'input')
  input?.focus({ preventScroll: true })
  input?.select()
}
</script>

<style scoped>
.manual-allocation { container: allocation / inline-size; --gap: 14px; --pad: 16px; --list-height: 312px; }
.quick-header, h2, .quick-choice, .task-option, .allocation-head, .row-head, .row-controls, .quick-legend > div, .quick-tip { display: flex; align-items: center; gap: 9px; }
h2 { margin: 0; font-size: 15px; font-weight: 650; gap: 6px; }
.muted, .allocation-empty p, .quick-tip, .row-error { font-size: 12px; font-weight: 400; line-height: 1.5; color: var(--text-muted); }
.quick-header { padding-bottom: 10px; }
.quick-header .el-button { margin-left: auto; color: var(--text-muted); padding: 0 4px; }
.quick-header .el-button .el-icon { margin-right: 6px; }
.quick-choices { display: grid; grid-template-columns: repeat(var(--count), minmax(0, 1fr)); gap: 12px; margin-bottom: var(--gap); }
.quick-choice, .task-option { text-align: left; font: inherit; color: inherit; cursor: pointer; padding: 12px 14px; background: var(--surface); border: 1px solid var(--line); border-radius: 9px; }
.quick-choice .el-icon, .task-option .el-icon { width: 20px; height: 20px; font-size: 13px; flex-shrink: 0; color: var(--text-muted); }
.quick-choice .el-icon { border: 1px solid var(--line); border-radius: 50%; }
.quick-choice:enabled:hover, .quick-choice.chosen { background: var(--accent-soft); color: var(--accent-strong); border-color: color-mix(in srgb, var(--accent-strong) 55%, var(--surface)); }
.quick-choice.chosen .el-icon { background: var(--accent-strong); color: var(--surface); border-color: var(--accent-strong); }
button:disabled { cursor: default; }
button:disabled:not(.chosen) { color: var(--text-disabled); }
.task-label { display: flex; flex: 1; flex-direction: column; min-width: 0; gap: 3px; }
.task-label strong { font-size: 13px; line-height: 1.45; font-weight: 550; }
.task-label strong, .task-label .muted, .quick-legend span { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.manual-allocation .el-alert { margin-bottom: 12px; }
.quick-panes { display: grid; grid-template-columns: minmax(0, 1fr) 27%; gap: var(--gap); }
.quick-panes.has-list { grid-template-columns: minmax(190px, 21%) minmax(0, 1fr) minmax(210px, 24%); }
.task-picker, .allocation-editor, .quick-summary { min-width: 0; padding: 0 var(--pad); background: var(--surface); border: 1px solid var(--line); border-radius: 10px; }
.task-picker, .allocation-editor { display: flex; flex-direction: column; }
.allocation-head { justify-content: space-between; min-height: 49px; border-bottom: 1px solid var(--line-soft); }
.task-picker .el-input { margin: 8px 0 4px; }
.task-options { max-height: var(--list-height); overflow: auto; margin: 0 -7px 6px; padding: 0 2px; }
.more-tasks { width: 100%; }
.task-picker .el-input + .task-options { max-height: calc(var(--list-height) - 36px); }
.task-option { width: 100%; padding: 10px 5px; border: 0; border-bottom: 1px solid var(--line-soft); border-radius: 0; }
.task-option:last-child { border-bottom: 0; }
.task-option:enabled:hover { background: var(--surface-subtle); border-radius: 6px; }
.task-option.chosen, .task-option .el-icon { color: var(--accent-strong); }
.task-option .task-label strong { white-space: normal; overflow-wrap: anywhere; }
.allocation-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 178px; color: var(--text-muted); text-align: center; }
.allocation-empty .el-icon { font-size: 23px; padding: 10px; width: 42px; height: 42px; border-radius: 10px; color: var(--accent-strong); background: var(--accent-soft); }
.allocation-empty strong { font-size: 15px; color: var(--brand-text); margin-top: 12px; }
.allocation-empty p { margin: 6px 0; }
.allocation-rows { overflow: auto; max-height: calc(var(--list-height) + 6px); }
.allocation-row { padding: 13px 2px; border-bottom: 1px solid var(--line-soft); }
.allocation-row:last-child { border-bottom: 0; }
.row-head i:not(.el-icon), .quick-legend i { background: var(--row-color); width: 9px; height: 9px; border-radius: 50%; flex-shrink: 0; }
.percent-input { width: 80px; flex-shrink: 0; }
.percent-input :deep(input) { text-align: right; font-size: 15px; font-weight: 600; font-variant-numeric: tabular-nums; }
.percent-input.invalid :deep(.el-input__wrapper) { box-shadow: inset 0 0 0 1px var(--danger); }
.remove-task { padding: 0; width: 24px; color: var(--text-muted); }
.remove-task:hover { color: var(--danger); }
.row-controls { margin: 9px 2px 0 22px; gap: 20px; }
.presets { display: flex; gap: 5px; }
.presets button { font: inherit; font-size: 12px; font-variant-numeric: tabular-nums; line-height: 24px; border: 1px solid var(--line); background: var(--surface); min-width: 40px; padding: 0 6px; border-radius: 5px; color: var(--ink-soft); cursor: pointer; }
.presets button:enabled:hover, .presets button[aria-pressed=true] { color: var(--accent-strong); border-color: var(--accent-strong); background: var(--accent-soft); }
.presets button:disabled:not([aria-pressed=true]) { cursor: default; background: var(--surface-subtle); color: var(--text-disabled); }
.row-controls .el-slider { order: -1; flex: 1; min-width: 64px; height: 26px; --el-slider-main-bg-color: var(--row-color); --el-slider-runway-bg-color: var(--line-soft); --el-slider-height: 5px; --el-slider-button-size: 14px; }
.row-error { color: var(--danger); margin: 6px 0 0 18px; }
.quick-summary { padding-block: 14px; display: flex; flex-direction: column; }
.donut { width: 146px; height: 146px; border-radius: 50%; margin: 14px auto; display: grid; place-items: center; }
.donut > div { display: flex; gap: 2px; align-items: center; justify-content: center; flex-direction: column; width: 80%; height: 80%; border-radius: 50%; background: var(--surface); font-size: 12px; color: var(--text-muted); }
.donut b { font-size: 26px; color: var(--brand-text); font-variant-numeric: tabular-nums; }
.donut.invalid b, .donut.invalid span { color: var(--danger); }
.quick-legend { max-height: 86px; overflow: auto; margin-bottom: 12px; }
.quick-legend > div { font-size: 13px; line-height: 28px; }
.quick-legend strong, .quick-legend b { flex-shrink: 0; font-variant-numeric: tabular-nums; }
.quick-legend strong { color: var(--ink-soft); font-weight: 500; }
.quick-legend > div > span { flex: 1; }
.quick-legend b { min-width: 32px; text-align: right; }
.quick-legend h3 { font-weight: 600; font-size: 12px; color: var(--text-muted); margin: 0 0 3px; }
.quick-legend div + h3 { margin-top: 8px; padding-top: 10px; border-top: 1px solid var(--line-soft); }
.manual-allocation.with-hours { --list-height: 448px; }
.manual-allocation.is-combined { --list-height: 568px; }
.with-hours .quick-legend { max-height: none; min-height: 0; flex: 1; }
.with-hours .quick-summary { max-height: calc(var(--list-height) + 50px); }
.with-hours .row-controls { margin-top: 7px; }
.row-hours { font-size: 15px; font-variant-numeric: tabular-nums; color: var(--row-color); white-space: nowrap; }
.task-field { display: flex; align-items: center; gap: 10px; margin: 8px 2px 0 18px; }
.task-field > span { font-size: 12px; color: var(--text-muted); white-space: nowrap; }
.task-field .work-input, .task-field .hp-choice { flex: 1; min-width: 0; }
.work-input :deep(.el-textarea__inner) { padding-block: 5px; font-size: 13px; line-height: 20px; }
.task-field .invalid :deep(.el-textarea__inner), .task-field .invalid :deep(.el-select__wrapper) { box-shadow: inset 0 0 0 1px var(--danger); }
.hp-recent { font-size: 12px; color: var(--accent-strong); margin-right: 8px; }
.quick-tip { margin: auto 0 0; justify-content: center; padding: 8px 3px; background: var(--surface-subtle); border-radius: 6px; gap: 5px; text-align: center; }
.quick-tip.ready { color: var(--accent-strong); background: var(--accent-soft); }
@media (max-width: 1280px) {
  .manual-allocation { --gap: 10px; --pad: 12px; --list-height: 294px; }
  .quick-panes.has-list { grid-template-columns: minmax(174px, 22%) minmax(0, 1fr) minmax(192px, 24%); }
  .quick-choices { gap: 8px; }
  .quick-choice { padding: 10px; }
  .row-controls { margin-left: 14px; gap: 14px; }
  .presets { gap: 3px; }
  .presets button { min-width: 32px; padding: 0 4px; }
  .donut { width: 130px; height: 130px; }
  .quick-legend > div { font-size: 12px; }
}
@media (max-height: 940px) {
  .manual-allocation.with-hours { --list-height: 374px; }
  .manual-allocation.is-combined { --list-height: 480px; }
  .with-hours .allocation-head { min-height: 39px; }
  .with-hours .allocation-row { padding-block: 7px; }
  .with-hours .task-label { gap: 1px; }
  .task-field { margin-top: 5px; }
}
@media (max-height: 815px) {
  .manual-allocation { --gap: 9px; --list-height: 244px; }
  .quick-header { padding-bottom: 5px; }
  .quick-choice { padding-block: 7px; }
  .task-label { gap: 1px; }
  .allocation-head { min-height: 39px; }
  .allocation-row { padding-block: 7px; }
  .row-controls { margin-top: 4px; }
  .task-option { padding-block: 7px; }
  .quick-summary { padding-block: 10px; }
  .donut { width: 110px; height: 110px; margin: 6px auto; }
  .donut b { font-size: 21px; }
  .quick-legend { max-height: 78px; margin-bottom: 7px; }
  .quick-legend > div { line-height: 25px; }
  .quick-tip { padding-block: 6px; }
}
@container allocation (max-width: 795px) {
  .quick-choices { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .quick-panes.has-list { grid-template-columns: minmax(175px, 28%) minmax(0, 1fr); }
  .has-list .quick-summary { grid-column: 1 / -1; display: grid; grid-template-columns: auto 1fr 1fr; gap: 10px; align-items: center; }
  .has-list .quick-summary h2 { grid-column: 1 / -1; }
  .has-list .quick-tip { margin: 0; }
  .with-hours.has-list .quick-legend { max-height: 170px; }
}
@container allocation (max-width: 620px) {
  .quick-panes, .quick-panes.has-list, .has-list .quick-summary { grid-template-columns: minmax(0, 1fr); }
  .row-controls, .presets { flex-wrap: wrap; }
  .task-options { max-height: 185px; }
  .task-field, .row-controls { margin-left: 6px; }
}
</style>
