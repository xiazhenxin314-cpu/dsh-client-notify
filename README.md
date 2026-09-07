# dsh-client-notify

DSH web 客户端插件「会话提醒」（`@xiaoxia/dsh-client-notify`）：

- (a) 模型完成回复时弹桌面通知（浏览器 Web Notification API → Windows 通知中心；
  页面前台时降级为页内轻提示）；
- (b) 用户发送消息时弹「已发送」桌面回执；
- (c) 当前会话模型工作中时，右上角出现等待态徽标（转圈/呼吸，尊重
  `prefers-reduced-motion`）。

形态：`dsh.client` 浏览器插件 + bundle 挂载声明（样板
`dsh-client-ui-workspace-bounce`）；host 半为空骨架。挂载四要素与验证命令见
[插件说明.md](./插件说明.md)，设计文档（信号源实证 / 授权降级策略 / 假设清单）见
[docs/20260906-notify-design.md](./docs/20260906-notify-design.md)。

```sh
pnpm install --offline
pnpm typecheck && pnpm test && pnpm build && pnpm check:client
```

License: MIT
