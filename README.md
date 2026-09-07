# dsh-client-notify

DSH web 客户端插件「会话提醒」（`@xiaoxia/dsh-client-notify`）：

- 任意非子代理会话完成时始终弹桌面通知：「深度求索完成」+ 会话标题 + response 摘要；
- 会话进入提问、审批、计划确认等待交互阻塞时弹桌面通知：「深度求索需要你的操作」；
- 保留标签页 favicon 位置；idle 使用默认 DSH logo，其他状态只叠加前景色点（工作蓝、阻塞琥珀、结束绿）；
- 无发送回执、无页内 toast、无页面右上角浮层；通知权限被拒时静默。

形态：`dsh.client` 浏览器插件 + bundle 挂载声明（样板
`dsh-client-ui-workspace-bounce`）；host 半为空骨架。挂载四要素与验证命令见
[插件说明.md](./插件说明.md)，纠偏方案与 ADR 见
[docs/20260907-notify-redesign.md](./docs/20260907-notify-redesign.md) 和
[docs/adr/0001-favicon-state-indicator.md](./docs/adr/0001-favicon-state-indicator.md)。

```sh
pnpm install --offline
pnpm typecheck && pnpm test && pnpm build && pnpm check:client
```

License: MIT
