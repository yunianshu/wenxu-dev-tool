/**
 * 一键填报 · 公共约定 —— 平台名校验（禅道 / 汉印）、填报日期校验、账号范围摘要
 *（留痕与缓存按平台 + 账号区分，切换账号后旧记录与缓存不误用），以及日期加减、固定并发池、本机当天等工具。
 */
const { createHash } = require('crypto')
const store = require('./store')

/** 本地时区日期加减天数（YYYY-MM-DD） */
function addDaysLocal(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00`)
  d.setDate(d.getDate() + days)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 收集多个项目全部仓库在指定日期的本人提交（并发，按时间升序稳定排序）。
 *
 * git log 的 --since 是「遍历剪枝」而非事后过滤：当分支头提交时间早于 since 时，
 * 整条链被剪掉，链上时间乱序（rebase/amend）的提交会漏。故 since 前推 7 天作
 * 保护窗，拉回后按作者日期（%ad）在内存中精确过滤到目标日；--until 同理交给
 * 内存过滤，避免 committer date 与 author date 口径不一致造成误差。
 */
/** 收集并发上限：仓库多时避免 Promise.all 同时 spawn 大量 git 进程（进程风暴） */
const COLLECT_CONCURRENCY = 8

/** 固定并发池：按序消费任务，保持结果顺序 */
async function runPool(tasks, job) {
  const results = new Array(tasks.length)
  let next = 0
  const workers = Math.max(1, Math.min(COLLECT_CONCURRENCY, tasks.length))
  await Promise.all(Array.from({ length: workers }, async () => {
    for (;;) {
      const i = next
      next += 1
      if (i >= tasks.length) return
      results[i] = await job(tasks[i]) // eslint-disable-line no-await-in-loop
    }
  }))
  return results
}

const FILL_PLATFORMS = ['hanprint', 'zentao']

function fillPlatform(platform) {
  if (platform == null) return null
  if (!FILL_PLATFORMS.includes(platform)) throw new Error('不支持的工时平台')
  return platform
}

function validFillDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

/** 本机当天日期（YYYY-MM-DD） */
function todayLocal() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 留痕只保存平台和账号的摘要，不包含密码、令牌，避免切换平台后误用旧记录。 */
function submissionScope(cfg = store.load()) {
  const scope = (key) => {
    const platform = cfg[key] || {}
    return createHash('sha256').update(JSON.stringify([String(platform.baseUrl || '').replace(/\/+$/, ''), platform.account || '', platform.clientId || ''])).digest('hex')
  }
  return { zentao: scope('zentao'), hanprint: scope('hanprint') }
}

module.exports = {
  FILL_PLATFORMS, fillPlatform, validFillDate, submissionScope, addDaysLocal, COLLECT_CONCURRENCY, runPool, todayLocal,
}
