---
description: "经用户逐次批准在隔离浏览器配置中操作网页的 Delta provider。"
kind: "package-reference"
---

# Delta Browser

## 概述

Delta 自有 browser provider 使用稳定的 Playwright API 操作可见的 Microsoft Edge 或 Google Chrome 窗口，不加载 Harness 实验性 browser provider。启用 `delta-browser-use` profile row 后会注册 `browser_control`。

每个 Delta 会话在 Delta Data 下拥有独立 browser profile，与用户日常浏览器配置隔离。关闭 `/browser_control` 窗口后仍会保留 profile，避免静默丢失网站登录状态；要清除数据，请删除该会话在 Delta Data 下的 profile 目录。

每次打开、读取、点击、文本输入、按键、截图和关闭动作都需要用户一次性批准。Agent 不得填写密码；用户应直接在可见浏览器中输入凭据。网页文本和截图均标记为不可信数据。下载已禁用，只接受 HTTP 和 HTTPS 导航。每个页面请求和 WebSocket 目标都会经过检查；除非 profile 明确设置 `allowLocalNetwork: true`，否则会阻止本地和私有网络地址。此 provider 不替代操作系统网络隔离。

Host 必须安装 Microsoft Edge 或 Google Chrome。Browser profile 和页面登录状态属于用户数据，应保存在 Delta 便携目录 `Data` 下。

## 目录

- [开发备注](#开发备注)
- [模型体验](#模型体验)
- [已知限制与后续工作](#已知限制与后续工作)

## 开发备注

启用本 provider 不会同步浏览器 profile；跨设备使用时各自保留本地登录状态。

## 模型体验

### 浏览器控制

#### 模型所见

`browser_control` 接收浏览器动作参数，并返回页面文本、截图或动作状态。网页内容属于不可信外部数据；每次动作都必须先经用户批准。

#### Token 影响

工具参数及返回的页面文本进入模型上下文；截图的 token 用量取决于模型和图像尺寸。

#### KV Cache 影响

工具结果追加到对话上下文，不修改请求前缀。

## 已知限制与后续工作

- provider 仅支持已安装的 Microsoft Edge 与 Google Chrome，不提供操作系统级网络隔离；启用本地或私有网络访问仍依赖用户系统控制。Browser profile 和网站登录状态不会跨设备同步。
