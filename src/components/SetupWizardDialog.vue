<template>
  <el-dialog
    :model-value="modelValue"
    :width="680"
    :close-on-click-modal="false"
    :show-close="true"
    align-center
    append-to-body
    class="setup-wizard-dialog"
    aria-label="配置向导"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template #header>
      <h2 class="wizard-title">{{ stepMeta.title }}</h2>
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

    <div :key="stepMeta.id" class="wizard-body">
      <!-- Step 0: 欢迎与总览 -->
      <div v-if="step === 0" class="wizard-pane">
        <ul class="wizard-overview-list">
          <li v-for="item in statusItems" :key="item.id" class="wizard-overview-item">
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

      <!-- Step 1: Git 代码目录与个人身份 -->
      <div v-else-if="stepMeta.id === 'git'" class="wizard-pane">
        <div class="wizard-block">
          <div class="wizard-block-head">
            <strong>1. 代码根目录</strong>
            <span class="wizard-hint">保存后扫描所选目录</span>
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
          <div v-else class="wizard-empty-tip">尚未添加目录，点「浏览」选择或使用下方自动查找</div>
          <div class="wizard-discover-bar">
            <el-button
              size="small"
              type="primary"
              plain
              :loading="discovering && discoverMode === 'quick'"
              :disabled="discovering && discoverMode !== 'quick'"
              @click="startDiscover('quick')"
            >
              <el-icon style="margin-right: 4px"><Search /></el-icon>自动查找本机 Git 项目
            </el-button>
            <el-button
              size="small"
              plain
              :loading="discovering && discoverMode === 'full'"
              :disabled="discovering && discoverMode !== 'full'"
              @click="startDiscover('full')"
            >
              深度全盘扫描
            </el-button>
            <el-button v-if="discovering" size="small" text type="danger" @click="stopDiscover">
              停止搜索
            </el-button>
            <span v-if="discovering" class="wizard-discover-status" :title="discoverCurrent">
              已检查 {{ discoverScanned }} 个目录 · 发现 {{ discoverRepos.length }} 个仓库
            </span>
            <span v-else-if="discoverDone" class="wizard-discover-status">
              {{ discoverCancelled ? '已停止搜索' : '搜索完成' }} · 共发现 {{ discoverRepos.length }} 个仓库
            </span>
          </div>

          <div v-if="discoverRepos.length" class="wizard-discover-panel">
            <div class="wizard-discover-head">
              <span class="wizard-discover-summary">
                已选中 {{ selectedDiscoverRepos.length }} / {{ discoverRepos.length }} 个 Git 项目（归并出 {{ selectedDiscoverRoots.length }} 个根目录）
              </span>
              <div class="wizard-discover-actions">
                <el-button size="small" link @click="selectAllDiscover">全选</el-button>
                <el-button size="small" link @click="clearDiscoverSelection">清空</el-button>
                <el-button
                  size="small"
                  type="primary"
                  :disabled="!selectedDiscoverRoots.length"
                  @click="addSelectedDiscoverRoots"
                >
                  添加选中根目录
                </el-button>
              </div>
            </div>
            <div class="wizard-discover-list">
              <label
                v-for="item in discoverRepoItems"
                :key="item.key"
                class="wizard-discover-item"
              >
                <el-checkbox
                  :model-value="item.checked"
                  :disabled="item.rootAdded"
                  @change="(val) => toggleDiscoverRepo(item.key, val)"
                />
                <div class="wizard-discover-meta">
                  <div class="wizard-discover-name-row">
                    <strong>{{ item.name }}</strong>
                    <span v-if="item.rootAdded" class="wizard-discover-tag">根目录已添加</span>
                  </div>
                  <span class="wizard-discover-path" :title="item.repo">{{ item.repo }}</span>
                </div>
              </label>
            </div>
          </div>
          <div v-else-if="discoverDone && !discovering && !discoverCancelled" class="wizard-empty-tip">
            {{ discoverMode === 'quick' ? '快速扫描未发现 Git 项目，可尝试「深度全盘扫描」或手动选择目录。' : '未在常见非系统目录中发现 Git 项目，请手动点「浏览」添加。' }}
          </div>
        </div>

        <div class="wizard-block">
          <div class="wizard-block-head">
            <strong>2. 个人 Git 身份</strong>
            <el-button size="small" plain :loading="readingIdentity" @click="importLocalIdentity">
              <el-icon style="margin-right: 4px"><User /></el-icon>读取本机 Git 身份
            </el-button>
          </div>
          <p class="wizard-hint">填写 Git 提交时使用的姓名和邮箱。</p>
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
      <div v-else-if="stepMeta.id === 'fill'" class="wizard-pane">
        <div class="wizard-block">
          <el-radio-group v-model="fillChoice" class="wizard-platform-choice" aria-label="工时平台">
            <el-radio-button value="hanprint">汉印工时</el-radio-button>
            <el-radio-button value="zentao">禅道工时</el-radio-button>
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
            <el-input v-model="state.config.hanprint.account" placeholder="请输入工号" autocomplete="off" />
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
            <span v-if="ztTestResult" class="wizard-test-msg" :class="ztTestResult.ok ? 'ok' : 'err'">
              {{ ztTestResult.ok ? '登录成功' : `登录失败：${ztTestResult.error}` }}
            </span>
          </div>
        </div>

      </div>

      <!-- Step 3: AI 服务（可选） -->
      <div v-else-if="stepMeta.id === 'ai'" class="wizard-pane">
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
            <span v-if="aiTestResult" class="wizard-test-msg" :class="aiTestResult.ok ? 'ok' : 'err'">
              {{ aiTestResult.ok ? `连接成功：${aiTestResult.reply}` : `连接失败：${aiTestResult.error}` }}
            </span>
          </div>
        </div>
      </div>

      <!-- Step 4: 完成 -->
      <div v-else class="wizard-pane">
        <ul class="wizard-overview-list">
          <li v-for="item in statusItems" :key="item.id" class="wizard-overview-item">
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
        <el-button v-if="step === 0" text @click="emit('update:modelValue', false)">取消</el-button>
        <el-button v-else @click="step -= 1">上一步</el-button>

        <div class="wizard-footer-right">
          <el-button v-if="step > 0 && step < STEPS.length - 1" text @click="nextStep">跳过此步</el-button>
          <el-button v-if="step < STEPS.length - 1" type="primary" :loading="saving" @click="handleNext">
            {{ step === 0 ? '开始配置' : '保存并下一步' }}
          </el-button>
          <template v-else>
            <el-button v-if="hasSetting('projects') && !state.projects.items.length" plain @click="finishAndGoProjects">前往新建项目</el-button>
            <el-button type="primary" @click="finish">完成</el-button>
          </template>
        </div>
      </div>
    </template>
  </el-dialog>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { state, hasSetting } from '../store'
import { toPlain } from '../utils/ipc'
import { buildSetupStatus } from '../utils/setup-status'
import { secretInputs, secretPayload, markSecretsSaved } from '../utils/config-secrets'
import { useWizardGitSetup } from '../composables/useWizardGitSetup'
import { useRepoDiscovery } from '../composables/useRepoDiscovery'
import { useWizardFillSetup } from '../composables/useWizardFillSetup'
import { useWizardAiSetup } from '../composables/useWizardAiSetup'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'navigate', 'completed'])

const STEPS = computed(() => [
  { id: 'welcome', label: '概览', title: '配置向导' },
  { id: 'git', label: 'Git', title: 'Git 目录与身份' },
  { id: 'fill', label: '填报', title: '工时填报账号' },
  { id: 'ai', label: 'AI', title: 'AI 服务' },
  { id: 'done', label: '完成', title: '配置结果' },
].filter(item => hasSetting(item.id)))

const step = ref(0)
const saving = ref(false)

const {
  newRoot, pickingDir, newIdName, newIdEmail, readingIdentity,
  browseRoot, addRoot, addRootPath, removeRoot, importLocalIdentity, addIdentity, removeIdentity,
} = useWizardGitSetup({ saveCurrentConfig })
const {
  discovering, discoverMode, discoverScanned, discoverCurrent, discoverDone, discoverCancelled, discoverRepos,
  discoverCheckedKeys, discoverSuggestedRoots, discoverRepoItems, selectedDiscoverRepos, selectedDiscoverRoots,
  stopDiscover, toggleDiscoverRepo, selectAllDiscover, clearDiscoverSelection, addSelectedDiscoverRoots, startDiscover,
} = useRepoDiscovery({ saveCurrentConfig })
const { hpPwdInput, hpTesting, hpTestResult, ztPwdInput, ztTesting, ztTestResult, canTestHp, canTestZt, testHanprint, testZentao } = useWizardFillSetup()
const { AI_PRESETS, provider, apiKeyInput, modelOptions, loadingModels, aiTesting, aiTestResult, canFetchModels, canTestAi, applyPreset, fetchModels, testAi } = useWizardAiSetup()

const fillChoice = ref('hanprint')

const statusItems = computed(() => buildSetupStatus(state).items.filter(item => hasSetting(item.id)))
const stepMeta = computed(() => STEPS.value[step.value] || STEPS.value[0])

watch(() => props.modelValue, (open) => {
  if (!open) {
    stopDiscover()
    return
  }
  step.value = 0
  hpTestResult.value = null
  ztTestResult.value = null
  aiTestResult.value = null
  if (state.config.hanprint?.account) fillChoice.value = 'hanprint'
  else if (state.config.zentao?.account) fillChoice.value = 'zentao'
  else fillChoice.value = 'hanprint'
})

function finish() {
  emit('update:modelValue', false)
  emit('completed')
}

function finishAndGoProjects() {
  finish()
  emit('navigate', 'projects')
}

function nextStep() {
  if (step.value < STEPS.value.length - 1) step.value += 1
}

async function handleNext() {
  if (step.value === 0) {
    nextStep()
    return
  }
  const ok = await saveCurrentConfig()
  if (ok) nextStep()
}

async function saveCurrentConfig() {
  saving.value = true
  try {
    // 三类密钥的明文处理与保存后回写见 utils/config-secrets.js（与设置页共用）
    const secrets = secretInputs({ apiKeyInput, ztPwdInput, hpPwdInput })
    const payload = secretPayload(secrets, state.config)
    const r = await window.gitReport.configSave(payload)
    if (r === false || r?.ok === false) throw new Error(r?.error || '配置保存失败')
    markSecretsSaved(secrets, state.config)
    if (state.config.ai?.activeProfileId && Array.isArray(state.config.ai.profiles)) {
      const { profiles, activeProfileId, ...active } = toPlain(state.config.ai)
      state.config.ai.profiles = profiles.map((p) => (p.id === activeProfileId ? active : p))
    }
    return true
  } catch (e) {
    ElMessage.error(`配置保存失败：${e?.message || e}`)
    return false
  } finally {
    saving.value = false
  }
}

</script>

<style scoped>
.wizard-title { margin: 0; font-size: 18px; font-weight: 600; color: var(--brand-text); }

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
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.wizard-step-dot:hover { background: var(--el-fill-color-lighter); }
.wizard-step-dot.is-active {
  color: var(--accent-strong);
  font-weight: 650;
}
.wizard-step-dot.is-done { color: var(--success, #2d7a47); }
.dot-num { display: inline-flex; align-items: center; justify-content: center; min-width: 14px; }

.wizard-body { max-height: 58vh; overflow-y: auto; }
.wizard-pane { display: flex; flex-direction: column; gap: 16px; }

.wizard-overview-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.wizard-overview-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 0;
  border-radius: 8px;
}
.ov-icon { margin-top: 2px; font-size: 17px; color: var(--text-muted); }
.ov-icon.is-done { color: var(--success, #2d7a47); }
.ov-icon.is-warn { color: var(--warning, #d9822b); }
.ov-content { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.ov-content strong { font-size: 13px; color: var(--brand-text); }
.ov-summary { font-size: 12px; color: var(--text-muted); }

.wizard-block { display: flex; flex-direction: column; gap: 8px; }
.wizard-block-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.wizard-block-head strong { font-size: 13px; color: var(--brand-text); }
.wizard-hint { margin: 0; font-size: 12px; color: var(--text-muted); }
.wizard-inline-row { display: flex; align-items: center; gap: 8px; }
.wizard-tags { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
.wizard-empty-tip {
  padding: 12px 0;
  color: var(--text-muted);
  font-size: 12.5px;
}

.wizard-discover-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 2px;
}
.wizard-discover-status {
  font-size: 12px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 260px;
}
.wizard-discover-panel {
  border: 0;
  border-radius: 8px;
  overflow: hidden;
  margin-top: 4px;
}
.wizard-discover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  background: var(--el-fill-color-lighter);
  border-bottom: 1px solid var(--line);
}
.wizard-discover-summary { font-size: 12px; color: var(--text-muted); }
.wizard-discover-actions { display: flex; align-items: center; gap: 6px; }
.wizard-discover-list {
  max-height: 190px;
  overflow-y: auto;
  padding: 4px 0;
}
.wizard-discover-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 10px;
  cursor: pointer;
}
.wizard-discover-item:hover { background: var(--el-fill-color-lighter); }
.wizard-discover-meta { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.wizard-discover-name-row { display: flex; align-items: center; gap: 6px; }
.wizard-discover-meta strong { font-size: 12.5px; color: var(--brand-text); }
.wizard-discover-tag {
  font-size: 11px;
  line-height: 16px;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--el-fill-color);
  color: var(--text-muted);
}
.wizard-discover-path {
  font-size: 11.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wizard-form { display: flex; flex-direction: column; gap: 12px; }
.wizard-field { display: grid; grid-template-columns: 76px minmax(0, 1fr); align-items: center; gap: 10px; }
.wizard-field label { font-size: 13px; color: var(--brand-text-sub, var(--text-muted)); text-align: right; }
.wizard-test-row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; padding-left: 86px; }
.wizard-test-msg { font-size: 12px; }
.wizard-test-msg.ok { color: var(--success, #2d7a47); }
.wizard-test-msg.err { color: var(--el-color-danger); }

.wizard-footer { display: flex; align-items: center; justify-content: space-between; width: 100%; }
.wizard-footer-right { display: flex; align-items: center; gap: 8px; }
</style>
