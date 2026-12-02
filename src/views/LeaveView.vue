<template>
  <div class="leave-page">
    <Teleport :disabled="!topbarReady" to="#app-topbar-slot">
      <div class="topbar-page leave-topbar">
        <h1 class="topbar-page-title">一键请假</h1>
        <span class="page-scope">北森 · {{ plan?.staffName?.split('(')[0] || '本人出勤' }}</span>
        <div class="leave-field">
          <span class="leave-field-label">考勤日期</span>
          <el-date-picker ref="rangePicker" v-model="range" type="daterange" value-format="YYYY-MM-DD" :clearable="false" :disabled="locked" :disabled-date="futureDate" :shortcuts="shortcuts" range-separator="至" start-placeholder="开始日期" end-placeholder="截止日期" aria-label="考勤日期范围" class="leave-range" @calendar-change="onCalendarRange" />
        </div>
        <div class="leave-field">
          <span class="leave-field-label">工作时间</span>
          <el-time-select v-model="options.workStart" start="00:00" end="23:30" step="00:30" :clearable="false" :disabled="locked" aria-label="上班时间" class="leave-time" />
          <span class="leave-time-sep">至</span>
          <el-time-select v-model="options.workEnd" start="00:00" end="23:30" step="00:30" :clearable="false" :disabled="locked" aria-label="下班时间" class="leave-time" />
        </div>
        <div class="page-actions">
          <el-button :disabled="locked" @click="showBookmarklet">浏览器书签</el-button>
          <el-button :disabled="locked" @click="connect">连接北森</el-button>
          <el-button type="primary" class="page-primary" :loading="leave.running" :disabled="locked" @click="generate">
            <el-icon><MagicStick /></el-icon><span>{{ plan ? '重新生成方案' : '生成请假方案' }}</span>
          </el-button>
        </div>
      </div>
    </Teleport>

    <div v-if="loginWaiting" class="leave-login" role="status">
      <el-icon class="is-loading"><Loading /></el-icon>
      <span>{{ loginMode === 'bookmarklet' ? '在已登录北森的浏览器标签页点击书签即可连接' : '北森登录窗口已打开，完成登录后自动关闭' }}</span>
      <template v-if="bookmarkletHref">
        <span class="leave-login-sep">·</span>
        <a class="leave-bookmarklet" :href="bookmarkletHref" draggable="true" title="拖到浏览器书签栏，在已登录北森的标签页上点击" @click.prevent>免登录书签</a>
        <el-button link class="leave-bookmarklet-copy" @click="copyBookmarklet">复制</el-button>
      </template>
    </div>

    <el-button v-if="loginWaiting" link @click="loginMode === 'window' ? closeItalentWindow() : stopLoginWatcher()">{{ loginMode === 'window' ? '收起登录窗口' : '停止等待' }}</el-button>

    <el-alert v-if="leave.error" :title="leave.error" type="error" show-icon :closable="false" />
    <div v-if="leave.running || leave.submitting" class="leave-phase" role="status"><el-icon class="is-loading"><Loading /></el-icon>{{ phaseText }}</div>

    <template v-if="plan">
      <section class="leave-stats">
        <template v-for="balance in shownBalances" :key="balance.name">
          <el-popover v-if="balance.name === '调休假' && plan.compEntries?.length" placement="bottom" trigger="click" width="380" popper-class="leave-comp-popover">
            <template #reference>
              <div class="leave-stat leave-stat-click">
                <span class="leave-stat-label">{{ balance.name }}可用</span>
                <strong v-if="balance.unlimited">不限</strong>
                <strong v-else>{{ balance.hours }}<small> 小时</small></strong>
                <span class="leave-stat-sub">本次 {{ balance.used }} · 剩余 {{ balance.unlimited ? '不限' : balance.remaining }}<template v-if="plan.compValidUntil"> · 有效至 {{ plan.compValidUntil }}</template></span>
              </div>
            </template>
            <div class="leave-comp-records">
              <div v-for="entry in plan.compEntries" :key="entry.id" class="leave-comp-row">
                <b>{{ entry.earnedDate }} 加班</b>
                <span>剩余 {{ entry.remaining }} 小时</span>
                <span class="leave-muted">可用 {{ entry.earnedDate }} ~ {{ entry.expires }}</span>
              </div>
            </div>
          </el-popover>
          <div v-else class="leave-stat">
            <span class="leave-stat-label">{{ balance.name }}可用</span>
            <strong v-if="balance.unlimited">不限</strong>
            <strong v-else>{{ balance.hours }}<small> 小时</small></strong>
            <span class="leave-stat-sub">本次 {{ balance.used }} · 剩余 {{ balance.unlimited ? '不限' : balance.remaining }}</span>
          </div>
        </template>
        <div v-if="quotaNow" class="leave-stat">
          <span class="leave-stat-label">本月迟到额度 · {{ quotaNow.month }}</span>
          <strong>还可用 {{ quotaNow.daysLeft }}<small> 次 · {{ quotaNow.minutesLeft }} 分钟</small></strong>
          <span class="leave-stat-sub">已用 {{ quotaNow.days }} / {{ plan.quotaLimits.days }} 次 · {{ quotaNow.minutes }} / {{ plan.quotaLimits.minutes }} 分钟 · 单次 ≤15 分钟</span>
        </div>
        <div class="leave-stat">
          <span class="leave-stat-label">本次待申请</span>
          <strong>{{ plan.totalHours }}<small> 小时 / {{ plan.entries.length }} 笔</small></strong>
          <span class="leave-stat-sub">{{ readyDays }} 天待请假 · {{ coveredDays }} 天已有申请<template v-if="toleratedDays"> · {{ toleratedDays }} 天额度内迟到</template></span>
        </div>
        <div class="leave-stat leave-stat-click leave-stat-summary" role="button" tabindex="0" aria-haspopup="dialog" aria-label="查看请假分布" @mousedown.prevent @click="distributionVisible = true" @keydown.enter="distributionVisible = true" @keydown.space.prevent="distributionVisible = true">
          <span class="leave-stat-label">总共请假</span>
          <strong>{{ totalLeaveHours }}<small> 小时</small></strong>
          <span class="leave-stat-sub">共 {{ totalLeaveCount }} 笔 · 本次 {{ plan.totalHours }} · 已有 {{ existingLeave.hours }}<template v-if="existingLeave.unknown"> · {{ existingLeave.unknown }} 笔待核对</template></span>
        </div>
      </section>

      <section v-if="plan.unresolved?.length" class="leave-card leave-unresolved">
        <h2>待核对的上次申请</h2>
        <div v-for="entry in plan.unresolved" :key="entry.id" class="leave-unresolved-row">
          <div>
            <b>{{ entry.date }} · {{ entry.typeName }} {{ entry.start.slice(11) }}–{{ entry.end.slice(11) }} · {{ entry.hours }} 小时</b>
            <p class="leave-unresolved-msg">{{ entry.message }}</p>
            <p v-if="!entry.canRetry" class="leave-unresolved-msg">提交不足一分钟，请稍后重新核对</p>
          </div>
          <el-button :disabled="busy || !entry.canRetry" @click="openResolve(entry)">核对后重新生成</el-button>
        </div>
      </section>
    </template>

    <section class="leave-card leave-monthly-records">
      <div class="leave-detail-head">
        <div class="leave-detail-title">
          <h2>月度请假申请记录</h2>
          <el-date-picker v-model="recordMonth" type="month" format="YYYY-MM" value-format="YYYY-MM" aria-label="请假记录月份" class="leave-record-month" :clearable="false" :disabled-date="futureDate" />
          <span v-if="!recordsLoading && !recordsError" class="leave-muted" aria-live="polite">{{ selectedRecordDay ? `${selectedRecordDay} · ` : '整月 · ' }}{{ visibleMonthlyRecords.length }} 笔</span>
        </div>
        <div v-if="selectedRecordDay || plan" class="leave-record-actions">
          <el-button v-if="selectedRecordDay" @click="selectedRecordDay = ''">显示整月</el-button>
          <el-button v-if="plan" type="primary" :disabled="locked || leave.consumed || !reviewRows.length" @click="openReview">核对并提交 {{ plan.entries.length }} 笔</el-button>
        </div>
      </div>
      <div class="leave-record-grid">
        <LeaveMonthCalendar v-model="selectedRecordDay" :month="recordMonth" :records="availableMonthlyRecords" :today="recordToday" />
        <el-table :data="visibleMonthlyRecords" row-key="id" class="leave-table" height="100%">
          <el-table-column prop="typeName" label="假种" min-width="78" />
          <el-table-column label="起止时间" min-width="182"><template #default="{ row }">
            <span>{{ row.start.slice(0, 16) }} 至 {{ row.start.slice(0, 10) === row.end.slice(0, 10) ? row.end.slice(11, 16) : row.end.slice(0, 16) }}</span>
          </template></el-table-column>
          <el-table-column prop="hoursText" label="申请时长" min-width="80" />
          <el-table-column prop="status" label="申请状态" min-width="80" />
          <template #empty>
            <div v-if="recordsLoading" class="leave-record-state" role="status"><el-icon class="is-loading"><Loading /></el-icon>正在读取请假申请记录…</div>
            <div v-else-if="recordsError" class="leave-record-state" role="status">
              {{ recordsError }} <el-button link type="primary" @click="loadMonthlyRecords">重新读取</el-button>
            </div>
            <span v-else>该月暂无请假申请记录</span>
          </template>
        </el-table>
      </div>
    </section>

    <div v-if="!plan && !busy" class="leave-empty">
      <el-icon><Calendar /></el-icon>
      <h2>暂无请假方案</h2>
    </div>

    <template v-if="plan">
      <section class="leave-card leave-detail">
        <div class="leave-detail-head">
          <div class="leave-detail-title">
            <h2>出勤与请假明细<el-icon v-if="replanning" class="is-loading leave-replan-spin"><Loading /></el-icon></h2>
            <span class="leave-muted">{{ plan.options.since }} 至 {{ plan.options.until }} · 方案有效 10 分钟</span>
          </div>
        </div>
        <!-- 列宽全部固定：重算方案时不因内容变化重排列，避免点击“计算迟到”时抖动。 -->
        <el-table :data="plan.rows" row-key="date" class="leave-table leave-table-fixed">
          <el-table-column prop="date" label="日期" width="106" />
          <el-table-column label="首打卡" width="170"><template #default="{ row }">{{ row.firstCard || '—' }}</template></el-table-column>
          <el-table-column label="迟到" width="88"><template #default="{ row }">{{ row.lateMinutes ? `${row.lateMinutes} 分钟` : '—' }}</template></el-table-column>
          <el-table-column label="请假方案" width="250"><template #default="{ row }">
            <div v-for="entry in row.allocations" :key="entry.id" class="leave-allocation"><b>{{ entry.typeName }}</b> {{ entry.start.slice(11) }}–{{ entry.end.slice(11) }} · {{ entry.hours }} 小时</div>
            <span v-if="!row.allocations.length" class="leave-muted">—</span>
          </template></el-table-column>
          <el-table-column label="计算迟到" width="88" align="center"><template #default="{ row }">
            <el-checkbox v-if="row.residualLate > 0 && (row.status === 'ready' || row.status === 'tolerated' || (row.status === 'blocked' && /^所选假种|^平台已拒绝所选假种/.test(row.reason)))" :model-value="row.countLate !== false" :disabled="locked || leave.consumed" @change="value => setCountLate(row, value)" />
            <span v-else class="leave-muted">—</span>
          </template></el-table-column>
          <el-table-column label="剩余迟到" width="88" align="center"><template #default="{ row }">{{ row.remainingLate ? `${row.remainingLate} 分钟` : '—' }}</template></el-table-column>
          <el-table-column label="状态" width="240"><template #default="{ row }"><span :class="['leave-row-status', `is-${statusOf(row).kind}`]">{{ statusOf(row).text }}</span></template></el-table-column>
        </el-table>
      </section>
      <el-alert v-if="leave.results.length" :type="allSucceeded ? 'success' : 'warning'" :closable="false" show-icon :title="allSucceeded ? `已提交 ${leave.results.length} 笔，均已在北森回查确认。` : '本次提交已停止，请查看下方结果；结果待核对的申请不会自动重发。'" />
      <section v-if="leave.results.length" class="leave-card">
        <el-table :data="leave.results" row-key="id" class="leave-table">
          <el-table-column prop="date" label="日期" width="118" />
          <el-table-column prop="typeName" label="假种" width="100" />
          <el-table-column label="时间" min-width="150"><template #default="{ row }">{{ row.start.slice(11) }}–{{ row.end.slice(11) }} · {{ row.hours }} 小时</template></el-table-column>
          <el-table-column label="提交结果" min-width="280"><template #default="{ row }"><span :class="['leave-row-status', `is-${row.status}`]">{{ row.message }}</span></template></el-table-column>
        </el-table>
      </section>
    </template>

    <el-dialog v-model="loginGuideVisible" title="北森登录提醒" width="480px" :close-on-click-modal="false">
      <p>请保持本工具打开，在企业微信重新进入「汉印HR → 我的假勤」，等待十几秒后再生成方案。</p>
      <p>也可以点击「直接登录」，在北森登录窗口完成登录。</p>
      <template #footer>
        <el-button @click="loginDirectly">直接登录</el-button>
        <el-button type="primary" @click="loginGuideVisible = false">确定</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="distributionVisible" title="请假分布" width="520px">
      <template v-if="plan">
        <div class="leave-dist-summary">
          <strong>{{ totalLeaveHours }}<small> 小时</small></strong>
          <span class="leave-muted">共 {{ totalLeaveCount }} 笔 · 本次待申请 {{ plan.totalHours }} · 已有申请 {{ existingLeave.hours }}</span>
        </div>
        <div v-if="totalLeaveHours > 0" class="leave-dist-bar">
          <span v-for="item in leaveDistribution" :key="item.name" :style="{ width: `${item.width}%`, background: item.color }" />
        </div>
        <div v-if="leaveDistribution.length" class="leave-dist-list">
          <div v-for="item in leaveDistribution" :key="item.name" class="leave-dist-row">
            <span class="leave-dist-dot" :style="{ background: item.color }" />
            <div class="leave-dist-main">
              <div class="leave-dist-head">
                <span>{{ item.name }}</span>
                <span class="leave-dist-value">{{ item.hours }} 小时 · {{ item.percent }}%</span>
              </div>
              <div class="leave-dist-track"><span :style="{ width: `${item.width}%`, background: item.color }" /></div>
              <div class="leave-dist-sub">{{ item.count }} 笔<template v-if="item.pendingHours"> · 本次 {{ item.pendingHours }} 小时</template><template v-if="item.existingHours"> · 已有 {{ item.existingHours }} 小时</template></div>
            </div>
          </div>
        </div>
        <p v-else class="leave-muted">暂无请假记录</p>
      </template>
    </el-dialog>

    <!-- 确认后立即收起：提交在后台进行（侧栏菜单转圈），弹窗打开期间不存在提交中的状态 -->
    <el-dialog v-model="reviewVisible" title="确认请假方案" width="1000px" :close-on-click-modal="false">
      <div class="leave-review-body">
      <template v-if="plan">
        <p>{{ plan.staffName?.split('(')[0] }} · 已选 {{ selectedDates.length }} 天 · {{ selectedEntries.length }} 笔、{{ selectedHours }} 小时</p>
        <el-table :data="reviewRows" row-key="date" max-height="420" class="leave-review-table">
          <el-table-column width="52"><template #default="{ row }">
            <el-checkbox :model-value="selectedDates.includes(row.date)" :disabled="replanning || row.status === 'blocked' || !row.allocations.length" :aria-label="`选择 ${row.date}`" @change="toggleDate(row.date)" />
          </template></el-table-column>
          <el-table-column prop="date" label="日期" width="104" />
          <el-table-column label="假种" width="148"><template #default="{ row }">
            <template v-if="row.allocations.length || row.status === 'blocked'">
              <el-select :model-value="selectedTypeId(row)" :disabled="replanning" size="small" aria-label="假种" @change="value => setType(row, value)">
                <el-option label="自动" :value="AUTO_TYPE" />
                <el-option v-for="balance in shownBalances" :key="balance.id" :label="balance.name" :value="balance.id" />
              </el-select>
              <div v-if="row.status === 'blocked'" class="leave-review-error">{{ row.reason }}</div>
            </template>
            <span v-else class="leave-muted">—</span>
          </template></el-table-column>
          <el-table-column label="起止时刻" width="160"><template #default="{ row }">
            <div v-for="entry in row.allocations" :key="entry.id" class="leave-allocation">{{ entry.start.slice(11) }}–{{ entry.end.slice(11) }}</div>
            <span v-if="!row.allocations.length" class="leave-muted">—</span>
          </template></el-table-column>
          <el-table-column label="扣减" width="100"><template #default="{ row }">
            <div v-for="entry in row.allocations" :key="entry.id" class="leave-allocation">{{ entry.typeName }} {{ entry.hours }} 小时</div>
            <span v-if="!row.allocations.length" class="leave-muted">—</span>
          </template></el-table-column>
          <el-table-column label="计算迟到" width="88"><template #default="{ row }">
            <el-checkbox v-if="row.residualLate > 0" :model-value="row.countLate !== false" :disabled="replanning" @change="value => setCountLate(row, value)" />
            <span v-else class="leave-muted">—</span>
          </template></el-table-column>
          <el-table-column label="剩余迟到" width="90"><template #default="{ row }">{{ row.remainingLate ? `${row.remainingLate} 分钟` : '—' }}</template></el-table-column>
          <el-table-column label="请假事由" min-width="180"><template #default="{ row }">
            <el-input v-model="dateReasons[row.date]" :disabled="replanning" maxlength="1000" placeholder="选填" :aria-label="`${row.date} 请假事由`" />
          </template></el-table-column>
        </el-table>
        <p class="leave-muted">{{ shownBalances.map(b => b.unlimited ? `${b.name} 本次 ${b.used} 小时（不限）` : `${b.name} ${b.hours} → ${b.remaining} 小时`).join('；') }}</p>
      </template>
      </div>
      <template #footer><el-button @click="reviewVisible = false">返回核对</el-button><el-button type="primary" :disabled="busy || replanning || leave.consumed || !selectedEntries.length" @click="submit">确认提交 {{ selectedEntries.length }} 笔</el-button></template>
    </el-dialog>

    <el-dialog :model-value="!!resolveTarget" title="核对上次提交结果" width="560px" :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" @close="resolveTarget = null">
      <template v-if="resolveTarget">
        <p>{{ resolveTarget.date }} · {{ resolveTarget.typeName }} · {{ resolveTarget.start.slice(11) }}–{{ resolveTarget.end.slice(11) }} · {{ resolveTarget.hours }} 小时</p>
        <p class="leave-muted">{{ resolveTarget.message }}</p>
        <el-alert v-if="leave.error" :title="leave.error" type="error" :closable="false" show-icon />
        <el-checkbox v-model="resolveChecked" :disabled="locked" class="leave-confirm-missing">我已在北森确认，此时段没有审批中或已通过的请假申请</el-checkbox>
      </template>
      <template #footer><el-button :disabled="locked" @click="resolveTarget = null">返回核对</el-button><el-button type="primary" :disabled="busy || !resolveChecked" :loading="leave.running" @click="resolvePending">解除标记并重新生成</el-button></template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { invoke } from '@tauri-apps/api/core'
import { WebviewWindow, getAllWebviewWindows } from '@tauri-apps/api/webviewWindow'
import { listen } from '@tauri-apps/api/event'
import { state } from '../store'
import { toPlain } from '../utils/ipc'
import { useTopbarReady } from '../composables/useTopbarReady'
import { ITALENT_URL, ITALENT_LABEL } from '../italent-url'
import LeaveMonthCalendar, { leaveRecordOccursOn } from '../components/LeaveMonthCalendar.vue'

const topbarReady = useTopbarReady()
const leave = state.leave
const isTauri = !!window.__TAURI_INTERNALS__
const options = leave.options
const shanghaiDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
const today = () => shanghaiDate.format(Date.now())
function checkedRange({ since, until, rangeMode }) {
  const day = today()
  const validDay = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const parsed = new Date(`${value}T00:00:00Z`)
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
  }
  if (rangeMode === 'today') return { since: day, until: day, rangeMode }
  if (validDay(since) && validDay(until) && since <= until && until <= day) {
    if (rangeMode === 'through-today') return { since, until: day, rangeMode }
    if (rangeMode === 'fixed') return { since, until, rangeMode }
  }
  return { since: `${day.slice(0, 7)}-01`, until: day, rangeMode: 'month' }
}
const pickerDate = date => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-')
// 首次打开先显示默认日期，仍可恢复本机有效方案。
if (!options.since && !options.until && !leave.plan) Object.assign(options, checkedRange(options))
const rangePicker = ref(null)
const range = computed({
  get: () => [options.since, options.until],
  set: value => {
    if (value?.length !== 2) return
    const [since, until] = value
    Object.assign(options, { since, until, rangeMode: until === today() ? 'through-today' : 'fixed' })
  },
})
function onCalendarRange([start, end]) {
  // 手选与现有日期相同时，组件可能只报告日历选择，没有更新 modelValue。
  if (start && end && pickerDate(start) === options.since && pickerDate(end) === options.until) {
    options.rangeMode = options.until === today() ? 'through-today' : 'fixed'
  }
}
const plan = computed(() => leave.plan)
const recordToday = ref(today())
let currentRecordsMonth = recordToday.value.slice(0, 7)
const recordMonth = ref(currentRecordsMonth)
const monthlyRecords = ref([])
const selectedRecordDay = ref('')
const recordsLoading = ref(true)
const recordsError = ref('')
const availableMonthlyRecords = computed(() => recordsLoading.value || recordsError.value ? [] : monthlyRecords.value)
const visibleMonthlyRecords = computed(() => selectedRecordDay.value
  ? availableMonthlyRecords.value.filter(record => leaveRecordOccursOn(record, selectedRecordDay.value))
  : availableMonthlyRecords.value)
let recordsRequest = 0
async function loadMonthlyRecords() {
  const request = ++recordsRequest
  const month = recordMonth.value
  recordsLoading.value = true
  recordsError.value = ''
  try {
    const result = await window.gitReport.leaveRecords?.({ month })
    if (!result?.ok) throw new Error(result?.error || '请假申请记录读取失败')
    if (request === recordsRequest) {
      monthlyRecords.value = result.records
      if (selectedRecordDay.value && !monthlyRecords.value.some(record => leaveRecordOccursOn(record, selectedRecordDay.value))) selectedRecordDay.value = ''
    }
  } catch (error) {
    if (request === recordsRequest) recordsError.value = error.message
  } finally {
    if (request === recordsRequest) recordsLoading.value = false
  }
}
watch(recordMonth, () => { selectedRecordDay.value = ''; void loadMonthlyRecords() }, { flush: 'sync' })
watch(() => leave.submitting, submitting => { if (!submitting) void loadMonthlyRecords() })
const shownBalances = computed(() => (plan.value?.balances || []).filter(balance => balance.available !== false))
// 「总共请假」= 本次待申请 + 范围内已有申请；分布弹层用的数据随方案一起返回，不额外请求北森。
const existingLeave = computed(() => plan.value?.existing || { hours: 0, count: 0, unknown: 0, byType: [] })
const totalLeaveHours = computed(() => Math.round(((plan.value?.totalHours || 0) + existingLeave.value.hours) * 100) / 100)
const totalLeaveCount = computed(() => (plan.value?.entries?.length || 0) + existingLeave.value.count)
const distributionVisible = ref(false)
const DISTRIBUTION_COLORS = ['#0e7a6d', '#3f7fbf', '#c08a2e', '#8a6bb0', '#c25555', '#4f9a6d']
const leaveDistribution = computed(() => {
  const map = new Map()
  const add = (name, hours, count, kind) => {
    if (!(hours > 0)) return
    const key = name || '未知假种'
    const item = map.get(key) || { name: key, hours: 0, count: 0, pendingHours: 0, existingHours: 0 }
    item.hours = Math.round((item.hours + hours) * 100) / 100
    item.count += count
    if (kind === 'pending') item.pendingHours = Math.round((item.pendingHours + hours) * 100) / 100
    else item.existingHours = Math.round((item.existingHours + hours) * 100) / 100
    map.set(key, item)
  }
  for (const entry of plan.value?.entries || []) add(entry.typeName, entry.hours, 1, 'pending')
  for (const item of existingLeave.value.byType || []) add(item.typeName, item.hours, item.count, 'existing')
  const items = [...map.values()].sort((a, b) => b.hours - a.hours)
  const total = items.reduce((sum, item) => sum + item.hours, 0)
  return items.map((item, index) => ({
    ...item,
    percent: total > 0 ? Math.round(item.hours / total * 100) : 0,
    width: total > 0 ? item.hours / total * 100 : 0,
    color: DISTRIBUTION_COLORS[index % DISTRIBUTION_COLORS.length],
  }))
})
const reviewVisible = ref(false)
const replanning = computed(() => leave.replanning)
const busy = computed(() => leave.running || leave.submitting)
// 重算期间只禁用控件，不显示整页加载条，避免布局抖动。
const locked = computed(() => busy.value || replanning.value)
// 确认弹窗里勾选要提交的日期；同一天的分段（调休+年假+事假）整体提交。
const selectedDates = ref([])
const selectedEntries = computed(() => (plan.value?.entries || []).filter(entry => selectedDates.value.includes(entry.date)))
const selectedHours = computed(() => selectedEntries.value.reduce((sum, entry) => sum + entry.hours, 0))
// 提交逐笔写入并回查平台，耗时可能到分钟级：确认后转到后台进行，页面状态行显示已用时，避免看起来卡死。
const submitElapsed = ref(0)
let submitTimer = null
const phaseText = computed(() => {
  if (!leave.submitting) return '正在读取出勤、核对余额和校验请假时长…'
  const seconds = Math.max(0, Math.floor(submitElapsed.value / 1000))
  const elapsed = seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`
  return `正在后台提交，完成后会通知（已用时 ${elapsed}）`
})
function startSubmitTimer() {
  stopSubmitTimer()
  const startedAt = leave.submitStartedAt || Date.now()
  submitElapsed.value = Math.max(0, Date.now() - startedAt)
  submitTimer = setInterval(() => { submitElapsed.value = Date.now() - startedAt }, 1000)
}
function stopSubmitTimer() {
  if (submitTimer) { clearInterval(submitTimer); submitTimer = null }
}
// 提交结束后无论由哪个实例收尾，都停掉计时。
watch(() => leave.submitting, (value) => { if (value) { startSubmitTimer() } else { stopSubmitTimer() } }, { immediate: true })
// 可调整的日期：有请假的日期，以及因指定假种余额不足被阻断的日期。
const reviewRows = computed(() => (plan.value?.rows || []).filter(row => row.lateMinutes > 0 && (row.status === 'ready' || row.status === 'tolerated' || (row.status === 'blocked' && /^所选假种|^平台已拒绝所选假种/.test(row.reason)))))
function toggleDate(date) {
  selectedDates.value = selectedDates.value.includes(date) ? selectedDates.value.filter(item => item !== date) : [...selectedDates.value, date]
}
// 确认弹窗里按天填写的请假事由。
const dateReasons = ref({})
const typeOverrides = computed(() => plan.value?.overrides || {})
const resolveTarget = ref(null)
const resolveChecked = ref(false)
const readyDays = computed(() => plan.value?.rows.filter(row => row.status === 'ready').length || 0)
const coveredDays = computed(() => plan.value?.rows.filter(row => row.status === 'covered').length || 0)
const toleratedDays = computed(() => plan.value?.rows.filter(row => row.status === 'tolerated').length || 0)
const quotaNow = computed(() => {
  const quota = plan.value?.quota || {}
  const limits = plan.value?.quotaLimits || { days: 5, minutes: 50 }
  const months = Object.keys(quota).sort()
  const month = months[months.length - 1]
  if (!month) return null
  const used = quota[month]
  return {
    month,
    days: used.days,
    minutes: used.minutes,
    daysLeft: Math.max(0, limits.days - used.days),
    minutesLeft: Math.max(0, limits.minutes - used.minutes),
  }
})
const allSucceeded = computed(() => leave.results.length > 0 && leave.results.every(row => row.status === 'success'))
const futureDate = date => pickerDate(date) > today()
function selectRangeShortcut(rangeMode) {
  Object.assign(options, checkedRange({ rangeMode }))
  rangePicker.value?.handleClose()
}
const shortcuts = [
  { text: '本月至今天', onClick: () => selectRangeShortcut('month') },
  { text: '今天', onClick: () => selectRangeShortcut('today') },
]
watch(options, () => { leave.invalidated = true; leave.plan = null; leave.results = []; leave.error = ''; leave.consumed = false; reviewVisible.value = false; distributionVisible.value = false; resolveTarget.value = null; dateReasons.value = {}; selectedDates.value = [] }, { flush: 'sync' })
let checkAfterOperation = false
function checkAttendanceRange() {
  checkAfterOperation = locked.value
  if (!checkAfterOperation) Object.assign(options, checkedRange(options))
}
watch(locked, value => { if (!value && checkAfterOperation) checkAttendanceRange() }, { flush: 'sync' })
defineExpose({ checkAttendanceRange })

let attendanceTimer
function refreshAttendanceDate() {
  checkAttendanceRange()
  window.clearTimeout(attendanceTimer)
  const now = Date.now()
  const day = shanghaiDate.format(now)
  recordToday.value = day
  const month = day.slice(0, 7)
  if (month !== currentRecordsMonth) {
    const followCurrentMonth = recordMonth.value === currentRecordsMonth
    currentRecordsMonth = month
    if (followCurrentMonth) recordMonth.value = month
  } else if (recordsError.value && document.visibilityState !== 'hidden') void loadMonthlyRecords()
  const midnight = Date.parse(`${day}T00:00:00+08:00`) + 24 * 60 * 60 * 1000
  attendanceTimer = window.setTimeout(refreshAttendanceDate, midnight - now)
}

function statusOf(row) {
  const results = leave.results.filter(result => result.date === row.date)
  if (results.length) {
    if (results.every(result => result.status === 'success')) return { kind: 'success', text: '已提交，平台已确认' }
    const stopped = results.find(result => ['unknown', 'failed', 'blocked'].includes(result.status))
    return { kind: stopped?.status || 'skipped', text: stopped?.message || '尚未提交' }
  }
  return { kind: row.status, text: row.reason }
}
let italentWindow = null
let loginWatcher = null
let loginPolling = false
let loginGeneration = 0
const loginWaiting = ref(false)
const loginGuideVisible = ref(false)
const loginMode = ref('window')
const bookmarkletHref = ref('')
let disposed = false
let unlistenItalentClose = null

function stopLoginWatcher() {
  loginGeneration++
  loginWaiting.value = false
  if (loginWatcher) { clearInterval(loginWatcher); loginWatcher = null }
}

async function openItalentWindow() {
  const existing = (await getAllWebviewWindows()).find((view) => view.label === ITALENT_LABEL)
  if (existing) {
    italentWindow = existing
    await existing.show()
    await existing.setFocus()
    // 隐藏窗口里的旧会话可能已过期：重新加载让北森自行跳回登录页。
    try { await invoke('eval_in_webview', { label: ITALENT_LABEL, code: 'location.reload()' }) } catch { /* 重载失败由登录探测兜底 */ }
    return
  }
  const view = new WebviewWindow(ITALENT_LABEL, { url: ITALENT_URL, title: '北森 · 一键请假', width: 1180, height: 800, center: true })
  await new Promise((resolve, reject) => {
    view.once('tauri://created', resolve)
    view.once('tauri://error', (event) => reject(new Error(`北森窗口创建失败：${event?.payload || '未知错误'}`)))
  })
  italentWindow = view
}

async function closeItalentWindow() {
  try {
    const view = italentWindow || (await getAllWebviewWindows()).find(item => item.label === ITALENT_LABEL)
    await view?.hide()
    stopLoginWatcher()
    return true
  } catch {
    leave.error = '北森窗口未能自动收起，请点击窗口右上角 × 关闭；主程序会继续运行'
    return false
  }
}

// 等待任一通道就绪：内嵌窗口登录成功（隐藏窗口）、书签桥连接或浏览器会话恢复。
function startLoginWatcher() {
  stopLoginWatcher()
  const generation = loginGeneration
  loginWaiting.value = true
  loginWatcher = setInterval(async () => {
    if (generation !== loginGeneration || loginPolling || locked.value) return
    let result = null
    loginPolling = true
    try { result = await window.gitReport.leaveConnect() }
    catch { return }
    finally { loginPolling = false }
    if (generation !== loginGeneration) return
    if (result?.ok && result.loggedIn) {
      stopLoginWatcher()
      if (result.mode === 'embedded') {
        const hidden = await closeItalentWindow()
        ElMessage.success(hidden ? '北森登录成功，窗口已收起' : '北森登录成功')
      } else if (result.mode === 'bookmarklet') ElMessage.success('已通过书签连接北森')
      else ElMessage.success('已连接北森（浏览器会话）')
      if (!disposed) void loadMonthlyRecords()
      return
    }
    if (!result?.ok && /北森窗口/.test(result?.error || '')) {
      stopLoginWatcher()
      leave.error = '北森登录窗口已关闭，未完成登录'
    }
  }, 2500)
}
onMounted(async () => {
  if (!isTauri) return
  try {
    const unlisten = await listen('leave-italent-closed', () => {
      if (loginMode.value === 'window') stopLoginWatcher()
    })
    if (disposed) unlisten()
    else unlistenItalentClose = unlisten
  } catch { /* 宿主事件不可用时仍可在界面主动收起窗口或停止等待 */ }
})
onUnmounted(() => {
  disposed = true
  recordsRequest++
  window.clearTimeout(attendanceTimer)
  window.removeEventListener('focus', refreshAttendanceDate)
  document.removeEventListener('visibilitychange', refreshAttendanceDate)
  stopSubmitTimer()
  stopLoginWatcher()
  unlistenItalentClose?.()
})
// 恢复上次未提交的方案（后台留存），重新进入页面不必重新生成。
onMounted(async () => {
  void loadMonthlyRecords()
  refreshAttendanceDate()
  window.addEventListener('focus', refreshAttendanceDate)
  document.addEventListener('visibilitychange', refreshAttendanceDate)
  if (state.leave.plan || locked.value || leave.invalidated) return
  const snapshot = JSON.stringify(options)
  try {
    const result = await window.gitReport.leaveRestore?.()
    if (disposed || JSON.stringify(options) !== snapshot || locked.value || leave.plan || leave.invalidated) return
    if (result?.ok && result.plan) {
      const saved = result.plan.options
      if (!saved) return
      const checked = checkedRange(saved)
      Object.assign(options, { workStart: saved.workStart ?? options.workStart, workEnd: saved.workEnd ?? options.workEnd, ...checked })
      if (saved.since !== checked.since || saved.until !== checked.until) {
        leave.invalidated = true
        return
      }
      state.leave.plan = result.plan
      leave.invalidated = false
    } else if (result?.notice) leave.error = result.notice
  } catch { /* 无留存或读取失败时保持空方案 */ }
})

async function connect() {
  if (locked.value || loginWaiting.value) return
  leave.running = true; leave.error = ''; leave.plan = null; leave.results = []
  try {
    const first = await window.gitReport.leaveConnect()
    if (first?.ok && first.loggedIn) {
      ElMessage.success(first.mode === 'bookmarklet' ? '已通过书签连接北森' : '北森已连接')
      if (!disposed) void loadMonthlyRecords()
      return
    }
    if (!isTauri) {
      if (!first?.ok) throw new Error(first?.error || '连接失败')
      ElMessage.success('已打开北森，请在浏览器确认登录后生成方案')
      return
    }
    bookmarkletHref.value = first?.bookmarklet || ''
    loginGuideVisible.value = true
  } catch (error) { leave.error = error.message }
  finally { leave.running = false }
}
async function loginDirectly() {
  if (locked.value || !loginGuideVisible.value) return
  loginGuideVisible.value = false
  leave.running = true
  try {
    loginMode.value = 'window'
    await openItalentWindow()
    startLoginWatcher()
    ElMessage.success('已打开北森登录窗口，完成登录后自动收起，也可点击 × 收起')
  } catch (error) { leave.error = error.message }
  finally { leave.running = false }
}
async function showBookmarklet() {
  if (locked.value || loginWaiting.value) return
  leave.running = true; leave.error = ''
  try {
    const result = await window.gitReport.leaveConnect()
    if (!result?.ok) throw new Error(result?.error || '连接失败')
    if (result.loggedIn) {
      ElMessage.success(result.mode === 'bookmarklet' ? '已通过书签连接北森' : '北森已连接')
      if (!disposed) void loadMonthlyRecords()
      return
    }
    bookmarkletHref.value = result.bookmarklet || ''
    if (!bookmarkletHref.value) throw new Error('浏览器连接不可用')
    loginMode.value = 'bookmarklet'
    startLoginWatcher()
    ElMessage.success('把书签拖到浏览器书签栏，在已登录北森的标签页点击')
  } catch (error) { leave.error = error.message }
  finally { leave.running = false }
}
async function copyBookmarklet() {
  if (!bookmarkletHref.value) return
  try { await window.gitReport.copyText(bookmarkletHref.value); ElMessage.success('连接脚本已复制，可在浏览器新建书签并粘贴') }
  catch { ElMessage.error('复制失败，请用鼠标拖动书签') }
}
async function generate() {
  checkAttendanceRange()
  if (locked.value) return
  stopLoginWatcher()
  distributionVisible.value = false
  leave.running = true; leave.error = ''; leave.plan = null; leave.results = []; leave.consumed = false
  dateReasons.value = {}; selectedDates.value = []
  try {
    const result = await window.gitReport.leavePlan(toPlain(options))
    if (!result?.ok) throw new Error(result?.error || '生成请假方案失败')
    leave.plan = result.plan
    leave.invalidated = false
    if (!disposed && recordsError.value) void loadMonthlyRecords()
  } catch (error) {
    leave.error = error.message
    // 登录失效时先提醒企微恢复路径，由用户选择是否打开北森登录窗口。
    if (isTauri && !loginWaiting.value && /登录/.test(error.message)) {
      loginGuideVisible.value = true
    }
  }
  finally { leave.running = false }
}
function buildOverrides() {
  const overrides = {}
  for (const row of plan.value?.rows || []) {
    if (!(row.lateMinutes > 0)) continue
    if (row.status === 'blocked' && !/^所选假种|^平台已拒绝所选假种/.test(row.reason)) continue
    if (!['ready', 'tolerated', 'blocked'].includes(row.status)) continue
    // 余量为 0（08:46–09:00 到岗）没有可计迟到，不参与“计算迟到”调整。
    const item = row.residualLate > 0 ? { countLate: row.countLate !== false } : {}
    if (typeOverrides.value[row.date]) item.typeId = typeOverrides.value[row.date].typeId
    if (Object.keys(item).length) overrides[row.date] = item
  }
  return overrides
}
function applyPlan(next) {
  leave.plan = next
  const ready = new Set(next.rows.filter(row => row.status === 'ready' && row.allocations.length).map(row => row.date))
  selectedDates.value = selectedDates.value.filter(date => ready.has(date))
}
async function replanPlan(overrides = buildOverrides()) {
  if (locked.value || leave.consumed || !plan.value) return
  const id = plan.value.id
  const snapshot = JSON.stringify(options)
  leave.replanning = true; leave.error = ''
  try {
    const result = await window.gitReport.leaveReplan({ planId: id, overrides })
    if (plan.value?.id !== id || JSON.stringify(options) !== snapshot) return
    if (!result?.ok) throw new Error(result?.error || '调整方案失败')
    applyPlan(result.plan)
  } catch (error) { if (plan.value?.id === id && JSON.stringify(options) === snapshot) leave.error = error.message }
  finally { leave.replanning = false }
}
function setCountLate(row, value) {
  const overrides = buildOverrides()
  overrides[row.date] = { ...(overrides[row.date] || {}), countLate: value }
  void replanPlan(overrides)
}
// 假种下拉的“自动”哨兵值：空字符串会被 el-select 当占位符显示成“请选择”。
const AUTO_TYPE = '__auto__'
// 下拉显示当前实际生效的假种：手动指定优先；单一假种显示该假种；分段混合显示“自动”。
function selectedTypeId(row) {
  if (typeOverrides.value[row.date]?.typeId) return typeOverrides.value[row.date].typeId
  if (row.allocations.length === 1) return row.allocations[0].typeId
  return AUTO_TYPE
}
function setType(row, value) {
  if (locked.value) return
  const next = buildOverrides()
  next[row.date] = { ...(next[row.date] || {}) }
  if (!value || value === AUTO_TYPE) { delete next[row.date].typeId; delete next[row.date].typeName }
  else {
    const balance = shownBalances.value.find(item => item.id === value)
    if (!balance) return
    next[row.date] = { ...next[row.date], typeId: balance.id }
  }
  void replanPlan(next)
}
function openReview() {
  checkAttendanceRange()
  if (locked.value || leave.consumed || !reviewRows.value.length) return
  dateReasons.value = Object.fromEntries(reviewRows.value.map(row => [row.date, dateReasons.value[row.date] ?? '']))
  selectedDates.value = reviewRows.value.filter(row => row.status === 'ready' && row.allocations.length).map(row => row.date)
  reviewVisible.value = true
}
async function submit() {
  checkAttendanceRange()
  if (!reviewVisible.value || busy.value || replanning.value || leave.consumed || !selectedEntries.value.length) return
  leave.submitting = true; leave.submitStartedAt = Date.now(); leave.error = ''; leave.consumed = true
  // 确认后立即收起弹窗：提交在后台进行，侧栏菜单图标转圈，期间可以切到别的页面
  reviewVisible.value = false
  try {
    const reasons = {}
    for (const entry of selectedEntries.value) reasons[entry.date] = String(dateReasons.value[entry.date] ?? '').trim()
    const result = await window.gitReport.leaveSubmit({ planId: plan.value.id, confirmed: true, dates: [...selectedDates.value], reasons })
    if (!result?.ok) throw new Error(result?.error || '提交失败，请核对北森记录')
    leave.results = result.results
    // 提交后服务端回读平台重算方案：待申请卡片、按钮与余额随提交结果更新，剩余日期可继续提交。
    if (result.plan) { leave.plan = result.plan; leave.consumed = false; leave.invalidated = false }
    // 提交在后台进行，用户可能已切到别的页面：用全局提示告知结果
    if (allSucceeded.value) ElMessage.success(`已提交 ${leave.results.length} 笔，均已在北森回查确认。`)
    else ElMessage.warning('请假提交已停止，请打开「一键请假」查看结果')
  } catch (error) {
    leave.error = error.message
    ElMessage.error(error.message)
  } finally { leave.submitting = false; leave.submitStartedAt = 0; reviewVisible.value = false; stopSubmitTimer() }
}
function openResolve(entry) {
  if (busy.value || !entry.canRetry) return
  resolveChecked.value = false
  resolveTarget.value = entry
}
async function resolvePending() {
  if (!resolveTarget.value || !resolveChecked.value || busy.value || !plan.value) return
  const markerId = resolveTarget.value.id
  leave.running = true; leave.error = ''
  let resolved = false
  try {
    const result = await window.gitReport.leaveResolve({ planId: plan.value.id, markerId, confirmedMissing: true })
    if (!result?.ok) throw new Error(result?.error || '核对失败，请先查看北森记录')
    resolved = true; resolveTarget.value = null
    ElMessage.success(result.found ? '已找到平台申请，正在重新生成方案' : '已解除待核对标记，正在重新生成方案')
  } catch (error) { leave.error = error.message }
  finally { leave.running = false }
  if (resolved) await generate()
}
</script>

<style scoped>
.leave-page { display: flex; flex-direction: column; gap: 16px; min-width: 0; padding: 16px 24px 20px; }
.leave-card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); padding: 16px 20px; }
/* 工具栏不套卡片，但要与卡片内文字同一条对齐线（左右各 20px，接在页面 24px 内边距之上） */
.leave-topbar { gap: 10px; }
.topbar-slot > .leave-topbar { min-width: 0; }
.leave-page > .leave-topbar { overflow-x: auto; }
.leave-topbar .page-scope { max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.leave-topbar .page-actions { gap: 6px; }
.leave-topbar .page-actions :deep(.el-button) { padding-inline: 11px; }
.leave-topbar .page-actions :deep(.el-button + .el-button) { margin-left: 0; }
.leave-field { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.leave-field-label { color: var(--text-muted); font-size: 13px; white-space: nowrap; }
.leave-field :deep(.leave-range) { --el-date-editor-daterange-width: 236px; width: 236px; }
.leave-field .leave-time { width: 80px; }
.leave-field :deep(.leave-time .el-select__wrapper) { padding-inline: 8px; }
.leave-field :deep(.leave-time .el-select__prefix) { display: none; }
.leave-time-sep { color: var(--text-muted); }
.leave-login { display: flex; align-items: center; gap: 8px; padding: 9px 16px; border: 1px solid var(--accent-soft); border-radius: var(--radius-md); background: var(--accent-soft); color: var(--ink-soft); font-size: 13px; }
.leave-login > .el-icon { color: var(--brand-accent); }
.leave-login-sep { color: var(--text-muted); }
.leave-bookmarklet { color: var(--brand-accent); }
.leave-bookmarklet:hover { color: var(--accent-strong); }
.leave-muted { color: var(--text-muted); font-size: 13px; }
.leave-phase { display: flex; align-items: center; gap: 8px; color: var(--brand-accent); }
.leave-empty { text-align: center; color: var(--text-muted); padding: 72px 20px; }
.leave-empty > .el-icon { font-size: 40px; color: var(--brand-accent); }
.leave-empty h2 { font-size: 16px; font-weight: 500; color: var(--text-muted); margin: 12px 0 0; }
/* 卡片少时自动拉伸填满，不留空轨道；汇总条 basis 100% 固定换行。 */
.leave-stats { display: flex; flex-wrap: wrap; gap: 1px; background: var(--line); border: 1px solid var(--line); border-radius: var(--radius-lg); overflow: hidden; }
/* 固定高度并截断副文本：数值变化不会撑高卡片导致页面抖动。 */
.leave-stat { display: flex; flex-direction: column; gap: 6px; flex: 1 1 180px; min-width: 0; padding: 16px 20px; height: 124px; overflow: hidden; background: var(--surface); }
/* 汇总条横向铺满一行：卡片数量变化时都不会剩灰色空轨道。 */
.leave-stat-summary { flex: 1 1 100%; height: auto; flex-direction: row; align-items: baseline; gap: 6px 16px; flex-wrap: wrap; padding: 12px 20px; }
.leave-stat-summary strong { font-size: 22px; }
.leave-stat-summary .leave-stat-sub { display: block; overflow: visible; }
.leave-stat-click { cursor: pointer; }
.leave-stat-click:hover { background: var(--surface-subtle); }
.leave-stat-click:focus-visible { outline: 2px solid var(--brand-accent); outline-offset: -2px; }
.leave-stat-label { color: var(--text-muted); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.leave-stat strong { font-size: 26px; color: var(--brand-accent); font-variant-numeric: tabular-nums; line-height: 1.1; white-space: nowrap; }
.leave-stat small { font-size: 13px; font-weight: 400; color: var(--text-muted); }
.leave-stat-sub { color: var(--text-muted); font-size: 13px; font-variant-numeric: tabular-nums; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.leave-dist-summary { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.leave-dist-summary strong { font-size: 24px; color: var(--brand-accent); font-variant-numeric: tabular-nums; }
.leave-dist-summary small { font-size: 13px; font-weight: 400; color: var(--text-muted); }
.leave-dist-summary .leave-muted { font-variant-numeric: tabular-nums; }
.leave-dist-bar { display: flex; gap: 2px; height: 10px; margin: 14px 0 18px; border-radius: 5px; overflow: hidden; background: var(--line); }
.leave-dist-bar > span { display: block; height: 100%; }
.leave-dist-list { display: flex; flex-direction: column; gap: 14px; max-height: 320px; overflow: auto; }
.leave-dist-row { display: flex; align-items: flex-start; gap: 10px; }
.leave-dist-dot { width: 8px; height: 8px; margin-top: 6px; border-radius: 50%; flex-shrink: 0; }
.leave-dist-main { display: flex; flex-direction: column; gap: 6px; flex: 1; min-width: 0; }
.leave-dist-head { display: flex; justify-content: space-between; gap: 12px; font-size: 13px; }
.leave-dist-value { color: var(--text-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.leave-dist-track { height: 6px; border-radius: 3px; overflow: hidden; background: var(--line); }
.leave-dist-track > span { display: block; height: 100%; border-radius: 3px; }
.leave-dist-sub { color: var(--text-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.leave-comp-records { display: flex; flex-direction: column; max-height: 320px; overflow: auto; }
.leave-comp-row { display: flex; flex-direction: column; gap: 2px; padding: 8px 0; border-bottom: 1px solid var(--line); font-size: 13px; font-variant-numeric: tabular-nums; }
.leave-comp-row:last-child { border-bottom: 0; }
.leave-comp-row b { font-weight: 500; }
.leave-unresolved h2, .leave-detail-head h2 { font-size: 16px; margin: 0; }
.leave-unresolved-row { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding-top: 14px; }
.leave-unresolved-row b { font-size: 13px; font-weight: 500; }
.leave-unresolved-msg { margin: 6px 0 0; color: var(--text-muted); font-size: 13px; }
.leave-unresolved-row .el-button { flex-shrink: 0; }
.leave-confirm-missing { height: auto; align-items: flex-start; margin-top: 12px; }
.leave-confirm-missing :deep(.el-checkbox__label) { white-space: normal; line-height: 1.6; }
.leave-detail-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }
.leave-detail-title { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.leave-monthly-records .leave-detail-title { align-items: center; }
.leave-record-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.leave-record-actions :deep(.el-button + .el-button) { margin-left: 0; }
.leave-monthly-records :deep(.leave-record-month) { width: 132px; }
.leave-record-grid { display: grid; grid-template-columns: clamp(235px, 29%, 328px) minmax(0, 1fr); grid-auto-rows: 292px; gap: 12px; }
.leave-record-state { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 6px; padding: 8px; line-height: 1.5; }
.leave-table { width: 100%; }
.leave-allocation { line-height: 1.9; font-variant-numeric: tabular-nums; }
.leave-review-table :deep(td .cell) { vertical-align: top; }
/* 固定行高后内容垂直居中；勾选框是 flex 项目，需单独居中避免被拉伸到左侧。 */
.leave-table :deep(td .cell) { min-height: 42px; display: flex; flex-direction: column; justify-content: center; }
.leave-table :deep(td .cell > .el-checkbox) { align-self: center; }
.leave-replan-spin { margin-left: 6px; vertical-align: -2px; }
.leave-allocation b { font-weight: 500; }
.leave-row-status.is-ready, .leave-row-status.is-covered, .leave-row-status.is-success { color: var(--brand-accent); }
.leave-row-status.is-tolerated, .leave-row-status.is-skipped { color: var(--text-muted); }
.leave-row-status.is-unknown, .leave-row-status.is-blocked { color: var(--el-color-warning); }
.leave-row-status.is-failed { color: var(--el-color-danger); }
.leave-row-status.is-skipped { color: var(--text-muted); }
.leave-review-table :deep(.el-input__wrapper) { box-shadow: 0 0 0 1px var(--line) inset; }
.leave-review-body { position: relative; min-height: 220px; }
.leave-review-error { color: var(--el-color-danger); font-size: 12px; line-height: 1.5; margin-top: 4px; }
@media (max-width: 900px) {
  .leave-stat { flex-basis: 100%; }
  .leave-connect-group { margin-left: 0; }
  .leave-record-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 1240px) {
  .leave-topbar { gap: 6px; }
  .leave-topbar .page-actions { gap: 4px; }
  .leave-topbar .page-actions :deep(.el-button) { padding-inline: 8px; }
  .leave-field .leave-time { width: 76px; }
  .leave-topbar .page-scope, .leave-topbar .leave-field-label { display: none; }
}
</style>
