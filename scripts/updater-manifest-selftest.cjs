const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { buildUpdaterManifest } = require('./generate-updater-manifest.cjs')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-manifest-'))
try {
  const changelog = path.join(temp, 'CHANGELOG.md')
  fs.writeFileSync(changelog, [
    '# 更新日志',
    '',
    '## 1.4.194 · 2026-12-25 15:00',
    '',
    '- 新增应用内自动检查更新与一键升级。',
    '- 优化安装包静默重启。',
    '',
    '## 1.4.193 · 2026-12-25 11:58',
    '',
    '- 历史条目。',
    '',
  ].join('\n'))

  const dir = path.join(temp, 'assets')
  fs.mkdirSync(dir)
  const put = (name, content = 'binary') => {
    const full = path.join(dir, name)
    fs.writeFileSync(full, content)
    return full
  }
  put('Personnel.PLM_1.4.194_x64-setup.exe')
  put('Personnel.PLM_1.4.194_x64-setup.exe.sig', 'win-sig')
  put('Personnel.PLM_1.4.194_aarch64.app.tar.gz')
  put('Personnel.PLM_1.4.194_aarch64.app.tar.gz.sig', 'mac-sig')

  const base = { assetsDir: dir, version: '1.4.194', tag: 'v1.4.194', changelogPath: changelog, pubDate: '2026-12-25T07:00:00Z' }

  // 1. 无 AppImage 时不阻断，且 notes 只取当前版本段落
  const m1 = buildUpdaterManifest(base)
  assert.equal(m1.version, '1.4.194')
  assert.equal(m1.pub_date, '2026-12-25T07:00:00Z')
  assert.equal(m1.notes, '- 新增应用内自动检查更新与一键升级。\n- 优化安装包静默重启。')
  assert.deepEqual(Object.keys(m1.platforms).sort(), ['darwin-aarch64', 'windows-x86_64'])
  assert.equal(m1.platforms['windows-x86_64'].signature, 'win-sig')
  assert.equal(
    m1.platforms['windows-x86_64'].url,
    'https://github.com/yunianshu/wenxu-dev-tool/releases/download/v1.4.194/Personnel.PLM_1.4.194_x64-setup.exe',
  )
  // 本地带空格的 NSIS 文件名映射到 GitHub Release 的点分隔资产名；且混入其他版本文件也不影响
  const dir195 = path.join(temp, 'assets-195')
  fs.mkdirSync(dir195)
  fs.writeFileSync(path.join(dir195, 'Personnel PLM_1.4.195_x64-setup.exe'), 'bin')
  fs.writeFileSync(path.join(dir195, 'Personnel PLM_1.4.195_x64-setup.exe.sig'), 'win-sig-195')
  fs.writeFileSync(path.join(dir195, 'Old_1.4.100_x64-setup.exe'), 'bin')
  fs.writeFileSync(path.join(dir195, 'Old_1.4.100_x64-setup.exe.sig'), 'old-sig')
  const m1b = buildUpdaterManifest({ ...base, assetsDir: dir195, version: '1.4.195', tag: 'v1.4.195', requiredPlatforms: ['windows-x86_64'] })
  assert.equal(m1b.platforms['windows-x86_64'].signature, 'win-sig-195')
  assert.equal(
    m1b.platforms['windows-x86_64'].url,
    'https://github.com/yunianshu/wenxu-dev-tool/releases/download/v1.4.195/Personnel.PLM_1.4.195_x64-setup.exe',
  )

  // 2. AppImage 有签名时带上 Linux；文件名含空格时 URL 编码
  put('Custom App_1.4.194_amd64.AppImage')
  put('Custom App_1.4.194_amd64.AppImage.sig', 'linux-sig')
  const m2 = buildUpdaterManifest(base)
  assert.equal(m2.platforms['linux-x86_64'].signature, 'linux-sig')
  assert.equal(
    m2.platforms['linux-x86_64'].url,
    'https://github.com/yunianshu/wenxu-dev-tool/releases/download/v1.4.194/Custom.App_1.4.194_amd64.AppImage',
  )

  // 3. tag 与版本不一致时报错
  assert.throws(() => buildUpdaterManifest({ ...base, tag: 'v1.4.195' }), /不一致/)

  // 4. 缺 Windows .sig 时报错，不产出残缺清单
  fs.rmSync(path.join(dir, 'Personnel.PLM_1.4.194_x64-setup.exe.sig'))
  assert.throws(() => buildUpdaterManifest(base), /windows-x86_64/)
  fs.writeFileSync(path.join(dir, 'Personnel.PLM_1.4.194_x64-setup.exe.sig'), 'win-sig')

  // 5. 缺 macOS .app.tar.gz.sig 时报错；不带版本号的 mac 更新包在唯一候选时可正常识别
  fs.rmSync(path.join(dir, 'Personnel.PLM_1.4.194_aarch64.app.tar.gz.sig'))
  assert.throws(() => buildUpdaterManifest(base), /darwin-aarch64/)
  fs.rmSync(path.join(dir, 'Personnel.PLM_1.4.194_aarch64.app.tar.gz'))
  put('Personnel PLM.app.tar.gz')
  put('Personnel PLM.app.tar.gz.sig', 'mac-unversioned-sig')
  const mUnversionedMac = buildUpdaterManifest(base)
  assert.equal(mUnversionedMac.platforms['darwin-aarch64'].signature, 'mac-unversioned-sig')
  assert.equal(
    mUnversionedMac.platforms['darwin-aarch64'].url,
    'https://github.com/yunianshu/wenxu-dev-tool/releases/download/v1.4.194/Personnel.PLM.app.tar.gz',
  )

  console.log('updater-manifest 自测通过：平台映射、URL 编码、notes 提取与缺失签名拦截均符合预期。')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
