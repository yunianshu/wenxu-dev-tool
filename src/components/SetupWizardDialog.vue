<template>
  <el-dialog
    :model-value="modelValue"
    :width="680"
    :close-on-click-modal="false"
    :show-close="true"
    align-center
    append-to-body
    class="setup-wizard-dialog"
    aria-label="首次使用配置引导"
    @update:model-value="onVisibleChange"
  >
    <template #header>
      <div class="wizard-header">
        <div class="wizard-title-row">
          <h2 class="wizard-title">{{ stepMeta.title }}</h2>
          <span class="wizard-step-badge">{{ step + 1 }} / {{ STEPS.length }}</span>
        </div>
        <p class="wizard-subtitle">{{ stepMeta.subtitle }}</p>
      </div>
    </template>

    <div class="wizard-steps-bar" role="tablist" aria-label="引导步骤">
      <button
        v-for="(item, idx) in STEPS"
        :key="item.id"
        type="button"
        role="tab"
        class="wizard-step-dot"
        :class="{ 'is-active': idx === step, 'is-done': idx < step }"
        :aria-selected="idx === step"
        @click="step = idx"
      >
        <span class="dot-num">
          <el-icon v-if="idx < step"><Check /></el-icon>
          <template v-else>{{ idx + 1 }}</template>
        </span>
        <span class="dot-label">{{ item.label }}</span>
      </button>
    </div>

    <div class="wizard-body">
      <!-- Step 0: 欢迎与总览 -->
      <div v-if="step === 0" class="wizard-pane">
        <p class="wizard-intro">
          只需 1～2 分钟完成基础设置，就能直接开始使用。标注「可选」的功能平时不用可以跳过，之后随时可在「设置 → 快速开始」重新打开本引导。
        </p>
        <ul class="wizard-overview-list">
          <li v-for="item in status.items" :key="item.id" class="wizard-overview-item">
            <el-icon class="ov-icon" :class="{ 'is-done': item.done, 'is-warn': item.warning }">
              <CircleCheckFilled v-if="item.done && !item.warning" />
              <WarningFilled v-else-if="item.warning" />
              <InfoFilled v-else />
            </el-icon>
            <div class="ov-content">
              <div class="ov-title-row">
                <strong>{{ item.title }}</strong>
                <span class="ov-tag" :class="{ optional: !item.required }">
                  {{ item.required ? '推荐' : '可选' }}
                </span>
              </div>
              <span class="ov-summary">{{ item.summary }}</span>
            </div>
          </li>
        </ul>
      </div>

      <!-- Step 1: Git 代码目录与个人身份 -->
      <div v-else-if="step === 1" class="wizard-pane">
        <div class="wizard-block">
          <div class="wizard-block-head">
            <strong>1. 代码根目录</strong>
            <span class="wizard-hint">选择存放 Git 项目的父目录，保存后自动扫描仓库</span>
          </div>
          <div class="wizard-inline-row">
            <el-input
              v-model="newRoot"
              placeholder="输入目录路径，如 D:\Projects"
              clearable
              @keyup.enter="addRoot"
            />
            <el-button :loading="pickingDir" :disabled="pickingDir" @click="browseRoot">
              <el-icon style="margin-right: 4px"><Folder /></el-icon>浏览
            </el-button>
            <el-button type="primary" plain @click="addRoot">添加</el-button>
          </div>
          <div v-if="state.config.roots?.length" class="wizard-tags">
            <el-tag
              v-for="(r, i) in state.config.roots"
              :key="r"
              closable
              type="info"
              @close="removeRoot(i)"
            >
              {{ r }}
            </el-tag>
          </div>
          <div v-else class="wizard-empty-tip">尚未添加目录，点「浏览」选择存放代码的文件夹</div>
        </div>

        <div class="wizard-block">
          <div class="wizard-block-head">
            <strong>2. 个人 Git 身份</strong>
            <el-button size="small" plain :loading="readingIdentity" @click="importLocalIdentity">
              <el-icon style="margin-right: 4px"><User /></el-icon>读取本机 Git 身份
            </el-button>
          </div>
          <p class="wizard-hint">用于从提交记录里识别「我自己的提交」，通常与 git config user.name / user.email 一致。</p>
          <div v-if="state.config.identities?.length" class="wizard-tags">
            <el-tag
              v-for="(id, i) in state.config.identities"
              :key="`${id.name}-${id.email}-${i}`"
              closable
              type="success"
              @close="removeIdentity(i)"
            >
              {{ id.name || '未命名' }} &lt;{{ id.email }}&gt;
            </el-tag>
          </div>
          <div class="wizard-inline-row" style="margin-top: 8px">
            <el-input v-model="newIdName" placeholder="账号名" style="max-width: 150px" />
            <el-input v-model="newIdEmail" placeholder="账号邮箱" @keyup.enter="addIdentity" />
            <el-button @click="addIdentity">添加</el-button>
          </div>
        </div>
      </div>

      <!-- Step 2: 一键填报账号（可选） -->
      <div v-else-if="step === 2" class="wizard-pane">
        <div class="wizard-block">
          <div class="wizard-block-head">
            <strong>选择你需要使用的工时平台</strong>
            <span class="wizard-hint">只需填写你在用的平台，不用可跳过</span>
          </div>
          <el-radio-group v-model="fillChoice" class="wizard-platform-choice">
            <el-radio-button value="hanprint">汉印工时</el-radio-button>
            <el-radio-button value="zentao">禅道工时</el-radio-button>
            <el-radio-button value="skip">暂不使用</el-radio-button>
          </el-radio-group>
        </div>

        <div v-if="fillChoice === 'hanprint'" class="wizard-form">
          <div class="wizard-field">
            <label>平台地址</label>
            <el-input v-model="state.config.hanprint.baseUrl" placeholder="如 http://10.10.21.2:5293" />
          </div>
          <div class="wizard-field">
            <label>所属公司</label>
            <el-select v-model="state.config.hanprint.clientId" style="width: 100%">
              <el-option value="1" label="1 · 厦门汉印" />
              <el-option value="2" label="2 · 江西外协" />
            </el-select>
          </div>
          <div class="wizard-field">
            <label>工号</label>
            <el-input v-model="state.config.hanprint.account" placeholder="如 21290" autocomplete="off" />
          </div>
          <div class="wizard-field">
            <label>密码</label>
            <el-input
              v-model="hpPwdInput"
              type="password"
              show-password
              :placeholder="state.config.hanprint.pwdConfigured ? `${state.config.hanprint.pwdMasked}（留空保持不变）` : '请输入汉印平台密码'"
            />
          </div>
          <div class="wizard-test-row">
            <el-button :loading="hpTesting" :disabled="!canTestHp" @click="testHanprint">
              <el-icon style="margin-right: 4px"><Connection /></el-icon>测试连接
            </el-button>
            <el-button type="primary" plain :loading="saving" @click="saveCurrentConfig(true)">保存汉印配置</el-button>
            <span v-if="hpTestResult" class="wizard-test-msg" :class="hpTestResult.ok ? 'ok' : 'err'">
              {{ hpTestResult.ok ? '登录成功' : `登录失败：${hpTestResult.error}` }}
            </span>
          </div>
        </div>

        <div v-else-if="fillChoice === 'zentao'" class="wizard-form">
          <div class="wizard-field">
            <label>禅道地址</label>
            <el-input v-model="state.config.zentao.baseUrl" placeholder="如 http://10.11.34.2" />
          </div>
          <div class="wizard-field">
            <label>账号</label>
            <el-input v-model="state.config.zentao.account" placeholder="禅道登录账号" autocomplete="off" />
          </div>
          <div class="wizard-field">
            <label>密码</label>
            <el-input
              v-model="ztPwdInput"
              type="password"
              show-password
              :placeholder="state.config.zentao.pwdConfigured ? `${state.config.zentao.pwdMasked}（留空保持不变）` : '请输入禅道登录密码'"
            />
          </div>
          <div class="wizard-test-row">
            <el-button :loading="ztTesting" :disabled="!canTestZt" @click="testZentao">
              <el-icon style="margin-right: 4px"><Connection /></el-icon>测试连接
            </el-button>
            <el-button type="primary" plain :loading="saving" @click="saveCurrentConfig(true)">保存禅道配置</el-button>
            <span v-if="ztTestResult" class="wizard-test-msg" :class="ztTestResult.ok ? 'ok' : 'err'">
              {{ ztTestResult.ok ? '登录成功' : `登录失败：${ztTestResult.error}` }}
            </span>
          </div>
        </div>

        <div v-else class="wizard-skip-note">
          已选择暂不使用一键填报。后续如需启用，可随时在「设置 → 一键填报」填写账号。
        </div>
      </div>

      <!-- Step 3: AI 服务（可选） -->
      <div v-else-if="step === 3" class="wizard-pane">
        <div class="wizard-form">
          <div class="wizard-field">
            <label>服务商</label>
            <el-select v-model="provider" style="width: 100%" @change="applyPreset">
              <el-option v-for="(p, key) in AI_PRESETS" :key="key" :value="key" :label="p.label" />
            </el-select>
          </div>
          <div class="wizard-field">
            <label>接口地址</label>
            <el-input v-model="state.config.ai.baseUrl" placeholder="https://api.deepseek.com/v1" />
          </div>
          <div class="wizard-field">
            <label>API Key</label>
            <el-input
              v-model="apiKeyInput"
              type="password"
              show-password
              :placeholder="state.config.ai.keyConfigured ? `${state.config.ai.keyMasked}（留空保持不变）` : 'sk-...（不使用 AI 可留空跳过）'"
            />
          </div>
          <div class="wizard-field">
            <label>模型名称</label>
            <div class="wizard-inline-row">
              <el-select
                v-model="state.config.ai.model"
                filterable
                allow-create
                default-first-option
                :loading="loadingModels"
                placeholder="选择或输入模型名"
                style="flex: 1"
              >
                <el-option v-for="m in modelOptions" :key="m" :label="m" :value="m" />
              </el-select>
              <el-button :loading="loadingModels" :disabled="!canFetchModels" @click="fetchModels">获取模型</el-button>
            </div>
          </div>
          <div class="wizard-test-row">
            <el-button :loading="aiTesting" :disabled="!canTestAi" @click="testAi">
              <el-icon style="margin-right: 4px"><Connection /></el-icon>测试连接
            </el-button>
            <el-button type="primary" plain :loading="saving" @click="saveCurrentConfig(true)">保存 AI 配置</el-button>
            <span v-if="aiTestResult" class="wizard-test-msg" :class="aiTestResult.ok ? 'ok' : 'err'">
              {{ aiTestResult.ok ? `连接成功：${aiTestResult.reply}` : `连接失败：${aiTestResult.error}` }}
            </span>
          </div>
        </div>
      </div>

      <!-- Step 4: 完成 -->
      <div v-else class="wizard-pane">
        <div class="wizard-done-banner">
          <el-icon class="done-icon"><CircleCheckFilled /></el-icon>
          <div>
            <strong>配置已就绪</strong>
            <p>所有配置与凭据都保存在本机；后续可在「设置 → 快速开始」随时调整或重新打开本引导。</p>
          </div>
        </div>
        <ul class="wizard-overview-list">
          <li v-for="item in status.items" :key="item.id" class="wizard-overview-item">
            <el-icon class="ov-icon" :class="{ 'is-done': item.done, 'is-warn': item.warning }">
              <CircleCheckFilled v-if="item.done && !item.warning" />
              <WarningFilled v-else-if="item.warning" />
              <InfoFilled v-else />
            </el-icon>
            <div class="ov-content">
              <strong>{{ item.title }}</strong>
              <span class="ov-summary">{{ item.summary }}</span>
            </div>
          </li>
        </ul>
      </div>
    </div>

    <template #footer>
      <div class="wizard-footer">
        <el-button v-if="step === 0" text @click="dismissForever">稍后再说（不再自动弹出）</el-button>
        <el-button v-else @click="step -= 1">上一步</el-button>

        <div class="wizard-footer-right">
          <el-button v-if="step > 0 && step < STEPS.length - 1" text @click="nextStep">跳过此步</el-button>
          <el-button v-if="step < STEPS.length - 1" type="primary" :loading="saving" @click="handleNext">
            {{ step === 0 ? '开始配置' : '保存并下一步' }}
          </el-button>
          <template v-else>
            <el-button v-if="!state.projects.items.length" plain @click="finishAndGoProjects">前往新建项目</el-button>
            <el-button type="primary" @click="finish">完成并开始使用</el-button>
          </template>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { state } from '../store'
import { toPlain } from '../utils/ipc'
import { pathKey } from '../utils/path'
import { buildSetupStatus } from '../utils/setup-status'

const WIZARD_DISMISS_KEY = 'personnel-plm-setup-wizard-dismissed'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'navigate', 'completed'])

const STEPS = [
  { id: 'welcome', label: '概览', title: '欢迎使用 Personnel PLM', subtitle: '按步骤完成基础配置，之后无需再逐个翻找设置项。' },
  { id: 'git', label: 'Git', title: '设置 Git 目录与身份', subtitle: '添加存放代码的文件夹，并确认你本人的提交身份。' },
  { id: 'fill', label: '填报', title: '配置一键填报账号（可选）', subtitle: '按需填写汉印或禅道工时账号，不需要可跳过。' },
  { id: 'ai', label: 'AI', title: '配置 AI 服务（可选）', subtitle: '用于 AI 部署助手等智能能力，不需要可跳过。' },
  { id: 'done', label: '完成', title: '一切准备就绪', subtitle: '检查以下状态，随时可以开始使用。' },
]

const AI_PRESETS = {
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  qwen: { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  kimi: { label: 'Kimi（Moonshot）', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  ollama: { label: 'Ollama（本地）', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5' },
  custom: { label: '自定义', baseUrl: '', model: '' },
}

const step = ref(0)
const saving = ref(false)
const newRoot = ref('')
const pickingDir = ref(false)
const newIdName = ref('')
const newIdEmail = ref('')
const readingIdentity = ref(false)

const fillChoice = ref('hanprint')
const hpPwdInput = ref('')
const hpTesting = ref(false)
const hpTestResult = ref(null)
const ztPwdInput = ref('')
const ztTesting = ref(false)
const ztTestResult = ref(null)

const provider = ref('custom')
const apiKeyInput = ref('')
const modelOptions = ref([])
const loadingModels = ref(false)
const aiTesting = ref(false)
const aiTestResult = ref(null)

const status = computed(() => buildSetupStatus(state))
const stepMeta = computed(() => STEPS[step.value] || STEPS[0])

watch(() => props.modelValue, (open) => {
  if (!open) return
  step.value = 0
  hpTestResult.value = null
  ztTestResult.value = null
  aiTestResult.value = null
  if (state.config.hanprint?.account) fillChoice.value = 'hanprint'
  else if (state.config.zentao?.account) fillChoice.value = 'zentao'
  else fillChoice.value = 'hanprint'
})

function onVisibleChange(val) {
  emit('update:modelValue', val)
}

function maskKey(key) {
  if (!key) return ''
  if (key.length <= 8) return '••••••'
  return `••••••${key.slice(-4)}`
}

function markWizardDone() {
  try { window.localStorage?.setItem(WIZARD_DISMISS_KEY, '1') } catch { /* 忽略本地存储异常 */ }
}

function dismissForever() {
  markWizardDone()
  emit('update:modelValue', false)
  ElMessage.info('已关闭引导，之后可在「设置 → 快速开始」随时重新打开')
}

function finish() {
  markWizardDone()
  emit('update:modelValue', false)
  emit('completed')
}

function finishAndGoProjects() {
  finish()
  emit('navigate', 'projects')
}

function nextStep() {
  if (step.value < STEPS.length - 1) step.value += 1
}

async function handleNext() {
  if (step.value === 0) {
    nextStep()
    return
  }
  const ok = await saveCurrentConfig(false)
  if (ok) nextStep()
}

async function saveCurrentConfig(showToast) {
  saving.value = true
  try {
    const secrets = [
      { section: 'ai', field: 'apiKey', input: apiKeyInput, configured: 'keyConfigured', masked: 'keyMasked', reentry: 'keyNeedsReentry' },
      { section: 'zentao', field: 'password', input: ztPwdInput, configured: 'pwdConfigured', masked: 'pwdMasked', reentry: 'pwdNeedsReentry' },
      { section: 'hanprint', field: 'password', input: hpPwdInput, configured: 'pwdConfigured', masked: 'pwdMasked', reentry: 'pwdNeedsReentry' },
    ]
    for (const item of secrets) {
      state.config[item.section] ||= {}
      delete state.config[item.section][item.field]
      item.value = item.input.value
    }
    const payload = toPlain(state.config)
    for (const item of secrets) {
      if (item.value) payload[item.section][item.field] = item.value
    }
    const r = await window.gitReport.configSave(payload)
    if (r === false || r?.ok === false) throw new Error(r?.error || '配置保存失败')
    for (const item of secrets) {
      if (!item.value) continue
      state.config[item.section][item.configured] = true
      state.config[item.section][item.masked] = maskKey(item.value)
      state.config[item.section][item.reentry] = false
      if (item.input.value === item.value) item.input.value = ''
    }
    if (state.config.ai?.activeProfileId && Array.isArray(state.config.ai.profiles)) {
      const { profiles, activeProfileId, ...active } = toPlain(state.config.ai)
      state.config.ai.profiles = profiles.map((p) => (p.id === activeProfileId ? active : p))
    }
    if (showToast) ElMessage.success('配置已保存')
    return true
  } catch (e) {
    ElMessage.error(`配置保存失败：${e?.message || e}`)
    return false
  } finally {
    saving.value = false
  }
}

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
</script>

<style scoped>
.wizard-header { display: flex; flex-direction: column; gap: 4px; padding-right: 24px; }
.wizard-title-row { display: flex; align-items: center; gap: 10px; }
.wizard-title { margin: 0; font-size: 18px; font-weight: 600; color: var(--brand-text); }
.wizard-step-badge {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--el-fill-color);
  color: var(--text-muted);
}
.wizard-subtitle { margin: 0; font-size: 13px; color: var(--text-muted); }

.wizard-steps-bar {
  display: flex;
  gap: 8px;
  padding: 0 0 16px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--line);
}
.wizard-step-dot {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 6px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.wizard-step-dot:hover { background: var(--el-fill-color-lighter); }
.wizard-step-dot.is-active {
  background: color-mix(in srgb, var(--brand-accent, var(--el-color-primary)) 10%, transparent);
  border-color: color-mix(in srgb, var(--brand-accent, var(--el-color-primary)) 32%, transparent);
  color: var(--brand-accent, var(--el-color-primary));
  font-weight: 600;
}
.wizard-step-dot.is-done { color: var(--success, #2d7a47); }
.dot-num {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  background: var(--el-fill-color);
}
.wizard-step-dot.is-active .dot-num {
  background: var(--brand-accent, var(--el-color-primary));
  color: #fff;
}
.wizard-step-dot.is-done .dot-num {
  background: color-mix(in srgb, var(--success, #2d7a47) 14%, transparent);
  color: var(--success, #2d7a47);
}

.wizard-body { min-height: 250px; }
.wizard-pane { display: flex; flex-direction: column; gap: 16px; }
.wizard-intro { margin: 0; font-size: 13px; line-height: 1.6; color: var(--text-muted); }

.wizard-overview-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.wizard-overview-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.ov-icon { margin-top: 2px; font-size: 17px; color: var(--text-muted); }
.ov-icon.is-done { color: var(--success, #2d7a47); }
.ov-icon.is-warn { color: var(--warning, #d9822b); }
.ov-content { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ov-title-row { display: flex; align-items: center; gap: 8px; }
.ov-content strong { font-size: 13px; color: var(--brand-text); }
.ov-tag {
  font-size: 11px;
  line-height: 17px;
  padding: 0 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--brand-accent, var(--el-color-primary)) 12%, transparent);
  color: var(--brand-accent, var(--el-color-primary));
}
.ov-tag.optional { background: var(--el-fill-color); color: var(--text-muted); }
.ov-summary { font-size: 12px; color: var(--text-muted); }

.wizard-block { display: flex; flex-direction: column; gap: 8px; }
.wizard-block-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.wizard-block-head strong { font-size: 13px; color: var(--brand-text); }
.wizard-hint { margin: 0; font-size: 12px; color: var(--text-muted); }
.wizard-inline-row { display: flex; align-items: center; gap: 8px; }
.wizard-tags { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
.wizard-empty-tip, .wizard-skip-note {
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--el-fill-color-lighter);
  color: var(--text-muted);
  font-size: 12.5px;
}

.wizard-form { display: flex; flex-direction: column; gap: 12px; }
.wizard-field { display: grid; grid-template-columns: 76px minmax(0, 1fr); align-items: center; gap: 10px; }
.wizard-field label { font-size: 13px; color: var(--brand-text-sub, var(--text-muted)); text-align: right; }
.wizard-test-row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding-left: 86px; }
.wizard-test-msg { font-size: 12px; }
.wizard-test-msg.ok { color: var(--success, #2d7a47); }
.wizard-test-msg.err { color: var(--el-color-danger); }

.wizard-done-banner {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--success, #2d7a47) 10%, transparent);
}
.done-icon { font-size: 24px; color: var(--success, #2d7a47); margin-top: 2px; }
.wizard-done-banner strong { font-size: 14px; color: var(--brand-text); }
.wizard-done-banner p { margin: 4px 0 0; font-size: 12.5px; color: var(--text-muted); line-height: 1.5; }

.wizard-footer { display: flex; align-items: center; justify-content: space-between; width: 100%; }
.wizard-footer-right { display: flex; align-items: center; gap: 8px; }
</style>
