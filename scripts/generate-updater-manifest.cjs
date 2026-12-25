#!/usr/bin/env node
/**
 * 生成 Tauri updater 的 latest.json：
 * - Windows NSIS：*-setup.exe + 同名 .sig
 * - macOS：*.app.tar.gz + 同名 .sig（DMG 不能用于自动更新）
 * - Linux AppImage：*.AppImage 或 *.AppImage.tar.gz + 同名 .sig（AppImage 打包在 CI 中允许失败，有签名才带上）
 *
 * 用法：
 * node scripts/generate-updater-manifest.cjs --assets-dir <目录> --version <x.y.z> --tag <vX.Y.Z> \
 *   --repo <owner/repo> --out <latest.json 路径> [--changelog CHANGELOG.md]
 */
const fs = require('fs')
const path = require('path')

const DEFAULT_REPO = 'yunianshu/wenxu-dev-tool'

function listFilesRecursive(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFilesRecursive(full))
    else out.push(full)
  }
  return out
}

function extractChangelogSection(changelogText, version) {
  const lines = String(changelogText || '').split(/\r?\n/)
  const heading = new RegExp('^##\\s+' + version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(\\s|$)')
  const start = lines.findIndex((line) => heading.test(line.trim()))
  if (start < 0) return `Personnel PLM ${version}`
  const body = []
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break
    body.push(lines[i])
  }
  const text = body.join('\n').trim()
  return text || `Personnel PLM ${version}`
}

function pickPlatformBundles(files, version, macArch) {
  // 严格匹配当前版本号，禁止把目录里残留的其他版本安装包拼进 latest.json
  const withSig = files
    .filter((file) => path.basename(file).includes(`_${version}_`))
    .map((file) => ({ file, name: path.basename(file), sigFile: `${file}.sig` }))
    .filter(({ sigFile }) => fs.existsSync(sigFile))

  const windows = withSig.find((item) => item.name.endsWith('_x64-setup.exe')) || null
  const allMacSigned = files
    .map((file) => ({ file, name: path.basename(file), sigFile: `${file}.sig` }))
    .filter((item) => item.name.endsWith('.app.tar.gz') && fs.existsSync(item.sigFile))
  const macByArch = new Map()
  for (const item of allMacSigned) {
    const key = item.name.includes('x64') || item.name.includes('x86_64')
      ? 'darwin-x86_64'
      : (item.name.includes('aarch64') || item.name.includes('arm64') ? 'darwin-aarch64' : (macArch === 'x86_64' ? 'darwin-x86_64' : 'darwin-aarch64'))
    const list = macByArch.get(key) || []
    list.push(item)
    macByArch.set(key, list)
  }
  const mac = []
  for (const [key, list] of macByArch) {
    const versioned = list.filter((item) => item.name.includes(`_${version}_`))
    const candidates = versioned.length ? versioned : list
    // mac updater 包常命名为 <Product>.app.tar.gz 不带版本号：同一架构多于一个候选时拒绝盲选
    const uniqueNames = [...new Set(candidates.map((item) => item.name))]
    if (uniqueNames.length > 1) throw new Error(`平台 ${key} 存在多个候选 macOS 更新包，无法确认版本：${uniqueNames.join(', ')}`)
    mac.push({ ...candidates[0], key })
  }
  const linuxItem = withSig.find((item) => item.name.endsWith('.AppImage') || item.name.endsWith('.AppImage.tar.gz')) || null
  return { windows, mac, linux: linuxItem ? { ...linuxItem, key: 'linux-x86_64' } : null }
}

function buildUpdaterManifest({
  assetsDir,
  version,
  tag,
  repo = DEFAULT_REPO,
  changelogPath = path.resolve(__dirname, '../CHANGELOG.md'),
  notes,
  pubDate,
  macArch = 'aarch64',
  requiredPlatforms = ['windows-x86_64', 'darwin-aarch64'],
}) {
  if (!version || !/^\d+\.\d+\.\d+/.test(version)) throw new Error(`无效版本号：${version || '(空)'}`)
  if (tag !== `v${version}`) throw new Error(`tag（${tag}）与版本号 v${version} 不一致`)
  if (!assetsDir || !fs.existsSync(assetsDir)) throw new Error(`产物目录不存在：${assetsDir}`)

  const files = listFilesRecursive(assetsDir)
  const found = pickPlatformBundles(files, version, macArch)
  const entries = []

  const addEntry = (key, item) => {
    if (!item) {
      if (requiredPlatforms.includes(key)) throw new Error(`缺少平台 ${key} 的更新包或 .sig 签名文件`)
      return
    }
    const signature = fs.readFileSync(item.sigFile, 'utf8').trim()
    if (!signature) throw new Error(`签名文件为空：${item.sigFile}`)
    entries.push([
      key,
      {
        signature,
        // GitHub Releases 上传资产时会把文件名中的空格规范化为点（Personnel PLM -> Personnel.PLM）
        url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(item.name.replace(/\s+/g, '.'))}`,
      },
    ])
  }

  addEntry('windows-x86_64', found.windows)
  for (const item of found.mac) addEntry(item.key, item)
  if (found.linux) addEntry(found.linux.key, found.linux)

  const keys = entries.map(([key]) => key)
  for (const required of requiredPlatforms) {
    if (!keys.includes(required)) throw new Error(`缺少必需平台 ${required} 的更新条目`)
  }
  // 同一 macOS 架构重复产物时显式报错，避免静默选错安装包
  if (new Set(keys).size !== keys.length) throw new Error(`平台条目重复：${keys.join(', ')}`)

  const resolvedNotes = notes || extractChangelogSection(fs.readFileSync(changelogPath, 'utf8'), version)
  return {
    version,
    notes: resolvedNotes,
    pub_date: pubDate || new Date().toISOString(),
    platforms: Object.fromEntries(entries),
  }
}

function parseArgs(argv) {
  const opts = {}
  for (let i = 2; i < argv.length; i += 2) {
    const key = argv[i]
    const value = argv[i + 1]
    if (!key.startsWith('--') || value === undefined) throw new Error(`无法识别的参数：${argv.slice(i).join(' ')}`)
    opts[key.slice(2)] = value
  }
  return opts
}

if (require.main === module) {
  try {
    const opts = parseArgs(process.argv)
    const manifest = buildUpdaterManifest({
      assetsDir: opts['assets-dir'],
      version: opts.version,
      tag: opts.tag,
      repo: opts.repo || DEFAULT_REPO,
      macArch: opts['mac-arch'] || 'aarch64',
      changelogPath: opts.changelog ? path.resolve(opts.changelog) : undefined,
    })
    const out = path.resolve(opts.out || 'latest.json')
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n')
    console.log(`[updater-manifest] 已生成 ${out}，平台：${Object.keys(manifest.platforms).join(', ')}`)
  } catch (error) {
    console.error(`[updater-manifest] 失败：${error.message}`)
    process.exit(1)
  }
}

module.exports = { buildUpdaterManifest, extractChangelogSection }
