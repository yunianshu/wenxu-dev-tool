/**
 * 诊断流程 —— diagnose：本地体检 → 服务器体检 → 确定性方案 → AI 增强（可选，失败即降级）；
 * generateQuickConfig：极简配置发布前，在诊断结果上按保守规则生成部署配置并写回
 * （不回退用户已明确配置的项）。文件内容不在这里生成，见 ai-deploy-files。
 */
const fs = require('fs')
const path = require('path')
const projects = require('./deploy-projects')
const store = require('../store')
const aiService = require('../ai-service')
const { redactAiText, scanForTarget, collectProjectEvidence, supplementEvidence } = require('./ai-deploy-evidence')
const { scanRemote } = require('./ai-deploy-remote-scan')
const { buildHeuristicPlan } = require('./ai-deploy-heuristic')
const { buildPrompt, completeWithoutReasoning } = require('./ai-deploy-prompt')
const { extractJson, mergePlan, applyPlan } = require('./ai-deploy-plan')

/**
 * 完整诊断：本地体检 → 服务器体检 → AI 方案（可选）。
 * @returns {Promise<{local, remote, plan, ai:{used, error, model}, heuristic}>}
 */
async function diagnose(projectId, targetId, opts = {}) {
  const project = projects.list().find((p) => p.id === projectId)
  if (!project) throw new Error('项目配置不存在，请先保存项目')
  const targets = Array.isArray(project.targets) ? project.targets : []
  const target = targetId ? targets.find((t) => t.id === targetId) : targets[0] || null
  if (targetId && !target) throw new Error('部署环境已不存在，请重新体检')
  const local = scanForTarget(project, target)
  const evidence = collectProjectEvidence(project, target, local)
  local.stack = evidence.stack
  let remote = { ok: false, error: '未执行服务器体检' }
  if (opts.skipRemote !== true) {
    try {
      remote = await scanRemote(project, target)
    } catch (err) {
      remote = { ok: false, error: (err && err.message) || String(err) }
    }
  }
  const heuristic = buildHeuristicPlan(project, target || {}, local, remote)
  // AI 增强：未配置 Key/模型或调用失败时静默降级为启发式结论
  const result = { local, remote, heuristic, plan: heuristic, ai: { used: false, error: '', model: '' } }
  if (opts.useAi === false) return result
  const cfg = store.load()
  const apiKey = store.getApiKey()
  const model = (opts.model || cfg.ai.model || '').trim()
  if (!apiKey || !model) {
    result.ai.error = !apiKey ? '未配置 AI Key（设置 → AI 模型）' : '未配置模型名称'
    return result
  }
  try {
    // 结构化输出：优先关闭推理、网关不支持该参数时回落（规则与原因见 completeWithoutReasoning）。
    const supplements = []
    const ask = async (compressed, omitFiles, effort) => aiService.complete({
      baseUrl: cfg.ai.baseUrl,
      apiKey,
      model,
      temperature: 0.2,
      maxTokens: 16384,
      reasoningEffort: effort,
      messages: [...buildPrompt({ project, target: target || {}, local, remote, heuristic, compressed, omitFiles, evidence }), ...supplements],
    })
    const askWithFallback = (compressed, omitFiles) => completeWithoutReasoning((effort) => ask(compressed, omitFiles, effort))
    let res = await askWithFallback(false, false)
    let truncated = res.finishReason === 'length'
    let parsed = String(res.text || '').trim() ? extractJson(res.text) : null
    for (let round = 0; Array.isArray(parsed?.readFiles) && !truncated && !parsed.__repaired && round < 3; round++) {
      const extra = supplementEvidence(project, target, local, parsed.readFiles)
      supplements.push({ role: 'assistant', content: JSON.stringify({ readFiles: parsed.readFiles.slice(0, 8) }) },
        { role: 'user', content: `安全补读的项目证据（${round + 1}/3）：${JSON.stringify(extra)}。请继续输出完整方案，读取失败不能当作文件存在。` })
      res = await askWithFallback(false, false)
      truncated = res.finishReason === 'length'
      parsed = String(res.text || '').trim() ? extractJson(res.text) : null
    }
    if (Array.isArray(parsed?.readFiles)) {
      result.ai.error = '项目证据补读已达到上限，尚未生成完整部署方案'
      return result
    }
    // 正文为空（模型忽略 reasoning_effort）或输出被截断：压缩提示词（去掉既有文件全文），
    // 且改为「只要方案 + 文件清单」，文件内容留到用户点「生成」时按单个文件单独生成
    if (!parsed || truncated || parsed.__repaired) {
      const res2 = await askWithFallback(true, true)
      const parsed2 = String(res2.text || '').trim() ? extractJson(res2.text) : null
      if (parsed2 && !parsed2.__repaired) {
        parsed = parsed2
        truncated = false
      } else if (!parsed) {
        parsed = parsed2
        truncated = res2.finishReason === 'length'
      }
    }
    if (!parsed) {
      result.ai.error = truncated
        ? '模型输出被长度上限截断（推理内容占满预算）：建议在设置中改用非推理模型，或提高模型输出上限'
        : 'AI 未返回可解析的 JSON（可重试；已给出确定性结论）'
      return result
    }
    if (parsed.error) {
      result.ai.error = `部署准备需要补充：${redactAiText(parsed.error)}`
      return result
    }
    result.plan = mergePlan(heuristic, parsed)
    // 文件行标注本地是否已存在（界面据此提示「覆盖会先备份」）
    for (const f of result.plan.files || []) {
      f.exists = fs.existsSync(path.join(local.root, f.path))
      f.hasContent = !!(f.content && f.content.trim())
    }
    result.ai.used = true
    result.ai.model = res.model || model
    if (truncated || parsed.__repaired) {
      result.plan.filesPending = true
      result.plan.risks = [...(result.plan.risks || []), 'AI 输出达到长度上限：本轮只采纳部署方案，部署文件内容请在「④ 生成 / 改写部署文件」中逐个生成后再写入']
    }
  } catch (err) {
    result.ai.error = (err && err.message) || String(err)
  }
  return result
}

/**
 * 极简配置发布：按项目自动生成部署配置并写回（configMode='quick' 的项目在发布前调用）。
 * 用户输入只有三项——服务器选择（target.server）、服务器项目地址（target.remotePath）、
 * 是否同步本地数据（target.dataSync.enabled）；本函数生成其余全部派生配置：
 * 部署形态 / Compose 文件 / 脚本参数 / 版本策略 / 健康检查 / 数据库备份 / 数据同步明细。
 * 服务器地址、凭据与用户输入的部署目录不会被改动；导入命令的应用账号密码始终留空（凭据不自动生成）。
 * @param {{log?: (level: string, text: string) => void}} opts
 * @returns {Promise<{ok: boolean, error?: string, project?: object, plan?: object}>}
 */
async function generateQuickConfig(projectId, targetId, opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {}
  const project = projects.list().find((p) => p.id === projectId)
  if (!project) return { ok: false, error: '项目配置不存在，请先保存项目' }
  const target = (project.targets || []).find((t) => t.id === targetId) || (project.targets || [])[0]
  if (!target) return { ok: false, error: '项目缺少部署目标，请先保存项目' }
  if (!target.server || !target.server.host) return { ok: false, error: '请先选择部署服务器' }
  if (!String(target.remotePath || '').trim()) return { ok: false, error: '请先填写服务器项目地址（部署目录）' }

  const diag = await diagnose(projectId, target.id)
  const plan = diag.plan
  // ── 生成不得回退用户已经明确配置、且体检推断不优于现有值的项 ──
  const { plan: quickPlan, kept } = applyQuickKeepPlan(project, target, plan, diag.local)
  if (kept.length) log('info', `沿用已有配置：${kept.join('；')}`)
  // 数据同步开关由用户说了算：开启时从体检结论挑一个本地真实存在的目录作为同步源
  //（upload 项优先，其次 share 项；都没有则保留当前值），关闭时明确不启用
  const syncOn = !!(target.dataSync && target.dataSync.enabled)
  if (syncOn) {
    const items = Array.isArray(plan.dataSync && plan.dataSync.items) ? plan.dataSync.items : []
    const pick = items.find((it) => it.kind === 'upload' || it.kind === 'upload?')
      || items.find((it) => it.kind === 'share')
      || {
        localDir: String((target.dataSync && target.dataSync.localDir) || 'data'),
        remoteDir: String((target.dataSync && target.dataSync.remoteDir) || 'shared/data'),
      }
    quickPlan.dataSync = {
      ...quickPlan.dataSync,
      needed: true,
      items: [{ ...pick, kind: 'upload' }],
    }
  } else {
    quickPlan.dataSync = { ...quickPlan.dataSync, needed: false }
  }
  // 导入命令依赖应用账号（{user}/{secret} 占位）而用户尚未配置时（极简视图不提供凭据入口，
  // 凭据也绝不由生成流程写入），本次只同步文件，导入留给完整配置补全凭据后启用
  const importTpl = String((quickPlan.dataSync && quickPlan.dataSync.importCommand) || '')
  if (quickPlan.dataSync && quickPlan.dataSync.importMode === 'command'
    && /\{(user|secret)\}/.test(importTpl) && !(target.dataSync && target.dataSync.importSecretConfigured)) {
    quickPlan.dataSync.importMode = 'none'
    log('warn', '同步后的导入命令需要应用账号（未配置）：本次发布只同步文件，可在完整配置中补全账号后启用导入')
  }
  // 服务器体检失败时启发式方案可能给出「开启备份但容器名/库名为空」，发布检查会拦截：
  // 降级为不备份并写日志说明（需要备份的用户可切到完整配置补全）。
  // 手动指定的数据库不在此列——那是用户自己填的，保持原样由发布检查给出明确报错。
  if (quickPlan.db && quickPlan.db.enabled === true
    && !(String(quickPlan.db.container || '').trim() && String(quickPlan.db.name || '').trim())
    && !(target.db && target.db.strategy === 'manual')) {
    quickPlan.db.enabled = false
    log('warn', '数据库容器名/库名识别不全，本次发布不自动备份数据库（可在完整配置中补全后开启）')
  }
  const applied = applyPlan(projectId, target.id, quickPlan)
  if (!applied || !applied.ok) return { ok: false, error: (applied && applied.error) || '自动生成部署配置失败' }

  const fresh = projects.list().find((p) => p.id === projectId)
  const freshTarget = (fresh.targets || []).find((t) => t.id === target.id) || (fresh.targets || [])[0] || {}
  const lines = [
    `部署形态：${fresh.deployMode === 'script' ? '脚本部署' : 'Docker Compose'}（${plan.deployModeReason || '按项目文件推断'}）`,
    fresh.deployMode === 'docker' ? `Compose 文件：${fresh.composeFile}` : `产物目录：${fresh.scriptMode.artifactDir}，升级脚本：${fresh.scriptMode.upgradeScript}`,
    `健康检查：${freshTarget.health && freshTarget.health.enabled ? freshTarget.health.url : '未启用'}`,
    `数据库备份：${freshTarget.db && freshTarget.db.enabled ? `${freshTarget.db.type} ${freshTarget.db.container}/${freshTarget.db.name}` : '未启用'}`,
    `数据同步：${freshTarget.dataSync && freshTarget.dataSync.enabled ? `${freshTarget.dataSync.localDir} → ${freshTarget.dataSync.remoteDir}` : '未启用'}`,
  ]
  log('info', `已按项目生成部署配置（来源：${plan.source === 'ai' ? 'AI 增强体检' : '本地体检'}，服务器项目地址保持 ${target.remotePath}）`)
  for (const line of lines) log('info', line)
  if (diag.ai.error) log('warn', `AI 增强不可用（${diag.ai.error}），已按体检结论生成`)
  return { ok: true, project: fresh, plan: quickPlan }
}

/**
 * 极简生成的保守规则（纯函数，不落盘）：已有项目切到极简后，生成不得回退用户已经明确
 * 配置、且体检推断不优于现有值的项——这些值往往刻意设定（线上版本、手动健康地址、
 * 指定数据库实例），让位于推断值（本地文件里的旧版本、按端口猜的地址、按镜像猜的容器）
 * 会造成发布事故。返回调整后的 plan 与被沿用项说明（供日志与预演）。
 */
function applyQuickKeepPlan(project, target, plan, local) {
  const out = JSON.parse(JSON.stringify(plan))
  const kept = []
  // 版本：极简视图没有版本输入项，版本由发布卡「新版本」管理；生成值来自本地文件，
  // 可能低于线上（源项目 VERSION 停在旧版本、发布版本由手动指定）——一律不动已有手动版本
  if (project.version && project.version.strategy === 'manual' && String(project.version.manual || '').trim()) {
    out.version = { strategy: 'manual', manual: String(project.version.manual).trim() }
    kept.push(`版本保持手动 ${out.version.manual}`)
  }
  // 健康检查：手动地址是用户确认过的业务接口，生成值只按 Compose 端口推断（可能命中数据库端口）
  if (target.health && target.health.strategy === 'manual') {
    out.health = { ...target.health }
    kept.push('健康检查保持现有地址')
  }
  // 数据库：手动指定或明确关闭都保持——生成值在服务器体检失败时拿不到容器名，会退化成「不备份」
  if (target.db && (target.db.strategy === 'manual' || target.db.strategy === 'off')) {
    out.db = { ...target.db }
    kept.push(target.db.strategy === 'off'
      ? '数据库保持不备份'
      : `数据库保持指定实例 ${target.db.container || ''}/${target.db.name || ''}`.trim())
  }
  // 部署形态：推断出的形态缺少必需部署文件（如被判成脚本部署但项目没有 upgrade.sh）时，
  // 保留现有可用形态，避免把原本能发布的项目改成发布即失败
  if (Array.isArray(out.missingFiles) && out.missingFiles.length && existingFormUsable(project, local)) {
    out.deployMode = project.deployMode
    out.composeFile = project.composeFile
    out.scriptMode = project.scriptMode
    kept.push(`部署形态保持现有 ${project.deployMode === 'script' ? '脚本部署' : 'Docker Compose'}（推断形态缺 ${out.missingFiles.map((m) => m.path).join('、')}）`)
  }
  return { plan: out, kept }
}

/**
 * 现有配置的部署形态是否具备发布条件（用于「推断形态缺文件时保留现有形态」）。
 * 只认用户明确选择过的 docker / script：auto 是「未配置」的默认值，应让位于更具体的推断结果。
 * local 为 scanLocal 结果——docker 看是否探测到 Compose；script 看升级脚本或打包命令是否具备。
 */
function existingFormUsable(project, local) {
  if (!local || !local.exists) return false
  if (project.deployMode === 'docker') return local.compose.files.length > 0
  if (project.deployMode === 'script') {
    return !!(local.releaseScripts.upgrade || (project.scriptMode && String(project.scriptMode.packageCommand || '').trim()))
  }
  return false
}

module.exports = { diagnose, generateQuickConfig, applyQuickKeepPlan }
