import { ref, computed, watch } from 'vue'

/** 「工时记录」页签：禅道 / 汉印记录的按日查询（旧日期的响应不得覆盖新日期）与行内展示辅助。 */
export function useFillRecords({ historyTab, fillDate, showsHanprint, showsZentao }) {

  const ztRecords = ref([])
  const hpRecords = ref([])
  const recordsDays = ref(7)
  const recordsError = ref({ zentao: '', hanprint: '' })
  const recordQueries = ref({ zentao: null, hanprint: null })
  const recordsLoading = computed(() => !!recordQueries.value[historyTab.value]?.loading)

  const ZT_STATUS_TEXT = { wait: '未开始', doing: '进行中', done: '已完成', pause: '已暂停', cancel: '已取消', closed: '已关闭' }
  function statusText(s) { return ZT_STATUS_TEXT[s] || s || '-' }
  /** 任务状态图标：已完成/已关闭的任务仍可补填工时，状态只用小图标表示（悬停看文字），不占说明位置 */
  const ZT_STATUS_ICON = {
    wait: 'Clock',
    doing: 'VideoPlay',
    done: 'CircleCheck',
    closed: 'CircleCheckFilled',
    pause: 'VideoPause',
    cancel: 'CircleClose',
  }
  function statusIcon(s) { return ZT_STATUS_ICON[s] || 'QuestionFilled' }
  /** 选项右侧说明：状态由图标承载，这里只给剩余工时或完成时间 */
  function taskMeta(t) {
    if (t.finished) return t.finishedAt ? `完成于 ${t.finishedAt}` : ''
    return `剩余 ${t.left}h`
  }

  /** 仅查询当前记录页签对应的平台，旧日期的响应不得覆盖新日期。 */
  async function loadRecords() {
    const target = historyTab.value
    if ((target !== 'hanprint' || !showsHanprint.value) && (target !== 'zentao' || !showsZentao.value)) return
    const date = fillDate.value
    if (recordQueries.value[target]?.loading && recordQueries.value[target].date === date) return
    recordQueries.value[target] = { date, loading: true }
    const query = recordQueries.value[target]
    const current = () => recordQueries.value[target] === query && fillDate.value === date
    recordsError.value[target] = ''
    try {
      const r = await window.gitReport.fillRecords({ date, platform: target })
      if (!current()) return
      if (!r.ok) {
        recordsError.value[target] = r.error || '工时记录加载失败'
        return
      }
      if (target === 'hanprint') {
        hpRecords.value = (r.hp?.records || []).map((row, index) => ({ ...row, key: `${row.date}-${row.taskId}-${index}` }))
        recordsDays.value = r.days || recordsDays.value
        recordsError.value.hanprint = r.hp?.error || ''
      } else {
        ztRecords.value = (r.zt?.records || []).map((x, i) => ({ ...x, key: `${x.date}-${x.taskId}-${i}` }))
        recordsError.value.zentao = r.zt?.error || ''
      }
    } catch (e) {
      if (current()) recordsError.value[target] = `工时记录加载失败：${e?.message || e}`
    } finally {
      if (recordQueries.value[target] === query && fillDate.value !== date) recordQueries.value[target] = null
      query.loading = false
    }
  }

  function refreshRecordsIfActive(targets) {
    for (const target of targets) recordQueries.value[target] = null
    if (targets.includes(historyTab.value)) void loadRecords()
  }

  /** 多行工作说明在表格里只呈现首行，全文在展开行查看 */
  function firstLine(text) {
    return String(text || '').split('\n').find((line) => line.trim()) || ''
  }

  watch([historyTab, fillDate], ([tab, date]) => {
    if (tab === 'logs' || recordQueries.value[tab]?.date === date) return
    if (tab === 'hanprint') hpRecords.value = []
    else ztRecords.value = []
    void loadRecords()
  })

  return { ztRecords, hpRecords, recordsDays, recordsError, recordsLoading, statusText, statusIcon, taskMeta, loadRecords, refreshRecordsIfActive, firstLine }
}
