import { createReportCliCommands } from '@midscene/core';
import { reportCLIError, runToolsCLI } from '@midscene/shared/cli';
import { AndroidMidsceneTools } from './agent-tools';
import {
  createAndroidJourneyCliCommands,
  normalizeJourneyCliArgv,
} from './journey/cli';

declare const __VERSION__: string;
const tools = new AndroidMidsceneTools();

runToolsCLI(tools, 'midscene-android', {
  stripPrefix: 'android_',
  version: __VERSION__,
  argv: normalizeJourneyCliArgv(process.argv.slice(2)),
  extraCommands: [
    ...createReportCliCommands(),
    ...createAndroidJourneyCliCommands(),
  ],
}).catch((e) => {
  process.exit(reportCLIError(e));
});
