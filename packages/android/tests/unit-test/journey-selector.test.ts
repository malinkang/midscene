import { describe, expect, it } from 'vitest';
import {
  flattenAndroidLayout,
  parseAndroidBounds,
  resolveJourneySelector,
} from '../../src/journey';

describe('Android Journey selector', () => {
  const layout = {
    children: [
      {
        text: 'Wallet',
        resourceId: 'com.example:id/wallet',
        bounds: '[0,100][120,180]',
        enabled: true,
      },
      {
        text: 'Wallet',
        resourceId: 'com.example:id/wallet_title',
        bounds: { left: 20, top: 200, right: 200, bottom: 260 },
      },
    ],
  };

  it('normalizes layout nodes and bounds', () => {
    const nodes = flattenAndroidLayout(layout);
    expect(nodes).toHaveLength(2);
    expect(parseAndroidBounds('[1,2][30,40]')).toEqual({
      left: 1,
      top: 2,
      right: 30,
      bottom: 40,
    });
  });

  it('uses the center coordinate returned by Android CLI as a tap point', () => {
    const [node] = flattenAndroidLayout([
      { text: 'Continue with Google', center: '[540,1732]' },
    ]);
    expect(node.bounds).toEqual({
      left: 540,
      top: 1732,
      right: 540,
      bottom: 1732,
    });
    expect(node.pointOnly).toBe(true);
    expect(
      resolveJourneySelector([node], {
        strategy: 'text',
        value: 'Continue with Google',
      }).bounds,
    ).toEqual(node.bounds);
  });

  it('refuses ambiguous matches unless an ordinal is supplied', () => {
    const nodes = flattenAndroidLayout(layout);
    expect(() =>
      resolveJourneySelector(nodes, { strategy: 'text', value: 'Wallet' }),
    ).toThrow(/matched 2 nodes/);
    expect(
      resolveJourneySelector(nodes, {
        strategy: 'text',
        value: 'Wallet',
        ordinal: 1,
      }).resourceId,
    ).toBe('com.example:id/wallet_title');
    expect(() =>
      resolveJourneySelector(nodes, {
        strategy: 'text',
        value: 'Wallet',
        ordinal: 2,
      }),
    ).toThrow(/out of range/);
  });

  it('uses ordered selector alternatives', () => {
    const nodes = flattenAndroidLayout(layout);
    expect(
      resolveJourneySelector(nodes, {
        strategy: 'contentDescription',
        value: 'Wallet',
        alternatives: [{ strategy: 'resourceId', value: 'wallet' }],
      }).resourceId,
    ).toBe('com.example:id/wallet');
  });

  it('matches visible text with a reviewed regular expression', () => {
    const nodes = flattenAndroidLayout({
      nodes: [{ text: '$12.50', bounds: '[0,0][100,100]' }],
    });
    expect(
      resolveJourneySelector(nodes, {
        strategy: 'textRegex',
        value: '^\\$\\d+\\.\\d{2}$',
      }).text,
    ).toBe('$12.50');
  });
});
