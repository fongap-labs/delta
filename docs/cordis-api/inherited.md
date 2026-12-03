<!-- 由 scripts/gen-cordis-catalog.ts 生成，请勿手动修改。
     运行 `pnpm run gen-cordis-catalog` 重新生成。 -->

# Cordis 继承 API

本页简要列出 Harness 范围之外、每个插件都可使用的框架 `ctx` 成员和事件。内容来自固定版本的 vendor 源码（见 [vendor 策略](../../vendor/README.md)），使 Harness 页面集中描述仓库自有接口。Context、Fiber、Registry 和 Service 的详细 API 分别见[上下文](context.md)、[Fiber](fiber.md)、[注册表](registry.md)和[服务](service.md)；事件派发方法见[事件](events.md)。

本页由 `scripts/gen-cordis-catalog.ts` 从源码生成，并由 `doc-sync` 中的 `pnpm run verify-cordis-catalog` 检查新鲜度，请勿手动修改。签名代码块使用 `ts cordis-catalog` 围栏，并在事件或服务方法前保留原始源码 JSDoc。doc-typecheck 会跳过这些不完整的声明片段；签名中的类型名称链接到对应说明页。

## 继承的 `ctx` 成员（Cordis 核心及 loader／hmr／timer）

- `ctx.on / ctx.once` — 注册可释放的事件监听器。 ([`vendor/cordis/src/events.ts:34`](../../vendor/cordis/src/events.ts))
- `ctx.emit / ctx.parallel / ctx.serial / ctx.bail / ctx.waterfall` — 派发事件，支持同步、等待、首个 bail 值及短路链。 ([`vendor/cordis/src/events.ts:34`](../../vendor/cordis/src/events.ts))
- `ctx.plugin / ctx.inject` — 加载插件并声明必需服务。 ([`vendor/cordis/src/registry.ts:164`](../../vendor/cordis/src/registry.ts))
- `ctx.effect` — 注册与 fiber 生命周期绑定、可释放的副作用。 ([`vendor/cordis/src/fiber.ts:9`](../../vendor/cordis/src/fiber.ts))
- `ctx.get / ctx.set / ctx.provide / ctx.accessor / ctx.mixin` — 低层服务存储访问与绑定。 ([`vendor/cordis/src/reflect.ts:7`](../../vendor/cordis/src/reflect.ts))
- `ctx.extend / ctx.isolate / ctx.intercept` — 派生子 context，支持作用域服务、隔离和拦截。 ([`vendor/cordis/src/context.ts:42`](../../vendor/cordis/src/context.ts))
- `ctx[Context.root] / ctx.fiber / ctx.registry / ctx.reflect / ctx.events / ctx.logger` — 访问运行中 context 图的环境句柄。 ([`vendor/cordis/src/context.ts:16`](../../vendor/cordis/src/context.ts))
- `ctx.timer (+ interval / timeout / throttle / debounce)` — 提供可释放的定时器辅助函数。运行时提供 `timer` 键；四个受支持的辅助函数通过 Pick 声明并直接混入 ctx。 ([`vendor/timer/src/index.ts:4`](../../vendor/timer/src/index.ts))
- `ctx.loader` — 启动应用的配置 Loader（仅在 loader 环境中存在）。 ([`vendor/loader/src/index.ts:30`](../../vendor/loader/src/index.ts))

## 继承的事件（Cordis 核心及 loader／hmr／timer）

- `internal/plugin` — 创建了一个插件 fiber。 ([`vendor/cordis/src/events.ts:337`](../../vendor/cordis/src/events.ts))
- `internal/status` — fiber 的生命周期状态发生变化。 ([`vendor/cordis/src/events.ts:339`](../../vendor/cordis/src/events.ts))
- `internal/service` — 匹配隔离作用域中的服务绑定已刷新。 ([`vendor/cordis/src/events.ts:341`](../../vendor/cordis/src/events.ts))
- `internal/update` — Waterfall：应用解析后的配置；省略 next() 会保留当前实例。 ([`vendor/cordis/src/events.ts:348`](../../vendor/cordis/src/events.ts))
- `internal/commit` — 程序化更新时持久化原始配置，除非设置 noSave。 ([`vendor/cordis/src/events.ts:355`](../../vendor/cordis/src/events.ts))
- `internal/config` — Waterfall：注入生效后解析候选配置，但不发布它。 ([`vendor/cordis/src/events.ts:362`](../../vendor/cordis/src/events.ts))
- `internal/get` — Waterfall：正在从存储中读取服务。 ([`vendor/cordis/src/events.ts:364`](../../vendor/cordis/src/events.ts))
- `internal/set` — Waterfall：正在向存储中写入服务。 ([`vendor/cordis/src/events.ts:366`](../../vendor/cordis/src/events.ts))
- `internal/listener` — 注册了一个监听器。 ([`vendor/cordis/src/events.ts:368`](../../vendor/cordis/src/events.ts))
- `internal/dispatch` — 正在向监听器派发事件。 ([`vendor/cordis/src/events.ts:370`](../../vendor/cordis/src/events.ts))
- `exit` — 进程正在响应信号退出。 ([`vendor/loader/src/index.ts:25`](../../vendor/loader/src/index.ts))
- `loader/config-update` — Loader 配置树已变化。 ([`vendor/loader/src/index.ts:26`](../../vendor/loader/src/index.ts))
- `loader/entry-init` — 正在初始化一项配置条目。 ([`vendor/loader/src/index.ts:27`](../../vendor/loader/src/index.ts))
- `loader/partial-dispose` — 重新加载时正在部分释放一个条目。 ([`vendor/loader/src/index.ts:28`](../../vendor/loader/src/index.ts))
- `loader/patch-context` — 重新加载时正在修补一个 context。 ([`vendor/loader/src/index.ts:41`](../../vendor/loader/src/index.ts))
- `loader/volatile-update` — 易变配置值已提交到运行中的 fiber，未重新挂载；事件仅派发给所属 fiber。 ([`vendor/loader/src/index.ts:34`](../../vendor/loader/src/index.ts))
