import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { glob } from 'glob';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  AndroidJourneyRunner,
  type JourneyCase,
  JourneyCaseSchema,
  type JourneyCommandOptions,
  type JourneyCommandResult,
  type JourneyCommandRunner,
} from '../../src/journey';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1Z0AAAAASUVORK5CYII=',
  'base64',
);

class FakeCommandRunner implements JourneyCommandRunner {
  readonly calls: Array<{ command: string; args: string[] }> = [];

  constructor(
    private readonly layout: unknown | (() => unknown),
    private readonly options: {
      screenshot?: Buffer;
      failAdb?: boolean;
    } = {},
  ) {}

  async run(
    command: string,
    args: string[],
    _options?: JourneyCommandOptions,
  ): Promise<JourneyCommandResult> {
    this.calls.push({ command, args });
    if (command === 'adb' && this.options.failAdb) {
      throw new Error('adb: device disconnected');
    }
    const outputArg = args.find((arg) => arg.startsWith('--output='));
    if (command === 'android' && outputArg) {
      await writeFile(
        outputArg.slice('--output='.length),
        this.options.screenshot ?? ONE_PIXEL_PNG,
      );
      return { stdout: '', stderr: '' };
    }
    if (command === 'android' && args[0] === 'layout') {
      const layout =
        typeof this.layout === 'function' ? this.layout() : this.layout;
      return { stdout: JSON.stringify(layout) ?? '', stderr: '' };
    }
    if (command === 'adb' && args.includes('pidof')) {
      return { stdout: '1234\n', stderr: '' };
    }
    if (command === 'adb' && args.includes('size')) {
      return { stdout: 'Physical size: 1080x1920\n', stderr: '' };
    }
    return { stdout: '', stderr: '' };
  }
}

type JourneyStepInput = Omit<
  JourneyCase['steps'][number],
  'optional' | 'sensitive'
> & {
  optional?: boolean;
  sensitive?: boolean;
};

function journey(steps: JourneyStepInput[]): JourneyCase {
  return JourneyCaseSchema.parse({
    schemaVersion: 2,
    sourcePath: '/repo/core.xml',
    id: 'core',
    name: 'Core',
    steps,
  });
}

const execution = {
  deviceId: 'device-1',
  installMode: 'never' as const,
  packageName: 'com.example',
  timeoutMs: 1000,
  allowDestructive: false,
};
const report = {
  output: 'unused',
  screenshots: 'failure-only' as const,
  recordVideo: false,
};

describe('Android Journey runner', () => {
  it('removes stale artifacts before starting a repeated run', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const artifactDir = path.join(output, 'core');
    const staleArtifact = path.join(artifactDir, 'stale.png');
    await mkdir(artifactDir, { recursive: true });
    await writeFile(staleArtifact, ONE_PIXEL_PNG);

    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Wait 1 ms.',
          kind: 'wait',
          durationMs: 1,
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: new FakeCommandRunner({ nodes: [] }),
    });

    expect(result.status).toBe('PASSED');
    await expect(access(staleArtifact)).rejects.toThrow();
  });

  it('rejects an artifact id that escapes the report output', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    await expect(
      new AndroidJourneyRunner().run({
        journey: {
          ...journey([
            {
              id: 'action-001',
              originalInstruction: 'Wait 1 ms.',
              kind: 'wait',
              durationMs: 1,
              timeoutMs: 1000,
              destructive: false,
              evidence: false,
            },
          ]),
          id: '../outside',
        },
        execution,
        report,
        reportOutput: output,
        commandRunner: new FakeCommandRunner({ nodes: [] }),
      }),
    ).rejects.toThrow(/Unsafe Journey artifact id/);
  });

  it('runs strict Android CLI without an agent or AI call', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const commands = new FakeCommandRunner({
      nodes: [{ text: 'Wallet', bounds: '[0,0][100,100]', enabled: true }],
    });
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Tap the Wallet tab.',
          kind: 'tap',
          selector: { strategy: 'text', value: 'Wallet' },
          timeoutMs: 10,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: commands,
    });

    expect(result.status).toBe('PASSED');
    expect(result.steps[0].engineUsed).toBe('android-cli');
    expect(commands.calls.some((call) => call.args.includes('tap'))).toBe(true);
  });

  it('marks later steps skipped after a strict selector failure', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Tap Missing.',
          kind: 'tap',
          selector: { strategy: 'text', value: 'Missing' },
          timeoutMs: 10,
          destructive: false,
          evidence: false,
        },
        {
          id: 'action-002',
          originalInstruction: 'Tap Wallet.',
          kind: 'tap',
          selector: { strategy: 'text', value: 'Wallet' },
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: new FakeCommandRunner({ nodes: [] }),
    });
    expect(result.steps.map((step) => step.status)).toEqual([
      'FAILED',
      'SKIPPED',
    ]);
  });

  it('skips an optional missing selector and continues the Journey', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Tap an optional permission button.',
          kind: 'tap',
          selector: { strategy: 'text', value: 'Allow' },
          timeoutMs: 10,
          optional: true,
          destructive: false,
          evidence: false,
        },
        {
          id: 'action-002',
          originalInstruction: 'Wait 1 ms.',
          kind: 'wait',
          durationMs: 1,
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: new FakeCommandRunner({ nodes: [] }),
    });

    expect(result.status).toBe('PASSED');
    expect(result.steps.map((step) => step.status)).toEqual([
      'SKIPPED',
      'PASSED',
    ]);
    expect(result.steps[0].failureReason).toMatch(
      /optional selector not found/i,
    );
  });

  it('fails an optional selector when the match is ambiguous', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Tap Wallet.',
          kind: 'tap',
          selector: { strategy: 'text', value: 'Wallet' },
          timeoutMs: 10,
          optional: true,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: new FakeCommandRunner({
        nodes: [
          { text: 'Wallet', bounds: '[0,0][100,100]' },
          { text: 'Wallet', bounds: '[0,100][100,200]' },
        ],
      }),
    });

    expect(result.status).toBe('FAILED');
    expect(result.steps[0].status).toBe('FAILED');
    expect(result.steps[0].failureReason).toMatch(/matched 2 nodes/);
  });

  it('waits for a selector to appear within the step timeout', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    let layoutCalls = 0;
    const commands = new FakeCommandRunner(() => ({
      nodes:
        ++layoutCalls < 2
          ? []
          : [{ text: 'Wallet', bounds: '[0,0][100,100]', enabled: true }],
    }));
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Tap Wallet.',
          kind: 'tap',
          selector: { strategy: 'text', value: 'Wallet' },
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: commands,
    });

    expect(result.status).toBe('PASSED');
    expect(layoutCalls).toBe(2);
  });

  it('retries a transient non-JSON Android layout response', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    let layoutCalls = 0;
    const commands = new FakeCommandRunner(() =>
      ++layoutCalls < 2 ? undefined : { nodes: [] },
    );
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Verify the app stays open.',
          kind: 'assert',
          assertion: { mode: 'appAlive' },
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: commands,
    });

    expect(result.status).toBe('PASSED');
    expect(layoutCalls).toBe(2);
  });

  it('marks the current and remaining steps when a run is cancelled', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const abortController = new AbortController();
    abortController.abort();
    const commands = new FakeCommandRunner({ nodes: [] });
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Wait 1 second.',
          kind: 'wait',
          durationMs: 1000,
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
        {
          id: 'action-002',
          originalInstruction: 'Tap Wallet.',
          kind: 'tap',
          selector: { strategy: 'text', value: 'Wallet' },
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: commands,
      signal: abortController.signal,
    });

    expect(result.status).toBe('FAILED');
    expect(result.steps.map((step) => step.status)).toEqual([
      'FAILED',
      'SKIPPED',
    ]);
    expect(result.steps[0].failureReason).toMatch(/cancelled/i);
    expect(commands.calls).toHaveLength(0);
  });

  it('reports an ADB disconnect and skips later steps', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Launch Daily Earn.',
          kind: 'launch',
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
        {
          id: 'action-002',
          originalInstruction: 'Wait 1 ms.',
          kind: 'wait',
          durationMs: 1,
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
      ]),
      execution: { ...execution, apk: undefined },
      report,
      reportOutput: output,
      commandRunner: new FakeCommandRunner({ nodes: [] }, { failAdb: true }),
    });

    expect(result.steps.map((step) => step.status)).toEqual([
      'FAILED',
      'SKIPPED',
    ]);
    expect(result.steps[0].failureReason).toMatch(/device disconnected/);
  });

  it('fails appAlive when Android exposes a system crash dialog', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Verify the app stays open.',
          kind: 'assert',
          assertion: { mode: 'appAlive' },
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: new FakeCommandRunner({
        nodes: [{ text: 'Daily Earn keeps stopping', center: '[50,50]' }],
      }),
    });

    expect(result.status).toBe('FAILED');
    expect(result.steps[0].failureReason).toMatch(/crash dialog/i);
  });

  it('records a black screenshot as unavailable without masking a passed step', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const blackPng = await sharp({
      create: {
        width: 2,
        height: 2,
        channels: 3,
        background: { r: 0, g: 0, b: 0 },
      },
    })
      .png()
      .toBuffer();
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Wait 1 ms.',
          kind: 'wait',
          durationMs: 1,
          timeoutMs: 1000,
          destructive: false,
          evidence: true,
        },
      ]),
      execution,
      report: { ...report, screenshots: 'all' },
      reportOutput: output,
      commandRunner: new FakeCommandRunner(
        { nodes: [] },
        { screenshot: blackPng },
      ),
    });

    expect(result.status).toBe('PASSED');
    expect(result.steps[0].commands).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/screenshot before unavailable.*blank or black/i),
        expect.stringMatching(/screenshot after unavailable.*blank or black/i),
      ]),
    );
  });

  it('attaches scrcpy recording timestamps and video paths to the report result', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const start = vi.fn(async (outputPath: string) => ({
      outputPath,
      startedAt: Date.now() - 100,
    }));
    const stop = vi.fn(async () => ({
      outputPath: path.join(output, 'journey.mp4'),
      startedAt: Date.now() - 100,
      finishedAt: Date.now(),
    }));
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Wait 1 ms.',
          kind: 'wait',
          durationMs: 1,
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report: { ...report, recordVideo: true },
      reportOutput: output,
      commandRunner: new FakeCommandRunner({ nodes: [] }),
      videoRecorder: { start, stop },
    });

    expect(result.recordingStatus).toBe('recorded');
    expect(result.videoPath).toMatch(/journey\.mp4$/);
    expect(result.steps[0].videoPath).toBe('journey.mp4');
    expect(result.steps[0].videoTimestampMs).toBeGreaterThanOrEqual(0);
    expect(start).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('rejects tap bounds outside the real Android screen', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const commands = new FakeCommandRunner({
      nodes: [{ text: 'Wallet', bounds: '[-1,0][100,100]', enabled: true }],
    });
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Tap Wallet.',
          kind: 'tap',
          selector: { strategy: 'text', value: 'Wallet' },
          timeoutMs: 1000,
          destructive: false,
          sensitive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: commands,
    });

    expect(result.status).toBe('FAILED');
    expect(result.steps[0].failureReason).toMatch(/outside Android screen/);
    expect(
      commands.calls.some(
        (call) => call.command === 'adb' && call.args.includes('tap'),
      ),
    ).toBe(false);
  });

  it('checks that a selected element is fully within the Android screen', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Verify the progress is not clipped.',
          kind: 'assert',
          assertion: {
            mode: 'withinScreen',
            selector: { strategy: 'resourceId', value: 'progress' },
          },
          timeoutMs: 1000,
          destructive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: new FakeCommandRunner({
        nodes: [
          {
            resourceId: 'com.example:id/progress',
            bounds: '[20,100][1060,1800]',
          },
        ],
      }),
    });

    expect(result.status).toBe('PASSED');
    expect(result.steps[0].matchedBy?.resourceId).toContain('progress');
  });

  it('uses an Android CLI center point when full bounds are unavailable', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const commands = new FakeCommandRunner({
      nodes: [{ text: 'Wallet', center: '[540,960]', enabled: true }],
    });
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Tap Wallet.',
          kind: 'tap',
          selector: { strategy: 'text', value: 'Wallet' },
          timeoutMs: 1000,
          destructive: false,
          sensitive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: commands,
    });

    expect(result.status).toBe('PASSED');
    expect(
      commands.calls.some(
        (call) =>
          call.command === 'adb' &&
          call.args.slice(-3).join(' ') === 'tap 540 960',
      ),
    ).toBe(true);
  });

  it('rejects zero-sized bounds that are not an Android CLI center point', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const commands = new FakeCommandRunner({
      nodes: [{ text: 'Wallet', bounds: '[50,50][50,50]', enabled: true }],
    });
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: 'Tap Wallet.',
          kind: 'tap',
          selector: { strategy: 'text', value: 'Wallet' },
          timeoutMs: 1000,
          destructive: false,
          sensitive: false,
          evidence: false,
        },
      ]),
      execution,
      report,
      reportOutput: output,
      commandRunner: commands,
    });

    expect(result.status).toBe('FAILED');
    expect(result.steps[0].failureReason).toMatch(/outside Android screen/);
    expect(
      commands.calls.some(
        (call) => call.command === 'adb' && call.args.includes('tap'),
      ),
    ).toBe(false);
  });

  it('redacts sensitive input and suppresses every screenshot phase', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const secret = 'private-test-password';
    const commands = new FakeCommandRunner({
      nodes: [{ text: 'Password', bounds: '[0,0][100,100]', enabled: true }],
    });
    const result = await new AndroidJourneyRunner().run({
      journey: journey([
        {
          id: 'action-001',
          originalInstruction: `Enter "${secret}" into Password.`,
          kind: 'input',
          selector: { strategy: 'text', value: 'Password' },
          value: secret,
          timeoutMs: 1000,
          destructive: false,
          sensitive: true,
          evidence: true,
        },
      ]),
      execution,
      report: { ...report, screenshots: 'all' },
      reportOutput: output,
      commandRunner: commands,
    });

    expect(result.status).toBe('PASSED');
    expect(result.steps[0].instruction).toBe('[REDACTED SENSITIVE STEP]');
    expect(result.steps[0].beforeScreenshot).toBeUndefined();
    expect(result.steps[0].afterScreenshot).toBeUndefined();
    expect(result.steps[0].commands.join('\n')).not.toContain(secret);
    expect(
      commands.calls.some(
        (call) => call.command === 'android' && call.args.includes('capture'),
      ),
    ).toBe(false);
    const persisted = await Promise.all(
      (
        await glob('**/*.{html,json}', {
          cwd: path.join(output, 'core'),
          absolute: true,
        })
      ).map((file) => readFile(file, 'utf8')),
    );
    expect(persisted.length).toBeGreaterThan(0);
    expect(persisted.join('\n')).not.toContain(secret);
  });

  it('finalizes recording when a live status callback throws', async () => {
    const output = await mkdtemp(path.join(os.tmpdir(), 'midscene-report-'));
    const start = vi.fn(async (outputPath: string) => ({
      outputPath,
      startedAt: Date.now(),
    }));
    const stop = vi.fn(async () => ({
      outputPath: path.join(output, 'journey.mp4'),
      startedAt: Date.now() - 10,
      finishedAt: Date.now(),
    }));

    await expect(
      new AndroidJourneyRunner().run({
        journey: journey([
          {
            id: 'action-001',
            originalInstruction: 'Wait 1 ms.',
            kind: 'wait',
            durationMs: 1,
            timeoutMs: 1000,
            destructive: false,
            sensitive: false,
            evidence: false,
          },
        ]),
        execution,
        report: { ...report, recordVideo: true },
        reportOutput: output,
        commandRunner: new FakeCommandRunner({ nodes: [] }),
        videoRecorder: { start, stop },
        onStep: async () => {
          throw new Error('live status write failed');
        },
      }),
    ).rejects.toThrow(/live status write failed/);
    expect(stop).toHaveBeenCalledOnce();
  });
});
