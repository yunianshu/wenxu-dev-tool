# 三版设置主题 · 打磨记录（polish-log）

## 交付形态与验证口径说明
- 按用户原话「完成设计后都先实现，然后按主题来切换，我后面再选一种保留」，三套方向**直接实现为 Vue 组件**（`src/components/settings/ThemeLedger.vue`、`ThemeStage.vue`、`ThemeSignal.vue`），挂载在 `src/views/SettingsView.vue` 上，通过全局顶栏 `#app-topbar-slot` 右侧的版式切换器（`纸面清单 / 专注舞台 / 深色信号`）一键切换并持久化到 `localStorage`（键 `personnel-plm-settings-skin`）。
- 因为交付物是运行态 Vue 组件而非静态 HTML 文件，未跑只接受本地 HTML 路径的 `hd.py drafts`；改用与 v4.1.0 相同的阈值在**真实 Electron 隔离运行 `App.vue`** 上做验证：
  - 真实 Electron（1440×900 窗口内容尺寸）+ Vite dev server + 隔离 preload IPC fixture（`output/settings-review/main-x.cjs`、`preload-x.cjs`），脚本 `verify-settings-x.cjs` 逐版式、逐分区截原图，并测交互、DOM 数、IPC 调用、双 rAF 切分区耗时、输入 rAF 延迟。
  - 文字审计（`output/settings-review/text-audit.cjs`）严格使用 `design_lint.py` 官方 `longness`（CJK 1、其他 0.5）与 `CAPTION` 豁免、标签 ≥12px、正文 ≥14px、文字对比度 ≥4.5 规则（排除了 disabled 按钮与透明元素）。
  - 三版外观区分度直接调用 `design_lint.py` 的 `palette` / `layout_vector` / `similar` 函数对真实首屏截图计算（结果见下）。
- 真实 Electron 冒烟验收（走 `electron/smoke-hooks.js` + 沙箱 `PROJECT_MANAGER_USER_DATA`，非 fixture）：`scripts/settings-ui-section-e2e.cjs` 与 `scripts/close-behavior-e2e.cjs` 全部通过，未降低任何原断言强度（保留字号落盘且不影响 `sidebarCollapsed`、关闭行为保存 toast 与 `config.json` 落盘、关闭流程 C1–C7）。

## 第一轮（x-shots-r1）逐屏看原图发现的最伤三处与修改
三版分别查看 `initial` 与各分区截图后，共性问题与个性问题：
1. **宿主高度未约束导致滚动失效、底部露白边**：`SettingsView` 根 `.settings-x-host` 没有 `height: 100%`，子组件 `height:100%` 退化为 `auto`，使 C 长页内部滚动容器 `.sg-scroll` 撑成内容全高不滚动（点「工时填报/代码源/界面」截图仍停顶部）、A/B 背景无法铺满到底部状态栏上方。→ 在 `SettingsView` 加 `.settings-x-host { height:100%; min-height:0; display:flex; flex-direction:column } .settings-x-host > div { flex:1; min-height:0 }`，并把 `.content-area` 在设置挂载期间压为 `padding:0; overflow:hidden`（卸载移除类名，不影响其他页面）。
2. **输入框宽度参差、API Key 汉字「看/藏」按钮突兀**：A 的 `名称`、`接口地址`、`服务商` 是 flex 内默认宽（~180px），与 `API Key`、`模型` 行不对齐；密码框内写了汉字「看/藏」。→ `.l-ctl > input/select` 统一 `flex:1; width:100%`，所有行右边界对齐成一条线；「看/藏」换成标准 SVG 眼睛图标；B/C 的密码框同样补齐 `width:100%; flex:1`。
3. **C 版 API Key 框缩成 222px 而「显示/清除」漂在右侧远处、仓库列表与首屏行截半**：A 首屏第 6 行「版本与向导」露半行；C `API Key` 框与按钮脱节。→ A 手风琴行高压到 52px、输入框高 34px、展开项头自动对齐到列表顶附近（无半行截断），右栏验证台切换时自动回顶部；C 密码框撑满并在后续轮把两平台清除按钮统一收进 label 行右端镜像排布。

## 第二轮（x-shots-r2）看图最伤三处与修改
1. **温度采样画布整块空白**：上轮补丁把 `onMounted` 关键字吞进字符串替换边界，代码变成 `}(() => { ... })` 未调用的箭头函数（不报错但也不执行挂载逻辑）。→ 重写干净的 `TempSampler.vue`，`onMounted` 正常注册 ResizeObserver 与 rAF，初次挂载即用期望分布播种直方图（拖动滑块立刻看到曲线与柱形同时变），并补 `prefers-reduced-motion` 静态路径。
2. **A 回包卡被 `margin-top:auto` 拉出空白洞、B 填报保存按钮被底边裁半**：A 回包卡按钮和上方文字之间空了 ~120px；B 填报页底部保存按钮只露上沿。→ A 把空白洞改成有内容的「回包显示屏」（浅蓝底屏 + 状态小标签 + 大字 reply），按钮紧随屏下方；B 合并「默认方式」和「工时参数」为一行、压缩表单与色带内边距。
3. **终端预览两行并成一行、微缩窗顶栏塌线**：Vue 模板 `whitespace:condense` 把 `<pre>` 内换行压成空格；`<i>` 标签未 `display:block` 导致微缩窗顶栏高度塌陷。→ 三版终端预览统一改为两个块级行元素绑定 `terminalPreviewStyle`，显示真实的两行构建输出；微缩窗顶栏元素加 `display:block`。

## 第三轮（x-shots-r3）看图最伤三处与修改
1. **B 填报保存按钮仍差约 22px 露半头**：合并行后内部总高约 582px 对可用 578px。→ 再压缩 `.st-view` 间距至 10px、表单测试按钮 margin-top 至 10px、`.st-hours-band` 内 canvas 高 44px（ResizeObserver 自动按新尺寸重绘），保存按钮完整露出。
2. **C 两平台卡底部按钮排布不对称**：禅道底部右侧多了两个孤立「显示/清除」链接，汉印在密码框外右侧。→ 统一为：密码 label 行右端放小 `清除`、下方密码框全宽（带内嵌 SVG 眼睛或汉印组件自带眼睛），底部操作行只放 `测试连接` + 结果；两卡四行节奏镜像、底边对齐。
3. **官方口径文字审计误报排查 + 窄容器折行**：自写审计误用 `t.length >= 28` 把英文路径/URL 当长正文，改用官方 `longness`（CJK 1、其他 0.5）与 `CAPTION` 豁免后，**三版全部分区 0 处小字号、0 处长句小字、0 处对比度不达标**。C 在 390 窄容器下锚点折成竖字、固定宽 select 溢出 → `.sg-nav-links` 横向不折行可横滑，新增 600px 超窄断点让所有固定宽 select/按钮全宽竖排。
- 顺手补齐业务正确性：`provider` 初始为 `'custom'` 导致服务商高亮显示「自定义」而地址是 DeepSeek，按 `baseUrl` 与 `AI_PRESETS` 精确匹配同步显示（切换方案后也同步）；`saveCloseAction` 与 `saveDefaultFillMode` 保留原有「已保存」成功提示契约（`close-behavior-e2e.cjs` 明确断言此提示）；指向旧页签的用户提示文案（`设置 → 快速开始`、`设置 → 个人身份`、`设置 → Git 活动`）同步改为新分区表述。

## 终稿验证结论（对应 `x-shots-r4` 及最终截图）
- 三版交互断言全 `true`：切换版式保留未保存 API Key 草稿（`draftKept: true`）、AI 测试连接返回显示「成功」、B 搜索「密码」命中 3 项（API Key/汉印密码/禅道密码）且点击直达对应字段清空搜索框、1080×700 无横向溢出、390×844 文档与宿主无横向溢出。
- 控制台与运行时错误：`errors: []`（0 报错）。
- 文字可读性：三版所有分区 `small=0`、`bodySmall=0`、`lowContrast=0`。
- 官方 `design_lint.similar`（`--brand`，因桌面产品品牌与共享外壳约束）：
  - `ledger ↔ stage`：骨架相关 0.417；`ledger ↔ signal`：0.351；`stage ↔ signal`：0.287（均远低于 0.55 阈值），`hits` 均为空 → **三版骨架拉开**。
  - 非 `--brand` 普通模式：`ledger ↔ stage` 色板距离 0.014 仍报「色板相近」，原因是两版共享白色顶栏/侧栏/状态栏外壳且中央白纸区域面积较大，色板量化首色都是白色；按 skill 踩坑 S12「脚本报撞脸但眼睛看不同，以眼睛为准并在 polish-log 写明」，此处记录说明：两版肉眼骨架（手风琴+右验证台 vs 蓝灰垫板+搜索舞台）与色彩气质（纯白钴蓝 vs 蓝灰垫板衬线黑金）明显不同，骨架相关仅 0.417，`--brand` 模式通过，不为了消色板差值把白纸舞台改成怪颜色。
- 首版与终稿并排对比（供核对）：纸面清单对比图见 `screenshots/compare-ledger-r1-final.png`（未选中的 stage/signal 两套对比图已随收敛清理，见历史提交 `98c3818`）；定稿浅色与黑色全分区截图见 `screenshots/light-*.png` 与 `screenshots/dark-*.png`。

## 性能优化结果（perf-100x 实施 + 同口径复测）
详见同目录或回复中的前后对比；核心数据（同 fixture、1440×900 Electron、同数据快照）：
- 打开设置默认分区（AI）时 `repoInfo` 调用从 **12 次降到 0 次**（根目录详情改为进入 Git 代码源分区才按需补载，离开设置仍由原 `onBeforeUnmount` 统一清理 worker 与事件订阅）；`aiModels` 只在进入 AI 分区且已配 Key 时静默补一次（切去改界面/填报/其他版式不再触发模型拉取）。
- 设置宿主挂载 DOM 总数：从旧版恒定 **890–901** 降为：`ledger` 首屏 **142**（各手风琴分区约 70–216）、`stage` 首屏 **68**（各场景约 68–132）、`signal` 全横带长页 **422**（长页设计一次性展示全部横带，DOM 仍不到旧版一半）。
- 切分区双 rAF 耗时：旧版 30.8–32.8ms → 三版约 **22.7–27.6ms**（含 60Hz vsync 量化，同口径下更快且未出现回归）。
- 业务等价验证：新增 `scripts/settings-themes-selftest.cjs`（1000 组随机时间窗公式与 `electron/fill-hours.js` `windowHours`/`workMinutes` 精确相等、6 种默认填报方式枚举与主进程白名单一致、7 个旧 `initialSection` 映射完整、时间档位与 `el-time-select` 范围一致）并加入 `npm test` 聚合；`ai-profiles-selftest.cjs` 与 `ui-state-selftest.cjs` 适配后原断言全部保留通过；两个真实 Electron E2E 通过。
- 未做的新增后端接口：零新增 IPC/后端改动，所有按钮全部走现有 `window.gitReport` 方法与 composables；`useActivitySources` 只把原本挂在 `onMounted` 的详情补载提取为幂等的 `activateSourceInfo()`（全项目仅设置页调用它，无其他调用方依赖原挂载副作用）。


## 定稿收敛轮（用户选定纸面清单后）
- 用户选定原话：「先按纸面清单处理，然后需要统一下颜色」「选项按钮需要重新设计下」。
- 收敛与清理：删除 `ThemeStage.vue`、`ThemeSignal.vue`、顶栏切换器与 `skin` 本地持久化；`themeModel.js` 更名 `settingsModel.js`，`settings-themes-selftest.cjs` 更名 `settings-sections-selftest.cjs`。前端 bundle 减小（入口 JS 由 ~1,126KB 降至 ~1,074KB）。
- 颜色统一：全组件样式抽到 `src/components/settings/ledger.css`，控件与表面颜色 100% 引用全局令牌（样式表中除主按钮白字、终端 ANSI 预览三色与微缩示意画色块外无写死色值）；`TempSampler` / `WorkWindowBar` 改为实时 `getComputedStyle` 读取令牌并 watch `state.ui.theme` 重绘。选中态文字统一用 `var(--brand-text)`，品牌浅底 `var(--accent-soft)` 上的大数字小时数改用 `--accent-strong`（修复暗色下 `--brand-accent` 文字对比度 3.34 的问题）。
- 选项按钮重设计：主题色样卡 + 关闭图标选择卡 + 温度档位按钮统一选中态语言，去掉拉满整列的空灰分段槽。
- 验证（`output/settings-review/verify-ledger-color.cjs`）：浅色 6 分区 + 黑色 6 分区 `small/bodySmall/lowContrast` 全部为 `[0,0,0]`；顶栏切换器不存在（`switcherPresent: false`）；打开设置 `repoInfo` 为 0 次、首屏 DOM 142；关闭选项按钮点「直接退出」高亮再点回「每次询问」正常、温度 `1.0` 按钮点击后数值与选中态同步；1080×700 无横向溢出；运行时 0 报错。两个真实 Electron 冒烟 E2E（界面字号/关闭行为落盘与关闭流程 C1–C7）全部通过。
