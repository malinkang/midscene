# Android CLI 与 Midscene 融合开发计划

## 目标

保留现有 Android Journey XML 作为唯一测试用例来源，不转换、不重复维护 Midscene YAML。新增统一 Journey IR 和可插拔执行器，由 Android CLI/ADB 负责低成本确定性操作，Midscene 继续提供 AI 兜底、Playground、实时设备画面和测试报告。

默认使用 `hybrid`：优先解析 UI Tree 并通过 Android CLI/ADB 执行；无法可靠定位的 WebView、Canvas、复杂视觉判断等步骤，单步回退到 Midscene。CI 只执行已编译且已审查的 IR，不在运行时隐式调用 AI。

## 范围边界

### 本期包含

- 保留 Android Journey XML，不要求业务仓库重写为 Midscene YAML。
- 在 Midscene Android 包内新增 Journey 编译器、统一 IR、三种执行引擎和 CLI。
- 复用 Midscene Playground 的设备画面、运行控制和报告入口。
- 复用 Midscene 报告，补充 CLI/AI 实际引擎、selector、ADB 证据、Token、截图和录屏。
- 先以 RewardWall 作为接入样板，完成真机、GitLab CI、Pages 报告和渐进式迁移。

### 本期不包含

- 不废弃或改写 Midscene 原有 YAML Player、`aiAct`、Web 自动化能力。
- 不在首版实现 Figma 截图像素级 UI 对比。
- 不允许模型在 CI 中自动修改、重新编译或提交测试用例。
- 不开放任意 shell/ADB 命令；只执行 IR Schema 中明确允许的动作。
- 不把真实账号、Token、签名凭据和模型密钥写入 XML、IR、报告或仓库。

```mermaid
flowchart LR
    XML["Android Journey XML"] --> Parser["XML Parser"]
    Parser --> Cache{"IR 缓存有效?"}
    Cache -->|否| Compiler["AI 编译 + Schema 校验"]
    Cache -->|是| Runner["Journey Runner"]
    Compiler --> IR["可审查 Journey IR"]
    IR --> Runner
    Runner --> Engine{"engine"}
    Engine -->|android-cli| CLI["UI Tree + Android CLI/ADB"]
    Engine -->|midscene| AI["Midscene Agent"]
    Engine -->|hybrid| Hybrid["CLI 优先 / 单步 AI 回退"]
    CLI --> Report["Midscene ExecutionDump"]
    AI --> Report
    Hybrid --> Report
    Report --> Playground["Playground 实时状态"]
    Report --> HTML["HTML 报告、截图、JSON"]
    Report --> Video["第二阶段 MP4 录屏"]
```

## 公共接口

- 新增 `JourneyEngine = 'midscene' | 'android-cli' | 'hybrid'`，默认 `hybrid`；严格 `android-cli` 模式遇到不支持或定位不唯一时直接失败。
- 新增 `JourneyCase`、`JourneyStep`、`JourneySelector`、`JourneyStepResult`，结果状态统一为 `PASSED | FAILED | SKIPPED`。
- `JourneyStepResult` 记录 `engineUsed`、`matchedBy`、节点/坐标、ADB 命令、前后截图、耗时、失败原因、AI 用量和录像时间点。
- 新增 CLI：
  - `midscene-android journey compile --config midscene.journey.yml`
  - `midscene-android journey validate --config midscene.journey.yml`
  - `midscene-android journey run --config midscene.journey.yml [--engine ...]`
- 配置文件包含 `source.files`、`execution.engine/deviceId/compiledDir/fallback`、`report.output/screenshots/recordVideo`。
- 编译结果保存到 `docs/tests/journeys/compiled/`，记录 XML SHA-256、Schema 版本和编译器版本；XML 变化后 CI 校验必须失败并提示重新编译。

## 模块落点

- `packages/android/src/journey/`：XML Parser、IR Schema、Compiler、Selector、Runner、三种 Engine、证据采集和报告适配。
- `packages/android/src/cli.ts`：注册 `journey compile/validate/run` 命令及参数校验。
- `packages/android-playground/`：设备会话、独立 scrcpy 录屏 sidecar 和录屏状态 API。
- `packages/playground-app/`：Journey 面板、引擎选择、运行/停止、实时步骤状态和报告链接。
- `packages/core/` 与 `apps/report/`：ExecutionDump 扩展及 Journey 步骤详情展示。
- RewardWall `docs/tests/journeys/`：XML 用例及已审查 IR；`tools/ci/`：兼容包装脚本；`.gitlab-ci.yml`：shadow/release Job。

执行层使用依赖注入隔离 Android CLI、ADB、Midscene Agent、截图和录屏，单元测试使用 fake process/device，不依赖真机和模型。

## 实施步骤

### 1. Journey 编译层

- 在 Midscene Android 包内增加 XML 解析、Zod Schema、IR 编译和缓存校验。
- 编译器先匹配 launch、tap、assert、input、back、swipe、wait 等确定性语法，再让现有 Midscene 模型处理剩余自然语言。
- IR selector 支持 `resourceId`、`contentDescription`、精确/包含文本、class、ordinal 和备选 selector；多节点匹配且未指定 ordinal 时禁止猜测。
- CI 只允许 `validate + run`；模型仅在开发机或 Playground 显式点击“重新编译”时调用。

### 2. 执行引擎

- `android-cli` 执行器通过 `android layout --pretty` 获取 JSON UI Tree，通过 `android run` 启动应用，通过 `android screen capture` 获取证据截图。
- 点击、输入、滑动、Back/Home 等使用参数化 `adb -s <serial> shell input ...`；所有进程使用 `spawn/execFile`，禁止字符串拼接执行 shell。
- `hybrid` 仅在 UI Tree 缺失、selector 无法唯一匹配或步骤被标记为视觉步骤时调用 Midscene；回退范围限制为当前步骤。
- 默认禁止 IR 执行任意 `adb shell`；提现等破坏性步骤必须标记 `destructive`，并要求 `--allow-destructive`。

### 3. Midscene 报告与 Playground

- 增加 `JourneyReportSession`，每个 Journey 对应一个 `ExecutionDump`，每个 `<action>` 对应一个可展开的 task。
- 扩展报告 UI 展示步骤状态、实际引擎、selector 匹配证据、命令、耗时、AI Token、失败原因及前后截图。
- Android Playground 增加 Journey 面板：XML 选择、编译状态、`midscene/android-cli/hybrid` 分段选择、运行/停止、实时步骤状态和报告入口。
- 原有单条 `aiAct` Playground 和 Midscene YAML Player 保持兼容；首版不把 Midscene YAML 接入 Journey IR。
- 截图默认策略为失败步骤必截，关键导航和断言步骤截成功图；报告输出采用 HTML 外部资源模式并同时生成 `journey-summary.json`。

### 4. 录屏

- 在现有 scrcpy H.264 转发链路增加 recording sink，通过 ffmpeg 无重编码封装为 MP4，不录音。
- Journey 开始时启动、结束或异常时 finalize；报告记录每步相对视频时间，并支持点击步骤跳转到对应画面。
- scrcpy/ffmpeg 不可用时不影响测试执行，报告明确显示 `recording unavailable`，不能伪装为成功录制。

### 5. RewardWall CI 迁移

- 在测试 Device Host 常驻部署并固定 Midscene fork commit，Runner 启动前校验版本，避免每次流水线重新安装。
- 新增 `midscene.journey.yml` 和编译 IR，先让非破坏性的 core flow 使用新旧执行器串行对比，并沿用真机 `resource_group` 防止设备竞争。
- 连续 3 次完整流水线结果一致后，将现有 Journey job 内部命令切换为新 Runner，保留当前 job 名、触发规则和 GitLab Pages 报告入口。
- Google 登录、WebView/H5 默认允许 hybrid 回退；真实提现仅在 protected release job 且显式允许破坏性测试时执行。
- 稳定一个发布周期后删除旧的脚本化分支，保留兼容包装脚本和迁移文档。

## 交付阶段与门槛

### Phase 1：编译器和严格 CLI

- 完成 XML -> IR、Schema、hash/version 校验和 `compile/validate/run` CLI。
- 支持 launch、tap、input、assert、wait、swipe、back 和截图。
- 门槛：纯 `android-cli` 用例在模型不可用时仍可重复通过，AI 调用次数和 Token 必须为 0。

### Phase 2：Hybrid 和报告

- 接入单步 Midscene fallback、统一步骤状态、Token/耗时统计、截图证据和 HTML/JSON 报告。
- 门槛：CLI 失败只能回退当前步骤；主失败之后剩余步骤必须是 `SKIPPED`；报告可定位失败原因和实际执行引擎。

### Phase 3：Playground 和录屏

- 增加 Journey 面板、实时状态、取消能力、独立 scrcpy 录屏 sidecar 和报告视频时间点。
- 门槛：不打开浏览器预览也能录制非空 MP4；设备断开、黑屏、ffmpeg 缺失时报告明确降级且不伪造成功。

### Phase 4：RewardWall Shadow CI

- 使用既有 APK artifact 和真机资源锁运行严格 CLI baseline 与非破坏性 hybrid smoke。
- 门槛：连续 3 次流水线结果稳定；报告、PNG、JSON、MP4 可从 GitLab Pages/Artifact 访问；shadow 失败不阻塞发布。

### Phase 5：正式切换

- 将常规冒烟迁移到新 Runner；release/tag 执行完整 Journey，破坏性流程只在 protected job 显式开启。
- 门槛：完整发布周期无误报回退，新旧结果一致后再移除旧执行分支。

## 测试与验收

- 单元测试覆盖 XML 格式错误、hash 失效、IR Schema、selector 优先级、重复节点、越界坐标、失败后步骤自动 `SKIPPED`。
- 使用假的 Android CLI/ADB 进程测试超时、设备断开、应用崩溃、黑屏截图、命令失败及敏感参数脱敏。
- 强制 AI Provider 抛错运行纯 `android-cli` 用例，证明有效 IR 下模型调用次数和 Token 均为零。
- 验证 hybrid 仅对失败步骤调用 Midscene，并在报告中准确区分 CLI 与 AI 的耗时和用量。
- 在测试 APK/模拟器执行 launch、tap、input、assert、back、WebView fallback 和报告快照测试。
- 在 RewardWall 远程真机完整执行首页、任务详情、Wallet、Cash Out、Me、Google 登录和受控提现流程。
- 验收标准：Playground 可实时观察运行；报告逐步可定位失败；XML 修改后旧 IR 被拒绝；CI 产物不包含 Token、账号或其他密钥。

## 可量化验收指标

- 确定性步骤 CLI 命中率不低于 90%，且不会因多节点匹配而随机点击。
- 常规提交 smoke 默认只运行已编译 IR，模型调用次数为 0；仅被明确标记的视觉步骤允许 AI。
- 同一 APK、设备状态和 IR 连续运行 3 次，步骤结果一致。
- 任一步骤失败后，报告在 1 个页面内展示原始指令、IR、实际引擎、耗时、截图和失败原因。
- 报告中 AI 用量按步骤统计，`prompt/completion/total` 与调用次数可追溯。
- Journey 取消后 10 秒内停止后续动作，并完成已有截图、日志和录屏文件收尾。
- 录屏文件可播放，步骤时间点误差不超过 2 秒；录屏失败不改变测试主结果。

## 风险与控制

- Android CLI 输出格式变化：集中适配并保留 fixture 契约测试，禁止业务 Runner 直接解析原始输出。
- UI Tree 对 WebView/Canvas 可见性有限：只允许当前步骤进入 Midscene fallback，不切换整个用例。
- 自然语言编译结果漂移：IR 必须提交审查，CI 通过 hash/version 强制使用已审查版本。
- 真机状态污染：每个 Journey 定义前置清理和后置恢复；GitLab 使用 `resource_group` 独占设备。
- AI 成本失控：默认严格 CLI，配置单次/单用例 Token 预算，超限直接失败并写入报告。
- 截图和报告泄露账号信息：支持敏感步骤禁截、文本脱敏和 artifact 有效期；CI 日志不打印输入值。
- 录屏影响稳定性：录屏作为独立 sidecar，失败只降级证据能力，不影响 Runner 主进程。

## 实施顺序

1. 先冻结 IR Schema、配置格式和报告字段，再实现 Parser/Compiler。
2. 完成严格 CLI 与零 Token 基线，确认确定性执行链路可靠。
3. 接入 Hybrid 单步回退及 Token 预算，不改变原有 Midscene Agent 行为。
4. 扩展报告，再增加 Playground 控制面和独立录屏。
5. 在 RewardWall 以 shadow job 对比，达到迁移门槛后再切换正式 CI。
6. 最后补齐双语文档、迁移说明、故障排查和公司级接入模板。

## 默认决策

- 首版只接入 Android Journey XML；Midscene YAML 保持原执行链路。
- 默认引擎为 `hybrid`，严格模式可配置为 `android-cli` 或 `midscene`。
- 编译 IR 提交仓库参与 MR 审查，CI 不依赖模型即可重复运行。
- 录屏在执行引擎和报告稳定后接入，但属于本计划最终交付范围。
- 实施时保留当前工作树中的既有修改，不覆盖尚未提交的模型配置相关文件。
- 开始编码前先以本文件为范围基线；任何会改变 XML 兼容性、CI 模型调用策略或破坏性测试边界的调整，都需要先更新计划并确认。
