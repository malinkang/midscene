import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { z } from 'zod';
import { JourneyEngineSchema } from './types';

export const JourneyConfigSchema = z.object({
  source: z.object({
    files: z.array(z.string().min(1)).min(1),
    root: z.string().default('.'),
  }),
  compile: z
    .object({
      useAI: z.boolean().default(true),
    })
    .default({ useAI: true }),
  execution: z.object({
    engine: JourneyEngineSchema.default('hybrid'),
    deviceId: z.string().optional(),
    compiledDir: z.string().default('docs/tests/journeys/compiled'),
    fallback: z.enum(['step', 'none']).default('step'),
    packageName: z.string().optional(),
    activity: z.string().optional(),
    apk: z.string().optional(),
    installMode: z.enum(['once', 'perJourney', 'never']).default('once'),
    timeoutMs: z.number().int().positive().default(15_000),
    allowDestructive: z.boolean().default(false),
    maxAiTokensPerStep: z.number().int().positive().optional(),
    maxAiTokensPerJourney: z.number().int().positive().optional(),
  }),
  report: z
    .object({
      output: z.string().default('midscene_run/journeys'),
      screenshots: z
        .enum(['failure-only', 'failure-and-key-steps', 'all'])
        .default('failure-and-key-steps'),
      recordVideo: z.boolean().default(false),
      recordingEndpoint: z.string().url().optional(),
    })
    .default({
      output: 'midscene_run/journeys',
      screenshots: 'failure-and-key-steps',
      recordVideo: false,
    }),
});
export type JourneyConfig = z.infer<typeof JourneyConfigSchema>;

export interface LoadedJourneyConfig {
  config: JourneyConfig;
  configPath: string;
  baseDir: string;
  sourceRoot: string;
  compiledDir: string;
  reportOutput: string;
}

export interface LoadJourneyConfigOptions {
  allowedRoot?: string;
}

export function assertPathWithinRoot(
  allowedRoot: string,
  candidate: string,
  label: string,
): string {
  const root = path.resolve(allowedRoot);
  const resolved = path.resolve(candidate);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${label} must be under ${root}`);
  }
  return resolved;
}

async function resolveThroughExistingAncestor(
  candidate: string,
): Promise<string> {
  let current = path.resolve(candidate);
  const missingParts: string[] = [];
  while (true) {
    try {
      return path.join(await realpath(current), ...missingParts);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missingParts.unshift(path.basename(current));
      current = parent;
    }
  }
}

export async function assertResolvedPathWithinRoot(
  allowedRoot: string,
  candidate: string,
  label: string,
): Promise<string> {
  const [resolvedRoot, resolvedCandidate] = await Promise.all([
    resolveThroughExistingAncestor(allowedRoot),
    resolveThroughExistingAncestor(candidate),
  ]);
  assertPathWithinRoot(resolvedRoot, resolvedCandidate, label);
  return path.resolve(candidate);
}

export async function loadJourneyConfig(
  configPath: string,
  options: LoadJourneyConfigOptions = {},
): Promise<LoadedJourneyConfig> {
  const absoluteConfigPath = path.resolve(configPath);
  if (options.allowedRoot) {
    await assertResolvedPathWithinRoot(
      options.allowedRoot,
      absoluteConfigPath,
      'Journey config',
    );
  }
  const baseDir = path.dirname(absoluteConfigPath);
  const raw = await readFile(absoluteConfigPath, 'utf8');
  const parsed = loadYaml(raw);
  const config = JourneyConfigSchema.parse(parsed);
  const sourceRoot = path.resolve(baseDir, config.source.root);
  const compiledDir = path.resolve(baseDir, config.execution.compiledDir);
  const reportOutput = path.resolve(baseDir, config.report.output);

  if (options.allowedRoot) {
    await Promise.all([
      assertResolvedPathWithinRoot(
        options.allowedRoot,
        sourceRoot,
        'source.root',
      ),
      assertResolvedPathWithinRoot(
        options.allowedRoot,
        compiledDir,
        'execution.compiledDir',
      ),
      assertResolvedPathWithinRoot(
        options.allowedRoot,
        reportOutput,
        'report.output',
      ),
      ...(config.execution.apk
        ? [
            assertResolvedPathWithinRoot(
              options.allowedRoot,
              path.resolve(baseDir, config.execution.apk),
              'execution.apk',
            ),
          ]
        : []),
    ]);
  }

  return {
    config,
    configPath: absoluteConfigPath,
    baseDir,
    sourceRoot,
    compiledDir,
    reportOutput,
  };
}
