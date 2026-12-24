<template>
  <section class="setup-checklist" :class="{ 'is-compact': compact }" aria-label="初始化配置引导">
    <header class="setup-head">
      <div class="setup-head-main">
        <h3>{{ title }}</h3>
        <span class="setup-progress-pill" :class="{ 'is-ready': status.allRequiredDone }">
          {{ status.allRequiredDone ? '核心已就绪' : `基础项 ${status.requiredDoneCount}/${status.requiredTotalCount}` }}
          · 共 {{ status.doneCount }}/{{ status.totalCount }}
        </span>
      </div>
      <p v-if="subtitle" class="setup-subtitle">{{ subtitle }}</p>
    </header>

    <div class="setup-progress-track" role="progressbar" :aria-valuenow="status.doneCount" :aria-valuemin="0" :aria-valuemax="status.totalCount">
      <div class="setup-progress-bar" :style="{ width: `${progressPercent}%` }" />
    </div>

    <ul class="setup-list">
      <li
        v-for="(item, index) in status.items"
        :key="item.id"
        class="setup-item"
        :class="{ 'is-done': item.done, 'is-warning': item.warning }"
      >
        <div class="setup-marker" aria-hidden="true">
          <el-icon v-if="item.done && !item.warning"><CircleCheckFilled /></el-icon>
          <el-icon v-else-if="item.warning"><WarningFilled /></el-icon>
          <span v-else>{{ index + 1 }}</span>
        </div>
        <div class="setup-item-body">
          <div class="setup-item-title-row">
            <strong>{{ item.title }}</strong>
            <span class="setup-tag" :class="{ optional: !item.required }">
              {{ item.required ? '推荐' : '可选' }}
            </span>
            <span class="setup-item-summary">{{ item.summary }}</span>
          </div>
          <p class="setup-item-desc">{{ item.desc }}</p>
        </div>
        <el-button
          size="small"
          :type="item.done && !item.warning ? 'default' : 'primary'"
          :plain="!(item.done && !item.warning)"
          @click="handleAction(item)"
        >
          {{ item.actionLabel }}
        </el-button>
      </li>
    </ul>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { state } from '../store'
import { buildSetupStatus } from '../utils/setup-status'

const props = defineProps({
  title: { type: String, default: '快速开始 · 配置清单' },
  subtitle: { type: String, default: '完成下面几步即可开始日常使用；标注「可选」的能力按需启用即可。' },
  compact: { type: Boolean, default: false },
})

const emit = defineEmits(['action'])

const status = computed(() => buildSetupStatus(state))
const progressPercent = computed(() => {
  if (!status.value.totalCount) return 0
  return Math.round((status.value.doneCount / status.value.totalCount) * 100)
})

function handleAction(item) {
  emit('action', item)
}
</script>

<style scoped>
.setup-checklist {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel-bg, var(--el-bg-color));
  padding: 18px 20px;
}
.setup-checklist.is-compact {
  margin-top: 18px;
  max-width: 780px;
}
.setup-head-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.setup-head-main h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--brand-text);
}
.setup-progress-pill {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--el-fill-color-light);
  color: var(--text-muted);
}
.setup-progress-pill.is-ready {
  color: var(--success, #2d7a47);
  background: color-mix(in srgb, var(--success, #2d7a47) 12%, transparent);
}
.setup-subtitle {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--text-muted);
  line-height: 1.5;
}
.setup-progress-track {
  height: 4px;
  border-radius: 999px;
  background: var(--el-fill-color);
  margin: 14px 0 12px;
  overflow: hidden;
}
.setup-progress-bar {
  height: 100%;
  background: var(--brand-accent, var(--el-color-primary));
  transition: width 0.25s ease;
}
.setup-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.setup-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 10px;
  border-radius: 8px;
  border: 1px solid transparent;
  transition: background 0.15s ease;
}
.setup-item:hover {
  background: var(--el-fill-color-lighter);
}
.setup-marker {
  flex: 0 0 24px;
  height: 24px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
  background: var(--el-fill-color);
  color: var(--text-muted);
}
.setup-item.is-done .setup-marker {
  background: transparent;
  color: var(--success, #2d7a47);
  font-size: 20px;
}
.setup-item.is-warning .setup-marker {
  background: transparent;
  color: var(--warning, #d9822b);
  font-size: 20px;
}
.setup-item-body {
  flex: 1;
  min-width: 0;
}
.setup-item-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.setup-item-title-row strong {
  font-size: 13px;
  color: var(--brand-text);
}
.setup-tag {
  font-size: 11px;
  line-height: 18px;
  padding: 0 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--brand-accent, var(--el-color-primary)) 12%, transparent);
  color: var(--brand-accent, var(--el-color-primary));
}
.setup-tag.optional {
  background: var(--el-fill-color);
  color: var(--text-muted);
}
.setup-item-summary {
  font-size: 12px;
  color: var(--text-muted);
}
.setup-item.is-warning .setup-item-summary {
  color: var(--warning, #d9822b);
}
.setup-item-desc {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--brand-text-sub, var(--text-muted));
  line-height: 1.45;
}
@media (max-width: 640px) {
  .setup-item {
    flex-wrap: wrap;
  }
}
</style>
