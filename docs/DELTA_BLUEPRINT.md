# Delta 蓝图

> Delta 的长期产品、能力和架构边界。
>
> 本文回答“Delta 最终要成为什么”。当前实现状态以 ADR、`runtime-public-contract.md` 和 CHANGELOG 为准；长期系统模块和语言职责见 `docs/architecture/target-architecture.md`。

---

## 1. 产品定位

Delta 是一个本地优先的个人工作 AI Agent。

一级产品方向固定为：

```text
日常办公 | 研究分析 | 内容创作 | Coding
```

它不是单纯聊天客户端或模型聚合器。Coding 是统一工作能力的一部分，不另建 IDE 或核心 Runtime。

Delta 的目标是把真实工作推进为可检查、可恢复、可验证、可追溯、可继续改进的成果：

```text
Goal
  ↓
Context / Sources
  ↓
Plan / Research Design
  ↓
Execution
  ↓
Policy / Approval
  ↓
Validation
  ↓
Artifact
  ↓
Ledger / Experience
  ↓
Completion / Resume / Learning
```

核心判断不是“模型回答得像不像”，而是：

> **事情是否真正完成，完成过程是否可信，以及有效方法能否被安全复用。**

---

## 2. 四项核心能力

### 2.1 日常办公

范围包括：

- DOCX / XLSX / PPTX / PDF / Markdown 等文档与文件；
- 文档创建、修改、整理、比较和格式转换；
- 表格读取、整理、计算和交付；
- PDF 阅读、提取、比较和处理；
- 邮件、消息、会议材料和资料整理；
- 批量文件处理和轻量自动化；
- 正式办公成果的预览、验证和版本管理。

目标闭环：

```text
读取 → 理解 → 修改 / 创建 → 验证 → 预览 → 交付
```

日常办公不意味着建设完整 Office 套件；Delta 优先完成任务和交付成果，而不是复制 Word、Excel 或 PowerPoint 的全部编辑器能力。

**成品标准。** Delta 的办公输出是交付给人使用的成果，必须做到"可直接使用"，而不只是"能打开"。DOCX、PPTX、XLSX 的生成与修改至少满足：

- 使用模板与样式体系（标题层级、正文、表格、页眉页脚、页码），而不是仅依赖默认样式；
- 支持嵌入图片与统计图表；图表遵循统一的图表规范（见 ADR-0080 修订），包括字体、配色、坐标轴标注与样本量；
- 版式要素可控：分页、目录、表格列宽与对齐、图表尺寸；
- 交付前完成两项检查：OOXML 结构校验，以及渲染为 PDF 或 PNG 后的可视检查；
- 每次生成记录来源数据、模板版本与输出哈希，保证成果可追溯。

Delta 不因此复制编辑器的全部功能，但成品质量不得降低。

**生成引擎（决定）。** DOCX、PPTX、XLSX 的版式生成由 Python Office Worker 完成，使用 python-docx、python-pptx 与 openpyxl。Worker 与 Explore Pack 共用随应用打包的解释器和签名流程。Rust 核心保留全部权威：审批、台账、来源记录与结构校验。Rust 侧现有的 OOXML 写入模块不再作为成品生成路径，只保留为最小回退，其范围另行评估。

### 2.2 研究分析

“研究分析”取代旧一级名称“数据分析”。

原因是 Delta 的目标已经超出对现有数据做统计，而是覆盖：

```text
研究问题
  ↓
假设 / 目标 / 约束
  ↓
试验设计
  ↓
序贯试验
  ↓
数据采集 / 导入 / 清洗
  ↓
统计分析 / 建模 / 可视化
  ↓
结果解释 / 不确定性判断
  ↓
下一轮试验 / 停止判断
  ↓
确认
  ↓
正式研究报告
```

最低能力范围：

> Foundation 已按 ADR-0081 移除 R 统计；Python Explore Pack 已实现，其结果属于探索性分析。Suite Validate Pack 的正式报告资格取决于独立验证证据。以下能力范围仍是长期产品目标。

#### 数据准备与探索

- 数据导入、字段和类型检查；
- 完整性检查；
- 缺失值、异常值和重复数据；
- 描述统计；
- 分布、趋势和探索性可视化。

#### 统计推断与建模

- 参数 / 非参数检验；
- t test / ANOVA / 卡方；
- 相关与线性 / 多元回归；
- 模型诊断、残差和假设前提；
- 置信区间、效应量和实际意义解释；
- 时间趋势和分组比较；
- 任务确有需要时扩展更专业模型。

#### 试验设计 DOE

- 研究问题和响应变量定义；
- 因素、水平与范围；
- 样本量 / 功效；
- 随机化与区组；
- 全因子 / 部分析因；
- 筛选设计；
- 响应面；
- 最优设计；
- 主效应、交互作用和模型诊断。

#### 序贯试验设计

序贯设计从第一版研究分析能力模型中就必须存在，不作为后期高级附加项。

至少支持：

- 首轮最小信息设计；
- 中期分析；
- 当前已知 / 未知判断；
- 模型更新；
- 信息缺口识别；
- 下一批试验推荐；
- 因素范围收缩 / 扩展；
- 允许时引入新因素；
- 预先声明的可调整范围；
- 停止规则；
- 最终确认设计。

每一轮都要能够回答：

```text
现在知道了什么？
还有什么不确定？
下一组试验最值得做什么？
什么时候可以停止？
```

系统可以提出建议，但不得在没有明确人类控制的情况下自动改变研究目标、扩大权限或悄悄重写停止标准。

#### 研究报告

最终交付应能够形成：

- 数据说明；
- 方法和设计；
- 图表；
- 统计结果；
- 结果解释；
- 不确定性与局限；
- 结论；
- 后续试验建议；
- 正式 DOCX / PDF / XLSX 等成果。

### 2.3 内容创作

内容创作面向个人和自媒体完整生产链，而不只是“AI 写文章”。

```text
选题
  ↓
资料研究 / 事实核查
  ↓
结构 / 脚本
  ↓
写作 / 编辑
  ↓
图文 / 图片 / 视频资产
  ↓
多平台适配
  ↓
发布准备
  ↓
效果数据
  ↓
复盘 / 下一轮优化
```

能力包括：

#### 选题与研究

- 热点和主题发现；
- 受众判断；
- 标题与系列策划；
- 内容日历；
- 网页和资料研究；
- 来源、事实和引用管理。

#### 文本

- 长文、短文、公众号、博客、社交媒体；
- 口播稿、视频脚本和说明文字；
- 编辑、压缩、扩写和风格统一；
- 一稿多发和平台化改写。

#### 图文与图片

- 图文笔记；
- 信息卡片；
- 长图；
- 封面；
- 信息图；
- 数据图解；
- 图片生成、编辑、裁切和尺寸适配。

#### 视频

- 短视频脚本；
- 分镜；
- 字幕稿；
- 图文转视频；
- 轻量 AI 视频生成 / 处理；
- 图片转视频；
- 素材组织；
- 封面、标题和发布素材包。

Delta 负责工作流、来源、资产、版本和成果管理。专业图片 / 视频模型、编辑器和生成服务可以作为受控 Capability 接入，核心 Runtime 不建设重型媒体编辑器。

#### 发布与复盘

- Markdown / HTML / DOCX 等交付；
- 多平台格式适配；
- 摘要、标签和发布信息；
- 内容效果数据整理；
- 阅读、互动、传播和选题复盘。

### 2.4 Coding

Coding 面向真实项目任务，不另建 IDE 或核心 Runtime。

```text
理解代码库 → 定位问题 → 修改代码 → 运行工程检查 → 审查差异 → 交付变更
```

范围包括代码库理解、源文件和配置修改、终端命令、Git、构建、测试、代码审查与可追溯交付。工作必须留在用户授权的项目工作区，通过现有 Runtime、Capability、审批、沙箱和 Validation 完成。外部 Coding Agent 属于可选适配器，不能绕过 Delta 的 Trust 控制。

---

## 3. 产品边界

### 3.1 Coding 是统一工作方向

Delta 支持在用户授权的项目工作区内理解代码、定位实现、修改代码、运行项目检查、使用 Git 并交付可审查的变更。Coding 与办公、研究和创作共用同一 Runtime、工具体系、审批、来源、成果物及验证流程。

Delta 不复制完整 IDE，不另建代码审查平台、独立 Coding Agent 或核心 Runtime。编辑器、Git 客户端和外部 Coding Agent 可以作为受控的可选能力接入；它们不能绕过工作区授权、Runtime 审批和结果验证。

### 3.2 保留脚本能力（Scripting）

为完成四个工作方向，Delta 可以编写、执行、检查和修正：

- Python；
- PowerShell；
- Shell。

典型用途：

- 统计分析和绘图；
- Excel / CSV / PDF / DOCX 处理；
- Office 自动化；
- Coding 项目的构建、测试、代码生成和轻量脚本；
- 文件批处理；
- 图片和音视频处理；
- 可复用的小型任务脚本。

脚本与命令仍须经过现有 Capability 权限、审批和沙箱控制；Coding 不获得额外权限。

### 3.3 模型协议只保留两类

```text
OpenAI-compatible
Anthropic-compatible
```

不因为具体厂商新增第三类原生协议。

Provider 聚合、多 Key、权重、fallback、额度和复杂路由继续外置给兼容 Endpoint / AI Gateway。

### 3.4 一个主 Agent

四个产品方向不对应四个永久 Agent。

默认形态是一个 Delta 主 Agent，通过 Skills / Capabilities 组合完成任务。

只有真实使用证据证明独立 Agent 具有不可替代的权限、上下文或生命周期价值时，才考虑增加；不能把“多 Agent 数量”当能力增长指标。

---

## 4. 产品原则

### 4.1 本地优先

核心运行时、工作状态、密钥、审批、来源（Sources）、成果物（Artifacts）、记忆（Memory）、Skill 与 Learning 状态，默认保存在本地或用户明确控制的位置。

网络是能力，不是本地工作系统的前置依赖。

### 4.2 成果优先

对话只是交互方式。真实目标是交付物（Deliverable）。

典型成果包括：

- 文档 / 表格 / PDF / 演示；
- 数据集和图表；
- DOE / 序贯设计方案；
- 正式研究报告；
- 图文、图片、视频和内容素材；
- 可继续执行的任务状态。

### 4.3 人掌握后果

高后果动作统一通过 Trust / Policy / Approval。

模型、Skill、Worker、Automation 和 Learning 都不能天然获得所有权限。

### 4.4 可验证

“模型认为完成”不等于完成。

尽可能使用确定性事实检查：

- Artifact 存在；
- 格式有效；
- 数据结构正确；
- 必需字段 / 章节存在；
- 统计前提和输出可追踪；
- Citation 可定位；
- 预定义 Validation 通过。

### 4.5 可恢复

长任务可以暂停、等待、取消、重启和继续。

恢复不能重放已经提交的高后果副作用，也不能把状态不确定（uncertain）的动作当作成功。

### 4.6 可复盘

Delta 应能够回答：

- 用户目标是什么；
- 使用了哪些资料；
- 设计和方法是什么；
- 调用了哪些模型、工具和脚本；
- 哪些动作需要审批；
- 哪些数据和试验产生了结论；
- 哪一步失败或被用户实时调整（Steer）；
- 最终交付什么；
- 如何验证。

### 4.7 可进化但不可自扩权

允许改善方法，不允许自动扩大权限。

```text
能力可以进化
权限不能自行进化
```

---

## 5. 长期系统模块

Delta 不再使用旧的 Workspace / Orchestration / Learning / Source / Context / Execution / Storage 七层模型作为目标架构。

长期职责域为 **Experience、Runtime、Intelligence、Trust、Work、Capability、Automation、Storage、Platform**。职责边界、状态所有权、依赖方向与主要实现以 [`target-architecture.md`](architecture/target-architecture.md) 为唯一权威。Learning 是 Intelligence 的职责范围，不单列为顶层模块。

关键是：

> **按状态所有权、决策权、安全隔离、变化速度和独立演进能力划模块。**

完整定义见 `docs/architecture/target-architecture.md`。

---

## 6. Skill 与 Capability

### 6.1 Capability

Capability 是执行能力。

可能来自：

- Rust 原生工具（Native Tool）；
- 由 Python、PowerShell 与 Shell Worker 执行具体任务；
- MCP；
- 连接器（Connector）；
- 外部图片 / 视频 / Office / Research 服务。

Capability 必须服从统一 Run、Trust、Workspace Boundary、Artifact 和 Validation。

### 6.2 Skill

Skill 是主要扩展单位：

```text
Skill
├── metadata / version
├── instructions
├── workflow
├── required capabilities
├── permissions
├── validation
├── templates
└── optional scripts
```

例如：

- 稳定性趋势研究；
- 序贯处方优化；
- Excel 月报；
- 公众号技术文章；
- 五图图文笔记；
- 短视频素材包。

新增重复工作优先考虑 Skill，不优先增加 Runtime、常驻服务或专用 Agent。

### 6.3 Foundation 与行业扩展

通用能力放在 Delta Foundation（本仓库）；行业能力放在 `fongap-labs/delta-suite`，只通过公开契约接入。

- **Foundation**：Office 读写、报告渲染、数值溯源、研究记录等不含行业规则的能力；探索性分析由 Python Explore Pack 提供（ADR-0079、ADR-0080）。
- **Suite**：行业 Skill、可报告统计与试验设计（Validate Pack，R 4.6.0）、报告模板和校验规则集（ADR-0080、ADR-0081）。

第一个行业方向是**制剂 / CMC 研究分析**（稳定性与货架期、溶出曲线比较、处方与工艺 DOE、研究报告）。行业名称、法规条款和行业流程不进入 Foundation 的 Authority 逻辑。

相关决策：ADR-0054（统计引擎，已接受；其 Foundation 部分已由 ADR-0081 取代）、ADR-0055（数值溯源，已接受）、ADR-0056（研究记录，已接受）、ADR-0057（工作区敏感度与模型出境，已接受）、ADR-0061（出境档位覆盖网页搜索、MCP 与连接器，已接受）、ADR-0079（分析保证等级）、ADR-0080（分析运行时包）、ADR-0081（Foundation 移除 R 统计）。

---

## 7. Learning 与自我进化

学习闭环：

```text
Run
 ↓
Artifact / Validation
 ↓
用户修改 / 采用 / 拒绝
 ↓
Experience
 ↓
Pattern / Failure Memory
 ↓
Skill Candidate
 ↓
Replay / Evaluation
 ↓
Promote / Reject / Rollback
```

可以学习：

- 用户偏好及其原因；
- 哪种工作方法成功；
- 哪种方法失败；
- 可靠脚本和模板；
- 报告结构；
- 工具选择；
- Skill 版本效果。

不允许 Learning 自动修改：

- Runtime authority；
- Policy / Approval；
- Risk level；
- Secrets access；
- Network / Sandbox boundary；
- Ledger / Validation authority。

Skill 的自动晋级必须有证据、Evaluation 和明确治理；高后果领域默认需要用户确认。

---

## 8. 语言与进程边界

### 8.1 核心产品语言

目标只保留：

```text
Rust + TypeScript
```

TypeScript = Experience（体验层）。

Rust = Runtime、Intelligence、Trust、Work、Capability Host、Automation 与 Storage 的核心实现。Learning 属于 Intelligence；Platform 适配器按具体边界实现。

### 8.2 Python / R / PowerShell / Shell

这些是任务执行语言，不是 Delta 核心架构 Authority。

R 只用于 Suite 的 Validate Pack；Foundation 不包含 R 统计（ADR-0081）。正式成果中的统计数字由 Suite 的 R 方法包计算。

Worker 必须满足：

- 限定范围的输入（scoped input）；
- 限定范围的输出与暂存区（scoped output / staging）；
- 超时与取消（timeout / cancel）；
- 进程监管（process supervision）；
- 最小权限（least privilege）；
- 网络授权（network grant）；
- 结构化结果（structured result）；
- 无核心数据库写权限；
- 无 Session / Run / Approval 的权威。

### 8.3 模块化单体

核心默认是一个本地 Rust Runtime，不因为九个逻辑职责域创建九个进程。

没有真实隔离、崩溃容错或生态要求时，不引入本地微服务。

---

## 9. 工作事实模型

短中期不引入未经真实任务证明的 WorkItem 抽象。

继续围绕稳定对象：

```text
Workspace
  ├── Session
  │    ├── Messages
  │    └── Runs
  ├── Sources / Citations
  └── Artifacts / Versions / Validation
```

基本语义：

- **Session**：工作上下文；
- **Run**：一次可恢复、可审计执行；
- **Source**：工作依据；
- **Citation**：结论与证据位置关系；
- **Artifact**：工作成果；
- **Validation**：成果和执行事实的确定性检查；
- **Ledger**：运行事实。

只有真实使用反复证明 Session 上方需要新的长期工作对象时，再新增抽象。

---

## 10. 开发过滤器

任何新能力进入主线前必须回答：

1. 它直接改善**日常办公、研究分析、内容创作或 Coding**中的哪一个真实工作环节？
2. 它属于九个长期职责域中的哪一个？
3. 谁拥有状态和最终 Authority？
4. 是否可以作为 Skill / Capability，而不扩张 Runtime？
5. 是否增加了不必要的新进程、新服务、新协议或新 Agent？
6. 是否绕过 Trust / Work / Validation？
7. 能否恢复、审计、验证和回滚？

如果不能明确回答，就不进入产品主线。

---

## 11. 长期成功标准

Delta 的成功不按：

- Agent 数量；
- Provider 数量；
- Skill 数量；
- Rust 百分比；
- 自动化数量；

判断。

真正指标是：

- 四个产品方向是否能可靠完成；
- 研究分析是否能够从问题和设计走到报告，而不只处理已有数据；
- 用户是否可以实时修正长期任务；
- Artifact 是否真实、可验证、可追溯；
- 高后果动作是否始终由人掌握；
- 系统能否从真实使用中形成更有效的 Skills，同时不自动扩大权限；
- 架构是否长期保持简单、稳定和可维护。

> **长期、稳定、高效、安全、敏捷，是 Delta 所有产品和架构选择的共同过滤器。**
