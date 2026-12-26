/** 桌面 v2 视觉验收：运行真实 Vue 页面，IPC 使用明确的隔离数据，不连接业务平台。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const ROOT = path.resolve(__dirname, '..')
const OUTPUT = process.env.PLM_UI_OUTPUT || path.join(ROOT, 'output', 'desktop-v2-review')

function playwright() {
  if (process.env.PLAYWRIGHT_MODULE) return require(process.env.PLAYWRIGHT_MODULE)
  try { return require('playwright-core') } catch { /* 可复用本机 CLI 的依赖，无需修改产品依赖 */ }
  const cache = path.join(process.env.LOCALAPPDATA || '', 'npm-cache', '_npx')
  for (const entry of fs.existsSync(cache) ? fs.readdirSync(cache) : []) {
    const file = path.join(cache, entry, 'node_modules', 'playwright-core')
    if (fs.existsSync(file)) return require(file)
  }
  throw new Error('请安装 Playwright CLI，或设置 PLAYWRIGHT_MODULE 指向 playwright-core')
}

function installFixture({ projects, reports, deployments, knowledgeRecords }) {
  const events = new Map()
  window.__uiEmitDeployDone = async event => Promise.all([...(events.get('onDeployDone') || [])].map(fn => fn(event)))
  const eventNames = new Set(['onWinFullscreen', 'onWinMaximized', 'onWinAskClose', 'onHarnessUpdate', 'onScanProgress', 'onScanRepoFound', 'onScanDone', 'onCollectProgress', 'onDeployStatus', 'onDeployLog', 'onDeployStage', 'onDeployProgress', 'onDeployDone', 'onDeployHistoryUpdated', 'onHarnessStatus', 'onTerminalData', 'onTerminalCwd', 'onTerminalExit', 'onTerminalClosed', 'onAiDelta'])
  const knowledgeKey = 'desktop-ui-test-knowledge'
  if (!localStorage.getItem(knowledgeKey)) localStorage.setItem(knowledgeKey, JSON.stringify(knowledgeRecords))
  const readKnowledge = () => JSON.parse(localStorage.getItem(knowledgeKey))
  const writeKnowledge = records => localStorage.setItem(knowledgeKey, JSON.stringify(records))
  const copy = value => structuredClone(value)
  window.__uiAiRequests = []
  const saveKnowledge = payload => {
    if (window.__failKnowledgeSave) return { ok: false, error: '隔离写入失败' }
    const records = readKnowledge()
    const index = records.findIndex(row => row.id === payload.id)
    const previous = index < 0 ? null : records[index]
    if (previous && payload.revision !== previous.revision) return { ok: false, error: '记录版本冲突' }
    const now = Date.now()
    const record = { title: '未命名记录', body: '', type: 'idea', status: 'inbox', projectId: '', projectName: '', tags: [], sourceIds: [], deletedAt: null, ...copy(payload), id: previous?.id || 'ui-record-' + now + '-' + records.length, revision: (previous?.revision || 0) + 1, createdAt: previous?.createdAt || now, updatedAt: now }
    if (index < 0) records.unshift(record)
    else records[index] = record
    writeKnowledge(records)
    return { ok: true, record: copy(record) }
  }
  const lifecycleKnowledge = (id, revision, restore) => {
    const record = readKnowledge().find(row => row.id === id)
    if (!record) return { ok: false, error: '记录不存在' }
    return saveKnowledge({ ...record, revision, deletedAt: restore ? null : Date.now() })
  }
  const prefs = () => JSON.parse(localStorage.getItem('ui-test-prefs') || '{"theme":"light","sidebarCollapsed":false,"terminalFontSize":13,"terminalFontFamily":""}')
  const repos = projects.filter(p => p.localPath).map(p => p.localPath)
  const terminalSessions = new Map()
  window.__uiCalls = []
  window.__uiUnknown = []
  const config = {
    roots: ['D:/Projects'], excludes: ['node_modules', '.git'], identities: [{ name: '开发者', email: 'developer@example.invalid' }],
    ai: { baseUrl: 'https://ai.example.invalid/v1', model: 'team-model', keyConfigured: true, keyMasked: '已配置', temperature: 0.7 },
    zentao: { baseUrl: 'https://zentao.example.invalid', account: 'developer', pwdConfigured: true, workStart: '08:30', lunchStart: '12:00', lunchEnd: '13:00' },
    hanprint: { baseUrl: 'https://work.example.invalid', account: 'developer', pwdConfigured: true },
    harness: { port: 3080, autoStart: false, fullscreen: false }, closeAction: 'ask',
  }
  const skills = ['daily-report', 'git-commit', 'project-diagrams', 'project-packager', 'repo-cleanup', 'sample-linked-skill'].map((name, index) => ({ name, description: ['按 Git 提交生成工作日报', '检查差异并生成规范提交', '依据仓库维护技术图表', '构建与校验发布产物', '清理证据明确的可再生文件', '链接目标不可用'][index], enabled: index < 3, hasSkillMd: index !== 5, linkBroken: index === 5, linkTarget: index === 5 ? 'D:/missing-skill' : '', dir: 'D:/skills/' + name }))
  const platforms = ['Claude Code', 'Codex', 'Kimi CLI', 'ZCode'].map((name, index) => ({ id: ['claude', 'codex', 'kimi', 'zcode'][index], name, installed: true, dir: 'D:/extensions/' + name, pluginsSupported: index !== 2, pluginNote: '该平台暂不支持插件', skills: structuredClone(skills), plugins: [{ id: 'workspace', name: 'Workspace tools', enabled: true, version: '1.0.0', installPath: 'D:/plugins/workspace' }] }))
  const manualTasks = ['项目例会', '资料整理', '需求评审', '流程优化', '客户沟通'].map((taskName, index) => ({
    taskKey: 't' + index, taskId: String(index + 10), taskName, typeName: '日常', projectName: index < 2 ? '团队事务' : '项目协作',
  }))
  const api = {
    knowledgeList: () => ({ ok: true, records: readKnowledge(), directory: 'D:/isolated-ui-fixture/knowledge', warnings: [] }),
    knowledgeSave: saveKnowledge,
    knowledgeTrash: (id, revision) => lifecycleKnowledge(id, revision, false),
    knowledgeRestore: (id, revision) => lifecycleKnowledge(id, revision, true),
    knowledgeDelete: (id, revision, contentHash) => {
      const records = readKnowledge()
      const record = records.find(row => row.id === id)
      if (!record?.deletedAt || record.revision !== revision || record.contentHash !== contentHash) return { ok: false, error: '记录状态或版本已改变' }
      writeKnowledge(records.filter(row => row.id !== id))
      return { ok: true, id }
    },
    knowledgeImport: payload => saveKnowledge({ title: payload.fileName.replace(/\.(md|markdown)$/i, ''), body: payload.content, type: 'idea', status: 'inbox' }),
    knowledgeExport: id => { const record = readKnowledge().find(row => row.id === id); return record ? { ok: true, fileName: record.title + '.md', content: '# ' + record.title + '\n\n' + record.body } : { ok: false, error: '记录不存在' } },
    aiChat: async (messages, options) => {
      window.__uiAiRequests.push(copy({ messages, options }))
      if (window.__uiPauseAnalysis) await new Promise(resolve => { window.__uiContinueAnalysis = resolve })
      const failure = window.__uiAnalysisFailures?.shift()
      if (failure === 'service') return { ok: false, error: '隔离模型暂时不可用' }
      if (failure === 'length') return { ok: true, text: '{"modules":[', finishReason: 'length' }
      const reply = JSON.stringify({
        modules: [{
          title: '共用表单校验', summary: '抽取字段校验规则，保留每个项目独立的表单布局。',
          decisionBasis: '两个项目的提交都提到复用表单校验规则，适合先抽取字段校验。',
          nextStep: '从两个表单各挑一个必填项抽出校验函数。', validation: '两个表单用同一组输入产生一致提示。',
          sources: ['P1', 'P2'], evidence: { P1: '复用表单校验规则', P2: '复用表单校验规则' },
        }],
        directions: [{
          title: '用原型验证表单提示', summary: '把用户想法转化为两个表单的对照实验。',
          decisionBasis: '所选想法关注相同的错误提示，用原型可以先验证提示是否易懂。',
          nextStep: '准备一组合法和非法的输入样例。', validation: '逐项核对错误提示能否定位字段。',
          sources: ['P1', 'P2', 'R1'],
        }, {
          title: '核对复盘中的提交', summary: '复核上一次提交对应的实际结果。',
          nextStep: '按提交号找回测试记录。', validation: '能回读对应结果。', sources: ['R2'],
        }], note: '',
      })
      return { ok: true, text: '整理结果如下。\n```json\n' + reply + '\n```', finishReason: 'stop' }
    },
    recentCommits: (paths, limit) => paths.map(repo => ({ repo, commits: Array.from({ length: Math.min(12, limit) }, (_, i) => ({
      hash: 'a' + String(i).padStart(9, '0'), date: new Date(Date.UTC(2026, 9, 20 - i)).toISOString(), subject: i === 0 ? '复用表单校验规则' : '提交样例第' + (i + 1) + '条',
      authorName: '隔离作者', authorEmail: 'committer@example.invalid',
    })) })),
    projectsList: async () => {
      if (window.__pauseProjects) await new Promise(resolve => { window.__resumeProjects = resolve })
      return copy(projects)
    },
    deployProjectsSave: payload => {
      const index = projects.findIndex(project => project.id === payload.id)
      if (index < 0) return { ok: false, error: '隔离项目不存在' }
      projects[index] = copy(payload)
      return { ok: true, id: payload.id }
    },
    deployRollback: () => ({ ok: false, record: { status: 'failed', message: '隔离回滚健康检查失败，已恢复原服务' } }),
    configLoad: () => config, configSave: value => Object.assign(config, value),
    uiPrefsLoad: prefs,
    uiPrefsSave: value => {
      if (window.__failPrefsSave) return { ok: false }
      localStorage.setItem('ui-test-prefs', JSON.stringify(value))
      return { ok: true, prefs: value }
    },
    getIdentity: () => config.identities[0], winIsFullScreen: () => false, winIsMaximized: () => false,
    appUiReady: () => {}, harnessUpdateStatus: () => ({}), reposSnapshot: () => repos, warmup: () => repos,
    collectCommits: () => projects.slice(0, 3).flatMap((p, index) => Array.from({ length: 4 - index }, (_, n) => ({ hash: `b${index}d${n}9ea`, subject: ['优化项目工作区布局', '完善界面主题与交互状态', '修复报告范围显示', '更新开发文档'][n], message: '改进桌面工作区', author: '开发者', email: 'developer@example.invalid', date: new Date().toISOString(), repo: p.localPath, shortName: p.name }))),
    listHistory: () => reports, readHistory: id => ({ ...reports.find(row => row.id === id), content: '# 活动报告\n\n完成项目列表、主题和桌面工作区的调整。' }),
    deployHistoryList: projectId => {
      if (window.__overviewFailHistory) throw new Error('隔离读取失败')
      return projectId ? deployments.filter(row => row.projectId === projectId) : deployments
    },
    deployHistoryClear: (projectId, targetId) => {
      if (projectId !== 'project-0' || targetId !== 'test') throw new Error('清空范围错误')
      deployments = deployments.filter(row => row.projectId !== projectId || (row.targetId && row.targetId !== targetId))
    },
    deployServersList: () => [{ id: 'server-test', name: '测试服务器', host: '192.0.2.10', port: 22, username: 'deploy', authType: 'password', secretConfigured: true, projects: projects.slice(0, 1).map(({ id, name }) => ({ id, name })) }],
    deployDetectVersion: () => ({ version: '1.4.98', source: 'package.json' }), deployReleases: () => ({ ok: true, current: '1.4.97', releases: ['1.4.97', '1.4.96'] }),
    debugStatus: () => ({ hasStartBat: true, running: false }), fillBindings: () => ({ [projects[0].id]: { taskId: 1042, taskName: '工作区界面优化' } }),
    fillLog: scope => ({ ok: true, entries: scope?.projectId ? [{
      at: '2026-10-19 17:26:01.123', date: '2026-10-19', workWindow: { startTime: '09:00', endTime: '17:00' },
      projects: [{ projectId: 'project-0', taskId: 1042, hours: 2.5, verified: true }, { projectId: 'project-1', taskId: 1043, hours: 4.5 }],
    }] : [] }),
    fillFirstCard: date => ({ ok: true, date, firstCard: '08:31', startTime: '08:30' }),
    leaveRecords: () => ({ ok: true, records: [] }),
    leaveRestore: () => ({ ok: true }),
    navigationLoad: () => ({ ranked: [], folders: [], columns: [], browsers: [], layout: {}, topSites: {} }),
    fillSubmit: payload => {
      if (!payload.dryRun) throw new Error('界面验收只允许预览')
      const json = payload.hp.allocations.map(({ taskKey, percent }) => {
        const task = manualTasks.find(row => row.taskKey === taskKey)
        return { TaskName: task.taskName, ProjectName: task.projectName, Percent: percent }
      })
      return { ok: true, results: [], hp: { json } }
    },
    fillPlan: payload => {
      if (payload.manual) return { ok: true, manual: true, date: payload.date, hpScope: 'developer', hpTaskOptions: manualTasks, hpExisting: [] }
      const selectedIds = payload.selectedIds || [projects[0].id, projects[1].id]
      const dayProjects = projects.slice(0, 3).map((project, index) => ({ projectId: project.id, projectName: project.name, selected: selectedIds.includes(project.id), taskId: index < 2 ? 1042 + index : null, taskName: ['工作区界面优化', '文档规范更新'][index] || '', commitCount: 4 - index, hours: index === 0 ? 5 : 3, work: '完成工作区布局、主题与交互状态调整。\n保留现有业务流程，验证窗口适配。' }))
      const planned = dayProjects.filter(project => project.selected)
      const { lunchStart, lunchEnd } = config.zentao
      return { ok: true, date: payload.date, workConfig: { lunchStart, lunchEnd }, rangeStart: payload.startTime || '08:30', rangeEnd: payload.endTime || '17:30', crossDay: false, commitCount: 9, selectedIds, dayProjects, planned, tasks: planned.filter(project => project.taskId).map(project => ({ taskId: project.taskId, taskName: project.taskName, consumed: project.hours, taskLeft: 12, left: 12 - project.hours, rows: [] })), hpItems: [{ ProjectName: '桌面工具', TaskName: '开发与验证', Percent: 100, TaskId: 1 }], hpExisting: [], ztTasks: [{ id: 1042, name: '工作区界面优化', status: 'doing', project: '项目工作台', left: 12 }], unmatched: planned.filter(project => !project.taskId) }
    },
    repoInfo: repo => ({ branch: 'main', remote: 'https://example.invalid/team/' + repo.split('/').pop(), lastCommit: '完善项目工作区' }),
    extensionsList: () => ({ platforms }), extensionsReadSkill: (id, name) => ({ ok: true, hasSkillMd: true, content: '# ' + name + '\n\n这是用于隔离界面验证的本地技能内容。' }),
    harnessStatus: () => ({ status: 'stopped', installed: false }),
    terminalShellOptions: () => ({ options: [{ id: 'windows-powershell', label: 'Windows PowerShell 5.1' }, { id: 'cmd', label: 'cmd' }] }),
    terminalLayoutGet: () => ({ layout: JSON.parse(localStorage.getItem('ui-test-terminal-layout') || 'null') || {
      gridMode: 'auto', columnWidths: [0.5, 0.5], rowHeights: [0.5, 0.5],
      panes: projects.slice(0, 2).map((p, index) => ({ paneId: 'test-pane-' + index, projectId: p.id, shellId: 'windows-powershell' })),
    } }),
    terminalLayoutSave: layout => { localStorage.setItem('ui-test-terminal-layout', JSON.stringify(layout)); return { ok: true } },
    terminalClose: id => window.__failTerminalClose ? { ok: false } : { ok: true, closed: terminalSessions.delete(id) },
    terminalList: () => window.__overviewFailTerminal ? { ok: false, error: '隔离终端读取失败', sessions: [] } : { ok: true, sessions: [...terminalSessions.values()] },
    terminalCreate: payload => { const session = { ...payload, id: payload.paneId || 'test-session', cwd: payload.cwd, shell: 'PowerShell', shellLabel: 'Windows PowerShell 5.1' }; terminalSessions.set(session.id, session); setTimeout(() => { for (const fn of events.get('onTerminalData') || []) fn({ id: session.id, sessionId: session.id, data: '\x1b[32m✓\x1b[0m 项目工作区已就绪\r\nPS ' + payload.cwd + '> ' }) }, 100); return { ok: true, session, replay: '' } },
    terminalAttach: id => ({ ok: true, ...terminalSessions.get(id), output: 'PS ' + terminalSessions.get(id).cwd + '> ' }),
    terminalResize: () => ({ ok: true }),
    terminalWrite: (id, data) => { window.__lastTerminalWrite = { id, data }; return { ok: terminalSessions.has(id) } },
    aiModels: () => ({ ok: true, models: ['team-model'] }),
    openPath: () => ({ ok: true }), copyText: () => ({ ok: true }), saveReport: () => ({ ok: true, saved: true, filePath: 'D:/isolated-ui-fixture/export.md' }),
  }
  window.gitReport = new Proxy(api, { get(target, name) {
    if (eventNames.has(name)) return fn => { if (!events.has(name)) events.set(name, new Set()); events.get(name).add(fn); return () => events.get(name).delete(fn) }
    if (!(name in target)) return async () => { window.__uiUnknown.push(String(name)); throw new Error('未配置的测试 IPC：' + String(name)) }
    return async (...args) => { window.__uiCalls.push(String(name)); return target[name](...args) }
  } })
}

async function verifyKnowledgeSuggestions(page, navigate) {
  const sourceTitle = '希望两个项目的表单能用同一套错误提示'
  const recordsInBrowser = () => page.evaluate(() => JSON.parse(localStorage.getItem('desktop-ui-test-knowledge')))
  const tabs = page.locator('.knowledge-tabs')
  await navigate('工作台')
  await page.getByRole('button', { name: /^写复盘/ }).click()
  await page.getByRole('button', { name: '查看项目记录', exact: true }).click()
  const projectContext = page.locator('.knowledge-context')
  assert.match(await projectContext.innerText(), /Personnel PLM/)
  await projectContext.getByRole('button', { name: '记录项目想法' }).click()
  await page.getByRole('textbox', { name: '快速记录' }).fill(sourceTitle)
  await page.getByRole('button', { name: '保存快速记录' }).click()
  await page.waitForFunction(title => JSON.parse(localStorage.getItem('desktop-ui-test-knowledge')).some(row => row.title === title), sourceTitle)
  const original = (await recordsInBrowser()).find(row => row.title === sourceTitle)
  assert.equal(original.projectId, 'project-0')
  const reviewTitle = '本周提交需要补充测试记录'
  await navigate('工作台')
  await page.getByRole('button', { name: /^写复盘/ }).click()
  await page.locator('#shelf-review').fill(reviewTitle)
  await page.getByRole('button', { name: '保存复盘', exact: true }).click()
  await page.getByRole('dialog', { name: '写复盘' }).waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: /^写复盘/ }).click()
  await page.getByRole('button', { name: '查看项目记录', exact: true }).click()
  const review = (await recordsInBrowser()).find(row => row.title === reviewTitle)
  await tabs.getByRole('button', { name: '模块与灵感' }).click()

  async function choose(label, names) {
    const control = page.getByRole('combobox', { name: label, exact: true })
    await page.locator('.el-select__wrapper').filter({ has: control }).click()
    for (const name of names) {
      const option = page.getByRole('option', { name: new RegExp(name) })
      if (await option.getAttribute('aria-selected') !== 'true') await option.click()
    }
    await control.press('Escape')
  }
  const projectNames = ['Personnel PLM', '组件文档站', '内部 API 服务', '交付脚本']
  const recordTitles = [sourceTitle, reviewTitle]
  await choose('选择对比项目', projectNames)
  await choose('选择知识记录', recordTitles)
  assert.equal((await page.evaluate(() => window.__uiAiRequests)).length, 0, '打开页面、保存想法和选择材料均不发起请求')
  const generate = page.getByRole('button', { name: '生成建议', exact: true })
  await page.evaluate(() => { window.__uiAnalysisFailures = ['service'] })
  await generate.click()
  await page.getByRole('alert').filter({ hasText: '隔离模型暂时不可用' }).waitFor()
  assert.equal((await recordsInBrowser()).find(row => row.id === original.id).revision, original.revision, '请求失败保留已选想法')
  await page.evaluate(() => { window.__uiAnalysisFailures = ['length', 'length'] })
  await generate.click()
  await page.getByRole('alert').filter({ hasText: '截断' }).waitFor()
  assert.equal(await page.locator('.insight-card').count(), 0, '截断的回复不能生成建议卡片')
  const progress = page.getByRole('status', { name: '分析过程' })
  await page.evaluate(() => { window.__uiAnalysisFailures = ['length']; window.__uiPauseAnalysis = true })
  await generate.click()
  await page.waitForFunction(() => typeof window.__uiContinueAnalysis === 'function')
  await progress.waitFor()
  const waiting = await progress.innerText()
  assert.match(waiting, /4\s*个项目/)
  assert.match(waiting, /2\s*条(?:想法|记录)/)
  assert.match(waiting, /模型/)
  await page.evaluate(() => {
    const resume = window.__uiContinueAnalysis
    delete window.__uiContinueAnalysis
    resume()
  })
  await page.waitForFunction(() => typeof window.__uiContinueAnalysis === 'function')
  assert.match(await progress.innerText(), /精简/, '模型重试等待中展示精简请求的实际进度')
  await page.evaluate(() => { window.__uiPauseAnalysis = false; window.__uiContinueAnalysis() })
  const moduleTitle = '共用表单校验'
  const directionTitle = '用原型验证表单提示'
  const moduleCard = page.locator('article').filter({ hasText: moduleTitle })
  const directionCard = page.locator('article').filter({ hasText: directionTitle })
  await moduleCard.getByRole('button', { name: '保存到知识库' }).waitFor()
  assert.match(await progress.innerText(), /完成/, '成功展示卡片时记录本轮分析已完成')
  const moduleBasis = '两个项目的提交都提到复用表单校验规则，适合先抽取字段校验。'
  const directionBasis = '所选想法关注相同的错误提示，用原型可以先验证提示是否易懂。'
  for (const [card, basis] of [[moduleCard, moduleBasis], [directionCard, directionBasis]]) {
    const explanation = card.getByText(basis, { exact: true })
    const summary = card.locator('summary').filter({ hasText: '判断依据' })
    await explanation.waitFor()
    await summary.click()
    await explanation.waitFor({ state: 'hidden' })
    await summary.click()
    await explanation.waitFor()
  }
  const requests = await page.evaluate(() => window.__uiAiRequests)
  assert.equal(requests.length, 5, '服务失败直接提示，截断仅自动重试一次')
  assert(requests.every(request => request.options.responseFormat === 'json'), '首次与重试均请求结构化回复')
  const ids = requests.map(request => request.options.requestId)
  assert.equal(new Set(ids).size, 3, '每次点击具有独立请求 ID')
  assert.equal(ids[1], ids[2], '同一轮截断重试可用同一请求 ID 取消')
  assert.equal(ids[3], ids[4])
  const materials = requests[0].messages.find(message => message.role === 'user').content
  assert.deepEqual(JSON.parse(materials).map(row => row.label), [...projectNames, ...recordTitles])
  for (const request of requests) assert(request.messages.some(message => message.content === materials), '重试沿用全部所选材料')
  const prompt = requests.at(-1).messages.map(message => message.content).join('\n')
  for (const material of [...projectNames, ...recordTitles, '前端组件与交互规范', '项目资料、Git 活动与部署的统一工作区', 'Vue', '保留项目目录与既有工作流程', '复用表单校验规则']) {
    assert(prompt.includes(material), '请求应包含所选资料：' + material)
  }
  for (const omitted of ['实验项目', '排查自动保存中的旧响应', '提交样例第9条', 'committer@example.invalid', '192.0.2.10', 'D:/Projects/']) {
    assert(!prompt.includes(omitted), '请求应排除未选材料或额外的本机数据：' + omitted)
  }
  assert(!(await recordsInBrowser()).some(row => row.title === moduleTitle || row.title === directionTitle), '生成结果只作为预览')
  await moduleCard.getByRole('button', { name: '保存到知识库' }).click()
  await directionCard.getByRole('button', { name: '保存到知识库' }).click()
  await page.locator('article').filter({ hasText: '核对复盘中的提交' }).getByRole('button', { name: '保存到知识库' }).click()
  await page.waitForFunction(title => JSON.parse(localStorage.getItem('desktop-ui-test-knowledge')).some(row => row.title === title), directionTitle)
  const rows = await recordsInBrowser()
  const method = rows.find(row => row.title === moduleTitle)
  const idea = rows.find(row => row.title === directionTitle)
  assert.equal(method.type, 'method')
  assert.equal(method.status, 'organized')
  assert.equal(idea.type, 'idea')
  assert.equal(idea.status, 'draft')
  assert(method.body.includes(moduleBasis), '采纳的模块正文保存模型给出的判断依据')
  assert(idea.body.includes(directionBasis), '采纳的行动建议正文保存模型给出的判断依据')
  assert.deepEqual(method.sourceProjects, [{ id: 'project-0', name: 'Personnel PLM' }, { id: 'project-1', name: '组件文档站' }])
  assert.deepEqual(idea.sourceIds, [original.id])
  const followUp = rows.find(row => row.title === '核对复盘中的提交')
  assert.deepEqual(followUp.sourceIds, [review.id])
  assert.deepEqual(followUp.sourceProjects, [], '不伪造未引用的项目材料')
  assert.equal(followUp.projectId, review.projectId, '仅源于本项目复盘的建议仍可在本项目里找到')
  assert.deepEqual(rows.find(row => row.id === original.id), original, '采纳建议保留原始想法和修订号')
  for (const name of ['Personnel PLM', '组件文档站']) assert(method.body.includes(name), '共性模块保留来源项目：' + name)
  await tabs.getByRole('button', { name: '全部记录' }).click()
  const projectFilter = page.getByRole('combobox', { name: '筛选关联项目' })
  for (const name of ['Personnel PLM', '组件文档站']) {
    await page.locator('.el-select__wrapper').filter({ has: projectFilter }).click()
    await page.getByRole('option', { name, exact: true }).click()
    await page.locator('.knowledge-record-title').filter({ hasText: moduleTitle }).waitFor()
  }
  await page.locator('.knowledge-record-title').filter({ hasText: directionTitle }).click()
  await page.getByRole('region', { name: '来源记录' }).getByRole('button', { name: new RegExp(sourceTitle) }).click()
  assert.equal(await page.getByRole('textbox', { name: '记录标题' }).inputValue(), sourceTitle, '重新打开采纳的建议可回到来源原文')
  assert.equal((await page.evaluate(() => window.__uiAiRequests)).length, requests.length, '回看记录不重新调用模型')
}

async function verifyWorkReview(page, navigate) {
  const open = async () => {
    await page.getByRole('button', { name: /^写复盘/ }).click()
    await page.locator('#shelf-review').waitFor()
  }
  const dialog = page.getByRole('dialog', { name: '写复盘' })
  const note = dialog.locator('#shelf-review')
  const check = dialog.locator('#review-check')
  const save = dialog.getByRole('button', { name: '保存复盘' })
  const title = '同一版本重复发布，按提交核对实际环境'
  const verification = '下一次发布后比对线上实例与发布记录'
  const source = name => dialog.getByRole('button', { name, exact: true }).click()
  const proof = text => dialog.getByRole('checkbox', { name: text })
  const shot = async theme => {
    await page.waitForFunction(() => !document.querySelector('.el-message'))
    assert(await dialog.evaluate(el => {
      const box = el.getBoundingClientRect()
      return box.top >= 0 && box.bottom <= innerHeight && [...el.querySelectorAll('.review-layout, .proof-list, .review-form')].every(node => node.scrollWidth <= node.clientWidth + 1)
    }), '复盘弹窗在小窗口中不溢出')
    await page.screenshot({ path: path.join(OUTPUT, 'review-' + theme + '.png') })
  }
  await page.setViewportSize({ width: 1280, height: 720 })
  await open()
  await source('发布')
  await proof(/发布记录 deploy-0/).check()
  assert(await save.isDisabled(), '只有证据不能自动生成结论')
  await note.fill(title)
  await dialog.locator('#review-feedback').fill('简报 A 第 3 行，执行人已复核。')
  await source('调整')
  await check.fill(verification)
  await dialog.locator('#review-date').fill('2027-01-06')
  await dialog.locator('#review-date').press('Enter')
  await shot('light')
  await source('Git 提交')
  await dialog.getByRole('textbox', { name: '筛选当前来源' }).fill('复用表单')
  await proof(/复用表单校验规则/).check()
  await source('工时')
  await proof(/2.5 小时.*禅道已核实/).check()
  assert.equal(await dialog.getByRole('checkbox').count(), 1, '工时不串项目')
  await source('知识记录')
  assert.equal(await proof(/代码评审检查步骤/).count(), 0)
  await proof(/用知识记录积累开发经验/).check()
  await dialog.getByText('已选 4 条').waitFor()
  await source('查看项目记录')
  await page.locator('.knowledge-context').waitFor()
  await navigate('工作台')
  await page.getByRole('group', { name: '项目封面' }).getByRole('button', { name: '组件文档站', exact: true }).click()
  await open()
  assert.equal(await note.inputValue(), '', '不同项目独立草稿')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.getByRole('group', { name: '项目封面' }).getByRole('button', { name: 'Personnel PLM', exact: true }).click()
  await open()
  assert.equal(await note.inputValue(), title, '切页切项目不丢草稿')
  await page.evaluate(() => localStorage.setItem('ui-test-prefs', JSON.stringify({ theme: 'dark' })))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.recent-releases .release').first().waitFor()
  await open()
  assert.equal(await note.inputValue(), title, '重载恢复草稿')
  assert.equal(await check.inputValue(), verification)
  await dialog.getByText('已选 4 条').waitFor()
  await proof(/发布记录 deploy-0/).uncheck()
  await dialog.getByText('已选 3 条').waitFor()
  await proof(/发布记录 deploy-0/).check()
  await shot('dark')
  await page.evaluate(() => { window.__failKnowledgeSave = true })
  await save.click()
  await dialog.getByText('隔离写入失败').waitFor()
  assert.equal(await note.inputValue(), title)
  await page.evaluate(() => { window.__failKnowledgeSave = false })
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  const rows = await page.evaluate(() => JSON.parse(localStorage.getItem('desktop-ui-test-knowledge')))
  const matches = rows.filter(row => row.title === title)
  assert.equal(matches.length, 1)
  const [saved] = matches
  assert.equal(saved.projectId, 'project-0')
  assert.equal(saved.type, 'experience')
  assert.deepEqual(saved.sourceIds, ['knowledge-0'])
  for (const part of ['简报 A 第 3 行', '调整', verification, '2027-01-06', 'deploy-0', '1.4.97', '同一环境同版不同提交', '自动打标签失败', 'a000000000', '2.5 小时', '#1042', '用知识记录积累开发经验']) {
    assert(saved.body.includes(part), '复盘应保存 ' + part)
  }
  assert.doesNotMatch(saved.body, /deploy.1|committer@|192\.0\.2\.10|D:\/Projects|1043|不应保存日志/)
  assert.deepEqual(await page.evaluate(() => window.__uiAiRequests), [], '复盘不会触发模型请求')
  await open()
  assert.equal(await note.inputValue(), '', '保存后清除草稿')
  await dialog.getByText('已选 0 条').waitFor()
  await source('查看项目记录')
  await page.locator('.knowledge-record-title').filter({ hasText: title }).click()
  await page.getByRole('region', { name: '来源记录' }).getByRole('button', { name: /用知识记录积累开发经验/ }).click()
  assert.equal(await page.getByRole('textbox', { name: '记录标题' }).inputValue(), '用知识记录积累开发经验', '复盘可回到引用的知识原文')
  await page.getByRole('button', { name: '关闭记录详情', exact: true }).click()
  await navigate('工作台')
}

async function verifyTerminalCollage(page, navigate, capture, projects) {
  const panes = page.locator('.terminal-grid .term-pane')
  const options = page.locator('.terminal-layout-control .el-radio-button')
  const newTerminal = page.locator('.terminal-add-button')
  const toolbarX = (await newTerminal.boundingBox()).x
  const typeInPane = async (id, data) => {
    await page.waitForFunction(id => document.activeElement?.matches('.xterm-helper-textarea')
      && document.activeElement.closest('.term-pane.is-focused')?.dataset.paneId === id, id)
    await page.keyboard.press(data)
    assert.deepEqual(await page.evaluate(() => window.__lastTerminalWrite), { id, data }, '首个按键必须发往当前高亮窗格')
  }
  // 等指针、按键事件及随后的 Vue 布局写入完成，再测量真实几何。
  const boxes = () => panes.evaluateAll(async list => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return list.map(el => {
      const { x, y, width, height } = el.getBoundingClientRect()
      return { id: el.dataset.paneId, x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
    })
  })
  const choose = async value => {
    await options.filter({ has: page.locator('input[value="' + value + '"]') }).click()
    await page.waitForFunction(mode => document.querySelector('.terminal-layout-control input:checked')?.value === mode, value)
  }
  const add = async index => {
    await newTerminal.click()
    await page.getByRole('menuitem').filter({ hasText: projects[index].name }).click()
    await panes.nth(index).waitFor()
    await page.waitForFunction(count => document.querySelectorAll('.terminal-grid .xterm').length === count, index + 1)
    assert.equal((await newTerminal.boundingBox()).x, toolbarX, '窗格数量变化时新建按钮位置固定')
  }
  const drag = async (handle, dx, dy, cancel = false) => {
    const r = await handle.boundingBox()
    const x = r.x + r.width / 2, y = r.y + r.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 8 })
    if (cancel) await page.keyboard.press('Escape')
    await page.mouse.up()
  }
  const grid = await page.locator('.terminal-grid').boundingBox()
  const pair = await boxes()
  assert.equal(pair.length, 2)
  assert.equal(pair[0].height, grid.height, '恢复两个窗格时不留半屏空格')
  await page.getByRole('radio', { name: '自动', exact: true }).focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(await page.locator('.terminal-layout-control input:focus').inputValue(), '1x2', '方向键选布局时保留键盘焦点')
  await page.keyboard.press('Enter')
  await typeInPane(pair[0].id, 'a')
  await choose('2x1')
  assert.equal((await boxes())[0].width, grid.width)
  await typeInPane(pair[0].id, 'b')
  await choose('auto')
  await add(2)
  let [large, upper, lower] = await boxes()
  assert.equal(large.height, grid.height)
  assert.equal(upper.x, lower.x)
  assert(upper.y < lower.y)
  await capture('terminal', 'dark', 1080, 700)
  const split = page.locator('.term-splitter--h')
  assert.equal(Math.round((await split.boundingBox()).x), upper.x, '局部分隔条不得横穿大窗格')
  await drag(split, 0, 44, true)
  assert.deepEqual(await boxes(), [large, upper, lower], 'Esc 取消拖动后恢复原布局')
  await drag(split, 0, 44)
  const resized = await boxes()
  assert.deepEqual(resized[0], large)
  assert(resized[1].height > upper.height + 35)
  await split.press('ArrowUp')
  assert((await boxes())[1].height < resized[1].height)
  await split.dblclick()
  assert(Math.abs((await boxes())[1].height - upper.height) <= 1)
  const sessions = () => page.evaluate(async () => {
    const { sessions } = await window.gitReport.terminalList()
    return sessions.map(s => [s.paneId, s.id, s.projectId].join('|')).sort()
  })
  const created = () => page.evaluate(() => window.__uiCalls.filter(call => call === 'terminalCreate').length)
  const count = await created()
  const before = await sessions()
  assert.equal(new Set(before).size, 3)
  const title = panes.first().locator('.term-pane-title')
  await drag(title, upper.x - large.x, 0)
  assert.deepEqual((await boxes()).map(p => p.id), [upper.id, large.id, lower.id], '拖动窗格标题交换位置')
  await typeInPane(large.id, 'c')
  await panes.nth(1).locator('.term-pane-title').press('ArrowDown')
  assert.deepEqual((await boxes()).map(p => p.id), [upper.id, lower.id, large.id], '方向键交换相邻位置')
  for (const mode of ['right', 'top', 'bottom', 'left', '1x2', '2x1', 'auto']) {
    await choose(mode)
    assert.deepEqual(await sessions(), before, '换位和切换模板保留会话')
  }
  assert.equal(await created(), count, '换位不能重建终端')
  await add(3)
  await choose('2x2')
  await capture('terminal-four', 'dark', 1080, 700)
  await add(4)
  await choose('left')
  await drag(page.locator('.term-splitter--v').first(), 48, 0)
  await page.waitForFunction(() => {
    const layout = JSON.parse(localStorage.getItem('ui-test-terminal-layout') || '{}')
    return layout.gridMode === 'left' && layout.panes?.length === 5 && layout.columnWidths?.[0] > .47
  })
  const five = await boxes()
  assert(await panes.evaluateAll(list => list.every(pane => {
    const head = pane.querySelector('.term-pane-head')
    return head.scrollWidth <= head.clientWidth && head.querySelector('.term-pane-title').clientWidth >= 55
  })), '窄窗格显示标题和所有操作按钮')
  await capture('terminal-five', 'dark', 1080, 700)
  await navigate('插件中心')
  await navigate('终端工作台')
  await panes.nth(4).waitFor()
  assert.deepEqual(await boxes(), five, '切页保留拼图与比例')
  await page.reload()
  await page.locator('.projects-page').waitFor()
  await navigate('终端工作台')
  await panes.nth(4).waitFor()
  assert.deepEqual(await boxes(), five, '重载恢复窗格身份、顺序与比例')
  await panes.nth(4).locator('.term-shell').click()
  await page.getByRole('menuitem', { name: 'cmd', exact: true }).waitFor()
  const creations = await created()
  await page.getByRole('menuitem', { name: 'Windows PowerShell 5.1', exact: true }).click()
  await typeInPane(five[4].id, 'd')
  assert.equal(await created(), creations, '选择原 shell 不得终止进程')
  await page.evaluate(() => { window.__failTerminalClose = true })
  await panes.nth(4).getByTitle('关闭这个窗格').click()
  await page.getByText('关闭终端失败，请重试').waitFor()
  assert.deepEqual(await boxes(), five, '关闭失败不丢失原窗格和排列')
  assert.equal((await sessions()).length, 5)
  await typeInPane(five[4].id, 'e')
  await page.evaluate(() => { window.__failTerminalClose = false })
  await panes.nth(4).getByTitle('关闭这个窗格').click()
  await page.waitForFunction(() => document.querySelectorAll('.term-pane').length === 4)
  await typeInPane(five[3].id, 'f')
  assert.equal((await boxes())[0].height, grid.height)
  console.log('通过：终端拼图、拖动与撤销、换位及键盘输入、会话保持、关闭失败重试、切页及重启恢复。')
}

async function main() {
  fs.mkdirSync(OUTPUT, { recursive: true })
  const factory = await import('data:text/javascript;base64,' + Buffer.from(fs.readFileSync(path.join(ROOT, 'src/components/deploy/deploy-form.js'), 'utf8')).toString('base64'))
  const names = ['Personnel PLM', '组件文档站', '内部 API 服务', '交付脚本', '实验项目', '归档项目']
  const projects = names.map((name, index) => ({ ...factory.emptyProject(), id: 'project-' + index, name, description: ['项目资料、Git 活动与部署的统一工作区', '前端组件与交互规范', '业务接口与后台服务', '自动化构建和交付工具', '探索新的开发流程', '历史项目资料'][index], localPath: 'D:/Projects/' + ['personnel-plm', 'design-system', 'api-service', 'release-tools', 'sandbox', 'archive'][index], status: index === 4 ? 'paused' : index === 5 ? 'archived' : 'active', tags: ['桌面工具', 'Vue'], notes: '保留项目目录与既有工作流程。', deployMode: 'docker', version: { strategy: 'manual', manual: '1.4.98' }, targets: [{ ...factory.emptyTarget(), id: 'test', name: '测试环境', serverId: 'server-test', server: { ...factory.emptyTarget().server, host: '192.0.2.10', port: 22, username: 'deploy', secretConfigured: true }, remotePath: '/opt/apps/personnel-plm' }] }))
  const reports = Array.from({ length: 18 }, (_, index) => ({ id: 'report-' + index, title: (index % 3 ? '工作日报' : '工作周报') + ' · 2026-09-' + String(23 - index).padStart(2, '0'), createdAt: '2026-09-' + String(23 - index).padStart(2, '0') + ' 18:30:00', period: index % 3 ? 'daily' : 'weekly', dateRange: '2026-09-23', commitCount: 12 + index, projectCount: 3, projectId: '' }))
  const deployments = [185000, 42000, 60000, 500].map((durationMs, index) => {
    const startedAt = Date.now() - index * 86400000
    return { id: 'deploy-' + index, projectId: projects[0].id, projectName: projects[0].name, targetId: 'test', targetName: '测试环境', version: '1.4.' + (97 - index), type: 'deploy', status: index === 2 ? 'failed' : 'success', startedAt, finishedAt: startedAt + durationMs, durationMs, summary: '部署完成', server: '192.0.2.10' }
  })
  if (process.argv.includes('--overview-only')) {
    projects[0].defaultTargetId = 'test'
    projects[0].targets.push({ ...projects[0].targets[0], id: 'qa', name: '验收环境', remotePath: '/opt/apps/qa' })
    Object.assign(deployments[0], { gitHead: '1248163264128', gitTagError: '不应保存日志', changeSummary: '修复项目切换后丢失复盘草稿的问题' })
    Object.assign(deployments[1], { version: deployments[0].version, gitHead: 'aabbccdd00112' })
    Object.assign(deployments[2], { targetId: 'qa', targetName: '验收环境' })
    deployments[3].targetId = ''
  }
  const knowledgeRecords = [
    ['idea', 'inbox', '用知识记录积累开发经验', '先快速记录，再按来源整理可复用方法。', 0],
    ['problem', 'inbox', '排查自动保存中的旧响应', '保存过程中输入新内容，旧请求返回后必须保留新草稿。', 0],
    ['decision', 'organized', '保持知识记录与项目解耦', '项目用于关联上下文，记录可以独立存在。', 0],
    ['method', 'organized', '代码评审检查步骤', '先检查目标和证据，再验证行为与边界。', 1],
    ['principle', 'organized', '先验证适用条件再推广', '区分事实、假设与待验证问题。', null],
    ['ai', 'draft', '限定 AI 的来源范围', '只发送所选记录，不默认包含整个知识库。', 0],
    ['idea', 'draft', '个人工作复盘提纲', '记录结果、原因与下一次可执行的调整。', null],
  ].map(([type, status, title, body, projectIndex], index) => ({ id: 'knowledge-' + index, type, status, title, body, projectId: projectIndex === null ? '' : projects[projectIndex].id, projectName: projectIndex === null ? '' : projects[projectIndex].name, tags: ['知识实践', type === 'ai' ? 'AI' : '工作方法'], sourceIds: [], deletedAt: null, revision: 1, createdAt: Date.now() - (7 - index) * 3600000, updatedAt: Date.now() - index * 3600000 }))
  if (process.argv.includes('--globe-only')) {
    const titles = ['提取通用的审批记录', '合并重复的权限判断', '整理表单校验规则', '对比两个项目的导出流程', '记录用户遇到的第一个问题', '给重试流程补上反馈', '复用离线草稿能力', '按角色查看审批时间']
    for (const [i, title] of titles.entries()) {
      const module = i === 2 || i === 6
      const derived = module || i === 5 || i === 7
      knowledgeRecords.push({ ...knowledgeRecords[0], id: 'idea-' + title, title, body: title,
        type: module ? 'method' : 'idea', status: module ? 'organized' : derived ? 'draft' : 'inbox',
        tags: [module ? '基础模块' : derived ? '行动建议' : '工作方法'], sourceIds: derived ? ['idea-' + titles[i < 6 ? 0 : 3]] : [],
        sourceProjects: derived ? projects.slice(0, 2).map(({ id, name }) => ({ id, name })) : [],
      })
    }
  }
  // 测试过程中不接受开发热替换，避免并行编辑重置正在验证的工作区。
  const viteRunner = `
    import http from 'node:http'
    import { createServer } from 'vite'
    const server = http.createServer()
    const vite = await createServer({ root: process.cwd(), server: { middlewareMode: true, watch: null, hmr: { server } } })
    server.on('request', vite.middlewares)
    server.listen(0, '127.0.0.1', () => console.log('桌面验收服务端口=' + server.address().port))
  `
  const server = spawn(process.execPath, ['--input-type=module', '-e', viteRunner], { cwd: ROOT, windowsHide: true, stdio: 'pipe' })
  let serverLog = ''
  server.stdout.on('data', chunk => { serverLog += chunk })
  server.stderr.on('data', chunk => { serverLog += chunk })
  let browser
  let page
  const errors = []
  const checks = []
  const externalRequests = []
  const unknown = []
  const interactions = []
  try {
    let origin = ''
    for (let i = 0; i < 40; i++) {
      if (server.exitCode !== null) throw new Error(serverLog)
      const port = serverLog.match(/桌面验收服务端口=(\d+)/)?.[1]
      if (port) { origin = 'http://127.0.0.1:' + port; break }
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    if (!origin) throw new Error('隔离 Vite 服务未就绪：' + serverLog)
    browser = await playwright().chromium.launch({ channel: 'msedge', headless: true })
    page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' })
    page.setDefaultTimeout(12000)
    await page.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin === origin || ['data:', 'blob:'].includes(url.protocol)) return route.continue()
      externalRequests.push(route.request().url())
      await route.abort('blockedbyclient')
    })
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if ((message.type() === 'error' && !message.text().includes('favicon')) || /Failed to resolve component|Unhandled error/.test(message.text())) errors.push(message.text()) })
    await page.addInitScript(installFixture, { projects, reports, deployments, knowledgeRecords })
    // 首次启动的隔离 Vite 实例需要编译全部入口依赖，业务交互仍使用上方的短超时。
    await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 90000 })
    await page.locator('.projects-page').waitFor()
    const navigate = async name => { await page.locator('.app-menu .el-menu-item').filter({ has: page.locator('span', { hasText: new RegExp('^' + name + '$') }) }).click(); await page.waitForTimeout(250) }
    const capture = async (name, theme, width, height) => {
      await page.waitForTimeout(150)
      await page.waitForFunction(() => [...document.querySelectorAll('.el-loading-mask')].every(element => getComputedStyle(element).display === 'none' || element.getBoundingClientRect().height === 0))
      // 操作反馈消失后截图，避免短暂 Toast 遮挡完整工具栏。
      await page.waitForFunction(() => !document.querySelector('.el-message'))
      const layout = await page.evaluate(() => {
        const box = selector => { const element = document.querySelector(selector); if (!element) return null; const r = element.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom } }
        return { titlebar: box('.app-titlebar'), sidebar: box('.app-sidebar'), topbar: box('.app-topbar'), status: box('.app-statusbar'), knowledge: box('.knowledge-workbench'), documentWidth: document.documentElement.scrollWidth, viewport: innerWidth, theme: document.documentElement.dataset.theme, overflowing: [...document.querySelectorAll('.topbar-slot, .app-menu, .content-area')].filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.className) }
      })
      assert.equal(layout.titlebar.height, 36, '窗口标题栏36px')
      assert.equal(layout.sidebar.width, width <= 1180 ? 184 : 214, '侧栏随窗口宽度调整')
      if (name === 'plugins') assert.equal(layout.topbar, null, '插件中心只展示一份页头')
      else assert.equal(layout.topbar?.height, 64, name + ' 页面工具栏64px')
      assert.equal(layout.status.bottom, height, '版本及收起按钮固定在侧栏底端')
      assert(layout.status.right <= layout.sidebar.right, '状态区不得侵入主栏')
      assert.equal(layout.theme, theme)
      assert.equal(layout.documentWidth, width, '窗口不得出现横向溢出')
      assert.deepEqual(layout.overflowing, [], name + ' 不得横向溢出')
      if (layout.knowledge) {
        assert(layout.knowledge.right <= width + 1, '知识工作台右边界完整')
        assert(layout.knowledge.bottom <= height - 24 + 1, '知识工作台位于状态栏之上')
      }
      checks.push({ name, theme, width, height, layout })
      await page.screenshot({ path: path.join(OUTPUT, `${theme}-${width}-${name}.png`), fullPage: false })
    }
    if (process.argv.includes('--globe-only')) {
      await navigate('知识库')
      await page.locator('.knowledge-tabs').getByRole('button', { name: '想法地球' }).click()
      const canvas = page.locator('.idea-globe-canvas')
      await canvas.waitFor()
      assert.equal(await page.locator('.idea-globe-heading span').innerText(), '8 个想法')
      assert.match(await page.locator('.idea-globe-heading').innerText(), /2 个基础模块/)
      assert.match(await page.getByLabel('图例').innerText(), /来源关联/)
      const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      for (const [theme, width, height] of [['light', 1440, 900], ['dark', 1440, 900], ['light', 1080, 720]]) {
        await page.setViewportSize({ width, height })
        await page.evaluate(async value => (await import('/src/utils/ui-prefs.js')).applyTheme(value), theme)
        await nextPaint()
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, '地球页面不产生横向溢出')
        const file = path.join(OUTPUT, 'globe-' + theme + '-' + width + '.png')
        await page.screenshot({ path: file })
        console.log('想法地球截图 ' + file)
      }
      const box = await canvas.boundingBox()
      const x = box.x + box.width * 0.5, y = box.y + box.height * 0.49
      const pixels = () => canvas.evaluate(el => el.toDataURL())
      await page.mouse.move(x, y)
      await nextPaint()
      const beforeDrag = await pixels()
      await page.mouse.down()
      await page.mouse.move(x + 90, y + 30, { steps: 8 })
      await page.mouse.up()
      await nextPaint()
      const afterDrag = await pixels()
      assert(beforeDrag !== afterDrag, '拖动应改变球面投影')
      assert.equal(await page.locator('.knowledge-editor').count(), 0, '拖动不误选想法')
      await page.mouse.wheel(0, -180)
      await nextPaint()
      assert(afterDrag !== await pixels(), '滚轮应改变显示比例')
      const title = '把两套审批的提示合起来'
      await page.getByRole('textbox', { name: '快速记录' }).fill(title)
      await page.getByRole('button', { name: '保存快速记录' }).click()
      // 新想法会转到视野中心，移到光点时通过真实提示确认再打开。
      await page.waitForFunction(title => JSON.parse(localStorage.getItem('desktop-ui-test-knowledge')).some(row => row.title === title), title)
      const tooltip = page.locator('.idea-globe-tooltip').filter({ hasText: title })
      let target
      for (let attempt = 0; attempt < 20 && !target; attempt++) {
        await nextPaint()
        for (const level of [0.49, 0.5, 0.47, 0.52]) {
          const point = { x, y: box.y + box.height * level }
          await page.mouse.move(point.x, point.y)
          if (await tooltip.isVisible()) { target = point; break }
        }
      }
      assert(target, '新想法转至视野中心且光点提示显示对应标题')
      await page.mouse.click(target.x, target.y)
      const detail = page.getByRole('textbox', { name: '记录标题' })
      await detail.waitFor()
      assert.equal(await detail.inputValue(), title, '光点应打开对应原文')
      await page.locator('.el-message').waitFor({ state: 'detached' })
      await nextPaint()
      await page.screenshot({ path: path.join(OUTPUT, 'globe-detail-1080.png') })
      await page.getByRole('button', { name: '关闭记录详情' }).click()
      await page.locator('.knowledge-editor').waitFor({ state: 'detached' })
      await canvas.waitFor()
      const tabs = page.locator('.knowledge-tabs')
      await tabs.getByRole('button', { name: '全部记录' }).click()
      await page.locator('.knowledge-record-title').filter({ hasText: '整理表单校验规则' }).click()
      await tabs.getByRole('button', { name: '想法地球' }).click()
      assert.equal(await detail.inputValue(), '整理表单校验规则', '切回地球应保留基础模块的详情')
      const tagSelect = page.getByRole('combobox', { name: '记录标签' })
      await page.locator('.el-select__wrapper').filter({ has: tagSelect }).click()
      await page.getByRole('option', { name: '基础模块', exact: true }).click()
      await tagSelect.press('Escape')
      await page.locator('.knowledge-editor').waitFor({ state: 'detached' })
      assert.match(await page.locator('.idea-globe-heading').innerText(), /1 个基础模块/, '去除基础模块分类后离开地球')
      assert.deepEqual(errors, [])
      assert.deepEqual(externalRequests, [])
      console.log('通过：想法地球拖动、缩放、点选、关闭详情、明暗主题与窄屏。')
      return
    }
    if (process.argv.includes('--knowledge-only')) {
      await verifyKnowledgeSuggestions(page, navigate)
      assert.deepEqual(await page.evaluate(() => window.__uiUnknown), [], '知识库验收的 IPC 均应有隔离实现')
      assert.deepEqual(errors, [], '知识库验收不能出现运行时错误')
      assert.deepEqual(externalRequests, [], '隔离验收不能访问外部服务')
      console.log('通过：四个项目、想法与复盘生成建议，截断重试与错误提示、逐条采纳、按项目筛选及来源回看。')
      return
    }
    if (process.argv.includes('--overview-only')) {
      const list = page.getByRole('listbox', { name: '项目列表' })
      const releases = page.locator('.release-page .release')
      await releases.first().waitFor()
      await capture('projects', 'light', 1440, 900)
      await list.getByRole('option', { name: /组件文档站/ }).click()
      await page.getByRole('heading', { name: '组件文档站', exact: true }).waitFor()
      await page.getByText('暂无发布记录', { exact: true }).waitFor()
      await list.getByRole('option', { selected: true }).press('End')
      await page.getByRole('heading', { name: '归档项目', exact: true }).waitFor()
      await list.getByRole('option', { selected: true }).press('Home')
      await page.getByRole('heading', { name: 'Personnel PLM', exact: true }).waitFor()
      await page.getByRole('button', { name: '编辑', exact: true }).click()
      await page.getByRole('dialog', { name: '编辑项目' }).waitFor()
      assert.equal(await page.getByPlaceholder('输入项目名称').inputValue(), 'Personnel PLM')
      await page.keyboard.press('Escape')
      await page.getByRole('dialog', { name: '编辑项目' }).waitFor({ state: 'hidden' })
      const detail = page.getByRole('dialog', { name: '发布详情' })
      await releases.first().click()
      await detail.getByText('自动打标签失败').waitFor()
      await detail.getByText(/同一版本包含不同提交/).waitFor()
      await page.keyboard.press('Escape')
      await detail.waitFor({ state: 'hidden' })
      await releases.last().click()
      assert(await detail.getByRole('button', { name: '前往部署' }).isDisabled(), '未关联环境的记录不可跳错环境')
      await page.keyboard.press('Escape')
      await detail.waitFor({ state: 'hidden' })
      await releases.filter({ hasText: '失败' }).click()
      await detail.getByText('1.4.95', { exact: true }).waitFor()
      await detail.getByText('失败', { exact: true }).waitFor()
      await detail.getByRole('button', { name: '前往部署' }).click()
      await page.locator('.deploy-target-bar .environment-select').getByText('验收环境').waitFor()
      assert.equal(await page.evaluate(async () => (await window.gitReport.projectsList())[0].defaultTargetId), 'test')
      await navigate('插件中心')
      await capture('plugins', 'light', 1440, 900)
      const action = name => page.getByRole('button', { name, exact: true })
      const navLabels = () => page.locator('.app-menu .sidebar-item-label').allTextContents()
      const readWorkspace = () => page.evaluate(() => JSON.parse(localStorage.getItem('ui-test-prefs')).workspace)
      const reload = async selector => {
        unknown.push(...await page.evaluate(() => window.__uiUnknown))
        await page.reload()
        await page.locator(selector).waitFor()
      }
      const labels = ['一键填报', '一键请假', '快捷导航', '项目', '终端工作台', '部署']
      const system = ['插件中心', '设置']
      assert.deepEqual(await navLabels(), [...labels, ...system])
      await page.evaluate(() => { window.__failPrefsSave = true })
      await action('移除项目').click()
      await page.getByText('插件偏好保存失败，请重试').waitFor()
      assert.deepEqual(await navLabels(), [...labels, ...system], '保存失败恢复菜单')
      await page.evaluate(() => { window.__failPrefsSave = false })
      await action('移除项目').click()
      await action('添加项目').waitFor()
      assert.equal((await readWorkspace()).start, 'plugins', '启动插件移除后回到插件中心')
      for (const name of labels.filter(name => name !== '项目')) await action('移除' + name).click()
      await reload('.plugin-center')
      assert.deepEqual(await navLabels(), system)
      assert.deepEqual(await readWorkspace(), { enabled: [], start: 'plugins' })
      await navigate('设置')
      await page.locator('.l-acc-head').first().waitFor()
      assert.deepEqual(await page.locator('.l-acc-name').allTextContents(), ['界面偏好', '关于'])
      assert.equal(await page.locator('.l-term-preview').count(), 0)
      assert.deepEqual(await page.evaluate(() => window.__uiCalls.filter(call => /^(projectsList|terminal|deploy|warmup|reposSnapshot)/.test(call))), [])
      assert.equal(await page.evaluate(() => window.__uiCalls.filter(call => call === 'uiPrefsLoad').length), 1)
      await action('深色').click()
      await page.setViewportSize({ width: 1080, height: 700 })
      await capture('settings', 'dark', 1080, 700)
      await navigate('插件中心')
      // 无本地目录时一步打开通用终端，附加失败也要能关掉原会话。
      await page.evaluate(() => {
        window.gitReport.projectsList = () => []
        window.gitReport.terminalLayoutGet = () => ({ layout: { panes: [] } })
        window.gitReport.terminalLayoutSave = () => ({ ok: true })
      })
      await action('添加终端工作台').click()
      await navigate('终端工作台')
      const newTerminal = page.locator('.terminal-add-button')
      await newTerminal.click()
      await page.locator('.term-pane-head[aria-busy="false"]').waitFor()
      assert.equal(await page.locator('.terminal-project-menu').count(), 0)
      await navigate('插件中心')
      await page.evaluate(() => { window.gitReport.terminalAttach = () => ({ ok: false, error: '隔离恢复失败' }) })
      await navigate('终端工作台')
      await page.getByText('隔离恢复失败').waitFor()
      await page.getByTitle('关闭这个窗格').click()
      await page.locator('.terminal-empty').waitFor()
      assert.equal(await page.evaluate(async () => (await window.gitReport.terminalList()).sessions.length), 0)
      assert(await newTerminal.evaluate(el => document.activeElement === el), '最后一个窗格关闭后可直接用键盘新建')
      await navigate('插件中心')
      await action('移除终端工作台').click()
      await reload('.plugin-center')
      // 从空清单直接添加终端，故意让项目列表比布局晚到。
      await page.evaluate(() => { window.__pauseProjects = true })
      await action('添加终端工作台').click()
      await navigate('终端工作台')
      await page.waitForFunction(() => window.__resumeProjects && window.__uiCalls.includes('terminalLayoutGet'))
      assert(await page.locator('.terminal-add-button').isDisabled(), '项目加载期间不可覆盖原布局')
      await page.evaluate(() => { window.__pauseProjects = false; window.__resumeProjects() })
      await page.locator('.term-pane').nth(1).waitFor()
      assert.equal(await page.evaluate(() => window.__uiCalls.filter(call => call === 'projectsList').length), 1)
      await navigate('插件中心')
      await action('移除终端工作台').click()
      await action('添加项目').click()
      await page.locator('.plugin-heading .el-select__wrapper').click()
      await page.getByRole('option', { name: '项目', exact: true }).click()
      await page.waitForFunction(() => JSON.parse(localStorage.getItem('ui-test-prefs')).workspace.start === 'projects')
      await capture('plugins', 'dark', 1080, 700)
      await action('收起侧栏').click()
      await reload('.projects-page')
      await action('展开侧栏').click()
      await capture('projects', 'dark', 1080, 700)
      assert.deepEqual(await navLabels(), ['项目', ...system])
      assert.equal(await list.getByRole('option').count(), projects.length, '重新添加项目后保留数据')
      assert.equal(await releases.count(), 0)
      assert.equal(await action('打开终端').count(), 0)
      assert.deepEqual(await page.evaluate(() => window.__uiCalls.filter(call => /^(terminal|deploy)/.test(call))), [])
      await navigate('插件中心')
      for (const name of labels.filter(name => name !== '项目')) await action('添加' + name).click()
      await reload('.projects-page')
      assert.deepEqual(await navLabels(), [...labels, ...system])
      await releases.first().waitFor()
      assert.equal(await releases.count(), deployments.length, '恢复部署后显示原有历史')
      await navigate('一键填报')
      const tasks = page.locator('.task-option')
      for (const i of [0, 1, 2]) await tasks.nth(i).click()
      const firstRow = page.locator('.allocation-row').first()
      const slider = firstRow.getByRole('slider')
      await page.locator('.topbar-page-title').click()
      const startY = (await slider.boundingBox()).y
      await capture('fillreport', 'dark', 1080, 700)
      await firstRow.hover()
      assert.equal((await slider.boundingBox()).y, startY, '常用占比出现时滑杆不能移位')
      await firstRow.locator('.presets').getByText('50%', { exact: true }).click()
      await slider.press('ArrowLeft')
      assert.equal(await firstRow.locator('input').first().inputValue(), '45')
      await action('预览提交').click()
      const preview = page.getByRole('dialog')
      await preview.getByText(/项目例会.*45%/).waitFor()
      await page.keyboard.press('Escape')
      await preview.waitFor({ state: 'hidden' })
      await navigate('一键请假')
      await page.locator('.leave-filters').waitFor()
      await capture('leave', 'dark', 1080, 700)
      await navigate('快捷导航')
      await page.locator('.quick-nav').waitFor()
      await capture('navigation', 'dark', 1080, 700)
      await navigate('终端工作台')
      await page.locator('.term-pane').first().waitFor()
      await verifyTerminalCollage(page, navigate, capture, projects)
      await navigate('部署')
      await page.locator('.deploy-page').waitFor()
      await capture('deploy', 'dark', 1080, 700)
      unknown.push(...await page.evaluate(() => window.__uiUnknown))
      assert.deepEqual(unknown, [], '所有测试 IPC 都应明确建模')
      assert.deepEqual(errors, [], '页面不能发生运行时错误')
      assert.deepEqual(externalRequests, [], '测试不能访问外部服务')
      fs.writeFileSync(path.join(OUTPUT, 'verification.json'), JSON.stringify({ checks, errors, unknown, externalRequests }, null, 2))
      console.log('通过：项目键盘选择、编辑、发布证据与环境定位，插件增删、保存失败回退、重启、主题、设置和后台调用隔离。')
      return
    }
    const deployFlowOnly = process.argv.includes('--deploy-flow-only')
    if (!deployFlowOnly) {
      // 项目列表承担原工作台的发布与终端入口。
      const history = page.getByRole('dialog', { name: '全部发布', exact: true })
      await page.getByRole('button', { name: '全部发布', exact: true }).click()
      await history.waitFor()
      assert.equal(await history.locator('.el-table__row').count(), deployments.filter(row => row.projectId === 'project-0').length)
      await page.keyboard.press('Escape')
      await history.waitFor({ state: 'hidden' })
      await page.getByRole('button', { name: /^打开终端/ }).click()
      await page.locator('.terminal-grid .term-pane.is-focused').getByText('personnel-plm', { exact: true }).waitFor()
      for (const [flag, message] of [['__overviewFailTerminal', '终端状态读取失败'], ['__overviewFailHistory', '发布历史读取失败']]) {
        await navigate('插件中心')
        await page.evaluate(key => { window[key] = true }, flag)
        await navigate('项目')
        const alert = page.locator('.project-detail-panel .el-alert').filter({ hasText: message })
        await alert.waitFor()
        await page.evaluate(key => { window[key] = false }, flag)
        await alert.getByRole('button', { name: '重试' }).click()
        await alert.waitFor({ state: 'hidden' })
      }
      assert.equal(await page.getByRole('button', { name: '新建项目', exact: true }).count(), 1)
      await page.getByRole('button', { name: '新建项目', exact: true }).click()
      const create = page.getByRole('dialog', { name: '新建项目' })
      await create.waitFor()
      assert.equal(await create.getByPlaceholder('输入项目名称').inputValue(), '')
      await page.keyboard.press('Escape')
      await create.waitFor({ state: 'hidden' })
      interactions.push('全部发布、打开项目终端、读取失败重试和新建入口')
      const pages = [['插件中心', 'plugins'], ['一键填报', 'fillreport'], ['一键请假', 'leave'], ['快捷导航', 'navigation'],
        ['项目', 'projects'], ['终端工作台', 'terminal'], ['部署', 'deploy'], ['设置', 'settings']]
      for (const theme of ['light', 'dark']) {
        await navigate('设置')
        await page.locator('.l-acc-head').filter({ hasText: '界面偏好' }).click()
        await page.getByRole('button', { name: theme === 'dark' ? '深色' : '浅色', exact: true }).click()
        for (const [width, height] of [[1440, 900], [1280, 720], [1080, 700]]) {
          await page.setViewportSize({ width, height })
          for (const [label, name] of pages) {
            await navigate(label)
            if (name === 'settings') {
              const sections = page.locator('.l-acc-head')
              assert.equal(await sections.count(), 6)
              for (const section of await sections.all()) {
                const title = await section.locator('.l-acc-name').textContent()
                await section.click()
                assert.equal(await page.locator('#setting-title').textContent(), title)
                await capture('settings-' + title, theme, width, height)
              }
            } else {
              await capture(name, theme, width, height)
            }
          }
        }
      }
      for (const [width, height] of [[1920, 1080], [2560, 1440]]) {
        await page.setViewportSize({ width, height })
        for (const [label, name] of pages.filter(([, key]) => ['plugins', 'projects', 'terminal', 'deploy'].includes(key))) {
          await navigate(label)
          await capture(name, 'dark', width, height)
        }
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    await navigate('部署')
    const historyTable = page.locator('.deploy-card-history')
    const clearHistory = historyTable.getByRole('button', { name: '清空发布历史', exact: true })
    await historyTable.getByText('3 分 5 秒', { exact: true }).waitFor()
    await historyTable.getByRole('columnheader', { name: '耗时' }).click()
    const durations = historyTable.locator('.el-table__row td:nth-child(3)')
    assert.deepEqual(await durations.allTextContents(), ['不足 1 秒', '42 秒', '1 分 0 秒', '3 分 5 秒'], '发布耗时按毫秒数排序、按分秒展示')
    await clearHistory.click()
    const clearDialog = page.getByRole('dialog', { name: '清空历史', exact: true })
    await clearDialog.getByText(/确认清空环境「测试环境」/).waitFor()
    await clearDialog.getByRole('button', { name: '取消', exact: true }).click()
    await clearDialog.waitFor({ state: 'hidden' })
    assert.equal(await durations.count(), 4, '取消清空保留历史记录')
    await page.evaluate(async () => {
      const { beginDeployRun } = await import('/src/store.js')
      const run = beginDeployRun('project-0', 'deploy', '测试环境')
      run.startedAt -= 12500
      run.stages = { check: { status: 'success', durationMs: 300 }, package: { status: 'running', durationMs: 0 } }
      run.packageCount = 42
    })
    await page.locator('.run-live').waitFor()
    assert.equal(await page.locator('.run-live-copy strong').textContent(), '项目打包', '发布运行态显示当前阶段')
    assert.equal(await page.locator('.run-live-copy').textContent().then(text => text.includes('已处理 42 个文件')), true, '发布运行态显示真实阶段进度')
    assert.equal(await page.locator('.stages').count(), 0, '运行中以加载动画代替阶段列表')
    if (!deployFlowOnly) await capture('deploy-running', 'dark', 1440, 900)
    await page.evaluate(async () => {
      const { deployRunFor, finishDeployRun } = await import('/src/store.js')
      finishDeployRun(deployRunFor('project-0'), { status: 'canceled' })
    })
    await page.locator('.stages').waitFor()
    interactions.push('发布运行态加载动画与完成后阶段明细')
    await page.evaluate(async () => { const { selectProject } = (await import('/src/composables/useProjects.js')).useProjects(); selectProject('project-0') })
    await page.getByRole('button', { name: '部署设置', exact: true }).click()
    const drawer = page.locator('.deploy-config-drawer')
    const deploymentName = drawer.locator('.f-row .el-input__inner').first()
    await deploymentName.fill('未保存部署草稿')
    await page.keyboard.press('Escape')
    await page.locator('.topbar-project-select').click()
    await page.getByRole('option', { name: projects[1].name, exact: true }).click()
    await historyTable.getByText('暂无发布记录', { exact: true }).waitFor()
    assert(await clearHistory.isDisabled(), '没有发布历史时禁用清空按钮')
    await page.locator('.topbar-project-select').click()
    await page.getByRole('option', { name: projects[0].name, exact: true }).click()
    await historyTable.getByText('3 分 5 秒', { exact: true }).waitFor()
    await page.locator('.version-summary').getByText('按发布记录', { exact: true }).waitFor()
    await clearHistory.click()
    await clearDialog.getByRole('button', { name: '确定', exact: true }).click()
    await historyTable.getByText('暂无发布记录', { exact: true }).waitFor()
    await page.locator('.online-version').getByText('线上 未知', { exact: true }).waitFor()
    assert.equal(await page.locator('.version-summary').getByText('按发布记录').count(), 0, '清空后不再引用已删除的版本')
    await page.getByRole('button', { name: '部署设置', exact: true }).click()
    assert.equal(await deploymentName.inputValue(), '未保存部署草稿', '切换项目保留部署草稿')
    const requestId = await page.evaluate(async () => {
      const { beginDeployRun } = await import('/src/store.js')
      return beginDeployRun('project-0', 'deploy', '测试环境').requestId
    })
    assert.equal(await deploymentName.evaluate(input => !!input.closest('[inert]')), true, '已打开设置在任务运行中不可编辑')
    assert.equal(await drawer.getByRole('button', { name: '保存部署设置', exact: true }).isDisabled(), true, '任务运行中禁止保存')
    assert.equal(await page.getByRole('button', { name: 'AI 部署助手', exact: true }).isDisabled(), true, '任务运行中禁止套用其他方案')
    await page.evaluate(requestId => window.__uiEmitDeployDone({ projectId: 'project-0', runId: 'test-run', requestId,
      record: { projectId: 'project-0', targetId: 'test', projectName: '隔离项目', status: 'canceled', type: 'deploy' },
    }), requestId)
    assert.equal(await deploymentName.inputValue(), '未保存部署草稿', '完成事件重载不覆盖未保存设置')
    await page.keyboard.press('Escape')
    await navigate('项目')
    await navigate('部署')
    await page.getByRole('button', { name: '部署设置', exact: true }).click()
    assert.equal(await deploymentName.inputValue(), '未保存部署草稿', '离开部署页后返回仍保留草稿')
    await drawer.getByRole('button', { name: '保存部署设置', exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('.deploy-page .bar .el-tag--warning'))
    await page.getByRole('button', { name: '部署设置', exact: true }).click()
    assert.equal(await deploymentName.inputValue(), '未保存部署草稿', '保存后使用落盘配置')
    await deploymentName.fill('应取消的临时修改')
    await drawer.getByRole('button', { name: '取消', exact: true }).click()
    await page.getByRole('button', { name: '部署设置', exact: true }).click()
    assert.equal(await deploymentName.inputValue(), '未保存部署草稿', '取消恢复打开时的配置')
    // 恢复本段夹具，避免保存名称影响后续其他页面的固定项目测试。
    await deploymentName.fill(projects[0].name)
    await drawer.getByRole('button', { name: '保存部署设置', exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('.deploy-page .bar .el-tag--warning'))
    await page.getByRole('button', { name: /线上 / }).click()
    await page.locator('.rollback-select').click()
    await page.getByRole('option', { name: '1.4.96', exact: true }).click()
    await page.getByRole('button', { name: '回滚到此版本', exact: true }).click()
    await page.getByRole('dialog', { name: '确认回滚', exact: true }).getByRole('button', { name: '回滚', exact: true }).click()
    await page.getByText('隔离回滚健康检查失败，已恢复原服务', { exact: true }).waitFor()
    interactions.push('部署草稿跨项目和导航保留、运行期间禁用配置、完成事件保护及回滚错误提示')
    if (deployFlowOnly) {
      assert.deepEqual(await page.evaluate(() => window.__uiUnknown), [], '部署检查不能出现未建模 IPC')
      assert.deepEqual(errors, [], '部署检查不能出现运行时错误')
      console.log('通过：发布耗时分秒与排序、清空确认和禁用状态、部署草稿、运行期保护、完成刷新、保存和失败回滚提示')
      return
    }
    await navigate('一键填报')
    await page.getByRole('tab', { name: '禅道工时' }).click()
    await page.getByText('按项目分配', { exact: true }).click()
    await page.getByRole('button', { name: /生成报告|重新生成/ }).click()
    await page.locator('.fill-summary').waitFor()
    await capture('fillreport-generated', 'dark', 1440, 900)
    const firstProject = page.locator('.prow').filter({ hasText: 'Personnel PLM' })
    await firstProject.locator('.pcheck').click()
    await page.waitForFunction(() => document.querySelector('.summary-metrics strong')?.textContent.includes('3.00'))
    await firstProject.locator('.pcheck').click()
    await page.waitForFunction(() => document.querySelector('.summary-metrics strong')?.textContent.includes('8.00'))
    const unboundProject = page.locator('.prow').filter({ hasText: '内部 API 服务' })
    await unboundProject.locator('.pcheck').click()
    await page.getByText('1 个项目待关联任务', { exact: true }).waitFor()
    assert(await page.getByRole('button', { name: '预览提交', exact: true }).isDisabled(), '未绑定项目阻止预览')
    assert(await page.getByRole('button', { name: '提交禅道工时', exact: true }).isDisabled(), '未绑定项目阻止写入')
    await unboundProject.locator('.bind-button').click()
    await page.getByRole('textbox', { name: '搜索禅道任务' }).fill('1042')
    assert.equal(await page.locator('.bind-task').count(), 1, '绑定抽屉搜索真实任务')
    await page.screenshot({ path: path.join(OUTPUT, 'dark-fill-bind-drawer.png') })
    await page.keyboard.press('Escape')
    interactions.push('工时汇总、未关联项目限制与绑定抽屉检索')
    unknown.push(...await page.evaluate(() => window.__uiUnknown))
    await page.reload()
    await page.locator('.projects-page').waitFor()
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark', '主题在重载后恢复')
    unknown.push(...await page.evaluate(() => window.__uiUnknown))
    assert.deepEqual(unknown, [], '所有测试 IPC 都应明确建模')
    assert.deepEqual(errors, [], '页面不能发生运行时错误')
    assert.deepEqual(externalRequests, [], '测试不能访问外部服务')
    fs.writeFileSync(path.join(OUTPUT, 'verification.json'), JSON.stringify({ timestamp: new Date().toISOString(), checks, interactions, errors, unknown, externalRequests, screenshots: checks.length + 1 }, null, 2))
    console.log(`通过：${checks.length} 个页面/主题/尺寸检查，项目、终端、部署、填报关联与主题重载；截图：${OUTPUT}`)
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(OUTPUT, 'failure.png') }).catch(() => {})
      unknown.push(...await page.evaluate(() => window.__uiUnknown || []).catch(() => []))
    }
    fs.writeFileSync(path.join(OUTPUT, 'verification.json'), JSON.stringify({ timestamp: new Date().toISOString(), failure: error.message, checks, interactions, errors, unknown, externalRequests }, null, 2))
    throw error
  } finally {
    if (browser) await browser.close().catch(() => {})
    server.kill()
    if (errors.length) console.error(JSON.stringify(errors, null, 2))
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
