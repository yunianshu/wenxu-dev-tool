/** 部署表单与历史展示的共享工厂/格式化工具（DeployView 与 deploy 子组件共用） */

export function genId() {
  return `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

export function emptyTarget() {
  return {
    id: genId(),
    name: '环境 1',
    serverId: '',
    server: {
      host: '', port: 22, username: 'root', authType: 'password', keyPath: '',
      secret: '', clearSecret: false, passphrase: '', clearPassphrase: false,
      secretConfigured: false, secretMasked: '', passphraseConfigured: false,
    },
    remotePath: '',
    health: { strategy: 'auto', enabled: true, url: '', timeout: 90, interval: 3 },
    // 数据库备份按环境独立配置：测试/生产是不同实例，容器名与库名必然不同
    db: { strategy: 'auto', enabled: false, type: 'postgres', container: '', name: '', user: '', keepBackups: null },
    openclaw: { enabled: false, container: '', pluginDir: '', skillDir: '', home: '/root/.openclaw', workspace: '/root/.openclaw/workspace' },
    dataSync: {
      enabled: false, localDir: 'data', remoteDir: 'shared/data',
      importMode: 'none', importCommand: '', importUser: '',
      importSecret: '', clearImportSecret: false, importSecretConfigured: false, importSecretMasked: '',
    },
  }
}

export function emptyProject() {
  const t = emptyTarget()
  return {
    id: '',
    name: '',
    localPath: '',
    version: { strategy: 'auto', manual: '' },
    // 配置方式：quick = 极简配置（只填服务器选择/服务器项目地址/是否同步本地数据，
    // 其余发布时按项目自动生成）；manual = 完整配置
    configMode: 'quick',
    // 部署形态：docker = Compose 编排；script = 项目自带脚本（发布包 + upgrade.sh）
    deployMode: 'auto',
    productionTargetId: '',
    defaultTargetId: '',
    autoDeploy: { port: 0 },
    composeFile: 'docker-compose.yml',
    // 与主进程 normalizeProject 的默认值镜像：docker 形态发布副本凭证校验，默认关；服务器镜像构建时限，0 为不限
    docker: { requireReleaseEvidence: false, prepareCommand: '', prepareTimeoutSec: 900, buildTimeoutMin: 0 },
    scriptMode: { artifactDir: 'release', upgradeScript: 'upgrade.sh', bootstrapJava: false, bootstrapPgdump: false, packageCommand: '', packageTimeoutSec: 900, autoBumpVersion: true, autoReleaseNotes: true },
    deploy: {
      backupCode: true, autoRollback: true, deleteUploadAfterSuccess: true,
      archiveOutput: false,
      keepReleases: 10, keepBackups: 10,
    },
    targets: [t],
  }
}

export function preferredDeployTarget(project, preferredId = '') {
  const targets = project?.targets || []
  return targets.find((target) => preferredId && target.id === preferredId)
    || targets.find((target) => target.id === project.defaultTargetId)
    || targets.find((target) => target.id === project.productionTargetId)
    || targets.find((target) => target.server?.host)
    || targets[0]
}

export function publishBlocker(project, target, version, { dirty = false, busy = false, checkingVersion = false } = {}) {
  if (busy) return '该项目已有部署任务进行中'
  if (dirty) return '请先保存部署设置中的修改'
  if (!project?.id || !project.name) return '请先保存项目'
  if (!project.localPath) return '请先在部署设置中填写项目目录'
  if (!target?.server?.host) return '请先选择并配置部署服务器'
  if (project.configMode === 'quick' || project.deployMode !== 'auto') {
    if (!target.remotePath) return '请先配置部署目录'
    if (!version && !checkingVersion) return '请先识别或设置发布版本'
  }
  return ''
}

/** 刷新共享连接时，同时使旧服务器的运行探测失效；手动项目策略保持不变。 */
export function refreshTargetServer(target, server, autoMode) {
  const old = target.server || {}
  if (autoMode && (old.host !== server.host || Number(old.port || 22) !== Number(server.port || 22) || old.username !== server.username)) {
    target.remotePath = ''
    delete target.autoSudo
    delete target.autoHealth
    delete target.autoDb
  }
  target.server = { ...server }
  delete target.server.projects
}

export function fmtTime(t) {
  if (!t) return '—'
  const d = new Date(t)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function fmtDur(ms) {
  if (!ms) return '—'
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

export function fmtHistoryDuration(ms) {
  const duration = Number(ms)
  if (!Number.isFinite(duration) || duration <= 0) return '—'
  if (duration < 1000) return '不足 1 秒'
  const seconds = Math.floor(duration / 1000)
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`
}

/** 运行计时（发布进行中的秒级刷新）：mm:ss，超过 1 小时补 h:mm:ss */
export function fmtElapsed(ms) {
  const total = Math.max(0, Math.floor((ms || 0) / 1000))
  const p = (n) => String(n).padStart(2, '0')
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`
}
