import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AndroidCliBridge } from './android-cli-bridge';
import type { JourneyCommandRunner } from './command-runner';
import {
  type JourneyReportEvidence,
  JourneyReportSession,
} from './report-session';
import { JourneySelectorError } from './selector';
import type {
  JourneyCase,
  JourneyExecution,
  JourneyReportOptions,
  JourneyRunResult,
  JourneyStep,
  JourneyStepResult,
} from './types';
import { JOURNEY_REDACTED_INSTRUCTION, JOURNEY_REDACTED_VALUE } from './types';
import {
  type JourneyVideoRecorder,
  ScrcpyHttpJourneyVideoRecorder,
} from './video-recorder';

export class JourneyCancelledError extends Error {}

export interface JourneyRunnerOptions {
  journey: JourneyCase;
  execution: JourneyExecution;
  report: JourneyReportOptions;
  reportOutput: string;
  commandRunner?: JourneyCommandRunner;
  videoRecorder?: JourneyVideoRecorder;
  signal?: AbortSignal;
  onStep?: (result: JourneyStepResult) => void | Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function reportedInstruction(step: JourneyStep): string {
  return step.sensitive
    ? JOURNEY_REDACTED_INSTRUCTION
    : step.originalInstruction;
}

function reportedFailure(error: unknown, step: JourneyStep): string {
  if (!step.sensitive) return errorMessage(error);
  const name = error instanceof Error ? error.name : 'Error';
  return `Sensitive step failed (${name}); details ${JOURNEY_REDACTED_VALUE}`;
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new JourneyCancelledError('Journey run cancelled');
}

function sleep(durationMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, durationMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new JourneyCancelledError('Journey run cancelled'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

function shouldCapture(
  step: JourneyStep,
  policy: JourneyReportOptions['screenshots'],
): boolean {
  return (
    !step.sensitive &&
    (policy === 'all' || (policy === 'failure-and-key-steps' && step.evidence))
  );
}

async function captureWithoutBreakingStep(
  bridge: AndroidCliBridge,
  stepId: string,
  phase: 'before' | 'after' | 'failure',
  commands: string[],
): Promise<{ path: string; base64: string } | undefined> {
  try {
    return await bridge.captureScreenshot(stepId, phase, commands);
  } catch (error) {
    commands.push(`screenshot ${phase} unavailable: ${errorMessage(error)}`);
    return undefined;
  }
}

async function executeStep(
  bridge: AndroidCliBridge,
  step: JourneyStep,
  commands: string[],
  signal?: AbortSignal,
) {
  switch (step.kind) {
    case 'launch':
      await bridge.launch(commands);
      return undefined;
    case 'tap':
      return bridge.tap(step.selector!, commands, step.timeoutMs);
    case 'input':
      return bridge.input(
        step.selector!,
        step.value!,
        commands,
        step.timeoutMs,
      );
    case 'press':
      await bridge.press(step.pressKey!, commands);
      return undefined;
    case 'swipe':
      await bridge.swipe(step.swipeDirection!, commands, step.durationMs);
      return undefined;
    case 'assert':
      return bridge.assert(step, commands);
    case 'wait':
      await sleep(step.durationMs!, signal);
      commands.push(`wait ${step.durationMs}ms`);
      return undefined;
  }
}

function isOptionalMissingSelector(error: unknown, step: JourneyStep): boolean {
  return (
    step.optional &&
    error instanceof JourneySelectorError &&
    error.code === 'NOT_FOUND'
  );
}

export class AndroidJourneyRunner {
  async run(options: JourneyRunnerOptions): Promise<JourneyRunResult> {
    const reportOutput = path.resolve(options.reportOutput);
    const artifactDir = path.resolve(reportOutput, options.journey.id);
    const relativeArtifactDir = path.relative(reportOutput, artifactDir);
    if (
      !relativeArtifactDir ||
      relativeArtifactDir.startsWith('..') ||
      path.isAbsolute(relativeArtifactDir)
    ) {
      throw new Error(`Unsafe Journey artifact id: ${options.journey.id}`);
    }
    await rm(artifactDir, { recursive: true, force: true });
    await mkdir(artifactDir, { recursive: true });
    const reportPath = path.join(artifactDir, 'index.html');
    const report = new JourneyReportSession(options.journey, reportPath);
    const bridge = new AndroidCliBridge({
      execution: options.execution,
      artifactDir,
      commandRunner: options.commandRunner,
      signal: options.signal,
    });
    const startedAt = Date.now();
    const results: JourneyStepResult[] = [];
    let failed = false;
    let recordingStatus: JourneyRunResult['recordingStatus'] = options.report
      .recordVideo
      ? 'unavailable'
      : 'disabled';
    let recordingFailureReason: string | undefined =
      options.report.recordVideo &&
      !options.videoRecorder &&
      !options.report.recordingEndpoint
        ? 'No Journey recording endpoint is configured'
        : undefined;
    let videoRecorder = options.videoRecorder;
    let videoStartedAt: number | undefined;
    const videoOutputPath = path.join(artifactDir, 'journey.mp4');
    if (
      options.report.recordVideo &&
      !videoRecorder &&
      options.report.recordingEndpoint
    ) {
      videoRecorder = new ScrcpyHttpJourneyVideoRecorder(
        options.report.recordingEndpoint,
        options.execution.deviceId,
      );
    }
    if (options.report.recordVideo && videoRecorder) {
      try {
        videoStartedAt = (await videoRecorder.start(videoOutputPath)).startedAt;
      } catch (error) {
        recordingFailureReason = errorMessage(error);
        videoRecorder = undefined;
      }
    }

    let runError: unknown;
    let finalizedReportPath: string | undefined;
    let finalizedVideoPath: string | undefined;
    try {
      for (const step of options.journey.steps) {
        if (failed) {
          const now = Date.now();
          const skipped: JourneyStepResult = {
            stepId: step.id,
            instruction: reportedInstruction(step),
            status: 'SKIPPED',
            sensitive: step.sensitive,
            commands: [],
            startedAt: now,
            finishedAt: now,
            durationMs: 0,
            failureReason: 'Skipped because an earlier Journey step failed',
          };
          results.push(skipped);
          report.update(skipped);
          await options.onStep?.(skipped);
          continue;
        }

        const stepStartedAt = Date.now();
        const commands: string[] = [];
        const evidence: JourneyReportEvidence = {};
        let beforeScreenshotPath: string | undefined;
        let afterScreenshotPath: string | undefined;
        let matchedBy: JourneyStepResult['matchedBy'];
        let failureReason: string | undefined;
        let status: JourneyStepResult['status'] = 'PASSED';

        if (
          !options.signal?.aborted &&
          shouldCapture(step, options.report.screenshots)
        ) {
          const before = await captureWithoutBreakingStep(
            bridge,
            step.id,
            'before',
            commands,
          );
          beforeScreenshotPath = before?.path;
          evidence.beforeBase64 = before?.base64;
        }

        try {
          throwIfCancelled(options.signal);
          if (step.destructive && !options.execution.allowDestructive) {
            throw new Error(
              `Destructive step ${step.id} requires allowDestructive=true`,
            );
          }
          matchedBy = await executeStep(bridge, step, commands, options.signal);
          throwIfCancelled(options.signal);

          if (shouldCapture(step, options.report.screenshots)) {
            const after = await captureWithoutBreakingStep(
              bridge,
              step.id,
              'after',
              commands,
            );
            afterScreenshotPath = after?.path;
            evidence.afterBase64 = after?.base64;
          }
        } catch (error) {
          if (isOptionalMissingSelector(error, step)) {
            status = 'SKIPPED';
            failureReason = `Optional selector not found: ${errorMessage(error)}`;
          } else {
            status = 'FAILED';
            failed = true;
            failureReason = options.signal?.aborted
              ? 'Journey run cancelled'
              : reportedFailure(error, step);
            if (!step.sensitive && !options.signal?.aborted) {
              const failure = await captureWithoutBreakingStep(
                bridge,
                step.id,
                'failure',
                commands,
              );
              afterScreenshotPath = failure?.path;
              evidence.afterBase64 = failure?.base64;
            }
          }
        }

        const finishedAt = Date.now();
        const result: JourneyStepResult = {
          stepId: step.id,
          instruction: reportedInstruction(step),
          status,
          sensitive: step.sensitive,
          engineUsed: 'android-cli',
          matchedBy: step.sensitive ? undefined : matchedBy,
          commands,
          beforeScreenshot: beforeScreenshotPath,
          afterScreenshot: afterScreenshotPath,
          startedAt: stepStartedAt,
          finishedAt,
          durationMs: finishedAt - stepStartedAt,
          failureReason,
          videoTimestampMs:
            videoStartedAt === undefined
              ? undefined
              : Math.max(0, stepStartedAt - videoStartedAt),
        };
        results.push(result);
        report.update(result, evidence);
        await options.onStep?.(result);
      }
    } catch (error) {
      runError = error;
    } finally {
      if (videoRecorder) {
        try {
          const recording = await videoRecorder.stop();
          recordingStatus = 'recorded';
          finalizedVideoPath = recording.outputPath || videoOutputPath;
        } catch (error) {
          recordingStatus = 'unavailable';
          recordingFailureReason = errorMessage(error);
        }
      }
      if (recordingStatus === 'recorded') {
        try {
          for (const result of results) {
            result.videoPath = 'journey.mp4';
            report.update(result);
          }
        } catch (error) {
          runError ??= error;
        }
      }
      try {
        finalizedReportPath = await report.finalize();
      } catch (error) {
        runError ??= error;
      }
    }
    if (runError) throw runError;
    const finishedAt = Date.now();
    const runResult: JourneyRunResult = {
      journeyId: options.journey.id,
      journeyName: options.journey.name,
      sourcePath: options.journey.sourcePath,
      engine: 'android-cli',
      status: failed ? 'FAILED' : 'PASSED',
      startedAt,
      finishedAt,
      durationMs: finishedAt - startedAt,
      reportPath: finalizedReportPath,
      videoPath: finalizedVideoPath,
      recordingStatus,
      recordingFailureReason,
      steps: results,
    };
    await writeFile(
      path.join(artifactDir, 'journey-summary.json'),
      `${JSON.stringify(runResult, null, 2)}\n`,
      'utf8',
    );
    return runResult;
  }
}
