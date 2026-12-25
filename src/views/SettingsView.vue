<template>
  <div class="settings-x-host">
    <Teleport v-if="topbarReady" to="#app-topbar-slot">
      <div class="sx-topbar-inner">
        <span class="sx-topbar-title">设置</span>
      </div>
    </Teleport>
    <ThemeLedger />
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, provide, watch } from 'vue'
import { useTopbarReady } from '../composables/useTopbarReady'
import { createSettingsCore, SETTINGS_CORE_KEY } from '../components/settings/useSettingsCore'
import ThemeLedger from '../components/settings/ThemeLedger.vue'

const emit = defineEmits(['navigate', 'open-wizard'])
const props = defineProps({
  initialSection: {
    type: String,
    default: 'ai',
    validator: (value) => ['guide', 'ai', 'git', 'identity', 'fill', 'ui', 'about'].includes(value),
  },
})

const topbarReady = useTopbarReady()
const core = createSettingsCore({ emit })
provide(SETTINGS_CORE_KEY, core)

const {
  apiKeyInput, ztPwdInput, hpPwdInput, saveConfig, saveClearConfig,
  addAiProfile, switchAiProfile, clearKey, modelOptions, testResult, fetchModels,
} = core

watch(() => props.initialSection, (val) => {
  if (val) core.applyLegacySection(val)
}, { immediate: true })

let contentEl = null
onMounted(() => {
  try { window.localStorage?.removeItem('personnel-plm-settings-skin') } catch {}
  const doc = typeof document !== 'undefined' && typeof document.querySelector === 'function' ? document : null
  contentEl = doc ? (doc.querySelector('.shell-main .content-area') || doc.querySelector('.content-area')) : null
  contentEl?.classList.add('sx-flush-area')
})
onBeforeUnmount(() => {
  contentEl?.classList.remove('sx-flush-area')
})
</script>

<style>
.content-area.sx-flush-area { padding: 0 !important; overflow: hidden !important; }
.settings-x-host { height: 100%; min-height: 0; display: flex; flex-direction: column; }
.settings-x-host > div { flex: 1; min-height: 0; }
.sx-topbar-inner { display: flex; align-items: center; justify-content: space-between; width: 100%; gap: 16px; min-width: 0; }
.sx-topbar-title { font-size: 17px; font-weight: 650; color: var(--brand-text); flex-shrink: 0; }
:root[data-theme="dark"] .l-root { color-scheme: dark; }
</style>
