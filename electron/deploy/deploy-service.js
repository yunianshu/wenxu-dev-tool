/**
 * 部署服务 —— 对应方案 §4/§10/§17/§27 的 DeployService，对外只暴露这一份接口。
 * 完整流程：本地检查 → 生成 ZIP → SSH 连接 → 上传+校验 → 服务器备份 →
 * 解压 → Docker 构建 → 启动 → 健康检查 → （失败自动回滚）→ 清理 → 记录历史。
 * 服务器端逻辑收敛在 deploy.sh（方案 §10.2），本目录只负责编排、日志流与阶段映射。
 * 实现按职责分在同目录各模块，这里聚合转发：
 *   deploy-events      事件发射（主进程注入）
 *   deploy-runner      任务登记：互斥、排队、取消、收尾与写历史
 *   deploy-config      项目/环境配置解析、发布参数拼装、发布前本地检查
 *   local-build        本机工具链环境、打包/发布副本准备命令、版本文件与发布说明
 *   local-command      本机命令执行：进程树终止、带日志与超时的 shell 命令
 *   deploy-script      deploy.sh 的读取与输出协议解析
 *   deploy-run         发布主流程
 *   remote-session     SSH 连接、远端目录与文本上传
 *   rollback           回滚到服务器已有版本
 *   db-backup          数据库备份列表与恢复；database-ops 负责服务器端数据库命令
 *   promote            环境同步（测试 → 正式）；promote-inspect 预检、promote-database 数据同步
 */
const { setEmitter } = require('./deploy-events')
const { STAGES, cancel, isBusy, newStageTracker } = require('./deploy-runner')
const {
  resolveVersion, buildDeployArgs, preCheckLocal, releaseContentProblems, findReleaseCopy, resolveCompose, resolveArtifact,
  sha256File, releaseDirNameOf, deployModeOf, keepsReleasePackage, getDataSync, validateDataSync, buildDataSyncCommand,
  getDataImport, renderImportCommand,
} = require('./deploy-config')
const {
  runReleasePrepare, runPackageCommand, findGitBashDir, localShellEnv, ensureReleaseNotesForPackage,
} = require('./local-build')
const { run } = require('./deploy-run')
const { testConnection, listReleases } = require('./remote-session')
const { rollback } = require('./rollback')
const { replaceDatabaseWithSql } = require('./database-ops')
const { listDbBackups, restoreDbBackup, assertDbBackupName } = require('./db-backup')
const { promotePreview, promote } = require('./promote')
const {
  safeReleaseName, sameEndpoint, promoteEnvironments, readCurrentVersion, inspectSourceRelease, findReleaseCompose,
  buildReleaseArchiveScript,
} = require('./promote-inspect')
const {
  databaseEngine, resolveSyncDatabase, inspectDataSync, composeDatabase, buildPreloadScript, countDatabaseRows,
} = require('./promote-database')

module.exports = {
  run, cancel, isBusy, testConnection, listReleases, rollback, promote, promotePreview,
  keepsReleasePackage, safeReleaseName, sameEndpoint, promoteEnvironments, readCurrentVersion, inspectSourceRelease,
  findReleaseCompose, buildReleaseArchiveScript, databaseEngine, resolveSyncDatabase, inspectDataSync, composeDatabase, buildPreloadScript,
  countDatabaseRows, replaceDatabaseWithSql, newStageTracker,
  listDbBackups, restoreDbBackup, assertDbBackupName,
  setEmitter, STAGES, resolveVersion, buildDeployArgs, preCheckLocal, releaseContentProblems, findReleaseCopy, runReleasePrepare,
  resolveCompose, resolveArtifact, sha256File, releaseDirNameOf, deployModeOf, runPackageCommand,
  findGitBashDir, localShellEnv,
  getDataSync, validateDataSync, buildDataSyncCommand,
  getDataImport, renderImportCommand, ensureReleaseNotesForPackage,
}
