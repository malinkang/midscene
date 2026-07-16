# @midscene/android

Android automation library for Midscene, providing AI-powered testing and automation capabilities for Android devices.

See <https://midscenejs.com/android-introduction.html>.

## Android Journey XML

The Android package can compile the existing natural-language Journey XML
format into reviewable JSON IR, validate that the IR still matches the source,
and execute it with one of three engines:

- `android-cli`: deterministic UI Tree selectors and parameterized ADB input;
  no model call is made at runtime.
- `midscene`: every step uses the original Midscene visual agent.
- `hybrid`: deterministic execution first, with a per-step Midscene fallback
  for WebView, Canvas, visual assertions, and ambiguous targets.

```bash
midscene-android journey compile --config midscene.journey.yml
midscene-android journey validate --config midscene.journey.yml
midscene-android journey run --config midscene.journey.yml --engine hybrid
```

CI should run only `validate` and `run`. Commit compiled IR with the XML source;
the validator rejects stale source hashes and compiler versions. Destructive
steps are blocked unless `--allowDestructive=true` is explicitly supplied.

Example configuration:

```yaml
source:
  root: app/src/journeysTest
  files: ["*.journey.xml"]
compile:
  useAI: true
execution:
  engine: hybrid
  compiledDir: app/src/journeysTest/compiled
  fallback: step
  packageName: com.example.app
  activity: .MainActivity
  apk: app/build/outputs/apk/debug/app-debug.apk
  installMode: once
  timeoutMs: 15000
  allowDestructive: false
  maxAiTokensPerStep: 20000
  maxAiTokensPerJourney: 120000
report:
  output: build/midscene-journeys
  screenshots: failure-and-key-steps
  recordVideo: true
  recordingEndpoint: http://127.0.0.1:5801
```

Steps marked `sensitive` never capture before, after, or failure screenshots,
and their instruction and input value are redacted from live state, JSON, and
HTML reports. AI compilation cannot lower a deterministic `destructive` or
`sensitive` classification, and sensitive steps cannot fall back to the visual
agent. Token budgets fail the affected step and are reported with the measured
usage.

See the [Android Journey guide](../../apps/site/docs/en/android-journey.mdx)
for Playground setup, CI migration, security rules, and troubleshooting.
