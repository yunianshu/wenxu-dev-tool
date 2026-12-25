#!/usr/bin/env node
/**
 * 混合发布（本地 Windows + 云端 mac/Linux）时，在 CI publish 中把预先上传到该 tag 草稿 Release 的
 * Windows NSIS 安装包和 .sig 下载到本地 release-files 目录，供 latest.json 清单脚本读取。
 *
 * 用法（CI 中）：
 * GITHUB_TOKEN=<token> node scripts/fetch-prebuilt-windows.cjs --tag v1.4.195 --out release-files
 */
const fs = require('fs')
const path = require('path')

const DEFAULT_REPO = 'yunianshu/wenxu-dev-tool'

function selectWindowsAssets(release, tag) {
  if (!release || release.tag_name !== tag) throw new Error(`未找到 tag 为 ${tag} 的 Release`)
  const version = tag.replace(/^v/, '')
  const assets = Array.isArray(release.assets) ? release.assets : []
  const exes = assets.filter((a) => a.name.endsWith('_x64-setup.exe') && a.name.includes(`_${version}_`))
  if (exes.length !== 1) throw new Error(`Release ${tag} 中预构建的 Windows x64-setup.exe 数量应为 1，实际 ${exes.length}`)
  const exe = exes[0]
  const sig = assets.find((a) => a.name === `${exe.name}.sig`)
  if (!sig) throw new Error(`Release ${tag} 缺少 ${exe.name}.sig 签名资产`)
  return { exe, sig }
}

async function downloadAsset(asset, headers, dest) {
  const res = await fetch(asset.url, { headers: { ...headers, Accept: 'application/octet-stream' } })
  if (!res.ok) throw new Error(`下载资产 ${asset.name} 失败：HTTP ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (!buf.length) throw new Error(`下载资产 ${asset.name} 为空文件`)
  fs.writeFileSync(dest, buf)
  return buf.length
}

async function fetchPrebuiltWindows({ apiToken, repo = DEFAULT_REPO, tag, outDir, log = console.log }) {
  if (!apiToken) throw new Error('缺少 GITHUB_TOKEN，无法读取草稿 Release 资产')
  const headers = { Authorization: `token ${apiToken}`, Accept: 'application/vnd.github+json' }

  let release = null
  const tagRes = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, { headers })
  if (tagRes.ok) release = await tagRes.json()
  if (!release) {
    // /releases/tags 对草稿可能返回 404，再用列表兜底
    const listRes = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=50`, { headers })
    if (!listRes.ok) throw new Error(`查询 Release 列表失败：HTTP ${listRes.status}`)
    const list = await listRes.json()
    release = (list || []).find((r) => r.tag_name === tag)
  }

  const { exe, sig } = selectWindowsAssets(release, tag)
  fs.mkdirSync(outDir, { recursive: true })
  const exeLocal = path.join(outDir, exe.name)
  const sigLocal = `${exeLocal}.sig`
  const exeSize = await downloadAsset(exe, headers, exeLocal)
  const sigSize = await downloadAsset(sig, headers, sigLocal)
  if (exe.size && exeSize !== exe.size) throw new Error(`Windows 安装包下载大小不一致：期望 ${exe.size} 实际 ${exeSize}`)
  if (sigSize !== sig.size && sig.size) throw new Error(`签名文件下载大小不一致：期望 ${sig.size} 实际 ${sigSize}`)
  log(`[fetch-prebuilt-win] 已从草稿 Release 取回 ${exe.name}（${(exeSize / 1048576).toFixed(1)} MB）与 .sig`)
  return { exeLocal, sigLocal }
}

if (require.main === module) {
  const idxOut = process.argv.indexOf('--out')
  const idxTag = process.argv.indexOf('--tag')
  const outDir = idxOut >= 0 ? process.argv[idxOut + 1] : 'release-files'
  const tag = idxTag >= 0 ? process.argv[idxTag + 1] : process.env.RELEASE_TAG
  fetchPrebuiltWindows({
    apiToken: process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
    repo: process.env.GITHUB_REPO || process.env.GITHUB_REPOSITORY || DEFAULT_REPO,
    tag,
    outDir,
  }).then(() => process.exit(0)).catch((e) => {
    console.error(`[fetch-prebuilt-win] 失败：${e.message}`)
    process.exit(1)
  })
}

module.exports = { selectWindowsAssets, fetchPrebuiltWindows }
