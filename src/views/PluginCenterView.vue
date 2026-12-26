<template>
  <section class="plugin-center" aria-labelledby="plugin-heading">
    <header class="plugin-heading">
      <h1 id="plugin-heading" class="topbar-page-title">插件中心</h1>
      <label for="startup-page">启动时打开</label>
      <el-select id="startup-page" :model-value="state.ui.workspace.start" :disabled="saving" @change="setStart">
        <el-option label="插件中心" value="plugins" />
        <el-option v-for="item in enabledPlugins" :key="item.id" :label="item.label" :value="item.id" />
      </el-select>
    </header>
    <section v-for="group in pluginGroups" :key="group.id" class="plugin-group" :aria-label="group.label">
      <h2>{{ group.label }}</h2>
      <div v-for="item in group.items" :key="item.id" class="plugin-row">
        <span class="plugin-mark" :class="item.id" aria-hidden="true"><el-icon><component :is="item.icon" /></el-icon></span>
        <h3>{{ item.label }}</h3>
        <span class="plugin-summary">{{ item.summary }}</span>
        <button type="button" class="plugin-action" :class="{ 'is-added': hasPlugin(item.id) }"
          :aria-label="(hasPlugin(item.id) ? '移除' : '添加') + item.label"
          :disabled="saving || pluginBusy(item.id)"
          :title="hasPlugin(item.id) ? '移除后保留本机配置和记录' : undefined" @click="toggle(item.id)">
          <template v-if="pluginBusy(item.id)">进行中</template>
          <template v-else-if="hasPlugin(item.id)"><el-icon><Minus /></el-icon>移除</template>
          <template v-else><el-icon><Plus /></el-icon>添加</template>
        </button>
      </div>
    </section>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { state, hasPlugin, pluginBusy } from '../store'
import { pluginGroups, plugins, resolveWorkspace } from '../utils/workspace'
import { saveUiPrefs } from '../utils/ui-prefs'

const enabledPlugins = computed(() => plugins.filter(item => hasPlugin(item.id)))
const saving = ref(false)

async function save(workspace) {
  if (saving.value) return
  saving.value = true
  const next = resolveWorkspace(workspace)
  try {
    const result = await saveUiPrefs(next)
    if (!result?.ok) throw new Error()
    state.ui.workspace = next
  } catch {
    ElMessage.error('插件偏好保存失败，请重试')
  } finally {
    saving.value = false
  }
}

function toggle(id) {
  if (pluginBusy(id)) return
  const { enabled, start } = state.ui.workspace
  save({ start, enabled: hasPlugin(id) ? enabled.filter(key => key !== id) : [...enabled, id] })
}

function setStart(start) {
  save({ enabled: state.ui.workspace.enabled, start })
}
</script>

<style scoped>
.plugin-center { width: min(88%, 980px); margin: 0 auto; padding: 22px 0 36px; }
.plugin-heading { display: flex; align-items: center; gap: 14px; margin-bottom: 28px; }
.plugin-heading h1 { margin: 0 auto 0 0; }
.plugin-heading label { font-size: 13px; color: var(--text-muted); }
.plugin-heading .el-select { width: 144px; }
.plugin-group + .plugin-group { margin-top: 28px; }
.plugin-group h2 { margin: 0 0 6px; color: var(--text-muted); font-size: 13px; font-weight: 550; }
.plugin-row { display: grid; grid-template-columns: 28px clamp(110px, 11vw, 145px) 1fr auto; align-items: center; gap: 18px; min-height: clamp(72px, 10vh, 96px); }
.plugin-row:hover h3 { color: var(--accent-strong); }
.plugin-mark { display: grid; place-items: center; font-size: 24px; color: var(--accent-strong); }
.plugin-mark.leave { --mark: #4473c9; }
.plugin-mark.navigation { --mark: #8161bf; }
.plugin-mark.projects { --mark: #bc7b13; }
.plugin-mark.terminal { --mark: #536782; }
.plugin-mark.deploy { --mark: #237db2; }
.plugin-mark:not(.fillreport) { color: color-mix(in srgb, var(--mark) 86%, var(--brand-text)); }
:root[data-theme="dark"] .plugin-mark:not(.fillreport) { color: color-mix(in srgb, var(--mark) 53%, white); }
.plugin-row h3 { margin: 0; font-size: 15px; font-weight: 600; }
.plugin-summary { color: var(--text-muted); font-size: 14px; }
.plugin-action { min-width: 72px; min-height: 36px; display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px; border: 0; padding: 0 4px; font: 550 14px var(--el-font-family); cursor: pointer; background: transparent; color: var(--accent-strong); }
.plugin-action .el-icon { font-size: 15px; }
.plugin-action.is-added { color: var(--text-muted); font-weight: 400; }
.plugin-action:not(:disabled):hover { text-decoration: underline; text-underline-offset: 4px; }
.plugin-action.is-added:not(:disabled):hover { color: var(--danger); }
.plugin-action:disabled { cursor: default; color: var(--text-muted); }
@media (max-height: 760px) {
  .plugin-center { padding-block: 12px; }
  .plugin-heading, .plugin-group + .plugin-group { margin-block: 14px; }
  .plugin-row { min-height: 66px; }
}
</style>
