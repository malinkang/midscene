# @midscene/android

Android automation library for Midscene, providing testing and automation
capabilities for Android devices.

See <https://midscenejs.com/android-introduction.html>.

## Android Journey XML

Android Journeys use `*.journey.xml` as their only authored configuration.
The runner parses XML into validated in-memory steps and executes them with
Android CLI and parameterized ADB commands. Journey validation and execution do
not call an AI model, create compiled JSON, or require model credentials.

```xml
<journey name="Wallet smoke">
  <actions>
    <action type="launch">Launch the app.</action>
    <action type="tap" by="text" target="Wallet">Tap Wallet.</action>
    <action type="assert" mode="visibleAny" values="Balance|Cash Out">
      Verify Wallet content.
    </action>
  </actions>
</journey>
```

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

Selectors support `resourceId`, `contentDescription`, `text`, `textContains`,
`textRegex`, `className`, and a zero-based `ordinal`. Ambiguous matches fail
closed. `optional="true"` skips only a missing selector; it does not hide an
ambiguous match or another execution error.

Destructive steps require `--allowDestructive true`. Sensitive steps redact
their instruction, input, match, errors, and commands and disable all step
screenshots. The runner keeps Midscene HTML/JSON reports, screenshots, scrcpy
recording, live Playground status, and cancellation controls.

See the [Android Journey guide](../../apps/site/docs/en/android-journey.mdx)
for the complete XML attributes, Playground setup, security rules, and CI use.
