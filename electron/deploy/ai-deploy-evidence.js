/**
 * 交给 AI 的项目证据 —— 送给模型的内容一律先脱敏（凭据、密钥、连接串），
 * 再按总量上限挑选既有部署文件内容；生成与补读共用同一套隔离边界（同步数据只提供目录用途）。
 */
const path = require('path')
const projectEvidence = require('./project-evidence')
const { scanLocal } = require('./ai-deploy-scan')

/** 送给 AI 的既有部署文件内容总量上限（超出则截断并标注） */
const AI_FILE_PAYLOAD_BYTES = 48 * 1024

/** 发给模型前隐藏常见凭据字面量；保留纯环境变量引用。 */
function redactAiText(value) {
  const text = String(value || '').replace(
    /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/g,
    '[已隐藏私钥]',
  )
  let blockIndent = -1
  return text.split('\n').map((line) => {
    const indent = line.match(/^\s*/)[0].length
    if (blockIndent >= 0 && (indent > blockIndent || !line.trim())) return ''
    blockIndent = -1
    // JSON 中的文件正文含转义换行，先还原再脱敏，避免误删整组安全变量引用。
    if (/^\s*[\[{]/.test(line)) {
      try {
        const structured = JSON.parse(line)
        if (structured && typeof structured === 'object') return JSON.stringify(safeAiValue(structured))
      } catch { /* 非完整 JSON 按普通文本处理 */ }
    }
    // 不把敏感变量的默认值当成安全引用，例如 ${PASSWORD:-真实密码}。
    const literal = line.replace(/\$\{[A-Za-z_][\w]*\}|\$[A-Za-z_][\w]*/g, '[变量引用]')
    const assignment = literal.match(/(?:[\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|encryption[_-]?key|signing[_-]?key|service[_-]?key|authorization|credential|connection[_-]?string|dsn)[\w.-]*["']?\s*[:=]\s*)(.*)/i)
    const credential = assignment && assignment[1].replace(/["'\s,}]/g, '') !== '[变量引用]'
    if (credential || /:\/\/[^\s/@]+:[^\s/@]+@|\b(?:Bearer|Basic)\s+\S+|(?:^|\s)(?:--password|--token|--secret|--api-key|--user|-u|-p)\s+\S+/i.test(literal)) {
      if (credential) blockIndent = indent
      return `${' '.repeat(indent)}# [已隐藏凭据内容]`
    }
    return line
  }).join('\n')
}

function safeAiValue(value) {
  if (typeof value === 'string') return redactAiText(value)
  if (Array.isArray(value)) return value.map(safeAiValue)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => {
    const sensitive = /password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|encryption[_-]?key|signing[_-]?key|service[_-]?key|authorization|credential|connection[_-]?string|dsn/i.test(k)
    if (sensitive) return [k, safeCredentialValue(v)]
    return [k, safeAiValue(v)]
  }))
  return value
}

/** 生成给 AI 的本地文件内容清单（总量受控） */
function pickFileContentsForAi(local) {
  const out = []
  let total = 0
  for (const f of local.fileContents || []) {
    if (total + f.content.length > AI_FILE_PAYLOAD_BYTES) {
      out.push({ path: f.path, content: '…（内容过长，已省略）' })
      continue
    }
    total += f.content.length
    out.push({ ...f, content: redactAiText(f.content) })
  }
  return out
}

function safeCredentialValue(value) {
  if (Array.isArray(value)) return value.map(safeCredentialValue)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, safeCredentialValue(item)]))
  return !value || /^\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*)$/.test(String(value)) ? value : '[已隐藏凭据]'
}

/** 生成与补读共用隔离边界；同步数据只提供目录用途，不发送业务内容。 */
function evidenceOptions(project, target, local) {
  const sync = target && target.dataSync
  let directory = ''
  if (sync && sync.enabled) {
    // 体检必须能解释“目录尚不存在”，不能因预检查失败而中断整个方案生成。
    const root = path.resolve(project.localPath)
    directory = path.relative(root, path.resolve(root, String(sync.localDir || 'data'))).replace(/\\/g, '/')
    if (!directory || directory === '..' || directory.startsWith('../') || path.isAbsolute(directory)) throw new Error('数据同步目录必须位于项目内且不能是项目根目录')
  }
  const key = (value) => process.platform === 'win32' ? value.toLowerCase() : value
  return { local, redact: redactAiText, exclude: (rel) => !!directory
    && (key(rel) === key(directory) || key(rel).startsWith(key(directory) + '/')) }
}

function collectProjectEvidence(project, target, local) {
  const evidence = projectEvidence.collectEvidence(project, evidenceOptions(project, target, local))
  if (local && target?.dataSync?.enabled && !local.version.version) {
    // 有同步范围时旧版本扫描不能递归读取其内容，只解析已经安全收集的版本依据。
    const ordered = [...evidence.files].sort((a, b) => a.path.split('/').length - b.path.split('/').length
      || (path.posix.basename(a.path) === 'VERSION' ? -1 : path.posix.basename(b.path) === 'VERSION' ? 1 : a.path.localeCompare(b.path)))
    for (const file of ordered) {
      const base = path.posix.basename(file.path)
      let version = ''
      try {
        if (base === 'VERSION') version = file.content.trim().split(/\r?\n/)[0]
        else if (base === 'package.json') version = JSON.parse(file.content).version || ''
        else if (base === 'pom.xml') version = file.content.replace(/<parent>[\s\S]*?<\/parent>/, '').match(/<version>\s*([^<]+)<\/version>/)?.[1] || ''
        else if (/^(build\.gradle(?:\.kts)?|pyproject\.toml|pubspec\.yaml)$/.test(base)) version = file.content.match(/^\s*version\s*(?:=|:)?\s*["']?([\d][\w.+-]*)/m)?.[1] || ''
        else if (/\.csproj$/i.test(base)) version = file.content.match(/<(?:Version|VersionPrefix|AssemblyVersion)>\s*([^<]+)</i)?.[1] || ''
      } catch { /* 截断或无版本的构建清单继续尝试下一项 */ }
      if (/^\d+(?:\.\d+){0,3}(?:[-+][0-9A-Za-z.-]+)?$/.test(String(version).trim())) {
        local.version = { version: String(version).trim(), source: file.path }
        break
      }
    }
  }
  return evidence
}

function scanForTarget(project, target) {
  return scanLocal(project, target?.dataSync?.enabled ? { skipContent: evidenceOptions(project, target).exclude } : undefined)
}

function supplementEvidence(project, target, local, paths) {
  return projectEvidence.readEvidence(project, paths.slice(0, 8), { ...evidenceOptions(project, target, local), maxTotal: 30000 })
}

module.exports = {
  redactAiText, safeAiValue, pickFileContentsForAi, scanForTarget, collectProjectEvidence, supplementEvidence,
}
