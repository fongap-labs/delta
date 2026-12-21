# Headless 运行

`delta-headless` 是 Delta Core 的无界面入口。它与桌面端使用同一个 `CoreControlPlane`、同一套数据库、审批、账本和 Capability 边界，不启动 Tauri、WebView 或前端资源。

## 边界

- 权威仍在 Rust Core；无界面入口只是传输与进程外壳。
- 事件按 JSON Lines 输出到 stdout，最后一行是 JSON 摘要，便于进程管理器或容器采集。
- 自检使用临时状态目录，不访问网络。
- 运行任务默认标记为 unattended：审批、提问、目录授权和计划确认进入 Inbox，不会自动批准。
- 超时后取消当前 Run，并保留已产生的账本与不确定副作用记录。

## 构建

`crates/` 是虚拟 Cargo workspace（成员共享一个锁文件）：

```bash
cargo build --manifest-path crates/delta-core/Cargo.toml \
  --bin delta-headless --release
```

产物位于 `crates/target/release/delta-headless`（Windows 为 `.exe`）。

## 自检

不指定 `--state-dir` 时使用系统临时目录，结束后删除：

```bash
delta-headless self-test
```

输出示例：

```json
{"ok":true,"command":"self-test","stateDir":"/tmp/delta-headless-self-test-..."}
```

指定目录时保留数据，便于在真实状态目录上做冒烟检查：

```bash
delta-headless self-test --state-dir /data/delta
```

## 运行任务

```bash
delta-headless run \
  --state-dir /data/delta \
  --model anthropic:claude-sonnet-4-6 \
  --workspace /data/workspace \
  --timeout 900 \
  "整理本周会议记录并生成周报"
```

- 省略 `--model` 时使用 Delta 中已配置的默认模型；没有默认模型会直接失败，不会猜测。
- 省略 `--session` 时新建 `headless-<uuid>` 会话；也可以复用已有会话。
- 提示词也可以从 stdin 读取。
- `--plan` 以计划模式启动；无界面环境没有交互审批，计划请求会停在 Inbox，直到超时。
- `--quiet` 只输出最终摘要；`--json` 等价于 `--quiet`。

退出码：

| 退出码 | 含义 |
|---:|---|
| 0 | Run 完成（`turn_end.status` 为 `completed`） |
| 1 | 启动被拒绝、运行失败或配置缺失 |
| 2 | 参数错误 |
| 3 | 超时或取消 |

## 无界面审批

`run` 默认是 unattended：审批、提问、目录授权和计划确认会进入 Inbox，不会自动批准。要让另一个进程处理这些决定，启动时开启 local control channel：

```bash
delta-headless run \
  --state-dir /data/delta \
  --workspace /data/workspace \
  --control-port 8765 \
  --control-token "$DELTA_HEADLESS_CONTROL_TOKEN" \
  "清理工作区中的临时文件"
```

控制通道只监听 loopback（默认 `127.0.0.1`），使用 JSON Lines over TCP，每个连接处理一个请求，必须携带 token。另一个进程可以列出并处理 Inbox：

```bash
# 列出当前会话的待处理项
delta-headless inbox list \
  --control 127.0.0.1:8765 \
  --token "$DELTA_HEADLESS_CONTROL_TOKEN" \
  --session headless-<uuid> \
  --state pending

# 批准一次工具调用；也支持 always_tool / always_command / always_task
delta-headless inbox resolve \
  --control 127.0.0.1:8765 \
  --token "$DELTA_HEADLESS_CONTROL_TOKEN" \
  <inbox-item-id> allow
```

- `inbox list` 省略 `--control` 时直接读取状态目录中的 Inbox，只读，不会唤醒运行中的任务。
- `inbox resolve` 必须连接到**拥有该 Runtime 的 `run` 进程**；直接打开状态目录无法完成审批。
- 非 loopback 绑定需要显式 `--control-bind` 和 token，仅建议在受控容器网络内使用。

## HTTP/SSE 控制通道

`run --http-port <port>` 在同一个 Runtime 上提供 HTTP/SSE 控制面，供远程 UI 或容器编排接入。默认绑定 `127.0.0.1`，所有请求必须携带 Bearer token：

```bash
delta-headless run \
  --state-dir /data/delta \
  --workspace /data/workspace \
  --http-port 8766 \
  --http-token "$DELTA_HEADLESS_HTTP_TOKEN" \
  "清理工作区中的临时文件"
```

| 方法与路径 | 用途 |
| --- | --- |
| `GET /healthz` | 服务自检 |
| `GET /events` | SSE 事件流，`id` 为单调序号，支持 `Last-Event-ID` 续传 |
| `GET /inbox?session=<id>&state=pending` | 列出 Inbox 项 |
| `POST /inbox/<id>/resolve` | 处理 Inbox 项，body 为 `{"resolution":"allow"}` |
| `POST /control` | 通用 Runtime 操作，body 为 `{"op":"...", ...}`（见下） |
| `GET /.well-known/agent-card.json` | A2A Agent Card（公开发现文档） |
| `POST /a2a` | A2A JSON-RPC：`SendMessage`、`GetTask`、`CancelTask`；Bearer 认证，`A2A-Version` 头 |

```bash
curl -H "Authorization: Bearer $DELTA_HEADLESS_HTTP_TOKEN" \
  "http://127.0.0.1:8766/inbox?state=pending"

curl -N -H "Authorization: Bearer $DELTA_HEADLESS_HTTP_TOKEN" \
  http://127.0.0.1:8766/events
```

- 事件流只保留最近 512 条；慢订阅者不会无限占用内存。
- 令牌比较为常量时间；`--http-bind` 默认 loopback，绑定其他地址需要显式 `--allow-remote`，并自行提供网络隔离和 TLS 终止。
- 绑定 loopback 时只接受 loopback 的 Host 头（防 DNS rebinding）；无请求体的方法带体会被拒绝；JSON 响应附带 `nosniff`、`no-store` 与 `no-referrer`。
- HTTP 通道与 TCP 控制通道共用同一个 `CoreControlPlane` 操作分发，不存在第二套审批逻辑。
- 令牌可以放在 `DELTA_HEADLESS_CONTROL_TOKEN`，避免出现在命令行历史中。

### 通用控制端点

`POST /control` 接收一个 JSON 操作对象，与 TCP 控制通道共用同一分发器；Bearer 认证与其余端点相同：

```bash
curl -X POST -H "Authorization: Bearer $DELTA_HEADLESS_HTTP_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"op":"sessions.list"}' \
  http://127.0.0.1:8766/control
```

| op | 参数 | 作用 |
| --- | --- | --- |
| `sessions.list` | `workspace?` | 列出会话 |
| `session.messages` | `session` | 读取会话消息 |
| `session.rename` | `session`、`title` | 重命名会话 |
| `session.flags` | `session`、`pinned?`、`archived?` | 修改会话标记 |
| `session.delete` | `session` | 删除会话 |
| `models.settings` / `models.providers` / `models.protocols` | 无 | 模型与提供商设置（只读） |
| `egress.settings` | 无 | 出境档位设置 |
| `skills.list` | `workspace?` | 技能列表 |
| `mcp.list` | 无 | MCP 服务器与状态 |
| `automations.list` | 无 | 定时任务列表 |
| `projects.list` | 无 | 项目分组 |
| `runtime.state` | `session` | 查询运行状态 |
| `runtime.run` | `input`、`session?`、`workspace?`、`model?`、`mode?`、`skill?`、`maxIterations?`、`maxRetries?`、`resume?` | 启动一轮运行，事件经 `/events` 推送；`mode: "delegate"` 可附带 `resume` 重新打开外部 Agent 会话 |
| `runtime.cancel` | `session` | 取消运行 |
| `runtime.steer` / `runtime.followUp` | `session`、`text` | 运行中插话 / 追加消息 |
| `inbox.list` / `inbox.resolve` | 与 Inbox 端点相同 | 审批 |

所有操作仍由 Runtime 的权限、审批、Inbox 与 Egress 语义约束；`runtime.run` 只是把同一 `start_runtime` 端口暴露给 HTTP，并把事件写入 SSE 事件流。

## 常驻服务模式

`serve` 启动长期运行的控制面，是容器或远程场景的入口：

```bash
delta-headless serve --state-dir /data/delta --http-port 8766 \
  --http-token "$DELTA_HEADLESS_HTTP_TOKEN" [--seconds 3600] [--allow-remote]
```

- 启动后向 stdout 打印一行 JSON（含实际监听地址）；`--http-port 0` 由系统选择端口。
- 默认只允许 loopback 绑定；远程绑定需要显式 `--allow-remote`。
- `--seconds` 便于受控验证；省略时一直运行到进程被终止。
- 端点、认证与审批语义与 HTTP/SSE 控制通道相同。

## 安全

- 首次运行前必须在 Delta 中选择出站档位；没有档位时模型请求会被拒绝。
- unattended 不等于自动批准；需要确认的调用进入 Inbox，由用户处理。
- 超时取消不会把已执行的副作用伪装成未发生；未确认状态保持 `Uncertain`。
- 无界面入口默认不监听网络端口，只有显式传入 `--control-port` 或 `--http-port` 才开启控制面。

## Docker 预留

容器化时只需要 Core 与无界面入口，不需要 Tauri 和前端构建；数据卷挂载到 `DELTA_STATE_DIR`。示意 Dockerfile（尚未在本仓库 CI 中验证）：

```dockerfile
FROM rust:1.89-bookworm AS build
WORKDIR /src
# The workspace manifest lists every member, so the whole crates/ tree must be present
# even though only delta-core is built.
COPY crates ./crates
RUN cargo build --manifest-path crates/delta-core/Cargo.toml \
    --bin delta-headless --release

FROM debian:bookworm-slim
COPY --from=build /src/crates/target/release/delta-headless /usr/local/bin/
ENV DELTA_STATE_DIR=/data
VOLUME ["/data"]
ENTRYPOINT ["delta-headless"]
CMD ["self-test"]
```

## 当前限制

- HTTP/SSE 通道没有内置 TLS；绑定非 loopback 地址时必须由外部提供 TLS 终止、认证和网络隔离。
- TCP control channel 没有 TLS 和远程认证，只应绑定 loopback 或受控容器网络。
- Docker 镜像与跨平台运行尚未完成实机验证。
