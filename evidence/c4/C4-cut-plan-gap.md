# C4 确定性裁剪清单：权威规则缺口（REVIEW_REQUIRED）

- 依据：《Delta 零继承清理与纯净基线重建开发指令 Final》§4.2、§9.2、§28；复用既有结果枚举 `REVIEW_REQUIRED`
- 可复现：`node evidence/c4/c4-cut-plan.mjs --write` → `evidence/c4/c4-cut-plan.json`（`PASS` 才可作为裁剪装配输入）

## 实测

| 项 | 实测 |
|---|---:|
| 锁定官方 `@deepseek-ai/dsh@0.3.0-rc.5` 直接依赖 | 98 |
| `engine/upstream-decisions.json` 可判定为排除（REJECT/DEFER/REMOVE） | 23 |
| 可判定为保留（KEEP 等） | 0 |
| **缺少复核决策** | **75** |

`engine/upstream-decisions.json` 的 177 项决策面向清理前的本地包面与上游差集，未覆盖官方 npm 直接依赖中的 75 个包；因此无法仅凭既有权威规则推导「官方 Runtime → 受控精简 Runtime」的完整确定性裁剪清单。

## 处理原则（§4.2）

- **不自行推定或补写决策**：不得为这 75 个包临时新增 KEEP/REJECT，也不得放宽既有裁剪或隐私约束。
- **状态**：`REVIEW_REQUIRED`。需人工确认这 75 个直接依赖的正式裁剪决策来源（由中央治理或经授权的规则评审补充），再执行 C4 动态装配验证。
- **已验证部分**：23 个已判定排除项全部为 REJECT/DEFER/REMOVE；6 项隐私硬约束保持 REJECT；3 项 Telemetry 保持 DEFER；无隐私包被放入保留清单。

## 下一步

等待上述 75 项权威决策来源的人工确认；在此之前 C4 不宣告完成，不进入 C5。
