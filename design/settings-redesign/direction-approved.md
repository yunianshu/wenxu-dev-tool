# 三方向选择豁免记录（direction-approved）

本次三方向门中「摆出来停下等用户选择」环节，由用户在本会话中明确豁免并要求直接全部实现。

## 用户原话（逐字记录）
1. 「用新版技能重新出三个方向   ，不要借鉴现有项目的设计」
2. 「不要参照已经生成，完全根据代码，功能从用户是否需要的角度来思考设计编排」
3. 「完成设计后都先实现，然后按主题来切换，我后面再选一种保留」

## 豁免范围与执行方式
- 豁免：「先摆 HTML 三方向、结束回合等用户选定后才实现正式代码」。
- 执行：仍按新版 v4.1.0 出六候选、选三个骨架与气质不同的方向写方向卡（`directions.md`），但**三套方向直接实现为应用内可切换的三个设置版式组件**，挂在真实 `SettingsView` 上，共享配置数据与未保存草稿，通过顶栏固定切换器一键切换并记忆选择。
- 最终保留哪一套：等用户在本地安装应用里实际切换体验后指定。届时在本文件追加用户最终选定原话与保留范围（未选中的两套组件与切换器随之清理）。

## 展示的版式与截图路径
- 版式 1（内部 key `ledger` · 纸面清单）：`design/settings-redesign/screenshots/ledger-initial.png`（其余分区截图见本机 `output/settings-review/x-shots-final/`）
- 版式 2（内部 key `stage` · 专注舞台）：`design/settings-redesign/screenshots/stage-initial.png`（其余分区截图见本机 `output/settings-review/x-shots-final/`）
- 版式 3（内部 key `signal` · 深色信号）：`design/settings-redesign/screenshots/signal-initial.png`（其余横带截图见本机 `output/settings-review/x-shots-final/`）
- 三套组件入口：`src/components/settings/ThemeLedger.vue`、`ThemeStage.vue`、`ThemeSignal.vue`；宿主与顶栏切换器：`src/views/SettingsView.vue`。

## 最终选定与收敛结果（用户已定稿）
用户原话（按时间顺序）：
1. 「先按纸面清单处理，然后需要统一下颜色」
2. 「选项按钮需要重新设计下」

处理结果：
- 选定保留 `ledger`（纸面清单）骨架与右侧验证台；`ThemeStage.vue`、`ThemeSignal.vue` 及顶栏三版切换器已删除，`SettingsView.vue` 直接挂载 `ThemeLedger`，localStorage 旧版式键清理。曾展示的三版对比图与另两套首屏图见提交 `98c3818`（本提交移除未选中两套的仓库内图片，保留纸面清单对比与最终浅色/深色实拍图）。
- 颜色统一：全部改为 `desktop-v2.css` 全局令牌（`--surface` / `--brand-bg` / `--surface-subtle` / `--brand-text` / `--ink-soft` / `--text-muted` / `--line` / `--brand-accent` / `--accent-strong` / `--accent-soft` / `--warning` / `--danger`），按钮底色与 hover 与 `.el-button` / `.el-button--primary` 一致；浅色与黑色主题自动跟随，原生 select 的 `color-scheme` 同步切换，canvas 曲线与时间轴实时读取全局令牌颜色。原先独立信号蓝 `#1D4ED8` 及蓝调浅底全部清除。
- 选项按钮重新设计：主题改为「微缩色样缩略 + 名称 + 选中勾」卡片（`.l-tpick`）；关闭窗口改为「几何小图标 + 文字」选项按钮（`.l-choice-btn`）；温度档位沿用同套选中态语言。选中态统一 `accent-soft` 浅底 + `accent-strong` 双层描边 + `brand-text` 字重 600，避免拉伸整条灰槽。样式收敛在独立文件 `src/components/settings/ledger.css`。
- 定稿截图路径（fixture 数据，不含真实个人信息）：
  - 浅色全分区：`design/settings-redesign/screenshots/light-{ai,fill,git,identity,ui,about}.png`
  - 黑色全分区：`design/settings-redesign/screenshots/dark-{ai,fill,git,identity,ui,about}.png`
  - 最小窗口 1080：`design/settings-redesign/screenshots/light-1080-{ai,ui}.png`
