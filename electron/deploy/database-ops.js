/**
 * 服务器端数据库命令 —— 在容器内以 psql / pg_dump 操作 PostgreSQL 的命令拼装（密码始终在容器内读取，
 * 不经 inspect、SSH 输出、客户端变量或日志传递），以及用 SQL 文件整体替换一个库的流程
 * （数据库恢复与环境同步的数据同步共用）。
 */
const ssh = require('./ssh-service')
const automatic = require('./auto-deploy')
const { quoteArg } = require('./deploy-config')

function dbSudo(project, target) {
  return project.deployMode === 'auto' && target.autoSudo ? 'sudo -n ' : ''
}

/** 容器内读取 PostgreSQL 现有库名和用户（环境变量或 *_FILE）；密码不经输出传递 */
const POSTGRES_NAMES_SCRIPT = [
  'db_user="${POSTGRES_USER:-}"',
  'if [ -z "$db_user" ] && [ -n "${POSTGRES_USER_FILE:-}" ]; then db_user="$(cat "$POSTGRES_USER_FILE")"; fi',
  'db_user="${db_user:-postgres}"',
  'db_name="${POSTGRES_DB:-}"',
  'if [ -z "$db_name" ] && [ -n "${POSTGRES_DB_FILE:-}" ]; then db_name="$(cat "$POSTGRES_DB_FILE")"; fi',
  'db_name="${db_name:-$db_user}"',
  'printf "%s\\n%s\\n" "$db_user" "$db_name"',
].join('\n')

async function readPostgresNames(conn, docker, container) {
  const names = await ssh.exec(conn, `${docker} exec ${quoteArg(container)} sh -ceu ${quoteArg(POSTGRES_NAMES_SCRIPT)}`)
  const rows = (names.stdout || '').replace(/\r?\n$/, '').split('\n')
  if (names.code !== 0 || rows.length !== 2 || rows.some((value) => !value || /[\x00-\x1f\x7f]/.test(value))) {
    throw new Error('无法读取数据库现有库名和用户，请检查容器的 PostgreSQL 环境配置')
  }
  return { user: rows[0], name: rows[1] }
}

/** 密码始终在容器内读取，不经 inspect、SSH 输出、客户端变量或日志传递。 */
function postgresCommand(docker, db, tool, args, stdin = false) {
  const script = [
    'if [ -z "${PGPASSWORD:-}" ]; then',
    '  PGPASSWORD="${POSTGRES_PASSWORD:-}"',
    '  if [ -z "$PGPASSWORD" ] && [ -n "${POSTGRES_PASSWORD_FILE:-}" ]; then PGPASSWORD="$(cat "$POSTGRES_PASSWORD_FILE")"; fi',
    '  export PGPASSWORD',
    'fi',
    `exec ${tool} "$@"`,
  ].join('\n')
  return `${docker} exec ${stdin ? '-i ' : ''}${quoteArg(db.container)} sh -ceu ${quoteArg(script)} -- ${args.map(quoteArg).join(' ')}`
}

function sqlIdentifier(value) {
  return `"${String(value).replace(/"/g, '""')}"`
}

function sqlLiteral(value) {
  return `E'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`
}

/**
 * 用服务器上的 SQL 文件整体替换数据库（数据库恢复与环境同步的数据同步共用）：
 * 保底备份当前库 → 暂存库导入与切换 → 重启同 Compose 项目的容器。
 * 保底备份失败则中止——绝不覆盖「唯一可能完好的当前数据」。返回保底备份文件名。
 */
async function replaceDatabaseWithSql(conn, project, target, db, sqlFile, { stamp, runId, log, onImported = () => {} }) {
  const backupDir = ssh.remoteJoin(target.remotePath, 'backups')
  const sudo = dbSudo(project, target)
  const docker = `${sudo}docker`

  // 1. 保底备份当前库（失败即中止）
  const guardName = `db_guard_${stamp}_${runId}.sql`
  const guardFile = ssh.remoteJoin(backupDir, guardName)
  log('info', '恢复前先保底备份当前数据库……')
  const dump = postgresCommand(docker, db, 'pg_dump', ['-U', db.user, '--', db.name])
  // sudo docker 不会提升 shell 重定向的权限，备份文件也须在相同权限下写入。
  const partial = quoteArg(`${guardFile}.partial`)
  const dumpToFile = sudo ? `${dump} | ${sudo}tee ${partial} >/dev/null` : `${dump} > ${partial}`
  const guard = await ssh.exec(conn, `bash -o pipefail -c ${quoteArg(`umask 077; trap '${sudo}rm -f -- "$1"' EXIT; ${dumpToFile} && ${sudo}chmod 600 ${partial} && ${sudo}mv -- ${partial} ${quoteArg(guardFile)} && echo __GUARD_OK__`)} -- ${partial}`)
  if (guard.code !== 0 || !/__GUARD_OK__/.test(guard.stdout || '')) {
    throw new Error('保底备份失败，已中止恢复（当前数据未做任何改动）')
  }
  log('success', `保底备份完成：${guardName}`)

  // 2. 先导入独立数据库，SQL 执行成功后才切换应用所用的数据库名称。
  log('info', '正在将备份灌入暂存数据库……')
  // 默认库本身可能是 postgres，维护连接不能连接即将删除的数据库。
  const maintenance = db.name === 'postgres' ? 'template1' : 'postgres'
  const psql = (sql) => postgresCommand(docker, db, 'psql', ['-U', db.user, '-d', maintenance, '-v', 'ON_ERROR_STOP=1', '-c', sql])
  const importSql = (database) => {
    const cmd = postgresCommand(docker, db, 'psql', ['-U', db.user, '-d', database, '-v', 'ON_ERROR_STOP=1'], true)
    return sudo ? `${sudo}cat ${quoteArg(sqlFile)} | ${cmd}` : `${cmd} < ${quoteArg(sqlFile)}`
  }
  const restoreSteps = buildDatabaseSwap({ db, runId, psql, importSql })
  const restoreCmd = `bash -c ${quoteArg(restoreSteps)}`
  const res = await ssh.exec(conn, restoreCmd, (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      const t = line.replace(/\s+$/, '')
      if (t && !/^(__DB_RESTORE_OK__|DROP DATABASE|CREATE DATABASE|pg_terminate_backend)/.test(t)) log('info', `[恢复] ${t}`)
    }
  })
  if (res.code !== 0 || !/^__DB_RESTORE_OK__$/m.test(res.stdout || '')) {
    throw new Error(`数据库导入或切换失败（退出码 ${res.code}），请检查日志；保底备份 ${guardName}`)
  }
  onImported(guardName)
  log('success', '备份已灌入')

  // 刚灌入的库还没有查询计划统计信息（autovacuum 要过一阵才收集）：应用重启后马上就查，先刷新；
  // 失败只提醒，不影响已灌入的数据
  const analyzed = await ssh.exec(conn, postgresCommand(docker, db, 'psql', ['-U', db.user, '-d', db.name, '-q', '-v', 'ON_ERROR_STOP=1', '-c', 'ANALYZE;']))
  if (analyzed.code === 0) log('success', '查询计划统计信息已刷新')
  else log('warn', '查询计划统计信息刷新失败（不影响已灌入的数据），应用刚启动时的查询可能偏慢')

  // 3. 重启同 compose 项目的容器（应用连接池指向已重建的库）
  log('info', '重启应用容器……')
  const projectName = db.auto ? quoteArg(automatic.identity(project, target.id))
    : `$(${docker} inspect ${quoteArg(db.container)} --format '{{index .Config.Labels "com.docker.compose.project"}}')`
  const restarted = await ssh.exec(conn,
    `PROJ=${projectName}; if [ -n "$PROJ" ]; then CONTAINERS=$(${docker} ps --filter "label=com.docker.compose.project=$PROJ" -q) && [ -n "$CONTAINERS" ] && ${docker} restart $CONTAINERS; else echo __NO_COMPOSE__; fi`)
  if (restarted.code !== 0) throw new Error('数据库已恢复，但应用容器重启失败，请检查服务状态')
  return guardName
}

/** 导入失败时清理暂存库，切换时把两次改名放在同一个 PostgreSQL 事务内。 */
function buildDatabaseSwap({ db, runId, psql, importSql, allowMissing = false }) {
  const staging = `plm_import_${runId}`
  const previous = `plm_previous_${runId}`
  const target = sqlIdentifier(db.name)
  const staged = sqlIdentifier(staging)
  const old = sqlIdentifier(previous)
  const rename = `ALTER DATABASE ${staged} RENAME TO ${target};`
  return [
    'set -euo pipefail',
    `${psql(`CREATE DATABASE ${staged} OWNER ${sqlIdentifier(db.user)};`)} </dev/null`,
    `trap ${quoteArg(`${psql(`DROP DATABASE IF EXISTS ${staged} WITH (FORCE);`)} </dev/null >/dev/null 2>&1 || true`)} EXIT`,
    importSql(staging),
    ...(allowMissing ? ['if [ "$exists" = 0 ]; then', `  ${psql(rename)} </dev/null`, 'else'] : []),
    `${psql(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${sqlLiteral(db.name)} AND pid <> pg_backend_pid();`)} </dev/null`,
    `${psql(`ALTER DATABASE ${target} RENAME TO ${old}; ${rename}`)} </dev/null`,
    ...(allowMissing ? ['fi'] : []),
    'trap - EXIT',
    'echo __DB_RESTORE_OK__',
    `${psql(`DROP DATABASE IF EXISTS ${old} WITH (FORCE);`)} </dev/null || echo ${quoteArg(`[WARN] 旧数据库副本 ${previous} 清理失败，请在确认数据后处理`)}`,
  ].join('\n')
}

module.exports = {
  dbSudo, readPostgresNames, postgresCommand, sqlIdentifier, sqlLiteral, replaceDatabaseWithSql, buildDatabaseSwap,
}
