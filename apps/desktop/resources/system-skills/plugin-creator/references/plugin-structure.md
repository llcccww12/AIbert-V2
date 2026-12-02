## 1. 目录结构(最小可用)

```
my-ghost/
├── ghost.json    ← 身份卡(必须,zip 根部)
├── main.js       ← 电子脑:后台逻辑入口(声明了 tools/cindy 时必须)
├── assets/
│   └── icon.png  ← 插件图标(用户提供或同意后生成；scaffold 不生成占位图，声明 icon 字段时文件必须存在)
├── locales/      ← 可选:宿主驱动的清单文案翻译(声明 locales 时英文必须存在)
│   ├── en.json
│   ├── zh-CN.json
│   ├── ja.json
│   └── ko.json
├── node/
│   └── worker.cjs ← 可选:随包 Node/stdio MCP 入口(声明 node 时必须,见 §4.12)
├── panel.html    ← 面板界面(声明了 panel.html 时必须)
├── panel.css
├── panel.js
├── main-view.html ← 一级主视图(声明了 mainView.html 时必须,见 §4.20)
└── settings.html ← 自定义设置区(声明了 settingsHtml 时必须,见 §4.8)
```

完整范例见[交互页面示例](examples/interactive-pages/README.md)。宿主插件基座位于仓库的
`apps/desktop/src/main/plugin-runtime/`。插件调用以目标 AIbert 版本和本手册声明的 API 为准。
