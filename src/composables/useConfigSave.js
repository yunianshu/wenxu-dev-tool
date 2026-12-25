import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'
import { toPlain } from '../utils/ipc'
import { secretInputs, secretPayload, markSecretsSaved } from '../utils/config-secrets'

/** 配置保存：三类密钥输入框（AI Key / 禅道密码 / 汉印密码）、整份配置保存（含当前 AI 配置写回配置列表）与密钥清除。 */
export function useConfigSave() {

  /** API Key 输入框（不直接绑定 state.config.ai.apiKey —— 明文 Key 只存主进程） */
  const apiKeyInput = ref('')

  /** 禅道密码输入框（明文密码只存主进程，与 AI Key 同约定） */
  const ztPwdInput = ref('')

  /** 汉印密码输入框（明文密码只存主进程，与禅道密码同约定） */
  const hpPwdInput = ref('')

  /** 保存全部配置；AI 密钥：输入了新 Key 则替换，留空则主进程保留既有；禅道密码同规则 */
  async function saveConfig() {
    if (state.config.ai.activeProfileId && !String(state.config.ai.name || '').trim()) {
      ElMessage.error('请填写配置名称')
      return false
    }
    // 三类密钥的明文处理与保存后回写见 utils/config-secrets.js（与引导弹窗共用）
    const secrets = secretInputs({ apiKeyInput, ztPwdInput, hpPwdInput })
    const payload = secretPayload(secrets, state.config)
    try {
      const r = await window.gitReport.configSave(payload)
      if (r === false || r?.ok === false) throw new Error(r?.error || '配置保存失败')
      markSecretsSaved(secrets, state.config)
      const { profiles = [], activeProfileId, ...active } = toPlain(state.config.ai)
      state.config.ai.profiles = profiles.map(p => p.id === activeProfileId ? active : p)
      return true
    } catch (e) {
      ElMessage.error(`配置保存失败：${(e && e.message) || e}`)
      return false
    }
  }

  /** 清除已存密钥/密码类配置；成功才更新本地展示状态（失败时磁盘仍保留原值） */
  async function saveClearConfig(section, flag) {
    const payload = toPlain(state.config)
    delete payload.ai?.apiKey
    delete payload.zentao?.password
    delete payload.hanprint?.password
    payload[section][flag] = true
    let ok = true
    let error = ''
    try {
      const r = await window.gitReport.configSave(payload)
      if (r === false || r?.ok === false) { ok = false; error = r?.error || '操作失败' }
    } catch (e) {
      ok = false
      error = (e && e.message) || String(e)
    }
    if (ok) delete state.config[section][section === 'ai' ? 'apiKey' : 'password']
    if (!ok) ElMessage.error(`清除失败（${error}），配置未修改`)
    return ok
  }

  return { apiKeyInput, ztPwdInput, hpPwdInput, saveConfig, saveClearConfig }
}
