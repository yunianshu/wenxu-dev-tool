const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { selectWindowsAssets } = require('./fetch-prebuilt-windows.cjs')
const { normalizeReleaseTag, githubAssetName } = require('./release-local-win.cjs')
const { buildUpdaterManifest } = require('./generate-updater-manifest.cjs')

assert.deepEqual(normalizeReleaseTag('1.4.195'), { version: '1.4.195', tag: 'v1.4.195' })
assert.deepEqual(normalizeReleaseTag('v1.4.195'), { version: '1.4.195', tag: 'v1.4.195' })
assert.throws(() => normalizeReleaseTag('latest'), /格式无效/)

// 只挑当前 tag 版本的 NSIS 与同名 .sig，忽略 mac/Linux 与旧版本安装包
const release = {
  tag_name: 'v1.4.195',
  assets: [
    { id: 1, name: 'Personnel.PLM_1.4.195_x64-setup.exe', url: 'https://api/asset/1', size: 1000 },
    { id: 2, name: 'Personnel.PLM_1.4.195_x64-setup.exe.sig', url: 'https://api/asset/2', size: 400 },
    { id: 3, name: 'Personnel.PLM_1.4.194_x64-setup.exe', url: 'https://api/asset/3', size: 900 },
    { id: 4, name: 'Personnel.PLM.app.tar.gz', url: 'https://api/asset/4', size: 2000 },
    { id: 5, name: 'Personnel.PLM_1.4.195_amd64.AppImage', url: 'https://api/asset/5', size: 3000 },
  ],
}
const selected = selectWindowsAssets(release, 'v1.4.195')
assert.equal(selected.exe.id, 1)
assert.equal(selected.sig.id, 2)

assert.throws(() => selectWindowsAssets({ ...release, tag_name: 'v1.4.196' }, 'v1.4.196'), /数量应为/)
assert.throws(() => selectWindowsAssets({ tag_name: 'v1.4.194', assets: [] }, 'v1.4.196'), /未找到/)
assert.throws(
  () => selectWindowsAssets({ ...release, assets: release.assets.filter((a) => a.id !== 2) }, 'v1.4.195'),
  /\.sig/,
)

// 本地预传 -> CI 取回 -> latest.json 生成的 URL 与 GitHub 资产名严格一致
const ghName = githubAssetName('Personnel PLM_1.4.195_x64-setup.exe')
assert.equal(ghName, 'Personnel.PLM_1.4.195_x64-setup.exe')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prebuilt-win-'))
try {
  fs.writeFileSync(path.join(tmp, ghName), 'exe-bytes')
  fs.writeFileSync(path.join(tmp, `${ghName}.sig`), 'sig-base64')
  const manifest = buildUpdaterManifest({
    assetsDir: tmp,
    version: '1.4.195',
    tag: 'v1.4.195',
    requiredPlatforms: ['windows-x86_64'],
    notes: 'test',
  })
  assert.equal(manifest.platforms['windows-x86_64'].url, `https://github.com/yunianshu/wenxu-dev-tool/releases/download/v1.4.195/${ghName}`)
  assert.equal(manifest.platforms['windows-x86_64'].signature, 'sig-base64')
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log('prebuilt-windows 自测通过：资产筛选、缺签名拦截与清单 URL 对齐均符合预期。')
