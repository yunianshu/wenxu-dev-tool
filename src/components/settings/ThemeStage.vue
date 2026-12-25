<template>
  <div ref="rootEl" class="st-root">
    <div class="st-top">
      <div class="st-search" @focusout="onSearchBlur">
        <svg class="st-s-ico" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>
        <input v-model="query" class="st-search-input" placeholder="搜索设置项…" aria-label="搜索设置项" @focus="searchFocused = true" @keydown.esc="query = ''; searchFocused = false" @keydown.enter="searchHits[0] && jumpHit(searchHits[0])">
        <div v-if="showDrop" class="st-drop">
          <button v-for="h in searchHits" :key="h.fkey" type="button" class="st-hit" @click="jumpHit(h)"><span>{{ h.label }}</span><small>{{ h.group }}</small></button>
          <div v-if="!searchHits.length" class="st-hit-empty">无匹配设置</div>
        </div>
      </div>
      <button type="button" class="st-wizard-btn" @click="openWizard">配置向导</button>
    </div>

    <div class="st-tasks" role="tablist" aria-label="设置任务">
      <button v-for="t in tasks" :key="t.id" type="button" role="tab" :aria-selected="task === t.id" :class="{ on: task === t.id }" @click="selectTask(t.id)">{{ t.label }}</button>
    </div>

    <div v-if="anyReentry" class="st-reentry">
      <span>有已保存的凭据需要重新输入</span>
      <button type="button" @click="task = state.config.ai?.keyNeedsReentry ? 'ai' : 'fill'">查看</button>
    </div>

    <section class="st-paper">
      <!-- AI 舞台 -->
      <div v-if="task === 'ai'" class="st-view">
        <div class="st-h-row">
          <h2 class="st-h2">AI 服务</h2>
          <span class="st-badge" :class="aiReadyOf(state.config.ai) ? 'ok' : ''">{{ state.config.ai.keyNeedsReentry ? '需重输 Key' : (aiReadyOf(state.config.ai) ? '已就绪' : '可选能力') }}</span>
        </div>

        <div class="st-plans" data-fkey="ai-profile">
          <button v-for="p in (state.config.ai.profiles || [])" :key="p.id" type="button" class="st-plan" :class="{ on: p.id === state.config.ai.activeProfileId }" :disabled="profileBusy || testing || loadingModels" @click="switchAiProfile(p.id)">{{ p.name }}</button>
          <button type="button" class="st-plan new" :disabled="profileBusy" @click="addAiProfile">＋ 新增</button>
        </div>

        <div class="st-ai-grid">
          <div class="st-ai-left">
            <span class="st-lbl">服务商</span>
            <div class="st-prov-grid" data-fkey="ai-provider">
              <button v-for="(p, key) in AI_PRESETS" :key="key" type="button" class="st-prov" :class="{ on: provider === key }" :data-preset="key" @click="choosePreset(key)">{{ p.label }}</button>
            </div>
            <div class="st-temp-box" data-fkey="ai-temp">
              <div class="st-temp-head"><span class="st-lbl">温度</span><strong>{{ Number(state.config.ai.temperature).toFixed(1) }}</strong></div>
              <input type="range" min="0" max="1" step="0.1" class="st-range" :value="state.config.ai.temperature" @input="state.config.ai.temperature = Number($event.target.value)">
              <div class="st-temp-ends"><span>严谨 0</span><span>发散 1</span></div>
            </div>
          </div>

          <div class="st-ai-right">
            <div class="st-frow"><span class="st-fl">名称</span><input v-model="state.config.ai.name" class="st-inp" placeholder="配置名称" data-fkey="ai-name"></div>
            <div class="st-frow"><span class="st-fl">接口地址</span><input v-model="state.config.ai.baseUrl" class="st-inp" placeholder="接口地址" data-fkey="ai-url"></div>
            <div class="st-frow" data-fkey="ai-key"><span class="st-fl">API Key</span><div class="st-inline">
              <div class="st-pwd"><input v-model="apiKeyInput" class="st-inp" :type="showAiKey ? 'text' : 'password'" :placeholder="state.config.ai.keyMasked || '输入 API Key'" autocomplete="off"><button type="button" class="st-eye" @click="showAiKey = !showAiKey">{{ showAiKey ? '隐藏' : '显示' }}</button></div>
              <button v-if="state.config.ai.keyConfigured" type="button" class="st-link danger" @click="clearKey">清除</button>
            </div></div>
            <div class="st-frow" data-fkey="ai-model"><span class="st-fl">模型</span><div class="st-inline">
              <input v-model="state.config.ai.model" class="st-inp grow" :list="modelListId" placeholder="选择或输入模型">
              <datalist :id="modelListId"><option v-for="m in modelOptions" :key="m" :value="m" /></datalist>
              <button type="button" class="st-btn" :disabled="!canFetchModels || loadingModels" @click="fetchModels()">{{ loadingModels ? '获取中…' : '获取模型' }}</button>
            </div></div>
          </div>
        </div>

        <div class="st-console" :class="{ testing }">
          <span class="st-console-tag">{{ testing ? '请求中' : (testResult ? (testResult.ok ? '已通过' : '未通过') : '模型试呼') }}</span>
          <span class="st-console-reply">{{ consoleText }}</span>
        </div>
        <div class="st-foot">
          <button type="button" class="st-btn big" :disabled="!canTest || testing" @click="testAi">{{ testing ? '测试中…' : '测试连接' }}</button>
          <button type="button" class="st-btn big dark" @click="saveConfig">保存配置</button>
        </div>
      </div>

      <!-- 填报舞台 -->
      <div v-else-if="task === 'fill'" class="st-view">
        <div class="st-h-row">
          <h2 class="st-h2">工时填报</h2>
          <span class="st-badge" :class="(hpReadyOf(state.config.hanprint) || ztReadyOf(state.config.zentao)) ? 'ok' : ''">{{ fillSummary }}</span>
        </div>

        <div class="st-mode-time-bar" data-fkey="fill-mode">
          <div class="st-mode-left">
            <span class="st-lbl">默认方式</span>
            <select class="st-inp mode-sel" :value="state.config.defaultFillMode" :disabled="savingFillMode" @change="saveDefaultFillMode($event.target.value)">
              <option v-for="m in FILL_MODES" :key="m.value" :value="m.value">{{ m.label }}</option>
            </select>
          </div>
          <div class="st-hours-ctl">
            <span class="st-mini-l">上班</span><select class="st-inp sm-w" :value="state.config.zentao.workStart" @change="state.config.zentao.workStart = $event.target.value"><option v-for="t in withCurrent(WORK_START_OPTIONS, state.config.zentao.workStart)" :key="t" :value="t">{{ t }}</option></select>
            <span class="st-mini-l">午休</span><select class="st-inp sm-w" :value="state.config.zentao.lunchStart" @change="state.config.zentao.lunchStart = $event.target.value"><option v-for="t in withCurrent(LUNCH_START_OPTIONS, state.config.zentao.lunchStart)" :key="t" :value="t">{{ t }}</option></select>
            <span class="st-mini-l">至</span><select class="st-inp sm-w" :value="state.config.zentao.lunchEnd" @change="state.config.zentao.lunchEnd = $event.target.value"><option v-for="t in withCurrent(LUNCH_END_OPTIONS, state.config.zentao.lunchEnd)" :key="t" :value="t">{{ t }}</option></select>
          </div>
        </div>

        <div class="st-plat-head">
          <button type="button" class="st-plat-tab" :class="{ on: activePlat === 'hp' }" @click="activePlat = 'hp'">
            <strong>汉印工时</strong><span>{{ hpReadyOf(state.config.hanprint) ? '已就绪' : (state.config.hanprint.pwdNeedsReentry ? '需重输密码' : '未就绪') }}</span>
          </button>
          <button type="button" class="st-plat-tab" :class="{ on: activePlat === 'zt' }" @click="activePlat = 'zt'">
            <strong>禅道账号</strong><span>{{ ztReadyOf(state.config.zentao) ? '已就绪' : (state.config.zentao.pwdNeedsReentry ? '需重输密码' : '未就绪') }}</span>
          </button>
        </div>

        <div v-if="activePlat === 'hp'" class="st-plat-body">
          <div class="st-2col">
            <label class="st-fcol"><span>平台地址</span><input v-model="state.config.hanprint.baseUrl" class="st-inp" placeholder="平台地址"></label>
            <label class="st-fcol"><span>所属公司</span><select v-model="state.config.hanprint.clientId" class="st-inp"><option value="1">厦门汉印</option><option value="2">江西外协</option></select></label>
            <label class="st-fcol"><span>工号</span><input v-model="state.config.hanprint.account" class="st-inp" placeholder="工号" autocomplete="off"></label>
            <div class="st-fcol" data-fkey="fill-hp-pwd"><span class="st-flabel">密码</span><div class="st-inline">
              <HanprintPasswordInput v-model="hpPwdInput" :account="state.config.hanprint" class="hp-wide" />
              <button v-if="state.config.hanprint.pwdConfigured" type="button" class="st-link danger" @click="clearHpPwd">清除</button>
            </div></div>
          </div>
          <div class="st-inline" style="margin-top:10px">
            <button type="button" class="st-btn" :disabled="hpTesting" @click="testHanprint">{{ hpTesting ? '测试中…' : '测试汉印连接' }}</button>
            <span class="st-msg" :class="msgClass(hpTestResult)">{{ msgText(hpTestResult, hpTesting, '汉印登录成功') }}</span>
          </div>
        </div>

        <div v-else class="st-plat-body">
          <div class="st-2col">
            <label class="st-fcol"><span>平台地址</span><input v-model="state.config.zentao.baseUrl" class="st-inp" placeholder="平台地址"></label>
            <label class="st-fcol"><span>登录账号</span><input v-model="state.config.zentao.account" class="st-inp" placeholder="账号" autocomplete="off"></label>
            <div class="st-fcol span2" data-fkey="fill-zt-pwd"><span class="st-flabel">密码</span><div class="st-inline">
              <div class="st-pwd grow"><input v-model="ztPwdInput" class="st-inp" :type="showZtPwd ? 'text' : 'password'" :placeholder="state.config.zentao.pwdConfigured ? '已设置，留空不变' : '输入密码'" autocomplete="new-password"><button type="button" class="st-eye" @click="showZtPwd = !showZtPwd">{{ showZtPwd ? '隐藏' : '显示' }}</button></div>
              <button v-if="state.config.zentao.pwdConfigured" type="button" class="st-link danger" @click="clearZtPwd">清除</button>
            </div></div>
          </div>
          <div class="st-inline" style="margin-top:14px">
            <button type="button" class="st-btn" :disabled="ztTesting" @click="testZentao">{{ ztTesting ? '测试中…' : '测试禅道连接' }}</button>
            <span class="st-msg" :class="msgClass(ztTestResult)">{{ msgText(ztTestResult, ztTesting, '禅道登录成功') }}</span>
          </div>
        </div>

        <div class="st-hours-band" data-fkey="fill-hours">
          <WorkWindowBar accent="#b45309" />
        </div>

        <div class="st-foot">
          <button type="button" class="st-btn big dark" @click="saveConfig">保存填报配置</button>
        </div>
      </div>

      <!-- 代码与身份舞台 -->
      <div v-else-if="task === 'source'" class="st-view">
        <div class="st-h-row">
          <h2 class="st-h2">代码与身份</h2>
          <span class="st-badge" :class="(state.config.roots.length && state.config.identities?.length) ? 'ok' : ''">{{ state.config.roots.length ? `${state.discoveredRepos.length} 个活动源` : '待添加目录' }}</span>
        </div>
        <div class="st-src-grid">
          <div class="st-src-left">
            <div class="st-inline" data-fkey="src-roots">
              <input v-model="newRoot" class="st-inp grow" placeholder="代码目录路径，回车添加" @keyup.enter="addRoot">
              <button type="button" class="st-btn" :disabled="pickingDir" @click="browseRoot">浏览</button>
              <button type="button" class="st-btn dark" @click="addRoot">添加</button>
            </div>
            <div v-if="state.config.roots.length" class="st-roots">
              <span v-for="(r, i) in state.config.roots" :key="r" class="st-root-chip"><span :title="r">{{ r }}</span><button type="button" @click="removeRoot(i)" aria-label="移除目录">×</button></span>
            </div>
            <p v-else class="st-muted-sm">尚未添加根目录</p>

            <div class="st-repo-bar" data-fkey="src-repos">
              <div class="st-mini-seg">
                <button type="button" :class="{ on: repoFilter === 'pending' }" @click="repoFilter = 'pending'">未加入（{{ pendingRepos.length }}）</button>
                <button type="button" :class="{ on: repoFilter === 'all' }" @click="repoFilter = 'all'">全部（{{ state.discoveredRepos.length }}）</button>
              </div>
              <button type="button" class="st-btn sm" :disabled="scanning || !state.config.roots.length" @click="doScan">{{ scanning ? '扫描中…' : '重新扫描' }}</button>
            </div>
            <p v-if="scanning && progressText" class="st-muted-sm" style="margin:4px 0 8px">{{ progressText }}</p>

            <div class="st-repo-list">
              <div v-for="r in visibleRepos" :key="r.path" class="st-repo-row" :title="(r.info?.remote || '') + ' ' + (r.info?.lastCommit || '')">
                <div class="st-r-name"><strong>{{ r.shortName }}</strong><small>{{ r.path }}</small></div>
                <span class="st-r-branch">{{ r.info?.branch || '—' }}</span>
                <div class="st-r-act">
                  <span v-if="isRepoAdded(r.path)" class="st-added">已加入</span>
                  <button v-else type="button" class="st-btn xs" :disabled="isRepoConverting(r.path)" @click="convertRepoToProject(r)">{{ isRepoConverting(r.path) ? '添加中' : '转为项目' }}</button>
                </div>
              </div>
              <div v-if="!visibleRepos.length" class="st-repo-empty">
                <p>{{ !state.config.roots.length ? '添加代码目录后自动扫描仓库' : (repoFilter === 'pending' ? '发现的仓库已全部加入项目' : '暂无活动源') }}</p>
                <button v-if="!state.config.roots.length" type="button" class="st-btn dark sm" @click="browseRoot">选择代码目录</button>
              </div>
            </div>

            <div class="st-ex" data-fkey="src-ex">
              <button type="button" class="st-ex-head" @click="srcExOpen = !srcExOpen"><span>排除目录（{{ (state.config.excludes || []).length }}/12）</span><span>{{ srcExOpen ? '收起' : '展开' }}</span></button>
              <div v-if="srcExOpen" class="st-ex-body">
                <div v-for="g in excludeGroups" :key="g.label" class="st-ex-group">
                  <span>{{ g.label }}</span>
                  <div><label v-for="x in g.items" :key="x"><input type="checkbox" :value="x" v-model="state.config.excludes">{{ x }}</label></div>
                </div>
                <button type="button" class="st-btn sm" style="margin-top:8px" @click="saveConfig">保存排除</button>
              </div>
            </div>
          </div>

          <div class="st-id-box" data-fkey="src-id" ref="identityBlockEl" :class="{ flash: highlightKey === 'src-id' }">
            <div class="st-sub-h"><strong>本人身份</strong><span>{{ state.config.identities?.length || 0 }} 个</span></div>
            <button type="button" class="st-btn dark full-w" style="margin-bottom:12px" :disabled="readingLocalIdentity" @click="importLocalIdentity">{{ readingLocalIdentity ? '读取中…' : '读取本机 Git 身份' }}</button>
            <div class="st-id-list">
              <div v-for="(id, i) in state.config.identities" :key="i" class="st-id-item">
                <strong>{{ id.name || '未命名' }}</strong><span>{{ id.email }}</span><button type="button" class="st-x" aria-label="删除身份" @click="removeIdentity(i)">×</button>
              </div>
              <p v-if="!state.config.identities?.length" class="st-muted-sm">尚未添加身份</p>
            </div>
            <div class="st-id-add">
              <input v-model="newIdName" class="st-inp" placeholder="姓名">
              <input v-model="newIdEmail" class="st-inp" placeholder="邮箱" @keyup.enter="addIdentity">
              <button type="button" class="st-btn" @click="addIdentity">添加</button>
            </div>
          </div>
        </div>
      </div>

      <!-- 界面舞台 -->
      <div v-else class="st-view">
        <div class="st-h-row">
          <h2 class="st-h2">界面与窗口</h2>
          <span class="st-badge" data-fkey="ui-version">v{{ appVersion }}</span>
        </div>

        <div class="st-theme-cards" data-fkey="ui-theme">
          <button type="button" class="st-tcard" :class="{ on: state.ui.theme === 'light' }" @click="changeTheme('light')">
            <span class="mini-win lw"><i class="mw-t" /><span class="mw-m"><b class="mw-s" /><i class="mw-c"><u /><u /><u /></i></span></span>
            <span class="st-tcap">浅色<span v-if="state.ui.theme === 'light'">当前</span></span>
          </button>
          <button type="button" class="st-tcard" :class="{ on: state.ui.theme === 'dark' }" @click="changeTheme('dark')">
            <span class="mini-win dw"><i class="mw-t" /><span class="mw-m"><b class="mw-s" /><i class="mw-c"><u /><u /><u /></i></span></span>
            <span class="st-tcap">黑色<span v-if="state.ui.theme === 'dark'">当前</span></span>
          </button>
          <p v-if="themeSaveError" class="st-msg" style="align-self:center">{{ themeSaveError }} <button type="button" class="st-btn xs" @click="changeTheme(state.ui.theme)">重试</button></p>
        </div>

        <div class="st-ui-grid">
          <div data-fkey="ui-font">
            <div class="st-sub-h"><strong>终端字体</strong></div>
            <div class="st-inline wrap" style="margin-bottom:12px">
              <select class="st-inp grow" style="min-width:150px" :value="fontSelectValue" @change="onFontSelectChange($event.target.value)">
                <option v-for="f in FONT_OPTIONS" :key="f.value || 'd'" :value="f.value">{{ f.label }}</option>
                <option value="__custom__">{{ isCustomFont ? currentFontFamily : '自定义字体' }}</option>
              </select>
              <div class="st-step"><button type="button" :disabled="terminalFontSize <= 11" @click="stepFont(-1)">A－</button><span>{{ terminalFontSize }}</span><button type="button" :disabled="terminalFontSize >= 22" @click="stepFont(1)">A＋</button></div>
              <button type="button" class="st-link" :disabled="isDefaultFont" @click="resetFont">恢复默认</button>
            </div>
            <div v-if="customFontOpen" class="st-inline" style="margin-bottom:10px">
              <input :ref="setCustomFontEl" v-model="customFontDraft" class="st-inp grow" maxlength="100" placeholder="已安装的字体名称" @keyup.enter="submitCustomFont">
              <button type="button" class="st-btn dark sm" @click="submitCustomFont">应用</button>
              <button type="button" class="st-btn sm" @click="closeFontCustom">取消</button>
            </div>
            <p v-if="fontInputError || fontSaveError" class="st-msg" style="margin-bottom:8px">{{ fontInputError || fontSaveError }} <button v-if="fontSaveError" type="button" class="st-btn xs" @click="onFontSelectChange(currentFontFamily)">重试</button></p>
            <div class="st-term">
              <div class="st-term-lines" :style="terminalPreviewStyle"><div class="st-tl st-t1">~/projects/app $ npm run build</div><div class="st-tl st-t2">✓ 构建完成 · Ready 0123456789</div></div>
            </div>
          </div>

          <div data-fkey="ui-close">
            <div class="st-sub-h"><strong>关闭窗口</strong></div>
            <div class="st-close-list">
              <button v-for="o in CLOSE_OPTIONS" :key="o.value" type="button" class="st-close-opt" :class="{ on: closeAction === o.value }" @click="saveCloseAction(o.value)">
                <span>{{ o.label }}</span><i class="st-radio" />
              </button>
            </div>
          </div>
        </div>

        <div class="st-about-bar">
          <div class="st-ab-left"><img :src="APP_ICON_URI" alt="Personnel PLM" width="34" height="34"><strong>Personnel PLM</strong><span>v{{ appVersion }}</span></div>
          <button type="button" class="st-btn sm" @click="openWizard">打开配置向导</button>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, ref, watch, useId } from 'vue'
import HanprintPasswordInput from '../HanprintPasswordInput.vue'
import WorkWindowBar from './live/WorkWindowBar.vue'
import { useSettingsCore } from './useSettingsCore'
import { APP_ICON_URI } from './appIconData'
import { FILL_MODES, FONT_OPTIONS, CLOSE_OPTIONS, WORK_START_OPTIONS, LUNCH_START_OPTIONS, LUNCH_END_OPTIONS, withCurrent, aiReadyOf, hpReadyOf, ztReadyOf } from './themeModel'

const core = useSettingsCore()
const {
  state, appVersion, excludeGroups,
  apiKeyInput, ztPwdInput, hpPwdInput, saveConfig,
  AI_PRESETS, provider, testing, testResult, modelOptions, loadingModels, profileBusy, canFetchModels, canTest, switchAiProfile, addAiProfile, applyPreset, fetchModels, clearKey, testAi,
  ztTesting, ztTestResult, testZentao, clearZtPwd, hpTesting, hpTestResult, testHanprint, clearHpPwd,
  newRoot, pickingDir, scanning, progressText, browseRoot, addRoot, removeRoot, isRepoAdded, isRepoConverting, convertRepoToProject, doScan, activateSourceInfo,
  readingLocalIdentity, newIdName, newIdEmail, addIdentity, removeIdentity, importLocalIdentity,
  ensureModelsLoaded, themeSaveError, changeTheme, closeAction, saveCloseAction,
  savingFillMode, saveDefaultFillMode,
  customFontOpen, customFontDraft, fontInputError, fontSaveError, customFontInputEl,
  currentFontFamily, isCustomFont, terminalFontSize, isDefaultFont, fontSelectValue, terminalPreviewStyle,
  onFontSelectChange, closeFontCustom, submitCustomFont, stepFont, resetFont, openWizard,
} = core

const modelListId = `st-models-${useId()}`
const showAiKey = ref(false)
const showZtPwd = ref(false)
const srcExOpen = ref(false)
const repoFilter = ref('pending')
const activePlat = ref('hp')
const rootEl = ref(null)
const query = ref('')
const searchFocused = ref(false)
const highlightKey = ref('')
const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const tasks = [
  { id: 'ai', label: 'AI 服务' },
  { id: 'fill', label: '工时填报' },
  { id: 'source', label: '代码与身份' },
  { id: 'ui', label: '界面' },
]

const task = computed(() => (core.activeNav.value === 'appearance' ? 'ui' : core.activeNav.value))

function selectTask(id) {
  core.setNav(id === 'ui' ? 'appearance' : id)
}

function initActivePlat() {
  const mode = state.config.defaultFillMode || ''
  if (mode.startsWith('zentao')) activePlat.value = 'zt'
  else if (mode.startsWith('hanprint')) activePlat.value = 'hp'
  else activePlat.value = hpReadyOf(state.config.hanprint) ? 'hp' : 'zt'
}
onMounted(() => {
  initActivePlat()
  runPendingFocus()
})

watch(() => [core.activeNav.value, core.focusTarget.value, core.navTick.value], () => runPendingFocus())

watch(task, (t) => {
  if (t === 'ai') ensureModelsLoaded()
  if (t === 'source') activateSourceInfo()
})
if (task.value === 'ai') ensureModelsLoaded()

function runPendingFocus() {
  const ft = core.focusTarget.value
  if (ft === 'identity') {
    selectTask('source')
    nextTick(() => focusBlock('src-id'))
  } else if (ft === 'version') {
    selectTask('ui')
    nextTick(() => focusBlock('ui-version'))
  }
}

const pendingRepos = computed(() => state.discoveredRepos.filter((r) => !isRepoAdded(r.path)))
const visibleRepos = computed(() => (repoFilter.value === 'pending' ? pendingRepos.value : state.discoveredRepos))

const anyReentry = computed(() => !!(state.config.ai?.keyNeedsReentry || state.config.zentao?.pwdNeedsReentry || state.config.hanprint?.pwdNeedsReentry))
const fillSummary = computed(() => {
  const hp = hpReadyOf(state.config.hanprint), zt = ztReadyOf(state.config.zentao)
  if (hp && zt) return '双平台就绪'
  if (hp) return '汉印已就绪'
  if (zt) return '禅道已就绪'
  return '可选配置'
})

function choosePreset(key) {
  provider.value = key
  applyPreset(key)
}

const consoleText = computed(() => {
  if (testing.value) return '正在请求模型接口…'
  if (testResult.value) return testResult.value.ok ? `连接成功：${testResult.value.reply || '成功'}` : `连接失败：${testResult.value.error || ''}`
  return `${state.config.ai.model || '未选模型'}　等待测试`
})

function setCustomFontEl(el) { customFontInputEl.value = el }

function msgText(res, busy, okText) {
  if (busy) return '正在登录验证…'
  if (!res) return ''
  return res.ok ? okText : (res.error || '登录失败')
}
function msgClass(res) { return !res ? '' : (res.ok ? 'ok' : 'err') }

const SEARCH_INDEX = [
  { fkey: 'ai-profile', label: '配置方案切换', group: 'AI 服务', nav: 'ai', kw: '方案 profile 切换 新增' },
  { fkey: 'ai-name', label: '配置名称', group: 'AI 服务', nav: 'ai', kw: '名字 方案 name' },
  { fkey: 'ai-provider', label: '服务商预设', group: 'AI 服务', nav: 'ai', kw: 'deepseek openai kimi 通义 ollama' },
  { fkey: 'ai-url', label: '接口地址', group: 'AI 服务', nav: 'ai', kw: 'url 网关 baseurl' },
  { fkey: 'ai-key', label: 'API Key 密钥', group: 'AI 服务', nav: 'ai', kw: '密码 密钥 key' },
  { fkey: 'ai-model', label: '模型选择', group: 'AI 服务', nav: 'ai', kw: 'model 获取模型' },
  { fkey: 'ai-temp', label: '温度', group: 'AI 服务', nav: 'ai', kw: 'temperature 参数' },
  { fkey: 'fill-mode', label: '默认填报方式', group: '工时填报', nav: 'fill', kw: '双平台 联报 手动 按项目' },
  { fkey: 'fill-hp-pwd', label: '汉印密码与工号', group: '工时填报', nav: 'fill', kw: '密码 汉印 工号 登录' },
  { fkey: 'fill-zt-pwd', label: '禅道密码与账号', group: '工时填报', nav: 'fill', kw: '密码 禅道 账号 登录' },
  { fkey: 'fill-mode', label: '工时参数', group: '工时填报', nav: 'fill', kw: '上班 午休 时间 工时 小时' },
  { fkey: 'src-roots', label: '扫描根目录', group: '代码与身份', nav: 'source', kw: '目录 路径 文件夹 root' },
  { fkey: 'src-repos', label: '活动源与转项目', group: '代码与身份', nav: 'source', kw: '仓库 repo 扫描 转换' },
  { fkey: 'src-ex', label: '排除目录', group: '代码与身份', nav: 'source', kw: '过滤 node_modules 排除' },
  { fkey: 'src-id', label: '本人 Git 身份', group: '代码与身份', nav: 'source', kw: '邮箱 姓名 提交身份 git identity' },
  { fkey: 'ui-theme', label: '界面主题', group: '界面', nav: 'ui', kw: '浅色 黑色 深色 外观 theme' },
  { fkey: 'ui-font', label: '终端字体与字号', group: '界面', nav: 'ui', kw: '字体 字号 font size' },
  { fkey: 'ui-close', label: '关闭窗口行为', group: '界面', nav: 'ui', kw: '托盘 退出 最小化 close' },
  { fkey: 'ui-version', label: '版本与向导', group: '界面', nav: 'ui', kw: '版本 关于 version 向导' },
]

const searchHits = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return []
  return SEARCH_INDEX.filter((it) => (it.label + ' ' + it.kw + ' ' + it.group).toLowerCase().includes(q)).slice(0, 7)
})
const showDrop = computed(() => searchFocused.value && query.value.trim().length > 0)

function onSearchBlur(e) {
  if (!e.currentTarget.contains(e.relatedTarget)) searchFocused.value = false
}

function jumpHit(h) {
  query.value = ''
  searchFocused.value = false
  if (h.fkey === 'fill-hp-pwd') activePlat.value = 'hp'
  if (h.fkey === 'fill-zt-pwd') activePlat.value = 'zt'
  core.setNav(h.nav === 'ui' ? 'appearance' : h.nav)
  nextTick(() => setTimeout(() => focusBlock(h.fkey), 90))
}

function focusBlock(key) {
  const root = rootEl.value
  if (!root) return
  const el = root.querySelector(`[data-fkey="${key}"]`)
  if (!el) return
  el.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
  highlightKey.value = key
  el.classList.add('st-flash-now')
  const target = el.matches('input, select, button') ? el : el.querySelector('input, select, button')
  target?.focus?.({ preventScroll: true })
  setTimeout(() => { el.classList.remove('st-flash-now'); if (highlightKey.value === key) highlightKey.value = '' }, 1700)
}
</script>

<style scoped>
.st-root { height: 100%; background: #c8d4e2; padding: 16px 24px 20px; display: flex; flex-direction: column; font-family: "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 14px; color: #0f172a; overflow: hidden; }
.st-root input, .st-root select, .st-root button { font-family: inherit; }
.st-top { flex-shrink: 0; display: flex; align-items: center; gap: 12px; max-width: 1020px; width: 100%; margin: 0 auto 12px; }
.st-search { position: relative; flex: 1; display: flex; align-items: center; }
.st-s-ico { position: absolute; left: 14px; color: #475569; pointer-events: none; }
.st-search-input { width: 100%; height: 44px; border: 1px solid #b8c4d3; border-radius: 10px; background: #fff; padding: 0 16px 0 42px; font-size: 14px; color: #0f172a; outline: none; }
.st-search-input:focus { border-color: #18181b; box-shadow: 0 0 0 3px rgba(24, 24, 27, .12); }
.st-search-input::placeholder, .st-inp::placeholder { color: #64748b; }
.st-drop { position: absolute; top: 50px; left: 0; right: 0; z-index: 30; background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; box-shadow: 0 12px 28px rgba(15, 23, 42, .16); padding: 6px; overflow: hidden; }
.st-hit { width: 100%; height: 40px; display: flex; align-items: center; justify-content: space-between; border: 0; background: transparent; padding: 0 10px; cursor: pointer; border-radius: 6px; font-size: 14px; color: #0f172a; }
.st-hit:hover { background: #f1f5f9; }
.st-hit small { font-size: 12px; color: #475569; }
.st-hit-empty { padding: 12px; font-size: 13px; color: #475569; text-align: center; }
.st-wizard-btn { height: 44px; padding: 0 18px; border: 1px solid #b8c4d3; border-radius: 10px; background: rgba(255, 255, 255, .75); color: #0f172a; font-size: 14px; cursor: pointer; flex-shrink: 0; }
.st-wizard-btn:hover { background: #fff; }

.st-tasks { flex-shrink: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; max-width: 1020px; width: 100%; margin: 0 auto 14px; }
.st-tasks button { height: 44px; border: 1px solid #c3cedc; border-radius: 8px; background: rgba(255, 255, 255, .5); color: #334155; font-size: 14px; cursor: pointer; }
.st-tasks button:hover { background: rgba(255, 255, 255, .85); }
.st-tasks button.on { background: #ffffff; border-color: #18181b; color: #0f172a; font-weight: 700; box-shadow: inset 0 -3px 0 #18181b; }

.st-reentry { max-width: 1020px; width: 100%; margin: 0 auto 12px; background: #fef3c7; color: #78350f; border-radius: 8px; padding: 8px 14px; display: flex; align-items: center; justify-content: space-between; font-size: 13.5px; flex-shrink: 0; }
.st-reentry button { height: 28px; padding: 0 10px; border: 1px solid #b45309; background: transparent; color: #78350f; border-radius: 6px; cursor: pointer; font-size: 12.5px; }

.st-paper { flex: 1; min-height: 0; width: 100%; max-width: 1020px; margin: 0 auto; background: #ffffff; border: 1px solid #c3cdd9; border-radius: 14px; padding: 16px 26px 18px; overflow-y: auto; scrollbar-gutter: stable; }
.st-view { display: flex; flex-direction: column; gap: 10px; }
.st-h-row { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.st-h2 { margin: 0; font-family: Georgia, "Songti SC", "SimSun", serif; font-size: 26px; font-weight: 700; color: #0f172a; letter-spacing: 0; }
.st-badge { display: inline-flex; align-items: center; height: 28px; padding: 0 11px; border-radius: 6px; background: #f1f5f9; color: #334155; font-size: 12.5px; font-weight: 600; }
.st-badge.ok { background: #f0fdf4; color: #15803d; }

.st-plans { display: flex; flex-wrap: wrap; gap: 8px; }
.st-plan { height: 38px; padding: 0 15px; border: 1px solid #d5dce6; border-radius: 7px; background: #f8fafc; color: #1e293b; font-size: 14px; cursor: pointer; }
.st-plan.on { background: #18181b; border-color: #18181b; color: #ffffff; font-weight: 600; }
.st-plan.new { border-style: dashed; background: #fff; color: #475569; }
.st-plan:disabled { opacity: .55; cursor: not-allowed; }

.st-ai-grid { display: grid; grid-template-columns: 290px minmax(0, 1fr); gap: 26px; margin-top: 4px; }
.st-ai-left { display: flex; flex-direction: column; gap: 12px; }
.st-lbl { font-size: 13px; font-weight: 600; color: #334155; }
.st-prov-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.st-prov { height: 42px; border: 1px solid #d8e0ea; border-radius: 8px; background: #fff; color: #1e293b; font-size: 13px; cursor: pointer; padding: 0 6px; }
.st-prov:hover { border-color: #94a3b8; }
.st-prov.on { border-color: #b45309; background: #fef3c7; color: #92400e; font-weight: 700; }
.st-temp-box { margin-top: 8px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; }
.st-temp-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.st-temp-head strong { font-size: 20px; color: #b45309; font-variant-numeric: tabular-nums; }
.st-range { width: 100%; accent-color: #b45309; }
.st-temp-ends { display: flex; justify-content: space-between; font-size: 12px; color: #475569; margin-top: 4px; }

.st-ai-right { display: flex; flex-direction: column; gap: 12px; }
.st-frow { display: grid; grid-template-columns: 74px minmax(0, 1fr); align-items: center; gap: 12px; }
.st-fl { font-size: 13.5px; color: #334155; font-weight: 500; }
.st-inp { height: 38px; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; padding: 0 12px; font-size: 14px; color: #0f172a; outline: none; min-width: 0; }
.st-inp:focus { border-color: #18181b; box-shadow: 0 0 0 3px rgba(24, 24, 27, .08); }
.st-inline { display: flex; align-items: center; gap: 8px; min-width: 0; }
.st-inline.wrap { flex-wrap: wrap; }
.grow { flex: 1; min-width: 0; }
.st-pwd { position: relative; flex: 1; min-width: 0; display: flex; align-items: center; }
.st-pwd input { width: 100%; padding-right: 56px; }
.st-eye { position: absolute; right: 4px; height: 32px; padding: 0 8px; border: 0; background: transparent; color: #334155; font-size: 12.5px; cursor: pointer; border-radius: 5px; }
.st-eye:hover { background: #f1f5f9; }
.hp-wide { flex: 1; min-width: 0; }
.hp-wide :deep(.el-input__wrapper) { height: 38px; border-radius: 8px; box-shadow: 0 0 0 1px #cbd5e1 inset; background: #fff; }
.hp-wide :deep(.el-input__inner) { font-size: 14px; color: #0f172a; }

.st-btn { height: 38px; padding: 0 14px; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; color: #0f172a; font-size: 13.5px; cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.st-btn:hover:not(:disabled) { border-color: #18181b; }
.st-btn:disabled { opacity: .5; cursor: not-allowed; }
.st-btn.dark { background: #18181b; border-color: #18181b; color: #fff; }
.st-btn.dark:hover:not(:disabled) { background: #27272a; color: #fff; }
.st-btn.big { height: 42px; padding: 0 20px; font-size: 14px; }
.st-btn.sm { height: 34px; font-size: 13px; padding: 0 11px; }
.st-btn.xs { height: 30px; font-size: 12.5px; padding: 0 9px; }
.st-btn.full-w { width: 100%; height: 40px; }
.st-link { border: 0; background: transparent; color: #334155; text-decoration: underline; text-underline-offset: 3px; font-size: 13px; cursor: pointer; padding: 6px; white-space: nowrap; }
.st-link.danger { color: #b91c1c; }
.st-link:disabled { color: #94a3b8; cursor: default; text-decoration: none; }

.st-console { background: #18181b; color: #fcd34d; border-radius: 10px; padding: 14px 18px; display: flex; align-items: center; gap: 18px; min-height: 56px; margin-top: 4px; }
.st-console-tag { font-size: 12.5px; color: #d4d4d8; border: 1px solid #3f3f46; border-radius: 5px; padding: 3px 8px; flex-shrink: 0; }
.st-console-reply { font-size: 16px; font-weight: 600; color: #fde68a; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.st-console.testing .st-console-tag { animation: stBlink .9s ease-in-out infinite; border-color: #b45309; color: #fcd34d; }
@keyframes stBlink { 50% { opacity: .45; } }
.st-foot { display: flex; align-items: center; justify-content: flex-end; gap: 10px; padding-top: 10px; border-top: 1px solid #e2e8f0; }
.st-hours-band :deep(.wwb-canvas) { height: 44px; }
.st-foot > :first-child:not(.st-btn) { margin-right: auto; }

.st-mode-time-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px 14px; }
.st-mode-left { display: flex; align-items: center; gap: 10px; }
.mode-sel { width: 240px; }
.st-plat-head { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: -4px; }
.st-plat-tab { height: 48px; display: flex; align-items: center; justify-content: space-between; padding: 0 18px; border: 1px solid #dbe2ea; border-radius: 10px; background: #f8fafc; cursor: pointer; color: #1e293b; }
.st-plat-tab strong { font-size: 15px; }
.st-plat-tab span { font-size: 13px; color: #475569; }
.st-plat-tab.on { background: #ffffff; border-color: #18181b; box-shadow: inset 0 3px 0 #b45309; }
.st-plat-tab.on span { color: #92400e; font-weight: 600; }
.st-plat-body { border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; }
.st-2col { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 18px; }
.st-fcol { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: #334155; min-width: 0; }
.st-fcol.span2 { grid-column: 1 / -1; }
.st-flabel { font-size: 13px; color: #334155; }
.st-fcol .st-inp { width: 100%; }
.st-hours-band { background: #fbf8f2; border: 1px solid #efe5d0; border-radius: 10px; padding: 8px 16px; }
.st-hours-ctl { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.st-mini-l { font-size: 13px; color: #475569; margin-left: 6px; }
.st-inp.sm-w { width: 104px; }

.st-src-grid { display: grid; grid-template-columns: minmax(0, 1.32fr) minmax(280px, .88fr); gap: 24px; }
.st-src-left { min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.st-roots { display: flex; flex-wrap: wrap; gap: 6px; }
.st-root-chip { display: inline-flex; align-items: center; max-width: 100%; background: #f1f5f9; border-radius: 6px; padding-left: 9px; font-size: 12.5px; color: #1e293b; font-family: Consolas, monospace; }
.st-root-chip span { max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-root-chip button { width: 26px; height: 28px; border: 0; background: transparent; color: #64748b; cursor: pointer; font-size: 14px; }
.st-root-chip button:hover { color: #b91c1c; }
.st-muted-sm { margin: 0; font-size: 12.5px; color: #475569; }
.st-repo-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 4px; }
.st-mini-seg { display: inline-flex; background: #f1f5f9; padding: 3px; border-radius: 8px; gap: 2px; }
.st-mini-seg button { height: 30px; padding: 0 11px; border: 0; border-radius: 6px; background: transparent; color: #475569; font-size: 12.5px; cursor: pointer; }
.st-mini-seg button.on { background: #fff; color: #0f172a; font-weight: 600; }
.st-repo-list { border: 1px solid #e2e8f0; border-radius: 10px; max-height: 296px; min-height: 150px; overflow-y: auto; }
.st-repo-row { display: grid; grid-template-columns: minmax(0, 1fr) 68px 86px; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid #f1f5f9; }
.st-r-name { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.st-r-name strong { font-size: 13.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st-r-name small { font-size: 12px; color: #475569; font-family: Consolas, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st-r-branch { font-size: 12.5px; font-family: Consolas, monospace; color: #334155; overflow: hidden; text-overflow: ellipsis; }
.st-r-act { display: flex; justify-content: flex-end; }
.st-added { font-size: 12.5px; color: #15803d; font-weight: 600; }
.st-repo-empty { padding: 24px 14px; text-align: center; color: #475569; font-size: 13px; }
.st-repo-empty p { margin: 0 0 10px; }
.st-ex { border-top: 1px dashed #cbd5e1; padding-top: 6px; }
.st-ex-head { width: 100%; height: 36px; display: flex; justify-content: space-between; align-items: center; border: 0; background: transparent; color: #334155; font-size: 13px; cursor: pointer; padding: 0; }
.st-ex-head span:last-child { color: #92400e; font-size: 12.5px; }
.st-ex-body { padding: 6px 0; }
.st-ex-group { display: grid; grid-template-columns: 86px minmax(0, 1fr); gap: 8px; font-size: 12px; color: #475569; margin-bottom: 6px; }
.st-ex-group label { display: inline-flex; align-items: center; gap: 4px; margin: 0 10px 4px 0; font-family: Consolas, monospace; font-size: 12px; color: #1e293b; }
.st-ex-group input { accent-color: #18181b; }

.st-id-box { border-left: 1px solid #e2e8f0; padding-left: 22px; min-width: 0; }
.st-sub-h { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; font-size: 15px; }
.st-sub-h strong { font-size: 16px; font-weight: 700; }
.st-sub-h span { font-size: 12.5px; color: #475569; }
.st-id-list { display: flex; flex-direction: column; max-height: 240px; overflow-y: auto; margin-bottom: 12px; }
.st-id-item { display: flex; flex-direction: column; position: relative; gap: 3px; padding: 9px 28px 9px 10px; background: #f8fafc; border-radius: 8px; margin-bottom: 6px; }
.st-id-item strong { font-size: 13.5px; }
.st-id-item span { font-size: 12.5px; color: #475569; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.st-x { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); width: 24px; height: 24px; border: 0; background: transparent; color: #64748b; cursor: pointer; font-size: 15px; }
.st-x:hover { color: #b91c1c; }
.st-id-add { display: grid; grid-template-columns: 88px minmax(0, 1fr) auto; gap: 6px; }

.st-theme-cards { display: grid; grid-template-columns: 1fr 1fr auto; gap: 14px; align-items: stretch; }
.st-tcard { border: 1px solid #dbe2ea; border-radius: 12px; background: #f8fafc; padding: 12px 14px; cursor: pointer; display: flex; flex-direction: column; gap: 10px; }
.st-tcard.on { border-color: #18181b; background: #fff; box-shadow: inset 0 0 0 1px #18181b; }
.st-tcap { display: flex; justify-content: space-between; font-size: 14px; font-weight: 600; color: #0f172a; }
.st-tcap span { font-size: 12px; color: #b45309; font-weight: 700; }
.mini-win { display: flex; flex-direction: column; height: 108px; border-radius: 8px; overflow: hidden; border: 1px solid #e2e8f0; }
.mini-win.lw { background: #fff; } .mini-win.dw { background: #17191e; border-color: #2c303a; }
.mw-t { display: block; height: 18px; background: #f1f5f9; } .dw .mw-t { background: #22252c; }
.mw-m { flex: 1; display: flex; }
.mw-s { width: 22%; background: #f8fafc; border-right: 1px solid #e2e8f0; } .dw .mw-s { background: #13151a; border-color: #2c303a; }
.mw-c { flex: 1; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.mw-c u { display: block; height: 10px; border-radius: 3px; background: #e2e8f0; text-decoration: none; } .dw .mw-c u { background: #2a2f3a; }

.st-ui-grid { display: grid; grid-template-columns: 1.2fr .8fr; gap: 28px; margin-top: 6px; }
.st-step { display: inline-flex; align-items: center; height: 38px; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; }
.st-step button { height: 100%; padding: 0 10px; border: 0; background: #fff; font-size: 13px; cursor: pointer; }
.st-step button:disabled { color: #94a3b8; cursor: default; }
.st-step span { min-width: 30px; text-align: center; font-size: 14px; }
.st-term { background: #18181b; border-radius: 10px; padding: 14px 16px; overflow: hidden; margin-top: 8px; }
.st-term-lines { line-height: 1.7; overflow: hidden; }
.st-tl { font-family: inherit; font-size: inherit; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.st-t1 { color: #f4f4f5; } .st-t2 { color: #fcd34d; }
.st-close-list { display: flex; flex-direction: column; gap: 8px; }
.st-close-opt { height: 48px; display: flex; align-items: center; justify-content: space-between; padding: 0 16px; border: 1px solid #dbe2ea; border-radius: 9px; background: #fff; color: #0f172a; font-size: 14px; cursor: pointer; }
.st-close-opt.on { border-color: #18181b; background: #fafaf9; font-weight: 600; }
.st-radio { width: 16px; height: 16px; border-radius: 50%; border: 2px solid #cbd5e1; }
.st-close-opt.on .st-radio { border-color: #b45309; background: #b45309; box-shadow: inset 0 0 0 3px #fff; }
.st-about-bar { display: flex; align-items: center; justify-content: space-between; padding-top: 14px; border-top: 1px solid #e2e8f0; margin-top: 6px; }
.st-ab-left { display: flex; align-items: center; gap: 10px; font-size: 14px; }
.st-ab-left img { border-radius: 8px; }
.st-ab-left span { color: #475569; font-size: 13px; }

.st-msg { font-size: 13px; color: #b91c1c; margin: 0; }
.st-msg.ok { color: #15803d; } .st-msg.err { color: #b91c1c; }
[data-fkey] { transition: box-shadow .2s ease, background-color .2s ease; border-radius: 6px; }
.st-flash-now { box-shadow: 0 0 0 3px rgba(180, 83, 9, .35) !important; background-color: #fffbeb; }

@media (max-width: 1180px) {
  .st-root { padding: 14px 16px 16px; }
  .st-paper { padding: 20px 22px; }
  .st-ai-grid { grid-template-columns: 250px minmax(0, 1fr); gap: 20px; }
  .st-src-grid { grid-template-columns: minmax(0, 1.2fr) minmax(250px, .8fr); gap: 18px; }
  .st-id-box { padding-left: 16px; }
}
@media (max-width: 840px) {
  .st-root { height: auto; min-height: 100%; overflow-y: auto; }
  .st-paper { overflow: visible; }
  .st-ai-grid, .st-src-grid, .st-ui-grid, .st-2col, .st-theme-cards { grid-template-columns: 1fr; }
  .st-plat-head { grid-template-columns: 1fr; }
  .st-tasks { grid-template-columns: repeat(2, 1fr); }
  .st-frow { grid-template-columns: 1fr; gap: 5px; }
  .st-id-box { border-left: 0; padding-left: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .st-console.testing .st-console-tag { animation: none; }
}
</style>
