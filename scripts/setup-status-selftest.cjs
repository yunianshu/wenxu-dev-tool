const assert = require('node:assert/strict')
const path = require('node:path')

async function main() {
  const { pathToFileURL } = require('node:url')
  const { shouldAutoOpenWizard, buildSetupStatus } = await import(pathToFileURL(path.resolve(__dirname, '../src/utils/setup-status.js')).href)
  const base = () => ({
    config: { roots: [], identities: [] },
    projects: { items: [] },
    discoveredRepos: [],
  })

  assert.equal(shouldAutoOpenWizard(base(), false), true, '全新无项目且必填项未配齐时自动弹出引导')
  assert.equal(shouldAutoOpenWizard(base(), true), false, '用户关闭过引导后不再自动弹出')

  const importedOnly = base()
  importedOnly.projects.items = [{ id: 'p1', name: '已导入项目', localPath: 'D:/repo/p1' }]
  assert.equal(shouldAutoOpenWizard(importedOnly, false), false, '已导入项目但缺 Git 目录/身份时不再自动弹引导')
  assert.equal(buildSetupStatus(importedOnly).allRequiredDone, false, '清单仍如实反映 Git 目录与身份未配置')

  const full = base()
  full.projects.items = [{ id: 'p1' }]
  full.config.roots = ['D:/repo']
  full.config.identities = [{ name: 'A', email: 'a@example.com' }]
  assert.equal(shouldAutoOpenWizard(full, false), false, '必填项全部就绪时不弹出')
  console.log('  ✓ 启动引导自动弹出规则：仅全新无项目弹出，已导入项目或关闭后不再自动弹出')
}

main().catch((err) => { console.error(err); process.exit(1) })
