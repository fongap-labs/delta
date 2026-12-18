# GitHub 仓库设置

本文记录 Delta 推荐的 GitHub 仓库级配置。

这里保存的是长期有效的仓库设置要求，不记录某次临时操作过程。

## 受保护分支

默认分支 `main` 与发布分支 `custom` 各自通过 GitHub Ruleset 保护，对应 `policies/rulesets.json` 中该仓库的 `governed_branches` 声明。

应启用：

* 合并前必须通过 Pull Request（Require a pull request before merging），仅允许 Squash merge
* 合并前必须通过状态检查（Require status checks to pass before merging）
* 合并前必须解决所有评审对话（Require conversation resolution before merging）
* 要求线性历史（Require linear history）
* 禁止强制推送（Block force pushes）
* 禁止删除（Restrict deletions）

`main` 与 `custom` 都应启用原生 Merge Queue。

## Required Check

`main` 与 `custom` 的稳定 Required Check 使用按分支配限的中央合并门禁：

```text
main validate-merge
custom validate-merge
```

这些状态由中央 Action Worker 调度与发布（参见 `.github/scripts/central-ci.sh` 与 `.github/execution-manifest.json`），不在本仓库的 Workflow 中产生。

不建议把大量内部 matrix job 单独设为 Required Check。

原因是内部 CI job 可能随着：

* 文件目录调整
* 测试矩阵变化
* Workflow 重构
* Job 重命名

而发生变化。

按分支配限的 `validate-merge` 应作为稳定聚合门禁。

## Pull Request

所有进入 `main` 或 `custom` 的变更都应通过 Pull Request。

不得把普通开发流程建立在直接 push `main` 或 `custom` 的基础上。

需要处理的 Review conversation 应在合并前完成。

## Merge

推荐只允许：

```text
Squash merge
```

这样可以：

* 保持 `main` 线性
* 减少 WIP Commit
* 避免无意义 Merge Commit
* 让一个 PR 对应一个主要历史变更

工作分支内部 Commit 不需要刻意保持完全整洁。

## Branch 删除

短期工作分支在 PR 合并后可以自动删除。

例如：

```text
feat/*
fix/*
refactor/*
docs/*
ci/*
test/*
chore/*
```

长期分支不得自动删除。

当前长期分支包括：

```text
main
custom
legacy/**
```

`main` 是默认分支，使用 `delta-v*` 标签；`custom` 使用 `delta-custom-v*` 标签。`legacy/**` 用于保存冻结版本，应通过 Ruleset 禁止删除、更新和 force push。

新增长期分支时，应先明确其长期职责。

## 外部代码吸收

Delta 不维护任何单一上游镜像或自动同步分支。

外部项目只作为第三方参考。需要吸收设计或实现时，应先评估其与 Delta 当前产品边界、Runtime Authority、接口、许可证和治理规则的兼容性，再通过普通 Pull Request 选择性引入。

不得为跟随外部项目而恢复已经淘汰的目录、产品形态、协议或 Compatibility Layer。

## Release Tag

正式版本 Tag 按发布线使用：

```text
delta-v*
delta-custom-v*
```

例如：

```text
delta-v0.3.0
delta-v1.0.0
delta-custom-v0.3.0
```

`main` 的发布线使用 `delta-v*`，`custom` 的发布线使用 `delta-custom-v*`。正式 Release Tag 应防止：

* 删除
* 强制移动
* 非授权修改

已经公开发布的 Tag 原则上不得重新指向其他 Commit。

## GitHub Actions 权限

Workflow 权限遵循最小权限原则。

默认优先使用：

```yaml
permissions:
  contents: read
```

确实需要写权限的 Workflow 应单独声明。

例如（示例路径）：

```text
.github/workflows/release.yml
```

不得为了简化配置而给所有 Workflow 全局写权限。

## Release Workflow

发布类 Workflow 只负责发布相关行为。

本仓库的 `.github/workflows/` 当前只有 PR 治理派发工作流（`notify-action-worker.yml`）；发布由中央 Action Worker 调度（参见 `.github/release.manifest.json`）。若将来在本仓库新增发布 Workflow，它可以在确有需要时申请：

```yaml
contents: write
```

写权限应限制在实际发布任务中。

Release 规则见：[`docs/governance/RELEASE_POLICY.md`](../governance/RELEASE_POLICY.md)。

## Dependabot

`.github/dependabot.yml` 负责定义：

* 更新哪些依赖
* 检查频率
* 分组规则
* 版本更新范围

它不负责执行 PR 合并。

Dependabot 自动合并应由独立 Workflow 根据明确策略执行。

详细规则见：[`docs/governance/DEPENDENCY_POLICY.md`](../governance/DEPENDENCY_POLICY.md)。

## Auto Merge

如果仓库启用了 GitHub Auto Merge，应确保：

1. Repository Auto Merge 功能已启用
2. Ruleset 允许目标操作
3. Required Check 已通过
4. PR 符合自动合并策略

普通功能 PR 不应因为 CI 通过就自动合入。

Auto Merge 主要用于已经明确界定的低风险自动化场景，例如符合策略的 Dependabot 更新。

## Conversation Resolution

建议启用：

```text
Require conversation resolution before merging
```

这样 Review 中提出的问题必须明确处理后才能合并。

已经失效或不再适用的 Review thread 应明确 resolve，而不是长期悬置。

## Ruleset 绕过（Bypass）

默认不配置宽泛 Bypass。

如果确有自动化账号或 Release actor 需要 Bypass，应：

* 明确用途
* 限定范围
* 使用最小权限
* 避免对普通开发流程开放

个人维护方便不应成为长期 Bypass 的理由。

## Actions Secrets

Secret 只允许存放于 GitHub Secrets 或受控 Environment 中。

不得：

* 写入 Workflow YAML
* 写入仓库配置
* 写入文档真实值
* 写入测试 fixture
* 输出到 CI Log

示例只能使用明显的占位符。

## Fork Pull Request

来自外部 Fork 的 Pull Request 不应默认获得仓库 Secret。

涉及敏感 Workflow 时，应注意：

* Fork 权限边界
* `pull_request` 与 `pull_request_target` 的差异
* 不在不可信代码上直接暴露 Secret

如无明确需要，优先使用权限更保守的实现。

## 定期检查

以下变化发生后，应重新检查本文档和 GitHub 实际设置是否一致：

* Required Check 调整
* Merge strategy 调整
* Ruleset 调整
* Release workflow 调整
* Dependabot 策略调整
* Actions permission 调整
* 新增长期分支

文档和 GitHub 实际配置不一致时，应以明确重新确认后的治理规则为准，并同步修正文档或仓库设置。
