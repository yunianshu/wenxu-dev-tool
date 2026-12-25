/**
 * 初始化配置就绪度评估：供工作台空态配置清单与设置就绪状态共用，
 * 避免两处各自判断哪些项已配好、哪些需要重新填写。
 */
export function buildSetupStatus(state) {
  const cfg = state?.config || {}
  const ai = cfg.ai || {}
  const hp = cfg.hanprint || {}
  const zt = cfg.zentao || {}
  const roots = Array.isArray(cfg.roots) ? cfg.roots : []
  const identities = Array.isArray(cfg.identities) ? cfg.identities : []
  const projects = Array.isArray(state?.projects?.items) ? state.projects.items : []
  const repos = Array.isArray(state?.discoveredRepos) ? state.discoveredRepos : []

  const aiKeyReady = Boolean(ai.keyConfigured && !ai.keyNeedsReentry)
  const aiReady = Boolean(ai.baseUrl && ai.model && aiKeyReady)
  const hpReady = Boolean(hp.baseUrl && hp.account && hp.pwdConfigured && !hp.pwdNeedsReentry)
  const ztReady = Boolean(zt.baseUrl && zt.account && zt.pwdConfigured && !zt.pwdNeedsReentry)
  const needsReentry = Boolean(ai.keyNeedsReentry || hp.pwdNeedsReentry || zt.pwdNeedsReentry)

  const items = [
    {
      id: 'git',
      title: 'Git 代码目录',
      required: true,
      done: roots.length > 0,
      warning: false,
      summary: roots.length
        ? `已添加 ${roots.length} 个目录${repos.length ? ` · 发现 ${repos.length} 个仓库` : ''}`
        : '尚未添加根目录',
      desc: '扫描本地 Git 仓库，用于活动采集与一键转为项目。',
      actionLabel: roots.length ? '管理目录' : '去添加',
      target: { section: 'git', view: 'activity-sources' },
    },
    {
      id: 'identity',
      title: '个人 Git 身份',
      required: true,
      done: identities.length > 0,
      warning: false,
      summary: identities.length
        ? `已配置 ${identities.length} 个账号`
        : '尚未配置',
      desc: '用于从提交记录中筛选出你本人的工作内容，支持多账号。',
      actionLabel: identities.length ? '查看身份' : '去配置',
      target: { section: 'identity', view: 'settings-identity' },
    },
    {
      id: 'projects',
      title: '创建或导入项目',
      required: true,
      done: projects.length > 0,
      warning: false,
      summary: projects.length ? `已有 ${projects.length} 个项目` : '尚未创建项目',
      desc: '在「项目」中新建，或在扫描到 Git 仓库后一键转换为项目。',
      actionLabel: projects.length ? '查看项目' : '去创建',
      target: { section: null, view: 'projects' },
    },
    {
      id: 'fill',
      title: '一键填报账号',
      required: false,
      done: hpReady || ztReady,
      warning: Boolean(hp.pwdNeedsReentry || zt.pwdNeedsReentry),
      summary: hp.pwdNeedsReentry || zt.pwdNeedsReentry
        ? '需重新输入密码'
        : hpReady && ztReady
          ? '汉印 + 禅道均已就绪'
          : hpReady
            ? '汉印账号已就绪'
            : ztReady
              ? '禅道账号已就绪'
              : '未配置（可选）',
      desc: '按需配置汉印或禅道工时账号，只用哪个就配哪个。',
      actionLabel: hpReady || ztReady ? '调整配置' : '去配置',
      target: { section: 'fill', view: 'fill-settings' },
    },
    {
      id: 'ai',
      title: 'AI 服务',
      required: false,
      done: aiReady,
      warning: Boolean(ai.keyNeedsReentry),
      summary: ai.keyNeedsReentry
        ? '需重新输入 API Key'
        : aiReady
          ? `${ai.model} 已就绪`
          : '未配置（可选）',
      desc: '用于 AI 部署助手等智能能力，支持 DeepSeek、OpenAI、Ollama 等。',
      actionLabel: aiReady ? '调整配置' : '去配置',
      target: { section: 'ai', view: 'settings-ai' },
    },
  ]

  const requiredItems = items.filter((item) => item.required)
  const requiredDoneCount = requiredItems.filter((item) => item.done).length
  const doneCount = items.filter((item) => item.done).length

  return {
    items,
    doneCount,
    totalCount: items.length,
    requiredDoneCount,
    requiredTotalCount: requiredItems.length,
    allRequiredDone: requiredDoneCount === requiredItems.length,
    needsReentry,
  }
}

/** 启动时是否自动弹出首次引导：仅全新无项目且必填项未配齐时自动弹，已有项目后不再打扰。 */
export function shouldAutoOpenWizard(state, dismissed) {
  if (dismissed) return false
  const projects = Array.isArray(state?.projects?.items) ? state.projects.items : []
  if (projects.length) return false
  return !buildSetupStatus(state).allRequiredDone
}
