/**
 * 主进程自测聚合入口：按序运行全部 selftest（不含需要真实外部依赖的 e2e/sh）。
 * 用法：npm test（或 node scripts/run-selftests.cjs）
 * E2E 类（真实 Electron / 真实 Harness / 真实服务器脚本）不在此列，按需单独运行，见 README「测试」。
 */
const { spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const testEnv = { ...process.env }
// Windows 的系统 bash 可能指向 WSL；这些本地脚本夹具需要与 Windows 路径兼容的 Git Bash。
if (process.platform === 'win32') {
  const gitBin = path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git', 'bin')
  if (fs.existsSync(path.join(gitBin, 'bash.exe'))) {
    const key = Object.keys(testEnv).find((k) => k.toLowerCase() === 'path') || 'Path'
    testEnv[key] = gitBin + path.delimiter + (testEnv[key] || '')
  }
}

const SUITES = [
  'deploy-selftest.cjs',
  'deploy-multi-selftest.cjs',
  'deploy-auto-selftest.cjs',
  'deploy-servers-selftest.cjs',
  'deploy-auto-shell-selftest.cjs',
  'deploy-recovery-selftest.cjs',
  // 取消发布：客户端协议（SSH 替身）与服务器脚本（真实 Bash + Docker 替身）；构建进度提示与构建时限
  'deploy-cancel-selftest.cjs',
  'deploy-cancel-shell-selftest.cjs',
  'deploy-build-progress-selftest.cjs',
  'deploy-rollback-state-selftest.cjs',
  'deploy-code-backup-selftest.cjs',
  'deploy-auto-db-selftest.cjs',
  'deploy-db-restore-selftest.cjs',
  'deploy-project-policy-selftest.cjs',
  'deploy-auto-data-selftest.cjs',
  'deploy-prestart-data-selftest.cjs',
  'deploy-history-selftest.cjs',
  'deploy-scriptmode-selftest.cjs',
  'deploy-promote-selftest.cjs',
  'deploy-first-deploy-selftest.cjs',
  'deploy-image-prepull-selftest.cjs',
  'deploy-datasync-selftest.cjs',
  'deploy-openclaw-selftest.cjs',
  'deploy-openclaw-shell-selftest.cjs',
  'deploy-data-boundary-selftest.cjs',
  'deploy-ai-selftest.cjs',
  'deploy-evidence-selftest.cjs',
  'deploy-validation-selftest.cjs',
  'deploy-generation-selftest.cjs',
  'deploy-ai-context-selftest.cjs',
  'deploy-quick-config-selftest.cjs',
  'deploy-release-notes-selftest.cjs',
  'syntax-check-selftest.cjs',
  'deploy-version-guard-selftest.cjs',
  'deploy-release-guard-selftest.cjs',
  'deploy-output-cleanup-selftest.cjs',
  'deploy-remote-dir-selftest.cjs',
  'deploy-packager-symlink-selftest.cjs',
  'deploy-package-shell-selftest.cjs',
  'deploy-package-workspace-selftest.cjs',
  'deploy-workspace-selftest.cjs',
  'report-history-selftest.cjs',
  'git-service-selftest.cjs',
  'git-client-selftest.cjs',
  'git-recent-commits-selftest.cjs',
  'fill-report-selftest.cjs',
  'fill-consistency-selftest.cjs',
  // 一键填报界面：按北森首打卡自动带出上班时间的状态流转（挂载真实 Vue setup，桩 IPC）
  'fill-ui-selftest.cjs',
  'leave-selftest.cjs',
  'leave-ui-selftest.cjs',
  'harness-defaults-selftest.cjs',
  'harness-selftest.cjs',
  'harness-orphan-lock-selftest.cjs',
  'harness-runtime-selftest.cjs',
  'harness-update-selftest.cjs',
  'harness-popup-selftest.cjs',
  'chrome-navigation-selftest.cjs',
  'extensions-selftest.cjs',
  'terminal-selftest.cjs',
  'terminal-workbench-selftest.cjs',
  'terminal-font-selftest.cjs',
  'terminal-unicode-selftest.cjs',
  'local-debug-selftest.cjs',
  // 外部终端可见性：会短暂弹出 1~2 个控制台窗口（断言后台进程里也能开出可见窗口）
  'console-window-selftest.cjs',
  'projects-selftest.cjs',
  'knowledge-selftest.cjs',
  'knowledge-state-selftest.cjs',
  'knowledge-insights-selftest.mjs',
  'knowledge-rpc-selftest.cjs',
  'ai-context-selftest.mjs',
  'project-chat-selftest.cjs',
  'ai-lifecycle-selftest.cjs',
  'ai-profiles-selftest.cjs',
  'ui-state-selftest.cjs',
  'selftest-legacy-secret-migration.cjs',
  'selftest-legacy-deploy-migration.cjs',
  // Tauri 后台真实存储路径（凭据库读写、旧密文保留）：改 store.js 或 electron-compat 后必须跑到
  'selftest-tauri-store.cjs',
]

let failed = 0
for (const suite of SUITES) {
  const r = spawnSync(process.execPath, [path.join(__dirname, suite)], { encoding: 'utf8', timeout: 300000, env: testEnv })
  const tail = String(r.stdout || '').trim().split('\n').slice(-2).join(' | ')
  const bad = r.status !== 0
  if (bad) failed += 1
  console.log(`${bad ? 'FAIL' : 'PASS '}  ${suite}${tail ? `  (${tail})` : ''}`)
  if (bad && r.stderr) console.log(String(r.stderr).split('\n').slice(-6).join('\n'))
}
console.log(failed ? `\n${failed} 个自测套件失败` : '\n全部自测通过')
process.exit(failed ? 1 : 0)
