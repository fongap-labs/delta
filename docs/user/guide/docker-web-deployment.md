# 使用 Docker Compose 部署 Web UI

本部署从 Delta 仓库源码构建 Web 镜像，不提供预构建镜像。容器启动现有 Web profile，并使用其启动 token 与签名会话 cookie 完成访问认证。

## 启动

前置条件是 Docker Engine 和 Docker Compose 插件。克隆仓库后，在仓库根目录运行：

```sh
git clone --branch dev https://github.com/fongap-labs/delta.git
cd delta
docker compose up --build --detach
docker compose logs --follow delta
```

首次启动会输出带启动 token 的访问地址。该地址相当于登录凭据；不要把它或包含它的日志发给他人。默认访问地址为 `http://127.0.0.1:3080/`，宿主机端口只发布到 loopback。

## 数据和工作区

命名卷 `delta-data` 挂载到 `/data/delta`，用于保存 Delta 配置、凭据和会话数据。Compose 同时把宿主机的 `./workspace` 挂载到容器的 `/workspace`，在 Web UI 中选择该目录即可编辑宿主机文件。用环境变量 `DELTA_WORKSPACE` 可将工作区改为另一条宿主机路径；在 Linux 上，该目录必须允许镜像内 UID 1000 的 `node` 用户读写。

`docker compose down` 会保留命名卷。只有明确要删除配置、凭据和会话时才运行 `docker compose down --volumes`。请把 `delta-data` 纳入你自己的备份流程。

## 端口

在仓库根目录创建未提交的 `.env` 文件并设置 `DELTA_PORT`，可更改宿主机端口；默认值为 `3080`。Compose 会把该端口映射到容器内固定的 `3080`，并把打印的访问地址更新为对应端口。

## 反向代理

同机反向代理可继续连接宿主机 loopback 地址。设置 `DELTA_PUBLIC_URL` 为浏览器使用的 HTTPS 根地址，并以逗号分隔的 `DELTA_TRUSTED_HOSTS` 列出其 authority，例如：

```dotenv
DELTA_PUBLIC_URL=https://delta.example/
DELTA_TRUSTED_HOSTS=delta.example
```

保留 `DELTA_PUBLISH_ADDRESS=127.0.0.1`，使 Web 监听端口只对宿主机开放；让反向代理处理外部 TLS，并按[反向代理指南](./public-deployments.md)保留浏览器可见的 Host、剥离挂载前缀并转发 WebSocket。仅设置 `DELTA_PUBLIC_URL` 不会开放该 authority；只有 `DELTA_TRUSTED_HOSTS` 才会加入浏览器信任栅栏。不要通过明文 HTTP 向公网传递启动 token。

## 更新

切换到要部署的源码分支并拉取更新后，在仓库根目录运行 `docker compose up --build --detach` 重新构建并启动。此部署尚无当前提交绑定的容器构建和运行验收，不代表正式发行镜像或已验收的生产部署。
