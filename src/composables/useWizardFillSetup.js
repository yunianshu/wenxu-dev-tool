import { ref, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'
import { toPlain } from '../utils/ipc'

/** 引导第 2 步（填报）：汉印 / 禅道账号的登录测试与可测试判定。 */
export function useWizardFillSetup() {

  const hpPwdInput = ref('')
  const hpTesting = ref(false)
  const hpTestResult = ref(null)
  const ztPwdInput = ref('')
  const ztTesting = ref(false)
  const ztTestResult = ref(null)

  // Step 2: 填报
  const canTestHp = computed(() => Boolean(state.config.hanprint?.baseUrl && state.config.hanprint?.account && (state.config.hanprint?.pwdConfigured || hpPwdInput.value)))
  const canTestZt = computed(() => Boolean(state.config.zentao?.baseUrl && state.config.zentao?.account && (state.config.zentao?.pwdConfigured || ztPwdInput.value)))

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
    } catch (e) {
      hpTestResult.value = { ok: false, error: e?.message || String(e) }
    } finally {
      hpTesting.value = false
    }
  }

  async function testZentao() {
    ztTesting.value = true
    ztTestResult.value = null
    try {
      const r = await window.gitReport.fillTestLogin(toPlain({
        baseUrl: state.config.zentao.baseUrl,
        account: state.config.zentao.account,
        password: ztPwdInput.value || '',
      }))
      ztTestResult.value = r
      if (r?.ok) ElMessage.success('禅道登录成功')
    } catch (e) {
      ztTestResult.value = { ok: false, error: e?.message || String(e) }
    } finally {
      ztTesting.value = false
    }
  }

  return { hpPwdInput, hpTesting, hpTestResult, ztPwdInput, ztTesting, ztTestResult, canTestHp, canTestZt, testHanprint, testZentao }
}
