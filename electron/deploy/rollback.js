/**
 * 版本回滚 —— 方案 §20：直接使用服务器已有的 release，不重新上传。
 * 每次补传当前 deploy.sh，历史服务器也能使用新的失败恢复逻辑。
 */
const ssh = require('./ssh-service')
const automatic = require('./auto-deploy')
const { withRun } = require('./deploy-runner')
const { execDeployScript, readDeployScript } = require('./deploy-script')
const { deployModeOf, healthFor, quoteArg, resolveCompose, safeVersion } = require('./deploy-config')
const { connectProjectTarget, ensureRemoteDirs, uploadTextFile } = require('./remote-session')

/** 手动回滚到指定版本（方案 §20：直接使用服务器已有 release，不重新上传） */
async function rollback(projectId, version, targetId, requestId) {
  if (!safeVersion(version)) throw new Error('回滚版本无效，请重新选择')
  return withRun(projectId, targetId, 'rollback', (operation) => runRollback(operation, version), { version, requestId })
}

async function runRollback(operation, version) {
  const { project, target, record, tracker, log, finish, controller } = operation
  const isCanceled = () => controller.signal.aborted
  const home = target.remotePath
  const h = healthFor(project, target)
  log('info', `开始回滚 ${project.name}（${target.name}）→ ${version}`)

  try {
    const conn = operation.conn = await connectProjectTarget(project, target)
    if (isCanceled()) return finish('canceled', '回滚已取消，尚未修改服务器')
    await ensureRemoteDirs(conn, target, [ssh.remoteJoin(home, 'deployer')])
    const scriptRemote = ssh.remoteJoin(home, 'deployer', 'deploy.sh')
    // 每次补传当前脚本，历史服务器也能使用新的失败恢复逻辑。
    await uploadTextFile(conn, readDeployScript(), scriptRemote)
    const curCmd = deployModeOf(project) === 'script'
      ? `cat ${quoteArg(ssh.remoteJoin(home, 'CURRENT'))} 2>/dev/null`
      : `readlink ${quoteArg(ssh.remoteJoin(home, 'current'))} 2>/dev/null`
    const current = await ssh.exec(conn, `${curCmd} || true`)
    record.oldVersion = (current.stdout || '').trim().split('/').pop() || ''
    if (isCanceled()) return finish('canceled', '回滚已取消，尚未切换服务')
    const args = [
      'rollback', '--mode', deployModeOf(project),
      '--app', project.name, '--home', home, '--version', version,
    ]
    if (target.openclaw?.enabled) args.push('--openclaw-sync')
    if (deployModeOf(project) === 'docker') {
      args.push('--compose', resolveCompose(project).file)
      if (project.deployMode === 'auto') args.push('--project-name', automatic.identity(project, target.id))
    }
    if (h.enabled && h.url) {
      args.push('--health-url', h.url, '--health-timeout', String(h.timeout || 90), '--health-interval', String(h.interval || 3))
    } else {
      args.push('--no-health')
    }
    const cmd = `${project.deployMode === 'auto' && target.autoSudo ? 'sudo -n ' : ''}bash ${quoteArg(scriptRemote)} ${args.map(quoteArg).join(' ')}`
    const resultBox = { ok: false, message: '', rolledBack: false, oldVersion: '' }
    const res = await execDeployScript(conn, cmd, tracker, resultBox, log)
    if (isCanceled()) return finish('canceled', '回滚已取消，请查询线上版本确认服务器恢复结果')
    if (resultBox.ok && res.code === 0) {
      for (const id of ['start', 'health']) {
        if (tracker.state[id].status === 'running') tracker.end(id, 'success')
      }
      log('success', `回滚成功，当前版本: ${version}`)
      return finish('success', `回滚到 ${version}`)
    }
    log('error', resultBox.message || `回滚失败（退出码 ${res.code}）`)
    for (const id of ['start', 'health']) {
      if (tracker.state[id].status === 'running') tracker.end(id, 'failed')
    }
    return finish('failed', resultBox.message || '回滚失败')
  } catch (err) {
    if (isCanceled()) return finish('canceled', '回滚已取消，请查询线上版本确认服务器恢复结果')
    const msg = (err && err.message) || String(err)
    log('error', `回滚异常: ${msg}`)
    return finish('failed', msg)
  }
}

module.exports = { rollback }
