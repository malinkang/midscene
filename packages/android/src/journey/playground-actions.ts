import path from 'node:path';
import type { DeviceAction } from '@midscene/core';
import { z } from '@midscene/core';
import { defineAction } from '@midscene/core/device';
import type { AndroidAgent } from '../agent';
import {
  compileConfiguredJourneys,
  runConfiguredJourneys,
  validateConfiguredJourneys,
} from './service';
import { type JourneyEngine, JourneyEngineSchema } from './types';

export interface JourneyPlaygroundActionOptions {
  getAgent: () => AndroidAgent | undefined;
  getDefaultEngine: () => JourneyEngine;
  getRecordingEndpoint?: () => string | undefined;
  allowedRoot?: string;
  activeRuns?: Map<string, AbortController>;
}

function allowedConfigPath(input: string, allowedRoot: string): string {
  const root = path.resolve(allowedRoot);
  const configPath = path.resolve(root, input);
  const relative = path.relative(root, configPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Journey config must be under ${root}`);
  }
  return configPath;
}

function sourcePatterns(source?: string): string[] | undefined {
  if (!source?.trim()) return undefined;
  return source
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const configPathSchema = z
  .string()
  .default('midscene.journey.yml')
  .describe('Journey config path relative to the Playground working directory');

const compileJourneyParamsSchema = z.object({
  configPath: configPathSchema,
  useAI: z.boolean().default(true),
  source: z.string().optional(),
});
type CompileJourneyParams = z.infer<typeof compileJourneyParamsSchema>;

const validateJourneyParamsSchema = z.object({
  configPath: configPathSchema,
  source: z.string().optional(),
});
type ValidateJourneyParams = z.infer<typeof validateJourneyParamsSchema>;

const runJourneyParamsSchema = z.object({
  configPath: configPathSchema,
  engine: JourneyEngineSchema.optional(),
  allowDestructive: z.boolean().default(false),
  source: z.string().optional(),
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
  return [
    defineAction<
      typeof compileJourneyParamsSchema,
      CompileJourneyParams,
      { artifacts: string[] }
    >({
      name: 'CompileJourney',
      description:
        'Compile Android Journey XML to checked, cached IR. This may call the configured AI model for unresolved natural-language steps.',
      paramSchema: compileJourneyParamsSchema,
      call: async ({ configPath, useAI, source }) => ({
        artifacts: await compileConfiguredJourneys(
          allowedConfigPath(configPath, allowedRoot),
          {
            useAI,
            sourcePatterns: sourcePatterns(source),
            allowedRoot,
          },
        ),
      }),
    }),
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
        'Validate Journey IR schemas and source hashes without calling AI or touching the device.',
      paramSchema: validateJourneyParamsSchema,
      call: async ({ configPath, source }) => {
        const journeys = await validateConfiguredJourneys(
          allowedConfigPath(configPath, allowedRoot),
          { sourcePatterns: sourcePatterns(source), allowedRoot },
        );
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
        'Run validated Android Journeys and generate Midscene HTML/JSON reports while the live device preview remains available.',
      paramSchema: runJourneyParamsSchema,
      call: async ({
        configPath,
        engine,
        allowDestructive,
        source,
        runId = `journey-${Date.now()}`,
      }) => {
        if (activeRuns.has(runId)) {
          throw new Error(`Journey run is already active: ${runId}`);
        }
        const selectedEngine = engine ?? options.getDefaultEngine();
        const agent = options.getAgent();
        if (selectedEngine !== 'android-cli' && !agent) {
          throw new Error('The Playground Android agent is not connected');
        }
        const abortController = new AbortController();
        activeRuns.set(runId, abortController);
        try {
          const run = await runConfiguredJourneys(
            allowedConfigPath(configPath, allowedRoot),
            {
              engine: selectedEngine,
              allowDestructive,
              agent,
              signal: abortController.signal,
              recordingEndpoint: options.getRecordingEndpoint?.(),
              sourcePatterns: sourcePatterns(source),
              runId,
              allowedRoot,
            },
          );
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
