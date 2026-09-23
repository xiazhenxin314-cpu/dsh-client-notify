# ALPHA_5.1 · dsh-client-notify 对齐 DSH 0.1.7-rc.1 任务书

> 冻结于 2026-09-24，总控书写。仓史最新任务书号 ALPHA_5，本轮 5.1。执行者只按本书行事。

## 一句话目标

把本插件（完成/待操作桌面通知 + 四态 favicon，全结构化读取）的类型与依赖面从死别名迁到 rc.1 真身包，typecheck/build/test 全绿，运行语义零变化。

## 背景（总控已在官方 checkout `dsh-v0.1.7-rc.1` 双树取证）

- **运行时信号全部存活**，本仓无需逻辑改动：`ctx.sessions.list`（ids/byId）、行级 `running/origin/displayTitle/retainedBy.mainView`（mainView 推导 current 的 ALPHA_5 C13 方案在 rc.1 依然成立，官方 ui-agent-preset 同款用法）、`ctx.uiSession.sessionStatus` 统一状态表（`pendingInteraction` 投影方案不变）、`ctx.sessions.binding(id).eventSource`（service.ts:103/592 在册）。
- **唯一死点**：`import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'`（src/client/index.ts:15，type-only）——死别名包。迁移 = cordis `Context` + 增强 `import type {}` 三连：`@deepseek-ai/dsh-api-session-controller/client`（`ctx.sessions`）、`@deepseek-ai/dsh-client-ui-session/client`（`ctx.uiSession`），与既有官方模式一致。
- state-machine.ts / favicon.ts / notify.ts 为结构化纯模块，零改动。

## 边界

R1 只改 `package.json`（version 0.1.1→0.2.0、devDeps、peers、`dsh.client.inject`）与 `src/client/index.ts` 的类型导入行、lockfile/workspace.yaml、`插件说明.md`、任务书回填；R2 mere coding；R3 不 commit/不重启/不碰 lab；R4 安装按 dsh-build-deps（测速→npmjs 兜底→minimumReleaseAgeExclude）。

## 原子 TODO

- [x] T1 依赖：devDeps 删 `@deepseek-ai/dsh-client-runtime`；新增 `@deepseek-ai/cordis` `4.0.4`、`@deepseek-ai/dsh-api-session-controller` `0.1.7-rc.1`、`@deepseek-ai/dsh-client-ui-session` `0.1.7-rc.1`（增强来源）。peers：删 `@deepseek-ai/dsh-client-runtime`，追加 `@deepseek-ai/dsh-api-session-controller: "*"`。`dsh.client.inject` → `["@deepseek-ai/dsh-api-session-controller", "@deepseek-ai/dsh-client-ui-session"]`（删死的 runtime id）。version→`0.2.0`。
- [x] T2 `src/client/index.ts`：`ClientContext` → cordis `Context`（`apply(ctx: Context)`）+ 两条增强 `import type {}`（注释风格随既有）。
- [x] T3 门禁：`pnpm typecheck`、`pnpm test`、`pnpm build` 全 exit 0；src 无 `dsh-client-runtime` 残留；`lib/client.js` bare require 仅 seed 词。
- [x] T4 `插件说明.md`：版本与仓路径（`02-client功能增强/dsh-client-notify`）订正。
- [x] T5 回填任务书。

## 执行记录（执行子代理，2026-09-24，WSL）

- 安装按 dsh-build-deps：三源测速 npmmirror 200/0.19s 通（腾讯镜像 FAIL、npmjs 1.0s），走 npmmirror；三目标版本 npmmirror 均在架，全局 dsh 闭包亦有同版本（api-session-controller 0.1.7-rc.1 / ui-session 0.1.7-rc.1 / cordis 4.0.4）。
- **安装门处置**：pnpm 12 supply-chain 年龄策略在 install 时自动把整个 `0.1.7-rc.1` 闭包写入 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude`（含两个 rc.1 直依赖；cordis 4.0.4 够老未被拦）——即任务书预案的 exclude 通路；另手工删去随 T1 死掉的 `@deepseek-ai/dsh-client-runtime@0.1.0-rc.7` exclude 行。无网络空转。
- 本仓原 checkout 无 `lib/`、无 `node_modules/`（干净态），全量 `pnpm install` 一次通过（1.4s），lockfile 中 rc.7 闭包整体消失（`grep rc\.7` = 0）。
- 门禁实测：`pnpm typecheck` exit 0；`pnpm test` exit 0（2 文件 32 用例全过）；`pnpm build` exit 0；仓自闸 `pnpm check:client` OK。
- 残留检查：`dsh-client-runtime` 在 src/tests/tools/package.json/lockfile 全零命中；`lib/client.js` **零 bare require**（严于「仅 seed 词」）；`lib/index.js` 纯 named 导出。
- A3 diff 审查：src 仅 `src/client/index.ts` 变更（类型导入块 + 3 处签名类型名），state-machine.ts / favicon.ts / notify.ts 零改动；类型 import 构建期擦除，产物 21.94 kB，运行语义零变化。

## 验收矩阵（结论只许 PASS / FAIL / NOT VERIFIED）

| # | 项 | 判据 | 结论 |
|---|---|---|---|
| A1 | 依赖 | 无死别名；inject 两真实 id；version=0.2.0 | PASS（diff+grep 实证） |
| A2 | 门禁 | typecheck/test/build 全 exit 0 | PASS（0/0/0，32 用例全过） |
| A3 | 语义 | 状态机/通知/favicon 逻辑零改动（diff 审查） | PASS（src 仅 index.ts 类型行） |
| A4 | 实机 | lab 挂载 + 页面无错 + favicon 状态目视（**总控**，执行者标 NOT VERIFIED） | NOT VERIFIED |


### A4 实机验证记录（2026-09-24，总控）

- **场**：隔离 lab `~/.dsh-rc1-lab`（bundles 追加本插件，dump-config 行唯一），rc.1、端口 3090；boot 全树 apply 通过。
- **装载证**：页面 `window.__DSH_BOOT__` 图含 `dsh-client-notify` 条目，页面渲染无错。
- **favicon/通知激励 = NOT VERIFIED**：需真实会话运行/完成/待操作边沿，lab 无 LLM；状态机 32/32 单测覆盖，实机激励留正式挂载窗口。
- **收尾**：lab 进程已停。