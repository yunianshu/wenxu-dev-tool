/**
 * 部署方案 —— 从 AI 回复里解析 JSON（容忍围栏、截断修复）、
 * AI 计划与启发式计划的合并校验（AI 字段合法才覆盖；生成文件须过路径白名单），以及把方案写回部署配置。
 */
const path = require('path')
const projects = require('./deploy-projects')
const { assertWritablePath } = require('./ai-deploy-scan')
const { refreshReadiness } = require('./ai-deploy-heuristic')

/** 单个生成文件的内容上限（防御 AI 输出异常） */
const MAX_GENERATED_BYTES = 400 * 1024

/** 从 AI 回复里抠出 JSON 对象（容忍 ```json 围栏与前后废话） */
function extractJson(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fence ? fence[1] : raw
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0) return null
  const candidate = end > start ? body.slice(start, end + 1) : body.slice(start)
  const direct = tryParse(candidate)
  if (direct) return direct
  // 输出被 token 上限截断时（JSON 中途断掉）尝试修复：回退到上一个分隔符并补齐括号。
  // 修复结果标记 __repaired：末尾元素可能是半截内容，调用方（mergePlan）据此丢弃不可信字段
  const repaired = repairTruncatedJson(candidate)
  if (repaired) {
    Object.defineProperty(repaired, '__repaired', { value: true, enumerable: false })
    return repaired
  }
  return null
}

function tryParse(s) {
  try {
    const v = JSON.parse(s)
    return v && typeof v === 'object' ? v : null
  } catch {
    return null
  }
}

/**
 * 截断 JSON 修复：从尾部逐步回退到最近的逗号/括号边界，补齐未闭合的字符串与括号后重试。
 * 只用于「AI 输出被长度上限截断」这一种可预期情况；仍失败时返回 null（调用方降级为确定性结论）。
 */
function repairTruncatedJson(s) {
  const closeTail = (str) => {
    let inStr = false
    let esc = false
    const stack = []
    for (const c of str) {
      if (inStr) {
        if (esc) esc = false
        else if (c === '\\') esc = true
        else if (c === '"') inStr = false
        continue
      }
      if (c === '"') inStr = true
      else if (c === '{' || c === '[') stack.push(c)
      else if (c === '}' || c === ']') stack.pop()
    }
    let tail = inStr ? '"' : ''
    for (let i = stack.length - 1; i >= 0; i--) tail += stack[i] === '{' ? '}' : ']'
    return tail
  }
  let cur = String(s)
  for (let i = 0; i < 400 && cur.length; i++) {
    const trimmed = cur.replace(/[\s,]+$/, '')
    const fixed = tryParse(trimmed + closeTail(trimmed))
    if (fixed) return fixed
    const cut = Math.max(cur.lastIndexOf(','), cur.lastIndexOf('{'), cur.lastIndexOf('['))
    if (cut <= 0) return null
    cur = cur.slice(0, cut)
  }
  return null
}

/** 合并 AI 计划与启发式计划（AI 字段合法才覆盖，防止 AI 幻觉破坏配置） */
function mergePlan(heuristic, ai) {
  if (!ai || typeof ai !== 'object') return { ...heuristic }
  const out = JSON.parse(JSON.stringify(heuristic))
  out.source = 'ai'
  const str = (v, fallback) => (typeof v === 'string' && v.trim() ? v.trim() : fallback)
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback)
  if (ai.deployMode === 'script' || ai.deployMode === 'docker') out.deployMode = ai.deployMode
  out.summary = str(ai.summary, out.summary)
  out.deployModeReason = str(ai.deployModeReason, out.deployModeReason)
  out.composeFile = str(ai.composeFile, out.composeFile)
  if (ai.scriptMode && typeof ai.scriptMode === 'object') {
    out.scriptMode = {
      ...out.scriptMode,
      artifactDir: str(ai.scriptMode.artifactDir, out.scriptMode.artifactDir).replace(/^\/+|\/+$/g, ''),
      upgradeScript: path.posix.basename(str(ai.scriptMode.upgradeScript, out.scriptMode.upgradeScript)),
      packageCommand: typeof ai.scriptMode.packageCommand === 'string' ? ai.scriptMode.packageCommand.slice(0, 500) : out.scriptMode.packageCommand,
      bootstrapJava: ai.scriptMode.bootstrapJava === true,
      bootstrapPgdump: ai.scriptMode.bootstrapPgdump === true,
      autoBumpVersion: ai.scriptMode.autoBumpVersion !== false,
      autoReleaseNotes: ai.scriptMode.autoReleaseNotes !== false,
    }
    if (!/^[\w./-]+$/.test(out.scriptMode.artifactDir) || out.scriptMode.artifactDir.includes('..')) {
      out.scriptMode.artifactDir = heuristic.scriptMode.artifactDir
    }
  }
  if (ai.version && typeof ai.version === 'object') {
    const strategy = ai.version.strategy === 'manual' ? 'manual' : 'auto'
    out.version = { strategy, manual: strategy === 'manual' ? str(ai.version.manual, '') : '' }
  }
  if (ai.health && typeof ai.health === 'object') {
    out.health = {
      enabled: ai.health.enabled !== false && !!str(ai.health.url, ''),
      url: str(ai.health.url, out.health.url),
      timeout: Math.min(Math.max(num(ai.health.timeout, out.health.timeout), 10), 900),
      interval: Math.min(Math.max(num(ai.health.interval, out.health.interval), 1), 60),
    }
    if (!/^https?:\/\//.test(out.health.url)) out.health = { ...heuristic.health }
  }
  if (ai.db && typeof ai.db === 'object') {
    const safe = (v) => (/^[\w.-]*$/.test(String(v ?? '')) ? String(v ?? '').trim() : '')
    out.db = {
      enabled: ai.db.enabled === true,
      type: ai.db.type === 'mysql' ? 'mysql' : 'postgres',
      container: safe(ai.db.container),
      name: safe(ai.db.name),
      user: safe(ai.db.user),
    }
    if (out.db.enabled && (!out.db.container || !out.db.name)) {
      // 启用备份但信息不全时降级为不备份，避免发布时才失败
      out.db.enabled = false
      out.risks = [...(out.risks || []), 'AI 建议开启数据库备份但容器名/库名不完整，已自动关闭（请在部署设置中补全后再开启）']
    }
  }
  if (ai.dataSync && typeof ai.dataSync === 'object') {
    out.dataSync = {
      needed: ai.dataSync.needed === true,
      mode: ai.dataSync.needed === true ? 'upload' : 'share',
      reason: str(ai.dataSync.reason, out.dataSync.reason),
      sharedDirs: out.dataSync.sharedDirs,
      items: Array.isArray(ai.dataSync.items)
        ? ai.dataSync.items.slice(0, 10).map((it) => ({
          localDir: str(it && it.localDir, ''),
          remoteDir: str(it && it.remoteDir, ''),
          note: str(it && it.note, ''),
          kind: ['share', 'upload', 'upload?'].includes(it && it.kind) ? it.kind : 'unknown',
        })).filter((it) => it.localDir)
        : out.dataSync.items,
      importMode: ai.dataSync.importMode === 'command' ? 'command' : 'none',
      importCommand: typeof ai.dataSync.importCommand === 'string' ? ai.dataSync.importCommand.slice(0, 1000) : '',
    }
  }
  if (Array.isArray(ai.missingFiles)) {
    out.missingFiles = ai.missingFiles.slice(0, 30)
      .map((m) => ({ path: str(m && m.path, ''), why: str(m && m.why, '') }))
      .filter((m) => m.path)
  }
  if (Array.isArray(ai.prerequisites)) {
    out.prerequisites = [...out.prerequisites, ...ai.prerequisites.slice(0, 20)
      .map((p) => ({ item: str(p && p.item, ''), why: str(p && p.why, ''), how: str(p && p.how, '') }))
      .filter((p) => p.item)]
    out.prerequisites = [...new Map(out.prerequisites.map((p) => [p.item, p])).values()]
  }
  if (Array.isArray(ai.risks)) out.risks = ai.risks.map((r) => String(r)).filter(Boolean).slice(0, 20)
  // 已有部署结论：证据来自确定性体检，AI 只能补充判断、必须点名必须保留的东西与接管步骤
  if (ai.existingDeployment && typeof ai.existingDeployment === 'object' && out.existing) {
    const ex = ai.existingDeployment
    out.existing = {
      ...out.existing,
      aiSummary: str(ex.summary, ''),
      aiKind: ['managed', 'legacy', 'none'].includes(ex.kind) ? ex.kind : '',
      mustPreserve: Array.isArray(ex.mustPreserve) ? ex.mustPreserve.map((x) => String(x)).filter(Boolean).slice(0, 10) : [],
    }
    if (Array.isArray(ex.adoptPlan) && ex.adoptPlan.length) {
      out.migrationPlan = ex.adoptPlan.map((x) => String(x)).filter(Boolean).slice(0, 12)
    }
  }
  // 文件行：以启发式的「待办清单」为底，AI 的 files（含内容）与 fileRequests（仅清单）覆盖同路径项
  const rows = out.deployMode === heuristic.deployMode ? [...(out.files || [])] : []
  const upsert = (row) => {
    const i = rows.findIndex((r) => r.path === row.path)
    if (i < 0) rows.push(row)
    else rows[i] = { ...rows[i], ...row, content: row.content || rows[i].content || '' }
  }
  // 被截断修复过的 JSON：生成文件的内容可能只有半截，写入会产出坏脚本，一律丢弃
  const aiFiles = Array.isArray(ai.files) && !ai.__repaired ? ai.files.slice(0, 12) : []
  if (Array.isArray(ai.files) && ai.__repaired) {
    out.risks = [...(out.risks || []), 'AI 输出被长度上限截断，已丢弃其生成的部署文件内容（避免写入半截脚本）：请在文件清单中逐个生成后再写入']
  }
  for (const f of aiFiles) {
    const p = assertWritablePath(f && f.path)
    if (!p.ok) {
      out.risks = [...(out.risks || []), `AI 建议生成的文件被拒绝（${f && f.path}）：${p.error}`]
      continue
    }
    const content = (typeof (f && f.content) === 'string' ? f.content : '').replace(/\r\n/g, '\n')
    if (!content.trim()) continue // 空内容不作为「已生成」采纳，留待界面按需生成
    if (Buffer.byteLength(content, 'utf8') > MAX_GENERATED_BYTES) {
      out.risks = [...(out.risks || []), `AI 生成的文件过大已丢弃：${p.rel}`]
      continue
    }
    upsert({ path: p.rel, action: f.action === 'update' ? 'update' : 'create', purpose: str(f && f.purpose, ''), content })
  }
  for (const f of Array.isArray(ai.fileRequests) ? ai.fileRequests.slice(0, 8) : []) {
    const p = assertWritablePath(f && f.path)
    if (!p.ok) continue
    upsert({
      path: p.rel,
      action: (f && f.action) === 'update' ? 'update' : 'create',
      purpose: str(f && f.purpose, ''),
      content: '',
    })
  }
  out.files = rows
  out.executionMode = out.deployMode === 'docker' && heuristic.executionMode === 'auto' ? 'auto' : out.deployMode
  refreshReadiness(out, Array.isArray(ai.missingFiles) ? out.missingFiles : [])
  if (out.deployMode === 'docker') {
    const explicit = new Set([...(Array.isArray(ai.files) ? ai.files : []), ...(Array.isArray(ai.fileRequests) ? ai.fileRequests : [])].map((file) => file && file.path))
    out.files = out.files.filter((row) => !/^(docker-compose|compose)[\w.-]*\.ya?ml$/i.test(path.posix.basename(row.path))
      || row.path === out.composeFile || explicit.has(row.path))
    if (!out.files.some((row) => row.path === out.composeFile) && out.missingFiles.some((item) => item.path === out.composeFile)) {
      out.files.push({ path: out.composeFile, action: 'create', purpose: 'Docker 形态需要的 Compose 编排', content: '' })
    }
    if (out.files.some((row) => /^Dockerfile\./.test(path.posix.basename(row.path)))) {
      out.files = out.files.filter((row) => row.path !== 'Dockerfile' || explicit.has(row.path))
    }
  }
  return out
}

/**
 * 把方案写回部署配置（走 deploy-projects.save，凭据按 id 原样保留）。
 * plan 里只取部署形态相关字段；凭据、服务器地址等敏感配置不在方案内，不会被改动。
 */
function applyPlan(projectId, targetId, plan) {
  const all = projects.list()
  const project = all.find((p) => p.id === projectId)
  if (!project) return { ok: false, error: '项目配置不存在，请先保存项目' }
  if (!plan || typeof plan !== 'object') return { ok: false, error: '方案为空' }
  const payload = JSON.parse(JSON.stringify(project))
  if (plan.deployMode === 'script' || plan.deployMode === 'docker') {
    payload.deployMode = plan.deployMode === 'docker' && plan.executionMode === 'auto' && project.deployMode === 'auto' ? 'auto' : plan.deployMode
  }
  if (typeof plan.composeFile === 'string' && plan.composeFile.trim()) payload.composeFile = plan.composeFile.trim()
  if (plan.scriptMode && typeof plan.scriptMode === 'object') {
    payload.scriptMode = { ...payload.scriptMode, ...plan.scriptMode, packageCommand: String(plan.scriptMode.packageCommand || '') }
  }
  if (plan.version && typeof plan.version === 'object') {
    payload.version = plan.version.strategy === 'manual'
      ? { strategy: 'manual', manual: String(plan.version.manual || '').trim() }
      : { strategy: 'auto', manual: '' }
  }
  const target = targetId ? (payload.targets || []).find((t) => t.id === targetId) : payload.targets[0]
  if (!target) return { ok: false, error: '部署环境已不存在，请重新体检' }
  if (target) {
    if (plan.health && typeof plan.health === 'object') {
      const existingUrl = String((target.health && target.health.url) || '').trim()
      const planUrl = String(plan.health.url || '').trim()
      // 完整配置（manual）项目的健康地址属用户领地：已有可用地址不被方案推断/AI 猜测悄悄替换
      // （推断可能命中数据库端口，AI 只能按常见端口猜）；极简配置（quick）保留「AI 增强应生效」的契约
      const guarded = payload.configMode !== 'quick' && /^https?:\/\//i.test(existingUrl) && planUrl !== existingUrl
      target.health = guarded ? { ...target.health } : { ...target.health, ...plan.health }
    }
    if (plan.db && typeof plan.db === 'object') target.db = { ...target.db, ...plan.db }
    if (plan.dataSync && typeof plan.dataSync === 'object') {
      const items = Array.isArray(plan.dataSync.items) ? plan.dataSync.items : []
      const uploads = items.filter((it) => it.kind === 'upload' || it.kind === 'upload?')
      if (plan.dataSync.needed && (uploads.length !== 1 || items.some((it) => !['share', 'upload', 'upload?'].includes(it.kind)))) {
        return { ok: false, error: '数据同步仅支持一个明确的上传目录；请重新生成带目录用途的方案，或在部署设置中手动选择，尚未套用任何配置' }
      }
      const first = uploads[0] || {}
      target.dataSync = {
        ...target.dataSync,
        enabled: plan.dataSync.needed === true && uploads.length === 1,
        localDir: first.localDir || target.dataSync.localDir,
        remoteDir: first.remoteDir || target.dataSync.remoteDir,
        importMode: plan.dataSync.importMode === 'command' ? 'command' : 'none',
        importCommand: plan.dataSync.importCommand || '',
      }
    }
  }
  const r = projects.save(payload)
  return { ok: !!(r && r.ok), id: (r && r.id) || projectId }
}

module.exports = { MAX_GENERATED_BYTES, extractJson, mergePlan, applyPlan }
