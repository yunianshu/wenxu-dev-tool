<template>
  <div class="fill-page">
    <Teleport v-if="topbarReady" to="#app-topbar-slot">
      <div class="topbar-page">
        <h1 class="topbar-page-title">一键填报</h1>
        <span class="page-scope">{{ fillDate }}</span>
        <el-button :type="plan ? 'default' : 'primary'" class="page-primary" :loading="state.fillReport.running" :disabled="!canGenerate" @click="generate">
          <el-icon><component :is="plan ? 'Refresh' : 'MagicStick'" /></el-icon><span>{{ plan ? '重新生成' : '生成报告' }}</span>
        </el-button>
      </div>
    </Teleport>

    <div class="fill-scroll">
      <section class="fill-toolbar">
        <div class="fill-group">
          <el-date-picker v-model="fillDate" type="date" value-format="YYYY-MM-DD" :clearable="false" :disabled="state.fillReport.submitting" :disabled-date="(d) => d.getTime() > Date.now()" :shortcuts="dateShortcuts" aria-label="填报日期" class="fill-date" />
          <el-select v-model="startTime" :clearable="false" :disabled="state.fillReport.submitting" filterable default-first-option placeholder="上班时间" aria-label="上班时间" :title="startTimeTitle" class="fill-start" popper-class="fill-time-popper" @change="pickStartTime">
            <el-option v-for="opt in startTimeOptions" :key="opt.value" :value="opt.value" :label="opt.value" :class="opt.tone ? `is-time-${opt.tone}` : ''" />
          </el-select>
          <span class="time-separator">至</span>
          <el-time-select v-model="endTime" start="00:00" end="23:30" step="00:30" clearable :disabled="state.fillReport.submitting" class="fill-end" :placeholder="endPlaceholder" aria-label="下班时间，留空使用当前时间" />
        </div>
        <span class="fill-range-tip">午休 {{ state.config.zentao?.lunchStart || '12:00' }}–{{ state.config.zentao?.lunchEnd || '13:00' }} · {{ rangePreview }}</span>
      </section>

      <div class="fill-notices">
        <el-alert v-if="plan?.timeAllocationError" type="error" :closable="false" show-icon :title="plan.timeAllocationError" />
        <el-alert v-if="!zentaoConfigured" type="warning" :closable="false" show-icon title="禅道未配置：请在「设置 → 一键填报」填写禅道地址与账号。" />
        <el-alert v-else-if="plan?.ztError" type="error" :closable="false" show-icon :title="`禅道任务获取失败：${plan.ztError}`" />
        <el-alert v-if="!hanprintConfigured" type="info" :closable="false" title="汉印平台未配置，本次只填报禅道工时。" />
        <el-alert v-else-if="plan?.hpError" type="error" :closable="false" :title="`汉印任务获取失败：${plan.hpError}`" />
        <el-alert v-if="identitiesMissing" type="info" :closable="false" title="尚未配置本人身份，请到「设置 → 个人身份」添加 Git 账号。" />
        <el-alert v-if="plan && !samePlanDate" type="info" :closable="false" show-icon :title="`当前明细仍为 ${plan.date} 的计划，请重新生成 ${fillDate} 的报告。`" />
        <el-alert v-if="plan && unmatchedCount" type="warning" :closable="false" show-icon class="binding-warning">
          <template #title><span>{{ unmatchedCount }} 个已选项目未绑定禅道任务，绑定后即可提交。</span></template>
          <el-button text :disabled="!zentaoConfigured || state.fillReport.running || state.fillReport.submitting" @click="locateUnbound">定位未绑定<el-icon><ArrowRight /></el-icon></el-button>
        </el-alert>
      </div>

      <div v-if="state.fillReport.running" class="fill-phase" role="status"><el-icon class="is-loading"><Loading /></el-icon><span>正在获取提交并计算工时…</span></div>
      <div v-if="!plan && !state.fillReport.running" class="fill-empty">
        <el-icon><Document /></el-icon>
        <h2>生成当天的提交明细</h2>
        <p>{{ !canGenerate && !fillableProjects.some((p) => p.repoCount > 0) ? '请先在项目中关联 Git 活动源，再生成填报报告。' : '汇总完成后选择项目、确认工时与任务绑定。' }}</p>
      </div>

      <div v-if="plan" class="fill-workspace">
        <section class="fill-detail">
          <div class="section-head">
            <h2>提交明细 <span class="plan-date">{{ plan.date }}</span></h2>
            <div class="detail-selection">
              <span>已选 {{ plan.planned.length }}/{{ dayProjects.length }} 个项目 · {{ plan.commitCount }} 条提交</span>
              <el-popover placement="bottom-end" :width="360" trigger="click">
                <template #reference><el-button text :disabled="!samePlanDate" aria-label="调整填报项目"><el-icon><Filter /></el-icon></el-button></template>
                <div class="project-picker-title">选择填报项目</div>
                <el-select v-model="selectedProjectIds" :disabled="state.fillReport.submitting || state.fillReport.running" multiple filterable collapse-tags collapse-tags-tooltip :max-collapse-tags="2" placeholder="选择要填报的项目" class="project-select">
                  <el-option v-for="p in fillableProjects" :key="p.id" :value="p.id" :label="p.name" :disabled="p.repoCount === 0">
                    <div class="project-option"><span class="project-option-name">{{ p.name }}</span><span class="project-option-meta">{{ bindings[p.id] ? `已绑定 #${bindings[p.id].taskId}` : p.repoCount === 0 ? '无仓库' : '未绑定' }}</span></div>
                  </el-option>
                </el-select>
                <p class="bind-hint">勾选变化会重新计算工时与汉印占比。</p>
              </el-popover>
            </div>
          </div>
          <div v-if="dayProjects.length" class="plan-list">
            <div v-for="p in dayProjects" :key="p.projectId" class="prow" :class="{ unbound: !p.taskId, 'prow-off': !p.selected, 'is-expanded': expandedProjects.has(p.projectId) }">
              <div class="pline">
                <el-checkbox class="pcheck" :model-value="p.selected" :aria-label="`填报 ${p.projectName}`" :disabled="!samePlanDate || state.fillReport.running || state.fillReport.submitting" @change="(v) => toggleProject(p.projectId, v)" />
                <button class="project-detail-toggle" :aria-expanded="expandedProjects.has(p.projectId)" :aria-label="`${expandedProjects.has(p.projectId) ? '收起' : '展开'} ${p.projectName} 的提交明细`" @click="toggleProjectDetail(p.projectId)">
                  <el-icon v-if="expandedProjects.has(p.projectId)" aria-hidden="true"><ArrowUp /></el-icon>
                  <template v-else>
                    <span class="pname">{{ p.projectName }}</span>
                    <span class="pproj">{{ p.commitCount }} 条提交</span>
                  </template>
                </button>
                <span class="phours">{{ p.selected ? `${Number(p.hours || 0).toFixed(2)}h` : '未选' }}</span>
                <el-button class="bind-button" :disabled="!zentaoConfigured || state.fillReport.running || state.fillReport.submitting" :title="p.taskId ? `${p.taskName || '已绑定任务'}，点击管理绑定` : '为该项目绑定禅道任务'" @click="openBind(p.projectId)"><el-icon><Link /></el-icon><span>{{ p.taskId ? `禅道 #${p.taskId}` : '绑定禅道任务' }}</span></el-button>
              </div>
              <div v-if="expandedProjects.has(p.projectId)" class="project-work"><div class="project-work-title">{{ p.projectName }} · {{ p.commitCount }} 条提交</div><pre class="pwork">{{ p.work }}</pre></div>
            </div>
          </div>
          <div v-else class="collect-hint">{{ plan.identitiesMissing ? '请先配置本人身份' : `${plan.date} 没有你的提交记录，可改选日期后重新生成。` }}</div>
          <p v-if="skippedProjects.length" class="selection-hint">{{ skippedProjects.length }} 个项目未选，不计入本次工时与汉印占比。</p>
          <p v-if="dayProjects.length && !plan.planned.length" class="submit-hint">勾选项目后计算工时并生成提交汇总。</p>
        </section>

        <aside class="fill-summary">
          <h2>提交汇总</h2>
          <div class="summary-total"><span>{{ plan.timeAllocationError ? '所选项目最低需要' : '按提交量估算工时' }}</span><strong>{{ totalHours }} <small>h</small></strong></div>
          <el-tag v-if="plan.submittedAt" type="success" size="small" class="submitted-tag">已于 {{ plan.submittedAt }} 提交</el-tag>
          <section class="summary-section">
            <h3>禅道任务</h3>
            <div v-for="t in plan.tasks" :key="t.taskId" class="sumline">
              <div class="sum-name" :style="{ color: taskColor(t.taskId) }"><i class="task-dot" :style="{ background: taskColor(t.taskId) }" /><span class="task-color">#{{ t.taskId }}</span> {{ t.taskName || '任务已不在「我的任务」列表' }}</div>
              <div class="sum-meta"><span>{{ t.consumed }}h</span><span v-if="t.taskLeft !== null">剩余 {{ t.taskLeft }}h → {{ t.left }}h</span></div>
              <span v-if="t.existingToday?.count" class="update-hint">当日已有 {{ t.existingToday.count }} 条（{{ t.existingToday.consumed }}h），将更新</span>
            </div>
            <p v-if="!plan.tasks.length" class="summary-empty">{{ plan.planned.length ? '绑定项目后显示任务汇总' : '尚未选择填报项目' }}</p>
            <p v-if="unmatchedCount" class="submit-hint">{{ unmatchedCount }} 个项目待绑定</p>
          </section>
          <section class="summary-section">
            <h3>汉印工时填报</h3>
            <template v-if="plan.hpItems?.length">
              <div v-for="(item, i) in plan.hpItems" :key="i" class="hpline"><span>{{ item.ProjectName }}</span><span class="sum-meta">{{ item.TaskName }} · {{ item.Percent }}%<span v-if="isHpExisting(item)" class="update-hint"> · 已填，将更新</span></span></div>
              <p class="summary-empty">{{ plan.hpItems.length }} 条 · 占比合计 {{ hpPercentTotal }}%<template v-if="hpExistingCount"> · {{ hpExistingCount }} 条将更新</template></p>
            </template>
            <p v-else-if="plan.hpAllocationError" class="submit-hint">{{ plan.hpAllocationError }}</p>
            <p v-else class="summary-empty">{{ hanprintConfigured ? '暂无可写入的占比条目' : '未配置，本次只提交禅道' }}</p>
            <p v-if="hanprintConfigured && plan.tasks.length && plan.hpUnmatched?.length" class="submit-hint">未匹配汉印任务，仅写入禅道：#{{ plan.hpUnmatched.join('、#') }}</p>
            <p v-if="plan.hpZeroSkipped" class="summary-empty">{{ plan.hpZeroSkipped }} 个任务占比为 0%，不写入汉印。</p>
          </section>
        </aside>
      </div>

      <section class="fill-history">
        <el-tabs v-model="historyTab" class="history-tabs">
          <el-tab-pane label="提交记录" name="logs">
            <div class="history-head"><span class="history-meta">最近 {{ submitLogs.length }} 条记录</span></div>
            <el-alert v-if="logsError" type="error" :closable="false" :title="logsError"><el-button text @click="loadLogs">重试</el-button></el-alert>
            <el-table v-loading="logsLoading" :data="submitLogs" class="fill-log-table" row-key="at" max-height="280">
              <el-table-column label="提交时间" min-width="180"><template #default="{ row }">{{ (row.at || '').slice(0, 19) }}</template></el-table-column>
              <el-table-column label="禅道" width="120"><template #default="{ row }">{{ row.tasks?.length || 0 }}/{{ row.ztTotal || 0 }}</template></el-table-column>
              <el-table-column label="汉印" width="120"><template #default="{ row }">{{ row.hp?.error ? '失败' : row.hp?.sent ? `${row.hp.sent} 条` : '—' }}</template></el-table-column>
              <el-table-column label="状态" width="120"><template #default="{ row }"><span class="log-status" :class="row.failed ? 'is-error' : 'is-success'">{{ logStatus(row).text }}</span></template></el-table-column>
              <el-table-column label="备注" min-width="120" show-overflow-tooltip><template #default="{ row }">{{ row.error || row.hp?.error || '—' }}</template></el-table-column>
              <el-table-column label="操作" width="64" align="center"><template #default="{ row }">
                <el-dropdown trigger="click" :disabled="state.fillReport.submitting || state.fillReport.running || !!resubmitting || !!deleting" @command="(command) => command === 'retry' ? doResubmit(row) : doDeleteLog(row)">
                  <el-button text aria-label="提交记录操作" :loading="resubmitting === row.at || deleting === row.at"><el-icon><MoreFilled /></el-icon></el-button>
                  <template #dropdown><el-dropdown-menu><el-dropdown-item v-if="row.resubmittable" command="retry">重新提交</el-dropdown-item><el-dropdown-item command="delete" :divided="row.resubmittable">删除本地记录</el-dropdown-item></el-dropdown-menu></template>
                </el-dropdown>
              </template></el-table-column>
              <template #empty><div class="history-empty">暂无提交记录，完成填报后会保存在这里。</div></template>
            </el-table>
          </el-tab-pane>

          <el-tab-pane label="禅道工时记录" name="zentao">
            <div class="history-head">
              <span class="history-meta">共 {{ ztRecords.length }} 条 · 绑定与历史任务</span>
              <el-button text :loading="recordsLoading" @click="loadRecords">刷新</el-button>
            </div>
            <el-alert v-if="recordsError.zentao" type="error" :closable="false" :title="recordsError.zentao" />
            <el-table v-loading="recordsLoading" :data="ztRecords" class="fill-log-table" row-key="key" max-height="280">
              <el-table-column type="expand"><template #default="{ row }"><div class="record-work"><pre class="pwork">{{ row.work }}</pre></div></template></el-table-column>
              <el-table-column label="日期" width="120"><template #default="{ row }">{{ row.date }}</template></el-table-column>
              <el-table-column label="任务" min-width="220" show-overflow-tooltip><template #default="{ row }"><span class="task-cell" :style="{ color: taskColor(row.taskId) }"><i class="task-dot" :style="{ background: taskColor(row.taskId) }" /><span class="task-color">#{{ row.taskId }}</span> {{ row.taskName }}<span v-if="row.status" class="task-status" :class="`is-${row.status}`" :title="statusText(row.status)" :aria-label="statusText(row.status)"><el-icon><component :is="statusIcon(row.status)" /></el-icon></span></span></template></el-table-column>
              <el-table-column label="工时" width="100"><template #default="{ row }">{{ Number(row.consumed || 0).toFixed(2) }}h</template></el-table-column>
              <el-table-column label="说明" min-width="240" show-overflow-tooltip><template #default="{ row }">{{ firstLine(row.work) }}</template></el-table-column>
              <template #empty><div class="history-empty">暂无禅道工时记录</div></template>
            </el-table>
          </el-tab-pane>

          <el-tab-pane label="汉印工时记录" name="hanprint">
            <div class="history-head">
              <span class="history-meta">近 {{ recordsDays }} 天 · 共 {{ hpRecords.length }} 条</span>
              <el-button text :loading="recordsLoading" @click="loadRecords">刷新</el-button>
            </div>
            <el-alert v-if="recordsError.hanprint" type="error" :closable="false" :title="recordsError.hanprint" />
            <el-table v-loading="recordsLoading" :data="hpRecords" class="fill-log-table" :row-key="(row) => `${row.date}-${row.taskId}-${row.percent}`" max-height="280">
              <el-table-column label="日期" width="120"><template #default="{ row }">{{ row.date }}</template></el-table-column>
              <el-table-column label="项目" min-width="180" show-overflow-tooltip><template #default="{ row }">{{ row.projectName }}</template></el-table-column>
              <el-table-column label="任务" min-width="220" show-overflow-tooltip><template #default="{ row }"><span class="task-cell"><i class="task-dot" :style="{ background: taskColor(row.taskId) }" /><span class="task-color" :style="{ color: taskColor(row.taskId) }">{{ row.taskName || row.taskId }}</span></span></template></el-table-column>
              <el-table-column label="占比" width="100"><template #default="{ row }">{{ row.percent }}%</template></el-table-column>
              <template #empty><div class="history-empty">暂无汉印工时记录</div></template>
            </el-table>
          </el-tab-pane>
        </el-tabs>
      </section>
    </div>

    <footer v-if="plan" class="fill-actions">
      <span class="action-hint" :class="{ 'is-warning': unmatchedCount }"><el-icon><Warning v-if="unmatchedCount" /><InfoFilled v-else /></el-icon>{{ unmatchedCount ? `还有 ${unmatchedCount} 个项目待绑定，绑定后可提交` : plan.submittedAt ? `已于 ${plan.submittedAt} 提交` : '预览仅检查提交内容，不会写入平台' }}</span>
      <el-button :disabled="!plan.planned.length || state.fillReport.running || planTimeChanged" @click="copyReport"><el-icon><CopyDocument /></el-icon><span>复制报告</span></el-button>
      <el-button :disabled="!canSubmit" @click="submitFill(true)"><el-icon><View /></el-icon><span>预览提交</span></el-button>
      <el-button type="primary" :disabled="!canSubmit || !!plan.submittedAt" :loading="state.fillReport.submitting" @click="submitFill(false)"><el-icon><Position /></el-icon><span>{{ plan.submittedAt ? '已提交' : '一键提交' }}</span></el-button>
    </footer>

    <el-drawer v-model="bindDialog.visible" :title="bindDialog.boundTaskId ? '管理任务绑定' : '绑定禅道任务'" size="480px" class="fill-bind-drawer">
      <div class="bind-project-name">{{ bindDialog.projectName }}</div>
      <p class="bind-hint">绑定后在后续填报中自动沿用，可随时更换。</p>
      <el-input v-model="bindSearch" clearable placeholder="搜索任务名称或编号" aria-label="搜索禅道任务"><template #prefix><el-icon><Search /></el-icon></template></el-input>
      <el-select v-model="bindStatus" class="bind-status" aria-label="任务状态"><el-option label="全部任务" value="all" /><el-option label="进行中" value="doing" /><el-option label="已完成（近一个月）" value="finished" /></el-select>
      <div v-loading="bindDialog.loading" ref="bindTaskList" class="bind-tasks" role="radiogroup" aria-label="禅道任务" @keydown="moveBindTaskFocus">
        <button v-for="t in filteredBindTasks" :key="t.id" type="button" class="bind-task" :class="{ 'is-selected': bindDialog.taskId === t.id }" role="radio" :aria-checked="bindDialog.taskId === t.id" @click="bindDialog.taskId = t.id">
          <span class="task-radio" /><span class="task-description"><strong>#{{ t.id }} {{ t.name }}</strong><span class="task-meta"><span class="task-status" :class="`is-${t.status || 'unknown'}`" :title="statusText(t.status)" :aria-label="statusText(t.status)"><el-icon><component :is="statusIcon(t.status)" /></el-icon></span>{{ taskMeta(t) }}</span></span>
        </button>
        <p v-if="!bindDialog.loading && !filteredBindTasks.length" class="collect-hint">{{ bindSearch ? '没有匹配的任务' : '暂无可绑定任务，请检查禅道任务与账号配置。' }}</p>
      </div>
      <p v-if="bindDialog.taskId" class="bind-selection">已选择 #{{ bindDialog.taskId }} {{ selectedBindTask?.name || '' }}</p>
      <p v-if="bindDialog.boundTaskId" class="bind-hint">解除绑定后，该项目需重新绑定才能填报。</p>
      <template #footer><el-button v-if="bindDialog.boundTaskId" text type="danger" @click="doUnbind">解除绑定</el-button><el-button @click="bindDialog.visible = false">取消</el-button><el-button type="primary" :disabled="!bindDialog.taskId" @click="doBind"><el-icon><Link /></el-icon><span>确认绑定</span></el-button></template>
    </el-drawer>
    <el-dialog v-model="previewDialog.visible" title="提交预览 · 尚未写入平台" width="720" top="6vh"><pre class="preview-content">{{ previewDialog.content }}</pre></el-dialog>
  </div>
</template>
<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowUp } from '@element-plus/icons-vue'
import { state } from '../store'
import { useTopbarReady } from '../composables/useTopbarReady'
import { todayStr } from '../utils/date'
import { toPlain } from '../utils/ipc'
import { reposForProject } from '../utils/project-context'
import { useProjects } from '../composables/useProjects'

const emit = defineEmits(['navigate'])
const { loadProjects } = useProjects()
const topbarReady = useTopbarReady()

/** 跨视图保留：所选项目存共享状态，切换视图再回来不丢 */
const selectedProjectIds = computed({
  get: () => state.fillReport.selectedIds || [],
  set: (v) => { state.fillReport.selectedIds = v || [] },
})
const bindings = ref({})
const bindDialog = ref({ visible: false, projectId: '', projectName: '', taskId: null, boundTaskId: null, options: [], loading: false })
const bindSearch = ref('')
const bindStatus = ref('all')
const bindTaskList = ref(null)
const selectedBindTask = computed(() => bindDialog.value.options.find((task) => task.id === bindDialog.value.taskId))
const filteredBindTasks = computed(() => {
  const search = bindSearch.value.trim().toLocaleLowerCase()
  return (bindDialog.value.options || []).filter((task) =>
    (!search || `${task.id} ${task.name}`.toLocaleLowerCase().includes(search)) &&
    (bindStatus.value === 'all' || (bindStatus.value === 'finished' ? task.finished : !task.finished)),
  )
})
function moveBindTaskFocus(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !filteredBindTasks.value.length) return
  event.preventDefault()
  const tasks = filteredBindTasks.value
  const index = tasks.findIndex((task) => task.id === bindDialog.value.taskId)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tasks.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + tasks.length) % tasks.length
  bindDialog.value.taskId = tasks[next].id
  bindTaskList.value?.querySelectorAll('button')[next]?.focus()
}
const previewDialog = ref({ visible: false, content: '' })
/** 提交记录（fill-log 留痕）与按记录重新提交 / 删除记录 */
const submitLogs = ref([])
const logsLoading = ref(false)
const logsError = ref('')
const resubmitting = ref('')
const deleting = ref('')
/** 底部区域页签：提交记录（本机留痕）/ 平台侧的禅道、汉印工时记录（只读，懒加载） */
const historyTab = ref('logs')
const ztRecords = ref([])
const hpRecords = ref([])
const recordsDays = ref(7)
const recordsLoading = ref(false)
const recordsError = ref({ zentao: '', hanprint: '' })
const recordsLoaded = ref(false)
/** 生成/重算进行中收到的重算请求：结束后补跑一次 */
let pendingRecompute = false

const ZT_STATUS_TEXT = { wait: '未开始', doing: '进行中', done: '已完成', pause: '已暂停', cancel: '已取消', closed: '已关闭' }
function statusText(s) { return ZT_STATUS_TEXT[s] || s || '-' }
/** 任务状态图标：已完成/已关闭的任务仍可补填工时，状态只用小图标表示（悬停看文字），不占说明位置 */
const ZT_STATUS_ICON = {
  wait: 'Clock',
  doing: 'VideoPlay',
  done: 'CircleCheck',
  closed: 'CircleCheckFilled',
  pause: 'VideoPause',
  cancel: 'CircleClose',
}
function statusIcon(s) { return ZT_STATUS_ICON[s] || 'QuestionFilled' }
/** 选项右侧说明：状态由图标承载，这里只给剩余工时或完成时间 */
function taskMeta(t) {
  if (t.finished) return t.finishedAt ? `完成于 ${t.finishedAt}` : ''
  return `剩余 ${t.left}h`
}

const dateShortcuts = [
  { text: '今天', value: new Date() },
  { text: '昨天', value: new Date(Date.now() - 86400000) },
]

/** 跨视图保留：日期与计划存共享状态，切换视图再回来不丢 */
const fillDate = computed({
  get: () => state.fillReport.date || todayStr(),
  set: (v) => { state.fillReport.date = v },
})
/** 上班时间候选：06:00–21:00 每 30 分钟，与原来的时间选择器范围一致 */
const START_TIME_VALUES = (() => {
  const values = []
  for (let minutes = 6 * 60; minutes <= 21 * 60; minutes += 30) {
    values.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`)
  }
  return values
})()
const START_TIME_USAGE_KEY = 'fill-report:start-time-usage'

/** 使用次数只存本机，用于把最常选的上班时间排到最前面；存不下时退化为时间顺序 */
function readStartTimeUsage() {
  try {
    const raw = JSON.parse(window.localStorage?.getItem(START_TIME_USAGE_KEY) || '{}')
    const usage = {}
    for (const value of START_TIME_VALUES) {
      const count = Number(raw?.[value])
      if (Number.isFinite(count) && count > 0) usage[value] = count
    }
    return usage
  } catch {
    return {}
  }
}
const startTimeUsage = ref(readStartTimeUsage())
function rememberStartTime(value) {
  if (!START_TIME_VALUES.includes(value)) return
  startTimeUsage.value = { ...startTimeUsage.value, [value]: (startTimeUsage.value[value] || 0) + 1 }
  try { window.localStorage?.setItem(START_TIME_USAGE_KEY, JSON.stringify(startTimeUsage.value)) } catch { /* 存不下只影响排序 */ }
}
/** 下拉顺序：按使用次数降序，次数相同保持时间顺序；最常选的前三个各用一种底色 */
const startTimeOptions = computed(() => {
  const ranked = START_TIME_VALUES
    .map((value, index) => ({ value, index, count: startTimeUsage.value[value] || 0 }))
    .sort((a, b) => b.count - a.count || a.index - b.index)
  let tone = 0
  return ranked.map((item) => ({ value: item.value, tone: item.count > 0 && tone < 3 ? ++tone : 0 }))
})

/** 实际上班时间（默认取设置页配置，可按天临时调整；进页面、改日期时按北森首打卡自动带出） */
const startTime = computed({
  get: () => state.fillReport.startTime || (state.config.zentao?.workStart || '08:30'),
  set: (v) => { state.fillReport.startTime = v },
})

/** 手动选择上班时间：当天以此为准，不再被北森首打卡覆盖 */
function pickStartTime(value) {
  rememberStartTime(value)
  state.fillReport.startTimePickedFor = fillDate.value
  state.fillReport.startTimeAuto = null
}
/**
 * 按填报日期读北森首打卡，自动带出对应的上班时间档位。
 * 当天手动选过、或已带出过当天的值时跳过；读不到（未连接北森、当天还没有首打卡）时
 * 沿用默认值且不提示——填报不依赖北森。前一天自动带出的值不沿用到新日期。
 */
let firstCardRequest = 0
async function autoStartTime() {
  const date = fillDate.value
  const picked = () => state.fillReport.startTimePickedFor === date && !!state.fillReport.startTime
  if (picked() || state.fillReport.startTimeAuto?.date === date) return
  if (state.fillReport.startTimeAuto || state.fillReport.startTimePickedFor) {
    state.fillReport.startTime = ''
    state.fillReport.startTimePickedFor = ''
    state.fillReport.startTimeAuto = null
  }
  const request = ++firstCardRequest
  let r = null
  try { r = await window.gitReport?.fillFirstCard(date) } catch { return }
  // 请求期间改了日期或手动选了时间：这次结果作废
  if (request !== firstCardRequest || date !== fillDate.value || picked()) return
  if (!r?.ok || !r.startTime) return
  state.fillReport.startTime = r.startTime
  state.fillReport.startTimePickedFor = ''
  state.fillReport.startTimeAuto = { date, card: r.firstCard }
}
/** 自动带出时悬停可见首打卡原值，便于核对档位取整 */
const startTimeTitle = computed(() => {
  const auto = state.fillReport.startTimeAuto
  return auto && auto.date === fillDate.value ? `北森首打卡 ${auto.card}` : ''
})
/**
 * 下班/加班结束时间（留空则取点击「生成报告」的当前时刻，与填报日期无关）。
 * 早于上班时间时按次日跨夜计算——例如昨天 08:30 上班、今天凌晨 00:30 收工，
 * 选昨天日期 + 填 00:30 即 15h。
 */
const endTime = computed({
  get: () => state.fillReport.endTime || '',
  set: (v) => { state.fillReport.endTime = v || '' },
})
const endPlaceholder = '下班（现在）'

function hmOf(s) {
  const [h, m] = String(s || '').split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}
function nowHM() {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
/** 与主进程 distributeByProject 同口径：区间分钟数扣午休、0.5h 向下取整 */
function previewMinutes(start, end, crossDay) {
  const s = hmOf(start)
  let e = hmOf(end)
  if (crossDay) e += 24 * 60
  if (e <= s) return 0
  const lunchS = hmOf(state.config.zentao?.lunchStart || '12:00')
  const lunchE = hmOf(state.config.zentao?.lunchEnd || '13:00')
  return (e - s) - Math.max(0, Math.min(e, lunchE) - Math.max(s, lunchS))
}
/** 工具条实时预览：区间与预计工时，让跨夜/误填立刻可见 */
const rangePreview = computed(() => {
  const start = startTime.value || '08:30'
  const end = effectiveEnd()
  const crossDay = effectiveCrossDay()
  const min = previewMinutes(start, end, crossDay)
  const hours = (Math.floor(min / 30) * 30 / 60).toFixed(1)
  return `${start}–${crossDay ? '次日 ' : ''}${end} · 预计 ${hours}h`
})
const plan = computed(() => state.fillReport.plan)
const samePlanDate = computed(() => plan.value?.date === fillDate.value)

/**
 * 重算用的终点：显式填写优先，留空时沿用计划里已解析的终点。
 * 留空语义是「生成那一刻」，只解析一次——否则每次重算都取当前时刻，工时随挂机时间悄悄变多。
 */
function effectiveEnd() {
  return endTime.value || (samePlanDate.value && plan.value.rangeEnd) || nowHM()
}
/** 跨夜判定：显式填写的终点早于上班时间才是用户表达的「次日」；终点留空时沿用上次判定 */
function effectiveCrossDay() {
  const start = startTime.value || '08:30'
  if (endTime.value) return hmOf(endTime.value) < hmOf(start)
  return samePlanDate.value ? !!plan.value.crossDay : hmOf(effectiveEnd()) < hmOf(start)
}

const zentaoConfigured = computed(() => {
  const zt = state.config.zentao || {}
  return !!(zt.baseUrl && zt.account && zt.pwdConfigured)
})
const hanprintConfigured = computed(() => {
  const hp = state.config.hanprint || {}
  return !!(hp.baseUrl && hp.account && hp.pwdConfigured)
})
const identitiesMissing = computed(() => !(state.config.identities || []).length)

/** 可填报项目：附带其覆盖的仓库数（0 时禁止选择） */
const fillableProjects = computed(() =>
  state.projects.items
    .filter((p) => p.localPath)
    .map((p) => ({ ...p, repoCount: reposForProject(p, state.discoveredRepos).length })),
)

const canGenerate = computed(() => !!(fillDate.value && !state.fillReport.submitting && fillableProjects.value.some((p) => p.repoCount > 0)))
const planTimeChanged = computed(() => plan.value && (
  !samePlanDate.value
  || plan.value.rangeStart !== startTime.value || plan.value.rangeEnd !== effectiveEnd()
  || !!plan.value.crossDay !== effectiveCrossDay()
  || plan.value.workConfig?.lunchStart !== (state.config.zentao?.lunchStart || '12:00')
  || plan.value.workConfig?.lunchEnd !== (state.config.zentao?.lunchEnd || '13:00')
))
const canSubmit = computed(() => !!(plan.value && plan.value.tasks.length && !state.fillReport.submitting
  && !state.fillReport.running && !planTimeChanged.value && !plan.value.timeAllocationError && !plan.value.ztError
  && !plan.value.hpAllocationError && !unmatchedCount.value && zentaoConfigured.value))
const unmatchedCount = computed(() => (plan.value ? plan.value.planned.filter((p) => !p.taskId).length : 0))
/** 当天有提交的全部项目（生成报告后由主进程带回），勾选决定哪些计入填报 */
const dayProjects = computed(() => {
  const p = plan.value
  if (!p) return []
  return Array.isArray(p.dayProjects) ? p.dayProjects : p.planned
})
const skippedProjects = computed(() => dayProjects.value.filter((p) => !p.selected))
const expandedProjects = ref(new Set())
watch(() => dayProjects.value.map((p) => p.projectId).join(','), () => {
  const ids = new Set(dayProjects.value.map((p) => p.projectId))
  const next = new Set([...expandedProjects.value].filter((id) => ids.has(id)))
  if (!next.size && dayProjects.value.length) next.add(dayProjects.value[0].projectId)
  expandedProjects.value = next
}, { immediate: true })
function toggleProjectDetail(projectId) {
  const next = new Set(expandedProjects.value)
  next.has(projectId) ? next.delete(projectId) : next.add(projectId)
  expandedProjects.value = next
}
function locateUnbound() {
  const project = dayProjects.value.find((p) => p.selected && !p.taskId)
  if (project) openBind(project.projectId)
}
const totalHours = computed(() =>
  plan.value ? (Math.round(plan.value.planned.reduce((s, p) => s + p.hours, 0) * 100) / 100).toFixed(2) : '0.00',
)
const hpPercentTotal = computed(() =>
  plan.value && Array.isArray(plan.value.hpItems)
    ? plan.value.hpItems.reduce((s, item) => s + (item.Percent || 0), 0)
    : 0,
)
const hpExistingCount = computed(() => {
  const p = plan.value
  if (!p || !Array.isArray(p.hpExisting) || !Array.isArray(p.hpItems)) return 0
  return p.hpItems.filter((item) => p.hpExisting.some((e) => e.taskId === String(item.TaskId))).length
})
const ztExistingCount = computed(() =>
  plan.value ? (plan.value.tasks || []).filter((t) => t.existingToday && t.existingToday.count).length : 0,
)

function isHpExisting(item) {
  const p = plan.value
  if (!p || !Array.isArray(p.hpExisting)) return false
  return p.hpExisting.some((e) => e.taskId === String(item.TaskId))
}

/**
 * 勾选变化 → 按新的项目子集重算工时与汉印占比（复用上次采集，不重复跑 git 与平台接口）。
 * 与当前计划一致的选择（含计划写回）直接跳过，避免自我触发。
 */
const stopSelectionWatch = watch(
  () => state.fillReport.selectedIds,
  (v) => {
    if (!plan.value || !Array.isArray(v)) return
    if (JSON.stringify(v) === JSON.stringify(plan.value.selectedIds || [])) return
    recomputePlan()
  },
)

/** 只在同一天复用采集。若切页中断了防抖或改过午休，重新进入时补算。 */
let timeWatchTimer = null
watch([fillDate, startTime, endTime, () => state.config.zentao?.lunchStart, () => state.config.zentao?.lunchEnd], () => {
  clearTimeout(timeWatchTimer)
  if (state.fillReport.running) { pendingRecompute = true; return }
  if (!samePlanDate.value || !planTimeChanged.value) return
  timeWatchTimer = setTimeout(() => {
    if (planTimeChanged.value) recomputePlan()
  }, 300)
}, { immediate: true })
onBeforeUnmount(() => {
  firstCardRequest += 1
  clearTimeout(timeWatchTimer)
})

/** 改填报日期 → 按新日期的北森首打卡重新带出上班时间 */
watch(fillDate, () => { void autoStartTime() })

onMounted(async () => {
  loadProjects()
  loadLogs()
  void autoStartTime()
  try {
    bindings.value = await window.gitReport.fillBindings()
  } catch { /* noop */ }
})

/** 提交记录面板：时间 + 状态 + 分项计数 + 错误原文；失败记录可按存档载荷重放，记录可删除 */
async function loadLogs() {
  logsLoading.value = true
  logsError.value = ''
  try {
    const r = await window.gitReport.fillLog(20)
    if (r.ok) submitLogs.value = r.entries || []
    else logsError.value = r.error || '提交记录加载失败，请重试。'
  } catch { logsError.value = '提交记录加载失败，请重试。' }
  finally { logsLoading.value = false }
}

function logStatus(log) {
  return log.failed ? { type: 'danger', text: '失败' } : { type: 'success', text: '成功' }
}

/**
 * 平台侧工时记录（只读）：两个记录页签共用一次查询——禅道按已绑定任务查、汉印按日查。
 * 首次切到记录页签时拉取，之后用「刷新」手动重取；平台错误按列展示，已取到的记录照常显示。
 */
async function loadRecords() {
  if (recordsLoading.value) return
  recordsLoading.value = true
  try {
    const r = await window.gitReport.fillRecords({ date: fillDate.value })
    if (!r.ok) {
      const message = r.error || '工时记录加载失败'
      recordsError.value = { zentao: message, hanprint: message }
      return
    }
    ztRecords.value = (r.zt?.records || []).map((x, i) => ({ ...x, key: `${x.date}-${x.taskId}-${i}` }))
    hpRecords.value = r.hp?.records || []
    recordsDays.value = r.days || recordsDays.value
    recordsError.value = { zentao: r.zt?.error || '', hanprint: r.hp?.error || '' }
    recordsLoaded.value = true
  } catch (e) {
    const message = `工时记录加载失败：${e?.message || e}`
    recordsError.value = { zentao: message, hanprint: message }
  } finally {
    recordsLoading.value = false
  }
}

/** 提交/重新提交成功后平台记录已变化：记录页签可见时重取，否则等下次切换 */
function refreshRecordsIfActive() {
  if (historyTab.value !== 'logs') loadRecords()
}

/** 多行工作说明在表格里只呈现首行，全文在展开行查看 */
function firstLine(text) {
  return String(text || '').split('\n').find((line) => line.trim()) || ''
}

/**
 * 任务配色：同一个禅道任务在提交汇总与两个记录页签里是同一个颜色。
 * 颜色按当前已知任务 ID 升序分配（绑定任务为主，记录里的任务并入），最多 8 色循环；
 * 任务集合不变时分配结果稳定，切换页签不会换色。
 */
const TASK_COLOR_COUNT = 8
const taskColorMap = computed(() => {
  const ids = new Set()
  const add = (value) => {
    const id = Number(value)
    if (Number.isFinite(id) && id > 0) ids.add(id)
  }
  for (const b of Object.values(bindings.value || {})) add(b && b.taskId)
  for (const t of plan.value?.tasks || []) add(t.taskId)
  for (const p of dayProjects.value) add(p.taskId)
  for (const r of ztRecords.value) add(r.taskId)
  for (const r of hpRecords.value) add(r.taskId)
  const map = new Map()
  ;[...ids].sort((a, b) => a - b).forEach((id, i) => map.set(id, i % TASK_COLOR_COUNT))
  return map
})

function taskColor(taskId) {
  const index = taskColorMap.value.get(Number(taskId))
  return `var(--task-c${(index === undefined ? 0 : index) + 1})`
}

/** 首次切到记录页签才向平台取数：打开页面不额外打平台接口 */
watch(historyTab, (tab) => {
  if (tab !== 'logs' && !recordsLoaded.value) loadRecords()
})

/** 按留痕记录重新提交：重放当时存档的载荷；禅道/汉印已有记录按 ID 复用更新覆盖，不重复写入 */
async function doResubmit(log) {
  if (state.fillReport.submitting || state.fillReport.running) return
  try {
    await ElMessageBox.confirm(
      `重新提交 ${log.date} 的填报（禅道 ${log.ztTotal} 个任务${log.hp && log.hp.sent ? `、汉印 ${log.hp.sent} 条` : ''}）？汉印占比按 5% 档位处理，已有记录会更新覆盖。`,
      '重新提交',
      { type: 'warning', confirmButtonText: '提交', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  if (state.fillReport.submitting || state.fillReport.running) return
  resubmitting.value = log.at
  state.fillReport.submitting = true
  try {
    let r = await window.gitReport.fillResubmit(log.at)
    if (!r.ok && r.code === 'leftovers' && Array.isArray(r.leftovers) && r.leftovers.length) {
      if (!await confirmCleanupLeftovers(r.leftovers)) return
      r = await window.gitReport.fillResubmit(log.at, { cleanupLeftovers: true })
    }
    if (!r.ok) {
      ElMessage.error(r.error || '重新提交失败')
      return
    }
    if (r.historyError) ElMessage.warning({ message: r.historyError, duration: 8000 })
    const updated = r.results.reduce((s, x) => s + (x.updated || 0), 0)
    const appended = r.results.reduce((s, x) => s + (x.appended || 0), 0)
    const ztText = `禅道 ${r.results.length} 个任务（更新 ${updated} 行 / 新增 ${appended} 行）`
    if (r.hp && r.hp.error) {
      ElMessage.warning({ message: `禅道已提交（${ztText}）；汉印提交失败：${r.hp.error}。可再次重新提交，已写入部分只会更新覆盖`, duration: 8000 })
    } else {
      ElMessage.success(`已重新提交：${ztText}${r.hp ? `，汉印 ${r.hp.updated + r.hp.appended} 条（更新 ${r.hp.updated} / 新增 ${r.hp.appended}）` : ''}`)
    }
    if (plan.value && plan.value.date === log.date) {
      state.fillReport.plan = { ...plan.value, submittedAt: new Date().toTimeString().slice(0, 5) }
    }
    refreshRecordsIfActive()
  } catch (e) {
    ElMessage.error(`重新提交失败：${e?.message || e}`)
  } finally {
    resubmitting.value = ''
    state.fillReport.submitting = false
    loadLogs()
  }
}

/** 删除一条提交记录：只清本机留痕，平台上已写入的工时不受影响 */
async function doDeleteLog(log) {
  try {
    await ElMessageBox.confirm(`删除 ${(log.at || '').slice(0, 19)} 这条提交记录？`, '删除记录', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  deleting.value = log.at
  try {
    const r = await window.gitReport.fillLogDelete(log.at)
    if (!r.ok) {
      ElMessage.error(r.error || '删除记录失败')
      return
    }
    ElMessage.success('已删除这条提交记录')
  } catch (e) {
    ElMessage.error(`删除记录失败：${e?.message || e}`)
  } finally {
    deleting.value = ''
    loadLogs()
  }
}

/** 传给主进程的项目清单：全部可填报项目（生成阶段不再要求先勾选） */
function allProjectsPayload() {
  return fillableProjects.value
    .filter((p) => p.repoCount > 0)
    .map((p) => ({ id: p.id, name: p.name, repos: reposForProject(p, state.discoveredRepos).map((r) => r.path) }))
}

/** 写入计划结果；selectedIds 落定为显式数组（此后不再套用默认选中） */
function applyPlan(r) {
  state.fillReport.plan = r
  if (Array.isArray(r.selectedIds)) state.fillReport.selectedIds = r.selectedIds
  bindings.value = { ...bindings.value, ...r.bindings }
}

/** 勾选/取消勾选某个项目（明细行复选框与顶部下拉共用同一份选择） */
function toggleProject(projectId, checked) {
  const cur = Array.isArray(state.fillReport.selectedIds) ? [...state.fillReport.selectedIds] : []
  state.fillReport.selectedIds = checked
    ? [...new Set([...cur, projectId])]
    : cur.filter((id) => id !== projectId)
}

/**
 * 用「当前工具条时间 + 上次采集的数据」重算工时与汉印占比（不重跑 git 与平台接口）。
 * 勾选项目与上下班时间的改动都走这里：两处口径必须一致，否则改完时间再勾项目会退回旧工时。
 */
async function recomputePlan() {
  const p = plan.value
  if (!samePlanDate.value) return
  // 生成/重算进行中：记下待跑标记，结束后补跑，避免调整被静默吞掉
  if (state.fillReport.running) { pendingRecompute = true; return }
  state.fillReport.running = true
  try {
    const payload = {
      date: p.date,
      startTime: startTime.value,
      endTime: effectiveEnd(), // 终点留空时沿用计划里的终点，不随重算时刻漂移
      projects: allProjectsPayload(),
      selectedIds: state.fillReport.selectedIds,
      reuse: true, // 复用上次采集：改时间 / 改勾选都不重跑 git / 禅道 / 汉印
    }
    if (!endTime.value) payload.crossDay = effectiveCrossDay()
    const r = await window.gitReport.fillPlan(toPlain(payload))
    if (payload.date !== fillDate.value) return
    if (r.ok) applyPlan(r)
    else failRecompute(r.error)
  } catch (err) {
    failRecompute(err && err.message)
  } finally {
    state.fillReport.running = false
    if (pendingRecompute) { pendingRecompute = false; recomputePlan() }
  }
}

/**
 * 重算失败：勾选回退到计划里的口径并提示。
 * 不回退会留下「界面工时/占比是旧值、勾选是新值」的状态，提交时按 plan 取数，
 * 用户以为改掉了实际没有——填报数据直接落到平台，不能静默。
 */
function failRecompute(reason) {
  const current = plan.value
  if (current && Array.isArray(current.selectedIds)) state.fillReport.selectedIds = [...current.selectedIds]
  ElMessage.error(`重算失败，已保留上次计划${reason ? `：${reason}` : ''}`)
}

async function generate() {
  if (state.fillReport.running || state.fillReport.submitting) return
  const date = fillDate.value
  // 页面开着放了一天才来生成：先把当天刚打上的首打卡带进上班时间
  await autoStartTime()
  if (date !== fillDate.value || state.fillReport.running || state.fillReport.submitting) return
  rememberStartTime(startTime.value)
  pendingRecompute = false
  state.fillReport.running = true
  try {
    const payload = {
      date,
      startTime: startTime.value,
      endTime: endTime.value,
      projects: allProjectsPayload(),
      selectedIds: state.fillReport.selectedIds, // null=从未选择过 → 由主进程默认选中已绑定项目
    }
    const r = await window.gitReport.fillPlan(toPlain(payload))
    if (payload.date !== fillDate.value) return
    if (!r.ok) {
      ElMessage.error(r.error || '生成失败')
      return
    }
    applyPlan(r)
    if (!r.dayProjects.length && !r.identitiesMissing) {
      ElMessage.warning(`${r.date} 没有你的提交记录`)
    }
    if (r.ztError && zentaoConfigured.value) {
      ElMessage.warning(`禅道任务获取失败：${r.ztError}`)
    }
  } catch (e) {
    ElMessage.error(`生成失败：${e?.message || e}`)
  } finally {
    state.fillReport.running = false
    // 生成期间改过时间/勾选：按当前的工具条取值补算一次
    if (pendingRecompute) { pendingRecompute = false; recomputePlan() }
  }
}

/** 打开绑定弹窗；任务列表优先用计划带回的，缺失时现拉 */
async function openBind(projectId) {
  if (state.fillReport.running || state.fillReport.submitting) return
  bindSearch.value = ''
  bindStatus.value = 'all'
  const project = state.projects.items.find((p) => p.id === projectId)
  const bound = bindings.value[projectId]
  bindDialog.value = {
    visible: true,
    projectId,
    projectName: project?.name || projectId,
    taskId: bound ? bound.taskId : (plan.value?.suggested?.[projectId] || null),
    boundTaskId: bound ? bound.taskId : null,
    // 任务选择列表：进行中 + 近一个月完成的（完成后仍可能要补填工时）
    options: plan.value?.ztTaskOptions || plan.value?.ztTasks || [],
    loading: false,
  }
  if (!bindDialog.value.options.length) {
    const requestDialog = bindDialog.value
    requestDialog.loading = true
    try {
      const r = await window.gitReport.fillZtTasks()
      if (bindDialog.value !== requestDialog) return
      if (r.ok) requestDialog.options = r.tasks
      else ElMessage.error(r.error || '禅道任务获取失败')
    } catch (e) {
      if (bindDialog.value === requestDialog) ElMessage.error(`禅道任务获取失败：${e?.message || e}`)
    } finally {
      requestDialog.loading = false
    }
  }
}

async function doBind() {
  const { projectId, taskId } = bindDialog.value
  if (!projectId || !taskId) return
  const task = bindDialog.value.options.find((t) => t.id === taskId)
  const r = await window.gitReport.fillBind(projectId, taskId, task ? task.name : '')
  if (!r.ok) {
    ElMessage.error(r.error || '绑定失败')
    return
  }
  bindings.value = { ...bindings.value, [projectId]: r.binding }
  bindDialog.value.visible = false
  ElMessage.success(`已绑定 #${taskId} ${task ? task.name : ''}，后续填报自动关联`)
  // 绑定影响任务匹配与汇总，重新生成报告以刷新
  if (plan.value) generate()
}

/** 解除项目与禅道任务的绑定；下拉、明细行、绑定弹窗三处共用 */
async function unbindProject(projectId) {
  if (!projectId) return
  const name = state.projects.items.find((p) => p.id === projectId)?.name || projectId
  try {
    const r = await window.gitReport.fillUnbind(projectId)
    if (r && r.ok === false) {
      ElMessage.error('解除绑定失败')
      return
    }
  } catch (e) {
    ElMessage.error(`解除绑定失败：${e?.message || e}`)
    return
  }
  const next = { ...bindings.value }
  delete next[projectId]
  bindings.value = next
  if (bindDialog.value.projectId === projectId) {
    bindDialog.value.visible = false
    bindDialog.value.taskId = null
    bindDialog.value.boundTaskId = null
  }
  ElMessage.success(`已解除「${name}」的禅道任务绑定`)
  // 绑定影响任务匹配与汇总，重新生成报告以刷新
  if (plan.value) generate()
}

async function doUnbind() {
  await unbindProject(bindDialog.value.projectId)
}

/** 本次未包含的旧工时：平台 + 任务编号 + 计划里的项目名 + 条数/工时或占比 */
function leftoverLines(leftovers) {
  const dayProjects = plan.value?.dayProjects || []
  return (leftovers || []).map((item) => {
    const project = dayProjects.find((p) => String(p.taskId) === String(item.taskId))
    const amount = item.platform === 'hanprint' ? `${item.count} 条 · ${item.percent}%` : `${item.count} 条 · ${item.hours}h`
    const platform = item.platform === 'hanprint' ? '汉印' : '禅道'
    return `${platform} #${item.taskId}${project?.projectName ? ` ${project.projectName}` : ''} · ${amount}`
  })
}

/** 确认清理本工具今日写入、本次未包含的旧工时（删除不可恢复，主进程只删内容/工时完全匹配的记录） */
async function confirmCleanupLeftovers(leftovers) {
  try {
    await ElMessageBox.confirm(
      `以下任务今日已有本工具写入的记录：\n${leftoverLines(leftovers).join('\n')}\n\n继续提交会先删除这些记录，再按本次勾选写入。删除后无法恢复。`,
      '清理旧工时',
      { type: 'warning', confirmButtonText: '删除并提交', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger', customClass: 'fill-cleanup-confirm' },
    )
    return true
  } catch {
    return false
  }
}

async function submitFill(preview) {
  if (state.fillReport.submitting || state.fillReport.running) return
  const p = plan.value
  if (!p) return
  if (planTimeChanged.value || p.timeAllocationError || p.hpAllocationError) {
    ElMessage.warning(planTimeChanged.value ? '日期或工作时段已变化，请核对并重新生成计划' : p.timeAllocationError || p.hpAllocationError)
    return
  }
  if (unmatchedCount.value) {
    ElMessage.warning(`有 ${unmatchedCount.value} 条提交未绑定禅道任务，请先绑定`)
    return
  }
  const tasks = p.tasks.map((t) => ({ taskId: t.taskId, taskName: t.taskName, rows: t.rows }))
  const hpItems = Array.isArray(p.hpItems) ? p.hpItems : []
  if (!preview) {
    const hpText = hpItems.length
      ? `，同时向汉印提交 ${hpItems.length} 条占比记录`
      : (hanprintConfigured.value
        ? `；注意：本次没有可写入汉印的占比条目${p.hpError ? `（${p.hpError}）` : '（任务未匹配或占比为 0%）'}，将只写禅道`
        : '')
    const existText = ztExistingCount.value || hpExistingCount.value
      ? `；当日已有记录将更新覆盖（禅道 ${ztExistingCount.value} 个任务、汉印 ${hpExistingCount.value} 条）`
      : ''
    try {
      await ElMessageBox.confirm(
        `将向 ${tasks.length} 个禅道任务写入 ${p.date} 共 ${totalHours.value} 小时工时${hpText}${existText}，是否继续？`,
        '确认提交',
        { type: 'warning', confirmButtonText: '提交', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }
  if (state.fillReport.submitting || state.fillReport.running || p !== plan.value || planTimeChanged.value) return
  state.fillReport.submitting = true
  try {
    const workWindow = { startTime: p.rangeStart, endTime: p.rangeEnd, crossDay: !!p.crossDay, ...p.workConfig }
    const payload = { date: p.date, tasks, dryRun: preview, workWindow }
    if (hpItems.length) payload.hp = { items: hpItems }
    let r = await window.gitReport.fillSubmit(toPlain(payload))
    // 本次未包含但平台仍有本工具今日写入的旧工时：确认后删除这些记录再提交
    if (!r.ok && r.code === 'leftovers' && Array.isArray(r.leftovers) && r.leftovers.length) {
      if (!await confirmCleanupLeftovers(r.leftovers)) return
      r = await window.gitReport.fillSubmit(toPlain({ ...payload, cleanupLeftovers: true }))
    }
    if (!r.ok) {
      ElMessage.error(r.error || '提交失败')
      return
    }
    if (preview) {
      const hpPreview = r.hp && r.hp.json ? r.hp.json : hpItems
      const cleanupNote = Array.isArray(r.leftovers) && r.leftovers.length
        ? `\n\n【提交时将先删除的旧工时】\n${leftoverLines(r.leftovers).join('\n')}`
        : ''
      previewDialog.value = {
        visible: true,
        content: `【禅道工时】\n${JSON.stringify(r.results, null, 2)}\n\n【汉印 workhour/add】\n${JSON.stringify(hpPreview, null, 2)}${cleanupNote}`,
      }
    } else {
      if (r.historyError) ElMessage.warning({ message: r.historyError, duration: 8000 })
      state.fillReport.plan = { ...p, submittedAt: new Date().toTimeString().slice(0, 5) }
      const updated = r.results.reduce((s, x) => s + (x.updated || 0), 0)
      const appended = r.results.reduce((s, x) => s + (x.appended || 0), 0)
      const ztText = `禅道 ${r.results.length} 个任务（更新 ${updated} 行 / 新增 ${appended} 行）`
      if (r.hp && r.hp.error) {
        // 禅道已写入成功，汉印在写入阶段失败：如实分平台报告，重试只会更新覆盖不会重复
        ElMessage.warning({ message: `禅道已提交（${ztText}）；汉印提交失败：${r.hp.error}。可重新提交，已写入部分只会更新覆盖`, duration: 8000 })
      } else {
        const hpOkText = r.hp ? `，汉印 ${hpItems.length} 条（更新 ${r.hp.updated || 0} / 新增 ${r.hp.appended || 0}，工时由考勤系统次日凌晨回填）` : ''
        const hpSkipText = !r.hp && hanprintConfigured.value
          ? `；注意：汉印本次未写入${p.hpError ? `（${p.hpError}）` : '（没有可匹配的占比条目）'}`
          : ''
        ElMessage.success(`已提交：${ztText}${hpOkText}${hpSkipText}`)
      }
      refreshRecordsIfActive()
    }
  } catch (e) {
    ElMessage.error(`提交失败：${e?.message || e}`)
  } finally {
    state.fillReport.submitting = false
    loadLogs()
  }
}

function buildReportText() {
  const p = plan.value
  const lines = [`一键填报 · ${p.date}`, `${p.rangeStart}–${p.crossDay ? '次日 ' : ''}${p.rangeEnd} · 共 ${p.commitCount} 条提交 · ${p.planned.length} 个项目 · 合计 ${totalHours.value}h`, '']
  if (p.timeAllocationError) lines.unshift('草案未通过工时校验 · ' + p.timeAllocationError, '')
  for (const item of p.planned) {
    lines.push(`${item.hours}h  [${item.projectName}]（${item.commitCount} 条提交）`)
    lines.push(item.work)
    lines.push('')
  }
  lines.push('按禅道任务汇总：')
  for (const t of p.tasks) {
    lines.push(`#${t.taskId} ${t.taskName}  ${t.consumed}h${t.taskLeft !== null ? `（剩余 ${t.taskLeft}h → ${t.left}h）` : ''}`)
  }
  return lines.join('\n')
}

async function copyReport() {
  try {
    await window.gitReport.copyText(buildReportText())
    ElMessage.success('已复制到剪贴板')
  } catch (e) {
    ElMessage.error('复制失败')
  }
}
</script>

<style scoped>
.fill-page { display: flex; flex-direction: column; height: 100%; min-height: 0; padding: 0 24px; color: var(--brand-text); }
/* 任务配色（同一任务同一颜色）；深色主题用更亮的一档，保证表内文字可读 */
.fill-page {
  --task-c1: #2f6bd8;
  --task-c2: #1f8a4c;
  --task-c3: #a9670f;
  --task-c4: #8b3fd1;
  --task-c5: #0d7d8a;
  --task-c6: #c2410c;
  --task-c7: #a2135e;
  --task-c8: #4d6b23;
}
:root[data-theme='dark'] .fill-page {
  --task-c1: #7aa7ff;
  --task-c2: #6fd39a;
  --task-c3: #e0b06a;
  --task-c4: #c79bf5;
  --task-c5: #5fc9d6;
  --task-c6: #f0a06a;
  --task-c7: #f08bbd;
  --task-c8: #b6d17a;
}
.task-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; }
.sum-name .task-dot { margin-right: 8px; }
.fill-page .topbar-page, .topbar-page { display: flex; align-items: center; gap: 16px; width: 100%; }
.page-scope { color: var(--text-muted); font-size: 12px; white-space: nowrap; }
.page-primary { margin-left: auto; }
.page-primary .el-icon, .fill-actions .el-button .el-icon, .bind-button .el-icon { margin-right: 8px; }
.fill-scroll { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; }
.fill-toolbar { display: flex; align-items: center; gap: 16px; min-height: 64px; flex-wrap: wrap; padding: 12px 0; }
.fill-group { display: flex; align-items: center; gap: 12px; }
.fill-group .fill-date { width: 156px; }
.fill-group .fill-start { width: 112px; }
.fill-group .fill-end { width: 144px; }
.time-separator, .fill-range-tip { color: var(--text-muted); font-size: 12px; white-space: nowrap; }
.fill-range-tip { margin-left: auto; }
.fill-notices { display: flex; flex-direction: column; gap: 8px; }
.fill-notices:empty { display: none; }
.fill-notices :deep(.el-alert) { min-height: 40px; padding: 8px 12px; }
.binding-warning :deep(.el-alert__content) { display: flex; align-items: center; justify-content: space-between; flex: 1; gap: 12px; }
.binding-warning :deep(.el-alert__description) { margin: 0; }
.binding-warning .el-button { height: 24px; padding: 0; }
.fill-phase { display: flex; align-items: center; gap: 12px; padding: 24px 0; font-size: 13px; color: var(--text-muted); }
.fill-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 192px; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
.fill-empty > .el-icon { color: var(--text-muted); font-size: 24px; margin-bottom: 12px; }
.fill-empty h2 { margin: 0; font-size: 15px; font-weight: 600; }
.fill-empty p { margin: 12px 0 0; color: var(--text-muted); font-size: 12px; }
.fill-workspace { display: grid; grid-template-columns: minmax(0, 1fr) 280px; gap: 24px; margin: 20px 0 24px; min-height: 300px; }
.fill-detail { min-width: 0; }
.section-head { display: flex; align-items: center; justify-content: space-between; min-height: 32px; gap: 12px; margin-bottom: 8px; }
.section-head h2, .fill-summary h2 { margin: 0; font-size: 14px; font-weight: 600; }
.plan-date { color: var(--text-muted); font-size: 11px; font-weight: 400; margin-left: 8px; }
.detail-selection { display: flex; align-items: center; gap: 4px; min-width: 0; color: var(--text-muted); font-size: 12px; }
.detail-selection > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.detail-selection .el-button { padding: 4px; width: 28px; }
.project-picker-title { font-weight: 600; font-size: 13px; margin-bottom: 12px; color: var(--brand-text); }
.project-select { width: 100%; }
.project-option { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.project-option-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.project-option-meta { color: var(--text-muted); font-size: 11px; }
.prow { border-bottom: 1px solid var(--line-soft); }
.pline { display: flex; align-items: center; gap: 12px; min-height: 68px; }
.prow-off .pname, .prow-off .phours { color: var(--text-muted); }
.pcheck { margin: 0; flex-shrink: 0; }
.project-detail-toggle { border: 0; background: none; padding: 8px 0; color: inherit; flex: 1; min-width: 0; text-align: left; cursor: pointer; font: inherit; border-radius: 4px; }
.project-detail-toggle:hover .pname { color: var(--accent-strong); }
.project-detail-toggle:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: 4px; }
.pname { display: block; font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pproj { display: block; margin-top: 4px; font-size: 11px; color: var(--text-muted); }
.phours { font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
.bind-button { flex-shrink: 0; min-width: 112px; }
.project-work { padding: 16px 0 20px 28px; }
.project-work-title { font-size: 12px; margin-bottom: 8px; font-weight: 500; }
.pwork { margin: 0; font: inherit; font-size: 12px; line-height: 1.8; color: var(--text-muted); white-space: pre-wrap; overflow-wrap: anywhere; }
.selection-hint, .summary-empty, .bind-hint, .history-meta { color: var(--text-muted); font-size: 12px; line-height: 1.6; }
.selection-hint { margin: 12px 0 0; }
.fill-summary { border-left: 1px solid var(--line); padding-left: 24px; min-width: 0; }
.fill-summary > h2 { min-height: 32px; display: flex; align-items: center; }
.summary-total { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 0 20px; }
.summary-total > span { font-size: 12px; color: var(--text-muted); }
.summary-total strong { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.summary-total small { font: inherit; }
.submitted-tag { margin-bottom: 12px; }
.summary-section { padding: 16px 0; border-top: 1px solid var(--line); }
.summary-section h3 { margin: 0 0 12px; font-size: 12px; font-weight: 600; }
.sumline { margin-bottom: 12px; }
.sumline:last-child { margin-bottom: 0; }
.sum-name, .hpline { font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
.sum-meta { display: flex; flex-wrap: wrap; gap: 4px 8px; color: var(--text-muted); font-size: 11px; margin-top: 4px; }
.update-hint { color: var(--el-color-warning); font-size: 11px; line-height: 1.5; }
.hpline { display: flex; flex-direction: column; margin-bottom: 12px; }
.summary-empty { margin: 4px 0 0; }
.submit-hint { margin: 12px 0 0; font-size: 12px; color: var(--el-color-warning); line-height: 1.6; }
.fill-history { margin: 24px 0 16px; }
.history-tabs :deep(.el-tabs__header) { margin-bottom: 0; }
.history-tabs :deep(.el-tabs__item) { height: 40px; font-size: 13px; }
.history-tabs :deep(.el-tabs__nav-wrap::after) { height: 1px; background: var(--line); }
.history-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 32px; }
.history-head .el-button { height: 28px; padding: 4px 8px; }
.fill-log-table { font-size: 12px; }
.fill-log-table :deep(.el-table__cell) { height: 40px; padding: 4px 0; }
.fill-log-table :deep(.el-table__header .el-table__cell) { height: 36px; }
.fill-log-table :deep(.cell) { padding: 0 16px; }
.fill-log-table :deep(.el-table__body .el-button) { padding: 4px 8px; height: 28px; }
.fill-log-table :deep(.el-table__expanded-cell) { padding: 0; }
.record-work { padding: 12px 16px; }
.log-status { color: var(--text-muted); }
.log-status.is-error { color: var(--danger); }
.log-status.is-success { color: var(--el-color-success); }
.history-empty { padding: 20px 0; color: var(--text-muted); font-size: 12px; }
.fill-actions { flex-shrink: 0; display: flex; align-items: center; gap: 8px; min-height: 64px; border-top: 1px solid var(--line); background: var(--surface); }
.fill-actions .el-button + .el-button { margin-left: 0; }
.action-hint { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; font-size: 12px; color: var(--text-muted); }
.action-hint.is-warning { color: var(--el-color-warning); }
.action-hint .el-icon { flex-shrink: 0; }
.bind-project-name { font-size: 14px; font-weight: 600; color: var(--brand-text); }
.bind-hint { margin: 12px 0 16px; }
.bind-selection { margin: 16px 0 0; color: var(--accent-strong); font-size: 12px; }
.bind-status { width: 100%; margin-top: 12px; }
.bind-tasks { margin-top: 16px; min-height: 120px; }
.bind-task { display: flex; align-items: center; gap: 12px; width: 100%; padding: 12px; margin-bottom: 4px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--brand-text); text-align: left; cursor: pointer; }
.bind-task:hover { background: var(--surface-subtle); }
.bind-task.is-selected { background: var(--accent-soft); }
.bind-task:focus-visible { outline: 2px solid var(--accent-strong); outline-offset: -2px; }
.task-radio { width: 14px; height: 14px; border: 1px solid var(--line-strong); border-radius: 50%; flex-shrink: 0; }
.bind-task.is-selected .task-radio { border-color: var(--accent-strong); background: var(--accent-strong); box-shadow: inset 0 0 0 4px var(--accent-soft); }
.task-description { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.task-description strong { font-size: 13px; font-weight: 500; overflow-wrap: anywhere; }
.task-description > span { font-size: 11px; color: var(--text-muted); }
.task-meta { display: flex; align-items: center; gap: 6px; min-height: 16px; }
.task-status { display: inline-flex; align-items: center; color: var(--text-muted); }
.task-cell .task-status { margin-left: 6px; flex-shrink: 0; }
.task-status .el-icon { font-size: 13px; }
.task-status.is-doing { color: var(--el-color-primary); }
.task-status.is-done { color: var(--el-color-success); }
.task-status.is-pause { color: var(--el-color-warning); }
.task-status.is-cancel { color: var(--danger); }
.collect-hint { padding: 24px 0; color: var(--text-muted); text-align: center; font-size: 12px; line-height: 1.6; }
.preview-content { margin: 0; padding: 16px; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--brand-mono, monospace); font-size: 12px; line-height: 1.7; color: var(--brand-text); max-height: 62vh; overflow: auto; background: var(--surface-subtle); border: 1px solid var(--line); border-radius: 6px; }
@media (max-width: 1280px) {
  .fill-page { padding: 0 16px; }
  .fill-workspace { grid-template-columns: minmax(0, 1fr) 248px; gap: 16px; }
  .fill-summary { padding-left: 16px; }
  .fill-toolbar { gap: 8px; }
  .fill-range-tip { max-width: 320px; white-space: normal; text-align: right; }
  .fill-group { gap: 8px; }
  .fill-log-table :deep(.cell) { padding: 0 12px; }
}
@media (max-width: 1080px) {
  .fill-workspace { grid-template-columns: minmax(0, 1fr); }
  .fill-summary { border-left: 0; border-top: 1px solid var(--line); padding: 16px 0 0; }
  .fill-range-tip { margin-left: 0; text-align: left; }
  .action-hint { font-size: 11px; }
}
</style>

<style>
/* 上班时间下拉浮层挂在 body 上，需全局样式：最常选的前三个各用一种底色，悬停时加深一档 */
.fill-time-popper .el-select-dropdown__item.is-time-1 { background: #fbf0d3; }
.fill-time-popper .el-select-dropdown__item.is-time-2 { background: #e9eef6; }
.fill-time-popper .el-select-dropdown__item.is-time-3 { background: #f8e7da; }
.fill-time-popper .el-select-dropdown__item.is-time-1.is-hovering { background: #f7e6bd; }
.fill-time-popper .el-select-dropdown__item.is-time-2.is-hovering { background: #dfe7f2; }
.fill-time-popper .el-select-dropdown__item.is-time-3.is-hovering { background: #f3dccb; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-1 { background: #3b341c; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-2 { background: #242c38; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-3 { background: #3a2a20; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-1.is-hovering { background: #48401f; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-2.is-hovering { background: #2c3645; }
:root[data-theme='dark'] .fill-time-popper .el-select-dropdown__item.is-time-3.is-hovering { background: #483325; }
/* 旧工时清理确认：弹窗文案按行展示任务清单 */
.fill-cleanup-confirm .el-message-box__message { white-space: pre-line; }
</style>
