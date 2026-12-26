const assert = require('node:assert/strict')
const path = require('node:path')

async function main() {
  const { pathToFileURL } = require('node:url')
  const { buildSetupStatus } = await import(pathToFileURL(path.resolve(__dirname, '../src/utils/setup-status.js')).href)
  const base = () => ({
    config: { roots: [], identities: [] },
    projects: { items: [] },
    discoveredRepos: [],
  })

  const { plugins, resolveWorkspace } = await import(pathToFileURL(path.resolve(__dirname, '../src/utils/workspace.js')).href)
  const ids = plugins.map(item => item.id)
  assert.equal(new Set(ids).size, ids.length, '同一插件只注册一次')
  assert.deepEqual(resolveWorkspace(null), { enabled: ['fillreport', 'leave', 'navigation'], start: 'plugins' })
  assert.deepEqual(resolveWorkspace(null, true), { enabled: ids, start: 'projects' }, '有项目的老用户保留全部业务入口')
  assert.deepEqual(resolveWorkspace({ enabled: [], start: 'deploy' }, true), { enabled: [], start: 'plugins' })
  assert.deepEqual(resolveWorkspace({ enabled: ['leave', 'unknown', 'leave'], start: 'leave' }), { enabled: ['leave'], start: 'leave' })
  assert.deepEqual(resolveWorkspace({ enabled: ['terminal'], start: 'projects' }), { enabled: ['terminal'], start: 'plugins' })

  const importedOnly = base()
  importedOnly.projects.items = [{ id: 'p1', name: '已导入项目', localPath: 'D:/repo/p1' }]
  assert.equal(buildSetupStatus(importedOnly).allRequiredDone, false, '清单仍如实反映 Git 目录与身份未配置')

  const full = base()
  full.projects.items = [{ id: 'p1' }]
  full.config.roots = ['D:/repo']
  full.config.identities = [{ name: 'A', email: 'a@example.com' }]
  assert.equal(buildSetupStatus(full).allRequiredDone, true, '向导仍按实际配置评估项目就绪度')
  console.log('  ✓ 新旧工作台默认值、空插件清单、异常偏好、启动页回退及向导就绪度')
}

main().catch((err) => { console.error(err); process.exit(1) })
