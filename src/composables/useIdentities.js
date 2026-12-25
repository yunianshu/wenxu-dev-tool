import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'

/** 本人身份（多账号）管理：手动添加、移除与读取本机 Git 身份；保存走传入的 saveConfig。 */
export function useIdentities({ saveConfig }) {

  const readingLocalIdentity = ref(false)

  const newIdName = ref('')
  const newIdEmail = ref('')

  /** 本人身份（多账号）管理 */
  function addIdentity() {
    const name = newIdName.value.trim()
    const email = newIdEmail.value.trim()
    if (!name && !email) return
    if (!state.config.identities) state.config.identities = []
    if (!state.config.identities.some((i) => i.name === name && i.email === email)) {
      state.config.identities.push({ name, email })
    }
    saveConfig()
    newIdName.value = ''
    newIdEmail.value = ''
  }
  function removeIdentity(i) {
    state.config.identities.splice(i, 1)
    saveConfig()
  }
  async function importLocalIdentity() {
    if (readingLocalIdentity.value) return
    readingLocalIdentity.value = true
    try {
      const id = await window.gitReport.getIdentity?.()
      const name = String(id?.name || '').trim()
      const email = String(id?.email || '').trim()
      if (!name && !email) {
        ElMessage.warning('未读取到本机 Git 身份，请手动填写或先执行 git config --global user.name / user.email')
        return
      }
      if (!state.config.identities) state.config.identities = []
      if (state.config.identities.some((item) => item.name === name && item.email === email)) {
        ElMessage.info(`本机 Git 身份「${name || email}」已存在`)
        return
      }
      state.config.identities.push({ name, email })
      saveConfig()
      ElMessage.success(`已添加本机 Git 身份：${name || '未命名'} <${email}>`)
    } catch (e) {
      ElMessage.error(`读取本机 Git 身份失败：${e?.message || e}`)
    } finally {
      readingLocalIdentity.value = false
    }
  }

  return { readingLocalIdentity, newIdName, newIdEmail, addIdentity, removeIdentity, importLocalIdentity }
}
