# OpenAPI 接口接入

Delta 可以把一个 OpenAPI 3 文档中的操作注册为能力工具。配置由操作者维护，位于状态目录下的
`openapi.json`。状态目录与 Rust `CoreControlPlane` 一致：`$DELTA_STATE_DIR`；Windows 默认
`%APPDATA%\delta`，其他平台默认 `~/.config/delta`。配置在应用启动时读取，修改后需要重启。

## 配置格式

```json
{
  "sources": [
    {
      "name": "petstore",
      "spec": "openapi/petstore.json",
      "allow": ["listPets", "getPet"],
      "base_url": "https://petstore.example.com/v1",
      "auth": {
        "header": "Authorization",
        "prefix": "Bearer ",
        "secret": "petstore.auth"
      }
    }
  ]
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | 是 | 1–32 位小写字母、数字、`_` 或 `-`，同时作为工具名与 `connector:` 路径键的一部分 |
| `spec` | 是 | 相对状态目录的 JSON 规范路径；绝对路径与 `..` 会被拒绝 |
| `allow` | 是 | 允许暴露的 `operationId` 列表；未列出的操作不会注册 |
| `base_url` | 否 | 覆盖规范的 `servers[0].url`；必须是 http(s) 绝对地址 |
| `auth.header` | 否 | 认证头名称 |
| `auth.prefix` | 否 | 头值前缀，例如 `Bearer ` |
| `auth.secret` | 否 | 凭据键；值来自凭据边界，不写入配置文件 |

## 规范要求

- 仅支持 **JSON** 格式的 OpenAPI 3.x 文档（YAML 请先转换）。
- 请求体只支持 `application/json`（含 `+json`）。
- `path`、`query`、`header` 参数会转成工具输入；`cookie` 参数被忽略。
- 本地 `$ref` 会在有界深度内解析；远程引用保持原样。

## 安全边界

- 每个允许的操作是独立工具：模型看不到 allowlist 之外的接口。
- 注册声明网络 origin、`connector` 分类、`fixed_public` 目的地与审批元数据；调用受工作区出境级别、
  审批与代理设置约束。
- 认证值只在执行时从 secret grant 注入，不进入工具参数或日志。
- 请求拒绝重定向，路径与查询参数会编码，响应上限 1 MB，连接超时 10 秒、请求超时 60 秒。
- 规范文件与配置属于操作者输入：只应放入可信内容。

## 限制

- 目前没有图形配置界面，需直接编辑 `openapi.json`。
- 非 JSON 响应以文本返回；HTTP 4xx/5xx 映射为失败结果并保留响应摘要。
- 每个来源最多 100 个操作，最多 32 个来源。
