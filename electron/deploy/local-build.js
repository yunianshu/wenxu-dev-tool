/**
 * 本机构建 —— 在本机为发布准备产物：补齐工具链与 Git Bash 的 shell 环境（localShellEnv）、
 * 执行项目的打包命令与发布副本准备命令、打包前后同步项目版本文件与发布说明。
 */
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const workspace = require('./build-workspace')
const releaseNotes = require('./release-notes')
const { emitStandaloneLog } = require('./deploy-events')
const { runLoggedShellCommand } = require('./local-command')
const { detectVersion, bumpVersionFiles, syncBackVersion } = require('./version-detector')

/**
 * 自动打包前同步项目版本号：手动指定的发布版本与项目版本文件不一致时，
 * 把项目内解析值等于旧版本的版本声明改写为发布版本——package.sh 等打包脚本
 * 读的是项目内版本号，不同步则产物永远落后于发布版本、匹配必然失败。
 * 自动识别版本即来自项目文件，天然一致，无需同步。返回日志文本（无需同步时为空）。
 * 版本推进的另一半在发布成功后（syncBackAfterRelease）：只有发布真正成功才写回源项目。
 */
function syncProjectVersionForPackage(project, ver) {
  if (ver.source !== '手动输入') return ''
  const cur = detectVersion(project.localPath)
  if (!cur.version || cur.version === ver.version) return ''
  if ((project.scriptMode || {}).autoBumpVersion === false) {
    return `项目版本文件为 ${cur.version}（${cur.source}），与发布版本 ${ver.version} 不一致且未开启自动同步，打包产物可能不含目标版本`
  }
  const changed = bumpVersionFiles(project.localPath, cur.version, ver.version)
  if (!changed.length) {
    return `项目版本文件为 ${cur.version}（${cur.source}），与发布版本 ${ver.version} 不一致，且未能自动同步版本文件；打包产物可能不含目标版本`
  }
  return `已将项目版本 ${cur.version} → ${ver.version}（同步 ${changed.join('、')}；仅修改本次构建副本）`
}

/**
 * 发布成功后把源项目版本文件写回发布版本：打包阶段的同步只发生在临时构建副本，
 * 源项目不跟上则版本文件永远停在旧值（如一直 1.0.5 起步）。只在全部发布步骤成功
 * 且未回滚时推进——失败/回滚/取消不留半改状态；不自动提交，工作区改动随用户下次提交。
 * 返回日志文本（无需写回时为空，发布结果不受写回成败影响）。
 */
function syncBackAfterRelease(project, ver) {
  if (ver.source !== '手动输入') return ''
  if ((project.scriptMode || {}).autoBumpVersion === false) return ''
  const back = syncBackVersion(project.localPath, ver.version)
  if (!back.version || back.version === ver.version) return ''
  if (!back.changed.length) {
    return `源项目版本仍为 ${back.version}，与发布版本 ${ver.version} 不一致且未能写回版本文件`
  }
  return `已将源项目版本 ${back.version} → ${ver.version}（同步 ${back.changed.join('、')}；不自动提交，随下次代码提交入库）`
}

/**
 * 打包前补齐发布说明文件：部分项目的打包脚本要求发布说明随版本提供
 * （如 Vantage 的 package.sh：docs/release-notes-<版本>.md 缺失即中止打包）。
 * 项目遵循该约定而目标版本文件缺失时，依据本次发布采集到的提交自动生成初稿，
 * 让「版本升级 → 打包」在工具内闭环，不必先回项目手工准备。返回日志文本（无需生成时为空）。
 */
function ensureReleaseNotesForPackage(project, ver, gitInfo) {
  if ((project.scriptMode || {}).autoReleaseNotes === false) return ''
  const ok = !!(gitInfo && gitInfo.ok && gitInfo.info)
  const commits = ok && Array.isArray(gitInfo.info.commits) ? gitInfo.info.commits : []
  const anchorLabel = ok ? gitInfo.info.anchorLabel : ''
  const r = releaseNotes.ensureNotesFile(project.localPath, ver.version, {
    appName: project.name, anchorLabel, commits,
  })
  if (!r.convention) return ''
  if (r.error) return `发布说明初稿生成失败：${r.error}（打包脚本可能因缺文件中止，可手工补写后重试）`
  if (!r.wrote) return ''
  return `已生成发布说明 ${r.file}（依据 ${commits.length} 条提交自动整理的初稿${anchorLabel ? `，${anchorLabel}` : ''}；仅写入本次构建副本）`
}

/**
 * Windows：定位 Git Bash 的 bin 目录。应用的进程 PATH 通常只有 Git\cmd（不含 bash.exe），
 * 裸 bash 命令会命中 System32 的 WSL bash——WSL 里跑不了 Windows 的打包工具链
 * （如 uv/maven，bash 的 exec 也不解析 .exe 后缀）。返回 null 表示未装 Git。
 */
function findGitBashDir(baseEnv = process.env) {
  if (process.platform !== 'win32') return null
  const roots = []
  for (const raw of String(envValue(baseEnv, 'Path') || '').split(';')) {
    const dir = raw.trim().replace(/[\\/]+$/, '')
    if (/[\\/]cmd$/i.test(dir)) roots.push(dir.slice(0, -4))
  }
  for (const key of ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA']) {
    const base = envValue(baseEnv, key)
    if (base) roots.push(key === 'LOCALAPPDATA' ? path.join(base, 'Programs', 'Git') : path.join(base, 'Git'))
  }
  for (const root of roots) {
    if (fs.existsSync(path.join(root, 'bin', 'bash.exe'))) {
      return path.join(root, 'bin')
    }
  }
  return null
}

/** Windows 环境键忽略大小写，避免同时生成 Path/PATH 后被 spawn 丢弃其中一个。 */
function envValue(env, name) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase())
  return key ? env[key] : undefined
}

/** 只读当前持久构建配置；桌面应用可能早于 Maven 安装启动，不能只依赖旧 process.env。 */
function readWindowsBuildEnv(baseEnv) {
  const systemRoot = envValue(baseEnv, 'SystemRoot') || 'C:/Windows'
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const command = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$snapshot = @{}
foreach ($scope in @('Machine', 'User')) {
  $key = if ($scope -eq 'Machine') {
    [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment')
  } else { [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment') }
  $values = @{}
  try {
    if ($key) { foreach ($name in @('Path', 'JAVA_HOME', 'MAVEN_HOME', 'M2_HOME')) {
      $value = $key.GetValue($name, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      if ($value -is [string]) { $values[$name] = $value }
    } }
  } finally { if ($key) { $key.Dispose() } }
  $snapshot[$scope] = $values
}
$snapshot | ConvertTo-Json -Compress
`
  try {
    const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
      encoding: 'utf8', windowsHide: true, timeout: 5000,
    })
    if (result.status === 0) return JSON.parse(result.stdout.trim().replace(/^\uFEFF/, ''))
  } catch { /* 无法读取时沿用继承配置，不阻断其他工具链。 */ }
  return {}
}

/** 只为本次打包补齐工具链与 Git Bash；有效继承 HOME 优先，当前持久 PATH 追加。 */
function localShellEnv(baseEnv, configuredEnv) {
  const env = { ...(baseEnv || process.env) }
  if (process.platform !== 'win32') return env
  const current = configuredEnv || readWindowsBuildEnv(env)
  const machine = current.Machine || {}
  const user = current.User || {}
  const variables = Object.fromEntries([machine, user, env].flatMap((source) =>
    Object.entries(source).map(([name, value]) => [name.toLowerCase(), value])))
  const expand = (value) => {
    let result = String(value || '').trim().replace(/^"(.*)"$/, '$1')
    for (let i = 0; i < 5; i++) {
      const next = result.replace(/%([^%]+)%/g, (match, name) => envValue(variables, name) || match)
      if (next === result) break
      result = next
    }
    return result
  }
  const toolDirs = []
  for (const name of ['JAVA_HOME', 'MAVEN_HOME', 'M2_HOME']) {
    const entry = name === 'JAVA_HOME' ? 'java.exe' : 'mvn'
    for (const source of [env, user, machine]) {
      const home = expand(envValue(source, name))
      if (!home || !fs.existsSync(path.join(home, 'bin', entry))) continue
      for (const key of Object.keys(env)) if (key.toUpperCase() === name) delete env[key]
      env[name] = home
      for (const key of Object.keys(variables)) if (key.toUpperCase() === name) delete variables[key]
      variables[name] = home
      toolDirs.push(path.join(home, 'bin'))
      break
    }
  }
  const pathKeys = Object.keys(env).filter((k) => k.toLowerCase() === 'path')
  const pathKey = pathKeys[0] || 'Path'
  const inherited = pathKeys.flatMap((key) => String(env[key] || '').split(';'))
  const dirs = [...toolDirs, ...inherited, ...String(envValue(machine, 'Path') || '').split(';'),
    ...String(envValue(user, 'Path') || '').split(';')].map(expand).filter(Boolean)
  for (const key of pathKeys) delete env[key]
  env[pathKey] = dirs.join(';')
  const bashDir = findGitBashDir(env)
  const seen = new Set()
  env[pathKey] = [...(bashDir ? [bashDir] : []), ...dirs].filter((dir) => {
    const normalized = path.normalize(dir).replace(/[\\/]$/, '').toLowerCase()
    if (seen.has(normalized)) return false
    seen.add(normalized)
    return true
  }).join(';')
  return env
}

/**
 * 执行项目打包命令（script 形态产物缺失时自动构建）：
 * 在项目根以 shell 运行 packageCommand，输出按行流到发布日志（[打包] 前缀）；
 * sourceDir 为源项目根（在构建副本里执行时与 cwd 不同），经
 * PLM_SOURCE_PROJECT_DIR 传给打包命令，供其定位源项目伴生资源（如仓库旁的 .tools）；
 * 超时杀整棵进程树；用户取消时同样终止。返回 { ok, problem? }。
 */
function runPackageCommand(project, sourceDir, operation) {
  const sm = project.scriptMode || {}
  const cmd = String(sm.packageCommand || '').trim()
  const timeoutMs = Math.max(30, Number(sm.packageTimeoutSec) || 900) * 1000
  const baseEnv = sourceDir && sourceDir !== project.localPath
    ? { ...process.env, PLM_SOURCE_PROJECT_DIR: sourceDir }
    : process.env
  return runLoggedShellCommand({
    cmd, cwd: project.localPath, timeoutMs, operation,
    log: operation?.log || emitStandaloneLog,
    prefix: '[打包]', subject: '打包', name: '打包命令', exitHint: '可调整超时或检查构建环境',
    isolateTempDir: { create: () => workspace.createBuildWorkspace(), release: (dir) => workspace.removeBuildWorkspace(dir) },
    env: (tempDir) => {
      const env = localShellEnv(baseEnv)
      // JDK 默认套接字目录来自 TEMP；仅迁移构建副本无法覆盖未显式配置的项目。
      if (tempDir) {
        for (const key of Object.keys(env)) {
          if (/^(temp|tmp)$/i.test(key)) delete env[key]
        }
        env.TEMP = tempDir.dir
        env.TMP = tempDir.dir
      }
      return env
    },
  })
}

/**
 * 执行发布副本准备命令（docker 形态、开启凭证校验且未发现匹配副本时）：
 * 在项目根运行，{version} 占位符替换为本次发布版本。命令由项目方提供
 * （把发布链的 prepare 参数化成稳定脚本），产出 output/<发布目录>/source/release-evidence.json。
 * 进程管理与打包命令一致（runLoggedShellCommand）：超时杀进程树、取消终止、行缓冲与 GBK 兼容日志。
 */
function runReleasePrepare(project, ver, operation) {
  const docker = project.docker || {}
  const cmd = String(docker.prepareCommand || '').trim().replaceAll('{version}', ver.version)
  const timeoutMs = Math.max(30, Number(docker.prepareTimeoutSec) || 900) * 1000
  return runLoggedShellCommand({
    cmd, cwd: project.localPath, timeoutMs, operation,
    log: operation?.log || emitStandaloneLog,
    env: () => localShellEnv(process.env),
    prefix: '[发布副本]', subject: '准备命令', name: '准备命令', exitHint: '可调整超时或检查准备脚本',
  })
}

module.exports = {
  findGitBashDir, localShellEnv, runPackageCommand, runReleasePrepare,
  syncProjectVersionForPackage, syncBackAfterRelease, ensureReleaseNotesForPackage,
}
