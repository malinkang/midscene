# @midscene/android-playground

See <https://midscenejs.com/android-getting-started.html#try-playground-no-code>.

Android sessions include a Journey panel when the connected device exposes the
Journey action space. The panel selects `Hybrid`, `CLI`, or `AI`, compiles and
validates XML, runs or stops a suite, displays live step status, and links to
the generated Midscene reports.

The package also exposes a recording-only sidecar for CI hosts:

```bash
MIDSCENE_JOURNEY_ROOT="$PWD" \
  midscene-android-recording-sidecar
```

`POST /api/recording/start` creates a dedicated headless scrcpy stream, so MP4
recording does not depend on a browser keeping the Playground preview open.
The output path must remain below `MIDSCENE_JOURNEY_ROOT`.
