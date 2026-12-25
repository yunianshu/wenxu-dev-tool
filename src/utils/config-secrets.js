import { toPlain } from './ipc'

/**
 * 配置里三类密钥输入（AI Key、禅道密码、汉印密码）的保存约定，设置页与引导弹窗共用。
 * 明文只放入本次保存的 IPC 载荷，不能留在共享配置中被其他保存 / 清除操作重发。
 */

/** 已存密钥的展示掩码（只露末 4 位） */
function maskKey(key) {
  if (!key) return ''
  if (key.length <= 8) return '••••••'
  return `••••••${key.slice(-4)}`
}

/** 三类密钥输入框，连同保存成功后要回写的状态字段名 */
function secretInputs({ apiKeyInput, ztPwdInput, hpPwdInput }) {
  return [
    { section: 'ai', field: 'apiKey', input: apiKeyInput, configured: 'keyConfigured', masked: 'keyMasked', reentry: 'keyNeedsReentry' },
    { section: 'zentao', field: 'password', input: ztPwdInput, configured: 'pwdConfigured', masked: 'pwdMasked', reentry: 'pwdNeedsReentry' },
    { section: 'hanprint', field: 'password', input: hpPwdInput, configured: 'pwdConfigured', masked: 'pwdMasked', reentry: 'pwdNeedsReentry' },
  ]
}

/** 生成保存载荷：先把明文从共享配置里摘掉，再只放回载荷；本次提交的明文记在各项的 value 上。 */
function secretPayload(secrets, config) {
  for (const item of secrets) {
    config[item.section] ||= {}
    delete config[item.section][item.field]
    item.value = item.input.value
  }
  const payload = toPlain(config)
  for (const item of secrets) {
    if (item.value) payload[item.section][item.field] = item.value
  }
  return payload
}

/** 保存成功后回写「已配置 / 掩码 / 无需重输」；保存期间新输入的内容保留（保存失败时不走到这里，输入同样保留，便于重试）。 */
function markSecretsSaved(secrets, config) {
  for (const item of secrets) {
    if (!item.value) continue
    config[item.section][item.configured] = true
    config[item.section][item.masked] = maskKey(item.value)
    config[item.section][item.reentry] = false
    if (item.input.value === item.value) item.input.value = ''
  }
}

export { secretInputs, secretPayload, markSecretsSaved }
