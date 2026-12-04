---
description: "经用户逐次批准观察和操作 Windows 桌面的 Delta 工具。"
kind: "package-reference"
---

# Delta Computer Use

## 概述

Delta 自有 Windows provider 使用系统 PowerShell 与 Win32 `SendInput` API 观察和操作整个桌面，不加载 Harness 实验性 CUA bundle 或 provider。

第一张截图带有短期有效的 `screenId`；点击和滚动使用该缩放截图中的坐标。每次输入成功后都会返回新截图，并使旧 screen ID 失效。由于所有会话操作同一 Windows 桌面，获批的桌面操作会跨会话串行执行，以减少坐标过期导致的错误；观察和操作之间，其他用户或应用仍可能改变桌面。

每次截图、窗口标题枚举、点击、文本输入、按键和滚动都需要用户一次性批准。截图作为 Delta 附件保存在 Data 中。窗口标题和可见文本可能包含隐私信息。Agent 不得输入密码、验证码或密钥；用户应自行输入。

provider 通过 `powershell.exe` 执行固定脚本 `src/delta-cua-provider.ps1`，并从标准输入读取结构化 JSON。它不会执行模型提供的 PowerShell，也不会把模型文本作为 shell 命令传入。Delta CUA 需由用户主动启用，且仅支持 Windows。

## 目录

- [开发备注](#开发备注)
- [模型体验](#模型体验)
- [已知限制与后续工作](#已知限制与后续工作)

## 开发备注

桌面操作依赖一个共享的 Windows 桌面；用户批准不改变应用或屏幕内容可能在两次观察之间变化这一事实。

## 模型体验

### 桌面操作

#### 模型所见

`computer_control` 接收受限操作参数，并返回截图、窗口信息或动作结果。屏幕文本和截图都属于不可信的用户数据；每个动作必须先经用户批准。

#### Token 影响

调用参数和返回结果会进入模型上下文；截图内容以图像附件形式提供，其 token 用量由模型和图像尺寸决定。

#### KV Cache 影响

工具结果追加到对话上下文，不修改请求前缀。

## 已知限制与后续工作

- Computer Use 仅支持 Windows，没有 macOS 或 Linux provider。由于操作共享桌面，其他用户或应用仍可能在观察和动作之间改变屏幕。
