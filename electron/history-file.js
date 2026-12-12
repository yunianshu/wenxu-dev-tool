const fs = require('fs')
const path = require('path')
const { randomUUID } = require('crypto')

/** 只有首次使用允许从空列表开始。解析错误不要带出可能含有业务内容的原文。 */
function readHistoryFile(file, { key, id, validate }) {
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw new Error(`${path.basename(file)} 读取失败，请检查文件权限后重试`)
  }
  try {
    const doc = JSON.parse(raw.replace(/^\uFEFF/, ''))
    const rows = key ? doc?.[key] : doc
    if (Array.isArray(rows) && rows.every(row => typeof row?.[id] === 'string' && row[id] && (!validate || validate(row)))) return rows
  } catch { /* 格式错误与结构错误都保留原文件 */ }
  throw new Error(`${path.basename(file)} 格式异常，原文件已保留。请修复文件或从备份恢复后重试`)
}

/** 在同一目录完成写入、刷盘和原子替换。失败时不截断旧文件。 */
function writeHistoryFile(file, data) {
  const temporary = `${file}.${randomUUID()}.tmp`
  let fd
  let created = false
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fd = fs.openSync(temporary, 'wx', 0o600)
    created = true
    fs.writeFileSync(fd, JSON.stringify(data), 'utf8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(temporary, file)
    created = false
  } catch {
    throw new Error(`${path.basename(file)} 保存失败，请检查磁盘空间和文件权限`)
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd) } catch { /* 保留写入错误 */ }
    }
    if (created) {
      try { fs.unlinkSync(temporary) } catch { /* 保留写入错误 */ }
    }
  }
}

module.exports = { readHistoryFile, writeHistoryFile }
