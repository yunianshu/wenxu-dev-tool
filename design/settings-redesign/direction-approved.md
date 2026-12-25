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

## 后续待办（用户选定保留其一后执行）
- 用户指定保留哪一套后，删除未选中的两套主题组件与顶栏版式切换器，清理本文件追加最终选定原话，并做一次精简版式下的自适应与对比度复查。
