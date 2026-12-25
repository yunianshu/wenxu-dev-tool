import { ref, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'
import { toPlain } from '../utils/ipc'

/** 引导第 3 步（AI）：服务商预设、可用模型拉取与连接测试。 */
export function useWizardAiSetup() {

  const AI_PRESETS = {
    deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
    qwen: { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
    kimi: { label: 'Kimi（Moonshot）', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
    ollama: { label: 'Ollama（本地）', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5' },
    custom: { label: '自定义', baseUrl: '', model: '' },
  }

  const provider = ref('custom')
  const apiKeyInput = ref('')
  const modelOptions = ref([])
  const loadingModels = ref(false)
  const aiTesting = ref(false)
  const aiTestResult = ref(null)

  // Step 3: AI
  const canFetchModels = computed(() => Boolean(state.config.ai?.baseUrl && (state.config.ai?.keyConfigured || apiKeyInput.value)))
  const canTestAi = computed(() => Boolean(state.config.ai?.model && (state.config.ai?.keyConfigured || apiKeyInput.value)))

  function applyPreset(key) {
    const preset = AI_PRESETS[key]
    if (preset && key !== 'custom') {
      state.config.ai.baseUrl = preset.baseUrl
      state.config.ai.model = preset.model
    }
  }

  async function fetchModels() {
    if (!state.config.ai?.baseUrl || loadingModels.value) return
    loadingModels.value = true
    try {
      const r = await window.gitReport.aiModels(toPlain({
        profileId: state.config.ai.activeProfileId,
        baseUrl: state.config.ai.baseUrl,
        apiKey: apiKeyInput.value || '',
      }))
      if (r?.ok && r.models?.length) {
        modelOptions.value = r.models
        if (!state.config.ai.model) state.config.ai.model = r.models[0]
        ElMessage.success(`获取到 ${r.models.length} 个模型`)
      } else {
        ElMessage.error(`获取模型失败：${r?.error || '列表为空'}`)
      }
    } catch (e) {
      ElMessage.error(`获取模型失败：${e?.message || e}`)
    } finally {
      loadingModels.value = false
    }
  }

  async function testAi() {
    aiTesting.value = true
    aiTestResult.value = null
    try {
      const r = await window.gitReport.aiTest(toPlain({
        profileId: state.config.ai.activeProfileId,
        baseUrl: state.config.ai.baseUrl,
        apiKey: apiKeyInput.value || '',
        model: state.config.ai.model,
      }))
      aiTestResult.value = r
      if (r?.ok) ElMessage.success('AI 连接成功')
    } catch (e) {
      aiTestResult.value = { ok: false, error: e?.message || String(e) }
    } finally {
      aiTesting.value = false
    }
  }

  return { AI_PRESETS, provider, apiKeyInput, modelOptions, loadingModels, aiTesting, aiTestResult, canFetchModels, canTestAi, applyPreset, fetchModels, testAi }
}
