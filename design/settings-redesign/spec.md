# 设置三版共用规格（spec）——只写内容与用户任务，不写外观

# 定稿状态说明
> 本文件为探索三版时共用的功能与代码契约规格，字段与行为约束继续有效。最终已按用户选择只保留 **纸面清单（`ThemeLedger`）** 单套骨架并删除另两套与切换器；颜色与控件统一使用全站 CSS 令牌（浅色/黑色主题跟随），选项按钮样式以 `src/components/settings/ledger.css` 与 `direction-approved.md` 最终收敛记录为准。文中「顶栏版式切换器」描述已废弃。

## 这次是什么、给谁、在什么场景看
- 给 Personnel PLM 桌面软件的日常使用者做「设置」界面重排。
- 三版**不是 HTML 静态稿**，而是直接实现在 Vue 应用里的三套完整设置界面，共享同一份配置与未保存草稿，用户通过顶栏的版式切换按钮在真实应用里切换比较，最后指定保留一套。
- 用户明确要求（优先级高于 skill 默认取品牌色/沿用现有 design system 的规则）：
  - 「不要参照已经生成」「不要借鉴现有项目的设计」：不看 `design/settings-simplify/`，不套现有 SettingsView 的页签、卡片、彩色横幅、左侧分区栏与品牌绿令牌，也不复用上一轮三版的骨架。
  - 「完全根据代码，功能从用户是否需要的角度来思考设计编排」「不要说明性文字，能简化的就简化」。
- 输出位置与尺寸：Vue 组件在 `.content-area` 内全宽渲染（可用高度 = 窗口高 − 全局标题栏 − 顶栏 64px − 状态栏，1440×900 窗口下约 744px；最小窗口 1080×700 下约 544px）。设计须同时适应 1080×700 不拥挤，窄容器（390 宽测试）纵向重排不横向溢出。各分区超出高度在内部滚动区滚动，不把横向滚动条甩给用户。

## 用户来设置的真实场景（全部来自代码入口）
1. 侧栏「设置」点进来（`App.vue` 传 `'guide'` → 新版映射到默认分区 AI）：想改某项配置或确认状态，不想读 491 字 FAQ。首次串起配置的向导由现有 `SetupWizardDialog` 承担，工作台空态已有 `SetupChecklist`，设置里不再复制一份说明书清单，只保留一个轻量的「打开配置向导」入口。
2. 一键填报页顶部「请先配置汉印工时账号 / 请先配置禅道账号」点「去设置」（`FillReportView.vue` → `fill-settings`）：用户只想把报错的那个平台填好、测通、存好。设计编排：默认填报方式、汉印、禅道、工时参数分区组织；未配置/需重输密码的平台一眼可辨；测试连接用当前表单值（代码支持先测后存），按钮顺序顺应「填 → 测 → 存」。
3. 工作台空态清单逐项跳入（`setup-status.js` targets）：`activity-sources`（Git 目录）、`settings-identity`（本人身份）、`settings-ai`（AI）、`fill-settings`（填报）。外部跳转进来必须精准落到对应分区；身份项跳入时身份区块同步露出并高亮/滚动到位。
4. 配 Git 与身份的目的（按代码）：加代码根目录 → 自动/手动流式扫描 → 从发现仓库里把需要的仓库「转换为项目」（项目名自动取目录名，代码已实现）；排除目录是 12 项默认全勾的扫描过滤项，低频，默认收起。本人身份是为了从提交记录里筛「只看本人」，最快路径是「读取本机 Git 身份」（代码已有 `getIdentity`），手动添加多账号为补充。
5. 配 AI 的目的：给 AI 部署助手等提供模型接口。`profiles` 多方案只能切换与新增（代码无删除方案接口，不发明删除按钮）；服务商 6 预设自动填地址和默认模型；模型支持候选与手动输入；`name` 必填；温度 0–1 默认 0.7；测试返回模型真实回复（测试 prompt 要求只回「成功」）。

## 共用内容清单（字段与枚举 100% 来自代码）
- 顶部公共区（跨三版固定位置）：全局顶栏 Teleport 放「设置」+ **版式切换器（3 个按钮）**，切换器持久化到 `localStorage`（键 `personnel-plm-settings-skin`，默认 `ledger`），切换版式不丢未保存输入（composables 状态在 `SettingsView` 层创建一次共享）。
- 凭据迁移告警：当 `ai.keyNeedsReentry || zentao.pwdNeedsReentry || hanprint.pwdNeedsReentry` 为真，对应分区显示真实重输提示（短句，非说明书）。
- 四个内部导航单元（映射全部旧 `initialSection` 值：`ai`→ai；`fill`→fill；`git`/`identity`→source（identity 附加定位身份）；`ui`/`about`→appearance；`guide`→ai）：
  - **AI 服务**：方案切换（`profiles` + `activeProfileId` + `switchAiProfile`）与新增（`addAiProfile`）；方案名称（必填，空名保存失败提示）；服务商（6 预设 select/按钮组，`applyPreset`）；接口地址 `baseUrl`；API Key（密码显隐、掩码 placeholder、清除密钥 `clearKey`）；模型（原生 input + datalist 实现下拉候选+自由输入 + 「获取模型」按钮受 `canFetchModels` 与 `loadingModels` 控制）；温度（0–1 step 0.1）；测试连接（`canTest` 禁用条件、`testing` 加载、`连接成功：reply` / `连接失败：error`）；保存（`saveConfig`）。
  - **工时填报**：默认填报方式 `defaultFillMode` 6 个真实值（`hanprint`、`hanprint-projects`、`zentao-manual`、`zentao`、`combined-manual`、`combined`，沿用 `saveDefaultFillMode` 局部保存）；汉印账号（`baseUrl`、`clientId` 选 `1`/`2` 对应厦门汉印/江西外协、`account` 工号、密码 `HanprintPasswordInput` 或同等密码框、清除密码 `clearHpPwd`、测试连接 `testHanprint` 结果）；禅道账号（`baseUrl`、`account`、密码 `ztPwdInput`、清除密码 `clearZtPwd`、测试连接 `testZentao` 结果）；工时参数（`workStart` 06:00–21:00、`lunchStart` 11:00–14:00、`lunchEnd` 11:30–14:30，均 30 分钟步进）；统一保存按钮（`saveConfig`）。
  - **代码与身份**：扫描根目录（`roots` 列表可删、输入路径回车或点添加、`browseRoot` 浏览）；重新扫描（`doScan`、`scanning`、`progressText`）；发现仓库列表（`discoveredRepos` 的 `shortName`、`path`、`info.branch`、`info.remote`、`info.lastCommit`、`isRepoAdded` / `convertRepoToProject` / `isRepoConverting`，两种代码内空态与「选择代码目录」按钮）；扫描排除（`EXCLUDE_GROUPS` 3 组 12 项复选，折叠收纳，保存走 `saveConfig`）；本人身份（`identities` 列表删除、`importLocalIdentity` 读取本机、`newIdName`/`newIdEmail` 添加，`addIdentity`/`removeIdentity`）。
  - **界面与版本**：主题 `light` 浅色 / `dark` 黑色（`applyTheme` 及保存失败重试）；终端字体（12 个真实 `FONT_OPTIONS` + 自定义单字体名输入/应用/取消/校验报错 + 字号 11–22 步进与恢复默认 + 固定两行终端文本实时预览）；关闭行为（`ask`/`minimize`/`quit` 三个真实 label，`saveCloseAction`）；版本号（`__APP_VERSION__`）与「打开配置向导」（`emit('open-wizard')`）+ 官方应用图标 `<img>`（`APP_ICON_URI`）。

## 硬约束
- 不写说明段落、不写步骤教程横幅、不用 `el-card` / `el-tag` / `el-alert` / `el-radio-button` 做容器皮肤；主体用原生表单控件保证轻量 DOM（Element 弹窗确认与 ElMessage 错误提示沿用原逻辑）。
- 可见文字 ≥12px；长句（≥28 字）≥14px；正文与标签对比度 ≥4.5:1（错误色、成功色、次要文字都满足）；`<h1>/<h2>` 内不放异色 `<span>`。
- 不堆 01/02/03 编号、不用全大写拉字距小标签、不在按钮尾巴加 `→`、不连用带空格中点 ` · ` 做界面分隔（代码原始下拉选项 label 除外）。
- 交互控件高度桌面 ≥36px（主要点击目标尽量接近 40px）；三个版式切换按钮在顶栏恒定可见。
- 动效尊重 `prefers-reduced-motion`，canvas 动画在组件卸载时取消 `requestAnimationFrame`。
