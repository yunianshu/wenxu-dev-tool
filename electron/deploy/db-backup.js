/**
 * 数据库备份管理 —— 列出服务器 backups/ 下的数据库备份，并把某个备份恢复到当前库。
 * 恢复是高危操作：编排全程写部署日志并记入发布历史，经 withRun 与其他任务互斥。
 */
const ssh = require('./ssh-service')
const automatic = require('./auto-deploy')
const { withRun, activeRuns } = require('./deploy-runner')
const { databaseFor, quoteArg } = require('./deploy-config')
const { connectProjectTarget, connectTarget } = require('./remote-session')
const { dbSudo, readPostgresNames, replaceDatabaseWithSql } = require('./database-ops')

/** 校验数据库备份文件名（防路径注入：仅允许 db_ 前缀 + 安全字符） */
function assertDbBackupName(fileName) {
  if (typeof fileName !== 'string' || !/^db_[\w.-]+\.sql$/.test(fileName)) {
    throw new Error(`非法的备份文件名：${fileName}`)
  }
}

/** 使用项目自己的数据库策略；自动识别结果不要求用户填写容器名和库名。 */
function requireDbConfig(project, target, forRestore = false) {
  const d = databaseFor(project, target)
  const env = (target && target.name) || '当前环境'
  if (!d.enabled) throw new Error(`[${env}] 未启用「发布前备份数据库」${d.reason ? `：${d.reason}` : '，请先发布以识别数据库，或在部署设置中配置数据库信息'}`)
  if (!['postgres', 'mysql'].includes(d.type)) throw new Error(`[${env}] 数据库类型不支持备份管理`)
  if (forRestore && d.type !== 'postgres') throw new Error(`[${env}] MySQL 备份可以查看；当前仅支持 PostgreSQL 备份恢复`)
  if (!String(target.remotePath || '').trim()) throw new Error(`[${env}] 尚无已部署目录，请先完成发布`)
  const auto = project.deployMode === 'auto' && (target.db?.strategy || 'auto') === 'auto'
  if (auto) {
    const service = String(d.service || '').trim()
    if (!/^[a-zA-Z0-9_.-]+$/.test(service)) throw new Error(`[${env}] 自动识别的数据库服务无效，请重新发布以更新识别结果`)
    return { ...d, auto: true, service }
  }
  // 列表只读备份目录，不依赖容器仍在运行或完整的恢复参数。
  if (!forRestore) return d
  const container = String(d.container || '').trim()
  const name = String(d.name || '').trim()
  const user = String(d.user || 'postgres').trim()
  if (!container || !name) throw new Error(`[${env}] 数据库容器名或库名未配置`)
  if (!/^[a-zA-Z0-9_.-]+$/.test(container)) throw new Error(`[${env}] 数据库容器名含非法字符`)
  if ([name, user].some((value) => !value || /[\x00-\x1f\x7f]/.test(value))) throw new Error(`[${env}] 数据库名称或用户无效`)
  return { ...d, container, name, user, auto: false }
}

/** 标签同时限定项目和服务；多副本不能猜测要恢复哪一个数据库。 */
async function resolveRestoreDb(conn, project, target, db) {
  if (!db.auto) return db
  const docker = `${dbSudo(project, target)}docker`
  const result = await ssh.exec(conn, `${docker} ps -q --filter ${quoteArg(`label=com.docker.compose.project=${automatic.identity(project, target.id)}`)} --filter ${quoteArg(`label=com.docker.compose.service=${db.service}`)} --filter status=running`)
  const ids = (result.stdout || '').trim().split(/\s+/).filter(Boolean)
  if (result.code !== 0 || ids.length !== 1 || !/^[a-f0-9]{12,64}$/.test(ids[0])) {
    throw new Error('无法唯一定位当前项目的运行中数据库容器，请检查服务状态后重试')
  }
  return { ...db, container: ids[0], ...(await readPostgresNames(conn, docker, ids[0])) }
}

/** 列出服务器 backups/ 下的数据库备份（按时间倒序） */
async function listDbBackups(projectId, targetId) {
  const { project, target, conn } = await connectTarget(projectId, targetId)
  const home = target.remotePath
  try {
    requireDbConfig(project, target)
    const res = await ssh.exec(conn,
      // glob 展开为全路径，awk 内取 basename；$5=大小 $6/$7=日期时间
      `${dbSudo(project, target)}ls -lht --time-style=+%Y-%m-%d\\ %H:%M ${quoteArg(ssh.remoteJoin(home, 'backups'))}/db_*.sql 2>/dev/null | awk '{n=split($8,a,"/"); print $5, $6, $7, a[n]}'`)
    const backups = (res.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = l.match(/^(\S+)\s+(\S+)\s+(\S+)\s+(db_[\w.-]+\.sql)$/)
      return m ? { size: m[1], time: `${m[2]} ${m[3]}`, fileName: m[4] } : null
    }).filter(Boolean)
    return { backups }
  } finally {
    ssh.close(conn)
  }
}

/**
 * 恢复数据库备份（高危操作，编排全程写部署日志并记入发布历史）：
 *   保底备份当前库 → 暂存库导入与切换 → 重启同 Compose 项目的容器。
 * 保底备份失败则中止——绝不覆盖「唯一可能完好的当前数据」。
 */
async function restoreDbBackup(projectId, targetId, fileName, requestId) {
  if (activeRuns.has(projectId)) throw new Error('该项目已有发布任务进行中，请等待完成或取消')
  assertDbBackupName(fileName)
  return withRun(projectId, targetId, 'db-restore', (operation) => runDbRestore(operation, fileName), { version: fileName, requestId })
}

async function runDbRestore(operation, fileName) {
  const { project, target, log, finish, controller, id: runId } = operation
  const conn = operation.conn = await connectProjectTarget(project, target)
  if (controller.signal.aborted) throw new Error('数据库恢复已取消')
  const db = await resolveRestoreDb(conn, project, target, requireDbConfig(project, target, true))
  if (controller.signal.aborted) throw new Error('数据库恢复已取消')
  const home = target.remotePath
  const backupDir = ssh.remoteJoin(home, 'backups')
  const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14)
  const sudo = dbSudo(project, target)

  try {
    const sqlFile = ssh.remoteJoin(backupDir, fileName)
    const has = await ssh.exec(conn, `${sudo}test -f ${quoteArg(sqlFile)} && echo Y || echo N`)
    if ((has.stdout || '').trim() !== 'Y') throw new Error(`备份文件不存在：${fileName}`)

    log('info', `开始恢复数据库：${fileName}（库 ${db.name}@${db.container}）`)
    await replaceDatabaseWithSql(conn, project, target, db, sqlFile, { stamp, runId, log })
    log('success', `数据库恢复完成：${fileName}`)
    return finish('success', `数据库已恢复到备份 ${fileName}`)
  } catch (err) {
    const msg = (err && err.message) || String(err)
    log('error', `数据库恢复异常: ${msg}`)
    return finish('failed', msg)
  }
}

module.exports = { assertDbBackupName, listDbBackups, restoreDbBackup }
