import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadJourneyConfig,
  resolveJourneySourceFiles,
} from '../../src/journey';

function config(overrides: {
  sourceRoot?: string;
  compiledDir?: string;
  reportOutput?: string;
  apk?: string;
}): string {
  return `
source:
  root: ${overrides.sourceRoot ?? 'journeys'}
  files: ["*.journey.xml"]
execution:
  compiledDir: ${overrides.compiledDir ?? 'compiled'}
  ${overrides.apk ? `apk: ${overrides.apk}` : ''}
report:
  output: ${overrides.reportOutput ?? 'reports'}
`;
}

describe('Android Journey config isolation', () => {
  it.each([
    ['source.root', { sourceRoot: '../../outside' }],
    ['execution.compiledDir', { compiledDir: '../../outside' }],
    ['report.output', { reportOutput: '../../outside' }],
    ['execution.apk', { apk: '../../outside.apk' }],
  ])('rejects %s outside the Playground root', async (label, overrides) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'midscene-root-'));
    const project = path.join(root, 'project');
    await mkdir(project);
    const configPath = path.join(project, 'midscene.journey.yml');
    await writeFile(configPath, config(overrides), 'utf8');

    await expect(
      loadJourneyConfig(configPath, { allowedRoot: root }),
    ).rejects.toThrow(new RegExp(`${label} must be under`));
  });

  it('rejects source globs that escape source.root', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'midscene-root-'));
    const sourceRoot = path.join(root, 'journeys');
    const outsideRoot = path.join(root, 'outside');
    await Promise.all([mkdir(sourceRoot), mkdir(outsideRoot)]);
    await writeFile(
      path.join(outsideRoot, 'escape.journey.xml'),
      '<journey name="Escape"><actions><action>Wait 1 second.</action></actions></journey>',
      'utf8',
    );

    await expect(
      resolveJourneySourceFiles(['../outside/*.journey.xml'], sourceRoot),
    ).rejects.toThrow(/Journey source must be under/);
  });

  it('rejects a source.root symlink that resolves outside the Playground root', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'midscene-root-'));
    const outside = await mkdtemp(path.join(os.tmpdir(), 'midscene-outside-'));
    await symlink(outside, path.join(root, 'journeys'));
    const configPath = path.join(root, 'midscene.journey.yml');
    await writeFile(configPath, config({}), 'utf8');

    await expect(
      loadJourneyConfig(configPath, { allowedRoot: root }),
    ).rejects.toThrow(/source.root must be under/);
  });
});
