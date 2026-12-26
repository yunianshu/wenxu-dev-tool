import { reactive } from 'vue'

/** 跨视图共享状态 */
export const state = reactive({
  /** 个人项目：AI、活动报告与部署共享的统一上下文 */
  projects: {
    items: [],
    currentId: '',
    loading: false,
  },
  /** 扫描发现的全部仓库（含 info，跨视图保留） */
  discoveredRepos: [],
  /** Git 扫描全局状态（启动预热/手动扫描共用，工作台实时展示进度） */
  scan: {
    scanning: false,    // 目录扫描进行中（预热或设置页手动扫描）
    scanned: 0,         // 已检查目录数
    collecting: false,  // 启动预热：预收集今日提交进行中
    collectDone: 0,
    collectTotal: 0,
    warmupDone: false,  // 启动预热已完成（失败也置位）：仓库列表自此权威
  },
  /** 应用配置 */
  config: {
    roots: [],
    excludes: [],
    identities: [],
    defaultFillMode: 'hanprint',
    ai: {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: '',
      temperature: 0.7,
    },
    zentao: {
      baseUrl: '',
      account: '',
      workStart: '08:30',
      lunchStart: '12:00',
      lunchEnd: '13:00',
    },
    hanprint: {
      baseUrl: '',
      clientId: '1',
      account: '',
    },
  },
  /** 应用外壳状态：沉浸全屏由主进程窗口全屏驱动 */
  ui: {
    fullscreen: false,
    /** 界面主题：浅色与黑色，与终端自身的 ANSI 调色板独立。 */
    theme: 'light',
    /** 侧栏是否收起（收起后只显示图标）。纯外观偏好，由主进程 ui-prefs.json 持久化 */
    sidebarCollapsed: false,
    /** 终端字号（px）。同上，纯外观偏好；不同人看终端的舒适字号差别不小 */
    terminalFontSize: 13,
    /** 单个本机字体名称；空字符串沿用默认等宽字体回退栈。 */
    terminalFontFamily: '',
    /** 上次选中的项目：启动恢复选中用，切项目时由 useProjects 写回 ui-prefs.json */
    lastProjectId: '',
    /** 内置插件选择与启动页。偏好读取完成前不挂载业务页面。 */
    workspace: null,
    /** 外壳（含顶栏插槽）是否已挂载进文档。初始挂载期间根元素还没进 document，
     *  document.querySelector 找不到顶栏插槽，投递页头的 Teleport 会失败 */
    shellMounted: false,
  },
  /** 报告生成过程（跨视图保留，切换 tab 不中断） */
  report: {
    phase: 'idle', // idle | scanning | collecting | done
    scanProgress: { scanned: 0 },
    collectProgress: { done: 0, total: 0 },
    rawCommits: [],
    /** rawCommits 实际对应的收集范围（until 为排他上界）。报告页与 AI 页共用
     *  rawCommits，展示、复制与导出必须以此范围为准，避免数据与标题错标 */
    collectedRange: null, // { since, until, repoPaths: string[] }
  },
  /** 终端工作台（内嵌多窗格终端）：pane 进程在主进程常驻，窗格列表也必须跨视图保留——
   *  切页只卸载终端视图，窗格身份（哪个窗格对应哪条会话）要活得和会话一样久。
   *  只在视图内维护的话，切页回来窗格会认不回自己的会话；同一个项目可以开多个窗格，
   *  认错就会两屏共用一条 pty（输出互串） */
  terminal: {
    /** 窗格列表：{ paneId, projectId, projectName, cwd, shellId, sessionId, ... } */
    panes: [],
    // 拼图与会话一同保留，切页时不重置手动调好的比例。
    gridMode: 'auto',
    columnWidths: [1],
    rowHeights: [1],
    activeIndex: 0,
    /** 当前聚焦窗格对应的项目（用于顶栏/其他页面展示上下文） */
    focusedProjectId: '',
    /** 从项目页跳转过来时要聚焦的项目（视图挂载时消费一次） */
    pendingFocusProjectId: '',
  },  /** AI 聊天状态（跨视图保留，切换 tab 不丢失对话） */
  chat: {
    messages: [], // [{ role: 'user'|'assistant', content }]
    streaming: false,
  },
  /** 一键部署（OneDeploy）运行状态（跨视图保留，切换 tab 不中断进度/日志） */
  deploy: {
    projects: [],
    currentProjectId: '',
    runs: new Map(),
    onlineVersions: new Map(),
    pendingTarget: null, // 项目发布详情的单次环境选择，不改变项目默认配置
    configDrafts: {}, // 部署设置草稿按项目在内存保留；不把凭据写入普通磁盘缓存
  },
  /** 北森一键请假：切换视图保留方案、执行状态与提交结果。 */
  leave: {
    options: { since: '', until: '', rangeMode: 'month', workStart: '08:30', workEnd: '17:30' },
    plan: null,
    results: [],
    running: false,
    replanning: false,
    invalidated: false,
    submitting: false,
    submitStartedAt: 0, // 本次提交开始时刻（加载层按它显示已用时，切换视图后仍准确）
    consumed: false,
    error: '',
  },
  /** 一键填报状态，切换方式或离开页面时保留各自的草案 */
  fillReport: {
    manualDrafts: {}, // 按填报平台、账号和日期隔离手动草稿，退出应用后清空
    plans: { hanprint: null, zentao: null, combined: null },
    date: '', // 填报日期 YYYY-MM-DD
    startTime: '', // 实际上班时间 HH:MM（空则用设置页默认）
    startTimePickedFor: '', // 手动选择上班时间时所在的填报日期；该日期内不再被北森首打卡覆盖
    startTimeAuto: null, // { date, card }：当前上班时间由北森首打卡自动带出（card 为首打卡 HH:MM）；null=非自动值
    endTime: '', // 下班/加班结束时间 HH:MM（空则取点击生成报告的时刻；早于上班时间按次日跨夜）
    selectedIdsByPlatform: { hanprint: null, zentao: null, combined: null }, // null 时默认勾选当天有提交的项目
    running: false, // 生成或重算进行中
    submitting: false,
  },
})

export function hasPlugin(id) {
  return state.ui.workspace?.enabled.includes(id) ?? false
}

/** 配置入口和分步向导共用可见性规则，隐藏时不清除原有配置。 */
export function hasSetting(key) {
  if (key === 'fill') return hasPlugin('fillreport')
  if (key === 'ai') return hasPlugin('deploy')
  if (key === 'git' || key === 'identity') return hasPlugin('projects') || (hasPlugin('fillreport') && state.projects.items.length > 0)
  if (key === 'projects') return hasPlugin('projects')
  return true
}

export function pluginBusy(id) {
  if (id === 'leave') return state.leave.running || state.leave.submitting
  if (id === 'fillreport') return state.fillReport.running || state.fillReport.submitting
  if (id === 'deploy') return [...state.deploy.runs.values()].some(run => run.running)
  return false
}

const idleDeployRun = Object.freeze({
  id: '', running: false, queued: false, type: '', targetName: '', requestedVersion: '', status: '',
  startedAt: 0, finishedAt: 0, stages: {}, logs: [],
  packageCount: 0, uploadPercent: 0, datasyncPercent: 0,
})

export function deployRunFor(projectId) {
  return state.deploy.runs.get(projectId) || idleDeployRun
}

export function beginDeployRun(projectId, type, targetName, requestedVersion = '') {
  const requestId = crypto.getRandomValues(new Uint32Array(3)).join('-')
  state.deploy.runs.set(projectId, {
    ...idleDeployRun, requestId, type, targetName, requestedVersion, running: true, startedAt: Date.now(), stages: {}, logs: [],
  })
  return state.deploy.runs.get(projectId)
}

export async function submitDeployRun(projectId, targetId, targetName, releasePlan) {
  if (deployRunFor(projectId).running) return { ok: false, error: '该项目已有部署任务进行中' }
  const requestedVersion = releasePlan?.versionOverride || releasePlan?.expectedVersion || ''
  const operation = beginDeployRun(projectId, 'deploy', targetName, requestedVersion)
  let result
  try {
    result = await window.gitReport.deployRun(projectId, targetId, operation.requestId, releasePlan)
    return result
  } catch (error) {
    return { ok: false, error: error.message || String(error) }
  } finally {
    finishDeployRun(operation, result?.record)
  }
}

export function deployEventRun({ projectId, runId, requestId, cleanup }) {
  const run = state.deploy.runs.get(projectId)
  if (!run || run.requestId !== requestId || !runId || (run.id && run.id !== runId)) return null
  // 仅允许本次发布的后台清理结果补写日志，禁止旧任务串入下一次发布。
  if (!run.running && !(cleanup && run.id === runId && run.status === 'success')) return null
  run.id = runId
  return run
}

export function finishDeployRun(run, record) {
  if (!run?.running) return
  run.running = false
  run.queued = false
  if (!record) {
    run.startedAt = 0
    return
  }
  run.status = record.status
  run.finishedAt = record.finishedAt || Date.now()
  if (record.stages) run.stages = record.stages
  // 环境同步在版本已切换（record.deployed）时线上版本即已变化，即使后续数据同步失败
  const switched = record.type === 'promote' ? record.deployed === true : record.status === 'success'
  if ((record.type === 'deploy' || record.type === 'rollback' || record.type === 'promote') && switched) {
    // 回滚指向已有实例，回滚操作的记录 ID 不能代替原发布记录 ID。
    const recordId = record.type === 'rollback' ? undefined : record.id
    setDeployOnlineVersion(record.projectId, record.targetId, record.releaseId || record.version, recordId)
  }
}

/** 核对具体历史行时，还要匹配本次切换的记录。历史未刷新或未落盘时不能误标旧行。 */
export function deployOnlineVersion(projectId, targetId, recordId) {
  const current = state.deploy.onlineVersions.get(JSON.stringify([projectId, targetId]))
  if (!current?.verified || (recordId && current.recordId && current.recordId !== recordId)) return ''
  return current.version
}

export function setDeployOnlineVersion(projectId, targetId, version, recordId) {
  const key = JSON.stringify([projectId, targetId])
  const prior = state.deploy.onlineVersions.get(key)
  // 查询失败（null）只撤销核实状态，换服务器或清空目录（空串）才移除记录归属。
  if (version === null && prior?.recordId) {
    prior.verified = false
    return
  }
  if (!version) {
    state.deploy.onlineVersions.delete(key)
    return
  }
  // 服务器仅返回目录名。同一目录的再次查询不能抹掉已知的记录归属。
  state.deploy.onlineVersions.set(key, { version, verified: true, recordId: recordId || (prior?.version === version ? prior.recordId : '') })
}
