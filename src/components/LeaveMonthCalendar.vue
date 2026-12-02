<template>
  <section class="leave-calendar" :aria-label="`${month} 请假日历`">
    <div class="leave-calendar-grid">
      <span v-for="weekday in weekdays" :key="weekday" class="leave-calendar-weekday">{{ weekday }}</span>
      <span v-for="blank in leadingBlanks" :key="`blank-${blank}`" aria-hidden="true" />
      <template v-for="day in days" :key="day.date">
        <button
          v-if="day.count"
          type="button"
          class="leave-calendar-date leave-calendar-button"
          :aria-label="`${day.date}，${day.count} 笔请假申请`"
          :aria-current="day.date === today ? 'date' : undefined"
          :aria-pressed="day.date === modelValue"
          @click="emit('update:modelValue', day.date === modelValue ? '' : day.date)"
        >{{ day.number }}</button>
        <span v-else class="leave-calendar-date" :aria-current="day.date === today ? 'date' : undefined">{{ day.number }}</span>
      </template>
    </div>
    <p class="leave-calendar-legend">带圆点的日期有请假申请</p>
  </section>
</template>

<script>
export function leaveRecordOccursOn(record, day) {
  const first = record.start.slice(0, 10)
  const last = record.end.slice(0, 10)
  if (day < first || day > last) return false
  // 结束时刻恰好在午夜时，当天不再占用请假时间。
  return day !== last || !/^00:00(?::00)?$/.test(record.end.slice(11))
}
</script>

<script setup>
import { computed } from 'vue'

const props = defineProps({
  month: { type: String, required: true },
  records: { type: Array, required: true },
  modelValue: { type: String, default: '' },
  today: { type: String, default: '' },
})
const emit = defineEmits(['update:modelValue'])

const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const firstDay = computed(() => new Date(`${props.month}-01T00:00:00Z`))
const leadingBlanks = computed(() => (firstDay.value.getUTCDay() + 6) % 7 || 0)
const days = computed(() => {
  const lastDay = new Date(firstDay.value)
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0)
  return Array.from({ length: lastDay.getUTCDate() }, (_, index) => {
    const number = index + 1
    const date = `${props.month}-${String(number).padStart(2, '0')}`
    const count = props.records.filter(record => leaveRecordOccursOn(record, date)).length
    return { number, date, count }
  })
})
</script>

<style scoped>
.leave-calendar {
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--brand-bg);
}
.leave-calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  grid-template-rows: auto repeat(6, 34px);
  gap: 3px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.leave-calendar-weekday {
  padding: 4px 0;
  color: var(--text-muted);
  font-size: 12px;
}
.leave-calendar-date {
  position: relative;
  display: grid;
  place-items: center;
  min-height: 34px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  color: var(--ink-soft);
}
.leave-calendar-date[aria-current='date'] { border-color: var(--line-strong); }
.leave-calendar-button {
  padding: 0 0 4px;
  cursor: pointer;
  background: var(--accent-soft);
  color: var(--accent-strong);
  font-size: inherit;
  font-weight: 600;
}
.leave-calendar-button::after {
  content: '';
  position: absolute;
  bottom: 4px;
  left: calc(50% - 2px);
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: currentColor;
}
.leave-calendar-button:hover,
.leave-calendar-button[aria-pressed='true'] { border-color: var(--accent-strong); }
.leave-calendar-button[aria-pressed='true'] {
  background: var(--accent-strong);
  color: var(--surface);
}
.leave-calendar-button:focus-visible {
  outline: 2px solid var(--accent-strong);
  outline-offset: 1px;
  z-index: 1;
}
.leave-calendar-legend {
  margin: 7px 0 0;
  color: var(--text-muted);
  font-size: 12px;
}
</style>
