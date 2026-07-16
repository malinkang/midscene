import path from 'node:path';
import type { DeviceAction } from '@midscene/core';
import { z } from '@midscene/core';
import { defineAction } from '@midscene/core/device';
import { runJourneys, validateJourneys } from './service';

export interface JourneyPlaygroundActionOptions {
  getDeviceId: () => string | undefined;
  getRecordingEndpoint?: () => string | undefined;
  allowedRoot?: string;
  activeRuns?: Map<string, AbortController>;
}

function allowedPath(
  input: string,
  allowedRoot: string,
  label: string,
): string {
  const root = path.resolve(allowedRoot);
  const candidate = path.resolve(root, input);
  const relative = path.relative(root, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${label} must be under ${root}`);
  }
  return candidate;
}

function sourcePatterns(source?: string): string[] {
  return (source?.trim() || '*.journey.xml')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function envBoolean(name: string, fallback: boolean): boolean {
  const value = process.env[name];
  if (value === undefined) return fallback;
  return value === 'true';
}

const journeyDirSchema = z
  .string()
  .default(process.env.MIDSCENE_JOURNEY_DIR ?? 'app/src/journeysTest');
const sourceSchema = z.string().default('*.journey.xml');

const validateJourneyParamsSchema = z.object({
  journeyDir: journeyDirSchema,
  source: sourceSchema,
});
type ValidateJourneyParams = z.infer<typeof validateJourneyParamsSchema>;

const runJourneyParamsSchema = z.object({
  journeyDir: journeyDirSchema,
  source: sourceSchema,
  allowDestructive: z.boolean().default(false),
  runId: z.string().min(1).optional(),
});
type RunJourneyParams = z.infer<typeof runJourneyParamsSchema>;

const cancelJourneyParamsSchema = z.object({
  runId: z.string().min(1),
});
type CancelJourneyParams = z.infer<typeof cancelJourneyParamsSchema>;

export function createJourneyPlaygroundActions(
  options: JourneyPlaygroundActionOptions,
): DeviceAction<any>[] {
  const allowedRoot =
    options.allowedRoot ?? process.env.MIDSCENE_JOURNEY_ROOT ?? process.cwd();
  const activeRuns = options.activeRuns ?? new Map<string, AbortController>();
  const reportOutput = () =>
    allowedPath(
      process.env.MIDSCENE_JOURNEY_REPORT_ROOT ?? 'midscene_run/journeys',
      allowedRoot,
      'Journey report output',
    );
  return [
    defineAction<
      typeof validateJourneyParamsSchema,
      ValidateJourneyParams,
      {
        valid: boolean;
        journeys: Array<{ id: string; name: string; steps: number }>;
      }
    >({
      name: 'ValidateJourney',
      description:
        'Parse and validate Journey XML deterministically without AI or device access.',
      paramSchema: validateJourneyParamsSchema,
      call: async ({ journeyDir, source }) => {
        const journeys = await validateJourneys({
          journeyDir: allowedPath(journeyDir, allowedRoot, 'Journey directory'),
          sourcePatterns: sourcePatterns(source),
          allowedRoot,
        });
        return {
          valid: true,
          journeys: journeys.map((journey) => ({
            id: journey.id,
            name: journey.name,
            steps: journey.steps.length,
          })),
        };
      },
    }),
    defineAction<
      typeof runJourneyParamsSchema,
      RunJourneyParams,
      {
        summaryPath: string;
        passed: number;
        failed: number;
        reports: Array<string | undefined>;
        reportUrls: Array<string | undefined>;
        runId: string;
        cancelled: boolean;
      }
    >({
      name: 'RunJourney',
      description:
        'Run Android Journey XML with Android CLI and ADB while live preview and reports remain available.',
      paramSchema: runJourneyParamsSchema,
      call: async ({
        journeyDir,
        source,
        allowDestructive,
        runId = `journey-${Date.now()}`,
      }) => {
        if (activeRuns.has(runId)) {
          throw new Error(`Journey run is already active: ${runId}`);
        }
        const abortController = new AbortController();
        activeRuns.set(runId, abortController);
        try {
          const recordingEndpoint = options.getRecordingEndpoint?.();
          const run = await runJourneys({
            journeyDir: allowedPath(
              journeyDir,
              allowedRoot,
              'Journey directory',
            ),
            sourcePatterns: sourcePatterns(source),
            reportOutput: reportOutput(),
            execution: {
              deviceId: options.getDeviceId(),
              packageName: process.env.MIDSCENE_JOURNEY_PACKAGE_NAME,
              activity: process.env.MIDSCENE_JOURNEY_ACTIVITY,
              apk: process.env.MIDSCENE_JOURNEY_APK,
              installMode: (process.env.MIDSCENE_JOURNEY_INSTALL_MODE ??
                'never') as 'once' | 'perJourney' | 'never',
              timeoutMs: Number(
                process.env.MIDSCENE_JOURNEY_TIMEOUT_MS ?? 15_000,
              ),
              allowDestructive,
            },
            report: {
              screenshots:
                (process.env.MIDSCENE_JOURNEY_SCREENSHOTS as
                  | 'failure-only'
                  | 'failure-and-key-steps'
                  | 'all') ?? 'failure-and-key-steps',
              recordVideo: envBoolean(
                'MIDSCENE_JOURNEY_RECORD_VIDEO',
                Boolean(recordingEndpoint),
              ),
              recordingEndpoint,
            },
            signal: abortController.signal,
            runId,
            allowedRoot,
          });
          const reports = run.results.map((result) => result.reportPath);
          const reportBaseUrl =
            process.env.MIDSCENE_JOURNEY_REPORT_BASE_URL ?? '/journey-reports';
          return {
            runId,
            summaryPath: run.summaryPath,
            passed: run.results.filter((result) => result.status === 'PASSED')
              .length,
            failed: run.results.filter((result) => result.status === 'FAILED')
              .length,
            cancelled: run.cancelled,
            reports,
            reportUrls: reports.map((reportPath) =>
              reportPath
                ? `${reportBaseUrl.replace(/\/$/, '')}/${encodeURIComponent(path.basename(path.dirname(reportPath)))}/index.html`
                : undefined,
            ),
          };
        } finally {
          activeRuns.delete(runId);
        }
      },
    }),
    defineAction<
      typeof cancelJourneyParamsSchema,
      CancelJourneyParams,
      { runId: string; cancelled: boolean }
    >({
      name: 'CancelJourney',
      description: 'Cancel an active Android Journey run by its run id.',
      paramSchema: cancelJourneyParamsSchema,
      call: async ({ runId }) => {
        const activeRun = activeRuns.get(runId);
        activeRun?.abort();
        return { runId, cancelled: Boolean(activeRun) };
      },
    }),
  ];
}
