import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'
import { toPlain } from '../utils/ipc'
import { pathKey } from '../utils/path'

/** 引导第 1 步（Git 目录与身份）：根目录的手动添加、选择添加与移除，本人身份的手动添加、移除与读取本机 Git 身份；每一步都走传入的 saveCurrentConfig 立即保存。 */
export function useWizardGitSetup({ saveCurrentConfig }) {

  const newRoot = ref('')
  const pickingDir = ref(false)

  const newIdName = ref('')
  const newIdEmail = ref('')
  const readingIdentity = ref(false)

  // Step 1: Git 目录 & 身份
  async function browseRoot() {
    if (pickingDir.value) return
    pickingDir.value = true
    try {
      const dir = await window.gitReport.pickDirectory?.()
      if (dir) await addRootPath(dir)
    } finally {
      pickingDir.value = false
    }
  }

  async function addRoot() {
    const v = newRoot.value.trim()
    if (!v) return
    await addRootPath(v)
    newRoot.value = ''
  }

  async function addRootPath(dir) {
    const key = pathKey(dir)
    if (!state.config.roots) state.config.roots = []
    if (state.config.roots.some((r) => pathKey(r) === key)) {
      ElMessage.info('该根目录已添加')
      return
    }
    state.config.roots.push(dir)
    await saveCurrentConfig(false)
    window.gitReport.scanRepos?.(toPlain(state.config.roots), toPlain(state.config.excludes || []), true)?.catch?.(() => {})
  }

  function removeRoot(index) {
    state.config.roots.splice(index, 1)
    saveCurrentConfig(false)
  }

  async function importLocalIdentity() {
    if (readingIdentity.value) return
    readingIdentity.value = true
    try {
      const id = await window.gitReport.getIdentity?.()
      const name = String(id?.name || '').trim()
      const email = String(id?.email || '').trim()
      if (!name && !email) {
        ElMessage.warning('未读取到本机 Git 身份，请手动填写')
        return
      }
      if (!state.config.identities) state.config.identities = []
      if (state.config.identities.some((item) => item.name === name && item.email === email)) {
        ElMessage.info('该 Git 身份已存在')
        return
      }
      state.config.identities.push({ name, email })
      await saveCurrentConfig(false)
      ElMessage.success(`已读取：${name || '未命名'} <${email}>`)
    } catch (e) {
      ElMessage.error(`读取失败：${e?.message || e}`)
    } finally {
      readingIdentity.value = false
    }
  }

  function addIdentity() {
    const name = newIdName.value.trim()
    const email = newIdEmail.value.trim()
    if (!name && !email) return
    if (!state.config.identities) state.config.identities = []
    if (!state.config.identities.some((i) => i.name === name && i.email === email)) {
      state.config.identities.push({ name, email })
    }
    saveCurrentConfig(false)
    newIdName.value = ''
    newIdEmail.value = ''
  }

  function removeIdentity(index) {
    state.config.identities.splice(index, 1)
    saveCurrentConfig(false)
  }

  return { newRoot, pickingDir, newIdName, newIdEmail, readingIdentity, browseRoot, addRoot, addRootPath, removeRoot, importLocalIdentity, addIdentity, removeIdentity }
}
