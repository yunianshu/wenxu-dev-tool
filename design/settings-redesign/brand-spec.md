# 品牌与资产说明（brand-spec）

- 产品名：Personnel PLM（来自 `src-tauri/tauri.conf.json`）。
- 官方 logo 资产：`build/icon-source.png`（1254×1254，已用 PIL 打开核验），已生成 256×256 PNG base64 内嵌于 `src/components/settings/appIconData.js`，三版均在版本信息处展示，无裂图、无外部请求。
- 配色与字体边界：用户本次明确指令「不要借鉴现有项目的设计」「不要参照已经生成」。因此**有意不沿用**当前设置页的 `#0e7a6d` 品牌绿、Element 卡片/彩色 tag 皮肤与现有布局令牌，也不沿用上一轮三版原型的配色。三版的色彩与字体各自从功能属性重新推导（见 `directions.md` 方向卡「不借的、自己长的」一栏），版本与向导入口保留真实产品标识。
