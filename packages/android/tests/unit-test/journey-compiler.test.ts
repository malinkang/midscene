import { describe, expect, it } from 'vitest';
import {
  JourneyCaseSchema,
  compileJourney,
  parseJourneyXml,
} from '../../src/journey';

const XML = `
<journey name="Core smoke">
  <description>Checks deterministic compilation.</description>
  <actions>
    <action>Launch the Daily Earn app.</action>
    <action type="tap" by="text" target="Wallet" evidence="true">Tap the Wallet tab.</action>
    <action type="assert" mode="visibleAny" values="Available Balance|Cash Out">Verify Wallet content.</action>
    <action type="assert" mode="withinScreen" by="resourceId" target="progress">Verify that the progress bar is not visually clipped.</action>
  </actions>
</journey>`;

describe('Android Journey compiler', () => {
  it('parses XML attributes into deterministic in-memory steps', () => {
    const parsed = parseJourneyXml(XML, '/repo/journeys/core.xml');
    const result = compileJourney(parsed);

    expect(parsed.actions[1].attributes).toMatchObject({
      type: 'tap',
      by: 'text',
      target: 'Wallet',
    });
    expect(result.sourcePath).toBe('/repo/journeys/core.xml');
    expect(result.steps.map((step) => step.kind)).toEqual([
      'launch',
      'tap',
      'assert',
      'assert',
    ]);
    expect(result.steps[1].selector).toEqual({
      strategy: 'text',
      value: 'Wallet',
    });
    expect(result.steps[2].assertion?.values).toEqual([
      'Available Balance',
      'Cash Out',
    ]);
    expect(result.steps[3].assertion).toMatchObject({
      mode: 'withinScreen',
      selector: { strategy: 'resourceId', value: 'progress' },
    });
  });

  it('rejects malformed XML', () => {
    expect(() => parseJourneyXml('<journey><actions>', 'bad.xml')).toThrow(
      /Invalid Journey XML|exactly one|root/,
    );
  });

  it('rejects unsupported natural-language instructions during validation', () => {
    const parsed = parseJourneyXml(
      `<journey name="Visual"><actions>
        <action>Verify that the colors match the design.</action>
      </actions></journey>`,
      'visual.journey.xml',
    );
    expect(() => compileJourney(parsed)).toThrow(
      /unsupported instruction.*deterministic XML action attributes/i,
    );
  });

  it('rejects unknown attributes and invalid selector regular expressions', () => {
    const unknown = parseJourneyXml(
      `<journey name="Unknown"><actions>
        <action type="tap" by="text" target="Wallet" shell="rm">Tap Wallet.</action>
      </actions></journey>`,
      'unknown.journey.xml',
    );
    expect(() => compileJourney(unknown)).toThrow(
      /unknown action attribute.*shell/i,
    );

    const regex = parseJourneyXml(
      `<journey name="Regex"><actions>
        <action type="tap" by="textRegex" target="[">Tap an amount.</action>
      </actions></journey>`,
      'regex.journey.xml',
    );
    expect(() => compileJourney(regex)).toThrow(/invalid textRegex/i);
  });

  it('rejects assertions without deterministic targets', () => {
    const parsed = parseJourneyXml(
      `<journey name="Assertion"><actions>
        <action type="assert" mode="visibleAny">Verify content.</action>
      </actions></journey>`,
      'assertion.journey.xml',
    );
    expect(() => compileJourney(parsed)).toThrow(
      /visibleAny assertions require selector or values/,
    );
  });

  it('rejects path traversal ids in runtime Journey data', () => {
    expect(() =>
      JourneyCaseSchema.parse({
        schemaVersion: 2,
        sourcePath: 'core.xml',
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

  it('does not let explicit attributes downgrade inferred safety flags', () => {
    const parsed = parseJourneyXml(
      `<journey name="Safety"><actions>
        <action type="tap" by="text" target="Confirm" destructive="false">Confirm withdrawal using the primary action.</action>
        <action type="input" by="text" target="Password" input="test-value" sensitive="false">Fill the password field with the configured test credential.</action>
      </actions></journey>`,
      '/repo/journeys/safety.xml',
    );
    const result = compileJourney(parsed);

    expect(result.steps[0].destructive).toBe(true);
    expect(result.steps[1].sensitive).toBe(true);
  });
});
