# 企业会话 Token 与积分归属

> 通用规则与 Review 清单见[跨端协议兼容](../protocol-compatibility.md)。

Desktop 的企业 Pi 推理给同一企业服务器上的模型请求附上 `X-MAI-Session-ID`。
它与 `PUT /api/v1/sessions/{id}` 和 `POST /api/v1/sessions/{id}/turns` 使用同一会话 ID。
模型请求可以先到，服务端先验证归属或创建占位会话，再进入原有计费链路。
`X-MAI-Session-Attribution: optional` 允许服务端在记录已清除、归属其他用户或占位达到限额时
继续模型调用和本人的正常结算。此时流水不关联任何会话。内部归属请求头不会转发到模型上游。
先升级后端，再更新 Desktop，确保上述降级路径可用。旧 Desktop 省略这些头时沿用原来的计费路径。

轮次完成时，Desktop 在已有 `usage` 字段中报告 Pi 已提供的输入、输出和缓存 Token。
输入总量已包含缓存读取与写入。会话历史读取轮次用量和关联的已结算交易，服务端负责计算积分。
不增加 HTTP 请求或重试次数。历史流水缺少会话 ID 时无法可靠按会话补记，可在计费明细中查看。

回归入口见 Desktop 的 `albertTaskReporter.test.ts` 和企业后端的
`internal/proxy/proxy_test.go`、`internal/app/billing_test.go`。
