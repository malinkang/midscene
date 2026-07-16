import { z } from '@midscene/core';
import type { CLIExtraCommand } from '@midscene/shared/cli';
import {
  compileConfiguredJourneys,
  runConfiguredJourneys,
  validateConfiguredJourneys,
} from './service';
import { JourneyEngineSchema } from './types';

function textResult(text: string, isError = false) {
  return { isError, content: [{ type: 'text' as const, text }] };
}

const configSchema = z
  .string()
  .default('midscene.journey.yml')
  .describe('Path to the Journey YAML configuration');
const sourceSchema = z
  .string()
  .optional()
  .describe('Optional comma-separated source globs overriding source.files');

function sourcePatterns(value: unknown): string[] | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function normalizeJourneyCliArgv(argv: string[]): string[] {
  if (argv[0]?.toLowerCase() !== 'journey') return argv;
  const operation = argv[1]?.toLowerCase();
  if (!operation || !['compile', 'validate', 'run'].includes(operation)) {
    return argv;
  }
  return [`journey-${operation}`, ...argv.slice(2)];
}

export function createAndroidJourneyCliCommands(): CLIExtraCommand[] {
  return [
    {
      name: 'journey-compile',
      def: {
        name: 'journey-compile',
        description:
          'Compile Android Journey XML files into reviewable, cached Journey IR',
        schema: {
          config: configSchema,
          source: sourceSchema,
          useAI: z
            .boolean()
            .optional()
            .describe(
              'Use the configured Midscene planning model for unresolved steps',
            ),
        },
        handler: async (args) => {
          const artifacts = await compileConfiguredJourneys(
            String(args.config),
            {
              ...(typeof args.useAI === 'boolean' ? { useAI: args.useAI } : {}),
              sourcePatterns: sourcePatterns(args.source),
            },
          );
          return textResult(
            `Compiled ${artifacts.length} Journey file(s):\n${artifacts.join('\n')}`,
          );
        },
      },
    },
    {
      name: 'journey-validate',
      def: {
        name: 'journey-validate',
        description:
          'Validate compiled Journey IR schemas and source hashes without calling AI',
        schema: { config: configSchema, source: sourceSchema },
        handler: async (args) => {
          const journeys = await validateConfiguredJourneys(
            String(args.config),
            { sourcePatterns: sourcePatterns(args.source) },
          );
          return textResult(
            `Validated ${journeys.length} compiled Journey file(s)`,
          );
        },
      },
    },
    {
      name: 'journey-run',
      def: {
        name: 'journey-run',
        description:
          'Run compiled Android Journeys with Midscene, Android CLI, or hybrid execution',
        schema: {
          config: configSchema,
          engine: JourneyEngineSchema.optional().describe(
            'Override the configured engine',
          ),
          allowDestructive: z
            .boolean()
            .optional()
            .describe('Allow steps marked destructive'),
          source: sourceSchema,
        },
        handler: async (args) => {
          const engine =
            args.engine === undefined
              ? undefined
              : JourneyEngineSchema.parse(args.engine);
          const run = await runConfiguredJourneys(String(args.config), {
            ...(engine ? { engine } : {}),
            ...(typeof args.allowDestructive === 'boolean'
              ? { allowDestructive: args.allowDestructive }
              : {}),
            sourcePatterns: sourcePatterns(args.source),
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
