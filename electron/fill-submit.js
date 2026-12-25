/**
 * 一键填报 · 提交 —— 写入前的完整校验（日期、工时、占比合计、账号未切换），查询最新剩余与已有记录，
 * 按本工具留痕识别并（经用户确认后）清理旧工时，再写入禅道与汉印并留痕；submit 是统一互斥入口，
 * 预览、正式提交与失败重放（resubmit）都从这里进。
 */
const zentao = require('./zentao-service')
const hanprint = require('./hanprint-service')
const { PERCENT_STEP: HP_PERCENT_STEP, validHours, allocateHours, mergeHanprintShares } = require('./manual-allocation.mjs')
const { fillPlatform, submissionScope, validFillDate } = require('./fill-common')
const { round2, validHM, windowHours } = require('./fill-hours')
const { hpEntryKey, hpRecordKeyFor, hpAllocationError, allocateHpPercentages, hpWorkItem, hanprintTaskCatalog } = require('./fill-hanprint-items')
const { appendFillLog, readFillLog, isFailedLog, logPlatforms, logRetryPlatforms, localStamp } = require('./fill-log')
const { manualZentaoTasks, dropManualCaches } = require('./fill-plan')

function validateManualShares(rows, key, label) {
  if (!Array.isArray(rows) || !rows.length) throw new Error(`请先选择${label}任务`)
  if (rows.some((row) => !row?.[key] || !Number.isInteger(row.percent) || row.percent <= 0 || row.percent > 100 || row.percent % HP_PERCENT_STEP)) {
    throw new Error(`每项${label}工时占比须为 ${HP_PERCENT_STEP}% 到 100% 之间的 ${HP_PERCENT_STEP}% 倍数`)
  }
  if (new Set(rows.map(row => String(row[key]))).size !== rows.length) throw new Error(`请勿重复选择同一项${label}任务`)
  if (rows.reduce((sum, row) => sum + row.percent, 0) !== 100) throw new Error(`${label}工时占比合计必须为 100%`)
}

/** 使用当前账号的任务字典构造正式条目，保留用户选定的每一项百分比。 */
async function manualHanprintItems(date, rows) {
  validateManualShares(rows, 'taskKey', '汉印')
  const catalog = hanprintTaskCatalog(await hanprint.getGroups())
  return rows.map(({ taskKey, percent }) => {
    const entry = catalog.get(taskKey)
    if (!entry) throw new Error('所选汉印任务已不可用，请刷新后重新选择')
    return hpWorkItem(entry.group, entry.task, date, percent)
  })
}

/** 只信任用户选择的编号、占比和工作内容。任务名称、工时和汉印字段均在主进程生成。 */
async function manualSubmission(payload, platform, scope) {
  const { date, dryRun, cleanupLeftovers, zt, hp } = payload
  const submit = { platform, date, dryRun, cleanupLeftovers }
  if (platform !== 'hanprint' && zt?.scope !== scope.zentao) throw new Error('请刷新当前禅道账号的任务后再提交')
  if (platform !== 'zentao' && hp?.scope !== scope.hanprint) throw new Error('请刷新当前汉印账号的任务后再提交')
  if (platform !== 'hanprint') {
    const { allocations, hours } = zt
    validateManualShares(allocations, 'taskId', '禅道')
    if (!validHours(hours)) throw new Error('请填写大于 0 且不超过 24 的总工时，最多两位小数')
    if (allocations.some(row => typeof row.work !== 'string' || !row.work.trim())) throw new Error('请填写每项禅道任务的工作内容')
    if (!platform && allocations.some(row => !row.hpTaskKey)) throw new Error('请为每项禅道任务选择对应的汉印任务')
    const amounts = allocateHours(hours, allocations.map(row => row.percent))
    if (amounts.some(n => n <= 0)) throw new Error('分配后每项工时须大于 0，请调整总工时或占比')
    const { options } = await manualZentaoTasks()
    const tasks = new Map(options.map(task => [String(task.id), task]))
    submit.tasks = allocations.map((row, i) => {
      const task = tasks.get(String(row.taskId))
      if (!task) throw new Error('所选禅道任务已不可用，请刷新后重新选择')
      return { taskId: task.id, taskName: task.name, rows: [{ date, work: row.work.trim(), consumed: amounts[i] }] }
    })
  }
  if (platform !== 'zentao') {
    const shares = platform === 'hanprint' ? hp.allocations : mergeHanprintShares(zt.allocations)
    submit.hp = { items: await manualHanprintItems(date, shares) }
  }
  const current = submissionScope()
  if ((submit.tasks && current.zentao !== scope.zentao) || (submit.hp && current.hanprint !== scope.hanprint)) {
    throw new Error('填报账号已切换，请刷新任务')
  }
  return submit
}

/**
 * 提交工时（已提交过则更新覆盖）。platform 省略时沿用双平台联报。
 * - 禅道：逐任务查询当日已有工时记录，本次行依次复用已有记录 ID（表单键=effortID →
 *   更新覆盖）；行数超过已有记录时，多出的行按行号键追加（同 KnowMore 行为）
 * - 汉印：GetByDate 取当日已填记录，TaskId 匹配的条目带原 Id 提交（更新占比）；
 *   不删除其他记录；遗漏已有记录或减少禅道行数时先阻止提交，避免总量残留
 * - dryRun=true 只回显将提交的表单/条目，不写入
 * - 日期必须与所有工时行一致；写入前刷新剩余工时与已有记录，任一查询失败即停止
 */
async function submitCore(payload, platformScope) {
  const { date, dryRun } = payload || {}
  const platform = fillPlatform(payload?.platform)
  const submitZentao = platform !== 'hanprint'
  const submitHanprint = platform !== 'zentao'
  const tasks = submitZentao ? payload?.tasks : []
  if (!validFillDate(date)) {
    throw new Error('请选择有效的填报日期')
  }
  if (submitZentao && (!Array.isArray(tasks) || !tasks.length)) throw new Error('没有可提交的禅道工时数据')
  const taskIds = new Set()
  for (const t of tasks) {
    if (!t.taskId || !Array.isArray(t.rows) || !t.rows.length) throw new Error('任务数据不完整（缺少 taskId 或工时行）')
    if (taskIds.has(String(t.taskId))) throw new Error('同一任务请合并后提交')
    taskIds.add(String(t.taskId))
    for (const row of t.rows) {
      if (row.date !== date) throw new Error('工时行日期与填报日期不一致')
      if (!Number.isFinite(row.consumed) || row.consumed <= 0) throw new Error('工时必须为大于零的数值')
    }
  }
  // 新计划保留原始计算窗口。旧版留痕没有窗口，重放时不猜测当日工时。
  if (payload.workWindow) {
    const { startTime, endTime, crossDay, lunchStart, lunchEnd } = payload.workWindow
    const total = tasks.flatMap(t => t.rows).reduce((sum, row) => sum + row.consumed, 0)
    const hours = windowHours(payload.workWindow)
    if (![startTime, endTime, lunchStart, lunchEnd].every(validHM) || typeof crossDay !== 'boolean'
      || hours <= 0 || (submitZentao && total !== hours)) {
      throw new Error('填报合计与工作时段不一致，请重新生成计划。本次未写入')
    }
  }
  const hp = submitHanprint ? payload.hp : null
  const hpItems = hp && Array.isArray(hp.items) ? hp.items.filter((it) => Number(it.Percent) > 0).map((it) => ({ ...it, Id: 0 })) : []
  if (platform === 'hanprint' && !hpItems.length) throw new Error('没有可提交的汉印工时数据')
  if (hpItems.some((it) => it.WorkDate !== date)) throw new Error('汉印工时日期与填报日期不一致')
  if (hpItems.length && (hpItems.some((it) => !Number.isFinite(Number(it.Percent)) || Number(it.Percent) > 100) || round2(hpItems.reduce((sum, it) => sum + Number(it.Percent), 0)) !== 100)) {
    throw new Error('汉印本次占比合计必须为 100%，请重新生成填报计划；本次未写入')
  }
  if (hpItems.some((item) => Number(item.Percent) % HP_PERCENT_STEP !== 0)) {
    throw new Error(`汉印占比必须按 ${HP_PERCENT_STEP}% 划分，请重新生成填报计划；本次未写入`)
  }
  if (hpItems.some((item) => item.TaskId == null || item.TaskId === '')) throw new Error('缺少汉印任务 ID，请重新生成填报计划；本次未写入')
  if (new Set(hpItems.map(hpEntryKey)).size !== hpItems.length) throw new Error('汉印同一任务存在重复条目，请重新生成填报计划；本次未写入')
  const history = readFillLog().filter((entry) => entry && !entry.dryRun && entry.date === date && entry.payload)
  // 分项进度：逐任务/汉印记录已写入的结果，失败时随错误带出（fill-log 分项留痕的数据源）
  const progress = { tasks: [], hp: null, stage: 'prepare' }
  // 预览时带出的「本次未包含、提交会清理」的旧工时，渲染层据此提示；正式提交走确认后删除
  let previewLeftovers = []
  try {
    if (submitZentao) progress.stage = 'zentao-query'
    const client = submitZentao ? await zentao.ensureClient() : null
    const latestTasks = client ? await client.myTasks() : []
    const prepared = []
    // 所有查询在写入前完成；不能把查询失败当成「没有记录」。
    for (const t of tasks) {
      // myTasks 只列未完成任务：已完成/已转交的任务回退任务详情取最新剩余（完成时禅道已把 left 置 0）
      let latest = latestTasks.find((item) => String(item.id) === String(t.taskId))
      if (!latest) latest = await client.getTaskById(t.taskId) // eslint-disable-line no-await-in-loop
      if (!latest || !Number.isFinite(latest.left)) throw new Error(`无法获取任务 #${t.taskId} 最新剩余工时，已停止提交`)
      // eslint-disable-next-line no-await-in-loop
      const today = (await client.getTaskEfforts(t.taskId)).filter((e) => e.date === date)
      if (today.slice(t.rows.length).some((row) => Number(row.consumed) > 0)) {
        throw new Error(`禅道任务 #${t.taskId} 在 ${date} 已有 ${today.length} 条工时，本次只有 ${t.rows.length} 条，会遗留旧工时。请保留原项目，或先在禅道核对处理多余记录后再提交；本次未写入`)
      }
      const consumed = round2(t.rows.reduce((s, row) => s + row.consumed, 0))
      const replaced = today.slice(0, t.rows.length).reduce((s, row) => s + row.consumed, 0)
      const left = Math.max(0, round2(latest.left + replaced - consumed))
      const rows = t.rows.map((row, i) => {
        const copy = { ...row, left }
        delete copy.projectId // 只用于本机复盘，不能发送到平台
        delete copy.effortId
        if (today[i]) copy.effortId = today[i].id
        return copy
      })
      prepared.push({ ...t, rows, consumed, updated: Math.min(today.length, rows.length), appended: Math.max(0, rows.length - today.length) })
    }
    // 旧工时归属：只按本工具留痕的工作内容与工时精确匹配，不猜测记录归属。
    // 本次未包含但平台仍有本工具写入的工时 → 预览只提示；正式提交需用户确认后先删除再写入。
    const previous = new Map()
    for (const entry of submitZentao ? history : []) {
      if (entry.platformScope && entry.platformScope.zentao !== platformScope.zentao) continue
      const written = new Set((entry.tasks || []).map((t) => String(t.taskId)))
      for (const task of entry.payload.tasks || []) {
        const id = String(task.taskId)
        if (taskIds.has(id) || (!written.has(id) && entry.stage !== `zentao#${id}`)) continue
        if (!previous.has(id)) previous.set(id, [])
        previous.get(id).push(...(task.rows || []))
      }
    }
    const ztLeftovers = []
    for (const [id, oldRows] of previous) {
      const existing = (await client.getTaskEfforts(Number(id))).filter((row) => row.date === date && Number(row.consumed) > 0) // eslint-disable-line no-await-in-loop
      const owned = existing.filter((row) => oldRows.some((old) => row.work === old.work && Number(row.consumed) === Number(old.consumed)))
      if (!owned.length) continue
      ztLeftovers.push({
        platform: 'zentao',
        taskId: Number(id),
        count: owned.length,
        hours: round2(owned.reduce((sum, row) => sum + Number(row.consumed), 0)),
        effortIds: owned.map((row) => row.id),
      })
    }
    let hpClient = null
    let hpUpdated = 0
    const hpLeftovers = []
    const hpHistory = submitHanprint ? history.filter((entry) => entry.hp?.sent
      && (!entry.platformScope || entry.platformScope.hanprint === platformScope.hanprint)) : []
    if (hpItems.length || hpHistory.length) {
      progress.stage = 'hanprint-query'
      if (submissionScope().hanprint !== platformScope.hanprint) throw new Error('汉印账号已切换，请重新生成填报计划')
      hpClient = await hanprint.ensureClient()
      const saved = (await hpClient.getByDate(date)).filter((r) => r && Number(r.ProjectType) !== -2)
      // 只有本工具写入成功且类型、项目、任务、占比吻合，才允许确认删除旧记录。
      const previouslyWritten = hpHistory.filter((entry) => !entry.hp.error).flatMap((entry) => entry.payload.hp?.items || [])
      const recordKey = hpRecordKeyFor([...hpItems, ...saved, ...previouslyWritten])
      const quota = new Map()
      for (const item of previouslyWritten) {
        const key = recordKey(item)
        if (key === null || Number(item.Percent) <= 0) continue
        const signature = `${key}|${Number(item.Percent)}`
        quota.set(signature, (quota.get(signature) || 0) + 1)
      }
      const matched = new Set()
      // 更新已有报工时平台会校验归属；不带本人归属字段会被判成「修改其他人的报工记录」
      // （2026-11-05 真实平台实测）。匹配到的记录一定来自当前账号的 GetByDate，原样带回。
      const OWNER_FIELDS = ['UserId', 'UserNo', 'UserName', 'DepartId', 'DepartName']
      for (const item of hpItems) {
        const key = recordKey(item)
        const candidates = key === null ? [] : saved.filter((row) => !matched.has(row) && recordKey(row) === key)
        const hit = candidates.find((row) => hpEntryKey(row) === hpEntryKey(item)) || candidates[0]
        if (hit) {
          item.Id = hit.Id
          for (const field of OWNER_FIELDS) {
            if (hit[field] !== undefined) item[field] = hit[field]
          }
          hpUpdated += 1
          matched.add(hit)
        }
      }
      const leftover = saved.filter((item) => !matched.has(item) && Number(item.Percent) > 0)
      const foreignHp = []
      for (const item of leftover) {
        const taskKey = recordKey(item)
        const key = `${taskKey}|${Number(item.Percent)}`
        const remain = quota.get(key) || 0
        if (remain > 0) {
          quota.set(key, remain - 1)
          hpLeftovers.push({
            platform: 'hanprint', taskId: String(item.TaskId), taskKey, projectName: String(item.ProjectName || ''),
            count: 1, percent: Number(item.Percent), recordIds: [item.Id],
          })
        } else {
          foreignHp.push(item)
        }
      }
      // 非本工具写入的记录不能删，仍按原有规则拦截
      if (foreignHp.length) {
        const details = foreignHp.map((item) => `#${item.TaskId}（${item.Percent}%）`).join('、')
        const status = platform === 'hanprint' ? '本次未写入汉印' : '本次两个平台均未写入'
        throw new Error(`汉印 ${date} 仍有本次未包含的记录：${details}。直接提交会遗留占比；请重新选中相应项目，或先在汉印核对处理这些记录后再提交。程序不会删除平台记录；${status}`)
      }
    }
    const results = []
    // 全部校验通过后才清理旧工时：避免删除后又被后续校验拦下，留下半成品状态。
    if (ztLeftovers.length || hpLeftovers.length) {
      const leftovers = [...ztLeftovers, ...hpLeftovers]
      const describe = (item) => item.platform === 'hanprint'
        ? `汉印任务 #${item.taskId} 在 ${date} 仍有本工具提交的 ${item.percent}% 占比`
        : `禅道任务 #${item.taskId} 在 ${date} 仍有本工具提交的 ${item.count} 条工时（${item.hours}h），本次未包含该任务`
      const detail = leftovers.map(describe).join('；')
      if (dryRun) {
        previewLeftovers = leftovers
      } else if (payload.cleanupLeftovers !== true) {
        const error = new Error(`${detail}。继续提交会先删除这些记录，请确认后重试`)
        error.code = 'leftovers'
        error.leftovers = leftovers
        throw error
      } else {
        progress.stage = 'cleanup'
        for (const item of leftovers) {
          if (item.platform === 'hanprint') {
            for (const recordId of item.recordIds) {
              await hpClient.del(recordId) // eslint-disable-line no-await-in-loop
            }
          } else {
            for (const effortId of item.effortIds) {
              await client.deleteEstimate(effortId) // eslint-disable-line no-await-in-loop
            }
          }
        }
        // 删除后回查：指定记录仍在则停止，不能再写入叠加
        if (hpLeftovers.length) {
          const saved = (await hpClient.getByDate(date)).filter((r) => r && Number(r.ProjectType) !== -2)
          const remaining = saved.filter((row) => hpLeftovers.some((item) => item.recordIds.includes(row.Id)))
          if (remaining.length) throw new Error(`汉印的旧报工删除未生效（仍有 ${remaining.length} 条），本次未写入`)
        }
        for (const item of ztLeftovers) {
          const remaining = (await client.getTaskEfforts(item.taskId)).filter((row) => item.effortIds.includes(row.id)) // eslint-disable-line no-await-in-loop
          if (remaining.length) throw new Error(`禅道任务 #${item.taskId} 的旧工时删除未生效（仍有 ${remaining.length} 条），本次未写入`)
        }
      }
    }
    for (const t of prepared) {
      progress.stage = `zentao#${t.taskId}`
      // eslint-disable-next-line no-await-in-loop
      const r = await client.recordEfforts(t.taskId, t.rows, !!dryRun)
      progress.tasks.push({
        taskId: t.taskId,
        taskName: t.taskName || '',
        consumed: t.consumed,
        verified: !!r.verified,
        updated: t.updated,
        appended: t.appended,
      })
      results.push({
        taskId: t.taskId,
        taskName: t.taskName || '',
        consumed: t.consumed,
        updated: t.updated,
        appended: t.appended,
        ...r,
      })
    }
    let hpResult = null
    if (hpItems.length) {
      progress.stage = 'hanprint'
      // 联报时保留之前已完成的禅道结果，单独记录汉印结果。
      try {
        hpResult = await hpClient.add(hpItems, !!dryRun)
        hpResult.updated = hpUpdated
        hpResult.appended = hpItems.length - hpUpdated
      } catch (e) {
        hpResult = { error: (e && e.message) || String(e), updated: hpUpdated, appended: hpItems.length - hpUpdated }
      }
      progress.hp = hpResult.error
        ? { sent: hpItems.length, error: hpResult.error }
        : { sent: hpItems.length, updated: hpResult.updated || 0, appended: hpResult.appended || 0 }
    }
    return { dryRun: !!dryRun, results, hp: hpResult, ...(previewLeftovers.length ? { leftovers: previewLeftovers } : {}) }
  } catch (e) {
    // 失败现场：已完成哪些任务、断在哪个环节、响应原文——随错误带出供日志留痕
    e.fillProgress = { tasks: progress.tasks, hp: progress.hp, stage: progress.stage, raw: e.rawBody }
    throw e
  }
}

/** 按留痕时间重新提交：取该条日志存档的提交载荷原样重放（复用 submit，重新留痕）。
 * 载荷里的 left 是旧值，submit 会按平台最新剩余重算；禅道/汉印已有记录按 ID 复用
 * 更新覆盖，不会重复写入。仅失败记录可重放（成功的已写入并核实，重放无意义）。 */
async function resubmit(at, options) {
  const entry = readFillLog().find((e) => e && e.at === at)
  if (!entry) throw new Error('没有这条提交记录')
  if (entry.dryRun) throw new Error('预览记录不能重新提交')
  if (!isFailedLog(entry)) throw new Error('该记录已提交成功，无需重新提交')
  if (!entry.payload) {
    throw new Error('该记录没有存档提交载荷，请在填报页重新提交')
  }
  const requestedPlatform = fillPlatform(options?.platform)
  const scope = submissionScope()
  const retryPlatforms = logRetryPlatforms(entry, scope)
  if (!retryPlatforms.length || (requestedPlatform && !retryPlatforms.includes(requestedPlatform))) {
    throw new Error('该平台无可重提的失败工时，或账号已切换，请在填报页重新生成')
  }
  const platform = requestedPlatform || entry.payload.platform
    || (retryPlatforms.length === 1 && (entry.hp?.error || logPlatforms(entry).length > 1) ? retryPlatforms[0] : null)
  const hp = platform === 'zentao' ? null : entry.payload.hp
  let replayHp = hp
  if (Array.isArray(hp?.items)) {
    const positive = hp.items.filter((item) => Number(item.Percent) > 0)
    const stored = positive.map((item) => Number(item.Percent))
    // 旧版按 1% 保存。合计有效时按新档位重分，原始留痕仍可用来核对旧记录的归属。
    if (stored.every((percent) => percent <= 100)
      && stored.some((percent) => percent % HP_PERCENT_STEP !== 0)
      && round2(stored.reduce((sum, percent) => sum + percent, 0)) === 100) {
      const allocationError = hpAllocationError(positive.length)
      if (allocationError) throw new Error(`${allocationError}请重新生成填报计划。`)
      const percentages = allocateHpPercentages(stored, 100)
      replayHp = { ...hp, items: positive.map((item, index) => ({ ...item, Percent: percentages[index] })) }
    }
  }
  return submit({ ...entry.payload, platform, hp: replayHp, dryRun: false, cleanupLeftovers: !!options?.cleanupLeftovers })
}

let submissionRunning = false
/** 主进程统一互斥，普通提交、预览与失败重放都必须经过同一入口。 */
async function submit(payload) {
  if (submissionRunning) throw new Error('已有填报正在处理，请等待完成后再提交')
  submissionRunning = true
  try {
    return await submitLogged(payload)
  } finally {
    dropManualCaches({
      zentao: !payload?.dryRun && payload?.platform !== 'hanprint',
      hanprint: !payload?.dryRun && payload?.platform !== 'zentao',
    })
    submissionRunning = false
  }
}

/** 包住 submitCore 做成败留痕（分项结果 + 提交载荷），失败原样抛出。 */
async function submitLogged(payload) {
  const { date, dryRun } = payload || {}
  const platform = fillPlatform(payload?.platform)
  const platformScope = submissionScope()
  if (payload?.manual) {
    if (!validFillDate(date)) throw new Error('请选择有效的填报日期')
    payload = await manualSubmission(payload, platform, platformScope)
  }
  const hp = platform === 'zentao' ? null : payload?.hp
  const tasksIn = platform !== 'hanprint' && Array.isArray(payload?.tasks) ? payload.tasks : []
  const archive = {
    date, tasks: tasksIn, hp: hp && Array.isArray(hp.items) ? { items: hp.items } : null,
    ...(platform && { platform }),
    ...(payload?.workWindow && { workWindow: payload.workWindow }),
  }
  try {
    const r = await submitCore(payload, platformScope)
    if (!dryRun) {
      const sent = hp && Array.isArray(hp.items) ? hp.items.filter((it) => Number(it.Percent) > 0).length : 0
      const at = localStamp()
      const warning = appendFillLog({
        at,
        platformScope,
        date,
        dryRun: false,
        tasks: r.results.map((x) => ({ taskId: x.taskId, taskName: x.taskName, consumed: x.consumed, verified: !!x.verified, updated: x.updated, appended: x.appended })),
        hp: r.hp && r.hp.error
          ? { sent, error: r.hp.error }
          : (r.hp ? { sent, updated: r.hp.updated || 0, appended: r.hp.appended || 0 } : (sent ? { sent, updated: 0, appended: sent } : null)),
        ztTasks: r.results.length,
        hpSent: sent,
        payload: archive,
      })
      if (warning) r.historyError = warning
      else r.logAt = at
    }
    return r
  } catch (e) {
    const prog = e.fillProgress || { tasks: [], hp: null, stage: '' }
    if (!dryRun) {
      const total = tasksIn.length
      const done = prog.tasks.length
      if (done > 0) e.message += `（已写入 ${done}/${total} 个禅道任务）`
      // 待用户确认的旧工时清理不是失败：确认后同一动作会重新提交，不在这里留痕免得误导
      if (e.code !== 'leftovers') {
        const at = localStamp()
        const warning = appendFillLog({
          at,
          platformScope,
          date,
          dryRun: false,
          tasks: prog.tasks,
          hp: prog.hp,
          ztTasks: done,
          hpSent: prog.hp ? prog.hp.sent : 0,
          error: (e && e.message) || String(e),
          stage: prog.stage,
          raw: prog.raw,
          payload: archive,
        })
        if (!warning) e.logAt = at
        if (done > 0) e.message += warning ? '，请先到平台核对' : '，可在提交记录中重新提交'
        if (warning && warning !== e.message) e.message += `。本次记录未保存：${warning}`
      }
    }
    delete e.fillProgress
    throw e
  }
}

module.exports = { submit, resubmit }
