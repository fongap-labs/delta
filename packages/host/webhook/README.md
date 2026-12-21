---
description: "入站 Webhook 校验：HMAC-SHA256 签名、时间戳容差、有界重放防护与事件模式匹配的宿主与维护者。"
kind: "package-reference"
---

# @deepseek-ai/dsh-webhook

## 概述

`dsh-webhook` 提供入站 Webhook 的校验原语：对 `<timestamp>.<body>` 计算 HMAC-SHA256 并按常量时间比较、拒绝过期或来自未来的时间戳、记住已处理的投递标识以防止重放，以及按通配模式匹配事件类型。它不承载 HTTP 传输、不触发工作流、不保存密钥。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [已知限制 / 待办 / 后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

```ts
import { matchesWebhookEvent, verifyWebhookSignature, WebhookReplayGuard } from '@deepseek-ai/dsh-webhook'

const verdict = verifyWebhookSignature({
  secret, body, signature: request.headers['x-signature'], timestamp: request.headers['x-timestamp'],
})
if (!verdict.ok) return refuse(verdict.reason)
if (!guard.admit(request.headers['x-delivery'], Date.now() + 5 * 60 * 1000)) return refuse('replayed')
if (matchesWebhookEvent(event, subscriptions)) await trigger(event)
```

### 输入约束

- 签名头可带或不带 `sha256=` 前缀；只接受 64 位十六进制。
- 时间戳为 epoch 秒或毫秒（小于 1e12 视为秒）；默认容差 ±5 分钟。
- 正文必须与接收到的字节完全一致（先校验再解析）。

<a id="understand-the-implementation"></a>
## 理解实现

- `verifyWebhookSignature`：先校验格式与时间窗口，再做常量时间 HMAC 比较。
- `WebhookReplayGuard`：按过期时间清理，容量满时淘汰最旧条目，避免内存无界增长。
- `matchesWebhookEvent`：`*` 匹配任意片段（如 `issues.*`），其余字符按字面匹配。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制 / 待办 / 后续工作

- 仅支持 HMAC-SHA256；其他签名方案（如 Ed25519、RSA）暂不支持。
- 不提供 HTTP 服务、事件队列、工作流触发与出站回调（后续切片）。
- 重放防护以进程内存为界；多进程部署需要共享存储的支持版本。

<a id="dev-note"></a>
## 开发备注

校验原语在 `verify.ts`（常量时间 HMAC、时间窗口、有界重放守卫）；请求处理在 `handler.ts`（纯值接口，传输由调用方负责）。测试覆盖签名/时间戳/重放/事件过滤与失败重试路径。
