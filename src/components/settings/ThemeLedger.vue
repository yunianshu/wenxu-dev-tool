<template>
  <div class="l-root">
    <div v-if="anyReentry" class="l-reentry">
      <span>部分已存凭据需重新输入后保存</span>
      <button type="button" @click="jumpReentry">去处理</button>
    </div>
    <div class="l-body">
      <div ref="listColEl" class="l-list-col">
        <section v-for="item in items" :key="item.key" class="l-acc" :class="{ 'is-open': openKey === item.key }">
          <button type="button" class="l-acc-head" :aria-expanded="openKey === item.key" @click="toggleItem(item.key)">
            <span class="l-acc-name">{{ item.label }}</span>
            <span class="l-acc-right">
              <span class="l-acc-val">{{ summaryOf(item.key) }}</span>
              <i class="l-dot" :class="dotClass(item.key)" />
              <svg class="l-chev" :class="{ open: openKey === item.key }" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg>
            </span>
          </button>

          <div v-if="openKey === item.key" class="l-acc-body">
            <!-- AI 服务 -->
            <div v-if="item.key === 'ai'" class="l-form">
              <div class="l-row"><span class="l-label">方案</span><div class="l-ctl">
                <select class="l-input grow" :value="state.config.ai.activeProfileId" :disabled="profileBusy || testing || loadingModels" @change="switchAiProfile($event.target.value)">
                  <option v-for="p in aiProfiles" :key="p.id" :value="p.id">{{ p.name }}（{{ p.model || '未选模型' }}）</option>
                </select>
                <button type="button" class="l-btn" :disabled="profileBusy" @click="addAiProfile">新增</button>
              </div></div>
              <div class="l-row"><span class="l-label">名称</span><div class="l-ctl"><input v-model="state.config.ai.name" class="l-input" placeholder="配置名称"></div></div>
              <div class="l-row"><span class="l-label">服务商</span><div class="l-ctl">
                <select v-model="provider" class="l-input" @change="applyPreset(provider)">
                  <option v-for="(p, key) in AI_PRESETS" :key="key" :value="key">{{ p.label }}</option>
                </select>
              </div></div>
              <div class="l-row"><span class="l-label">接口地址</span><div class="l-ctl"><input v-model="state.config.ai.baseUrl" class="l-input" placeholder="接口地址"></div></div>
              <div class="l-row"><span class="l-label">API Key</span><div class="l-ctl">
                <div class="l-pwd grow">
                  <input v-model="apiKeyInput" class="l-input" :type="showAiKey ? 'text' : 'password'" :placeholder="state.config.ai.keyMasked || '输入 API Key'" autocomplete="off">
                  <button type="button" class="l-eye" :aria-label="showAiKey ? '隐藏密钥' : '显示密钥'" @click="showAiKey = !showAiKey"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="display:block;margin:auto"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.6"/></svg></button>
                </div>
                <button v-if="state.config.ai.keyConfigured" type="button" class="l-btn text-danger" @click="clearKey">清除</button>
              </div></div>
              <div class="l-row"><span class="l-label">模型</span><div class="l-ctl">
                <input v-model="state.config.ai.model" class="l-input grow" :list="modelListId" placeholder="选择或输入模型">
                <datalist :id="modelListId"><option v-for="m in modelOptions" :key="m" :value="m" /></datalist>
                <button type="button" class="l-btn" :disabled="!canFetchModels || loadingModels" @click="fetchModels()">{{ loadingModels ? '获取中…' : '获取模型' }}</button>
              </div></div>
              <div class="l-row"><span class="l-label">温度</span><div class="l-ctl">
                <input type="range" min="0" max="1" step="0.1" :value="state.config.ai.temperature" class="l-range grow" @input="state.config.ai.temperature = Number($event.target.value)">
                <span class="l-num">{{ Number(state.config.ai.temperature).toFixed(1) }}</span>
              </div></div>
              <div class="l-actions">
                <button type="button" class="l-btn primary" @click="saveConfig">保存</button>
                <button type="button" class="l-btn" :disabled="!canTest || testing" @click="testAi">{{ testing ? '测试中…' : '测试连接' }}</button>
              </div>
            </div>

            <!-- 工时填报 -->
            <div v-else-if="item.key === 'fill'" class="l-form">
              <div class="l-row"><span class="l-label">默认方式</span><div class="l-ctl">
                <select class="l-input" :value="state.config.defaultFillMode" :disabled="savingFillMode" @change="saveDefaultFillMode($event.target.value)">
                  <option v-for="m in FILL_MODES" :key="m.value" :value="m.value">{{ m.label }}</option>
                </select>
              </div></div>
              <div class="l-subhead">汉印工时<span class="l-substate">{{ hpReadyOf(state.config.hanprint) ? '已就绪' : (state.config.hanprint.pwdNeedsReentry ? '需重输密码' : '未就绪') }}</span></div>
              <div class="l-grid2">
                <label class="l-field"><span>平台地址</span><input v-model="state.config.hanprint.baseUrl" class="l-input" placeholder="http://"></label>
                <label class="l-field"><span>所属公司</span><select v-model="state.config.hanprint.clientId" class="l-input"><option value="1">厦门汉印</option><option value="2">江西外协</option></select></label>
                <label class="l-field"><span>工号</span><input v-model="state.config.hanprint.account" class="l-input" placeholder="工号" autocomplete="off"></label>
                <div class="l-field"><span>密码</span><div class="l-ctl tight">
                  <HanprintPasswordInput v-model="hpPwdInput" :account="state.config.hanprint" class="hp-input" />
                  <button v-if="state.config.hanprint.pwdConfigured" type="button" class="l-btn text-danger" @click="clearHpPwd">清除</button>
                </div></div>
              </div>
              <div class="l-inline-actions">
                <button type="button" class="l-btn sm" :disabled="hpTesting" @click="testHanprint">{{ hpTesting ? '测试中…' : '测试汉印' }}</button>
                <span class="l-test-msg" :class="msgClass(hpTestResult)">{{ msgText(hpTestResult, hpTesting, '登录成功') }}</span>
              </div>
              <div class="l-subhead">禅道账号<span class="l-substate">{{ ztReadyOf(state.config.zentao) ? '已就绪' : (state.config.zentao.pwdNeedsReentry ? '需重输密码' : '未就绪') }}</span></div>
              <div class="l-grid2">
                <label class="l-field"><span>平台地址</span><input v-model="state.config.zentao.baseUrl" class="l-input" placeholder="http://"></label>
                <label class="l-field"><span>账号</span><input v-model="state.config.zentao.account" class="l-input" placeholder="账号" autocomplete="off"></label>
                <div class="l-field" style="grid-column: 1 / -1"><span>密码</span><div class="l-ctl tight">
                  <div class="l-pwd grow"><input v-model="ztPwdInput" class="l-input" :type="showZtPwd ? 'text' : 'password'" :placeholder="state.config.zentao.pwdConfigured ? '已设置' : '输入密码'" autocomplete="new-password"><button type="button" class="l-eye" @click="showZtPwd = !showZtPwd"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="display:block;margin:auto"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.6"/></svg></button></div>
                  <button v-if="state.config.zentao.pwdConfigured" type="button" class="l-btn text-danger" @click="clearZtPwd">清除</button>
                </div></div>
              </div>
              <div class="l-inline-actions">
                <button type="button" class="l-btn sm" :disabled="ztTesting" @click="testZentao">{{ ztTesting ? '测试中…' : '测试禅道' }}</button>
                <span class="l-test-msg" :class="msgClass(ztTestResult)">{{ msgText(ztTestResult, ztTesting, '登录成功') }}</span>
              </div>
              <div class="l-row" style="margin-top:10px"><span class="l-label">工时参数</span><div class="l-ctl wrap">
                <span class="l-mini-label">上班</span><select :value="state.config.zentao.workStart" class="l-input w110" @change="state.config.zentao.workStart = $event.target.value"><option v-for="t in withCurrent(WORK_START_OPTIONS, state.config.zentao.workStart)" :key="t" :value="t">{{ t }}</option></select>
                <span class="l-mini-label">午休</span><select :value="state.config.zentao.lunchStart" class="l-input w110" @change="state.config.zentao.lunchStart = $event.target.value"><option v-for="t in withCurrent(LUNCH_START_OPTIONS, state.config.zentao.lunchStart)" :key="t" :value="t">{{ t }}</option></select>
                <span class="l-mini-label">至</span><select :value="state.config.zentao.lunchEnd" class="l-input w110" @change="state.config.zentao.lunchEnd = $event.target.value"><option v-for="t in withCurrent(LUNCH_END_OPTIONS, state.config.zentao.lunchEnd)" :key="t" :value="t">{{ t }}</option></select>
              </div></div>
              <div class="l-actions"><button type="button" class="l-btn primary" @click="saveConfig">保存填报配置</button></div>
            </div>

            <!-- Git 代码源 -->
            <div v-else-if="item.key === 'git'" class="l-form">
              <div class="l-ctl wrap" style="margin-bottom:10px">
                <input v-model="newRoot" class="l-input grow" placeholder="目录路径，回车添加" @keyup.enter="addRoot">
                <button type="button" class="l-btn" :disabled="pickingDir" @click="browseRoot">{{ pickingDir ? '选择中…' : '浏览' }}</button>
                <button type="button" class="l-btn primary-ghost" @click="addRoot">添加</button>
              </div>
              <div v-if="state.config.roots.length" class="l-roots">
                <span v-for="(r, i) in state.config.roots" :key="r" class="l-root-item"><span class="l-root-text" :title="r">{{ r }}</span><button type="button" :aria-label="'移除 ' + r" @click="removeRoot(i)">×</button></span>
              </div>
              <p v-else class="l-empty-inline">尚未添加根目录</p>
              <div class="l-subhead">发现仓库（{{ state.discoveredRepos.length }}）<span v-if="scanning" class="l-substate">{{ progressText }}</span><button type="button" class="l-btn sm push-right" :disabled="scanning || !state.config.roots.length" @click="doScan">{{ scanning ? '扫描中…' : '重新扫描' }}</button></div>
              <div class="l-table">
                <div v-if="state.discoveredRepos.length" class="l-tbody">
                  <div v-for="r in state.discoveredRepos" :key="r.path" class="l-tr" :title="(r.info?.remote || '') + ' ' + (r.info?.lastCommit || '')">
                    <div class="l-td-main"><strong>{{ r.shortName }}</strong><span>{{ r.path }}</span></div>
                    <span class="l-branch">{{ r.info?.branch || '—' }}</span>
                    <div class="l-td-act">
                      <span v-if="isRepoAdded(r.path)" class="l-added">已转换</span>
                      <button v-else type="button" class="l-btn sm" :disabled="isRepoConverting(r.path)" @click="convertRepoToProject(r)">{{ isRepoConverting(r.path) ? '添加中' : '转项目' }}</button>
                    </div>
                  </div>
                </div>
                <div v-else class="l-tempty">
                  <p>{{ state.config.roots.length ? '暂无活动源' : '还没有可展示的仓库' }}</p>
                  <button v-if="!state.config.roots.length" type="button" class="l-btn primary-ghost sm" @click="browseRoot">选择代码目录</button>
                </div>
              </div>
              <div class="l-fold">
                <button type="button" class="l-fold-head" @click="exOpen = !exOpen">扫描排除（{{ (state.config.excludes || []).length }} 项）<span>{{ exOpen ? '收起' : '展开' }}</span></button>
                <div v-if="exOpen" class="l-fold-body">
                  <div v-for="g in excludeGroups" :key="g.label" class="l-ex-group">
                    <span class="l-ex-label">{{ g.label }}</span>
                    <div class="l-ex-items"><label v-for="x in g.items" :key="x"><input type="checkbox" :value="x" v-model="state.config.excludes">{{ x }}</label></div>
                  </div>
                  <button type="button" class="l-btn sm" @click="saveConfig">保存排除</button>
                </div>
              </div>
            </div>

            <!-- 本人身份 -->
            <div v-else-if="item.key === 'identity'" class="l-form">
              <div class="l-ctl" style="margin-bottom:12px"><button type="button" class="l-btn primary-ghost" :disabled="readingLocalIdentity" @click="importLocalIdentity">{{ readingLocalIdentity ? '读取中…' : '读取本机 Git 身份' }}</button></div>
              <div class="l-id-list">
                <div v-for="(id, i) in state.config.identities" :key="i" class="l-id-row">
                  <strong>{{ id.name || '未命名' }}</strong><span>{{ id.email }}</span><button type="button" class="l-rm" aria-label="删除身份" @click="removeIdentity(i)">×</button>
                </div>
                <p v-if="!state.config.identities?.length" class="l-empty-inline">未添加身份</p>
              </div>
              <div class="l-ctl" style="margin-top:12px">
                <input v-model="newIdName" class="l-input w130" placeholder="姓名">
                <input v-model="newIdEmail" class="l-input grow" placeholder="邮箱" @keyup.enter="addIdentity">
                <button type="button" class="l-btn" @click="addIdentity">添加</button>
              </div>
            </div>

            <!-- 界面偏好 -->
            <div v-else-if="item.key === 'ui'" class="l-form">
              <div class="l-row"><span class="l-label">主题</span><div class="l-seg">
                <button type="button" :class="{ on: state.ui.theme === 'light' }" @click="changeTheme('light')">浅色</button>
                <button type="button" :class="{ on: state.ui.theme === 'dark' }" @click="changeTheme('dark')">黑色</button>
              </div></div>
              <p v-if="themeSaveError" class="l-err-text">{{ themeSaveError }} <button type="button" class="l-btn sm" @click="changeTheme(state.ui.theme)">重试</button></p>
              <div class="l-row"><span class="l-label">关闭窗口</span><div class="l-seg">
                <button v-for="o in CLOSE_OPTIONS" :key="o.value" type="button" :class="{ on: closeAction === o.value }" @click="saveCloseAction(o.value)">{{ o.label }}</button>
              </div></div>
              <div class="l-row"><span class="l-label">终端字体</span><div class="l-ctl wrap">
                <select class="l-input grow" style="min-width:170px" :value="fontSelectValue" @change="onFontSelectChange($event.target.value)">
                  <option v-for="f in FONT_OPTIONS" :key="f.value || 'default'" :value="f.value">{{ f.label }}</option>
                  <option value="__custom__">{{ isCustomFont ? currentFontFamily : '自定义' }}</option>
                </select>
                <div class="l-step"><button type="button" :disabled="terminalFontSize <= FONT_SIZE_MIN" @click="stepFont(-1)">−</button><span>{{ terminalFontSize }}</span><button type="button" :disabled="terminalFontSize >= FONT_SIZE_MAX" @click="stepFont(1)">＋</button></div>
                <button type="button" class="l-btn text-btn" :disabled="isDefaultFont" @click="resetFont">恢复默认</button>
              </div></div>
              <div v-if="customFontOpen" class="l-row"><span class="l-label">自定义</span><div class="l-ctl">
                <input :ref="setCustomFontEl" v-model="customFontDraft" class="l-input grow" maxlength="100" placeholder="已安装的字体名称" @keyup.enter="submitCustomFont">
                <button type="button" class="l-btn" @click="submitCustomFont">应用</button>
                <button type="button" class="l-btn text-btn" @click="closeFontCustom">取消</button>
              </div></div>
              <p v-if="fontInputError || fontSaveError" class="l-err-text">{{ fontInputError || fontSaveError }} <button v-if="fontSaveError" type="button" class="l-btn sm" @click="onFontSelectChange(currentFontFamily)">重试</button></p>
            </div>

            <!-- 版本与向导 -->
            <div v-else class="l-form">
              <div class="l-about-row">
                <img :src="APP_ICON_URI" alt="Personnel PLM" width="44" height="44" class="l-app-icon">
                <div><strong class="l-app-name">Personnel PLM</strong><span class="l-app-ver">v{{ appVersion }}</span></div>
              </div>
              <div class="l-actions"><button type="button" class="l-btn primary-ghost" @click="openWizard">打开配置向导</button></div>
            </div>
          </div>
        </section>
      </div>

      <!-- 右侧固定验证台 -->
      <aside ref="stageEl" class="l-stage">
        <div class="l-stage-head">
          <h2 class="l-stage-title">{{ stageTitle }}</h2>
          <span class="l-stage-badge" :class="stageBadge.cls"><i class="l-dot" :class="stageBadge.dot" />{{ stageBadge.text }}</span>
        </div>

        <template v-if="openKey === 'ai'">
          <div class="l-stage-card">
            <div class="l-mini-head"><span>温度采样分布</span><span class="l-mini-val">{{ Number(state.config.ai.temperature).toFixed(1) }}</span></div>
            <TempSampler :temp="Number(state.config.ai.temperature)" accent="#1D4ED8" />
            <div class="l-chip-row"><button v-for="t in [0, 0.3, 0.5, 0.7, 1]" :key="t" type="button" :class="{ on: Number(state.config.ai.temperature) === t }" @click="state.config.ai.temperature = t">{{ t.toFixed(1) }}</button></div>
          </div>
          <div class="l-stage-card reply-card">
            <div class="l-mini-head"><span>接口回包</span><span class="l-mini-val ellip">{{ shortHost(state.config.ai.baseUrl) }}</span></div>
            <div class="l-reply-lines"><div><span>接口地址</span><b class="ellip">{{ state.config.ai.baseUrl || '—' }}</b></div><div><span>当前模型</span><b class="ellip">{{ state.config.ai.model || '—' }}</b></div></div>
            <div class="l-reply-screen" :class="{ ok: testResult?.ok && !testing, err: testResult && !testResult.ok && !testing }">
              <span class="l-screen-tag">{{ testing ? '请求中' : (testResult ? (testResult.ok ? '模型已返回' : '连接失败') : '待测试') }}</span>
              <div class="l-reply-main" :class="{ ok: testResult?.ok && !testing, err: testResult && !testResult.ok && !testing }">{{ replyMainText }}</div>
            </div>
            <div class="l-scan-track" :class="{ running: testing }"><i /></div>
            <button type="button" class="l-btn primary full" :disabled="!canTest || testing" @click="testAi">{{ testing ? '正在请求模型…' : '测试当前模型连接' }}</button>
          </div>
        </template>

        <template v-else-if="openKey === 'fill'">
          <div class="l-stage-card">
            <div class="l-mini-head"><span>今日工时窗口</span></div>
            <WorkWindowBar accent="#1D4ED8" />
          </div>
          <div class="l-stage-card">
            <div class="plat-status"><strong>汉印工时</strong><span class="l-dot" :class="hpReadyOf(state.config.hanprint) ? 'ok' : ''" /><span class="plat-val">{{ state.config.hanprint.account || '未填工号' }}</span><button type="button" class="l-btn sm" :disabled="hpTesting" @click="testHanprint">测试</button></div>
            <p class="l-stage-msg" :class="msgClass(hpTestResult)">{{ msgText(hpTestResult, hpTesting, '登录成功') || (hpReadyOf(state.config.hanprint) ? '密码已保存' : '未配置完整') }}</p>
            <div class="l-sep" />
            <div class="plat-status"><strong>禅道账号</strong><span class="l-dot" :class="ztReadyOf(state.config.zentao) ? 'ok' : ''" /><span class="plat-val">{{ state.config.zentao.account || '未填账号' }}</span><button type="button" class="l-btn sm" :disabled="ztTesting" @click="testZentao">测试</button></div>
            <p class="l-stage-msg" :class="msgClass(ztTestResult)">{{ msgText(ztTestResult, ztTesting, '登录成功') || (ztReadyOf(state.config.zentao) ? '密码已保存' : '未配置完整') }}</p>
          </div>
        </template>

        <template v-else-if="openKey === 'git'">
          <div class="l-stage-card">
            <div class="l-mini-head"><span>活动源转化</span></div>
            <div class="l-big-stats">
              <div><strong>{{ state.discoveredRepos.length }}</strong><span>发现仓库</span></div>
              <div><strong>{{ addedRepoCount }}</strong><span>已转项目</span></div>
            </div>
            <div class="l-bar-track"><i :style="{ width: repoRatio + '%' }" /></div>
            <button type="button" class="l-btn full" style="margin-top:16px" :disabled="scanning || !state.config.roots.length" @click="doScan">{{ scanning ? '正在扫描…' : '重新扫描目录' }}</button>
          </div>
          <div class="l-stage-card grow-card">
            <div class="l-mini-head"><span>活动源列表</span><span v-if="scanning" class="l-mini-val">{{ progressText }}</span></div>
            <div class="l-feed">
              <div v-for="r in repoFeed" :key="r.path" class="l-feed-row"><span>{{ r.shortName }}</span><small>{{ r.info?.branch || '' }}</small></div>
              <p v-if="!state.discoveredRepos.length" class="l-empty-inline">暂无活动源</p>
            </div>
          </div>
        </template>

        <template v-else-if="openKey === 'identity'">
          <div class="l-stage-card">
            <div class="l-mini-head"><span>本人身份筛选</span></div>
            <div class="l-id-count"><strong>{{ state.config.identities?.length || 0 }}</strong><span>个身份参与「只看本人」</span></div>
            <div class="l-id-stack">
              <div v-for="(id, i) in state.config.identities" :key="i" class="l-id-card"><strong>{{ id.name || '未命名' }}</strong><code>{{ id.email }}</code></div>
            </div>
          </div>
        </template>

        <template v-else-if="openKey === 'ui'">
          <div class="l-stage-card">
            <div class="l-mini-head"><span>终端预览</span></div>
            <div class="l-term-preview">
              <div class="l-term-lines" :style="terminalPreviewStyle"><div class="l-tl">~/projects/app $ npm run build</div><div class="l-tl l-term-ok">✓ 构建完成 · Ready 0123456789</div></div>
            </div>
          </div>
          <div class="l-theme-duo">
            <button type="button" class="l-miniwin light" :class="{ on: state.ui.theme === 'light' }" @click="changeTheme('light')"><i class="mw-bar" /><span class="mw-body"><i class="mw-side" /><b class="mw-main" /></span><em>浅色</em></button>
            <button type="button" class="l-miniwin dark" :class="{ on: state.ui.theme === 'dark' }" @click="changeTheme('dark')"><i class="mw-bar" /><span class="mw-body"><i class="mw-side" /><b class="mw-main" /></span><em>黑色</em></button>
          </div>
        </template>

        <template v-else>
          <div class="l-stage-card about-stage">
            <img :src="APP_ICON_URI" alt="Personnel PLM" width="84" height="84" class="l-app-icon-lg">
            <h3>Personnel PLM</h3>
            <p class="l-ver-big">v{{ appVersion }}</p>
            <button type="button" class="l-btn primary" @click="openWizard">打开配置向导</button>
          </div>
        </template>
      </aside>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, ref, watch, useId } from 'vue'
import HanprintPasswordInput from '../HanprintPasswordInput.vue'
import TempSampler from './live/TempSampler.vue'
import WorkWindowBar from './live/WorkWindowBar.vue'
import { useSettingsCore } from './useSettingsCore'
import { APP_ICON_URI } from './appIconData'
import { FILL_MODES, FONT_OPTIONS, CLOSE_OPTIONS, WORK_START_OPTIONS, LUNCH_START_OPTIONS, LUNCH_END_OPTIONS, withCurrent, aiReadyOf, hpReadyOf, ztReadyOf } from './themeModel'

const core = useSettingsCore()
const {
  state, appVersion, setupStatus, excludeGroups,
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

const FONT_SIZE_MIN = 11
const FONT_SIZE_MAX = 22
const modelListId = `l-models-${useId()}`
const showAiKey = ref(false)
const showZtPwd = ref(false)
const exOpen = ref(false)
const openKey = ref('ai')
const stageEl = ref(null)
const listColEl = ref(null)

const items = [
  { key: 'ai', label: 'AI 服务' },
  { key: 'fill', label: '工时填报' },
  { key: 'git', label: 'Git 代码源' },
  { key: 'identity', label: '本人身份' },
  { key: 'ui', label: '界面偏好' },
  { key: 'about', label: '版本与向导' },
]

function navToKey(nav, focus) {
  if (nav === 'source') return focus === 'identity' ? 'identity' : 'git'
  if (nav === 'appearance') return focus === 'version' ? 'about' : 'ui'
  if (nav === 'fill') return 'fill'
  return 'ai'
}
watch(() => [core.activeNav.value, core.focusTarget.value, core.navTick.value], () => { openKey.value = navToKey(core.activeNav.value, core.focusTarget.value) }, { immediate: true })

const aiProfiles = computed(() => state.config.ai?.profiles || [])

function openKeySync(key) {
  if (key === 'ai') core.setNav('ai')
  else if (key === 'fill') core.setNav('fill')
  else if (key === 'git') core.setNav('source')
  else if (key === 'identity') core.setNav('source', 'identity')
  else if (key === 'ui') core.setNav('appearance')
  else core.setNav('appearance', 'version')
  openKey.value = key
  nextTick(() => {
    if (stageEl.value) stageEl.value.scrollTop = 0
    const c = listColEl.value
    const head = c?.querySelector('.l-acc.is-open .l-acc-head')
    if (c && head) {
      const top = head.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop - 8
      c.scrollTo({ top: Math.max(0, top), behavior: 'auto' })
    }
  })
}

function toggleItem(key) {
  if (openKey.value === key) {
    // 允许保持当前展开，不把首屏点成空白验证台；点其他项切换
    return
  }
  openKeySync(key)
}

watch(openKey, (k) => {
  if (k === 'ai') ensureModelsLoaded()
  if (k === 'git') activateSourceInfo()
  if (stageEl.value) stageEl.value.scrollTop = 0
})
onMounted(() => {
  if (openKey.value === 'ai') ensureModelsLoaded()
  if (openKey.value === 'git') activateSourceInfo()
})

function setCustomFontEl(el) { customFontInputEl.value = el }

const anyReentry = computed(() => !!(state.config.ai?.keyNeedsReentry || state.config.zentao?.pwdNeedsReentry || state.config.hanprint?.pwdNeedsReentry))
function jumpReentry() {
  if (state.config.ai?.keyNeedsReentry) openKeySync('ai')
  else openKeySync('fill')
}

function summaryOf(key) {
  const ai = state.config.ai || {}
  if (key === 'ai') return ai.model || '未配置模型'
  if (key === 'fill') {
    const hp = hpReadyOf(state.config.hanprint), zt = ztReadyOf(state.config.zentao)
    if (hp && zt) return '双平台已就绪'
    if (hp) return '汉印已就绪'
    if (zt) return '禅道已就绪'
    return '未配置'
  }
  if (key === 'git') return `${state.config.roots.length} 个目录，${state.discoveredRepos.length} 个仓库`
  if (key === 'identity') return `${state.config.identities?.length || 0} 个身份`
  if (key === 'ui') return `${state.ui.theme === 'dark' ? '黑色' : '浅色'}，字号 ${state.ui.terminalFontSize}`
  return `v${appVersion}`
}

function dotClass(key) {
  if (key === 'ai') return aiReadyOf(state.config.ai) ? 'ok' : (state.config.ai?.keyNeedsReentry ? 'warn' : '')
  if (key === 'fill') return (hpReadyOf(state.config.hanprint) || ztReadyOf(state.config.zentao)) ? 'ok' : ((state.config.hanprint?.pwdNeedsReentry || state.config.zentao?.pwdNeedsReentry) ? 'warn' : '')
  if (key === 'git') return state.config.roots.length ? 'ok' : ''
  if (key === 'identity') return state.config.identities?.length ? 'ok' : ''
  return 'ok'
}

const stageTitle = computed(() => ({ ai: 'AI 验证台', fill: '工时与登录验证', git: '扫描与转化状态', identity: '身份匹配预览', ui: '外观实时预览', about: '关于本机应用' })[openKey.value])

const stageBadge = computed(() => {
  if (openKey.value === 'ai') return aiReadyOf(state.config.ai) ? { cls: 'ok', dot: 'ok', text: '配置完整' } : { cls: '', dot: '', text: '未就绪' }
  if (openKey.value === 'fill') return setupStatus.value.items.find(i => i.id === 'fill')?.done ? { cls: 'ok', dot: 'ok', text: '可用' } : { cls: '', dot: '', text: '可选' }
  if (openKey.value === 'git') return state.config.roots.length ? { cls: 'ok', dot: 'ok', text: '已扫描' } : { cls: '', dot: '', text: '未添加目录' }
  return { cls: '', dot: '', text: '' }
})

const replyMainText = computed(() => {
  if (testing.value) return '…'
  if (testResult.value) return testResult.value.ok ? (testResult.value.reply || '成功') : (testResult.value.error || '连接失败')
  return state.config.ai.model || '未选择模型'
})

function shortHost(url) {
  const s = String(url || '').trim()
  if (!s) return '未填地址'
  return s.replace(/^https?:\/\//, '').split('/')[0]
}

const addedRepoCount = computed(() => state.discoveredRepos.filter((r) => isRepoAdded(r.path)).length)
const repoRatio = computed(() => state.discoveredRepos.length ? Math.round(addedRepoCount.value / state.discoveredRepos.length * 100) : 0)
const repoFeed = computed(() => state.discoveredRepos.slice(0, 12))

function msgText(res, busy, okText) {
  if (busy) return '正在验证…'
  if (!res) return ''
  return res.ok ? okText : (res.error || '连接失败')
}
function msgClass(res) {
  if (!res) return ''
  return res.ok ? 'is-ok' : 'is-err'
}
</script>

<style scoped>
.l-root { height: 100%; display: flex; flex-direction: column; background: #ffffff; color: #161a21; font-family: "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 14px; }
.l-root button, .l-root input, .l-root select { font-family: inherit; }
.l-reentry { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 12px 28px 0; padding: 10px 14px; background: #fffbeb; border-left: 3px solid #d97706; color: #78350f; font-size: 14px; }
.l-reentry button { height: 32px; padding: 0 12px; border: 1px solid #d97706; background: transparent; color: #78350f; border-radius: 6px; cursor: pointer; font-size: 13px; }
.l-body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(330px, 0.9fr); }

.l-list-col { overflow-y: auto; padding: 8px 28px 32px; border-right: 1px solid #e6e9ef; scrollbar-gutter: stable; }
.l-acc { border-bottom: 1px solid #e6e9ef; }
.l-acc-head { width: 100%; height: 52px; display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 0 4px; border: 0; background: transparent; cursor: pointer; text-align: left; }
.l-acc-head:hover .l-acc-name { color: #1d4ed8; }
.l-acc.is-open .l-acc-name { color: #1d4ed8; }
.l-acc-name { font-size: 15px; font-weight: 650; color: #161a21; flex-shrink: 0; }
.l-acc-right { display: flex; align-items: center; gap: 10px; min-width: 0; }
.l-acc-val { font-size: 13px; color: #4e5665; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 250px; }
.l-chev { color: #64748b; transition: transform .18s ease; flex-shrink: 0; }
.l-chev.open { transform: rotate(90deg); color: #1d4ed8; }
.l-acc-body { padding: 4px 0 16px; animation: lFade .16s ease-out; }
@keyframes lFade { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }

.l-dot { width: 8px; height: 8px; border-radius: 50%; background: #cbd5e1; display: inline-block; flex-shrink: 0; }
.l-dot.ok { background: #16a34a; } .l-dot.warn { background: #d97706; }
.l-form { display: flex; flex-direction: column; gap: 9px; }
.l-row { display: grid; grid-template-columns: 76px minmax(0, 1fr); align-items: center; gap: 12px; min-height: 34px; }
.l-label { font-size: 13px; color: #4e5665; white-space: nowrap; }
.l-ctl { display: flex; align-items: center; gap: 8px; min-width: 0; }
.l-ctl.wrap { flex-wrap: wrap; }
.l-ctl.tight { flex-wrap: nowrap; }
.grow { flex: 1; min-width: 0; }
.l-input { height: 34px; border: 1px solid #cfd5df; border-radius: 8px; background: #fff; padding: 0 11px; font-size: 14px; color: #161a21; outline: none; min-width: 0; }
.l-input:focus { border-color: #1d4ed8; box-shadow: 0 0 0 3px rgba(29, 78, 216, .12); }
select.l-input { width: auto; max-width: 100%; }
.l-ctl > input.l-input:not(.w110):not(.w130), .l-ctl > select.l-input:not(.w110) { flex: 1; width: 100%; }
.l-input::placeholder { color: #6b7280; }
.l-input.w110 { width: 110px; flex: 0 0 auto; }
.l-input.w130 { width: 128px; flex: 0 0 auto; }
.l-mini-label { font-size: 13px; color: #4e5665; }
.l-btn { height: 34px; font-size: 13.5px; padding: 0 14px; border: 1px solid #cfd5df; border-radius: 8px; background: #fff; color: #1f2937; font-size: 14px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; flex-shrink: 0; }
.l-btn:hover:not(:disabled) { border-color: #1d4ed8; color: #1d4ed8; background: #f8faff; }
.l-btn:disabled { opacity: .5; cursor: not-allowed; }
.l-btn.primary { background: #1d4ed8; border-color: #1d4ed8; color: #fff; font-weight: 600; }
.l-btn.primary:hover:not(:disabled) { background: #1e40af; color: #fff; }
.l-btn.primary-ghost { border-color: #1d4ed8; color: #1d4ed8; background: #f5f8ff; }
.l-btn.sm { height: 32px; font-size: 13px; padding: 0 10px; }
.l-btn.text-btn, .l-btn.text-danger { border-color: transparent; background: transparent; padding: 0 6px; }
.l-btn.text-danger { color: #b91c1c; }
.l-btn.text-danger:hover:not(:disabled) { background: #fef2f2; color: #991b1b; }
.l-btn.full { width: 100%; height: 42px; }
.l-pwd { position: relative; display: flex; align-items: center; }
.l-pwd input { width: 100%; flex: 1; padding-right: 36px; }
.l-eye { position: absolute; right: 4px; width: 32px; height: 30px; border: 0; background: transparent; color: #4e5665; font-size: 13px; cursor: pointer; border-radius: 5px; }
.l-eye:hover { color: #1d4ed8; background: #eff6ff; }
.hp-input { flex: 1; min-width: 0; }
.hp-input :deep(.el-input__wrapper) { height: 34px; border-radius: 8px; box-shadow: 0 0 0 1px #cfd5df inset; background: #fff; }
.hp-input :deep(.el-input__inner) { font-size: 14px; color: #161a21; }
.l-range { accent-color: #1d4ed8; height: 28px; }
.l-num { font-size: 14px; font-weight: 600; min-width: 30px; text-align: right; font-variant-numeric: tabular-nums; }
.l-actions { display: flex; align-items: center; gap: 10px; padding-top: 10px; margin-top: 4px; border-top: 1px solid #eef0f4; }
.l-seg { display: inline-flex; background: #f1f3f6; border-radius: 9px; padding: 3px; gap: 2px; }
.l-seg button { height: 32px; padding: 0 14px; border: 0; border-radius: 7px; background: transparent; color: #4e5665; font-size: 13.5px; cursor: pointer; }
.l-seg button.on { background: #fff; color: #1d4ed8; font-weight: 600; box-shadow: 0 1px 3px rgba(15, 23, 42, .1); }

.l-subhead { display: flex; align-items: center; gap: 10px; font-size: 14px; font-weight: 650; margin-top: 8px; color: #161a21; }
.l-substate { font-size: 12.5px; font-weight: 400; color: #4e5665; }
.l-push-right, .push-right { margin-left: auto; }
.l-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 12px; }
.l-field { display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; color: #4e5665; min-width: 0; }
.l-field .l-input { width: 100%; }
.l-inline-actions { display: flex; align-items: center; gap: 10px; min-height: 30px; }
.l-test-msg { font-size: 13px; color: #4e5665; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.is-ok { color: #15803d; } .is-err, .l-err-text { color: #b91c1c; }
.l-err-text { font-size: 13px; margin: 0; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

.l-roots { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.l-root-item { display: inline-flex; align-items: center; max-width: 100%; background: #f4f6f9; border-radius: 6px; padding-left: 10px; font-size: 12.5px; color: #1f2937; font-family: Consolas, monospace; }
.l-root-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 230px; }
.l-root-item button { width: 26px; height: 28px; border: 0; background: transparent; color: #64748b; cursor: pointer; font-size: 14px; }
.l-root-item button:hover { color: #b91c1c; }
.l-empty-inline { margin: 4px 0; font-size: 13px; color: #4e5665; }
.l-table { border: 1px solid #e6e9ef; border-radius: 8px; overflow: hidden; }
.l-tbody { max-height: 270px; overflow-y: auto; }
.l-tr { display: grid; grid-template-columns: minmax(0, 1fr) 76px 78px; align-items: center; gap: 10px; min-height: 52px; padding: 6px 12px; border-top: 1px solid #f0f2f5; }
.l-tr:first-child { border-top: 0; }
.l-td-main { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.l-td-main strong { font-size: 13.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.l-td-main span { font-size: 12px; color: #4e5665; font-family: Consolas, monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.l-branch { font-size: 12.5px; color: #334155; font-family: Consolas, monospace; overflow: hidden; text-overflow: ellipsis; }
.l-td-act { display: flex; justify-content: flex-end; }
.l-added { font-size: 12.5px; color: #15803d; }
.l-tempty { padding: 20px 14px; text-align: center; color: #4e5665; font-size: 13.5px; }
.l-tempty p { margin: 0 0 10px; }
.l-fold { margin-top: 4px; }
.l-fold-head { width: 100%; height: 38px; display: flex; align-items: center; justify-content: space-between; border: 0; background: transparent; color: #334155; font-size: 13px; cursor: pointer; padding: 0 2px; }
.l-fold-head span { color: #1d4ed8; font-size: 12.5px; }
.l-fold-body { padding: 8px 0 4px; display: flex; flex-direction: column; gap: 8px; }
.l-ex-group { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 8px; font-size: 12.5px; }
.l-ex-label { color: #4e5665; }
.l-ex-items { display: flex; flex-wrap: wrap; gap: 6px 12px; }
.l-ex-items label { display: inline-flex; align-items: center; gap: 4px; color: #1f2937; font-family: Consolas, monospace; font-size: 12.5px; }
.l-ex-items input { accent-color: #1d4ed8; }
.l-id-list { display: flex; flex-direction: column; gap: 4px; }
.l-id-row { display: flex; align-items: center; gap: 12px; min-height: 40px; padding: 4px 6px; border-bottom: 1px solid #f1f3f6; }
.l-id-row strong { font-size: 14px; min-width: 90px; }
.l-id-row span { flex: 1; font-size: 13px; color: #4e5665; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.l-rm { width: 28px; height: 28px; border: 0; background: transparent; color: #64748b; cursor: pointer; font-size: 16px; border-radius: 5px; }
.l-rm:hover { color: #b91c1c; background: #fef2f2; }
.l-step { display: inline-flex; align-items: center; height: 38px; border: 1px solid #cfd5df; border-radius: 8px; overflow: hidden; }
.l-step button { width: 34px; height: 100%; border: 0; background: #fff; font-size: 15px; cursor: pointer; }
.l-step button:disabled { color: #94a3b8; cursor: default; }
.l-step span { width: 34px; text-align: center; font-size: 14px; }
.l-about-row { display: flex; align-items: center; gap: 12px; }
.l-app-icon { border-radius: 10px; }
.l-app-name { display: block; font-size: 15px; }
.l-app-ver { display: block; font-size: 13px; color: #4e5665; margin-top: 2px; }

.l-stage { background: #f4f5f7; padding: 22px 24px; overflow-y: auto; display: flex; flex-direction: column; gap: 16px; }
.l-stage-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 32px; }
.l-stage-title { margin: 0; font-size: 18px; font-weight: 700; color: #161a21; }
.l-stage-badge { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: #4e5665; }
.l-stage-badge.ok { color: #15803d; }
.l-stage-card { background: #ffffff; border: 1px solid #e6e9ef; border-radius: 12px; padding: 16px 18px; }
.l-stage-card.grow-card { flex: 1; min-height: 160px; display: flex; flex-direction: column; }
.l-mini-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-size: 13px; font-weight: 600; color: #334155; margin-bottom: 10px; }
.l-mini-val { font-weight: 400; color: #4e5665; font-variant-numeric: tabular-nums; }
.l-mini-val.ellip { max-width: 58%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.l-chip-row { display: flex; gap: 6px; margin-top: 10px; }
.l-chip-row button { flex: 1; height: 30px; border: 1px solid #dbe1ea; background: #fff; border-radius: 6px; color: #334155; font-size: 12.5px; cursor: pointer; }
.l-chip-row button.on { border-color: #1d4ed8; color: #1d4ed8; background: #eef4ff; font-weight: 600; }
.l-reply-main { font-size: 28px; font-weight: 700; color: #1e293b; line-height: 1.3; min-height: 42px; margin: 6px 0 12px; word-break: break-all; }
.reply-card { flex: 1; display: flex; flex-direction: column; }
.reply-card .l-btn.full { margin-top: 0; }
.l-reply-screen { flex: 1; min-height: 124px; background: #f8faff; border: 1px solid #e3ecff; border-radius: 10px; padding: 14px 16px; display: flex; flex-direction: column; justify-content: center; gap: 8px; margin-bottom: 12px; }
.l-screen-tag { font-size: 12px; color: #4e5665; align-self: flex-start; background: #e9f0ff; border-radius: 4px; padding: 2px 8px; }
.l-reply-screen.ok .l-screen-tag { color: #15803d; background: #dcfce7; }
.l-reply-screen.err .l-screen-tag { color: #b91c1c; background: #fee2e2; }
.reply-card .l-reply-main { margin: 0; min-height: 36px; }
.l-reply-lines { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
.l-reply-lines div { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12.5px; color: #4e5665; }
.l-reply-lines b { font-weight: 500; color: #1f2937; max-width: 76%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: Consolas, monospace; }
.ellip { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.l-reply-main.ok { color: #15803d; } .l-reply-main.err { font-size: 16px; color: #b91c1c; line-height: 1.5; }
.l-scan-track { height: 3px; background: #edf0f5; border-radius: 2px; overflow: hidden; margin-bottom: 14px; }
.l-scan-track i { display: block; width: 0; height: 100%; background: #1d4ed8; }
.l-scan-track.running i { width: 45%; animation: lScan 1.1s ease-in-out infinite; }
@keyframes lScan { 0% { transform: translateX(-100%); } 100% { transform: translateX(240%); } }
.l-plat, .plat-status { display: flex; align-items: center; gap: 9px; }
.plat-status strong { font-size: 14px; min-width: 64px; }
.plat-val { flex: 1; font-size: 13px; color: #4e5665; }
.l-sep { height: 1px; background: #eef0f4; margin: 12px 0; }
.l-stage-msg { margin: 6px 0 0; font-size: 12.5px; color: #4e5665; }
.l-stage-msg.is-ok { color: #15803d; } .l-stage-msg.is-err { color: #b91c1c; }
.l-big-stats { display: flex; gap: 44px; }
.l-big-stats div { display: flex; flex-direction: column; gap: 4px; }
.l-big-stats strong { font-size: 34px; font-weight: 700; color: #1d4ed8; line-height: 1.1; }
.l-big-stats span { font-size: 12.5px; color: #4e5665; }
.l-bar-track { height: 8px; background: #edf0f5; border-radius: 4px; overflow: hidden; margin-top: 14px; }
.l-bar-track i { display: block; height: 100%; background: #1d4ed8; border-radius: 4px; transition: width .3s ease; }
.l-feed { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
.l-feed-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 0; border-bottom: 1px solid #f1f3f6; font-size: 13px; }
.l-feed-row span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.l-feed-row small { font-size: 12px; color: #4e5665; font-family: Consolas, monospace; flex-shrink: 0; }
.l-id-count { display: flex; align-items: baseline; gap: 10px; margin-bottom: 14px; }
.l-id-count strong { font-size: 38px; color: #1d4ed8; line-height: 1; }
.l-id-count span { font-size: 13px; color: #4e5665; }
.l-id-stack { display: flex; flex-direction: column; gap: 10px; }
.l-id-card { background: #f8faff; border-left: 3px solid #1d4ed8; border-radius: 0 8px 8px 0; padding: 10px 14px; display: flex; flex-direction: column; gap: 4px; }
.l-id-card strong { font-size: 14px; }
.l-id-card code { font-size: 12.5px; color: #4e5665; font-family: Consolas, monospace; }
.l-term-preview { background: #171a21; color: #e5e7eb; border-radius: 8px; padding: 14px; overflow: hidden; }
.l-term-lines { line-height: 1.7; overflow: hidden; }
.l-tl { font-family: inherit; font-size: inherit; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.l-term-ok { color: #86efac; }
.l-theme-duo { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.l-miniwin { background: #fff; border: 1px solid #dbe1ea; border-radius: 12px; padding: 10px; cursor: pointer; display: flex; flex-direction: column; gap: 8px; }
.l-miniwin.on { border-color: #1d4ed8; box-shadow: 0 0 0 2px rgba(29, 78, 216, .15); }
.l-miniwin em { font-style: normal; font-size: 13px; font-weight: 600; color: #334155; text-align: left; }
.l-miniwin.dark em { color: #161a21; }
.mw-bar { display: block; flex-shrink: 0; height: 12px; border-radius: 3px; background: #e2e8f0; }
.mw-body { display: flex; height: 76px; gap: 5px; }
.mw-side { width: 24%; border-radius: 3px; background: #f1f5f9; }
.mw-main { flex: 1; border-radius: 3px; background: #f8fafc; border: 1px solid #e2e8f0; }
.l-miniwin.dark { background: #1e222b; border-color: #2d3340; }
.l-miniwin.dark .mw-bar { background: #2d3340; }
.l-miniwin.dark .mw-side { background: #181b22; }
.l-miniwin.dark .mw-main { background: #242934; border-color: #2d3340; }
.l-miniwin.dark em { color: #e5e7eb; }
.about-stage { text-align: center; padding: 28px 20px; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.l-app-icon-lg { border-radius: 20px; }
.about-stage h3 { margin: 4px 0 0; font-size: 18px; }
.l-ver-big { margin: 0 0 10px; font-size: 24px; font-weight: 700; color: #1d4ed8; }

@media (max-width: 1180px) {
  .l-body { grid-template-columns: minmax(0, 1.15fr) minmax(290px, .85fr); }
  .l-acc-val { max-width: 160px; }
  .l-list-col { padding: 8px 20px 40px; }
  .l-stage { padding: 18px 16px; }
}
@media (max-width: 820px) {
  .l-root { overflow-y: auto; height: auto; min-height: 100%; }
  .l-body { display: flex; flex-direction: column; }
  .l-list-col { border-right: 0; overflow: visible; }
  .l-stage { overflow: visible; }
  .l-acc-val { max-width: 130px; }
  .l-row { grid-template-columns: 1fr; gap: 5px; }
  .l-grid2 { grid-template-columns: 1fr; }
  .l-ex-group { grid-template-columns: 1fr; }
}
@media (prefers-reduced-motion: reduce) {
  .l-acc-body, .l-chev, .l-scan-track.running i { animation: none !important; transition: none !important; }
}
</style>
