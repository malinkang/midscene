import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  type JourneyAICompiler,
  JourneyCaseSchema,
  compileJourney,
  getJourneyArtifactPath,
  parseJourneyXml,
  validateJourneyArtifact,
  writeJourneyArtifact,
} from '../../src/journey';

const XML = `
<journey name="Core smoke">
  <description>Checks deterministic compilation.</description>
  <actions>
    <action>Launch the Daily Earn app.</action>
    <action>Tap the Wallet tab in the bottom navigation.</action>
    <action>Verify that the page shows Available Balance or Cash Out.</action>
    <action>Verify that the progress bar is not visually clipped.</action>
  </actions>
</journey>`;

describe('Android Journey compiler', () => {
  it('parses XML and compiles deterministic steps before one batched AI fallback', async () => {
    const parsed = parseJourneyXml(XML, '/repo/journeys/core.xml');
    const aiCompiler = vi.fn<JourneyAICompiler>(async (actions) => ({
      steps: actions.map((action) => ({
        id: action.id,
        originalInstruction: action.instruction,
        kind: 'midscene' as const,
        timeoutMs: 15_000,
        destructive: false,
        sensitive: false,
        evidence: true,
      })),
    }));
    const result = await compileJourney(parsed, { aiCompiler });

    expect(result.steps.map((step) => step.kind)).toEqual([
      'launch',
      'tap',
      'assert',
      'midscene',
    ]);
    expect(result.steps[1].selector?.value).toBe('Wallet');
    expect(result.steps[2].assertion?.values).toEqual([
      'Available Balance',
      'Cash Out',
    ]);
    expect(aiCompiler).toHaveBeenCalledTimes(1);
    expect(aiCompiler.mock.calls[0][0]).toHaveLength(1);
  });

  it('rejects malformed XML', () => {
    expect(() => parseJourneyXml('<journey><actions>', 'bad.xml')).toThrow(
      /Invalid Journey XML|exactly one|root/,
    );
  });

  it('rejects a stale checked-in artifact after source changes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'midscene-journey-'));
    const sourcePath = path.join(root, 'core.xml');
    const compiledDir = path.join(root, 'compiled');
    await writeFile(sourcePath, XML, 'utf8');
    const parsed = parseJourneyXml(XML, sourcePath);
    const artifact = await compileJourney(parsed);
    const artifactPath = getJourneyArtifactPath(sourcePath, root, compiledDir);
    await writeJourneyArtifact(artifactPath, artifact);
    await expect(
      validateJourneyArtifact(sourcePath, artifactPath),
    ).resolves.toBeTruthy();

    await writeFile(sourcePath, XML.replace('Wallet', 'Tasks'), 'utf8');
    await expect(
      validateJourneyArtifact(sourcePath, artifactPath),
    ).rejects.toThrow(/Stale compiled Journey artifact/);
    expect(JSON.parse(await readFile(artifactPath, 'utf8')).source.sha256).toBe(
      artifact.source.sha256,
    );
  });

  it('rejects path traversal ids in checked Journey IR', () => {
    expect(() =>
      JourneyCaseSchema.parse({
        schemaVersion: 1,
        compilerVersion: '1.0.0',
        source: { path: 'core.xml', sha256: 'a'.repeat(64) },
        id: '../outside',
        name: 'Unsafe',
        steps: [
          {
            id: '../../step',
            originalInstruction: 'Wait 1 ms.',
            kind: 'wait',
            durationMs: 1,
          },
        ],
      }),
    ).toThrow(/safe artifact id/);
  });

  it('does not let AI downgrade destructive or sensitive safety flags', async () => {
    const parsed = parseJourneyXml(
      `<journey name="Safety"><actions>
        <action>Confirm withdrawal using the primary action.</action>
        <action>Fill the password field with the configured test credential.</action>
      </actions></journey>`,
      '/repo/journeys/safety.xml',
    );
    const aiCompiler = vi.fn<JourneyAICompiler>(async (actions) => ({
      steps: actions.map((action) => ({
        id: action.id,
        originalInstruction: action.instruction,
        kind: 'midscene' as const,
        timeoutMs: 15_000,
        destructive: false,
        sensitive: false,
        evidence: false,
      })),
    }));

    const result = await compileJourney(parsed, { aiCompiler });

    expect(result.steps[0].destructive).toBe(true);
    expect(result.steps[1].sensitive).toBe(true);
  });
});
