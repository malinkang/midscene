import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { glob } from 'glob';
import { assertResolvedPathWithinRoot } from './config';
import {
  JOURNEY_COMPILER_VERSION,
  type JourneyCase,
  JourneyCaseSchema,
} from './types';
import { readJourneyXml } from './xml';

export async function resolveJourneySourceFiles(
  patterns: string[],
  sourceRoot: string,
): Promise<string[]> {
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

export function getJourneyArtifactPath(
  sourcePath: string,
  sourceRoot: string,
  compiledDir: string,
): string {
  const relative = path.relative(sourceRoot, sourcePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Journey source is outside source.root: ${sourcePath}`);
  }
  const parsed = path.parse(relative);
  const fileName = parsed.name.endsWith('.journey')
    ? `${parsed.name}.json`
    : `${parsed.name}.journey.json`;
  return path.join(compiledDir, parsed.dir, fileName);
}

export async function writeJourneyArtifact(
  artifactPath: string,
  journey: JourneyCase,
): Promise<void> {
  await mkdir(path.dirname(artifactPath), { recursive: true });
  await writeFile(
    artifactPath,
    `${JSON.stringify(journey, null, 2)}\n`,
    'utf8',
  );
}

export async function readJourneyArtifact(
  artifactPath: string,
): Promise<JourneyCase> {
  const raw = await readFile(artifactPath, 'utf8');
  try {
    return JourneyCaseSchema.parse(JSON.parse(raw));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Invalid compiled Journey artifact ${artifactPath}: ${message}`,
    );
  }
}

export async function validateJourneyArtifact(
  sourcePath: string,
  artifactPath: string,
): Promise<JourneyCase> {
  const [source, artifact] = await Promise.all([
    readJourneyXml(sourcePath),
    readJourneyArtifact(artifactPath),
  ]);
  if (artifact.source.sha256 !== source.sourceHash) {
    throw new Error(
      `Stale compiled Journey artifact for ${sourcePath}; run journey compile`,
    );
  }
  if (artifact.compilerVersion !== JOURNEY_COMPILER_VERSION) {
    throw new Error(
      `Compiled Journey ${artifactPath} uses compiler ${artifact.compilerVersion}; expected ${JOURNEY_COMPILER_VERSION}`,
    );
  }
  return artifact;
}
