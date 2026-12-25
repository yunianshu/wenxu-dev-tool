/**
 * 一键填报 · Git 提交收集 —— 收集多个项目全部仓库在指定日期的本人提交（并发、按时间升序稳定排序）。
 */
const { execGit } = require('./git-service')
const { addDaysLocal, runPool } = require('./fill-common')

// ─── 提交收集（带 HH:MM） ───

const TIMED_LOG_FMT = '%H%x09%ad%x09%an%x09%ae%x09%s'

/** 解析 git log 输出行：hash ⇥ YYYY-MM-DD HH:MM ⇥ 作者名 ⇥ 邮箱 ⇥ 主题 */
function parseTimedLines(project, repo, stdout) {
  const list = []
  for (const line of String(stdout || '').split('\n')) {
    if (!line.trim()) continue
    const parts = line.split('\t')
    if (parts.length < 5) continue
    const [hash, datetime, authorName, authorEmail, ...rest] = parts
    if (!hash || !datetime) continue
    list.push({
      hash: hash.slice(0, 10),
      datetime,
      time: datetime.length >= 16 ? datetime.slice(11, 16) : '',
      authorName,
      authorEmail,
      msg: rest.join('\t'),
      repo,
      projectId: project.id,
      projectName: project.name,
    })
  }
  return list
}

function isMine(commit, identities) {
  return (identities || []).some(
    (id) => (id.email && commit.authorEmail === id.email) || (id.name && commit.authorName === id.name),
  )
}

async function collectTimedCommits(projects, { date, identities }) {
  const seen = new Set()
  const repos = []
  for (const project of projects || []) {
    for (const repo of project.repos || []) {
      if (!repo) continue
      const key = process.platform === 'win32' ? String(repo).replace(/\\/g, '/').toLowerCase() : repo
      if (seen.has(key)) continue
      seen.add(key)
      repos.push({ repo, project })
    }
  }
  const lookbackDate = addDaysLocal(date, -7)
  const results = await runPool(repos, async ({ repo, project }) => {
    const res = await execGit(repo, [
      'log', '--all',
      `--since=${lookbackDate} 00:00:00`,
      '--no-merges',
      `--pretty=tformat:${TIMED_LOG_FMT}`,
      '--date=format:%Y-%m-%d %H:%M',
    ])
    return res.ok ? parseTimedLines(project, repo, res.stdout) : []
  })
  const all = results.flat().filter((c) => c.datetime.slice(0, 10) === date && c.time && isMine(c, identities))
  // 升序稳定排序：同时刻提交保持收集顺序（与 KnowMore parse_commits 的稳定排序一致）
  return all.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
}

module.exports = { parseTimedLines, isMine, collectTimedCommits }
