import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { MidsceneUsageMetrics } from '@midscene/core';
import type { AndroidAgent } from '../agent';
import { AndroidCliBridge } from './android-cli-bridge';
import type { JourneyCommandRunner } from './command-runner';
import type { JourneyConfig } from './config';
import {
  type JourneyReportEvidence,
  JourneyReportSession,
} from './report-session';
import { JourneySelectorError } from './selector';
import type {
  JourneyAIUsage,
  JourneyCase,
  JourneyEngine,
  JourneyRunResult,
  JourneyStep,
  JourneyStepResult,
} from './types';
import { JOURNEY_REDACTED_INSTRUCTION, JOURNEY_REDACTED_VALUE } from './types';
import {
  type JourneyVideoRecorder,
  ScrcpyHttpJourneyVideoRecorder,
} from './video-recorder';

export class JourneyUnsupportedStepError extends Error {}
export class JourneyCancelledError extends Error {}
export class JourneyTokenBudgetError extends Error {}
export class JourneySensitiveExecutionError extends Error {}

export interface JourneyRunnerOptions {
  journey: JourneyCase;
  execution: JourneyConfig['execution'];
  report: JourneyConfig['report'];
  reportOutput: string;
  engine?: JourneyEngine;
  agent?: Pick<AndroidAgent, 'aiAct' | 'aiAssert' | 'metrics'>;
  commandRunner?: JourneyCommandRunner;
  videoRecorder?: JourneyVideoRecorder;
  signal?: AbortSignal;
  onStep?: (result: JourneyStepResult) => void | Promise<void>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAssertionInstruction(instruction: string): boolean {
  return /^(?:verify|check|assert)\b/i.test(instruction);
}

function reportedInstruction(step: JourneyStep): string {
  return step.sensitive
    ? JOURNEY_REDACTED_INSTRUCTION
    : step.originalInstruction;
}

function reportedFailure(error: unknown, step: JourneyStep): string {
  if (!step.sensitive) return errorMessage(error);
  if (error instanceof JourneySensitiveExecutionError) return error.message;
  const name = error instanceof Error ? error.name : 'Error';
  return `Sensitive step failed (${name}); details ${JOURNEY_REDACTED_VALUE}`;
}

function assertAiBudgetAvailable(
  execution: JourneyConfig['execution'],
  aiTokensUsed: number,
): void {
  if (
    execution.maxAiTokensPerJourney !== undefined &&
    aiTokensUsed >= execution.maxAiTokensPerJourney
  ) {
    throw new JourneyTokenBudgetError(
      `Journey AI token budget exhausted (${aiTokensUsed}/${execution.maxAiTokensPerJourney})`,
    );
  }
}

function assertMidsceneAllowed(step: JourneyStep): void {
  if (step.sensitive) {
    throw new JourneySensitiveExecutionError(
      `Sensitive step ${step.id} requires deterministic Android CLI execution`,
    );
  }
}

function aiBudgetFailure(
  execution: JourneyConfig['execution'],
  usage: JourneyAIUsage | undefined,
  journeyTokensBeforeStep: number,
): string | undefined {
  if (!usage) return undefined;
  if (
    execution.maxAiTokensPerStep !== undefined &&
    usage.totalTokens > execution.maxAiTokensPerStep
  ) {
    return `Step AI token budget exceeded (${usage.totalTokens}/${execution.maxAiTokensPerStep})`;
  }
  const journeyTokens = journeyTokensBeforeStep + usage.totalTokens;
  if (
    execution.maxAiTokensPerJourney !== undefined &&
    journeyTokens > execution.maxAiTokensPerJourney
  ) {
    return `Journey AI token budget exceeded (${journeyTokens}/${execution.maxAiTokensPerJourney})`;
  }
  return undefined;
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

function usageDelta(
  before: MidsceneUsageMetrics | undefined,
  after: MidsceneUsageMetrics | undefined,
): JourneyAIUsage | undefined {
  if (!before || !after) return undefined;
  const usage = {
    promptTokens: Math.max(
      0,
      after.totalPromptTokens - before.totalPromptTokens,
    ),
    completionTokens: Math.max(
      0,
      after.totalCompletionTokens - before.totalCompletionTokens,
    ),
    totalTokens: Math.max(0, after.totalTokens - before.totalTokens),
    cachedInputTokens: Math.max(
      0,
      after.totalCachedInput - before.totalCachedInput,
    ),
    timeCostMs: Math.max(0, after.totalTimeCostMs - before.totalTimeCostMs),
    calls: Math.max(0, after.calls - before.calls),
  };
  return usage.calls > 0 || usage.totalTokens > 0 ? usage : undefined;
}

function shouldCaptureBefore(
  step: JourneyStep,
  policy: JourneyConfig['report']['screenshots'],
): boolean {
  return (
    !step.sensitive &&
    (policy === 'all' || (policy === 'failure-and-key-steps' && step.evidence))
  );
}

function shouldCaptureAfter(
  step: JourneyStep,
  policy: JourneyConfig['report']['screenshots'],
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

async function executeCliStep(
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
      await bridge.swipe(step.swipeDirection!, commands);
      return undefined;
    case 'assert':
      return bridge.assert(step, commands);
    case 'wait':
      await sleep(step.durationMs ?? 1000, signal);
      commands.push(`wait ${step.durationMs ?? 1000}ms`);
      return undefined;
    case 'midscene':
      throw new JourneyUnsupportedStepError(
        `Step ${step.id} requires Midscene visual execution`,
      );
  }
}

async function executeMidsceneStep(
  agent: JourneyRunnerOptions['agent'],
  step: JourneyStep,
) {
  if (!agent) {
    throw new Error('Midscene agent is required for this step');
  }
  if (
    step.kind === 'assert' ||
    isAssertionInstruction(step.originalInstruction)
  ) {
    await agent.aiAssert(step.originalInstruction);
  } else {
    await agent.aiAct(step.originalInstruction);
  }
}

function canFallback(error: unknown): boolean {
  if (error instanceof JourneyUnsupportedStepError) return true;
  if (error instanceof JourneySelectorError) return true;
  const message = errorMessage(error);
  return /(?:android layout|No visible node|expected values are visible|Assertion has no selector)/i.test(
    message,
  );
}

export class AndroidJourneyRunner {
  async run(options: JourneyRunnerOptions): Promise<JourneyRunResult> {
    const engine = options.engine ?? options.execution.engine;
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
    const report = new JourneyReportSession(
      options.journey,
      reportPath,
      engine,
    );
    const bridge = new AndroidCliBridge({
      execution: options.execution,
      artifactDir,
      commandRunner: options.commandRunner,
      signal: options.signal,
    });
    const startedAt = Date.now();
    const results: JourneyStepResult[] = [];
    let aiTokensUsed = 0;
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

        if (options.signal?.aborted) {
          const now = Date.now();
          const cancelled: JourneyStepResult = {
            stepId: step.id,
            instruction: reportedInstruction(step),
            status: 'FAILED',
            sensitive: step.sensitive,
            commands: [],
            startedAt: now,
            finishedAt: now,
            durationMs: 0,
            failureReason: 'Journey run cancelled',
          };
          failed = true;
          results.push(cancelled);
          report.update(cancelled);
          await options.onStep?.(cancelled);
          continue;
        }

        const stepStartedAt = Date.now();
        const commands: string[] = [];
        const evidence: JourneyReportEvidence = {};
        let beforeScreenshotPath: string | undefined;
        let afterScreenshotPath: string | undefined;
        let engineUsed: JourneyStepResult['engineUsed'];
        let matchedBy: JourneyStepResult['matchedBy'];
        let failureReason: string | undefined;
        let aiUsage: JourneyStepResult['aiUsage'];
        const metricsBefore = options.agent?.metrics;

        if (shouldCaptureBefore(step, options.report.screenshots)) {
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
              `Destructive step ${step.id} requires execution.allowDestructive=true`,
            );
          }

          if (engine === 'midscene') {
            assertMidsceneAllowed(step);
            assertAiBudgetAvailable(options.execution, aiTokensUsed);
            engineUsed = 'midscene';
            await executeMidsceneStep(options.agent, step);
          } else {
            try {
              engineUsed = 'android-cli';
              matchedBy = await executeCliStep(
                bridge,
                step,
                commands,
                options.signal,
              );
            } catch (error) {
              if (
                engine === 'hybrid' &&
                options.execution.fallback === 'step' &&
                canFallback(error)
              ) {
                commands.push(`hybrid fallback: ${errorMessage(error)}`);
                assertMidsceneAllowed(step);
                assertAiBudgetAvailable(options.execution, aiTokensUsed);
                engineUsed = 'midscene';
                await executeMidsceneStep(options.agent, step);
              } else {
                throw error;
              }
            }
          }
          throwIfCancelled(options.signal);

          if (shouldCaptureAfter(step, options.report.screenshots)) {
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
          failed = true;
          failureReason = options.signal?.aborted
            ? 'Journey run cancelled'
            : reportedFailure(error, step);
          if (!step.sensitive) {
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

        const finishedAt = Date.now();
        if (engineUsed === 'midscene') {
          aiUsage = usageDelta(metricsBefore, options.agent?.metrics);
          const budgetConfigured =
            options.execution.maxAiTokensPerStep !== undefined ||
            options.execution.maxAiTokensPerJourney !== undefined;
          const budgetFailure =
            budgetConfigured && !aiUsage
              ? 'AI token usage unavailable; configured budget cannot be enforced'
              : aiBudgetFailure(options.execution, aiUsage, aiTokensUsed);
          aiTokensUsed += aiUsage?.totalTokens ?? 0;
          if (!failureReason && budgetFailure) {
            failed = true;
            failureReason = budgetFailure;
            if (!step.sensitive) {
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
        const result: JourneyStepResult = {
          stepId: step.id,
          instruction: reportedInstruction(step),
          status: failureReason ? 'FAILED' : 'PASSED',
          sensitive: step.sensitive,
          engineUsed,
          matchedBy: step.sensitive ? undefined : matchedBy,
          commands,
          beforeScreenshot: beforeScreenshotPath,
          afterScreenshot: afterScreenshotPath,
          startedAt: stepStartedAt,
          finishedAt,
          durationMs: finishedAt - stepStartedAt,
          failureReason,
          aiUsage,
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
      sourcePath: options.journey.source.path,
      engine,
      status: failed ? 'FAILED' : 'PASSED',
      startedAt,
      finishedAt,
      durationMs: finishedAt - startedAt,
      reportPath: finalizedReportPath,
      videoPath: finalizedVideoPath,
      recordingStatus,
      recordingFailureReason,
      aiTokensUsed,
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
