# UI 与内核边界

当前产品保持一套界面和一个执行内核，桌面只负责窗口、四个受限 IPC 和生命周期装配。

| 所属 | 权威输入与职责 | 可独立验证 |
|---|---|---|
| UI | `apps/web/ui.lock.json` 锁定浏览器组件、入口清单、npm SRI 和逐文件摘要；`ui-patches.json` 管理界面补丁、品牌与桌面展示 | `pnpm run build:ui` 不读取引擎锁、不需要桌面源码或 Electron |
| UI 宿主 | `packages/delta-ui-host` 校验并提供 UI 资产，以独立回环端口转发认证、HTTP 与 WebSocket | 可使用符合契约的独立后端；拒绝外部 Host、Origin、跨站请求和资产篡改 |
| 产品契约 | `packages/delta-core/src/web-contract.mts` 定义 `delta-web-v1`、配置数据、插件 UI 扩展和本地端点 | 内置组件拓扑由 UI 决定，后端新增组件不改变界面装配 |
| DSH 适配器 | `packages/delta-adapter-dsh` 负责进程、原生 RPC/ACP 兼容、启动审计、按访问者投影配置和现有插件扩展 | `pnpm run build:kernel` 不需要 UI、桌面源码或 Electron |
| 桌面装配 | `apps/desktop/resources/app/application-runtime.mts` 选择适配器并连接 UI 与内核 | 通用 `desktop-runtime.mts` 不解析 DSH 输出、不导入执行内核 |

UI 与内核使用不同的回环端口。内核 `/delta/ui/bootstrap` 仅返回经现有权限与配置脱敏机制投影的数据。界面脚本、样式、品牌和内置组件清单来自 UI 制品；内核不再承担内置浏览器资产的交付。会话仍由唯一的 ProductCore 和进程内 ACP 适配器执行。

既有 Typert RPC、WebSocket、文件和终端接口属于 `delta-web-v1` 适配层的兼容表面。更换执行内核时由适配器实现这些表面及产品语义，不能仅替换进程命令或假定任意 ACP 服务都兼容。协议不兼容时拒绝启动；兼容标识留在 UI 依赖与 DSH 适配器内。

用户安装的插件继续使用原生加载器和资源导出检查。内核中的浏览器资源注册器只处理外部安装包，不重新交付内置 UI；插件无法覆盖已锁定的内置组件。未导出的资产返回 404。没有新增插件引擎、权限实现或 Agent Runtime。

## 独立运行

使用仓库锁定的 Node 与 pnpm，先安装根目录开发依赖。下面的 UI 构建无需安装 Electron：

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm run build:kernel
pnpm run build:ui
pnpm run kernel --runtime /absolute/prepared/package --data /absolute/development-data
```

在另一个终端，把内核输出的完整本地入口 URL 传给 UI：

```sh
pnpm run ui --assets .work/ui --kernel 'http://127.0.0.1:PORT/?...'
```

启动 URL 含本地访问凭据，不写入提交、截图文字、公共日志或 PR。UI 制品中的 `host/delta-ui-host/src/main.mjs` 可直接用 Node 启动，不依赖源码目录。Headless 使用 `pnpm --silent run headless`，通过 `DELTA_DSH_ENTRYPOINT` 选择准备好的 `package/lib/bin.js`，不构建 UI 或 Electron。

## 便携包与验收

便携包保留 `App/`、`Data/`、`Other/`，内部职责分开：

- `App/resources/app.asar` 与 CLI 壳只包含桌面宿主、装配入口和派生的共享契约。
- `App/resources/ui` 包含独立 UI、校验清单和 UI 宿主；版本与摘要写入 `Other/VERSION.json`。
- `App/resources/dsh` 保留现有内核路径，产品执行模块位于其 `product/`；内置浏览器产物从内核中裁掉。

`pnpm test` 构建 UI 后执行完整产品回归。设置 `DELTA_DSH_CANDIDATE_ROOT` 为锁定运行时的 `package` 绝对路径，才能运行真实内核用例。独立构建测试会实际移除另一侧源码，协议测试覆盖认证、二进制、WebSocket 和拒绝路径；真实内核测试覆盖浏览器代码裁除、已安装插件和便携目录装配。

现有 Web profile 审计使用 `node scripts/verify-dsh-web-profile.mjs --runtime /absolute/prepared --ui .work/ui` 同时核对后端白名单和独立 UI 白名单。Windows 实机、Electron 交互和正式发行仍需各自的现有验收，Linux 浏览器或源码测试不能替代这些结果。
