<template>
  <div class="settings-x-host">
    <Teleport v-if="topbarReady" to="#app-topbar-slot">
      <div class="sx-topbar-inner">
        <span class="sx-topbar-title">设置</span>
        <div class="sx-skin-switch" role="tablist" aria-label="设置版式切换">
          <button
            v-for="s in SKINS"
            :key="s.key"
            type="button"
            role="tab"
            :aria-selected="skin === s.key"
            :class="{ active: skin === s.key }"
            :title="s.title"
            @click="setSkin(s.key)"
          >{{ s.label }}</button>
        </div>
      </div>
    </Teleport>
    <component :is="activeSkinComponent" />
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, provide, watch } from 'vue'
import { useTopbarReady } from '../composables/useTopbarReady'
import { SKINS } from '../components/settings/themeModel'
import { SETTINGS_CORE_KEY, createSettingsCore } from '../components/settings/useSettingsCore'
import ThemeLedger from '../components/settings/ThemeLedger.vue'
import ThemeStage from '../components/settings/ThemeStage.vue'
import ThemeSignal from '../components/settings/ThemeSignal.vue'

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

const { skin, setSkin } = core
const {
  apiKeyInput, ztPwdInput, hpPwdInput, saveConfig, saveClearConfig,
  addAiProfile, switchAiProfile, clearKey, modelOptions, testResult, fetchModels,
} = core
const SKIN_COMPONENTS = { ledger: ThemeLedger, stage: ThemeStage, signal: ThemeSignal }
const activeSkinComponent = computed(() => SKIN_COMPONENTS[skin.value] || ThemeLedger)

watch(() => props.initialSection, (val) => {
  if (val) core.applyLegacySection(val)
}, { immediate: true })

let contentEl = null
onMounted(() => {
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
.sx-topbar-title { font-size: 17px; font-weight: 650; color: var(--brand-text, #18181b); flex-shrink: 0; }
.sx-skin-switch { display: inline-flex; align-items: center; padding: 3px; border-radius: 9px; background: var(--surface-subtle, var(--el-fill-color-light, #f1f3f5)); border: 1px solid var(--line, #e5e7eb); gap: 2px; -webkit-app-region: no-drag; }
.sx-skin-switch button { height: 30px; padding: 0 14px; border: 0; border-radius: 6px; background: transparent; color: var(--text-muted, #5b6270); font-size: 13px; cursor: pointer; white-space: nowrap; font-family: "Segoe UI", "Microsoft YaHei", sans-serif; }
.sx-skin-switch button:hover { color: var(--brand-text, #18181b); }
.sx-skin-switch button.active { background: var(--surface, #ffffff); color: var(--brand-text, #18181b); font-weight: 650; box-shadow: 0 1px 3px rgba(15, 23, 42, .12); }
</style>
