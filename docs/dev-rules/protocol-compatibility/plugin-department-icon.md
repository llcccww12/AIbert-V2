# 部门插件市场图标

私有市场在既有 `currentRelease.icon` 中返回已签名的包内图片地址。全公司授权沿用
`kind=icon`。部门授权使用 `kind=department-icon`，图标签名包含该类型、插件 ID、
图片摘要、MIME 类型和有效期。响应设置 `Cache-Control: private, no-store`。

部门图标通过 `plugin-market:department-icon` 从桌面主进程读取。主进程只向当前账号
登录的同源市场发送凭据，拒绝重定向，并核验图片类型、大小和摘要。服务端在每次读取时
检查插件是否仍上架、签名是否对应当前图标以及账号是否仍在授权范围内。授权复用插件目录
的部门及下级部门成员规则。

可以先部署服务端。旧桌面会在读取部门图标失败后使用默认图标，目录和安装流程仍可使用。
新桌面连接旧服务端时会显示默认图标。协议不增加必填字段，也不涉及设备中转。

后端回归入口为 `TestPluginDepartmentAccess`，覆盖下级部门、跨部门及撤权后的读取。
桌面回归入口为 `download.test.ts` 和 `GhostPluginIcon.test.tsx`，覆盖授权同源请求、
摘要校验及切换账号后的展示。
