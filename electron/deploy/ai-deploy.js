/**
 * AI 部署助手 —— 面向「首次接入部署」的项目（新项目，或已有部署方式与本工具的
 * 部署契约不匹配的项目）：
 *
 *   scanLocal   本地项目静态体检（纯 Node，不依赖 AI）：技术栈、部署文件、版本来源、
 *               Compose 关键信息、数据目录候选、敏感文件、与当前配置不符的问题
 *   scanRemote  服务器体检（SSH）：工具链、磁盘、部署目录现状、已有部署与容器、端口占用
 *   diagnose    把两份体检 + 部署契约交给 AI，产出结构化「部署方案」：
 *               部署形态 / 脚本模式 / 版本 / 健康检查 / 数据库备份 / 数据同步结论 /
 *               需要生成或改写的部署文件 / 首次部署前置条件 / 风险
 *   writeFiles  把方案中的文件写入项目（路径白名单 + 先备份 + 绝不越出项目目录）
 *   applyPlan   把方案写回部署配置（形态、compose、脚本模式、版本、目标的健康检查/数据库/数据同步）
 *
 * 设计要点：确定性体检 + 启发式方案（buildHeuristicPlan）保底，AI 只做增强。
 * AI 未配置或调用失败时，功能仍给出可用的确定性结论，界面上明确标注结论来源。
 *
 * 实现按职责分在同目录各模块，这里聚合转发：
 *   ai-deploy-scan         本地项目静态体检、项目内文件读取工具与部署文件规则
 *   ai-deploy-remote-scan  服务器体检（SSH）
 *   ai-deploy-evidence     交给 AI 的项目证据：脱敏、取材与补读
 *   ai-deploy-heuristic    已有部署识别与确定性启发式方案
 *   ai-deploy-prompt       部署契约、提示词与模型调用约定
 *   ai-deploy-plan         AI 输出解析、方案合并校验与写回配置
 *   ai-deploy-diagnose     完整诊断与极简配置自动生成
 *   ai-deploy-files        部署文件生成与写入
 */
const { scanLocal, parseCompose, parseEnvKeys, assertWritablePath } = require('./ai-deploy-scan')
const { redactAiText, pickFileContentsForAi } = require('./ai-deploy-evidence')
const { scanRemote } = require('./ai-deploy-remote-scan')
const { buildHeuristicPlan, detectExistingDeployment } = require('./ai-deploy-heuristic')
const { buildPrompt } = require('./ai-deploy-prompt')
const { extractJson, mergePlan, applyPlan } = require('./ai-deploy-plan')
const { diagnose, generateQuickConfig, applyQuickKeepPlan } = require('./ai-deploy-diagnose')
const { generateFileContent, generateFiles, writeFiles } = require('./ai-deploy-files')

module.exports = {
  redactAiText,
  scanLocal, scanRemote, diagnose, writeFiles, applyPlan, generateFileContent, generateFiles, generateQuickConfig, applyQuickKeepPlan,
  buildHeuristicPlan, mergePlan, assertWritablePath, parseCompose, parseEnvKeys, extractJson,
  buildPrompt, pickFileContentsForAi, detectExistingDeployment,
}
