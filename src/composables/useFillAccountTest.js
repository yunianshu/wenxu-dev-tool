import { ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { state } from '../store'
import { toPlain } from '../utils/ipc'

/** 一键填报账号（禅道 / 汉印）：登录测试与已存密码清除；清除走传入的 saveClearConfig。 */
export function useFillAccountTest({ ztPwdInput, hpPwdInput, saveClearConfig }) {

  // ---------- 一键填报（禅道）配置 ----------

  const ztTesting = ref(false)
  const ztTestResult = ref(null)

  async function testZentao() {
    ztTesting.value = true
    ztTestResult.value = null
    try {
      const r = await window.gitReport.fillTestLogin(toPlain({
        baseUrl: state.config.zentao.baseUrl,
        account: state.config.zentao.account,
        password: ztPwdInput.value || '', // 空则主进程使用已保存密码
      }))
      ztTestResult.value = r
      if (r?.ok) ElMessage.success('禅道登录成功')
      else ElMessage.error(`禅道登录失败：${r?.error || '未知错误'}`)
    } catch (e) {
      ztTestResult.value = { ok: false, error: (e && e.message) || String(e) }
      ElMessage.error(`禅道登录失败：${ztTestResult.value.error}`)
    } finally {
      ztTesting.value = false
    }
  }

  async function clearZtPwd() {
    try {
      await ElMessageBox.confirm('确定清除已保存的禅道密码吗？', '清除密码', { type: 'warning' })
    } catch {
      return
    }
    if (!(await saveClearConfig('zentao', 'clearPwd'))) return
    state.config.zentao.pwdConfigured = false
    state.config.zentao.pwdMasked = ''
    ztPwdInput.value = ''
    ztTestResult.value = null
  }

  // ---------- 一键填报（汉印）配置 ----------

  const hpTesting = ref(false)
  const hpTestResult = ref(null)

  async function testHanprint() {
    hpTesting.value = true
    hpTestResult.value = null
    try {
      const r = await window.gitReport.fillHpTest(toPlain({
        baseUrl: state.config.hanprint.baseUrl,
        clientId: state.config.hanprint.clientId,
        account: state.config.hanprint.account,
        password: hpPwdInput.value || '',
      }))
      hpTestResult.value = r
      if (r?.ok) ElMessage.success('汉印平台登录成功')
      else ElMessage.error(`汉印登录失败：${r?.error || '未知错误'}`)
    } catch (e) {
      hpTestResult.value = { ok: false, error: (e && e.message) || String(e) }
      ElMessage.error(`汉印登录失败：${hpTestResult.value.error}`)
    } finally {
      hpTesting.value = false
    }
  }

  async function clearHpPwd() {
    try {
      await ElMessageBox.confirm('确定清除已保存的汉印密码吗？', '清除密码', { type: 'warning' })
    } catch {
      return
    }
    if (!(await saveClearConfig('hanprint', 'clearPwd'))) return
    state.config.hanprint.pwdConfigured = false
    state.config.hanprint.pwdMasked = ''
    hpPwdInput.value = ''
    hpTestResult.value = null
  }

  return { ztTesting, ztTestResult, testZentao, clearZtPwd, hpTesting, hpTestResult, testHanprint, clearHpPwd }
}
