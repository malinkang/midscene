import {
  ExecutionDump,
  type ExecutionRecorderItem,
  type ExecutionTask,
  type IReportGenerator,
  ReportGenerator,
  ScreenshotItem,
  getVersion,
} from '@midscene/core';
import {
  type JourneyCase,
  type JourneyStepResult,
  redactJourneyStep,
} from './types';

export interface JourneyReportEvidence {
  beforeBase64?: string;
  afterBase64?: string;
}

export class JourneyReportSession {
  private readonly generator: IReportGenerator;
  private readonly execution: ExecutionDump;
  private readonly results = new Map<string, JourneyStepResult>();
  private readonly evidence = new Map<string, JourneyReportEvidence>();

  constructor(
    private readonly journey: JourneyCase,
    reportPath: string,
  ) {
    this.generator = new ReportGenerator({
      reportPath,
      screenshotMode: 'directory',
      persistExecutionDump: true,
      autoPrint: false,
    });
    this.execution = new ExecutionDump({
      id: `${journey.id}-${Date.now()}`,
      logTime: Date.now(),
      name: journey.name,
      description: journey.description,
      tasks: [],
    });
    this.emit();
  }

  update(result: JourneyStepResult, evidence: JourneyReportEvidence = {}) {
    this.results.set(result.stepId, result);
    if (
      evidence.beforeBase64 ||
      evidence.afterBase64 ||
      !this.evidence.has(result.stepId)
    ) {
      this.evidence.set(result.stepId, evidence);
    }
    this.execution.tasks = this.journey.steps
      .map((step) => {
        const stepResult = this.results.get(step.id);
        if (!stepResult) return null;
        const reportedStep = redactJourneyStep(step);
        const stepEvidence = this.evidence.get(step.id);
        const recorder: ExecutionRecorderItem[] = [];
        if (stepEvidence?.beforeBase64) {
          recorder.push({
            type: 'screenshot',
            ts: stepResult.startedAt,
            description: 'Before step',
            screenshot: ScreenshotItem.create(
              stepEvidence.beforeBase64,
              stepResult.startedAt,
            ),
          });
        }
        if (stepEvidence?.afterBase64) {
          recorder.push({
            type: 'screenshot',
            ts: stepResult.finishedAt,
            description:
              stepResult.status === 'FAILED' ? 'Failure' : 'After step',
            screenshot: ScreenshotItem.create(
              stepEvidence.afterBase64,
              stepResult.finishedAt,
            ),
          });
        }
        return {
          taskId: step.id,
          type: step.kind === 'assert' ? 'Insight' : 'Action Space',
          subType: `Journey ${step.kind}`,
          status:
            stepResult.status === 'PASSED'
              ? 'finished'
              : stepResult.status === 'FAILED'
                ? 'failed'
                : 'skipped',
          param: {
            instruction: reportedStep.originalInstruction,
            requestedEngine: 'android-cli',
            compiledStep: reportedStep,
          },
          output: stepResult,
          log: {
            engineUsed: stepResult.engineUsed,
            matchedBy: stepResult.matchedBy,
            commands: stepResult.commands,
            failureReason: stepResult.failureReason,
          },
          errorMessage: stepResult.failureReason,
          recorder,
          timing: {
            start: stepResult.startedAt,
            end: stepResult.finishedAt,
            cost: stepResult.durationMs,
          },
          executor: async () => undefined,
        } as ExecutionTask;
      })
      .filter((task): task is ExecutionTask => task !== null);
    this.emit();
  }

  private emit() {
    this.generator.onExecutionUpdate(
      this.execution,
      {
        groupName: this.journey.name,
        groupDescription: this.journey.description,
        sdkVersion: getVersion(),
        modelBriefs: [],
        deviceType: 'Android Journey',
      },
      {
        journey_id: this.journey.id,
        journey_source: this.journey.sourcePath,
        journey_engine: 'android-cli',
      },
    );
  }

  async finalize(): Promise<string | undefined> {
    return this.generator.finalize();
  }
}
