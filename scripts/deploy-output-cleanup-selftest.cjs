/** 用真实 Git、归档与发布凭证验证后台清理，所有写入只发生在独立临时仓库。 */
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const tar = require('tar')
const cleanup = require('../electron/deploy/output-cleanup')

const temp = fs.realpathSync.native(os.tmpdir())
const root = fs.mkdtempSync(path.join(temp, 'deploy-outputs-'))
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim()
const hash = input => crypto.createHash('sha256').update(input).digest('hex')
const old = new Date(Date.now() - 9 * 86400000)
const options = { root: root.split(path.sep).join('/'), ...cleanup.policy({}), pins: [], protectedPaths: ['custom/business'] }
const file = rel => path.join(root, rel)
const exists = rel => fs.existsSync(file(rel))
function write(rel, content, age = false) {
  const name = file(rel)
  fs.mkdirSync(path.dirname(name), { recursive: true })
  fs.writeFileSync(name, typeof content === 'string' ? content : JSON.stringify(content))
  if (age) fs.utimesSync(name, old, old)
}
function receipt(rel, age = true) {
  write(rel + '/build/entry.js', 'demo', age)
  write(rel + '/result-sha256.json', { temporary: true, success: true, directory: 'build', artifacts: [{ file: 'entry.js', sha256: hash('demo') }] }, age)
}

const pluginArtifact = 'openclaw/plm-data-plugin/reply-runtime.js'
const pluginReceipt = 'openclaw/plm-data-plugin/deploy-artifact-manifest.json'

function snapshot(rel, version, commit, withArchive = true) {
  write(rel + '/source/app.js', 'demo')
  write(rel + '/source/' + pluginArtifact, 'built')
  const receipt = JSON.stringify({ artifact: { path: pluginArtifact, sha256: hash('built') } })
  write(rel + '/source/' + pluginReceipt, receipt)
  write(rel + '/build.log', '保留原始日志')
  if (withArchive) git('archive', '--format=tar', '--output=' + file(rel + '/source.tar'), commit, '--', 'app.js', 'openclaw')
  const manifest = { version: '1.0.' + version, preparedAt: new Date(Date.UTC(2025, 0, version + 1)).toISOString(),
    project: 'demo', commit, imageTag: `demo:1.0.${version}-${commit.slice(0, 7)}`,
    hashes: { 'app.js': hash('demo'), [pluginArtifact]: hash('built'), [pluginReceipt]: hash(receipt) } }
  write(rel + '/source/release-evidence.json', manifest)
  write(rel + '/manifest.json', manifest)
  return (withArchive ? fs.statSync(file(rel + '/source.tar')).size : 0) + 'demo'.length + 'built'.length
}

function archive(v) {
  const stem = `app-v${v}-2025010${v}010000`, base = 'module/out/' + stem
  const files = { VERSION: String(v), 'package.sh': 'package', 'start.sh': 'start', 'stop.sh': 'stop', 'upgrade.sh': 'upgrade',
    'restore.sh': 'restore', 'backup.sh': 'backup', 'web/index.html': 'demo' }
  const artifacts = Object.entries(files).map(([file, data]) => ({ file, size: data.length, sha256: hash(data) }))
  for (const [name, data] of Object.entries(files)) write(base + '/' + name, data)
  write(base + '/manifest.json', { name: 'app', version: String(v), artifacts, format: 'ai-project-steward/3', release: stem })
  tar.c({ file: file(base + '.tar.gz'), cwd: file('module/out'), gzip: true, sync: true }, [stem])
  return base
}

async function main() {
  for (const status of ['failed', 'canceled', 'rolled_back', 'running']) assert(!cleanup.isNewRelease({ type: 'deploy', status, version: '2' }))
  for (const type of ['db-restore', 'rollback', 'promote']) assert(!cleanup.isNewRelease({ type, status: 'success', version: '2' }))
  assert(cleanup.isNewRelease({ type: 'promote', deployed: true, status: 'success', version: '2' }))
  assert(cleanup.isNewRelease({ type: 'deploy', status: 'success', version: '2' }))
  assert(!cleanup.isNewRelease({ type: 'deploy', status: 'success', version: '2', oldVersion: '2' }))
  assert(!cleanup.isNewRelease({ type: 'deploy', status: 'success', version: '2', oldVersion: '2-012345abcdef' }))
  assert(!cleanup.isNewRelease({ type: 'deploy', status: 'success', version: '2', oldVersion: 'demo-v2-20250101010101' }))
  assert.equal(cleanup.policy({ KEEP_PACKAGES: 'all' }).keep, Infinity)
  assert.equal(cleanup.policy({ KEEP_PACKAGES: '1' }).keep, 2)
  assert.equal(cleanup.policy({ LOCAL_CACHE_DAYS: 'off' }).cutoff, 0)
  const rows = ['prod:6', 'test:4', 'prod:5', 'test:3', 'prod:4', 'test:2', 'prod:1'].map(key => ({
    projectId: 'a', targetId: key.split(':')[0], version: '1.0.' + key.split(':')[1], type: 'deploy', status: 'success',
  }))
  const pins = cleanup.protectedVersions(rows, 3)
  assert.deepEqual(pins.sort(), ['1.0.2', '1.0.3', '1.0.4', '1.0.5', '1.0.6'])
  const lateFailure = { ...rows[0], status: 'failed', deployed: true, version: '1.0.9' }
  assert.deepEqual(cleanup.protectedVersions([lateFailure, ...rows], 3).sort(), [...pins, '1.0.9'])
  assert(!cleanup.isNewRelease(lateFailure))
  const rollback = cleanup.protectedVersions([{ type: 'rollback', status: 'success', version: 'v3-012345abcdef', oldVersion: 'app-v1.0.0-20250101010101' }], 3)
  assert(rollback.includes('3') && rollback.includes('1.0.0'))
  const run = (targetId, version, oldVersion, rest = {}) =>
    ({ projectId: 'a', targetId, version, oldVersion, type: 'deploy', status: 'success', ...rest })
  assert.deepEqual(cleanup.archiveVersions([
    run('prod', '1.0.6', '1.0.6'),
    run('test', '1.0.4', '1.0.9', { type: 'rollback' }),
    run('prod', '1.0.6', '1.0.1'),
    run('test', '1.0.10', '1.0.4', { type: 'promote', deployed: false }),
    run('test', '1.0.9', '1.0.8'),
    run('prod', '1.0.5', '1.0.3'),
    run('test', '1.0.8', '1.0.7'),
    run('prod', '1.0.3', '1.0.1'),
  ]).sort(), ['1.0.1', '1.0.4', '1.0.5', '1.0.6', '1.0.8', '1.0.9'])
  assert.deepEqual(cleanup.archiveVersions([
    run('test', '1.0.3', '1.0.2', { status: 'failed', deployed: true }),
    run('test', '1.0.2', '1.0.1'),
    run('test', '1.0.1'),
  ]), ['1.0.3', '1.0.2', '1.0.1'])

  git('init', '--quiet')
  write('app.js', 'demo')
  write(pluginArtifact, 'built')
  write('.gitignore', '/output/\n/release-archive/\n/module/out/\n/module/dist/\n/custom/\n')
  git('add', 'app.js', '.gitignore', pluginArtifact)
  git('-c', 'user.name=cleanup-test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')
  const commit = git('rev-parse', 'HEAD')
  let expected = 0
  for (let v = 1; v <= 6; v++) {
    const size = snapshot('output/release-' + v, v, commit)
    if (v === 1) expected += size
  }
  write('output/release-1/manual.md', '保留手工说明')
  write('output/release-1/source/extra', '手工文件')
  write('output/release-2/source/app.js', '修改过')
  write('output/release-3/source.tar', '损坏')
  write('output/misc/old.zip', '未知来源')
  assert.equal((await cleanup.scan(options, true)).removed, 0)
  assert(exists('output/release-1/source/extra') && exists('output/release-2/source') && exists('output/release-3/source'))
  fs.unlinkSync(file('output/release-1/source/extra'))
  const preview = await cleanup.scan({ ...options, pins })
  assert.equal(preview.candidates, 1)
  assert.equal(preview.bytes, 0)
  assert(exists('output/release-1/source'))
  // 最新一份损坏，不允许它占用保留名额。
  write('output/release-6/source/app.js', 'modified')
  assert.equal((await cleanup.scan({ ...options, pins }, true)).removed, 0)
  write('output/release-6/source/app.js', 'demo')
  fs.unlinkSync(file('output/release-6/source.tar'))
  const protectedRun = await cleanup.scan({ ...options, pins, protectedPaths: ['output/release-1/source'] }, true)
  assert.equal(protectedRun.removed, 0)
  const report = await cleanup.scan({ ...options, pins }, true)
  assert.equal(report.removed, 1, JSON.stringify(report))
  assert.equal(report.bytes, expected)
  assert.equal(report.files, 3)
  assert(!exists('output/release-1/source.tar') && !exists('output/release-1/source'))
  for (const rel of ['manifest.json', 'build.log', 'manual.md', 'source-release-evidence.json', 'openclaw-deploy-artifact-manifest.json']) {
    assert(exists('output/release-1/' + rel))
  }
  assert.deepEqual(fs.readFileSync(file('output/release-1/source-release-evidence.json')), fs.readFileSync(file('output/release-1/manifest.json')))
  assert.equal(fs.readFileSync(file('output/release-1/build.log'), 'utf8'), '保留原始日志')
  for (const v of [2, 3, 4, 5, 6]) assert(exists('output/release-' + v + '/source'))
  assert(exists('output/misc/old.zip'))

  const archiveLess = 'output/release-without-tar'
  const archiveLessBytes = snapshot(archiveLess, 1, commit, false)
  const manifest = fs.readFileSync(file(archiveLess + '/source/release-evidence.json'))
  const plugin = fs.readFileSync(file(archiveLess + '/source/' + pluginReceipt))
  const changedCopy = 'output/release-changed-without-tar'
  snapshot(changedCopy, 0, commit, false)
  const changedManifest = JSON.parse(fs.readFileSync(file(changedCopy + '/manifest.json')))
  changedManifest.hashes['app.js'] = hash('修改过')
  write(changedCopy + '/source/app.js', '修改过')
  write(changedCopy + '/manifest.json', changedManifest)
  write(changedCopy + '/source/release-evidence.json', changedManifest)
  const archiveLessReport = await cleanup.scan({ ...options, pins }, true)
  assert.equal(archiveLessReport.removed, 1, JSON.stringify(archiveLessReport))
  assert.equal(archiveLessReport.files, 2)
  assert.equal(archiveLessReport.bytes, archiveLessBytes)
  assert(!exists(archiveLess + '/source') && !exists(archiveLess + '/source.tar'))
  assert.deepEqual(fs.readFileSync(file(archiveLess + '/source-release-evidence.json')), manifest)
  assert.deepEqual(fs.readFileSync(file(archiveLess + '/openclaw-deploy-artifact-manifest.json')), plugin)
  assert(exists(changedCopy + '/source/app.js'))
  assert.equal((await cleanup.scan({ ...options, pins }, true)).removed, 0)

  const packages = [1, 2, 3, 4].map(archive)
  const archiveReport = await cleanup.scan({ ...options, pins }, true)
  assert.equal(archiveReport.removed, 1, JSON.stringify(archiveReport))
  assert(!exists(packages[0] + '.tar.gz') && exists(packages[0] + '/manifest.json'))
  assert(packages.slice(1).every(p => exists(p + '.tar.gz')))

  receipt('module/dist/test')
  receipt('custom/qa')
  receipt('custom/recent', false)
  for (const rel of ['custom/extra', 'custom/locked', 'custom/business', 'custom/changed', 'custom/tracked', 'custom/mixed', 'custom/data', 'source/run']) receipt(rel)
  write('custom/locked/.deploy.lock', 'busy')
  write('custom/extra/build/user.md', '用户文件', true)
  write('custom/changed/build/entry.js', 'edit', true)
  write('custom/mixed/build/key.pem', 'private', true)
  git('add', '-f', 'custom/tracked/build/entry.js')
  fs.symlinkSync(file('custom/business'), file('output/link'), 'junction')
  const qa = 'output/desktop-install-20250101'
  write(qa + '/full-install.json', { installerExitCode: 0, archiveBytes: 3 }, true)
  write(qa + '/result-sha256.json', { installedResourceBytes: 3, resourceSHA256: hash('zip'), installerBytes: 5, installerSHA256: hash('setup'), baseFilesMatched: 3 }, true)
  write(qa + '/release/resources.7z', 'zip', true)
  write(qa + '/release/demo-Setup.exe', 'setup', true)
  write('.deploy.lock', 'busy')
  assert.equal((await cleanup.scan(options, true)).removed, 0)
  fs.unlinkSync(file('.deploy.lock'))
  const tests = await cleanup.scan({ ...options, keep: Infinity }, true)
  assert.equal(tests.removed, 3, JSON.stringify(tests))
  assert.equal(tests.bytes, 16)
  assert.equal(tests.files, 4)
  assert(!exists(qa + '/release') && exists(qa + '/full-install.json') && exists(qa + '/result-sha256.json'))
  for (const rel of ['custom/qa', 'module/dist/test']) assert(!exists(rel + '/build') && exists(rel + '/result-sha256.json'))
  for (const rel of ['custom/recent', 'custom/extra', 'custom/locked', 'custom/business', 'custom/changed', 'custom/tracked', 'custom/mixed', 'custom/data', 'source/run']) assert(exists(rel + '/build/entry.js'), rel)
  assert.equal((await cleanup.scan({ ...options, keep: Infinity }, true)).removed, 0)
  receipt('module/out/submodule')
  const moduleReport = await cleanup.scan({ ...options, root: file('module'), keep: Infinity }, true)
  assert.equal(moduleReport.removed, 1)
  assert(!exists('module/out/submodule/build') && exists('custom/business/build'))
  receipt('custom/final')
  const job = cleanup.start(root, rows, options.protectedPaths)
  job.stop()
  assert.equal((await job.done).removed, 0)
  assert(exists('custom/final/build'))
  const done = await cleanup.start(root, rows, options.protectedPaths).done
  assert.equal(done.removed, 1)
  assert.match(cleanup.summary(done, 123), /清理 1 组（1 个文件），释放空间 4 B.*123 毫秒/)

  write('output/old-design/preview.png', 'discard')
  write('output/old-design/leveldb/CURRENT', '浏览器测试产物')
  snapshot('output/release-active', 1, commit, false)
  snapshot('output/release-expired', 1, commit, false)
  snapshot('output/release-same-version', 6, commit, false)
  const archiveOptions = { ...options, pins, archiveOutput: true, archiveVersions: ['1.0.6', '1.0.5', '1.0.4'],
    localArtifact: file('output/release-active/source') }
  assert.equal((await cleanup.scan(archiveOptions)).warning, undefined)
  assert(exists('output/old-design/preview.png') && !exists('release-archive'))
  const syncConflict = await cleanup.scan({ ...archiveOptions, protectedPaths: ['output/business'] }, true)
  assert(syncConflict.warning && exists('output/old-design/preview.png'))
  write('release-archive/release-2/manual.txt', '保留已有归档')
  const conflict = await cleanup.scan(archiveOptions, true)
  assert(conflict.warning && exists('output/release-1/build.log') && exists('output/old-design/preview.png'))
  assert.equal(fs.readFileSync(file('release-archive/release-2/manual.txt'), 'utf8'), '保留已有归档')
  fs.unlinkSync(file('release-archive/release-2/manual.txt'))
  fs.rmdirSync(file('release-archive/release-2'))
  const emptied = await cleanup.scan(archiveOptions, true)
  assert.equal(emptied.warning, undefined, JSON.stringify(emptied))
  assert.equal(emptied.outputCleared, true)
  assert.deepEqual(fs.readdirSync(file('output')), [])
  assert(exists('custom/business/build/entry.js'), '清空不能跟随目录链接')
  assert(exists('release-archive/release-active/source/app.js'), '本次使用的副本在迁移后仍受保护')
  assert(exists('release-archive/release-6/source/app.js'), '最新版本留在归档')
  assert(!exists('release-archive/release-same-version/source'), '同一版本的重复源码应回收')
  assert(exists('release-archive/release-same-version/source-release-evidence.json'))
  assert(!exists('release-archive/release-expired/source'))
  assert(exists('release-archive/release-expired/source-release-evidence.json'))
  assert(exists('release-archive/release-1/build.log') && exists('release-archive/release-1/manifest.json'))
  const missing = await cleanup.scan({ ...archiveOptions, localArtifact: undefined, archiveVersions: ['1.0.6', '1.0.9'] }, true)
  assert(missing.warning && exists('release-archive/release-active/source/app.js'))
  assert.equal((await cleanup.scan({ ...archiveOptions, localArtifact: undefined }, true)).archived, undefined)
  console.log('PASS 后台回收、跨环境保留、真实 Git 归档、临时构建、锁与越界保护、幂等和实际回收量')
}
main().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => {
  const actual = fs.realpathSync.native(root)
  if (path.dirname(actual) === temp && path.basename(actual).startsWith('deploy-outputs-')) fs.rmSync(actual, { recursive: true, force: true })
})
