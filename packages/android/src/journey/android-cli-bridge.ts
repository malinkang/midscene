import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {
  ExecFileJourneyCommandRunner,
  type JourneyCommandRunner,
  formatRecordedCommand,
} from './command-runner';
import {
  type AndroidLayoutNode,
  JourneySelectorError,
  flattenAndroidLayout,
  resolveJourneySelector,
} from './selector';
import type {
  JourneyExecution,
  JourneyMatchedNode,
  JourneySelector,
  JourneyStep,
} from './types';

function stdoutText(value: string | Buffer): string {
  return Buffer.isBuffer(value) ? value.toString('utf8') : value;
}

function parseJsonOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const starts = [trimmed.indexOf('{'), trimmed.indexOf('[')].filter(
      (index) => index >= 0,
    );
    const start = starts.length > 0 ? Math.min(...starts) : -1;
    if (start >= 0) return JSON.parse(trimmed.slice(start));
    throw new Error('android layout did not return JSON');
  }
}

function encodedInputText(value: string): string {
  if (/\r|\n|\0/.test(value)) {
    throw new Error('Journey input values cannot contain control characters');
  }
  return value.replace(/ /g, '%s');
}

function wait(durationMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

const LAYOUT_RETRY_INTERVAL_MS = 250;
const LAYOUT_MAX_ATTEMPTS = 3;

async function assertScreenshotHasVisiblePixels(image: Buffer): Promise<void> {
  const stats = await sharp(image).removeAlpha().stats();
  const visibleChannels = stats.channels.slice(0, 3);
  if (
    visibleChannels.length > 0 &&
    visibleChannels.every((channel) => channel.mean <= 1 && channel.stdev <= 1)
  ) {
    throw new Error('Android screenshot is blank or black');
  }
}

export interface AndroidCliBridgeOptions {
  execution: JourneyExecution;
  artifactDir: string;
  commandRunner?: JourneyCommandRunner;
  signal?: AbortSignal;
}

export class AndroidCliBridge {
  private readonly runner: JourneyCommandRunner;
  private readonly execution: JourneyExecution;
  private readonly artifactDir: string;
  private readonly signal?: AbortSignal;

  constructor(options: AndroidCliBridgeOptions) {
    this.runner = options.commandRunner ?? new ExecFileJourneyCommandRunner();
    this.execution = options.execution;
    this.artifactDir = options.artifactDir;
    this.signal = options.signal;
  }

  private adbArgs(args: string[]): string[] {
    return this.execution.deviceId
      ? ['-s', this.execution.deviceId, ...args]
      : args;
  }

  private async adb(
    args: string[],
    commands: string[],
    options: { binary?: boolean } = {},
  ) {
    const resolved = this.adbArgs(args);
    commands.push(formatRecordedCommand('adb', resolved));
    return this.runner.run('adb', resolved, {
      timeoutMs: this.execution.timeoutMs,
      encoding: options.binary ? 'buffer' : 'utf8',
      signal: this.signal,
    });
  }

  async layout(commands: string[]): Promise<AndroidLayoutNode[]> {
    for (let attempt = 1; attempt <= LAYOUT_MAX_ATTEMPTS; attempt += 1) {
      const args = ['layout', '--pretty'];
      if (this.execution.deviceId)
        args.push(`--device=${this.execution.deviceId}`);
      commands.push(formatRecordedCommand('android', args));
      const result = await this.runner.run('android', args, {
        timeoutMs: this.execution.timeoutMs,
        signal: this.signal,
      });
      try {
        return flattenAndroidLayout(parseJsonOutput(stdoutText(result.stdout)));
      } catch (error) {
        if (attempt === LAYOUT_MAX_ATTEMPTS) throw error;
        await wait(LAYOUT_RETRY_INTERVAL_MS);
      }
    }
    throw new Error('android layout retry loop ended unexpectedly');
  }

  async resolve(
    selector: JourneySelector,
    commands: string[],
    requireEnabled = false,
    timeoutMs = this.execution.timeoutMs,
  ): Promise<JourneyMatchedNode> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      try {
        return resolveJourneySelector(await this.layout(commands), selector, {
          requireEnabled,
        });
      } catch (error) {
        if (
          !(error instanceof JourneySelectorError) ||
          error.code !== 'NOT_FOUND' ||
          Date.now() >= deadline
        ) {
          throw error;
        }
        await wait(Math.min(300, Math.max(1, deadline - Date.now())));
      }
    }
  }

  async captureScreenshot(
    stepId: string,
    phase: 'before' | 'after' | 'failure',
    commands: string[],
  ): Promise<{ path: string; base64: string }> {
    const screenshotsDir = path.join(this.artifactDir, 'screenshots');
    await mkdir(screenshotsDir, { recursive: true });
    const screenshotPath = path.join(screenshotsDir, `${stepId}-${phase}.png`);
    const args = ['screen', 'capture', `--output=${screenshotPath}`];
    commands.push(formatRecordedCommand('android', args));
    try {
      await this.runner.run('android', args, {
        timeoutMs: this.execution.timeoutMs,
        env: {
          ...process.env,
          ...(this.execution.deviceId
            ? { ANDROID_SERIAL: this.execution.deviceId }
            : {}),
        },
        signal: this.signal,
      });
    } catch {
      const result = await this.adb(['exec-out', 'screencap', '-p'], commands, {
        binary: true,
      });
      const png = Buffer.isBuffer(result.stdout)
        ? result.stdout
        : Buffer.from(result.stdout, 'binary');
      await writeFile(screenshotPath, png);
    }
    const image = await readFile(screenshotPath);
    await assertScreenshotHasVisiblePixels(image);
    return {
      path: screenshotPath,
      base64: `data:image/png;base64,${image.toString('base64')}`,
    };
  }

  async launch(commands: string[]): Promise<void> {
    if (this.execution.apk) {
      const args = ['run', '--type', 'ACTIVITY', '--apks', this.execution.apk];
      if (this.execution.activity)
        args.push('--activity', this.execution.activity);
      if (this.execution.deviceId)
        args.push('--device', this.execution.deviceId);
      commands.push(formatRecordedCommand('android', args));
      await this.runner.run('android', args, {
        timeoutMs: Math.max(this.execution.timeoutMs, 60_000),
        signal: this.signal,
      });
      return;
    }
    if (!this.execution.packageName) {
      throw new Error(
        'execution.apk or execution.packageName is required for launch',
      );
    }
    await this.adb(
      [
        'shell',
        'monkey',
        '-p',
        this.execution.packageName,
        '-c',
        'android.intent.category.LAUNCHER',
        '1',
      ],
      commands,
    );
  }

  async tap(
    selector: JourneySelector,
    commands: string[],
    timeoutMs?: number,
  ): Promise<JourneyMatchedNode> {
    const matched = await this.resolve(selector, commands, true, timeoutMs);
    const { left, top, right, bottom } = matched.bounds;
    const { width, height } = await this.screenSize(commands);
    const validPoint =
      matched.pointOnly === true &&
      left === right &&
      top === bottom &&
      left >= 0 &&
      top >= 0 &&
      left < width &&
      top < height;
    const validBounds =
      matched.pointOnly !== true &&
      left >= 0 &&
      top >= 0 &&
      right > left &&
      bottom > top &&
      right <= width &&
      bottom <= height;
    if (
      ![left, top, right, bottom].every(Number.isFinite) ||
      (!validPoint && !validBounds)
    ) {
      throw new Error(
        `Matched node bounds [${left},${top}][${right},${bottom}] are outside Android screen ${width}x${height}`,
      );
    }
    const x = Math.round((left + right) / 2);
    const y = Math.round((top + bottom) / 2);
    await this.adb(['shell', 'input', 'tap', String(x), String(y)], commands);
    return matched;
  }

  async input(
    selector: JourneySelector,
    value: string,
    commands: string[],
    timeoutMs?: number,
  ): Promise<JourneyMatchedNode> {
    const matched = await this.tap(selector, commands, timeoutMs);
    await this.adb(
      ['shell', 'input', 'text', encodedInputText(value)],
      commands,
    );
    return matched;
  }

  async press(key: NonNullable<JourneyStep['pressKey']>, commands: string[]) {
    const keyCode = key === 'back' ? '4' : key === 'home' ? '3' : '187';
    await this.adb(['shell', 'input', 'keyevent', keyCode], commands);
  }

  async swipe(
    direction: NonNullable<JourneyStep['swipeDirection']>,
    commands: string[],
    durationMs = 400,
  ) {
    const { width, height } = await this.screenSize(commands);
    const points: Record<typeof direction, [number, number, number, number]> = {
      up: [width / 2, height * 0.75, width / 2, height * 0.25],
      down: [width / 2, height * 0.25, width / 2, height * 0.75],
      left: [width * 0.75, height / 2, width * 0.25, height / 2],
      right: [width * 0.25, height / 2, width * 0.75, height / 2],
    };
    await this.adb(
      [
        'shell',
        'input',
        'swipe',
        ...points[direction].map((value) => String(Math.round(value))),
        String(durationMs),
      ],
      commands,
    );
  }

  async screenSize(
    commands: string[],
  ): Promise<{ width: number; height: number }> {
    const result = await this.adb(['shell', 'wm', 'size'], commands);
    const matches = Array.from(
      stdoutText(result.stdout).matchAll(/(\d+)x(\d+)/g),
    );
    const match = matches.at(-1);
    if (!match) throw new Error('Unable to determine Android screen size');
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      throw new Error('Android screen size must be positive');
    }
    return { width, height };
  }

  async assert(
    step: JourneyStep,
    commands: string[],
  ): Promise<JourneyMatchedNode | undefined> {
    const assertion = step.assertion;
    if (!assertion) throw new Error('Missing assertion details');
    if (assertion.mode === 'appAlive') {
      if (this.execution.packageName) {
        const result = await this.adb(
          ['shell', 'pidof', this.execution.packageName],
          commands,
        );
        if (!stdoutText(result.stdout).trim()) {
          throw new Error(
            `App process is not running: ${this.execution.packageName}`,
          );
        }
      }
      const nodes = await this.layout(commands);
      const crashText = nodes.find((node) =>
        /(?:keeps stopping|isn't responding|has stopped)/i.test(
          node.text ?? '',
        ),
      );
      if (crashText)
        throw new Error(`System crash dialog is visible: ${crashText.text}`);
      return undefined;
    }

    if (assertion.mode === 'withinScreen') {
      const matched = await this.resolve(
        assertion.selector!,
        commands,
        false,
        step.timeoutMs,
      );
      const { width, height } = await this.screenSize(commands);
      const { left, top, right, bottom } = matched.bounds;
      const valid = matched.pointOnly
        ? left === right &&
          top === bottom &&
          left >= 0 &&
          top >= 0 &&
          left < width &&
          top < height
        : left >= 0 &&
          top >= 0 &&
          right > left &&
          bottom > top &&
          right <= width &&
          bottom <= height;
      if (!valid) {
        throw new Error(
          `Matched node bounds [${left},${top}][${right},${bottom}] are outside Android screen ${width}x${height}`,
        );
      }
      return matched;
    }

    const selectors = assertion.selector
      ? [assertion.selector]
      : (assertion.values ?? []).map((value) => ({
          strategy: 'textContains' as const,
          value,
          alternatives: [{ strategy: 'contentDescription' as const, value }],
        }));
    if (selectors.length === 0)
      throw new Error('Assertion has no selector or values');
    const deadline = Date.now() + step.timeoutMs;
    while (true) {
      const nodes = await this.layout(commands);
      const matches = selectors.map((selector) => {
        try {
          return resolveJourneySelector(nodes, selector);
        } catch (error) {
          if (
            error instanceof JourneySelectorError &&
            error.code === 'NOT_FOUND'
          ) {
            return undefined;
          }
          throw error;
        }
      });
      if (assertion.mode === 'visibleAny') {
        const match = matches.find(Boolean);
        if (match) return match;
      } else if (assertion.mode === 'visibleAll') {
        if (matches.every(Boolean)) return matches[0];
      } else {
        if (matches.some(Boolean)) {
          throw new Error('A forbidden element is visible');
        }
        return undefined;
      }

      if (Date.now() >= deadline) {
        if (assertion.mode === 'visibleAny') {
          throw new JourneySelectorError(
            'NOT_FOUND',
            `None of the expected values are visible: ${(assertion.values ?? []).join(', ')}`,
          );
        }
        throw new JourneySelectorError(
          'NOT_FOUND',
          `Not all expected values are visible: ${(assertion.values ?? []).join(', ')}`,
        );
      }
      await wait(Math.min(300, Math.max(1, deadline - Date.now())));
    }
  }
}
