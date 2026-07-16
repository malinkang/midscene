import { z } from '@midscene/core';
import type { CLIExtraCommand } from '@midscene/shared/cli';
import { runJourneys, validateJourneys } from './service';

function textResult(text: string, isError = false) {
  return { isError, content: [{ type: 'text' as const, text }] };
}

const journeyDirSchema = z
  .string()
  .default(process.env.MIDSCENE_JOURNEY_DIR ?? '.')
  .describe('Directory containing Journey XML files');
const sourceSchema = z
  .string()
  .default(process.env.MIDSCENE_JOURNEY_SOURCE ?? '*.journey.xml')
  .describe('Comma-separated Journey XML source globs');

function sourcePatterns(value: unknown): string[] {
  return String(value ?? '*.journey.xml')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function normalizeJourneyCliArgv(argv: string[]): string[] {
  if (argv[0]?.toLowerCase() !== 'journey') return argv;
  const operation = argv[1]?.toLowerCase();
  if (!operation || !['validate', 'run'].includes(operation)) return argv;
  return [`journey-${operation}`, ...argv.slice(2)];
}

export function createAndroidJourneyCliCommands(): CLIExtraCommand[] {
  return [
    {
      name: 'journey-validate',
      def: {
        name: 'journey-validate',
        description:
          'Parse and validate Android Journey XML without AI or device access',
        schema: { journeyDir: journeyDirSchema, source: sourceSchema },
        handler: async (args) => {
          const journeys = await validateJourneys({
            journeyDir: String(args.journeyDir),
            sourcePatterns: sourcePatterns(args.source),
          });
          return textResult(
            `Validated ${journeys.length} Journey XML file(s) (${journeys.reduce((total, journey) => total + journey.steps.length, 0)} steps)`,
          );
        },
      },
    },
    {
      name: 'journey-run',
      def: {
        name: 'journey-run',
        description:
          'Run Android Journey XML with deterministic Android CLI and ADB execution',
        schema: {
          journeyDir: journeyDirSchema,
          source: sourceSchema,
          deviceId: z.string().optional(),
          apk: z.string().optional(),
          packageName: z.string().optional(),
          activity: z.string().optional(),
          installMode: z.enum(['once', 'perJourney', 'never']).default('once'),
          timeoutMs: z.number().int().positive().default(15_000),
          allowDestructive: z.boolean().default(false),
          reportOutput: z
            .string()
            .default(
              process.env.MIDSCENE_JOURNEY_REPORT_ROOT ??
                'midscene_run/journeys',
            ),
          screenshots: z
            .enum(['failure-only', 'failure-and-key-steps', 'all'])
            .default('failure-and-key-steps'),
          recordVideo: z.boolean().default(false),
          recordingEndpoint: z.string().url().optional(),
        },
        handler: async (args) => {
          const run = await runJourneys({
            journeyDir: String(args.journeyDir),
            sourcePatterns: sourcePatterns(args.source),
            reportOutput: String(args.reportOutput),
            execution: {
              deviceId: optionalString(args.deviceId),
              apk: optionalString(args.apk),
              packageName: optionalString(args.packageName),
              activity: optionalString(args.activity),
              installMode: args.installMode as 'once' | 'perJourney' | 'never',
              timeoutMs: Number(args.timeoutMs),
              allowDestructive: Boolean(args.allowDestructive),
            },
            report: {
              screenshots: args.screenshots as
                | 'failure-only'
                | 'failure-and-key-steps'
                | 'all',
              recordVideo: Boolean(args.recordVideo),
              recordingEndpoint: optionalString(args.recordingEndpoint),
            },
          });
          const failed = run.results.filter(
            (result) => result.status === 'FAILED',
          );
          return textResult(
            `${failed.length === 0 ? 'Journey run passed' : 'Journey run failed'}: ${run.results.length - failed.length}/${run.results.length}\nSummary: ${run.summaryPath}`,
            failed.length > 0,
          );
        },
      },
    },
  ];
}
