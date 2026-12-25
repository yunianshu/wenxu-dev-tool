/**
 * 环境同步的数据同步（PostgreSQL）—— 识别两侧数据库并判断可行性（inspectDataSync）、
 * 把源库导出到目标服务器、整库替换后核对行数与等待就绪（syncDatabaseData）；
 * 全新目标环境由部署脚本在应用首次启动前灌库（buildPreloadScript / composeDatabase）。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { parse: parseYaml } = require('yaml')
const ssh = require('./ssh-service')
const { databaseFor, healthFor, quoteArg, sha256File } = require('./deploy-config')
const { buildDatabaseSwap, postgresCommand, readPostgresNames, replaceDatabaseWithSql, sqlLiteral } = require('./database-ops')
const { normalizeHome, sameSshHost } = require('./promote-inspect')

/** 镜像对应的数据库产品：官方或名称含 postgres 的兼容产品归为 PostgreSQL，MySQL/MariaDB 单列 */
function databaseEngine(image) {
  const repo = String(image || '').trim().toLowerCase()
    .replace(/^(?:docker\.io|index\.docker\.io|registry-1\.docker\.io)\//, '').replace(/^library\//, '').split(/[@:]/)[0]
  if (/(^|\/)(mysql|mariadb)(-|$)/.test(repo)) return 'mysql'
  if (/(^|\/)(postgres|postgresql)(-|$)/.test(repo) || /pgvector|timescale|postgis|postgres/.test(repo)) return 'postgres'
  return ''
}

/** 按部署目录识别环境的数据库容器：Compose 工作目录位于该环境 releases/ 下的数据库镜像容器 */
async function detectComposeDatabase(conn, home) {
  const prefix = `${normalizeHome({ remotePath: home })}/releases/`
  const res = await ssh.exec(conn, 'docker ps --format \'{{.Names}}\\t{{.Image}}\\t{{.Label "com.docker.compose.project.working_dir"}}\'')
  if (res.code !== 0) return { problem: `无法查询容器：${(res.stderr || res.stdout || '').trim().slice(0, 200) || `退出码 ${res.code}`}` }
  const found = []
  for (const line of (res.stdout || '').split(/\r?\n/)) {
    const [name, image, dir] = line.split('\t')
    const engine = databaseEngine(image)
    if (name && engine && String(dir || '').startsWith(prefix)) found.push({ name: name.trim(), engine })
  }
  const mysql = found.find((item) => item.engine === 'mysql')
  if (mysql) return { problem: `环境的数据库 ${mysql.name} 是 MySQL/MariaDB，仅支持 PostgreSQL` }
  const names = [...new Set(found.map((item) => item.name))]
  if (!names.length) return { problem: '未识别到数据库容器，可在部署设置的数据库备份中指定' }
  if (names.length > 1) return { problem: `识别到多个数据库容器（${names.join('、')}），请在部署设置的数据库备份中指定` }
  return { db: { container: names[0], type: 'postgres', ...(await readPostgresNames(conn, 'docker', names[0])) } }
}

/** 环境要同步的 PostgreSQL：优先数据库备份配置；未配置或已关闭时按部署目录识别 */
async function resolveSyncDatabase(conn, project, target) {
  const d = databaseFor(project, target)
  let db
  if (d.enabled) {
    if (d.type !== 'postgres' || d.service) {
      return { problem: `配置的数据库${d.type === 'mysql' ? '是 MySQL' : d.service ? '由自动发布识别' : `类型为 ${d.type || '未知'}`}，仅支持手动指定的 PostgreSQL` }
    }
    const container = String(d.container || '').trim()
    const name = String(d.name || '').trim()
    if (!container || !name) return { problem: '数据库容器名或库名未配置' }
    db = { container, name, user: String(d.user || '').trim() || 'postgres' }
  } else {
    const found = await detectComposeDatabase(conn, target.remotePath)
    if (found.problem) return found
    db = found.db
  }
  if (!/^[a-zA-Z0-9_.-]+$/.test(db.container)) return { problem: `数据库容器名含非法字符：${db.container}` }
  if (!db.name || !db.user || [db.name, db.user].some((value) => /[\x00-\x1f\x7f]/.test(value))) return { problem: '数据库名称或用户无效' }
  return { db }
}

/** 数据库版本、大小、字符集与排序规则；读不到时返回 problem */
async function describeDatabase(conn, db) {
  const sql = "select current_setting('server_version'), pg_size_pretty(pg_database_size(current_database())), "
    + '(select encoding from pg_database where datname = current_database()), (select datcollate from pg_database where datname = current_database())'
  try {
    const res = await ssh.exec(conn, postgresCommand('docker', db, 'psql', ['-U', db.user, '-d', db.name, '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]))
    const row = (res.stdout || '').trim().split('|').map((s) => s.trim())
    if (res.code !== 0 || row.length !== 4) return { problem: `无法读取数据库信息：${(res.stderr || '').trim().slice(0, 200) || `退出码 ${res.code}`}` }
    return { version: row[0], size: row[1], encoding: row[2], collate: row[3] }
  } catch (err) {
    return { problem: (err && err.message) || String(err) }
  }
}

/** 逐表精确行数（不用统计估算值）：同步前后核对源库与目标库的数据量 */
const ROW_COUNT_SQL = "select json_build_array(schemaname, tablename, (xpath('/row/c/text()', "
  + "query_to_xml(format('select count(*) as c from %I.%I', schemaname, tablename), false, true, '')))[1]::text) "
  + "from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by schemaname, tablename"

function parseRowCounts(res) {
  if (res.code !== 0) return null
  const counts = new Map()
  for (const line of (res.stdout || '').split(/\r?\n/)) {
    if (!line.startsWith('[')) continue
    const [schema, table, count] = JSON.parse(line)
    counts.set(JSON.stringify([schema, table]), BigInt(count))
  }
  return { counts, tables: counts.size, rows: [...counts.values()].reduce((sum, count) => sum + count, 0n) }
}

async function countDatabaseRows(conn, db) {
  try {
    const res = await ssh.exec(conn, postgresCommand('docker', db, 'psql', ['-U', db.user, '-d', db.name, '-At', '-v', 'ON_ERROR_STOP=1',
      '-c', "SET statement_timeout = '120s'", '-c', ROW_COUNT_SQL]))
    return parseRowCounts(res)
  } catch {
    return null
  }
}

/**
 * 数据同步可行性（只读）：识别两侧数据库并拦截同一库、非 PostgreSQL、源版本高于目标。
 * available=false 时 reason 为用户可读原因；已识别出的一侧仍随 source / dest 返回。
 * 目标环境尚未部署时：编排里能确定唯一的数据库服务就按
 * 「应用首次启动前灌入」处理（available=true、fresh=true，dest 给出服务名与库账号），否则提示先只同步版本。
 */
async function inspectDataSync({ srcConn, dstConn, project, source, dest, srcDeployed = true, dstDeployed = true, composeText = null }) {
  const unavailable = (reason, identified = {}) => ({ available: false, reason, source: identified.source || null, dest: identified.dest || null })
  try {
    const a = await resolveSyncDatabase(srcConn, project, source)
    if (a.problem) return unavailable(srcDeployed ? `源环境${a.problem}` : '源环境尚未部署，没有可同步的数据库')
    const describedSource = await describeDatabase(srcConn, a.db)
    if (describedSource.problem) return unavailable(`源环境${describedSource.problem}`)
    const src = { ...a.db, ...describedSource }
    const b = await resolveSyncDatabase(dstConn, project, dest)
    if (b.db && sameSshHost(source, dest) && a.db.container === b.db.container && a.db.name === b.db.name) {
      return unavailable('源环境与目标环境是同一个数据库', { source: src })
    }
    if (!dstDeployed && composeText) {
      const configured = databaseFor(project, dest)
      if (configured.enabled && b.problem) return unavailable(`目标环境${b.problem}`, { source: src })
      const db = composeDatabase(composeText, b.db)
      if (db) {
        if (b.db && (b.db.name !== db.name || b.db.user !== db.user)) {
          return unavailable('目标已有数据库与本次 Compose 声明的库名或用户不一致，请先核对配置', { source: src })
        }
        return { available: true, fresh: true, reason: '', source: src, dest: db }
      }
      return unavailable('目标环境尚未部署，且无法从版本目录的编排里确定数据库服务；请先只同步版本，再同步数据库', { source: src })
    }
    if (b.problem) return unavailable(`目标环境${b.problem}`, { source: src })
    const dst = await describeDatabase(dstConn, b.db)
    if (dst.problem) return unavailable(`目标环境${dst.problem}`, { source: src })
    const major = (version) => Number.parseInt(version, 10) || 0
    if (major(src.version) > major(dst.version)) {
      return unavailable(`源数据库 PostgreSQL ${src.version} 高于目标 ${dst.version}，无法保证导入成功`, { source: src, dest: { ...b.db, ...dst } })
    }
    return { available: true, reason: '', source: src, dest: { ...b.db, ...dst } }
  } catch (err) {
    return unavailable((err && err.message) || String(err))
  }
}

/**
 * 把源环境的数据库灌入目标环境：导出到目标环境 backups/db_sync_*.sql → 校验导出完整 →
 * 保底备份目标库后重建灌入 → 重启应用容器 → 核对行数 → 等待健康检查。返回保底备份文件名。
 */
async function syncDatabaseData({ srcConn, dstConn, project, dest, srcDb, dstDb, runId, stamp, log, isCanceled, onImported }) {
  const dumpName = `db_sync_${stamp}_${runId}.sql`
  const dumpFile = ssh.remoteJoin(dest.remotePath, 'backups', dumpName)
  const srcCount = await countDatabaseRows(srcConn, srcDb)
  await exportDatabaseToDest({ srcConn, dstConn, srcDb, dumpFile })
  if (isCanceled()) throw new Error('同步已取消（目标数据库未改动）')
  log('success', `源数据库已导出：${dumpName}`)
  const guardName = await replaceDatabaseWithSql(dstConn, project, dest, dstDb, dumpFile, { stamp, runId, log, onImported })
  if (await waitDatabaseReady(dstConn, dstDb)) logRowCounts(log, srcCount, await countDatabaseRows(dstConn, dstDb))
  else throw new Error(`数据已灌入，但数据库重启后未在 60 秒内就绪（保底备份 ${guardName}）`)

  const health = healthFor(project, dest)
  if (health.enabled && health.url && !(await waitForHttpHealth(dstConn, health.url, health.timeout, health.interval))) {
    throw new Error(`数据已灌入，但应用健康检查未通过：${health.url}（可用保底备份 ${guardName} 恢复）`)
  }
  log('success', `数据同步完成，目标数据库同步前的保底备份：${guardName}`)
}

/** 逐表精确行数的核对结果写进日志：不一致只提醒（源环境在导出期间可能有写入） */
function logRowCounts(log, srcCount, dstCount) {
  if (!srcCount || !dstCount) {
    log('warn', '未能完成逐表行数核对，请检查数据库权限或查询超时')
    return
  }
  const tables = new Set([...srcCount.counts.keys(), ...dstCount.counts.keys()])
  const difference = [...tables].filter((name) => srcCount.counts.get(name) !== dstCount.counts.get(name)).length
  if (!difference) {
    log('success', `行数核对一致：${dstCount.tables} 张表 ${dstCount.rows} 行`)
  } else {
    log('warn', `行数核对不一致：${difference} 张表有差异，源 ${srcCount.tables} 张表 ${srcCount.rows} 行，目标 ${dstCount.tables} 张表 ${dstCount.rows} 行（源环境在同步期间可能有写入，请核对）`)
  }
}

/** 全新目标环境里数据库是按编排服务名操作的（容器随本次发布才创建，没有可用的容器名）：用 compose exec 做同样的行数统计 */
async function countDatabaseRowsCompose(conn, { release, composeFile, db }) {
  try {
    const res = await ssh.exec(conn, `cd ${quoteArg(release)} && docker compose -f ${quoteArg(composeFile)} exec -T ${quoteArg(db.service)} psql -U ${quoteArg(db.user)} -d ${quoteArg(db.name)} -At -v ON_ERROR_STOP=1 -c ${quoteArg("SET statement_timeout = '120s'")} -c ${quoteArg(ROW_COUNT_SQL)}`)
    return parseRowCounts(res)
  } catch {
    return null
  }
}

/**
 * 把源环境的数据库导出到目标服务器上的某个文件（数据同步放 backups/db_sync_*.sql；
 * 全新目标先灌数据时放 uploads/）。同一台服务器直接落盘，跨服务器经本机中转并两端核对 SHA256；
 * 导出缺少结束标记即视为不完整并删除。此步不改动目标数据库。
 * 导出去掉属主与权限语句：目标库对象归目标库用户所有，不依赖源库的角色。
 */
async function exportDatabaseToDest({ srcConn, dstConn, srcDb, dumpFile }) {
  const dump = postgresCommand('docker', srcDb, 'pg_dump', ['--no-owner', '--no-privileges', '-U', srcDb.user, '--', srcDb.name])
  await ssh.mkdirp(dstConn, path.posix.dirname(dumpFile))
  const created = await ssh.exec(dstConn, `umask 077; (set -C; : > ${quoteArg(dumpFile)})`)
  if (created.code !== 0) throw new Error('无法创建受限权限的目标数据库导出文件（目标数据库未改动）')
  let completed = false
  try {
    if (srcConn === dstConn) {
      const res = await ssh.exec(dstConn, `${dump} > ${quoteArg(dumpFile)}`)
      if (res.code !== 0) {
        throw new Error(`源数据库导出失败：${(res.stderr || '').trim().slice(0, 300) || `退出码 ${res.code}`}（目标数据库未改动）`)
      }
    } else {
      const local = path.join(os.tmpdir(), `plm-env-sync-${crypto.randomBytes(6).toString('hex')}.sql`)
      try {
        const got = await ssh.execToFile(srcConn, dump, local)
        if (got.code !== 0 || !got.bytes) {
          throw new Error(`源数据库导出失败：${(got.stderr || '').trim().slice(0, 300) || `退出码 ${got.code}`}（目标数据库未改动）`)
        }
        await ssh.upload(dstConn, local, dumpFile)
        const sum = await ssh.exec(dstConn, `sha256sum ${quoteArg(dumpFile)} | awk '{print $1}'`)
        if (sum.code !== 0 || (sum.stdout || '').trim() !== await sha256File(local)) throw new Error('数据库导出传输校验失败（目标数据库未改动）')
      } finally {
        try { fs.rmSync(local, { force: true }) } catch { /* 本机临时文件清理失败不影响结果 */ }
      }
    }
    const complete = await ssh.exec(dstConn, `tail -c 400 ${quoteArg(dumpFile)} | grep -q 'PostgreSQL database dump complete'`)
    if (complete.code !== 0) throw new Error('源数据库导出不完整（缺少结束标记），目标数据库未改动')
    completed = true
  } finally {
    if (!completed) {
      try { await ssh.exec(dstConn, `rm -f ${quoteArg(dumpFile)}`) } catch { /* 保留原始错误 */ }
    }
  }
}

/**
 * 全新目标环境的数据库参数：从源环境版本目录的编排里找唯一的 PostgreSQL 服务，取服务名与库账号。
 * 服务名用来在应用首次启动前单独拉起数据库（docker compose exec 按服务名操作，不需要容器名）。
 * 库账号在编排里写成变量引用时无法提前解析，退回目标环境手动配置的值；确定不了返回 null。
 */
function composeDatabase(composeText, fallback = {}) {
  let doc
  try { doc = parseYaml(composeText) } catch { return null }
  const found = Object.entries((doc && doc.services) || {}).filter(([, service]) => databaseEngine(service && service.image) === 'postgres')
  if (found.length !== 1) return null
  const [service, spec] = found[0]
  const env = {}
  for (const item of [].concat(spec.environment || [])) {
    if (typeof item === 'string' && item.includes('=')) {
      const index = item.indexOf('=')
      env[item.slice(0, index).trim()] = item.slice(index + 1).trim()
    } else if (item && typeof item === 'object') {
      Object.assign(env, item)
    }
  }
  const literal = (value, fallbackValue) => (typeof value === 'string' && value.trim() && !value.includes('${') ? value.trim() : fallbackValue)
  const user = String(literal(env.POSTGRES_USER, fallback.user) || 'postgres')
  const name = String(literal(env.POSTGRES_DB, fallback.name) || user)
  if (!/^[a-zA-Z0-9_]+$/.test(service) || [user, name].some((value) => !value || /[\x00-\x1f\x7f'"\\]/.test(value))) return null
  return { service, user, name, type: 'postgres', fresh: true }
}

/**
 * 全新目标环境「先灌数据再启动应用」的服务器脚本：部署脚本在镜像构建之后、docker compose up 之前执行它。
 * 单独拉起数据库服务 → 等它可连接 → 目标库里若已有内容（如上次中断的残留）先保底备份 →
 * 重建空库 → 灌入源库导出。应用第一次启动时数据库已就绪，不必在空库上先跑一遍初始化。
 */
function buildPreloadScript({ home, release, composeFile, db, dumpFile, guardName, runId, sourceVersion }) {
  const compose = `docker compose -f ${quoteArg(composeFile)}`
  const psql = (args) => `${compose} exec -T ${quoteArg(db.service)} psql -U ${quoteArg(db.user)} -v ON_ERROR_STOP=1 -q ${args}`
  // 维护连接不能连接即将改名的数据库。
  const maintenance = db.name === 'postgres' ? 'template1' : 'postgres'
  const maintenanceSql = (sql) => psql(`-d ${quoteArg(maintenance)} -c ${quoteArg(sql)}`)
  const guardPath = ssh.remoteJoin(home, 'backups', guardName)
  const sourceMajor = Number.parseInt(sourceVersion, 10) || 0
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `cd ${quoteArg(release)}`,
    'log() { echo "[数据] $*"; }',
    `log "启动数据库服务 ${db.service}…"`,
    `${compose} up -d ${quoteArg(db.service)} >/dev/null`,
    'ready=0',
    'for i in $(seq 1 90); do',
    `  if ${compose} exec -T ${quoteArg(db.service)} pg_isready -U ${quoteArg(db.user)} >/dev/null 2>&1; then ready=1; break; fi`,
    '  sleep 2',
    'done',
    '[ "$ready" = 1 ] || { echo "[ERROR] 数据库服务 180 秒内未就绪"; exit 1; }',
    `target_version=$(${psql(`-d ${quoteArg(maintenance)} -Atc 'SHOW server_version_num'`)} </dev/null)`,
    `[[ "$target_version" =~ ^[0-9]+$ ]] && (( target_version / 10000 >= ${sourceMajor} )) || { echo "[ERROR] 无法确认目标 PostgreSQL 版本，或其主版本低于源环境 ${sourceMajor}，目标数据库未改动"; exit 1; }`,
    `exists=$(${psql(`-d ${quoteArg(maintenance)} -Atc ${quoteArg(`SELECT count(*) FROM pg_database WHERE datname = ${sqlLiteral(db.name)}`)}`)} </dev/null)`,
    '[[ "$exists" = 0 || "$exists" = 1 ]] || { echo "[ERROR] 无法确认目标数据库是否存在"; exit 1; }',
    'if [ "$exists" = 1 ]; then',
    `  ${psql(`-d ${quoteArg(db.name)} -Atc 'SELECT 1'`)} </dev/null >/dev/null || { echo ${quoteArg(`[ERROR] 目标库 ${db.name} 已存在但无法读取，目标数据库未改动`)}; exit 1; }`,
    `  mkdir -p ${quoteArg(ssh.remoteJoin(home, 'backups'))}`,
    `  (umask 077; trap ${quoteArg(`rm -f -- ${quoteArg(`${guardPath}.partial`)}`)} EXIT; ${compose} exec -T ${quoteArg(db.service)} pg_dump -U ${quoteArg(db.user)} -- ${quoteArg(db.name)} > ${quoteArg(`${guardPath}.partial`)} && mv -- ${quoteArg(`${guardPath}.partial`)} ${quoteArg(guardPath)})`,
    `  log ${quoteArg(`目标库已先保底备份：${guardName}`)}`,
    `  echo ${quoteArg(`__DB_GUARD__:${guardName}`)}`,
    'fi',
    'log "灌入源环境数据库……"',
    buildDatabaseSwap({ db, runId, psql: maintenanceSql, importSql: (database) => `${psql(`-d ${quoteArg(database)}`)} < ${quoteArg(dumpFile)}`, allowMissing: true }),
    `rm -f -- ${quoteArg(dumpFile)} || log '数据库导出文件清理失败'`,
    // 刚灌入的库还没有查询计划统计信息（autovacuum 要过一阵才收集）：应用一启动就查，先刷新，头几分钟不至于走错执行计划
    'log "刷新查询计划统计信息……"',
    `  ${psql(`-d ${quoteArg(db.name)} -c "ANALYZE;"`)} </dev/null || log "统计信息刷新失败（不影响已灌入的数据）"`.trim(),
    'log "数据库已就绪，接下来启动应用"',
    '',
  ].join('\n')
}

/** 容器重启后 PostgreSQL 需要几秒才接受连接：等到 pg_isready 通过或超时 */
async function waitDatabaseReady(conn, db) {
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    const ready = await ssh.exec(conn, postgresCommand('docker', db, 'pg_isready', ['-U', db.user, '-d', db.name]))
    if (ready.code === 0) return true
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  return false
}

/** 等目标环境的 HTTP 健康检查恢复（容器重启后应用需要启动时间） */
async function waitForHttpHealth(conn, url, timeout, interval) {
  const step = Number(interval) > 0 ? Number(interval) : 3
  const tries = Math.max(1, Math.floor((Number(timeout) || 90) / step))
  const res = await ssh.exec(conn, `for i in $(seq 1 ${tries}); do if curl -fsS --max-time 5 ${quoteArg(url)} >/dev/null 2>&1; then echo __HEALTH_OK__; exit 0; fi; sleep ${step}; done; echo __HEALTH_FAIL__; exit 1`)
  return res.code === 0 && /__HEALTH_OK__/.test(res.stdout || '')
}

module.exports = {
  databaseEngine, detectComposeDatabase, resolveSyncDatabase, describeDatabase, parseRowCounts, countDatabaseRows,
  countDatabaseRowsCompose, inspectDataSync, syncDatabaseData, logRowCounts, exportDatabaseToDest, composeDatabase,
  buildPreloadScript, waitDatabaseReady, waitForHttpHealth,
}
