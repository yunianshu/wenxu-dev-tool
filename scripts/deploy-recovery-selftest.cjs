/** 真实 Bash 和临时目录验证中断、取消、失败恢复；服务命令全部使用替身。
 *  切换服务开始之后（SWITCHING=1）被中断必须回滚；在此之前被中断只停止并清理，运行中的版本不动。
 *  手动回滚命令全程都在切换版本：被中断时恢复操作前的版本，目标版本目录不能被当成未启用的版本删掉。 */
const assert = require('assert/strict')
const fs = require('fs'), path = require('path'), os = require('os')
const { spawnSync } = require('child_process')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-recovery-'))
const posix = value => path.resolve(value).replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, drive) => '/' + drive.toLowerCase())
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash'
const source = fs.readFileSync(path.resolve('electron/deploy/scripts/deploy.sh'), 'utf8').replace(/\r\n/g, '\n')
const lib = path.join(root, 'functions.sh')
fs.writeFileSync(lib, source.slice(0, source.lastIndexOf('case "$CMD" in')))
let count = 0
function check(name, mode, failure, restored = true) {
  const home = path.join(root, name)
  const early = failure === 'signal-early'
  const interrupted = failure === 'rollback-signal'
  for (const sub of ['releases/stable', 'releases/target', 'backups']) fs.mkdirSync(path.join(home, sub), { recursive: true })
  // Windows 文件名不区分大小写；每个夹具只建立当前形态使用的指针。
  fs.writeFileSync(path.join(home, mode === 'script' ? 'CURRENT' : 'current'), mode === 'script' ? 'stable\n' : posix(path.join(home, 'releases/stable')) + '\n')
  // 手动回滚被中断的用例：目标版本启动过程中给发布脚本发中断信号（信号在启动命令结束后才被处理）
  const interruptDuringStart = '( sleep 1; kill -TERM "$DEPLOY_PID" ) & sleep 2\n'
  for (const version of ['stable', 'target']) {
    fs.writeFileSync(path.join(home, 'releases', version, 'start.sh'), `${version === 'target' && interrupted ? interruptDuringStart : ''}echo '${version}-start' >> "$INSTALL_ROOT/trace"\n${version === 'target' && failure === 'start' || version === 'stable' && !restored ? 'exit 1' : 'exit 0'}\n`)
    fs.writeFileSync(path.join(home, 'releases', version, 'stop.sh'), `echo '${version}-stop' >> "$INSTALL_ROOT/trace"\n`)
  }
  const wrapper = `source '${posix(lib)}' rollback --home '${posix(home)}' --mode ${mode} --version target --health-url http://fixture.invalid --health-timeout 1 --health-interval 1
DEPLOY_PID=$$; export DEPLOY_PID
# 指针和服务工具是替身，其余执行项目真实恢复函数。
readlink() { ${early ? `[ "$3" = "$RELEASES/target" ] && { printf '%s\\n' "$3"; return; }; ` : ''}${interrupted ? `[ "$2" = "$APP_HOME/current" ] && cat "$2" || printf '%s\\n' "$2"` : 'cat "$APP_HOME/current"'}; }
link_current() { printf '%s\\n' "$1" > "$APP_HOME/current"; }
docker() {
  local release="$(basename "$PWD")"
  echo "$release-$4" >> "$APP_HOME/trace"
  if [ "$4" = up ] && [ "$release" = target ] && [ '${failure}' = rollback-signal ]; then ${interruptDuringStart.trimEnd()}; fi
  if [ "$4" = up ] && { { [ "$release" = target ] && [ '${failure}' = start ]; } || { [ "$release" = stable ] && [ '${restored}' = false ]; }; }; then return 1; fi
  return 0
}
health_docker() { [ "$(basename "$1")" = stable ] && [ '${restored}' = true ]; }
health_http() {
  if [ "$MODE" = script ]; then [ "$(get_current)" = stable ] && [ '${restored}' = true ];
  else health_docker "$(readlink -f "$CURRENT")"; fi
}
${failure.startsWith('signal') ? `OLD_CURRENT_NAME=stable; OLD_RELEASE="$RELEASES/stable"; NEW_RELEASE="$RELEASES/target"; FRESH_RELEASE=1;
${failure === 'signal-before-pointer' || early ? '' : mode === 'script' ? 'set_current target;' : 'link_current "$RELEASES/target";'}
${failure === 'signal-off' ? 'AUTO_ROLLBACK=0;' : ''}
${early ? '' : 'SWITCHING=1;'}
kill -TERM $$` : mode === 'script' ? 'do_rollback_cmd_script' : 'do_rollback_cmd'}
`
  const file = path.join(home, 'check.sh')
  fs.writeFileSync(file, wrapper)
  const result = spawnSync(bash, [posix(file)], { encoding: 'utf8', timeout: 10000, windowsHide: true })
  const detail = `${name}\n${result.stdout}\n${result.stderr}\n`
  const trace = fs.existsSync(path.join(home, 'trace')) ? fs.readFileSync(path.join(home, 'trace'), 'utf8') : ''
  const pointer = fs.readFileSync(path.join(home, mode === 'script' ? 'CURRENT' : 'current'), 'utf8').trim().split('/').pop()
  if (early) {
    // 切换服务之前被中断：不回滚（不碰运行中的旧版本），只清理本次发布的产物。
    assert.equal(result.status, 2, detail)
    assert.equal(pointer, 'stable', detail)
    assert.equal(trace, '', `切换前中断不得停止或重启任何版本：${detail}`)
    assert.match(result.stdout, /__DEPLOY_CANCEL__:发布被中断，已停止（运行中的版本未受影响）/)
    assert.equal(fs.existsSync(path.join(home, 'releases/target')), false, `未启用的版本目录应删除：${detail}`)
    assert.match(fs.readFileSync(path.join(home, 'deploy-history.jsonl'), 'utf8'), /"status":"canceled"/)
    assert.equal(fs.existsSync(path.join(home, '.deploy.lock')), false)
    count++
    return
  }
  if (interrupted) {
    // 手动回滚命令在切换途中被中断：恢复回滚前的版本；不按「还没切换」直接退出，也不删除目标版本目录
    assert.equal(result.status, 1, detail)
    assert.equal(pointer, 'stable', detail)
    assert.match(trace, mode === 'script' ? /stable-stop[\s\S]*target-start[\s\S]*target-stop[\s\S]*stable-start/ : /stable-down[\s\S]*target-up[\s\S]*target-down[\s\S]*stable-up/, detail)
    assert.match(result.stdout, /已自动回滚到 stable/, detail)
    assert.doesNotMatch(result.stdout, /__DEPLOY_CANCEL__|__DEPLOY_OK__|已删除未启用的版本目录/, detail)
    assert.equal(fs.existsSync(path.join(home, 'releases/target', 'start.sh')), true, `回滚的目标版本目录不得删除：${detail}`)
    assert.equal(fs.existsSync(path.join(home, '.deploy.lock')), false)
    count++
    return
  }
  assert.equal(result.status, 1, detail)
  if (failure === 'signal-off') {
    assert.equal(pointer, 'target')
    assert.equal(trace, '')
    assert.match(result.stdout, /自动回滚未启用/)
  } else {
    assert.equal(pointer, 'stable', `${name}\n${result.stdout}\n${result.stderr}\n${trace}`)
    assert.match(trace, mode === 'script' ? /target-stop[\s\S]*stable-start/ : /target-down[\s\S]*stable-up/)
    assert.match(result.stdout, restored ? /已自动回滚到 stable/ : /恢复.*失败/)
    if (!restored) assert.doesNotMatch(result.stdout, /已自动回滚到/)
    if (mode === 'script') assert.doesNotMatch(trace, /target-down|stable-up/)
  }
  assert.doesNotMatch(result.stdout, /__DEPLOY_OK__/)
  assert.equal(fs.existsSync(path.join(home, '.deploy.lock')), false)
  count++
}
try {
  for (const mode of ['script', 'docker']) {
    check(mode + '-start', mode, 'start')
    check(mode + '-health', mode, 'health')
    check(mode + '-signal', mode, 'signal')
    check(mode + '-signal-early', mode, 'signal-early')
    check(mode + '-rollback-interrupted', mode, 'rollback-signal')
    check(mode + '-restore-failed', mode, 'health', false)
  }
  check('script-before-pointer', 'script', 'signal-before-pointer')
  check('script-no-auto', 'script', 'signal-off')
  console.log(`通过：${count} 组中断、切换前停止、手动回滚被中断、启动失败、健康失败和恢复失败真实 Bash 检查`)
} finally {
  if (path.dirname(root) === path.resolve(os.tmpdir()) && path.basename(root).startsWith('deploy-recovery-')) fs.rmSync(root, { recursive: true, force: true })
}
