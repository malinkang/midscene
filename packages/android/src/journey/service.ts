import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { glob } from 'glob';
import { AndroidCliBridge } from './android-cli-bridge';
import { compileJourney } from './compiler';
import { assertResolvedPathWithinRoot } from './path-safety';
import { AndroidJourneyRunner } from './runner';
import {
  type JourneyCase,
  type JourneyExecution,
  JourneyExecutionSchema,
  type JourneyReportOptions,
  JourneyReportOptionsSchema,
  type JourneyRunResult,
} from './types';
import { readJourneyXml } from './xml';

export interface JourneySourceOptions {
  journeyDir: string;
  sourcePatterns?: string[];
  allowedRoot?: string;
}

export async function resolveJourneySourceFiles(
  patterns: string[],
  journeyDir: string,
): Promise<string[]> {
  const sourceRoot = path.resolve(journeyDir);
  const matches = await glob(patterns, {
    cwd: sourceRoot,
    absolute: true,
    nodir: true,
    windowsPathsNoEscape: true,
  });
  const files = (
    await Promise.all(
      Array.from(new Set(matches.map((file) => path.resolve(file)))).map(
        (file) =>
          assertResolvedPathWithinRoot(sourceRoot, file, 'Journey source'),
      ),
    )
  ).sort();
  if (files.length === 0) {
    throw new Error(
      `No Journey XML files matched ${patterns.join(', ')} under ${sourceRoot}`,
    );
  }
  return files;
}

async function resolveSourceOptions(options: JourneySourceOptions) {
  const journeyDir = path.resolve(options.journeyDir);
  if (options.allowedRoot) {
    await assertResolvedPathWithinRoot(
      options.allowedRoot,
      journeyDir,
      'Journey directory',
    );
  }
  const sources = await resolveJourneySourceFiles(
    options.sourcePatterns ?? ['*.journey.xml'],
    journeyDir,
  );
  return { journeyDir, sources };
}

export async function validateJourneys(
  options: JourneySourceOptions,
): Promise<JourneyCase[]> {
  const { journeyDir, sources } = await resolveSourceOptions(options);
  return Promise.all(
    sources.map(async (sourcePath) => {
      const displayPath = path
        .relative(journeyDir, sourcePath)
        .split(path.sep)
        .join('/');
      return compileJourney(await readJourneyXml(sourcePath, displayPath));
    }),
  );
}

export interface RunJourneysOptions extends JourneySourceOptions {
  execution?: Partial<JourneyExecution>;
  report?: Partial<JourneyReportOptions>;
  reportOutput?: string;
  onStep?: Parameters<AndroidJourneyRunner['run']>[0]['onStep'];
  signal?: AbortSignal;
  runId?: string;
}

export async function runJourneys(options: RunJourneysOptions): Promise<{
  results: JourneyRunResult[];
  summaryPath: string;
  cancelled: boolean;
}> {
  const reportOutput = path.resolve(
    options.reportOutput ?? 'midscene_run/journeys',
  );
  let execution = JourneyExecutionSchema.parse({
    ...options.execution,
    ...(options.execution?.deviceId || !process.env.ANDROID_SERIAL
      ? {}
      : { deviceId: process.env.ANDROID_SERIAL }),
    ...(options.execution?.apk
      ? { apk: path.resolve(options.execution.apk) }
      : {}),
  });
  const report = JourneyReportOptionsSchema.parse(options.report ?? {});
  const runId = options.runId ?? `journey-${Date.now()}`;

  if (options.allowedRoot) {
    await Promise.all([
      assertResolvedPathWithinRoot(
        options.allowedRoot,
        reportOutput,
        'Journey report output',
      ),
      ...(execution.apk
        ? [
            assertResolvedPathWithinRoot(
              options.allowedRoot,
              execution.apk,
              'Journey APK',
            ),
          ]
        : []),
    ]);
  }

  const journeys = await validateJourneys(options);
  await mkdir(reportOutput, { recursive: true });
  const liveStatusPath = path.join(reportOutput, 'journey-live-status.json');
  const liveSteps: Array<{
    journeyId: string;
    journeyName: string;
    result: Parameters<NonNullable<RunJourneysOptions['onStep']>>[0];
  }> = [];
  const writeLiveStatus = async (
    state: 'running' | 'completed' | 'failed' | 'cancelled',
    extra: Record<string, unknown> = {},
  ) => {
    await writeFile(
      liveStatusPath,
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          runId,
          state,
          engine: 'android-cli',
          steps: liveSteps,
          ...extra,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
  };
  await writeLiveStatus('running', {
    totalJourneys: journeys.length,
    completedJourneys: 0,
  });

  const results: JourneyRunResult[] = [];
  try {
    if (execution.apk && execution.installMode === 'once') {
      const setupCommands: string[] = [];
      await new AndroidCliBridge({
        execution,
        artifactDir: path.join(reportOutput, 'setup'),
        signal: options.signal,
      }).launch(setupCommands);
      await writeFile(
        path.join(reportOutput, 'setup-commands.json'),
        `${JSON.stringify(setupCommands, null, 2)}\n`,
        'utf8',
      );
      execution = JourneyExecutionSchema.parse({
        ...execution,
        apk: undefined,
      });
    } else if (execution.installMode === 'never') {
      execution = JourneyExecutionSchema.parse({
        ...execution,
        apk: undefined,
      });
    }

    const runner = new AndroidJourneyRunner();
    for (const journey of journeys) {
      if (options.signal?.aborted) break;
      results.push(
        await runner.run({
          journey,
          execution,
          report,
          reportOutput,
          signal: options.signal,
          onStep: async (result) => {
            liveSteps.push({
              journeyId: journey.id,
              journeyName: journey.name,
              result,
            });
            await writeLiveStatus('running', {
              currentJourneyId: journey.id,
              currentJourneyName: journey.name,
              totalJourneys: journeys.length,
              completedJourneys: results.length,
            });
            await options.onStep?.(result);
          },
        }),
      );
      if (options.signal?.aborted) break;
    }
  } catch (error) {
    await writeLiveStatus('failed', {
      failureReason: error instanceof Error ? error.message : String(error),
      totalJourneys: journeys.length,
      completedJourneys: results.length,
    });
    throw error;
  }

  const failed = results.filter((result) => result.status === 'FAILED');
  const cancelled = Boolean(options.signal?.aborted);
  const summaryPath = path.join(reportOutput, 'journey-summary.json');
  await writeFile(
    summaryPath,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        runId,
        engine: 'android-cli',
        total: results.length,
        passed: results.length - failed.length,
        failed: failed.length,
        cancelled,
        journeys: results,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  const finalState = cancelled
    ? 'cancelled'
    : failed.length > 0
      ? 'failed'
      : 'completed';
  await writeLiveStatus(finalState, {
    totalJourneys: journeys.length,
    completedJourneys: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    cancelled,
    reportIds: results
      .map((result) => result.reportPath)
      .filter((reportPath): reportPath is string => Boolean(reportPath))
      .map((reportPath) => path.basename(path.dirname(reportPath))),
    ...(cancelled
      ? { failureReason: 'Journey run cancelled' }
      : failed.length > 0
        ? { failureReason: `${failed.length} Journey case(s) failed` }
        : {}),
  });
  return { results, summaryPath, cancelled };
}
