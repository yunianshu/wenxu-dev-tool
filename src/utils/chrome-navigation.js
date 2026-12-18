// 书签在专栏中只保存引用，手动添加的链接则自带名称和地址。
export function columnLinks(items, bookmarks) {
  return items.map(item => item.url ? item : bookmarks.get(item.id)).filter(Boolean)
}

// 先计算完整栏目内的可见顺序，渲染层再按需截取。保留站点原始名次和书签所属文件夹。
export function navigationGroups(mode, rows, layout = {}, query = '') {
  const q = query.trim().toLowerCase()
  const hidden = new Set(layout.removed)
  const bottom = new Map((layout.bottom || []).map((key, i) => [key, i + 1]))
  if (mode === 'yesterday') rows = rows.filter(b => b.yesterdayVisits).sort((a, b) => b.yesterdayVisits - a.yesterdayVisits)
  if (mode === 'group') rows = rows.slice().sort((a, b) => b.totalVisits - a.totalVisits)
  const groups = new Map()
  rows.forEach((b, index) => {
    const key = mode === 'sites' ? b.hostname : b.id
    if (hidden.has(key)) return
    if (q && ![b.name, b.hostname, b.url, b.folder].join(' ').toLowerCase().includes(q)) return
    const title = mode === 'group' ? b.folder : ''
    if (!groups.has(title)) groups.set(title, [])
    groups.get(title).push({ b, index, position: bottom.get(key) || 0 })
  })
  if (bottom.size) {
    for (const list of groups.values()) list.sort((a, b) => a.position - b.position)
  }
  return [...groups.keys()].sort().map(title => ({ title, rows: groups.get(title) }))
}
