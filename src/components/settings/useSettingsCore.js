import { ref, computed, inject, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../../store'
import { toPlain } from '../../utils/ipc'
import { applyTheme, normalizeTerminalFontFamily, terminalFontStack, applyTerminalFontFamily, stepTerminalFontSize, resetTerminalFontPreferences, FONT_SIZE_MIN, FONT_SIZE_MAX, FONT_SIZE_DEFAULT } from '../../utils/ui-prefs'
import { useConfigSave } from '../../composables/useConfigSave'
import { useAiSettings } from '../../composables/useAiSettings'
import { useFillAccountTest } from '../../composables/useFillAccountTest'
import { useActivitySources } from '../../composables/useActivitySources'
import { useIdentities } from '../../composables/useIdentities'
import { useProjects } from '../../composables/useProjects'
import { buildSetupStatus } from '../../utils/setup-status'
import { SKINS, SKIN_STORAGE_KEY, FONT_OPTIONS, mapLegacySection } from './themeModel'

export const SETTINGS_CORE_KEY = 'personnel-plm-settings-core'

export function useSettingsCore() {
  const core = inject(SETTINGS_CORE_KEY)
  if (!core) throw new Error('settings core not provided')
  return core
}

export function createSettingsCore({ emit }) {
  const { loadProjects } = useProjects()
  const { apiKeyInput, ztPwdInput, hpPwdInput, saveConfig, saveClearConfig } = useConfigSave()
  const ai = useAiSettings({ apiKeyInput, saveConfig, saveClearConfig })
  const fillTest = useFillAccountTest({ ztPwdInput, hpPwdInput, saveClearConfig })
  const sources = useActivitySources({ saveConfig, loadProjects })
  const identities = useIdentities({ saveConfig })

  function syncProviderFromUrl() {
    const u = state.config.ai?.baseUrl
    const hit = Object.entries(ai.AI_PRESETS || {}).find(([k, p]) => k !== 'custom' && p.baseUrl === u)
    if (hit) ai.provider.value = hit[0]
  }
  syncProviderFromUrl()

  const appVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '—'

  // 只有 AI 编辑区真正挂载时才静默补一次模型下拉（不在打开设置时全局预拉）
  let modelsRequested = false
  function ensureModelsLoaded() {
    if (modelsRequested) return
    modelsRequested = true
    if (state.config.ai?.keyConfigured && state.config.ai?.baseUrl) ai.fetchModels(false)
  }

  const themeSaveError = ref('')
  let themeSaveRequest = 0
  async function changeTheme(value) {
    const request = ++themeSaveRequest
    themeSaveError.value = ''
    try { await applyTheme(value) } catch (error) {
      if (request === themeSaveRequest) themeSaveError.value = `主题已应用，但保存失败：${error.message || error}`
    }
  }

  const closeAction = computed(() => (['ask', 'minimize', 'quit'].includes(state.config.closeAction) ? state.config.closeAction : 'ask'))
  async function saveCloseAction(value) {
    state.config.closeAction = value
    try {
      const r = await window.gitReport.configSave(toPlain(state.config))
      if (r && r.ok === false) ElMessage.error(r.error || '关闭行为保存失败')
      else ElMessage.success('关闭行为已保存')
    } catch (e) {
      ElMessage.error(`关闭行为保存失败：${(e && e.message) || e}`)
    }
  }

  const savingFillMode = ref(false)
  async function saveDefaultFillMode(value) {
    if (savingFillMode.value || value === state.config.defaultFillMode) return
    savingFillMode.value = true
    try {
      const saved = await window.gitReport.configLoad()
      if (!saved) throw new Error('无法读取已保存的配置')
      const result = await window.gitReport.configSave({ ...saved, defaultFillMode: value })
      if (!result?.ok) throw new Error(result?.error || '配置保存失败')
      state.config.defaultFillMode = value
      ElMessage.success('默认填报方式已保存')
    } catch (error) {
      ElMessage.error(`默认填报方式保存失败：${error.message || error}`)
    } finally {
      savingFillMode.value = false
    }
  }

  // 终端字体：逻辑与持久化口径同 TerminalFontSettings / utils/ui-prefs.js，模板由各主题自绘
  const customFontOpen = ref(false)
  const customFontDraft = ref('')
  const fontInputError = ref('')
  const fontSaveError = ref('')
  const customFontInputEl = ref(null)
  let fontSaveRequest = 0

  const currentFontFamily = computed(() => normalizeTerminalFontFamily(state.ui.terminalFontFamily))
  const isCustomFont = computed(() => !!currentFontFamily.value && !FONT_OPTIONS.some((o) => o.value === currentFontFamily.value))
  const terminalFontSize = computed(() => state.ui.terminalFontSize)
  const isDefaultFont = computed(() => !state.ui.terminalFontFamily && state.ui.terminalFontSize === FONT_SIZE_DEFAULT)
  const fontSelectValue = computed(() => (isCustomFont.value || customFontOpen.value ? '__custom__' : currentFontFamily.value))
  const terminalPreviewStyle = computed(() => ({ fontFamily: terminalFontStack(state.ui.terminalFontFamily), fontSize: `${state.ui.terminalFontSize}px` }))

  async function saveFont(action) {
    const request = ++fontSaveRequest
    fontSaveError.value = ''
    fontInputError.value = ''
    try {
      const result = await action()
      if (result?.ok === false) throw new Error(result.error || '无法保存界面偏好')
    } catch (error) {
      if (request === fontSaveRequest) fontSaveError.value = `字体已应用，但保存失败：${error.message || error}`
    }
  }

  function selectFont(value) {
    customFontOpen.value = false
    customFontDraft.value = ''
    fontInputError.value = ''
    return saveFont(() => applyTerminalFontFamily(value))
  }

  async function openFontCustom() {
    customFontOpen.value = true
    customFontDraft.value = isCustomFont.value ? currentFontFamily.value : ''
    fontInputError.value = ''
    await nextTick()
    customFontInputEl.value?.focus()
  }

  function onFontSelectChange(value) {
    if (value === '__custom__') openFontCustom()
    else selectFont(value)
  }

  function closeFontCustom() {
    customFontOpen.value = false
    customFontDraft.value = ''
    fontInputError.value = ''
  }

  function submitCustomFont() {
    const value = customFontDraft.value
    if (!value.trim() || normalizeTerminalFontFamily(value) !== value.trim()) {
      fontInputError.value = '请输入单个字体名称（最多 100 个字符），不能包含引号、逗号或控制字符。'
      return
    }
    customFontOpen.value = false
    customFontDraft.value = ''
    return saveFont(() => applyTerminalFontFamily(value))
  }

  function stepFont(delta) { return saveFont(() => stepTerminalFontSize(delta)) }
  function resetFont() { return saveFont(() => resetTerminalFontPreferences()) }

  // 版式与当前分区在切换皮肤时共享保留，未保存草稿不丢
  let initialSkin = 'ledger'
  try {
    const savedSkin = window.localStorage?.getItem(SKIN_STORAGE_KEY)
    if (SKINS.some((s) => s.key === savedSkin)) initialSkin = savedSkin
  } catch {}
  const skin = ref(initialSkin)
  function setSkin(key) {
    if (!SKINS.some((s) => s.key === key)) return
    skin.value = key
    try { window.localStorage?.setItem(SKIN_STORAGE_KEY, key) } catch {}
  }

  const activeNav = ref('ai')
  const focusTarget = ref('')
  const navTick = ref(0)
  function setNav(id, focus = '') {
    activeNav.value = id
    focusTarget.value = focus
    navTick.value += 1
  }
  function applyLegacySection(value) {
    const { nav, focus } = mapLegacySection(value)
    setNav(nav, focus)
  }

  const setupStatus = computed(() => buildSetupStatus(state))
  const excludeGroups = [
    { label: '依赖与构建缓存', items: ['node_modules', '.cache', 'fvm_cache', '.gradle', 'Pods'] },
    { label: 'SDK / 运行时', items: ['FlutterSDK', 'android-sdk', 'androidsdk', 'jdk'] },
    { label: 'IDE / 系统', items: ['.idea', '__MACOSX', 'Program Files'] },
  ]

  return {
    state,
    appVersion,
    skin, setSkin, activeNav, focusTarget, navTick, setNav, applyLegacySection,
    setupStatus, excludeGroups,
    apiKeyInput, ztPwdInput, hpPwdInput, saveConfig, saveClearConfig, saveFont,
    ...ai,
    switchAiProfile: async (id) => { await ai.switchAiProfile(id); syncProviderFromUrl() },
    ...fillTest,
    ...sources,
    ...identities,
    ensureModelsLoaded,
    themeSaveError, changeTheme, closeAction, saveCloseAction,
    savingFillMode, saveDefaultFillMode,
    customFontOpen, customFontDraft, fontInputError, fontSaveError, customFontInputEl,
    currentFontFamily, isCustomFont, terminalFontSize, isDefaultFont, fontSelectValue, terminalPreviewStyle,
    onFontSelectChange, closeFontCustom, submitCustomFont, stepFont, resetFont,
    openWizard: () => emit('open-wizard'),
  }
}
