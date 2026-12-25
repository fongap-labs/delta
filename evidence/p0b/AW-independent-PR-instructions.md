# Action Worker 独立 PR 人工执行指令（中央治理单一真源）

- 依据：规范 §10.2、§10.3、§19、§23 P0B、§32 PR3、§33「不在指定项目目录外写入项目文件、不修改无关仓库」
- 目标仓库：`fongap-labs/action-worker`（本地默认分支 `main` @ `4eff92a2687899f20b837faf0c60d9d03a683a91`）
- 执行方式：人工在 action-worker 工作区按以下顺序执行，独立 PR 合入，不修改 delta 的 `upstream.lock.json`

## 0. 重要更正：撤回原同步 patch

`evidence/p0b/aw-delta-portable-release.patch` 已标注 `WITHDRAWN`：**不要应用**。

实测事实（2026-12-25）：
- `scripts/delta-portable-preflight.mjs:86-90` 校验 `policy.harness_source === delta/upstream.lock.json.upstream.commit`
- `upstream.lock.json.upstream.commit` = `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`，与 `policies/delta-portable-release.json.harness_source` **完全一致**
- `docs/delta/README.md:13-14` 明确 `upstream.lock.json` 为不可变首次导入历史事实，不得用当前 CI 或新文档覆盖
- 因此 PR1 阶段不存在版本锁脱节；把值改为 `engine/lock.json` 的 `42235f12…` 会触发 `DELTA_PORTABLE_PREFLIGHT_UPSTREAM_PIN_MISMATCH` 并破坏历史证据

## 1. PR1 阶段（P0B）：无需改动配置，仅确认

```bash
cd <action-worker-workspace>
git status --porcelain                       # 应为空
node --test tests/delta-portable-preflight.test.ts
npm run check                                # typecheck + lint + test
```

如全部通过，P0B 中央治理侧无阻塞，不提交无意义变更。

## 2. PR3 / P5 阶段：消除重复人工版本配置与语义混淆

目标：`engine/lock.json` 为唯一人工引擎版本选择来源（§10.2），中央发布配置不再人工维护第二份 Runtime commit；同时保留不可变首次导入历史基线。

建议变更（需按当时策略版本复核）：

1. `policies/delta-portable-release.json`
   - 保留 `schema_version`、`release_version`
   - 将 `harness_source` 明确为**不可变导入历史基线**（与 `upstream.lock.json` 对齐，不承载当前 Runtime 版本）
   - 不新增人工维护的当前 Runtime SHA；当前 Runtime 权威值统一从 delta `engine/lock.json` 读取
2. `scripts/delta-portable-preflight.mjs`
   - `readPortablePolicy` 与 `validatePortableSource` 区分两类 commit：
     - 导入历史基线：比对 `upstream.lock.json.upstream.commit`
     - 当前 Runtime 权威版本：比对 `engine/lock.json.engine.commit`
   - 移除把 `harness_source` 解释为当前 Runtime 的逻辑，避免「镜像/历史基线」被误用为生产 Runtime
3. `tests/delta-portable-preflight.test.ts`
   - 新增双基线语义测试与不匹配失败测试（保持失败关闭）
4. `tests/packs/delta/windows-desktop-ci.ps1`
   - 同步读取 `engine/lock.json.engine.commit` 作为当前 Runtime 校验输入，不再从 `harness_source` 推断 Runtime
5. 仅 P5 正式切换时（需人工授权）：
   - `policies/rulesets.json` `repositories['fongap-labs/delta'].governed_branches` 增加 `engine/dah`（history protection）与 `engine/dsh`（mirror integrity）
   - `policies/gate-contract.json` `branch_status_contexts['fongap-labs/delta']` 增加对应分支状态上下文
   - `policies/dsh-upstream-validation.json` 的 `target_branch` 在分支切换验收后由 `custom` 更新为新 `main`

## 3. PR 验证与约束

```bash
cd <action-worker-workspace>
git switch -c refactor/delta-runtime-single-source
# 应用上述最小改动
npm run check
npm test -- tests/delta-portable-preflight.test.ts
npm run preflight
git diff --stat                              # 仅中央治理文件，无 delta 业务源码
```

- 通过独立 PR 提交，保护分支走 PR 合入；不得强推、不得扩大 Token/GitHub App 权限。
- 验证其他组织仓库（ai-gateway、mcp-hub 等）策略解析不受影响。
- 不得修改 delta `upstream.lock.json` 的历史字段、不得触发正式发布、不得修改 `engine/dsh` 镜像历史策略。
