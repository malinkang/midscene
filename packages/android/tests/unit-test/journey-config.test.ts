import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertResolvedPathWithinRoot,
  resolveJourneySourceFiles,
  validateJourneys,
} from '../../src/journey';

const XML =
  '<journey name="Smoke"><actions><action>Wait 1 second.</action></actions></journey>';

describe('Android Journey path isolation', () => {
  it('rejects a Journey directory outside the Playground root', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'midscene-root-'));
    const outside = await mkdtemp(path.join(os.tmpdir(), 'midscene-outside-'));
    await writeFile(path.join(outside, 'smoke.journey.xml'), XML, 'utf8');

    await expect(
      validateJourneys({ journeyDir: outside, allowedRoot: root }),
    ).rejects.toThrow(/Journey directory must be under/);
  });

  it('rejects source globs that escape the Journey directory', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'midscene-root-'));
    const sourceRoot = path.join(root, 'journeys');
    const outsideRoot = path.join(root, 'outside');
    await Promise.all([mkdir(sourceRoot), mkdir(outsideRoot)]);
    await writeFile(path.join(outsideRoot, 'escape.journey.xml'), XML, 'utf8');

    await expect(
      resolveJourneySourceFiles(['../outside/*.journey.xml'], sourceRoot),
    ).rejects.toThrow(/Journey source must be under/);
  });

  it('rejects a Journey directory symlink that resolves outside the root', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'midscene-root-'));
    const outside = await mkdtemp(path.join(os.tmpdir(), 'midscene-outside-'));
    await writeFile(path.join(outside, 'smoke.journey.xml'), XML, 'utf8');
    const linked = path.join(root, 'journeys');
    await symlink(outside, linked);

    await expect(
      validateJourneys({ journeyDir: linked, allowedRoot: root }),
    ).rejects.toThrow(/Journey directory must be under/);
  });

  it('accepts unresolved output paths under the allowed root', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'midscene-root-'));
    const output = path.join(root, 'reports', 'next-run');
    await expect(
      assertResolvedPathWithinRoot(root, output, 'Journey report output'),
    ).resolves.toBe(output);
  });
});
