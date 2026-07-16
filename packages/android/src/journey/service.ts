import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AndroidAgent } from '../agent';
import { agentFromAdbDevice } from '../agent';
import { AndroidCliBridge } from './android-cli-bridge';
import {
  getJourneyArtifactPath,
  resolveJourneySourceFiles,
  validateJourneyArtifact,
  writeJourneyArtifact,
} from './artifact';
import { compileJourney, compileUnknownJourneyStepsWithAI } from './compiler';
import { loadJourneyConfig } from './config';
import { AndroidJourneyRunner } from './runner';
import type { JourneyCase, JourneyEngine, JourneyRunResult } from './types';
import { readJourneyXml } from './xml';

async function configuredSources(
  configPath: string,
  sourcePatterns?: string[],
  allowedRoot?: string,
) {
  const loaded = await loadJourneyConfig(configPath, { allowedRoot });
  const sources = await resolveJourneySourceFiles(
    sourcePatterns ?? loaded.config.source.files,
    loaded.sourceRoot,
  );
  return { loaded, sources };
}

export async function compileConfiguredJourneys(
  configPath: string,
  options: {
    useAI?: boolean;
    sourcePatterns?: string[];
    allowedRoot?: string;
  } = {},
): Promise<string[]> {
  const { loaded, sources } = await configuredSources(
    configPath,
    options.sourcePatterns,
    options.allowedRoot,
  );
  const useAI = options.useAI ?? loaded.config.compile.useAI;
  const artifacts: string[] = [];
  for (const sourcePath of sources) {
    const source = await readJourneyXml(
      sourcePath,
      path.relative(loaded.sourceRoot, sourcePath).split(path.sep).join('/'),
    );
    const journey = await compileJourney(source, {
      ...(useAI ? { aiCompiler: compileUnknownJourneyStepsWithAI } : {}),
    });
    const artifactPath = getJourneyArtifactPath(
      sourcePath,
      loaded.sourceRoot,
      loaded.compiledDir,
    );
    await writeJourneyArtifact(artifactPath, journey);
    artifacts.push(artifactPath);
  }
  return artifacts;
}

export async function validateConfiguredJourneys(
  configPath: string,
  options: { sourcePatterns?: string[]; allowedRoot?: string } = {},
): Promise<JourneyCase[]> {
  const { loaded, sources } = await configuredSources(
    configPath,
    options.sourcePatterns,
    options.allowedRoot,
  );
  return Promise.all(
    sources.map((sourcePath) =>
      validateJourneyArtifact(
        sourcePath,
        getJourneyArtifactPath(
          sourcePath,
          loaded.sourceRoot,
          loaded.compiledDir,
        ),
      ),
    ),
  );
}

export interface RunConfiguredJourneysOptions {
  engine?: JourneyEngine;
  allowDestructive?: boolean;
  agent?: Pick<AndroidAgent, 'aiAct' | 'aiAssert' | 'metrics'>;
  onStep?: Parameters<AndroidJourneyRunner['run']>[0]['onStep'];
  recordingEndpoint?: string;
  sourcePatterns?: string[];
  signal?: AbortSignal;
  runId?: string;
  allowedRoot?: string;
}

export async function runConfiguredJourneys(
  configPath: string,
  options: RunConfiguredJourneysOptions = {},
): Promise<{
  results: JourneyRunResult[];
  summaryPath: string;
  cancelled: boolean;
}> {
  const loaded = await loadJourneyConfig(configPath, {
    allowedRoot: options.allowedRoot,
  });
  const engine = options.engine ?? loaded.config.execution.engine;
  const runId = options.runId ?? `journey-${Date.now()}`;
  const execution = {
    ...loaded.config.execution,
    ...(loaded.config.execution.deviceId || !process.env.ANDROID_SERIAL
      ? {}
      : { deviceId: process.env.ANDROID_SERIAL }),
    engine,
    ...(typeof options.allowDestructive === 'boolean'
      ? { allowDestructive: options.allowDestructive }
      : {}),
    ...(loaded.config.execution.apk
      ? { apk: path.resolve(loaded.baseDir, loaded.config.execution.apk) }
      : {}),
  };
  const journeys = await validateConfiguredJourneys(configPath, {
    sourcePatterns: options.sourcePatterns,
    allowedRoot: options.allowedRoot,
  });
  await mkdir(loaded.reportOutput, { recursive: true });
  const liveStatusPath = path.join(
    loaded.reportOutput,
    'journey-live-status.json',
  );
  const liveSteps: Array<{
    journeyId: string;
    journeyName: string;
    result: Parameters<NonNullable<RunConfiguredJourneysOptions['onStep']>>[0];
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
          engine,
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
  let journeyExecution = execution;
  let ownedAgent: AndroidAgent | undefined;
  let agent = engine === 'android-cli' ? undefined : options.agent;
  const results: JourneyRunResult[] = [];
  try {
    if (execution.apk && execution.installMode === 'once') {
      const setupCommands: string[] = [];
      const setupBridge = new AndroidCliBridge({
        execution,
        artifactDir: path.join(loaded.reportOutput, 'setup'),
        signal: options.signal,
      });
      await setupBridge.launch(setupCommands);
      await writeFile(
        path.join(loaded.reportOutput, 'setup-commands.json'),
        `${JSON.stringify(setupCommands, null, 2)}\n`,
        'utf8',
      );
      const { apk: _installedApk, ...withoutApk } = execution;
      journeyExecution = withoutApk;
    } else if (execution.installMode === 'never') {
      const { apk: _ignoredApk, ...withoutApk } = execution;
      journeyExecution = withoutApk;
    }

    if (engine !== 'android-cli' && !agent) {
      ownedAgent = await agentFromAdbDevice(execution.deviceId, {
        generateReport: false,
        autoDismissKeyboard: false,
      });
      agent = ownedAgent;
    }
    const runner = new AndroidJourneyRunner();
    for (const journey of journeys) {
      if (options.signal?.aborted) break;
      results.push(
        await runner.run({
          journey,
          execution: journeyExecution,
          report: {
            ...loaded.config.report,
            recordingEndpoint:
              options.recordingEndpoint ??
              loaded.config.report.recordingEndpoint,
          },
          reportOutput: loaded.reportOutput,
          engine,
          agent,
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
  } finally {
    await ownedAgent?.destroy();
  }

  const failed = results.filter((result) => result.status === 'FAILED');
  const cancelled = Boolean(options.signal?.aborted);
  const summaryPath = path.join(loaded.reportOutput, 'journey-summary.json');
  await writeFile(
    summaryPath,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        runId,
        engine,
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
  await writeLiveStatus(cancelled ? 'cancelled' : 'completed', {
    totalJourneys: journeys.length,
    completedJourneys: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    cancelled,
    reportIds: results
      .map((result) => result.reportPath)
      .filter((reportPath): reportPath is string => Boolean(reportPath))
      .map((reportPath) => path.basename(path.dirname(reportPath))),
    ...(cancelled ? { failureReason: 'Journey run cancelled' } : {}),
  });
  return { results, summaryPath, cancelled };
}
