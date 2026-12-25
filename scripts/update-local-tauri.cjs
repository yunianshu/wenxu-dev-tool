/**
 * 一键打包并安装到本机（Tauri 通道）：`npm run update:local`
 *
 *   1. 补齐 cargo 的 PATH（本机实测 cargo 不在默认 PATH，直接跑 tauri build 会报
 *      `cargo metadata ... program not found`）；开启更新产物签名后，自动注入 ~/.tauri 下的本机私钥与密码
 *   2. npm run build:win —— tauri build --bundles nsis（含 updater 签名 .sig）
 *   3. scripts/install-local-tauri.cjs —— 关闭应用、静默安装 /S、校验版本、清理旧包、启动
 *
 * 只想重装已有安装包时直接用 `npm run install:local`。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const ROOT = path.resolve(__dirname, '..')
const env = { ...process.env }
// Windows 上环境变量名不区分大小写，但展开为普通对象后 Path 与 PATH 是不同的键。
// 沿用原键名，避免把原有 Node/npm 目录覆盖掉。
const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH'

// rustup 默认装在 ~/.cargo/bin，但常不在 PATH 里
const cargoBin = path.join(os.homedir(), '.cargo', 'bin')
const cargoExe = path.join(cargoBin, process.platform === 'win32' ? 'cargo.exe' : 'cargo')
if (fs.existsSync(cargoExe)) {
  const parts = String(env[pathKey] || '').split(path.delimiter)
  if (!parts.some((p) => p.replace(/[\\/]+$/, '').toLowerCase() === cargoBin.toLowerCase())) {
    env[pathKey] = `${cargoBin}${path.delimiter}${env[pathKey] || ''}`
    console.log(`[update-local] 已把 ${cargoBin} 加入 PATH`)
  }
} else {
  // cargo 正常执行时 status 为 0，用 !status 判断会把「可用」判成「找不到」
  const probe = spawnSync('cargo', ['--version'], { env, shell: process.platform === 'win32' })
  if (probe.error || probe.status !== 0) {
    console.error('[update-local] 失败: 找不到 cargo（Rust 工具链），请先安装 rustup')
    process.exit(1)
  }
}

// createUpdaterArtifacts 开启后打包需私钥与密码签名；bundler 只读 TAURI_SIGNING_PRIVATE_KEY 内容
// 本地缺密码时若未设 CI 会触发交互输入挂起，统一设 CI=true 让缺失配置直接报错
env.CI = env.CI || 'true'
const tauriKeyDir = path.join(os.homedir(), '.tauri')
const defaultKeyFile = path.join(tauriKeyDir, 'personnel-plm-updater.key')
const defaultPwdFile = path.join(tauriKeyDir, 'personnel-plm-updater.password')
if (!env.TAURI_SIGNING_PRIVATE_KEY && fs.existsSync(defaultKeyFile)) {
  env.TAURI_SIGNING_PRIVATE_KEY = fs.readFileSync(defaultKeyFile, 'utf8').trim()
  console.log(`[update-local] 已从 ${defaultKeyFile} 注入本地更新签名私钥`)
}
if (!env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD && fs.existsSync(defaultPwdFile)) {
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = fs.readFileSync(defaultPwdFile, 'utf8').trim()
}

/** npm 在 Windows 上是 npm.cmd，必须经 shell；命令固定在本脚本内，不拼接外部输入 */
function runNpm(label, script) {
  console.log(`[update-local] ${label}`)
  const r = spawnSync(`npm run ${script}`, { stdio: 'inherit', cwd: ROOT, env, shell: true })
  if (r.error) { console.error(`[update-local] 失败: ${r.error.message}`); process.exit(1) }
  if (r.status !== 0) { console.error(`[update-local] 失败: ${label}（退出码 ${r.status}）`); process.exit(r.status || 1) }
}

/** 直接调 node 可执行文件：路径含空格（C:\Program Files\nodejs\node.exe），绝不能经 shell */
function runNode(label, scriptPath) {
  console.log(`[update-local] ${label}`)
  const r = spawnSync(process.execPath, [scriptPath], { stdio: 'inherit', cwd: ROOT, env })
  if (r.error) { console.error(`[update-local] 失败: ${r.error.message}`); process.exit(1) }
  if (r.status !== 0) { console.error(`[update-local] 失败: ${label}（退出码 ${r.status}）`); process.exit(r.status || 1) }
}

runNpm('打包：tauri build --bundles nsis …', 'build:win')
runNode('安装到本机 …', path.join(__dirname, 'install-local-tauri.cjs'))
