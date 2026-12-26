// 内置插件只能从这里加载，个人偏好只保存 ID，不接受任意脚本或路径。
export const pluginGroups = [
  {
    id: 'office', label: '日常办公',
    items: [
      { id: 'fillreport', label: '一键填报', icon: 'Clock', summary: '汉印、禅道工时与双平台联报', load: () => import('../views/FillReportView.vue') },
      { id: 'leave', label: '一键请假', icon: 'Calendar', summary: '北森出勤、请假申请与记录', load: () => import('../views/LeaveView.vue') },
      { id: 'navigation', label: '快捷导航', icon: 'Compass', summary: '常访站点、书签与自定义专栏', load: () => import('../views/ChromeNavigationView.vue') },
    ],
  },
  {
    id: 'development', label: '项目与研发',
    items: [
      { id: 'projects', label: '项目', icon: 'FolderOpened', summary: '本地目录、Git 活动与项目备注', load: () => import('../views/ProjectsView.vue') },
      { id: 'terminal', label: '终端工作台', icon: 'Monitor', summary: '多窗格终端与会话恢复', load: () => import('../views/TerminalWorkbenchView.vue') },
      { id: 'deploy', label: '部署', icon: 'Upload', summary: '环境配置、版本发布与回滚', load: () => import('../views/DeployView.vue') },
    ],
  },
]
export const plugins = pluginGroups.flatMap(group => group.items)

/** 旧用户按项目情况初始化一次。空数组表示主动移除了所有插件。 */
export function resolveWorkspace(saved, hasProjects = false) {
  const configured = Array.isArray(saved?.enabled)
  const defaults = hasProjects ? plugins : pluginGroups[0].items
  const enabled = (configured ? plugins.filter(item => saved.enabled.includes(item.id)) : defaults).map(item => item.id)
  const start = configured ? saved.start : hasProjects ? 'projects' : 'plugins'
  return { enabled, start: enabled.includes(start) ? start : 'plugins' }
}
