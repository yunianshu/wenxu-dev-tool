/**
 * 一键填报 —— 直接选任务手动分配，或从 Git 提交计算项目工时
 *
 * 按工作窗口计算总量，按各项目提交数估算份额。提交时间仅用于筛选日期和排序。
 *
 * 实现按职责分在同目录各模块，这里聚合转发：
 *   fill-hours            工时计算（纯函数）
 *   fill-common           平台 / 日期 / 账号范围与并发工具
 *   fill-commits          Git 提交收集
 *   fill-bindings         项目与平台任务绑定
 *   fill-hanprint-items   汉印百分比条目构造与任务匹配
 *   fill-plan             生成填报计划（采集、缓存、按所选项目计算）
 *   fill-submit           提交、预览与失败重放
 *   fill-log              提交留痕与提交记录
 *   fill-records          工时记录查询
 */
const { hm, workMinutes, resolveEndTime, isCrossDay, workStartForCard, stripPrefix, distributeByProject } = require('./fill-hours')
const { parseTimedLines, isMine, collectTimedCommits } = require('./fill-commits')
const { listBindings, bindProject, unbindProject, suggestTask } = require('./fill-bindings')
const { buildHpItems } = require('./fill-hanprint-items')
const { plan, buildSubmitTasks } = require('./fill-plan')
const { submit, resubmit } = require('./fill-submit')
const { listLog, removeLog } = require('./fill-log')
const { records } = require('./fill-records')

module.exports = {
  hm,
  workMinutes,
  resolveEndTime,
  isCrossDay,
  workStartForCard,
  stripPrefix,
  distributeByProject,
  parseTimedLines,
  isMine,
  collectTimedCommits,
  listBindings,
  bindProject,
  unbindProject,
  suggestTask,
  buildSubmitTasks,
  buildHpItems,
  plan,
  submit,
  listLog,
  resubmit,
  removeLog,
  records,
}
