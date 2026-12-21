# 可加载的 Harness 插件包

本文件由 `scripts/gen-plugin-packages.ts` 根据 workspace 清单生成，并由 `doc-sync` 中的 `pnpm run verify-plugin-packages` 检查新鲜度；请勿手动编辑。

以下各包均导出可在组合包 patch 的 Loader 行中使用的 Cordis 插件。“接受配置”表示该行支持 `config` 映射；可用时通过 `cordis_inspect` 的 `Config.listConfigs` 读取已挂载配置的 schema（按 `name` 筛选，再查询 `entry` id），否则查阅包 README。experimental 下的包尚未稳定。

## account

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-deepseek-account` | 是 |
| `@deepseek-ai/dsh-deepseek-auth` | 否 |

## acp

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-acp` | 是 |

## api

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-api-gateway` | 是 |
| `@deepseek-ai/dsh-api-job-controller` | 是 |
| `@deepseek-ai/dsh-api-remote-access` | 否 |
| `@deepseek-ai/dsh-api-remotes` | 否 |
| `@deepseek-ai/dsh-api-session-controller` | 是 |
| `@deepseek-ai/dsh-api-settings-controller` | 是 |
| `@deepseek-ai/dsh-api-terminal-controller` | 是 |
| `@deepseek-ai/dsh-api-workspace-controller` | 是 |
| `@deepseek-ai/dsh-api-workspace-files` | 是 |

## attachment

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-attachment-local` | 是 |

## boot

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-config-editor` | 否 |
| `@deepseek-ai/dsh-hmr` | 是 |
| `@deepseek-ai/dsh-plugin-manager` | 是 |
| `@deepseek-ai/dsh-plugin-market` | 是 |

## browser-use

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-browser-use` | 否 |

## bundle

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-acp-app` | 否 |
| `@deepseek-ai/dsh-headless` | 是 |
| `@deepseek-ai/dsh-sdk-app` | 是 |
| `@deepseek-ai/dsh-web-app` | 是 |

## client

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-client-config` | 否 |
| `@deepseek-ai/dsh-client-connection` | 是 |
| `@deepseek-ai/dsh-client-file-upload` | 否 |
| `@deepseek-ai/dsh-client-hmr` | 是 |
| `@deepseek-ai/dsh-client-locale` | 否 |
| `@deepseek-ai/dsh-client-modules` | 否 |
| `@deepseek-ai/dsh-client-remote-connection` | 是 |
| `@deepseek-ai/dsh-client-resources` | 否 |
| `@deepseek-ai/dsh-client-script-realm` | 否 |
| `@deepseek-ai/dsh-client-shortcuts` | 是 |
| `@deepseek-ai/dsh-client-ui-account-notifications` | 是 |
| `@deepseek-ai/dsh-client-ui-action-cards` | 否 |
| `@deepseek-ai/dsh-client-ui-agent-preset` | 否 |
| `@deepseek-ai/dsh-client-ui-agent-team` | 否 |
| `@deepseek-ai/dsh-client-ui-approval` | 否 |
| `@deepseek-ai/dsh-client-ui-attachment` | 否 |
| `@deepseek-ai/dsh-client-ui-brand-official` | 否 |
| `@deepseek-ai/dsh-client-ui-chat` | 否 |
| `@deepseek-ai/dsh-client-ui-commands` | 否 |
| `@deepseek-ai/dsh-client-ui-connector-account` | 否 |
| `@deepseek-ai/dsh-client-ui-context-menu` | 是 |
| `@deepseek-ai/dsh-client-ui-conversation` | 否 |
| `@deepseek-ai/dsh-client-ui-creation-recommendations` | 否 |
| `@deepseek-ai/dsh-client-ui-deliverables` | 否 |
| `@deepseek-ai/dsh-client-ui-directory-picker-browse` | 否 |
| `@deepseek-ai/dsh-client-ui-directory-picker-native` | 否 |
| `@deepseek-ai/dsh-client-ui-entry-customization` | 否 |
| `@deepseek-ai/dsh-client-ui-file-actions` | 否 |
| `@deepseek-ai/dsh-client-ui-file-drag` | 否 |
| `@deepseek-ai/dsh-client-ui-goal` | 否 |
| `@deepseek-ai/dsh-client-ui-input-trigger` | 否 |
| `@deepseek-ai/dsh-client-ui-jobs` | 否 |
| `@deepseek-ai/dsh-client-ui-layout` | 否 |
| `@deepseek-ai/dsh-client-ui-model-selection` | 否 |
| `@deepseek-ai/dsh-client-ui-open-in-app` | 否 |
| `@deepseek-ai/dsh-client-ui-permission-presets` | 否 |
| `@deepseek-ai/dsh-client-ui-plan` | 否 |
| `@deepseek-ai/dsh-client-ui-plugin-manager` | 是 |
| `@deepseek-ai/dsh-client-ui-plugin-market` | 否 |
| `@deepseek-ai/dsh-client-ui-plugin-recommendations` | 否 |
| `@deepseek-ai/dsh-client-ui-reference` | 否 |
| `@deepseek-ai/dsh-client-ui-renderer` | 否 |
| `@deepseek-ai/dsh-client-ui-schedule` | 否 |
| `@deepseek-ai/dsh-client-ui-secret-mask` | 否 |
| `@deepseek-ai/dsh-client-ui-session` | 否 |
| `@deepseek-ai/dsh-client-ui-session-panel` | 否 |
| `@deepseek-ai/dsh-client-ui-session-status` | 否 |
| `@deepseek-ai/dsh-client-ui-settings` | 否 |
| `@deepseek-ai/dsh-client-ui-settings-account` | 否 |
| `@deepseek-ai/dsh-client-ui-settings-agent-loop` | 否 |
| `@deepseek-ai/dsh-client-ui-settings-general` | 否 |
| `@deepseek-ai/dsh-client-ui-settings-models` | 否 |
| `@deepseek-ai/dsh-client-ui-settings-shell` | 否 |
| `@deepseek-ai/dsh-client-ui-settings-subagent` | 否 |
| `@deepseek-ai/dsh-client-ui-settings-web-search` | 否 |
| `@deepseek-ai/dsh-client-ui-shortcuts` | 否 |
| `@deepseek-ai/dsh-client-ui-sidebar` | 否 |
| `@deepseek-ai/dsh-client-ui-sidebar-browser` | 否 |
| `@deepseek-ai/dsh-client-ui-sidebar-documentpreview` | 是 |
| `@deepseek-ai/dsh-client-ui-sidebar-files` | 否 |
| `@deepseek-ai/dsh-client-ui-sidebar-right` | 否 |
| `@deepseek-ai/dsh-client-ui-sidebar-terminal` | 否 |
| `@deepseek-ai/dsh-client-ui-skill` | 否 |
| `@deepseek-ai/dsh-client-ui-subagent` | 否 |
| `@deepseek-ai/dsh-client-ui-theme` | 是 |
| `@deepseek-ai/dsh-client-ui-tool` | 否 |
| `@deepseek-ai/dsh-client-ui-trajectory` | 是 |
| `@deepseek-ai/dsh-client-ui-user-questions` | 否 |
| `@deepseek-ai/dsh-client-ui-workflow-run` | 否 |
| `@deepseek-ai/dsh-client-ui-workspace` | 否 |

## compaction

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-command-compact` | 否 |
| `@deepseek-ai/dsh-compaction-basic` | 是 |
| `@deepseek-ai/dsh-compaction-image-offload` | 否 |
| `@deepseek-ai/dsh-compaction-tool-result-pruner` | 是 |

## computer-use

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-computer-use` | 否 |

## connector

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-cli-account` | 是 |
| `@deepseek-ai/dsh-dingtalk` | 是 |
| `@deepseek-ai/dsh-feishu` | 是 |
| `@deepseek-ai/dsh-linear` | 是 |
| `@deepseek-ai/dsh-notion` | 是 |
| `@deepseek-ai/dsh-tencent-docs` | 是 |
| `@deepseek-ai/dsh-tencent-meeting` | 是 |
| `@deepseek-ai/dsh-upstream-skills` | 是 |
| `@deepseek-ai/dsh-wecom` | 是 |

## context

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-agent-instructions` | 是 |
| `@deepseek-ai/dsh-file-reference-local` | 是 |
| `@deepseek-ai/dsh-harness-dev-context` | 否 |
| `@deepseek-ai/dsh-latest-reminder` | 是 |
| `@deepseek-ai/dsh-session-reference` | 是 |
| `@deepseek-ai/dsh-time-context` | 是 |
| `@deepseek-ai/dsh-tmux-context` | 是 |

## core

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-agent` | 否 |
| `@deepseek-ai/dsh-agent-default-model` | 是 |
| `@deepseek-ai/dsh-agent-loop` | 是 |
| `@deepseek-ai/dsh-agent-tool-presentation` | 是 |
| `@deepseek-ai/dsh-session` | 否 |
| `@deepseek-ai/dsh-system-prompt` | 是 |
| `@deepseek-ai/dsh-tool-executor-native` | 否 |
| `@deepseek-ai/dsh-tool-executor-ptc` | 是 |
| `@deepseek-ai/dsh-tools` | 否 |

## credentials

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-authorization` | 否 |
| `@deepseek-ai/dsh-credentials-local` | 是 |

## deliverables

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-deliverable-file-references` | 否 |
| `@deepseek-ai/dsh-tool-present` | 是 |
| `@deepseek-ai/dsh-workspace-changes` | 是 |

## delta

| 插件包 | 接受配置 |
|---|---|
| `@delta/forge` | 是 |
| `@delta/memory` | 是 |
| `@delta/product-brand` | 否 |

## document

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-office-kit` | 是 |
| `@deepseek-ai/dsh-tool-office` | 是 |

## extensions

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-client-ui-cordis` | 否 |
| `@deepseek-ai/dsh-cordis-client-runner` | 否 |
| `@deepseek-ai/dsh-cordis-host-runner` | 是 |
| `@deepseek-ai/dsh-creation-recommendations` | 否 |
| `@deepseek-ai/dsh-plugin-recommendations` | 否 |
| `@deepseek-ai/dsh-tool-cordis` | 否 |

## fs

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-fs-local` | 是 |
| `@deepseek-ai/dsh-fs-observation-policy` | 否 |
| `@deepseek-ai/dsh-fs-sandbox` | 是 |
| `@deepseek-ai/dsh-tool-fs` | 是 |
| `@deepseek-ai/dsh-tool-fs-search` | 是 |
| `@deepseek-ai/dsh-tool-str-replace-editor` | 是 |

## goal

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-command-goal` | 否 |
| `@deepseek-ai/dsh-goal` | 是 |
| `@deepseek-ai/dsh-goal-round-driver` | 否 |
| `@deepseek-ai/dsh-tool-goal` | 是 |

## guard

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-repeat-tool-reminder` | 是 |
| `@deepseek-ai/dsh-tool-call-timeout-policy` | 否 |

## host

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-host-authentication-desktop` | 是 |
| `@deepseek-ai/dsh-host-authentication-token` | 是 |
| `@deepseek-ai/dsh-host-directory-picker-auto` | 否 |
| `@deepseek-ai/dsh-host-directory-picker-browse` | 是 |
| `@deepseek-ai/dsh-host-directory-picker-native` | 否 |
| `@deepseek-ai/dsh-host-frontend-static` | 是 |
| `@deepseek-ai/dsh-host-open-in-app` | 是 |
| `@deepseek-ai/dsh-host-plugin-inventory` | 否 |
| `@deepseek-ai/dsh-host-webserver` | 是 |

## interaction

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-action-cards` | 是 |
| `@deepseek-ai/dsh-commands` | 否 |
| `@deepseek-ai/dsh-permission-presets` | 是 |
| `@deepseek-ai/dsh-tool-ask-user` | 是 |
| `@deepseek-ai/dsh-user-approval` | 是 |
| `@deepseek-ai/dsh-user-questions` | 否 |

## jobs

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-jobs-local` | 是 |
| `@deepseek-ai/dsh-tool-jobs` | 是 |

## llm

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-deepseek-llm-api-extensions` | 否 |
| `@deepseek-ai/dsh-llm` | 否 |
| `@deepseek-ai/dsh-llm-deepseek-account` | 是 |
| `@deepseek-ai/dsh-llm-deepseek-api-key` | 是 |
| `@deepseek-ai/dsh-llm-pi-ai` | 是 |
| `@deepseek-ai/dsh-llm-retry` | 是 |
| `@deepseek-ai/dsh-token-meter` | 是 |

## lsp

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-lsp` | 否 |
| `@deepseek-ai/dsh-lsp-stdio` | 是 |
| `@deepseek-ai/dsh-tool-lsp` | 是 |

## mcp

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-mcp-account` | 否 |
| `@deepseek-ai/dsh-mcp-client` | 是 |
| `@deepseek-ai/dsh-mcp-manager` | 是 |
| `@deepseek-ai/dsh-mcp-resources` | 否 |

## plan

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-plan-mode` | 是 |

## preset

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-agent-preset` | 是 |
| `@deepseek-ai/dsh-agent-preset-registry` | 是 |
| `@deepseek-ai/dsh-persona` | 是 |

## ptc-runtime

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-ptc-runtime-node` | 是 |

## sandbox

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-sandbox-local` | 是 |
| `@deepseek-ai/dsh-sandbox-policy` | 是 |

## schedule

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-schedule` | 是 |
| `@deepseek-ai/dsh-tool-schedule` | 否 |

## sdk

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-sdk-jsonrpc-server` | 是 |

## session

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-message-quotes` | 否 |
| `@deepseek-ai/dsh-session-checkpoint-policy` | 否 |
| `@deepseek-ai/dsh-session-persistence-jsonl` | 是 |
| `@deepseek-ai/dsh-session-persistence-sqlite` | 是 |
| `@deepseek-ai/dsh-session-projection` | 否 |
| `@deepseek-ai/dsh-session-projection-cache` | 是 |
| `@deepseek-ai/dsh-session-stats` | 否 |
| `@deepseek-ai/dsh-session-title` | 是 |
| `@deepseek-ai/dsh-session-title-first-prompt-llm` | 是 |
| `@deepseek-ai/dsh-session-turn-outline` | 否 |
| `@deepseek-ai/dsh-tool-session-control` | 否 |
| `@deepseek-ai/dsh-working-directory` | 是 |

## session-query

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-session-log-export` | 是 |
| `@deepseek-ai/dsh-session-query-sqlite` | 是 |
| `@deepseek-ai/dsh-tool-session-list` | 否 |

## settings

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-settings` | 否 |

## shell

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-bash-local` | 是 |
| `@deepseek-ai/dsh-bash-sandbox` | 是 |
| `@deepseek-ai/dsh-pwsh-local` | 是 |
| `@deepseek-ai/dsh-pwsh-sandbox` | 是 |
| `@deepseek-ai/dsh-shell-env` | 是 |
| `@deepseek-ai/dsh-tool-bash` | 是 |
| `@deepseek-ai/dsh-tool-bash-persistent` | 是 |
| `@deepseek-ai/dsh-tool-pwsh` | 是 |
| `@deepseek-ai/dsh-tool-pwsh-persistent` | 是 |

## skill

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-skill` | 是 |
| `@deepseek-ai/dsh-skill-filesystem` | 是 |
| `@deepseek-ai/dsh-skill-office` | 是 |
| `@deepseek-ai/dsh-tool-skill` | 是 |
| `@deepseek-ai/dsh-tool-workspace-dependencies` | 是 |

## spill

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-spill-local` | 是 |
| `@deepseek-ai/dsh-spill-policy` | 是 |

## storage

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-storage` | 否 |
| `@deepseek-ai/dsh-storage-domain` | 是 |
| `@deepseek-ai/dsh-storage-json` | 是 |
| `@deepseek-ai/dsh-storage-sqlite` | 是 |

## subagent

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-subagent` | 是 |
| `@deepseek-ai/dsh-subagent-acp` | 是 |
| `@deepseek-ai/dsh-subagent-claude-code` | 是 |
| `@deepseek-ai/dsh-subagent-codex` | 是 |
| `@deepseek-ai/dsh-subagent-dsh-sdk` | 是 |
| `@deepseek-ai/dsh-subagent-fork-in-process` | 是 |
| `@deepseek-ai/dsh-subagent-spawn-in-process` | 是 |
| `@deepseek-ai/dsh-tool-subagent` | 是 |
| `@deepseek-ai/dsh-tool-subagent-control` | 是 |

## subprocess

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-subprocess-local` | 否 |

## team

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-agent-team` | 是 |
| `@deepseek-ai/dsh-tool-agent-team` | 是 |

## terminal

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-terminal` | 否 |
| `@deepseek-ai/dsh-terminal-bash` | 是 |

## test-support

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-llm-replay` | 是 |

## todo

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-tool-todo` | 是 |

## typert

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-typert-loader` | 是 |

## web

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-tool-web` | 是 |
| `@deepseek-ai/dsh-web` | 是 |
| `@deepseek-ai/dsh-web-deepseek-api` | 是 |
| `@deepseek-ai/dsh-web-fetch-http` | 是 |
| `@deepseek-ai/dsh-web-search-deepseek` | 是 |

## workflow

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-tool-workflow` | 是 |
| `@deepseek-ai/dsh-workflow-ptc` | 是 |

## workspace

| 插件包 | 接受配置 |
|---|---|
| `@deepseek-ai/dsh-workspace` | 否 |
