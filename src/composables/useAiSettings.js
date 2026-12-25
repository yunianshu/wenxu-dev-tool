import { ref, computed } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { state } from '../store'
import { toPlain } from '../utils/ipc'

/** AI 服务配置：服务商预设、多配置（profile）的新增与切换、可用模型拉取、连接测试与密钥清除；保存走传入的 saveConfig / saveClearConfig。 */
export function useAiSettings({ apiKeyInput, saveConfig, saveClearConfig }) {

  // ---------- AI 模型配置 ----------
  const AI_PRESETS = {
    openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    kimi: { label: 'Kimi（Moonshot）', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
    qwen: { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    ollama: { label: 'Ollama（本地）', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5' },
    custom: { label: '自定义', baseUrl: '', model: '' },
  }
  const provider = ref('custom')
  const testing = ref(false)
  const testResult = ref(null)

  /** 可用模型列表（从接口 /models 拉取） */
  const modelOptions = ref([])
  const loadingModels = ref(false)
  const profileBusy = ref(false)

  function activateAiProfile(profile, profiles) {
    state.config.ai = { ...profile, profiles, activeProfileId: profile.id }
    apiKeyInput.value = ''
    modelOptions.value = []
    testResult.value = null
    provider.value = 'custom'
  }

  async function switchAiProfile(id) {
    if (profileBusy.value || id === state.config.ai.activeProfileId) return
    profileBusy.value = true
    try {
      if (!(await saveConfig())) return
      const previous = toPlain(state.config.ai)
      const target = previous.profiles.find(p => p.id === id)
      if (!target) return
      activateAiProfile(target, previous.profiles)
      if (!(await saveConfig())) activateAiProfile(previous, previous.profiles)
      else ElMessage.success(`已切换到 ${state.config.ai.name}`)
    } finally { profileBusy.value = false }
  }

  async function addAiProfile() {
    if (profileBusy.value) return
    profileBusy.value = true
    try {
      if (!(await saveConfig())) return
      const previous = toPlain(state.config.ai)
      const profile = { id: crypto.randomUUID(), name: `配置 ${previous.profiles.length + 1}`, baseUrl: '', model: '', temperature: 0.7, keyConfigured: false, keyMasked: '' }
      activateAiProfile(profile, [...previous.profiles, profile])
      if (!(await saveConfig())) activateAiProfile(previous, previous.profiles)
      else ElMessage.success('已新增配置，请填写服务地址、密钥和模型后保存')
    } finally { profileBusy.value = false }
  }

  function applyPreset(key) {
    const p = AI_PRESETS[key]
    if (p && key !== 'custom') {
      state.config.ai.baseUrl = p.baseUrl
      state.config.ai.model = p.model
    }
    // 切换预设后拉取该接口的可用模型列表（填充下拉）
    fetchModels(false)
  }

  /** 拉取可用模型列表；showSuccess=false 时静默（启动自动加载场景） */
  async function fetchModels(showSuccess = true) {
    if (!state.config.ai.baseUrl || loadingModels.value) return
    const profileId = state.config.ai.activeProfileId
    const baseUrl = state.config.ai.baseUrl
    loadingModels.value = true
    try {
      const r = await window.gitReport.aiModels(toPlain({
        profileId: state.config.ai.activeProfileId,
        baseUrl: state.config.ai.baseUrl,
        apiKey: apiKeyInput.value || '',
      }))
      if (profileId !== state.config.ai.activeProfileId || baseUrl !== state.config.ai.baseUrl) return
      if (r?.ok && r.models?.length) {
        modelOptions.value = r.models
        // 仅在未选择模型时自动挑第一个：用户自定义/服务端未列出的模型名不能被静默覆盖
        if (!state.config.ai.model) {
          state.config.ai.model = r.models[0]
        }
        if (showSuccess) ElMessage.success(`获取到 ${r.models.length} 个模型`)
      } else if (showSuccess) {
        ElMessage.error(`获取模型失败：${r?.error || '列表为空'}`)
      }
    } catch (e) {
      if (showSuccess) ElMessage.error(`获取模型失败：${(e && e.message) || e}`)
    } finally {
      loadingModels.value = false
    }
  }

  const canFetchModels = computed(() => !!(state.config.ai.baseUrl && (state.config.ai.keyConfigured || apiKeyInput.value)))

  async function clearKey() {
    try {
      await ElMessageBox.confirm('确定清除已保存的 API Key 吗？', '清除密钥', { type: 'warning' })
    } catch {
      return
    }
    if (!(await saveClearConfig('ai', 'clearKey'))) return
    state.config.ai.keyConfigured = false
    state.config.ai.keyMasked = ''
    apiKeyInput.value = ''
    testResult.value = null
  }

  const canTest = computed(() => !!(state.config.ai.model && (state.config.ai.keyConfigured || apiKeyInput.value)))

  async function testAi() {
    const profileId = state.config.ai.activeProfileId
    const model = state.config.ai.model
    testing.value = true
    testResult.value = null
    try {
      const r = await window.gitReport.aiTest(toPlain({
        profileId: state.config.ai.activeProfileId,
        baseUrl: state.config.ai.baseUrl,
        apiKey: apiKeyInput.value || '', // 空则主进程使用已存 Key
        model: state.config.ai.model,
      }))
      if (profileId !== state.config.ai.activeProfileId || model !== state.config.ai.model) return
      testResult.value = r
      if (r?.ok) ElMessage.success('连接成功')
      else ElMessage.error(`连接失败：${r?.error || '未知错误'}`)
    } catch (e) {
      testResult.value = { ok: false, error: (e && e.message) || String(e) }
      ElMessage.error(`连接失败：${testResult.value.error}`)
    } finally {
      testing.value = false
    }
  }

  return { AI_PRESETS, provider, testing, testResult, modelOptions, loadingModels, profileBusy, canFetchModels, canTest, activateAiProfile, switchAiProfile, addAiProfile, applyPreset, fetchModels, clearKey, testAi }
}
