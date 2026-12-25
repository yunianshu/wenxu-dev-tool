#!/usr/bin/env node
/**
 * 混合发布：本机编译签名 Windows NSIS（复用本机 Rust 缓存），预传到草稿 GitHub Release，
 * 再通过 workflow_dispatch 触发云端只构建 macOS 与 Linux，最后由 CI 汇总生成 latest.json 并正式发布。
 *
 * 用法：
 *   node scripts/release-local-win.cjs                 # 使用 package.json 当前版本与对应 tag
 *   node scripts/release-local-win.cjs --version 1.4.195 --wait
 *   node scripts/release-local-win.cjs --no-build      # 复用 target/release/bundle/nsis 下已签名产物
 *   node scripts/release-local-win.cjs --dry-run       # 只做前置检查并打印计划，不写远端
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const DEFAULT_REPO = 'yunianshu/wenxu-dev-tool'

function logLine(msg) {
  console.log(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${msg}`)
}

function normalizeReleaseTag(input) {
  const raw = String(input || '').trim()
  const version = raw.startsWith('v') ? raw.slice(1) : raw
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`版本号格式无效：${raw}（应为 x.y.z 或 vx.y.z）`)
  return { version, tag: `v${version}` }
}

function githubAssetName(localFileName) {
  // GitHub Releases 上传后把文件名空格规范化为点；直接按规范后的名字上传保持 URL 精确一致
  return localFileName.replace(/\s+/g, '.')
}

function runGit(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function getToken() {
  const out = execSyncInput()
  const line = out.split(/\r?\n/).find((l) => l.startsWith('password='))
  if (!line) throw new Error('无法从 git credential 获取 GitHub token')
  return line.slice('password='.length)
}

function execSyncInput() {
  return execFileSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
}

function makeApi(repo, token) {
  const base = `https://api.github.com/repos/${repo}`
  async function request(method, url, { jsonBody, binBody, contentType } = {}) {
    const headers = { Authorization: `token ${token}`, Accept: 'application/vnd.github+json' }
    let body
    if (jsonBody !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(jsonBody)
    } else if (binBody !== undefined) {
      headers['Content-Type'] = contentType || 'application/octet-stream'
      body = binBody
    }
    let lastErr = null
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetch(url.startsWith('http') ? url : `${base}${url}`, { method, headers, body })
        if (res.status === 204) return null
        const text = await res.text()
        if (!res.ok) throw new Error(`${method} ${url} 失败 HTTP ${res.status}：${text.slice(0, 300)}`)
        try { return JSON.parse(text) } catch { return text }
      } catch (err) {
        lastErr = err
        // 网络瞬断（fetch failed）自动重试；明确的 HTTP 4xx 错误不重试直接抛出
        if (/HTTP \d{3}/.test(err.message || '')) throw err
        await new Promise((r) => setTimeout(r, 3000))
      }
    }
    throw lastErr
  }

  return {
    request,
    async findRelease(tag) {
      const list = await request('GET', `/releases?per_page=50`)
      return (list || []).find((r) => r.tag_name === tag) || null
    },
    async uploadAsset(releaseId, name, buffer) {
      const url = `https://uploads.github.com/repos/${repo}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`
      const asset = await request('POST', url, { binBody: buffer })
      if (asset.size !== buffer.length) throw new Error(`上传资产 ${name} 后大小不一致：本地 ${buffer.length} 远端 ${asset.size}`)
      return asset
    },
  }
}

async function findExistingRelease(api, tag) {
  const list = await api.request('GET', '/releases?per_page=50')
  return (list || []).find((r) => r.tag_name === tag) || null
}

async function main() {
  const args = process.argv.slice(2)
  const flag = (name) => args.includes(name)
  const opt = (name) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : undefined
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const { version, tag } = normalizeReleaseTag(opt('--version') || opt('--tag') || pkg.version)
  if (pkg.version !== version) throw new Error(`package.json 版本为 ${pkg.version}，与目标版本 ${version} 不一致；请先完成发布提交与版本号升级`)

  const repo = opt('--repo') || process.env.GITHUB_REPO || DEFAULT_REPO
  const dryRun = flag('--dry-run')
  const wait = flag('--wait')
  const noBuild = flag('--no-build')

  const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD'])
  const headSha = opt('--commit') || runGit(['rev-parse', 'HEAD'])
  if (opt('--commit')) runGit(['merge-base', '--is-ancestor', headSha, 'HEAD'])
  const dirty = runGit(['status', '--porcelain', '--untracked-files=no'])
  if (dirty) throw new Error('工作区存在未提交的已跟踪文件改动，为保证本机包与云端包代码一致，请先提交后再运行。')

  execFileSync('git', ['fetch', 'origin', 'main'], { cwd: ROOT, stdio: 'ignore' })
  const remoteTagLine = runGit(['ls-remote', 'origin', `refs/tags/${tag}`])
  const remoteTagSha = remoteTagLine ? remoteTagLine.split(/\s+/)[0] : ''

  const keyDir = path.join(os.homedir(), '.tauri')
  const keyFile = path.join(keyDir, 'personnel-plm-updater.key')
  const pwdFile = path.join(keyDir, 'personnel-plm-updater.password')
  if (!fs.existsSync(keyFile) || !fs.existsSync(pwdFile)) throw new Error(`缺少本机签名密钥文件：${keyDir} 下需有私钥与密码文件`)

  logLine(`[release-local-win] 版本 ${tag}，分支 ${branch}，HEAD ${headSha.slice(0, 7)}，仓库 ${repo}`)
  if (remoteTagSha) logLine(`[release-local-win] 远端已有 tag ${tag} -> ${remoteTagSha.slice(0, 7)}`)
  if (dryRun) {
    logLine('[release-local-win] dry-run 检查通过，未执行打包与上传。')
    return
  }

  const nsisDir = path.join(ROOT, 'src-tauri/target/release/bundle/nsis')
  const localExeName = `Personnel PLM_${version}_x64-setup.exe`
  const localExe = path.join(nsisDir, localExeName)
  const localSig = `${localExe}.sig`

  if (!noBuild) {
    const cargoBin = path.join(os.homedir(), '.cargo', 'bin')
    const tauriCli = path.join(ROOT, 'node_modules/@tauri-apps/cli/tauri.js')
    logLine('[release-local-win] 本机编译签名 Windows NSIS 安装包…')
    const r = spawnSync(process.execPath, [tauriCli, 'build', '--bundles', 'nsis'], {
      cwd: ROOT,
      stdio: 'inherit',
      env: {
        ...process.env,
        PATH: `${cargoBin}${path.delimiter}${process.env.PATH || ''}`,
        CI: 'true',
        TAURI_SIGNING_PRIVATE_KEY: fs.readFileSync(keyFile, 'utf8').trim(),
        TAURI_SIGNING_PRIVATE_KEY_PASSWORD: fs.readFileSync(pwdFile, 'utf8').trim(),
      },
    })
    if (r.status !== 0) throw new Error(`本地 Windows 打包失败（退出码 ${r.status}）`)
  }

  if (!fs.existsSync(localExe) || !fs.existsSync(localSig)) throw new Error(`未找到本机签名产物：${localExe} 或同名 .sig`)
  const exeBuf = fs.readFileSync(localExe)
  const sigBuf = fs.readFileSync(localSig)

  const token = getToken()
  const api = makeApi(repo, token)

  // 若远端已有非草稿 Release 则拒绝覆盖，保护已发布版本
  const existing = await findExistingRelease(api, tag)
  if (existing && !existing.draft) {
    throw new Error(`Release ${tag} 已经是正式发布状态，脚本拒绝向已发布版本预传覆盖。请使用新版本号。`)
  }
  if (remoteTagSha && remoteTagSha !== headSha) {
    throw new Error(`远端 tag ${tag} 指向 ${remoteTagSha.slice(0, 7)}，与本地 HEAD ${headSha.slice(0, 7)} 不一致，请先对齐 tag 或更新本地分支`)
  }

  let release = existing
  if (!release) {
    logLine(`[release-local-win] 创建草稿 Release（tag ${tag} 指向提交 ${headSha.slice(0, 7)}）…`)
    release = await api.request('POST', '/releases', {
      jsonBody: { tag_name: tag, target_commitish: headSha, name: tag, draft: true },
    })
  }

  const ghExeName = githubAssetName(localExeName)
  const ghSigName = githubAssetName(localSig.split(/[\\/]/).pop())
  const existingAssets = await api.request('GET', `/releases/${release.id}/assets?per_page=100`)
  const remoteExe = (existingAssets || []).find((a) => a.name === ghExeName)
  const remoteSig = (existingAssets || []).find((a) => a.name === ghSigName)

  let canSkipUpload = false
  if (remoteExe && remoteSig && remoteExe.size === exeBuf.length) {
    // .sig 只有几百字节，比对签名原文一致即可证明远端安装包与本地签名产物一致
    try {
      const res = await fetch(remoteSig.url, { headers: { Authorization: `token ${token}`, Accept: 'application/octet-stream' } })
      const text = res.ok ? (await res.text()).trim() : ''
      if (text && text === sigBuf.toString('utf8').trim()) canSkipUpload = true
    } catch { /* 比对失败则正常重传 */ }
  }

  if (canSkipUpload) {
    logLine(`[release-local-win] 草稿 Release 中已有与本地一致的 ${ghExeName} 及签名，跳过重复上传。`)
  } else {
    for (const item of existingAssets || []) {
      if (item.name === ghExeName || item.name === ghSigName) {
        await api.request('DELETE', `/releases/assets/${item.id}`)
      }
    }
    logLine(`[release-local-win] 上传 ${ghExeName}（${(exeBuf.length / 1048576).toFixed(1)} MB）与签名…`)
    await api.uploadAsset(release.id, ghExeName, exeBuf)
    await api.uploadAsset(release.id, ghSigName, sigBuf)
  }

  logLine(`[release-local-win] 触发 GitHub Actions 只构建 macOS / Linux 并汇总发布…`)
  const since = new Date(Date.now() - 5000).toISOString()
  const dispatchInputs = { skip_windows_build: 'true', appimage_release_tag: '', release_tag: tag, build_ref: headSha }
  const macRunner = opt('--mac-runner')
  if (macRunner) dispatchInputs.macos_runner = macRunner
  await api.request('POST', '/actions/workflows/build.yml/dispatches', {
    jsonBody: { ref: branch, inputs: dispatchInputs },
  })

  let run = null
  for (let i = 0; i < 10 && !run; i++) {
    await new Promise((r) => setTimeout(r, 3000))
    const runs = await api.request('GET', `/actions/runs?event=workflow_dispatch&per_page=10`)
    run = (runs.workflow_runs || []).find((r) => r.head_branch === branch && r.event === 'workflow_dispatch' && r.created_at >= since)
  }
  if (!run) throw new Error('已触发 workflow_dispatch，但未在列表中找到新任务，请前往 Actions 页面查看')
  logLine(`[release-local-win] CI 任务已启动：${run.html_url}`)

  if (!wait) {
    logLine(`[release-local-win] 已后台运行；如需盯到发布完成可加 --wait 重新调用监控。`)
    return
  }

  const deadline = Date.now() + 40 * 60 * 1000
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 30000))
    const current = await api.request('GET', `/actions/runs/${run.id}`)
    logLine(`[release-local-win] ${new Date().toLocaleTimeString()} ${current.status} ${current.conclusion || ''}`)
    if (current.status === 'completed') {
      if (current.conclusion !== 'success') {
        const jobs = await api.request('GET', `/actions/runs/${run.id}/jobs?per_page=10`)
        for (const j of jobs.jobs || []) logLine(`  ${j.name}: ${j.conclusion}`)
        throw new Error(`云端构建/发布未成功：${current.conclusion}`)
      }
      const finalRelease = await findExistingRelease(api, tag)
      const hasLatest = (finalRelease?.assets || []).some((a) => a.name === 'latest.json')
      if (!finalRelease || finalRelease.draft || !hasLatest) throw new Error('任务成功但 Release 未正式发布或缺 latest.json')
      logLine(`[release-local-win] 发布完成：${finalRelease.html_url}`)
      return
    }
  }
  throw new Error('等待 CI 完成超时，请前往 Actions 页面查看')
}

if (require.main === module) {
  main().catch((e) => {
    console.error(`[release-local-win] 失败：${e.message}`)
    process.exit(1)
  })
}

module.exports = { normalizeReleaseTag, githubAssetName }
