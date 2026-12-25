<template>
  <div class="sg-root">
    <nav class="sg-nav" aria-label="设置分节锚点">
      <div class="sg-nav-links">
        <button v-for="b in BANDS" :key="b.id" type="button" :class="{ on: activeBand === b.id }" @click="goBand(b.id)">{{ b.label }}</button>
      </div>
      <span class="sg-ver">v{{ appVersion }}</span>
    </nav>

    <div ref="scrollEl" class="sg-scroll" @scroll.passive="onScroll">
      <!-- 顶部就绪信号带 -->
      <section class="sg-meter-band" aria-label="配置就绪状态">
        <div v-for="m in meters" :key="m.key" class="sg-meter" :class="{ flashIn: flashIn }">
          <span class="sg-meter-label">{{ m.label }}</span>
          <div class="sg-meter-val" :style="{ color: m.color }">{{ m.value }}</div>
          <div class="sg-meter-track"><i :style="{ width: m.pct + '%', background: m.barColor }" /></div>
        </div>
      </section>

      <!-- AI 横带 -->
      <section :ref="bandRefs.ai" data-band="ai" class="sg-band">
        <div class="sg-band-side">
          <h2>AI 服务</h2>
          <div class="sg-side-read">{{ state.config.ai.model || '未选模型' }}</div>
          <div class="sg-side-state" :class="aiReadyOf(state.config.ai) ? 'ok' : (state.config.ai.keyNeedsReentry ? 'warn' : '')">{{ state.config.ai.keyNeedsReentry ? '需重输 API Key' : (aiReadyOf(state.config.ai) ? '接口已就绪' : '未配置完成') }}</div>
        </div>
        <div class="sg-band-main">
          <div class="sg-top-row">
            <label class="sg-inline-l">方案<select class="sg-in plan-sel" :value="state.config.ai.activeProfileId" :disabled="profileBusy || testing || loadingModels" @change="switchAiProfile($event.target.value)"><option v-for="p in (state.config.ai.profiles || [])" :key="p.id" :value="p.id">{{ p.name }}</option></select></label>
            <button type="button" class="sg-btn ghost" :disabled="profileBusy" @click="addAiProfile">新增方案</button>
            <label class="sg-inline-l">名称<input v-model="state.config.ai.name" class="sg-in name-w" placeholder="配置名称"></label>
          </div>
          <div class="sg-prov-row">
            <button v-for="(p, key) in AI_PRESETS" :key="key" type="button" class="sg-prov" :class="{ on: provider === key }" @click="choosePreset(key)">{{ p.label }}</button>
          </div>
          <div class="sg-grid2">
            <label class="sg-field"><span>接口地址</span><input v-model="state.config.ai.baseUrl" class="sg-in" placeholder="接口地址"></label>
            <label class="sg-field"><span>模型</span><div class="sg-inline">
              <input v-model="state.config.ai.model" class="sg-in flex1" :list="modelListId" placeholder="模型名称">
              <datalist :id="modelListId"><option v-for="m in modelOptions" :key="m" :value="m" /></datalist>
              <button type="button" class="sg-btn" :disabled="!canFetchModels || loadingModels" @click="fetchModels()">{{ loadingModels ? '获取中…' : '获取模型' }}</button>
            </div></label>
            <label class="sg-field"><span>API Key</span><div class="sg-inline">
              <div class="sg-pwd flex1"><input v-model="apiKeyInput" class="sg-in" :type="showAiKey ? 'text' : 'password'" :placeholder="state.config.ai.keyMasked || '输入 API Key'" autocomplete="off"><button type="button" class="sg-eye" @click="showAiKey = !showAiKey"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="display:block;margin:auto"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.6"/></svg></button></div>
              <button v-if="state.config.ai.keyConfigured" type="button" class="sg-btn text-warn" @click="clearKey">清除</button>
            </div></label>
            <label class="sg-field"><span>温度 <b class="sg-temp-num">{{ Number(state.config.ai.temperature).toFixed(1) }}</b></span><input type="range" min="0" max="1" step="0.1" class="sg-range" :value="state.config.ai.temperature" @input="state.config.ai.temperature = Number($event.target.value)"></label>
          </div>

          <div class="sg-wire" :class="{ ok: testResult?.ok, err: testResult && !testResult.ok, active: testing }">
            <span class="sg-wire-node">{{ shortHost(state.config.ai.baseUrl) }}</span>
            <span class="sg-wire-line"><i /></span>
            <span class="sg-wire-node right">{{ state.config.ai.model || '模型' }}</span>
          </div>

          <div class="sg-actions">
            <button type="button" class="sg-btn amber-ghost" :disabled="!canTest || testing" @click="testAi">{{ testing ? '测试中…' : '测试连接' }}</button>
            <span class="sg-test-msg" :class="msgClass(testResult)">{{ msgText(testResult, testing, '连接成功') }}</span>
            <button type="button" class="sg-btn amber push" @click="saveConfig">保存配置</button>
          </div>
        </div>
      </section>

      <!-- 工时填报横带 -->
      <section :ref="bandRefs.fill" data-band="fill" class="sg-band">
        <div class="sg-band-side">
          <h2>工时填报</h2>
          <div class="sg-side-read">{{ defaultModeShort }}</div>
          <div class="sg-side-state" :class="(hpReadyOf(state.config.hanprint) || ztReadyOf(state.config.zentao)) ? 'ok' : ''">{{ fillStateText }}</div>
        </div>
        <div class="sg-band-main">
          <div class="sg-top-row wrap">
            <label class="sg-inline-l">默认方式<select class="sg-in wide-sel" :value="state.config.defaultFillMode" :disabled="savingFillMode" @change="saveDefaultFillMode($event.target.value)"><option v-for="m in FILL_MODES" :key="m.value" :value="m.value">{{ m.label }}</option></select></label>
            <div class="sg-time-ctl">
              <span>上班</span><select class="sg-in t-w" :value="state.config.zentao.workStart" @change="state.config.zentao.workStart = $event.target.value"><option v-for="t in withCurrent(WORK_START_OPTIONS, state.config.zentao.workStart)" :key="t" :value="t">{{ t }}</option></select>
              <span>午休</span><select class="sg-in t-w" :value="state.config.zentao.lunchStart" @change="state.config.zentao.lunchStart = $event.target.value"><option v-for="t in withCurrent(LUNCH_START_OPTIONS, state.config.zentao.lunchStart)" :key="t" :value="t">{{ t }}</option></select>
              <span>–</span><select class="sg-in t-w" :value="state.config.zentao.lunchEnd" @change="state.config.zentao.lunchEnd = $event.target.value"><option v-for="t in withCurrent(LUNCH_END_OPTIONS, state.config.zentao.lunchEnd)" :key="t" :value="t">{{ t }}</option></select>
            </div>
          </div>

          <div class="sg-plat-grid">
            <div class="sg-plat">
              <div class="sg-plat-h"><strong>汉印工时</strong><span :class="{ 'ok-text': hpReadyOf(state.config.hanprint) }">{{ hpReadyOf(state.config.hanprint) ? '已就绪' : (state.config.hanprint.pwdNeedsReentry ? '需重输密码' : '未配置') }}</span></div>
              <label class="sg-field"><span>地址</span><input v-model="state.config.hanprint.baseUrl" class="sg-in" placeholder="平台地址"></label>
              <div class="sg-2mini">
                <label class="sg-field"><span>公司</span><select v-model="state.config.hanprint.clientId" class="sg-in"><option value="1">厦门汉印</option><option value="2">江西外协</option></select></label>
                <label class="sg-field"><span>工号</span><input v-model="state.config.hanprint.account" class="sg-in" placeholder="工号"></label>
              </div>
              <div class="sg-field"><div class="sg-zt-lbl"><span>密码</span><button v-if="state.config.hanprint.pwdConfigured" type="button" class="sg-mini-link warn" @click="clearHpPwd">清除</button></div><HanprintPasswordInput v-model="hpPwdInput" :account="state.config.hanprint" class="hp-dark" /></div>
              <div class="sg-plat-foot">
                <button type="button" class="sg-btn" :disabled="hpTesting" @click="testHanprint">{{ hpTesting ? '测试中…' : '测试连接' }}</button>
                <span class="sg-test-msg" :class="msgClass(hpTestResult)">{{ msgText(hpTestResult, hpTesting, '登录成功') }}</span>
              </div>
            </div>

            <div class="sg-plat">
              <div class="sg-plat-h"><strong>禅道账号</strong><span :class="{ 'ok-text': ztReadyOf(state.config.zentao) }">{{ ztReadyOf(state.config.zentao) ? '已就绪' : (state.config.zentao.pwdNeedsReentry ? '需重输密码' : '未配置') }}</span></div>
              <label class="sg-field"><span>地址</span><input v-model="state.config.zentao.baseUrl" class="sg-in" placeholder="平台地址"></label>
              <div class="sg-2mini">
                <label class="sg-field"><span>账号</span><input v-model="state.config.zentao.account" class="sg-in" placeholder="账号"></label>
                <div class="sg-field">
                  <div class="sg-zt-lbl"><span>密码</span><button v-if="state.config.zentao.pwdConfigured" type="button" class="sg-mini-link warn" @click="clearZtPwd">清除</button></div>
                  <div class="sg-pwd"><input v-model="ztPwdInput" class="sg-in" :type="showZtPwd ? 'text' : 'password'" :placeholder="state.config.zentao.pwdConfigured ? '已设置' : '输入密码'" autocomplete="new-password"><button type="button" class="sg-eye" aria-label="显隐密码" @click="showZtPwd = !showZtPwd"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="display:block;margin:auto"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.6"/></svg></button></div>
                </div>
              </div>
              <div class="sg-plat-foot">
                <button type="button" class="sg-btn" :disabled="ztTesting" @click="testZentao">{{ ztTesting ? '测试中…' : '测试连接' }}</button>
                <span class="sg-test-msg" :class="msgClass(ztTestResult)">{{ msgText(ztTestResult, ztTesting, '登录成功') }}</span>
              </div>
            </div>
          </div>

          <div class="sg-hours-foot">
            <WorkWindowBar :dark="true" accent="#E3A63B" class="sg-wwb" />
            <button type="button" class="sg-btn amber big" @click="saveConfig">保存填报配置</button>
          </div>
        </div>
      </section>

      <!-- Git 代码源横带 -->
      <section :ref="bandRefs.git" data-band="git" class="sg-band">
        <div class="sg-band-side">
          <h2>Git 代码源</h2>
          <div class="sg-side-read num">{{ state.discoveredRepos.length }}</div>
          <div class="sg-side-state">已发现仓库 · 已加入 {{ addedCount }}</div>
        </div>
        <div class="sg-band-main">
          <div class="sg-inline">
            <input v-model="newRoot" class="sg-in flex1" placeholder="代码根目录路径，回车添加" @keyup.enter="addRoot">
            <button type="button" class="sg-btn" :disabled="pickingDir" @click="browseRoot">浏览</button>
            <button type="button" class="sg-btn amber-ghost" @click="addRoot">添加目录</button>
            <button type="button" class="sg-btn amber push0" :disabled="scanning || !state.config.roots.length" @click="doScan">{{ scanning ? '扫描中…' : '重新扫描' }}</button>
          </div>
          <div class="sg-roots-line">
            <span v-for="(r, i) in state.config.roots" :key="r" class="sg-root-chip"><span :title="r">{{ r }}</span><button type="button" @click="removeRoot(i)" aria-label="移除根目录">×</button></span>
            <span v-if="!state.config.roots.length" class="sg-muted">尚未添加根目录</span>
            <span v-if="scanning" class="sg-scan-text">{{ progressText }}</span>
          </div>

          <div class="sg-repo-head"><span>仓库 / 路径</span><span>分支</span><span>远程地址</span><span class="right">操作</span></div>
          <div class="sg-repo-list">
            <div v-for="r in state.discoveredRepos" :key="r.path" class="sg-repo-row" :title="r.info?.lastCommit || ''">
              <div class="sg-r-main"><strong>{{ r.shortName }}</strong><small>{{ r.path }}</small></div>
              <span class="sg-r-branch">{{ r.info?.branch || '—' }}</span>
              <span class="sg-r-remote" :title="r.info?.remote || ''">{{ r.info?.remote || '—' }}</span>
              <div class="right">
                <button v-if="!isRepoAdded(r.path)" type="button" class="sg-btn amber-ghost sm" :disabled="isRepoConverting(r.path)" @click="convertRepoToProject(r)">{{ isRepoConverting(r.path) ? '加入中' : '转为项目' }}</button>
                <span v-else class="sg-added">已加入</span>
              </div>
            </div>
            <div v-if="!state.discoveredRepos.length" class="sg-repo-empty">
              <span>{{ state.config.roots.length ? '暂无活动源' : '添加根目录后发现本机仓库' }}</span>
              <button v-if="!state.config.roots.length" type="button" class="sg-btn amber-ghost sm" @click="browseRoot">选择代码目录</button>
            </div>
          </div>

          <div class="sg-ex-bar">
            <button type="button" class="sg-ex-toggle" @click="exOpen = !exOpen">排除目录（{{ (state.config.excludes || []).length }} 项）<span>{{ exOpen ? '收起' : '展开' }}</span></button>
            <button v-if="exOpen" type="button" class="sg-btn sm amber-ghost" @click="saveConfig">保存排除</button>
          </div>
          <div v-if="exOpen" class="sg-ex-body">
            <div v-for="g in excludeGroups" :key="g.label" class="sg-ex-group">
              <span class="sg-ex-l">{{ g.label }}</span>
              <div class="sg-ex-items"><label v-for="x in g.items" :key="x"><input type="checkbox" :value="x" v-model="state.config.excludes">{{ x }}</label></div>
            </div>
          </div>
        </div>
      </section>

      <!-- 本人身份横带 -->
      <section :ref="bandRefs.identity" data-band="identity" class="sg-band">
        <div class="sg-band-side">
          <h2>本人身份</h2>
          <div class="sg-side-read num">{{ state.config.identities?.length || 0 }}</div>
          <div class="sg-side-state">提交筛选身份</div>
        </div>
        <div class="sg-band-main">
          <div class="sg-inline wrap">
            <button type="button" class="sg-btn amber-ghost" :disabled="readingLocalIdentity" @click="importLocalIdentity">{{ readingLocalIdentity ? '读取中…' : '读取本机 Git 身份' }}</button>
            <input v-model="newIdName" class="sg-in id-name-w" placeholder="姓名">
            <input v-model="newIdEmail" class="sg-in flex1" placeholder="邮箱" @keyup.enter="addIdentity">
            <button type="button" class="sg-btn" @click="addIdentity">添加身份</button>
          </div>
          <div class="sg-id-grid">
            <div v-for="(id, i) in state.config.identities" :key="i" class="sg-id-card">
              <div><strong>{{ id.name || '未命名' }}</strong><small>{{ id.email }}</small></div>
              <button type="button" class="sg-id-rm" aria-label="删除身份" @click="removeIdentity(i)">×</button>
            </div>
          </div>
          <p v-if="!state.config.identities?.length" class="sg-muted">尚未添加身份</p>
        </div>
      </section>

      <!-- 界面横带 -->
      <section :ref="bandRefs.ui" data-band="ui" class="sg-band">
        <div class="sg-band-side">
          <h2>界面与版本</h2>
          <div class="sg-side-read">v{{ appVersion }}</div>
          <div class="sg-side-state">{{ state.ui.theme === 'dark' ? '当前黑色主题' : '当前浅色主题' }}</div>
        </div>
        <div class="sg-band-main">
          <div class="sg-inline wrap gap24">
            <div class="sg-inline-l">主题
              <div class="sg-seg"><button type="button" :class="{ on: state.ui.theme === 'light' }" @click="changeTheme('light')">浅色</button><button type="button" :class="{ on: state.ui.theme === 'dark' }" @click="changeTheme('dark')">黑色</button></div>
            </div>
            <div class="sg-inline-l">关闭窗口
              <div class="sg-seg"><button v-for="o in CLOSE_OPTIONS" :key="o.value" type="button" :class="{ on: closeAction === o.value }" @click="saveCloseAction(o.value)">{{ o.label }}</button></div>
            </div>
          </div>
          <p v-if="themeSaveError" class="sg-err-line">{{ themeSaveError }} <button type="button" class="sg-btn sm" @click="changeTheme(state.ui.theme)">重试</button></p>

          <div class="sg-inline wrap" style="margin-top:4px">
            <span class="sg-lbl-inline">终端字体</span>
            <select class="sg-in font-sel" :value="fontSelectValue" @change="onFontSelectChange($event.target.value)">
              <option v-for="f in FONT_OPTIONS" :key="f.value || 'd'" :value="f.value">{{ f.label }}</option>
              <option value="__custom__">{{ isCustomFont ? currentFontFamily : '自定义' }}</option>
            </select>
            <div class="sg-step"><button type="button" :disabled="terminalFontSize <= 11" @click="stepFont(-1)">−</button><span>{{ terminalFontSize }}</span><button type="button" :disabled="terminalFontSize >= 22" @click="stepFont(1)">＋</button></div>
            <button type="button" class="sg-btn ghost" :disabled="isDefaultFont" @click="resetFont">恢复默认</button>
          </div>
          <div v-if="customFontOpen" class="sg-inline" style="margin-top:8px">
            <input :ref="setCustomFontEl" v-model="customFontDraft" class="sg-in flex1" maxlength="100" placeholder="已安装的字体名称" @keyup.enter="submitCustomFont">
            <button type="button" class="sg-btn amber-ghost" @click="submitCustomFont">应用</button>
            <button type="button" class="sg-btn ghost" @click="closeFontCustom">取消</button>
          </div>
          <p v-if="fontInputError || fontSaveError" class="sg-err-line">{{ fontInputError || fontSaveError }} <button v-if="fontSaveError" type="button" class="sg-btn sm" @click="onFontSelectChange(currentFontFamily)">重试</button></p>

          <div class="sg-ui-bottom">
            <div class="sg-term">
              <div class="sg-term-lines" :style="terminalPreviewStyle"><div class="sg-tl sg-t1">~/projects/app $ npm run build</div><div class="sg-tl sg-t2">✓ 构建完成 · Ready 0123456789</div></div>
            </div>
            <div class="sg-ver-box">
              <img :src="APP_ICON_URI" alt="Personnel PLM" width="44" height="44">
              <div class="sg-vb-text"><strong>Personnel PLM</strong><span>v{{ appVersion }}</span></div>
              <button type="button" class="sg-btn amber-ghost" @click="openWizard">配置向导</button>
            </div>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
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

const BANDS = [
  { id: 'ai', label: 'AI 服务' },
  { id: 'fill', label: '工时填报' },
  { id: 'git', label: '代码源' },
  { id: 'identity', label: '本人身份' },
  { id: 'ui', label: '界面' },
]

const modelListId = `sg-models-${useId()}`
const showAiKey = ref(false)
const showZtPwd = ref(false)
const exOpen = ref(false)
const scrollEl = ref(null)
const activeBand = ref('ai')
const flashIn = ref(true)
const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const bandEls = {}
const bandRefs = {}
for (const b of BANDS) bandRefs[b.id] = (el) => { bandEls[b.id] = el }

function initialBand() {
  const nav = core.activeNav.value
  const ft = core.focusTarget.value
  if (nav === 'fill') return 'fill'
  if (nav === 'source') return ft === 'identity' ? 'identity' : 'git'
  if (nav === 'appearance') return 'ui'
  return 'ai'
}

onMounted(() => {
  const b = initialBand()
  activeBand.value = b
  nextTick(() => goBand(b, true))
  setTimeout(() => { flashIn.value = false }, 900)
  if (b === 'ai') ensureModelsLoaded()
  if (b === 'git') activateSourceInfo()
})

watch(() => [core.navTick.value], () => {
  const b = initialBand()
  goBand(b)
})

function goBand(id, instant = false) {
  activeBand.value = id
  const c = scrollEl.value
  const el = bandEls[id]
  if (!c || !el) return
  const top = el.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop - 14
  c.scrollTo({ top: Math.max(0, top), behavior: instant || reduced ? 'auto' : 'smooth' })
  if (id === 'ai') ensureModelsLoaded()
  if (id === 'git') activateSourceInfo()
}

let scrollRaf = 0
function onScroll() {
  if (scrollRaf) return
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0
    const c = scrollEl.value
    if (!c) return
    if (c.scrollTop + c.clientHeight >= c.scrollHeight - 24) {
      activeBand.value = 'ui'
      return
    }
    const cTop = c.getBoundingClientRect().top
    let current = BANDS[0].id
    for (const b of BANDS) {
      const el = bandEls[b.id]
      if (el && el.getBoundingClientRect().top - cTop <= 170) current = b.id
    }
    activeBand.value = current
  })
}

onBeforeUnmount(() => { if (scrollRaf) cancelAnimationFrame(scrollRaf) })

function choosePreset(key) { provider.value = key; applyPreset(key) }
function setCustomFontEl(el) { customFontInputEl.value = el }

const addedCount = computed(() => state.discoveredRepos.filter((r) => isRepoAdded(r.path)).length)

const meters = computed(() => {
  const aiOk = aiReadyOf(state.config.ai)
  const rootsN = state.config.roots.length
  const idN = state.config.identities?.length || 0
  const hpOk = hpReadyOf(state.config.hanprint)
  const ztOk = ztReadyOf(state.config.zentao)
  const ratio = state.discoveredRepos.length ? Math.round(addedCount.value / state.discoveredRepos.length * 100) : 0
  return [
    { key: 'ai', label: 'AI 模型服务', value: aiOk ? state.config.ai.model : (state.config.ai.keyNeedsReentry ? '需重输 Key' : '未配置'), pct: aiOk ? 100 : (state.config.ai.baseUrl ? 45 : 10), color: aiOk ? '#5cc8a1' : '#e3a63b', barColor: aiOk ? '#5cc8a1' : '#e3a63b' },
    { key: 'src', label: '代码目录与身份', value: `${rootsN} 目录 / ${idN} 身份`, pct: (rootsN ? 50 : 0) + (idN ? 50 : 0), color: (rootsN && idN) ? '#eceef2' : '#e3a63b', barColor: (rootsN && idN) ? '#5cc8a1' : '#e3a63b' },
    { key: 'fill', label: '工时填报账号', value: hpOk && ztOk ? '汉印 + 禅道' : (hpOk ? '汉印已就绪' : (ztOk ? '禅道已就绪' : '未配置')), pct: (hpOk ? 50 : 0) + (ztOk ? 50 : 0) || 8, color: (hpOk || ztOk) ? '#5cc8a1' : '#aeb5c2', barColor: (hpOk || ztOk) ? '#5cc8a1' : '#3a414d' },
    { key: 'repo', label: '仓库转为项目', value: `${addedCount.value} / ${state.discoveredRepos.length}`, pct: ratio || 5, color: '#eceef2', barColor: '#e3a63b' },
  ]
})

const defaultModeShort = computed(() => (FILL_MODES.find((m) => m.value === state.config.defaultFillMode) || FILL_MODES[0]).short)
const fillStateText = computed(() => {
  const hp = hpReadyOf(state.config.hanprint), zt = ztReadyOf(state.config.zentao)
  if (hp && zt) return '双平台账号就绪'
  if (hp) return '汉印账号就绪'
  if (zt) return '禅道账号就绪'
  return '可选，按平台配置'
})

function shortHost(url) {
  const s = String(url || '').trim()
  return s ? s.replace(/^https?:\/\//, '').split('/')[0] : '未填地址'
}
function msgText(res, busy, okText) {
  if (busy) return '验证中…'
  if (!res) return ''
  return res.ok ? okText : (res.error || '失败')
}
function msgClass(res) { return !res ? '' : (res.ok ? 'ok' : 'err') }
</script>

<style scoped>
.sg-root { height: 100%; display: flex; flex-direction: column; background: #101114; color: #eceef2; font-family: "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 14px; overflow: hidden; }
.sg-root input, .sg-root select, .sg-root button { font-family: inherit; }

.sg-nav { flex-shrink: 0; height: 50px; display: flex; align-items: center; justify-content: space-between; padding: 0 24px; background: #101114; border-bottom: 1px solid #262a31; }
.sg-nav-links { display: flex; align-items: stretch; height: 100%; gap: 26px; overflow-x: auto; flex-shrink: 1; min-width: 0; }
.sg-nav-links button { white-space: nowrap; flex-shrink: 0; height: 100%; padding: 0 2px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: #aeb5c2; font-size: 14px; cursor: pointer; }
.sg-nav-links button:hover { color: #eceef2; }
.sg-nav-links button.on { color: #e3a63b; border-bottom-color: #e3a63b; font-weight: 600; }
.sg-ver { font-size: 12.5px; color: #aeb5c2; font-variant-numeric: tabular-nums; }

.sg-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 18px 24px 64px; scrollbar-color: #3a414d #101114; scrollbar-gutter: stable; }

.sg-meter-band { background: #1a1c20; border: 1px solid #2b3038; border-radius: 8px; padding: 18px 20px; margin-bottom: 16px; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 20px; }
.sg-meter { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.sg-meter-label { font-size: 13px; color: #aeb5c2; }
.sg-meter-val { font-size: 20px; font-weight: 700; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
.sg-meter-track { height: 4px; background: #262a32; border-radius: 2px; overflow: hidden; margin-top: 4px; }
.sg-meter-track i { display: block; height: 100%; border-radius: 2px; transition: width .35s ease; }
.sg-meter.flashIn .sg-meter-track i { animation: sgMeterGrow .7s cubic-bezier(.2,.8,.2,1); }
@keyframes sgMeterGrow { from { transform: scaleX(0); transform-origin: left; } to { transform: scaleX(1); transform-origin: left; } }

.sg-band { background: #1a1c20; border: 1px solid #2b3038; border-radius: 8px; padding: 22px 24px; margin-bottom: 16px; display: grid; grid-template-columns: 196px minmax(0, 1fr); gap: 26px; }
.sg-band-side { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; border-right: 1px solid #2a2f37; padding-right: 20px; min-width: 0; }
.sg-band-side h2 { margin: 0; font-size: 19px; font-weight: 700; color: #eceef2; }
.sg-side-read { font-size: 20px; font-weight: 650; color: #e3a63b; line-height: 1.35; word-break: break-all; }
.sg-side-read.num { font-size: 30px; font-variant-numeric: tabular-nums; }
.sg-side-state { font-size: 12.5px; color: #aeb5c2; line-height: 1.5; }
.sg-side-state.ok, .ok-text, .ok { color: #5cc8a1 !important; }
.sg-side-state.warn { color: #f0b852 !important; }

.sg-band-main { min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.sg-top-row { display: flex; align-items: center; gap: 12px; flex-wrap: nowrap; }
.sg-top-row.wrap { flex-wrap: wrap; }
.sg-inline-l { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: #b8c0cc; white-space: nowrap; }
.sg-inline { display: flex; align-items: center; gap: 8px; min-width: 0; }
.sg-inline.wrap { flex-wrap: wrap; }
.sg-inline.gap24 { gap: 24px; }
.flex1 { flex: 1; min-width: 0; }
.name-w { width: 170px; }

.sg-in { height: 38px; border: 1px solid #3a414d; border-radius: 6px; background: #13151a; color: #eceef2; padding: 0 11px; font-size: 14px; outline: none; min-width: 0; }
.sg-in:focus { border-color: #e3a63b; box-shadow: 0 0 0 2px rgba(227, 166, 59, .16); }
.sg-in::placeholder { color: #9aa3b2; }
select.sg-in { color-scheme: dark; }
.sg-in.name-w { width: 170px; }
.wide-sel { width: 250px; }
.t-w { width: 96px; }
.font-sel { width: 240px; }
.id-name-w { width: 130px; }

.sg-btn { height: 38px; padding: 0 13px; border: 1px solid #3a414d; border-radius: 6px; background: #20232a; color: #eceef2; font-size: 13.5px; cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.sg-btn:hover:not(:disabled) { border-color: #e3a63b; color: #f5c76b; }
.sg-btn:disabled { opacity: .48; cursor: not-allowed; }
.sg-btn.amber { background: #e3a63b; border-color: #e3a63b; color: #141517; font-weight: 700; }
.sg-btn.amber:hover:not(:disabled) { background: #edae42; color: #141517; }
.sg-btn.amber-ghost { background: rgba(227, 166, 59, .08); border-color: rgba(227, 166, 59, .55); color: #f0b852; }
.sg-btn.amber-ghost:hover:not(:disabled) { background: rgba(227, 166, 59, .16); color: #f5c76b; }
.sg-btn.ghost { background: transparent; border-color: #343a45; color: #c4cbd6; }
.sg-btn.text-warn { background: transparent; border-color: transparent; color: #f28b82; padding: 0 6px; }
.sg-btn.sm { height: 31px; font-size: 12.5px; padding: 0 10px; }
.sg-btn.big { height: 42px; padding: 0 20px; font-size: 14px; }
.push { margin-left: auto; }
.push0 { margin-left: 4px; }

.sg-prov-row { display: flex; flex-wrap: wrap; gap: 8px; }
.sg-prov { height: 36px; padding: 0 15px; border: 1px solid #343a45; border-radius: 6px; background: #13151a; color: #c4cbd6; font-size: 13px; cursor: pointer; }
.sg-prov:hover { border-color: #6b7280; }
.sg-prov.on { background: rgba(227, 166, 59, .14); border-color: #e3a63b; color: #f5c76b; font-weight: 600; }

.sg-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 20px; }
.sg-field { display: flex; flex-direction: column; gap: 6px; font-size: 12.5px; color: #b8c0cc; min-width: 0; }
.sg-field .sg-in { width: 100%; }
.sg-field .sg-inline .sg-in { width: auto; }
.sg-temp-num { color: #e3a63b; font-weight: 700; margin-left: 6px; font-variant-numeric: tabular-nums; }
.sg-range { width: 100%; accent-color: #e3a63b; height: 38px; }
.sg-pwd { position: relative; display: flex; align-items: center; width: 100%; }
.sg-zt-lbl { display: flex; align-items: center; justify-content: space-between; margin-bottom: 0; }
.sg-pwd input { width: 100%; flex: 1; padding-right: 52px; }
.plan-sel { min-width: 168px; width: auto !important; }
.sg-eye { position: absolute; right: 4px; height: 30px; padding: 0 8px; border: 0; background: transparent; color: #b8c0cc; font-size: 12px; cursor: pointer; border-radius: 4px; }
.sg-eye:hover { color: #f5c76b; }

.sg-wire { display: flex; align-items: center; gap: 12px; padding: 2px 0; }
.sg-wire-node { font-size: 12px; color: #aeb5c2; max-width: 34%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: Consolas, monospace; }
.sg-wire-node.right { color: #f0b852; }
.sg-wire-line { flex: 1; height: 2px; border-top: 2px dashed #3a414d; position: relative; overflow: hidden; }
.sg-wire-line i { position: absolute; top: -1px; left: 0; width: 34px; height: 4px; border-radius: 2px; background: #e3a63b; opacity: .35; }
.sg-wire.active .sg-wire-line i { opacity: 1; animation: sgWireMove .9s linear infinite; }
.sg-wire.ok .sg-wire-line { border-color: #5cc8a1; }
.sg-wire.ok .sg-wire-line i { opacity: 0; }
.sg-wire.err .sg-wire-line i { background: #f28b82; opacity: 1; }
@keyframes sgWireMove { from { transform: translateX(-40px); } to { transform: translateX(420px); } }

.sg-actions { display: flex; align-items: center; gap: 12px; padding-top: 4px; }
.sg-test-msg { font-size: 13px; color: #aeb5c2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sg-test-msg.ok { color: #5cc8a1 !important; } .sg-test-msg.err { color: #f28b82 !important; }
.sg-err-line { margin: 0; font-size: 12.5px; color: #f28b82; display: flex; align-items: center; gap: 8px; }

.sg-time-ctl { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; color: #b8c0cc; }
.sg-plat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.sg-plat { background: #14161b; border: 1px solid #2b3038; border-radius: 8px; padding: 15px 16px; display: flex; flex-direction: column; gap: 11px; }
.sg-plat-h { display: flex; align-items: center; justify-content: space-between; font-size: 14px; }
.sg-plat-h strong { font-size: 14.5px; }
.sg-plat-h span { font-size: 12.5px; color: #aeb5c2; }
.sg-2mini { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.sg-plat-foot { margin-top: auto; display: flex; align-items: center; gap: 8px; padding-top: 4px; flex-wrap: wrap; }
.sg-plat-mini-act { margin-left: auto; display: flex; gap: 6px; }
.sg-mini-link { border: 0; background: transparent; color: #b8c0cc; font-size: 12px; cursor: pointer; padding: 4px; }
.sg-mini-link.warn { color: #f28b82; }
.hp-dark { flex: 1; min-width: 0; }
.hp-dark :deep(.el-input__wrapper) { height: 38px; border-radius: 6px; background: #13151a !important; box-shadow: 0 0 0 1px #3a414d inset !important; }
.hp-dark :deep(.el-input__inner) { color: #eceef2 !important; font-size: 14px; }
.hp-dark :deep(.el-input__suffix) { color: #b8c0cc; }
.sg-hours-foot { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; background: #14161b; border-radius: 8px; padding: 14px 16px; }
.sg-wwb { flex: 1; max-width: 540px; }

.sg-roots-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.sg-root-chip { display: inline-flex; align-items: center; background: #13151a; border: 1px solid #2e333c; border-radius: 5px; padding-left: 9px; font-size: 12px; color: #d4dae3; font-family: Consolas, monospace; }
.sg-root-chip span { max-width: 210px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sg-root-chip button { width: 24px; height: 26px; border: 0; background: transparent; color: #aeb5c2; cursor: pointer; font-size: 13px; }
.sg-root-chip button:hover { color: #f28b82; }
.sg-muted { font-size: 12.5px; color: #aeb5c2; }
.sg-scan-text { font-size: 12.5px; color: #e3a63b; margin-left: 6px; }

.sg-repo-head, .sg-repo-row { display: grid; grid-template-columns: minmax(0, 1.3fr) 76px minmax(90px, 1fr) 90px; align-items: center; gap: 12px; }
.sg-repo-head { height: 30px; font-size: 12px; color: #aeb5c2; padding: 0 10px; }
.sg-repo-list { border: 1px solid #2b3038; border-radius: 7px; overflow: hidden; max-height: 232px; overflow-y: auto; }
.sg-repo-row { min-height: 46px; padding: 5px 10px; border-top: 1px solid #252932; background: #15171c; }
.sg-repo-row:hover { background: #191c22; }
.sg-r-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.sg-r-main strong { font-size: 13px; color: #eceef2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sg-r-main small { font-size: 12px; color: #9aa3b2; font-family: Consolas, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sg-r-branch { font-size: 12.5px; font-family: Consolas, monospace; color: #e3a63b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sg-r-remote { font-size: 12px; color: #aeb5c2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sg-added { font-size: 12.5px; color: #5cc8a1; }
.right { text-align: right; display: flex; justify-content: flex-end; }
.sg-repo-empty { padding: 20px; display: flex; align-items: center; justify-content: center; gap: 12px; font-size: 13px; color: #aeb5c2; }
.sg-ex-bar { display: flex; align-items: center; justify-content: space-between; }
.sg-ex-toggle { border: 0; background: transparent; color: #b8c0cc; font-size: 12.5px; cursor: pointer; padding: 4px 0; display: flex; gap: 12px; }
.sg-ex-toggle span { color: #e3a63b; }
.sg-ex-body { display: flex; flex-direction: column; gap: 8px; background: #14161b; border-radius: 7px; padding: 12px; }
.sg-ex-group { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 10px; font-size: 12px; }
.sg-ex-l { color: #aeb5c2; }
.sg-ex-items { display: flex; flex-wrap: wrap; gap: 6px 14px; }
.sg-ex-items label { display: inline-flex; align-items: center; gap: 5px; color: #d4dae3; font-family: Consolas, monospace; font-size: 12px; cursor: pointer; }
.sg-ex-items input { accent-color: #e3a63b; }

.sg-id-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; }
.sg-id-card { display: flex; align-items: center; justify-content: space-between; background: #14161b; border: 1px solid #2b3038; border-left: 3px solid #e3a63b; border-radius: 6px; padding: 11px 12px; min-width: 0; }
.sg-id-card > div { min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.sg-id-card strong { font-size: 14px; color: #eceef2; }
.sg-id-card small { font-size: 12.5px; color: #aeb5c2; font-family: Consolas, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sg-id-rm { width: 28px; height: 28px; border: 0; background: transparent; color: #aeb5c2; font-size: 16px; cursor: pointer; border-radius: 4px; }
.sg-id-rm:hover { color: #f28b82; background: rgba(242, 139, 130, .1); }

.sg-seg { display: inline-flex; background: #13151a; border: 1px solid #343a45; border-radius: 7px; padding: 3px; gap: 2px; }
.sg-seg button { height: 30px; padding: 0 13px; border: 0; border-radius: 5px; background: transparent; color: #b8c0cc; font-size: 13px; cursor: pointer; }
.sg-seg button.on { background: #e3a63b; color: #141517; font-weight: 700; }
.sg-lbl-inline { font-size: 13px; color: #b8c0cc; }
.sg-step { display: inline-flex; align-items: center; height: 38px; border: 1px solid #3a414d; border-radius: 6px; overflow: hidden; background: #13151a; }
.sg-step button { width: 34px; height: 100%; border: 0; background: transparent; color: #eceef2; font-size: 15px; cursor: pointer; }
.sg-step button:disabled { color: #6b7280; cursor: default; }
.sg-step span { min-width: 30px; text-align: center; font-size: 14px; color: #eceef2; }

.sg-ui-bottom { display: flex; align-items: stretch; justify-content: space-between; gap: 20px; margin-top: 4px; }
.sg-term { flex: 1; background: #0d0e12; border: 1px solid #272b33; border-radius: 7px; padding: 12px 14px; overflow: hidden; }
.sg-term-lines { line-height: 1.7; overflow: hidden; }
.sg-tl { font-family: inherit; font-size: inherit; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sg-t1 { color: #eceef2; } .sg-t2 { color: #e3a63b; }
.sg-ver-box { display: flex; align-items: center; gap: 12px; background: #14161b; border: 1px solid #2b3038; border-radius: 7px; padding: 10px 14px; }
.sg-ver-box img { border-radius: 9px; flex-shrink: 0; }
.sg-vb-text { display: flex; flex-direction: column; gap: 2px; }
.sg-vb-text strong { font-size: 13.5px; color: #eceef2; }
.sg-vb-text span { font-size: 12.5px; color: #aeb5c2; }

@media (max-width: 1180px) {
  .sg-meter-band { gap: 14px; padding: 15px 16px; }
  .sg-meter-val { font-size: 17px; }
  .sg-band { grid-template-columns: 168px minmax(0, 1fr); gap: 18px; padding: 18px; }
  .sg-band-side { padding-right: 14px; }
  .sg-side-read { font-size: 17px; }
  .sg-band-side h2 { font-size: 18px; }
  .sg-scroll { padding: 14px 16px 56px; }
  .sg-nav { padding: 0 16px; }
  .sg-nav-links { gap: 18px; }
}
@media (max-width: 880px) {
  .sg-band { grid-template-columns: 1fr; }
  .sg-band-side { border-right: 0; border-bottom: 1px solid #2a2f37; padding-right: 0; padding-bottom: 10px; flex-direction: row; align-items: baseline; flex-wrap: wrap; gap: 12px; }
  .sg-meter-band, .sg-plat-grid, .sg-grid2, .sg-id-grid { grid-template-columns: 1fr; }
  .sg-meter-band { grid-template-columns: 1fr 1fr; }
  .sg-hours-foot, .sg-ui-bottom { flex-direction: column; align-items: stretch; }
  .sg-repo-head { display: none; }
  .sg-repo-row { grid-template-columns: minmax(0, 1fr) 80px; }
  .sg-r-branch, .sg-r-remote { display: none; }
}
@media (max-width: 600px) {
  .sg-nav { padding: 0 10px; }
  .sg-nav-links { gap: 14px; }
  .sg-scroll { padding: 10px 10px 40px; }
  .sg-band { padding: 14px 12px; }
  .sg-meter-band { grid-template-columns: 1fr 1fr; padding: 12px; gap: 12px; }
  .sg-meter-val { font-size: 15px; }
  .sg-top-row { flex-direction: column; align-items: stretch; }
  .sg-top-row label.sg-inline-l { display: flex; justify-content: space-between; }
  .plan-sel, .name-w, .wide-sel, .font-sel { width: 100% !important; min-width: 0 !important; }
  .sg-top-row .sg-btn { width: 100%; }
  .sg-2mini { grid-template-columns: 1fr; }
  .sg-time-ctl { flex-wrap: wrap; }
}
@media (prefers-reduced-motion: reduce) {
  .sg-meter.flashIn .sg-meter-track i, .sg-wire.active .sg-wire-line i { animation: none !important; }
}
</style>
