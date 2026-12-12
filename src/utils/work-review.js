import { knowledgeMatches, KNOWLEDGE_TYPES } from './knowledge.js'
import { markdownText } from './knowledge-insights.js'
import { analyzeReleases, releaseStatuses, releaseTypes } from './release-evidence.js'

export const reviewSources = { release: '发布', commit: 'Git 提交', fill: '工时', record: '知识记录' }
export const reviewDecisions = ['继续', '调整', '停止', '等待验证']

// 草稿、正文只保留用户看见的摘录，不复制 IPC 载荷、账号、路径、服务器或错误日志。
function excerpt(value, length = 150) {
  const s = String(value || '').replace(/[\s\u0000-\u001f]+/gu, ' ').trim()
    .replace(/(?:bearer\s+|authorization["']?\s*[:=：]\s*(?:(?:basic|bearer)\s+)?|(?:api[_-]?key|token|password|secret|密码|密钥)["']?\s*[:=：]\s*)(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|\S+)/gi, '〔已隐藏〕')
    .replace(/(?:(?:https?|file):\/\/|[a-z]:[\\/]|\\\\|\/(?:home|users|root|tmp|private|var|etc|opt|srv|mnt|volumes)\/)\S+/gi, '〔地址已隐藏〕')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '〔邮箱已隐藏〕')
  return s.length > length ? s.slice(0, length) + '…' : s
}

function when(value) {
  const d = new Date(value)
  if (!value || Number.isNaN(d.getTime())) return '时间未知'
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function releaseEvidence(rows, projectId) {
  const scoped = rows.filter(row => row.projectId === projectId && row.id).sort((a, b) => b.startedAt - a.startedAt)
  const evidence = analyzeReleases(scoped)
  return scoped.map(row => {
    const warnings = []
    if (!row.targetId) warnings.push('环境待核实')
    if (row.gitTagError) warnings.push('自动打标签失败')
    if (evidence.differentHeads(row)) warnings.push('同一环境同版不同提交')
    if (evidence.ambiguous(row)) warnings.push('运行实例待核实')
    if (row.type === 'promote' && row.deployed && row.status !== 'success') warnings.push('版本已切换，请核对同步结果')
    const info = [when(row.startedAt), row.gitHead && `提交 ${String(row.gitHead).slice(0, 12)}`,
      row.gitTag && `标签 ${excerpt(row.gitTag)}`, row.releaseId && `实例 ${excerpt(row.releaseId)}`]
    return {
      kind: 'release', key: 'release:' + row.id, ref: `发布记录 ${row.id}`,
      title: [excerpt(row.targetName) || '环境未标明', releaseTypes[row.type] || '发布', excerpt(row.version) || '未标版本', releaseStatuses[row.status] || '状态未知'].join(' · '),
      detail: info.filter(Boolean).join(' · '), warning: warnings.join(' · '),
      summary: row.changeSummary ? `${row.changeSummarySource === 'ai' ? 'AI 摘要' : '变更摘要'} · ${excerpt(row.changeSummary)}` : '',
    }
  })
}

export function commitEvidence(groups, paths) {
  const allowed = new Set(paths)
  const repoName = repo => excerpt(repo.split(/[\\/]/).filter(Boolean).pop())
  const names = new Set()
  const duplicates = new Set()
  for (const repo of allowed) {
    const name = repoName(repo)
    if (names.has(name)) duplicates.add(name)
    names.add(name)
  }
  const rows = []
  for (const group of groups) {
    if (!allowed.has(group.repo)) continue
    let name = repoName(group.repo)
    // 同名仓库可能含有相同的提交但本地标签不同。用稳定的短标识区分，不把目录写入草稿。
    if (duplicates.has(name)) {
      let hash = 2166136261
      for (const char of group.repo.replace(/\\/g, '/')) hash = Math.imul(hash ^ char.codePointAt(0), 16777619)
      name += '（' + (hash >>> 0).toString(16) + '）'
    }
    for (const commit of group.commits || []) {
      if (!commit.hash) continue
      const tags = Array.isArray(commit.tags) ? excerpt(commit.tags.join('、')) : ''
      rows.push({
        kind: 'commit', key: `commit:${name}:${commit.hash}`, ref: `Git ${commit.hash}`,
        title: excerpt(commit.subject) || '无标题提交', detail: `${String(commit.date || '').slice(0, 10)} · ${name}`,
        summary: tags ? `本地标签 ${tags} · 构建、对外发布和安装结果未核实` : '',
      })
    }
  }
  return rows.sort((a, b) => b.detail.localeCompare(a.detail)).slice(0, 30)
}

export function fillEvidence(entries, projectId) {
  return entries.filter(entry => !entry.dryRun && entry.at).flatMap(entry =>
    (entry.projects || []).filter(row => row.projectId === projectId && Number.isFinite(row.hours)).map(row => {
      const win = entry.workWindow
      const range = win ? ` · ${win.startTime}–${win.crossDay ? '次日 ' : ''}${win.endTime}` : ''
      return {
        kind: 'fill', key: `fill:${entry.at}:${row.taskId}`, ref: `提交记录 ${entry.at}`,
        title: `${entry.date} · ${row.verified ? '' : '计划 '}${row.hours} 小时 · ${row.verified ? '禅道已核实' : '禅道待核实'}`,
        detail: `任务 #${row.taskId}${range} · 按提交量分配`,
        warning: entry.failed ? '同批填报有异常，请核对平台结果' : '',
      }
    }))
}

export function recordEvidence(records, projectId) {
  return records.filter(row => knowledgeMatches(row, { projectId })).sort((a, b) => b.updatedAt - a.updatedAt)
    .map(row => ({
      kind: 'record', key: 'record:' + row.id, recordId: row.id, ref: `知识记录 · 修订 ${row.revision || 1}`,
      title: excerpt(row.title), detail: `${when(row.updatedAt)} · ${KNOWLEDGE_TYPES[row.type] || '记录'}`,
    }))
}

/** 不带证据的一句话复盘仍是原文。选中的证据按当时快照写入，历史轮换后仍可核对。 */
export function buildReview(project, draft) {
  const text = draft.text.trim()
  const sections = [text]
  const tags = ['项目复盘']
  if (draft.feedback.trim()) sections.push('## 后续反馈与出处（人工核对）\n\n' + draft.feedback.trim())
  if (draft.decision) {
    sections.push(`## 下一步决定\n\n${draft.decision}`)
    tags.push(draft.decision)
  }
  if (draft.check.trim() || draft.date) {
    const check = [draft.check.trim(), draft.date && `复查日期 ${draft.date}`].filter(Boolean)
    sections.push('## 验证方式\n\n' + check.join('\n\n'))
  }
  if (draft.evidence.length) {
    const lines = draft.evidence.map(item => {
      const parts = [item.title, item.detail, item.ref, item.warning, item.summary].filter(Boolean)
      return `- **${reviewSources[item.kind]}** · ` + parts.map(part => markdownText(part, true)).join(' · ')
    })
    sections.push('## 工作证据\n\n' + lines.join('\n'))
  }
  return {
    projectId: project.id, projectName: project.name, type: 'experience', status: 'inbox',
    title: text.split(/\r?\n/)[0].slice(0, 120), body: sections.join('\n\n'), tags,
    sourceIds: draft.evidence.filter(item => item.kind === 'record').map(item => item.recordId),
  }
}
