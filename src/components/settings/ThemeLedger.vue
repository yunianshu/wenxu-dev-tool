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
              <div class="l-row l-theme-row"><span class="l-label">主题</span><div class="l-theme-picks">
                <button v-for="t in [{ v: 'light', name: '浅色' }, { v: 'dark', name: '黑色' }]" :key="t.v" type="button" class="l-tpick" :class="{ on: state.ui.theme === t.v }" @click="changeTheme(t.v)">
                  <span class="tp-thumb" :class="t.v"><i class="tp-bar" /><span class="tp-bd"><i class="tp-side" /><b class="tp-main" /></span></span>
                  <span class="tp-name">{{ t.name }}</span>
                  <svg class="tp-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" :style="{ visibility: state.ui.theme === t.v ? 'visible' : 'hidden' }"><path d="M5 12l4 4L19 6"/></svg>
                </button>
              </div></div>
              <p v-if="themeSaveError" class="l-err-text">{{ themeSaveError }} <button type="button" class="l-btn sm" @click="changeTheme(state.ui.theme)">重试</button></p>
              <div class="l-row l-close-row"><span class="l-label">关闭窗口</span><div class="l-choice-row">
                <button v-for="o in CLOSE_OPTIONS" :key="o.value" type="button" class="l-choice-btn" :class="{ on: closeAction === o.value }" @click="saveCloseAction(o.value)">
                  <svg v-if="o.value === 'ask'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M9.6 9.2a2.5 2.5 0 0 1 4.8.7c0 1.7-2.4 1.9-2.4 3.4M12 16.8h.01"/></svg>
                  <svg v-else-if="o.value === 'minimize'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 7.5v5M9.8 10.5L12 12.7l2.2-2.2M5 20h14"/></svg>
                  <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M9 4H5.5A1.5 1.5 0 0 0 4 5.5v13A1.5 1.5 0 0 0 5.5 20H9M15.5 8l4 4-4 4M8 12h11.5"/></svg>
                  <span>{{ o.label }}</span>
                </button>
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
            <TempSampler :temp="Number(state.config.ai.temperature)" />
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
            <WorkWindowBar />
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
import { FILL_MODES, FONT_OPTIONS, CLOSE_OPTIONS, WORK_START_OPTIONS, LUNCH_START_OPTIONS, LUNCH_END_OPTIONS, withCurrent, aiReadyOf, hpReadyOf, ztReadyOf } from './settingsModel'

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

<style scoped src="./ledger.css"></style>
