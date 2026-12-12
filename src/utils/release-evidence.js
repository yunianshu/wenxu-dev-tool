export const releaseTypes = { deploy: '发布', promote: '环境同步', rollback: '回滚', 'db-restore': '数据恢复' }
export const releaseStatuses = { success: '成功', failed: '失败', running: '进行中', rolled_back: '已回滚', canceled: '已取消' }

// 回滚指向已有实例，不另算一个运行实例。缺少环境的旧记录只能供查阅。
export function isReleaseInstance(row) {
  return !!(row.projectId && row.targetId && (row.releaseId || row.version)
    && ((!row.type || row.type === 'deploy') && row.status === 'success'
      || row.type === 'promote' && row.deployed === true))
}

/** 实例目录决定能否定位运行包，版本号只用于发现不同提交沿用同一版本的情况。 */
export function analyzeReleases(rows) {
  const instances = new Map()
  const heads = new Map()
  const key = (row, value) => JSON.stringify([row.projectId, row.targetId, value])
  const instanceKey = row => key(row, row.releaseId || row.version)
  for (const row of rows) {
    if (!row.projectId || !row.targetId) continue
    if (isReleaseInstance(row)) {
      const id = instanceKey(row)
      instances.set(id, (instances.get(id) || 0) + 1)
    }
    if (row.version && row.gitHead) {
      const version = key(row, row.version)
      if (!heads.has(version)) heads.set(version, new Set())
      heads.get(version).add(row.gitHead)
    }
  }
  return {
    ambiguous: row => isReleaseInstance(row) && instances.get(instanceKey(row)) > 1,
    differentHeads: row => heads.get(key(row, row.version))?.size > 1,
  }
}
