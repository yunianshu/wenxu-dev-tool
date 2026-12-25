# 事实核实（product-facts）

- 产品：Personnel PLM 桌面应用（`package.json` name `dev-project-manager`，`src-tauri/tauri.conf.json` productName `Personnel PLM`），当前源码版本 **1.4.197**（`package.json`、`src-tauri/tauri.conf.json` 一致）。桌面窗口最小宽 1080px、最小高 700px（`tauri.conf.json`），外壳无边框。
- 设置页全部字段、选项、默认值、就绪条件、保存与测试行为均直接核对自源码：
  - `src/views/SettingsView.vue`、`src/App.vue`（设置跳转入口映射在第 217–238 行）
  - `src/composables/useConfigSave.js`（`saveConfig` 整份保存并写回当前 AI profile；`activeProfileId` 存在时 `name` 必填，否则报「请填写配置名称」）
  - `src/composables/useAiSettings.js`（6 个 `AI_PRESETS`、profiles 无删除接口、切方案/新增方案前先 `saveConfig`、`model` 可输入任意值、测试连接直接用当前未保存表单值，成功展示 `连接成功：${reply}`；`electron/ai-service.js` 测试 prompt 为「你好，请只回复两个字：成功」，返回 `reply`）
  - `src/composables/useFillAccountTest.js`（汉印/禅道测试直接用当前输入，密码留空用已存密码；清除密码二次确认后走 `clearPwd`）
  - `src/composables/useActivitySources.js`（根目录增删即保存并触发流式扫描，仓库操作是「转换为项目 / 已转换」，无单仓库删除；排除目录 12 项）
  - `src/composables/useIdentities.js`（身份增删/读取本机 Git 即调 `saveConfig`）
  - `src/utils/setup-status.js`（`buildSetupStatus` 定义 3 个必需项 Git 目录/本人身份/项目 与 2 个可选功能项填报账号/AI 服务的真实就绪与告警条件；`shouldAutoOpenWizard` 判据）
  - `src/components/SetupWizardDialog.vue`（STEPS 第 2 步 `id:'git'` 标题「设置 Git 目录与身份」，代码本身将目录与身份视为同一任务步）
  - `src/components/TerminalFontSettings.vue` 与 `src/utils/ui-prefs.js`（12 个预设字体 + 自定义单字体名校验；字号 11–22 默认 13；主题值为 `light` 浅色 / `dark` 黑色；关闭行为 `ask` 每次询问 / `minimize` 最小化到托盘 / `quit` 直接退出）
  - `electron/store.js`（主进程默认：禅道地址 `http://10.11.34.2`、汉印地址 `http://10.10.21.2:5293`、公司 `1=厦门汉印` `2=江西外协`、AI 默认网关 `http://ai.sysapp.prttech.com:18080/v1`、12 项默认排除目录、工时默认 `08:30` / `12:00` / `13:00`）
  - `electron/fill-hours.js`（工时公式：`workMinutes` 扣与午休重叠分钟数，`windowHours` 按 `Math.floor(minutes/30)/2` 向下取整到 0.5h；终点留空取当前时刻 `resolveEndTime`）
- 外部参照存在性与实截核实（2026-12-26 亲眼看图）：
  - VS Code Web（`https://vscode.dev/`）实时打开设置界面截得 `refs/vscode-web-settings.png`（1440×900，页面标题「欢迎 - 工作区 - Visual Studio Code」，中文界面）。`code.visualstudio.org` 文档站访问报 `ERR_CONNECTION_CLOSED`，未采用。
  - Wikipedia 词条 `Settings (Windows)` 内 Windows 11 设置截图 `refs/win-settings.png`（原图 330×247）与词条 `System Settings` 内 macOS System Settings 截图 `refs/mac-system-settings.png`（305×262），均已下载并打开看过。Apple 支持手册页面两次打开分别落到电池说明页与手册首页（无设置窗口图）、Obsidian 帮助旧链接 404 后重定向页无图，均不作参照。
