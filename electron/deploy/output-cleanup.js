/** 发布成功后在工作线程检查本机产物，不执行项目命令，也不连接服务器。 */
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { Worker, parentPort, workerData } = require('node:worker_threads')
const { SKIP, BUILD_DIRS, gitOptions, gitArgs, stamp, digest, check, copyInfo, temporary, prepared, releasePackage } = require('./output-evidence')

const OUTPUTS = new Set(['out', 'output', 'outputs', '.output', 'artifacts', 'artefacts', 'build', 'dist', 'target',
  'build-output', 'test-results', 'test-output', 'staging', 'release'])
const LOCK = '.steward-output.lock'
const LARGE = 100 * 1024 ** 2
const READING = 0, STOP = 1, REMOVING = 2
const versionKey = value => String(value || '').toLowerCase().replace(/^v(?=\d)/, '')

/** 自动发布目录带运行 ID，脚本发布目录带包名和时间戳。 */
function releaseVersion(value) {
  const key = versionKey(value)
  const pkg = key.match(/-v(.+)-\d{14}$/)
  return pkg ? versionKey(pkg[1]) : key.replace(/-[0-9a-f]{12}$/, '')
}

function isNewRelease(row) {
  return row.status === 'success' && !!row.version && (row.type === 'deploy' || (row.type === 'promote' && row.deployed === true)) &&
    (!row.oldVersion || (releaseVersion(row.oldVersion) !== releaseVersion(row.version) && row.oldVersion !== row.releaseId))
}

function policy(env) {
  const keep = env.KEEP_PACKAGES || '3', days = env.LOCAL_CACHE_DAYS || '7'
  return {
    keep: /^\d+$/.test(keep) && Number(keep) > 0 ? Math.max(2, Number(keep)) : Infinity,
    cutoff: /^[1-9]\d{0,2}$/.test(days) && Number(days) <= 365 ? Date.now() - Number(days) * 86400000 : 0,
  }
}

/** 历史按新到旧排列。同仓各项目、各环境分别保留成功版本，并额外保护当前和直接回退目标。 */
function protectedVersions(rows, keep) {
  const pins = new Set(), targets = new Map()
  function pin(value) {
    if (!value) return
    pins.add(versionKey(value))
    pins.add(releaseVersion(value))
  }
  for (const row of rows) {
    if (!row.version || row.type === 'db-restore' || (row.type === 'promote' && !row.deployed)) continue
    const id = JSON.stringify([row.projectId, row.targetId])
    if (!targets.has(id)) targets.set(id, new Set())
    const recent = targets.get(id)
    if (!recent.size) pin(row.oldVersion)
    if (recent.size >= keep) continue
    // 应用切换成功后仍可能因数据导入失败而整单失败，保护这类版本且不占成功名额。
    if (row.status !== 'success' && !row.deployed && (recent.size || !row.oldVersion)) continue
    pin(row.version)
    pin(row.releaseId)
    pin(row.gitHead)
    if (row.status === 'success' && row.type !== 'rollback') recent.add(releaseVersion(row.version))
  }
  return [...pins]
}

function locked(entries, own = false) {
  return entries.some(e => {
    const name = e.name.toLowerCase()
    if ((own && name === LOCK) || /^(cargo|yarn|poetry|uv)\.lock$/.test(name)) return false
    return name.endsWith('.lock') || name.startsWith('.steward-retention-') ||
      ['.archive-stage.collect', '.archive-stage.publish', '.steward-releases.json', 'current', 'previous', 'rollback'].includes(name)
  })
}

function inside(base, file) {
  const rel = path.relative(base, file)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

function git(root, ...args) {
  // check-ignore 本身只接收实路径，Git 会拒绝额外的 literal 魔法标记。
  const flags = args[0] === 'check-ignore' ? gitArgs.filter(arg => arg !== '--literal-pathspecs') : gitArgs
  return execFileSync('git', [...flags, ...args], { ...gitOptions, cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
}

function guard(root, item, protectedPaths, lockDir) {
  const { dir, file, stem } = item
  check(dir !== root && inside(root, dir) && path.relative(dir, fs.realpathSync.native(dir)) === '')
  for (let base = dir; ; base = path.dirname(base)) {
    const entries = fs.readdirSync(base, { withFileTypes: true })
    check(!locked(entries, base === lockDir) && (base === root || !entries.some(e => e.name.toLowerCase() === '.git')))
    if (base === root) break
    check(inside(root, path.dirname(base)))
  }
  const targets = file ? [file, path.join(dir, stem)] : [dir]
  for (const target of targets) {
    check(!protectedPaths.some(p => inside(p, target) || inside(target, p)))
    if (fs.lstatSync(target, { throwIfNoEntry: false })) {
      const rel = path.relative(root, target).split(path.sep).join('/')
      git(root, 'check-ignore', '--quiet', '--', rel + (target === file ? '' : '/'))
      check(!git(root, 'ls-files', '--cached', '--with-tree=HEAD', '-z', '--', rel))
    }
  }
}

function packageInfo(dir, name) {
  const match = name.match(/^([\w.+-]+)-v([\w.+-]+)-(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)\.tar\.gz$/)
  if (!match) return
  const [, project, version, y, m, d, hh, mm, ss] = match
  const time = Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`)
  if (!Number.isFinite(time) || time > Date.now() + 86400000 || new Date(time).getUTCDate() !== +d) return
  return { dir, file: path.join(dir, name), stem: name.slice(0, -7), project, version, time }
}

/** 一次目录遍历。遇到发布或测试凭证便停止向内查找，避免反复走进整份源码副本。 */
function discover(ctx) {
  const { root, protectedPaths, stopped, report } = ctx
  const groups = new Map(), tests = []
  const pending = [{ dir: root, output: false, direct: false }]
  const device = stamp(root, true).dev
  function add(item) {
    const group = JSON.stringify([item.file ? 'package' : 'copy', item.file ? item.dir : path.dirname(item.dir), item.project])
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group).push(item)
  }
  while (pending.length && !stopped()) {
    const { dir, output, direct } = pending.pop()
    try {
      if (stamp(dir, true).dev !== device || protectedPaths.some(p => inside(p, dir))) continue
      const entries = fs.readdirSync(dir, { withFileTypes: true })
      const names = new Set(entries.map(e => e.name))
      if (dir !== root && names.has('.git')) continue
      if (locked(entries)) {
        if (output || dir === root) report.skipped++
        continue
      }
      if (dir !== root && names.has('manifest.json') && (names.has('source.tar') || names.has('source'))) {
        if (names.has('source')) {
          const { project, version, time, commit } = copyInfo(dir)
          add({ dir, project, version, time, commit })
        }
        continue
      }
      if (dir !== root && names.has('result-sha256.json')) {
        if (ctx.cutoff && BUILD_DIRS.some(name => names.has(name)) && stamp(path.join(dir, 'result-sha256.json')).time < ctx.cutoff) tests.push({ dir })
        continue
      }
      for (const entry of entries) {
        const key = entry.name.toLowerCase()
        if (SKIP.has(key) || (key.startsWith('.') && !OUTPUTS.has(key))) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (!packageInfo(dir, entry.name + '.tar.gz')) pending.push({ dir: full, output: output || OUTPUTS.has(key), direct: OUTPUTS.has(key) })
        } else if (entry.isFile() && dir !== root) {
          const pkg = packageInfo(dir, entry.name)
          if (pkg) add(pkg)
          else if ((direct || (output && /\.(zip|gz|tar|7z|exe|msi|dmg|apk|aab|jar|iso|mp4|bin)$/i.test(key))) && fs.lstatSync(full).size >= LARGE) report.large++
        }
      }
    } catch { report.skipped++ }
  }
  return { groups, tests }
}

function unchanged(proof, stopped) {
  for (const [file, saved] of proof.receipts) check(!stopped() && stamp(file).key === saved.key)
  for (const [dir, saved] of proof.dirs) check(!stopped() && stamp(dir, true).key === saved.key)
  for (const [file, saved] of proof.files) check(!stopped() && stamp(file).key === saved.key)
}

/** 保存已核验的凭证，使用与发布入口不同的文件名，避免把清理后的目录识别为可发布副本。 */
function preserveReleaseReceipts(dir, proof, stopped) {
  const copied = new Set()
  for (const [relative, name] of [
    ['source/release-evidence.json', 'source-release-evidence.json'],
    ['source/openclaw/plm-data-plugin/deploy-artifact-manifest.json', 'openclaw-deploy-artifact-manifest.json'],
  ]) {
    const original = path.join(dir, relative)
    const saved = proof.files.get(original)
    if (!saved) continue
    const receipt = path.join(dir, name)
    check(!stopped() && stamp(original).key === saved.key)
    const exists = fs.lstatSync(receipt, { throwIfNoEntry: false })
    if (!exists) {
      fs.copyFileSync(original, receipt, fs.constants.COPYFILE_EXCL)
      copied.add(original)
    }
    const before = stamp(receipt)
    check(before.size === saved.size && digest(receipt, stopped) === digest(original, stopped) &&
      stamp(receipt).key === before.key && stamp(original).key === saved.key)
  }
  return copied
}

/** 仅删除已逐项核验的普通文件，空目录用 rmdir，决不递归删除整个输出目录。 */
function erase(ctx, item, proof, retained) {
  const { root, protectedPaths, report, stopped } = ctx
  const lockDir = item.file ? item.dir : path.dirname(item.dir)
  const lock = path.join(lockDir, LOCK)
  check(inside(root, lockDir) && path.relative(lockDir, fs.realpathSync.native(lockDir)) === '')
  const fd = fs.openSync(lock, 'wx')
  try {
    guard(root, item, protectedPaths, lockDir)
    for (const saved of retained) unchanged(saved, stopped)
    unchanged(proof, stopped)
    check(!stopped())
    const archive = !item.file && item.version ? path.join(item.dir, 'source.tar') : null
    if (archive) check(!!fs.lstatSync(archive, { throwIfNoEntry: false }) === proof.files.has(archive))
    const copied = archive ? preserveReleaseReceipts(item.dir, proof, stopped) : new Set()
    const remove = file => {
      const saved = proof.files.get(file)
      check(saved && inside(item.dir, file) && stamp(file).key === saved.key)
      fs.unlinkSync(file)
      if (!copied.has(file)) {
        report.bytes += saved.size
        report.files++
      }
    }
    for (const [dir, saved] of [...proof.dirs].reverse()) {
      check(inside(item.dir, dir) && path.relative(dir, fs.realpathSync.native(dir)) === '' && stamp(dir, true).id === saved.id)
      for (const name of fs.readdirSync(dir)) remove(path.join(dir, name))
      fs.rmdirSync(dir)
    }
    if (item.file) remove(item.file)
    else if (archive && proof.files.has(archive)) remove(archive)
    report.removed++
  } finally {
    try {
      if (fs.fstatSync(fd, { bigint: true }).ino === fs.lstatSync(lock, { bigint: true }).ino) fs.unlinkSync(lock)
    } finally { fs.closeSync(fd) }
  }
}

async function scan(options, apply = false) {
  const { keep, cutoff, stop } = options
  const stopped = () => !!stop && Atomics.load(stop, 0) === STOP
  const report = { removed: 0, bytes: 0, files: 0, candidates: 0, skipped: 0, large: 0 }
  const pins = new Set(options.pins)
  const pinned = item => [item.version, item.commit, item.stem, item.dir && path.basename(item.dir)].some(s => s && pins.has(versionKey(s)))
  try {
    check(options.root && path.isAbsolute(options.root))
    const root = path.resolve(options.root)
    check(root !== path.parse(root).root && path.relative(root, fs.realpathSync.native(root)) === '')
    // 模块可单独作为发布项目，始终只遍历配置的项目目录。
    const repo = git(root, 'rev-parse', '--show-toplevel').trim()
    check(path.isAbsolute(repo) && inside(repo, root))
    for (let base = root; path.relative(base, repo); ) {
      base = path.dirname(base)
      check(!locked(fs.readdirSync(base, { withFileTypes: true })))
    }
    const protectedPaths = options.protectedPaths.map(p => path.resolve(root, p)).filter(p => inside(root, p))
    const ctx = { root, keep, cutoff, stopped, report, protectedPaths }
    const { groups, tests } = discover(ctx)
    function candidate(item, proof, retained = []) {
      if (stopped()) return
      report.candidates++
      if (!apply || (stop && Atomics.compareExchange(stop, 0, READING, REMOVING) !== READING)) return
      try { erase(ctx, item, proof, retained) }
      finally { if (stop) Atomics.compareExchange(stop, 0, REMOVING, READING) }
    }
    for (const items of groups.values()) {
      if (stopped()) break
      items.sort((a, b) => b.time - a.time)
      // 没有超额或均在保护名单时不解包、不计算源码摘要。需要轮换时先核实留存链。
      if (!items.slice(keep).some(item => !pinned(item))) continue
      const recent = new Set(), retained = []
      for (const item of items) {
        if (stopped()) break
        const key = item.stem || versionKey(item.version)
        const keepItem = recent.size < keep || recent.has(key)
        if (!keepItem && pinned(item)) continue
        let proof
        try {
          if (!keepItem) guard(root, item, protectedPaths)
          proof = item.file ? releasePackage(item, stopped) : await prepared(root, item, stopped)
        } catch { report.skipped++; continue }
        if (keepItem) {
          if (!recent.has(key)) retained.push(proof)
          recent.add(key)
        } else candidate(item, proof, retained)
      }
    }
    for (const item of tests) {
      if (stopped()) break
      if (pinned(item)) continue
      let proof
      try {
        guard(root, item, protectedPaths)
        proof = temporary(item.dir, cutoff, pinned, stopped)
      } catch { report.skipped++; continue }
      candidate(item, proof)
    }
  } catch {
    report.warning = '目录、锁、Git 状态或文件发生异常，已停止清理'
  }
  if (stopped()) report.warning = '新任务已开始，剩余产物留待下次检查'
  return report
}

function start(root, rows, protectedPaths) {
  const settings = policy(process.env)
  const stop = new Int32Array(new SharedArrayBuffer(4))
  const options = { root, ...settings, pins: protectedVersions(rows, settings.keep), protectedPaths, stop }
  const done = new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { outputCleanup: options } })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('清理线程已退出')))
  })
  // 扫描可以立即让路。仅当已进入写入区时，下一次发布才需等当前组安全收尾。
  return { done, stop() {
    if (Atomics.exchange(stop, 0, STOP) === REMOVING) return done.catch(() => {})
  } }
}

function summary(report, ms) {
  const { bytes = 0, removed = 0, files = 0, skipped = 0, large = 0, warning } = report
  const unit = Math.min(3, Math.floor(Math.log2(Math.max(1, bytes)) / 10))
  const size = `${(bytes / 1024 ** unit).toFixed(unit ? 2 : 0)} ${['B', 'KiB', 'MiB', 'GiB'][unit]}`
  let text = `本地历史产物${warning ? '检查未完成' : '检查完成'}，清理 ${removed} 组（${files} 个文件），释放空间 ${size}（按净删除文件大小统计），后台耗时 ${ms} 毫秒`
  if (skipped) text += `，跳过 ${skipped} 项（受保护、无法访问或校验未通过）`
  if (large) text += `，另保留 ${large} 个至少 100 MiB 的未核实文件`
  if (warning) text += '。' + warning
  return text
}

if (workerData?.outputCleanup) {
  scan(workerData.outputCleanup, true).then(report => parentPort.postMessage(report))
}

module.exports = { isNewRelease, start, summary, scan, policy, protectedVersions }
