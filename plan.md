# Android CLI-only Journey 开发计划

## 目标

Journey 自动化只使用 Android CLI 与参数化 ADB，不再调用 Midscene AI、
Codex 或其他模型。`*.journey.xml` 是唯一需要编写、审查和提交的测试配置；
运行时直接把 XML 确定性解析为内存步骤，不生成或维护 YAML、JSON IR、hash
缓存和编译产物。

Midscene 仅保留非 AI 基础设施：Playground 实时设备画面、运行/停止控制、
截图、scrcpy 录屏、HTML/JSON 报告和静态报告入口。

```mermaid
flowchart LR
    XML["Journey XML 唯一来源"] --> Parser["确定性 Parser"]
    Parser --> Validate["Schema 与 selector 校验"]
    Validate --> Runner["Android Journey Runner"]
    Runner --> Layout["android layout"]
    Runner --> ADB["参数化 ADB"]
    Runner --> Screenshot["android screen capture"]
    Runner --> Report["Midscene HTML/JSON 报告"]
    Runner --> Recording["scrcpy MP4"]
    Report --> Playground["Playground 查看"]
    Recording --> Playground
```

## 单一配置格式

继续使用现有 Journey XML：

```xml
<journey name="Wallet smoke">
  <description>Checks deterministic navigation.</description>
  <actions>
    <action type="launch">Launch the app.</action>
    <action type="tap" by="text" target="Wallet">Tap Wallet.</action>
    <action type="assert" mode="visibleAny" values="Available Balance|Cash Out">
      Verify Wallet content.
    </action>
  </actions>
</journey>
```

常见 launch、tap、input、press、swipe、wait、assert 语句继续支持无属性的
确定性识别。无法由固定语法可靠解释的步骤必须在同一个 `<action>` 上补充结构化
属性，不增加第二个配置文件：

- `type`: `launch | tap | input | press | swipe | assert | wait`
- `by`: `resourceId | contentDescription | text | textContains | textRegex | className`
- `target`: selector 值
- `ordinal`: 多节点匹配时使用的从 0 开始序号
- `mode`: `appAlive | visibleAny | visibleAll | notVisible | withinScreen`
- `values`: 使用 `|` 分隔的断言值
- `input`: 输入文本；敏感值不得直接写入仓库
- `key`: `back | home | recent`
- `direction`: `up | down | left | right`
- `durationMs`、`timeoutMs`
- `optional`: selector 不存在时记录 `SKIPPED`，不影响后续步骤
- `destructive`: 必须显式开启授权才能执行
- `sensitive`: 报告脱敏并关闭该步骤截图
- `evidence`: 成功时保留前后截图

显式属性优先于自然语言推断。XML 校验遇到未知属性组合、无法确定解析的动作、
重复 selector 未提供 `ordinal`、非法正则或缺少必要字段时直接失败。

## 公共接口

移除：

- `JourneyEngine` 与 `midscene | hybrid` 选择
- AI Journey Compiler 与 `compile` 命令
- `midscene.journey.yml`
- `compiled/*.json`
- source hash/compiler version 校验
- AI Token 配置、统计和视觉回退
- Playground 的 AI compile、Hybrid/CLI/AI 控件

保留并简化 CLI：

```bash
midscene-android journey validate \
  --journeyDir app/src/journeysTest \
  --source "*.journey.xml"

midscene-android journey run \
  --journeyDir app/src/journeysTest \
  --source "*.journey.xml" \
  --apk app/build/outputs/apk/debug/app-debug.apk \
  --packageName com.example.app \
  --activity .MainActivity \
  --reportOutput build/midscene-journeys \
  --recordVideo true \
  --recordingEndpoint http://127.0.0.1:5801
```

命令参数提供默认值，CI 可用环境变量覆盖。APK、设备、包名、Activity 和报告
目录属于运行环境，不再要求业务仓库维护额外 YAML。

## 模块调整

### Midscene Android

- `xml.ts`: 解析 action 文本和显式结构化属性。
- `compiler.ts`: 改为纯确定性内存转换；不导入模型 API，不写 artifact。
- `types.ts`: 删除 AI/Hybrid、compiler metadata 和 AI usage；增加 `textRegex`、
  `withinScreen`、`optional`。
- `runner.ts`: 固定 Android CLI 执行；可选步骤缺失时 `SKIPPED`，真正失败后
  后续步骤仍为 `SKIPPED`。
- `service.ts`: 直接发现、解析、校验、运行 XML。
- `cli.ts`: 只保留 `journey validate/run`。
- 删除 `config.ts`、`artifact.ts`、`playground-actions.ts` 中的编译/AI配置逻辑，
  将 Playground action 改为目录参数。

### Playground 与报告

- Journey 面板只保留目录、source、Validate、Run、Stop。
- 删除引擎选择、AI compile 和 destructive 之外的模型配置。
- 报告固定显示 `Android CLI`，保留 selector、命令、耗时、状态、截图和视频。
- 保留 headless recording sidecar 与真实路径隔离。

### RewardWall

- 只提交 `app/src/journeysTest/*.journey.xml`。
- 删除 `midscene.journey.yml` 和 `app/src/journeysTest/compiled/`。
- 为当前 Journey 的模糊/视觉步骤增加确定性 action 属性；可以用 bounds 证明的
  “未裁切”改成 `withinScreen`，无法通过 UI Tree 证明的颜色/主观视觉检查移除。
- shadow CI 不再需要 `CODEX_API_KEY`、模型名称、Base URL、force stream 或
  engine 变量。
- CI 直接向 Runner 传 Journey 目录、APK、包名、Activity、报告和录屏参数。

## 安全边界

- IR 不持久化，但运行时步骤仍必须通过 Zod Schema。
- 所有进程调用继续使用 `execFile`/`spawn` 参数数组，XML 不能携带 shell 命令。
- 点击前校验中心点或 bounds 位于 `adb shell wm size` 返回的屏幕范围内。
- 重复匹配无 ordinal 时失败，不随机点击。
- `destructive=true` 默认拒绝执行；真实提现只允许 protected 手动 Job。
- `sensitive=true` 时脱敏指令、输入、selector 结果、错误和命令，并禁止截图。
- Playground/录屏输入路径继续做真实路径 containment。

## 实施步骤

1. 更新 XML Schema 与纯确定性解析器，删除模型依赖和 artifact/config 层。
2. 简化 Runner、CLI、Service、报告字段和单元测试。
3. 简化 Playground Journey 面板和 Android Playground action 注册。
4. 迁移 RewardWall 12 个 XML，删除 YAML/compiled IR/模型 CI 配置。
5. 更新双语文档、CI 策略、报告聚合和 Device Host 版本固定。
6. 运行 Midscene lint、类型检查、相关包测试/构建与 RewardWall 安全、Lint、APK
   构建、XML 校验和本地报告验证。

## 验收标准

- 仓库中搜索不到 Journey 的 `midscene`/`hybrid` engine、AI compiler、AI Token
  配置和视觉 fallback。
- RewardWall 只维护 12 个 Journey XML，不存在 Journey YAML 或 compiled JSON。
- 在清空所有模型 API Key 的环境下，`journey validate` 和严格测试均可运行。
- 每个 XML action 都能在设备操作前确定性解析；无法解析时 validate 失败。
- Android CLI/ADB 命令、selector、状态、耗时、截图和 MP4 仍进入 Midscene 报告。
- Playground 可以选择 XML、运行、停止并打开报告，不显示任何 AI/engine 控件。
- 破坏性、敏感、越界、重复 selector、取消和录屏异常路径继续有测试覆盖。

## 明确取舍

- 不再支持依赖截图语义理解的任意自然语言操作。
- 不再做颜色、美观、相对布局等纯视觉 AI 断言；可量化的屏幕 bounds 检查保留。
- XML 需要比原先更明确，但只维护这一份文件，换取零模型调用和可重复执行。
- Midscene 自身其他产品能力仍可使用 AI；本计划只移除 Android Journey 路径的
  AI，不删除整个 Midscene 项目的模型基础设施。
