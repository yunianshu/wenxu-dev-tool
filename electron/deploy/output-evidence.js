/** 只读校验本机生成物。所有文件从目录枚举获得，绝不按清单拼出待删除路径。 */
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { isDeepStrictEqual } = require('node:util')
const tar = require('tar')

const SKIP = new Set(('data db database databases storage shared backup backups logs volumes uploads secrets incoming releases current previous rollback ' +
  '.git .svn .aws .ssh .gnupg id_rsa id_ed25519 credentials.json service-account.json .envrc node_modules vendor venv __pycache__ cache site-packages dist-packages zentao-use').split(' '))
const HASH = /^[a-f0-9]{64}$/
const RECEIPT_LIMIT = 32 * 1024 * 1024
const BUILD_DIRS = ['build', 'dist', 'release', 'artifacts', 'out']
const gitOptions = {
  windowsHide: true, timeout: 30000,
  env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))), GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
}
const gitArgs = ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false']

function check(ok) {
  if (!ok) throw new Error('产物归属或完整性未通过核验')
}

function safeName(name, source = false) {
  check(typeof name === 'string' && !/[\\:\x00-\x1f]/.test(name))
  for (const part of name.split('/')) {
    check(part && !/[. ]$/.test(part) && !SKIP.has(part.toLowerCase()) && !/^(?:\.steward-|\.archive-stage\.)/i.test(part))
    check(!/\.(?:db|sqlite3?|dump|pem|key|pfx|p12|jks|keystore|log|pid|bak|lock)(?:\.|$)/i.test(part) || /^(?:yarn|cargo|poetry|uv)\.lock$/i.test(part))
    if (!source) check(!/^\.env|\.sql(?:\.|$)/i.test(part))
  }
}

function stamp(file, dir = false) {
  const s = fs.lstatSync(file, { bigint: true })
  check(dir ? s.isDirectory() : s.isFile() && s.nlink === 1n)
  return { id: `${s.dev}/${s.ino}`, dev: s.dev, size: Number(s.size), time: Number(s.mtimeMs), key: `${s.dev}/${s.ino}/${s.size}/${s.mtimeNs}/${s.ctimeNs}` }
}

function json(file, proof) {
  const before = stamp(file)
  check(before.size > 0 && before.size <= RECEIPT_LIMIT)
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  check(stamp(file).key === before.key && data && typeof data === 'object' && !Array.isArray(data))
  if (proof) proof.receipts.set(file, before)
  return data
}

function digest(file, stopped) {
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(file, 'r')
  try {
    const chunk = Buffer.allocUnsafe(Math.min(1024 * 1024, fs.fstatSync(fd).size || 1))
    let n
    while ((n = fs.readSync(fd, chunk)) > 0) {
      check(!stopped())
      hash.update(chunk.subarray(0, n))
    }
    return hash.digest('hex')
  } finally { fs.closeSync(fd) }
}

function proofFor(dir) {
  return { dir, receipts: new Map(), files: new Map(), dirs: new Map() }
}

/** 目录、文件、哈希逐项匹配。多出的文件、链接或挂载点使整组失效。 */
function verifyTree(proof, base, hashes, stopped, source = false) {
  const dev = stamp(proof.dir, true).dev
  const pending = [base]
  let count = 0
  for (const dir of pending) {
    const before = stamp(dir, true)
    check(before.dev === dev && path.relative(dir, fs.realpathSync.native(dir)) === '')
    proof.dirs.set(dir, before)
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      check(!stopped() && ++count <= 100000)
      safeName(entry.name, source)
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        pending.push(file)
        continue
      }
      const name = path.relative(base, file).split(path.sep).join('/')
      const saved = stamp(file)
      check(saved.dev === dev && hashes.has(name) && digest(file, stopped) === hashes.get(name) && saved.key === stamp(file).key)
      proof.files.set(file, saved)
    }
    check(stamp(dir, true).key === before.key)
  }
  check(proof.files.size === hashes.size)
}

function temporary(dir, cutoff, pinned, stopped) {
  const proof = proofFor(dir)
  const receipt = path.join(dir, 'result-sha256.json')
  const data = json(receipt, proof)
  check(proof.receipts.get(receipt).time < cutoff && !pinned(data) && (data.success === undefined || data.success === true))
  const expected = new Map()
  let folder
  if (data.temporary === true && data.success === true) {
    folder = data.directory
    check(BUILD_DIRS.includes(folder) && Array.isArray(data.artifacts))
    for (const { file, sha256 } of data.artifacts) {
      safeName(file)
      check(!expected.has(file) && HASH.test(sha256))
      expected.set(file, sha256)
    }
  } else {
    check(/(?:^|[-_.])(?:install|test|qa|smoke|verify)(?:[-_.]|$)/i.test(path.basename(dir)))
    const install = json(path.join(dir, 'full-install.json'), proof)
    check(!pinned(install) && (install.success === undefined || install.success === true) && install.installerExitCode === 0 &&
      install.archiveBytes === data.installedResourceBytes && data.baseFilesMatched > 0)
    folder = 'release'
    const target = path.join(dir, folder)
    stamp(target, true)
    const roles = new Set()
    for (const name of fs.readdirSync(target)) {
      const role = /\.(exe|msi)$/i.test(name) ? 'installer' : /\.(7z|zip)$/i.test(name) ? 'resource' : ''
      check(role && !roles.has(role))
      roles.add(role)
      const size = role === 'installer' ? data.installerBytes : data.installedResourceBytes
      const hash = data[role + 'SHA256'].toLowerCase()
      check(HASH.test(hash) && size > 0 && stamp(path.join(target, name)).size === size)
      expected.set(name, hash)
    }
    check(roles.size === 2)
  }
  check(expected.size > 0)
  verifyTree(proof, path.join(dir, folder), expected, stopped)
  check([...proof.files.values(), ...proof.receipts.values()].every(s => s.time < cutoff))
  return proof
}

/** 仅读取归档条目和必要的元数据，拒绝重复路径、链接和损坏的压缩包。 */
function tarIndex(stem, stopped) {
  const files = new Map(), meta = new Map(), names = new Set()
  let valid = true
  function onentry(entry) {
    const name = entry.path.replace(/\/$/, '')
    if (stem && name === stem && entry.type === 'Directory') return
    check(!stopped() && (!stem || name.startsWith(stem + '/')) && names.size < 100000 && !names.has(name.toLowerCase()))
    names.add(name.toLowerCase())
    const rel = stem ? name.slice(stem.length + 1) : name
    safeName(rel, !stem)
    if (entry.type === 'Directory') return
    check(entry.type === 'File')
    const save = stem ? ['manifest.json', 'VERSION', 'checksums.txt', 'package.sh'].includes(rel) :
      /(^|\/)(package(-lock)?\.json|(?:docker-)?compose\.ya?ml)$/.test(rel)
    if (save) check(entry.size <= RECEIPT_LIMIT)
    const hash = crypto.createHash('sha256'), chunks = []
    let size = 0
    entry.on('data', chunk => {
      check(!stopped())
      size += chunk.length
      hash.update(chunk)
      if (save) chunks.push(chunk)
    })
    entry.on('end', () => {
      if (size !== entry.size) valid = false
      files.set(rel, { sha256: hash.digest('hex'), size })
      if (save) meta.set(rel, Buffer.concat(chunks).toString('utf8'))
    })
  }
  return { onentry, result() {
    check(valid && files.size > 0)
    return { files, meta }
  } }
}

function tarFiles(file, stem, stopped) {
  const index = tarIndex(stem, stopped)
  tar.t({ file, sync: true, strict: true, onentry: index.onentry })
  return index.result()
}

/** 直接读取原提交的归档。若本地仍有 source.tar，必须与 Git 归档一致。 */
async function gitArchiveFiles(root, commit, roots, archive, saved, stopped) {
  check(!stopped())
  const index = tarIndex('', stopped)
  const parser = tar.t({ strict: true, onentry: index.onentry })
  let invalid = false
  parser.on('error', () => { invalid = true })
  const hash = saved && crypto.createHash('sha256')
  let size = 0
  const child = spawn('git', [...gitArgs, 'archive', '--format=tar', commit + '^{commit}', '--', ...roots], {
    ...gitOptions, cwd: root, stdio: ['ignore', 'pipe', 'ignore'],
  })
  const exited = once(child, 'close').then(([code]) => code === 0, () => false)
  try {
    for await (const chunk of child.stdout) {
      size += chunk.length
      check(!stopped() && !invalid && (!saved || size <= saved.size))
      hash?.update(chunk)
      parser.write(chunk)
    }
    parser.end()
    check(await exited && !invalid && !stopped())
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exited
  }
  if (saved) check(size === saved.size && hash.digest('hex') === digest(archive, stopped))
  return index.result()
}

function copyInfo(dir, proof) {
  const data = json(path.join(dir, 'manifest.json'), proof)
  const { version, commit, preparedAt, hashes } = data
  check((data.success === undefined || data.success === true) && typeof version === 'string' && /^[\w.+-]{1,100}$/.test(version))
  check(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) && /(?:Z|[+-]\d\d:\d\d)$/.test(preparedAt) && Date.parse(preparedAt) <= Date.now() + 60000)
  check(hashes && typeof hashes === 'object' && !Array.isArray(hashes) && !Object.hasOwn(hashes, 'release-evidence.json'))
  const project = data.project || data.name || (data.imageTag || '').replace(/:[^:]+$/, '')
  check(typeof project === 'string')
  return { project, version, commit, time: Date.parse(preparedAt), data }
}

/** 发布构建允许写入版本、镜像标签和有构建凭证的生成文件，其他源码必须可从提交恢复。 */
function generated(name, data, meta, source) {
  if (/(^|\/)\.env/i.test(name)) return false
  const original = meta.get(name)
  if (original && /(^|\/)package(-lock)?\.json$/.test(name)) {
    const before = JSON.parse(original)
    before.version = data.version
    if (before.packages?.['']) before.packages[''].version = data.version
    return isDeepStrictEqual(before, json(path.join(source, name)))
  }
  if (!data.imageTag?.endsWith(`:${data.version.replace(/\+/g, '-')}-${data.commit.slice(0, 7)}`)) return false
  if (original && /(^|\/)(docker-)?compose\.ya?ml$/.test(name)) {
    const image = data.imageTag.slice(0, data.imageTag.lastIndexOf(':'))
    const next = original.replace(/^(\s*image:\s*)([^\s#]+)/gm, (line, prefix, value) =>
      value.startsWith(image + ':') ? prefix + data.imageTag : line)
    return crypto.createHash('sha256').update(next).digest('hex') === data.hashes[name]
  }
  if (/(^|\/)scripts\/system-changelog\.json$/.test(name)) {
    const entries = JSON.parse(fs.readFileSync(path.join(source, name), 'utf8'))
    return Array.isArray(entries) && entries[0]?.version === data.version
  }
  if (/(^|\/)deploy-artifact-manifest\.json$/.test(name)) {
    const { artifact } = json(path.join(source, name))
    return !!artifact && HASH.test(artifact.sha256) && data.hashes[artifact.path] === artifact.sha256
  }
  return /(^|\/)dist\/.+\.(?:html|css|[mc]?js|map|svg|woff2?|ttf|png|ico|gif|jpe?g|webp|json|wasm)(?:\.gz)?$/i.test(name)
}

async function prepared(root, item, stopped) {
  const proof = proofFor(item.dir)
  const current = copyInfo(item.dir, proof)
  check(current.project === item.project && current.version === item.version && current.time === item.time && current.commit === item.commit)
  const { data } = current
  const source = path.join(item.dir, 'source'), archive = path.join(item.dir, 'source.tar')
  const evidence = path.join(source, 'release-evidence.json')
  stamp(source, true)
  check(isDeepStrictEqual(json(evidence, proof), data))
  const hashes = new Map(Object.entries(data.hashes))
  check(hashes.size > 0 && hashes.size < 100000)
  const roots = new Set()
  for (const [name, hash] of hashes) {
    safeName(name, true)
    check(HASH.test(hash))
    roots.add(name.split('/')[0])
  }
  const saved = fs.lstatSync(archive, { throwIfNoEntry: false }) && stamp(archive)
  check(roots.size <= 256 && (!saved || saved.size > 0))
  const { files, meta } = await gitArchiveFiles(root, data.commit, [...roots].sort(), archive, saved, stopped)
  // 跨平台解包时非 ASCII 名称可能改变，仍要求摘要与归档内原件一致。
  const renamed = new Set([...files].filter(([name]) => !hashes.has(name)).map(([, f]) => f.sha256))
  hashes.set('release-evidence.json', digest(evidence, stopped))
  verifyTree(proof, source, hashes, stopped, true)
  for (const [name, hash] of Object.entries(data.hashes)) {
    check(files.get(name)?.sha256 === hash || (!files.has(name) && renamed.has(hash) && !/(^|\/)\.env/i.test(name)) ||
      generated(name, data, meta, source))
  }
  if (saved) {
    check(stamp(archive).key === saved.key)
    proof.files.set(archive, saved)
  }
  return proof
}

/** 标准发布包要求脚本契约、版本、项目名与全量文件摘要一致。 */
function releasePackage(item, stopped) {
  const { file, stem, version, project, dir } = item
  const saved = stamp(file)
  const { files, meta } = tarFiles(file, stem, stopped)
  const required = ['VERSION', 'package.sh', 'backup.sh', 'restore.sh', 'start.sh', 'stop.sh', 'upgrade.sh']
  check(required.every(name => files.has(name)) && [...files.keys()].some(name => ![...required, 'manifest.json', 'checksums.txt'].includes(name)))
  check(meta.get('VERSION')?.trim() === version)
  const missing = new Map(files)
  let legacy = true
  if (meta.has('manifest.json')) {
    const data = JSON.parse(meta.get('manifest.json'))
    legacy = Object.keys(data).length === 3
    check(data.name === project && data.version === version && Array.isArray(data.artifacts))
    check(legacy || (data.format === 'ai-project-steward/3' && data.release === stem))
    missing.delete('manifest.json')
    for (const entry of data.artifacts) {
      const name = legacy ? entry.file.replace(/\\/g, '/') : entry.file
      const actual = missing.get(name)
      check(actual && actual.size === entry.size && actual.sha256 === entry.sha256)
      missing.delete(name)
    }
  } else {
    check(meta.get('package.sh')?.slice(0, 512).includes('# Generated by ai-project-steward scaffold'))
    missing.delete('checksums.txt')
    for (const line of meta.get('checksums.txt').trimEnd().split(/\r?\n/)) {
      const [, hash, rel] = line.match(/^([a-f0-9]{64}) [ *](.+)$/)
      let name = rel.replace(/^\.\//, '')
      if (name.startsWith(stem + '/')) name = name.slice(stem.length + 1)
      check(missing.get(name)?.sha256 === hash)
      missing.delete(name)
    }
  }
  check(!missing.size && saved.key === stamp(file).key)
  const proof = proofFor(dir)
  const expanded = path.join(dir, stem)
  if (legacy && fs.lstatSync(expanded, { throwIfNoEntry: false })) {
    verifyTree(proof, expanded, new Map([...files].map(([name, f]) => [name, f.sha256])), stopped)
  }
  proof.files.set(file, saved)
  return proof
}

module.exports = { SKIP, BUILD_DIRS, gitOptions, gitArgs, stamp, digest, check, copyInfo, temporary, prepared, releasePackage }
