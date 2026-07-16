import type { JourneyMatchedNode, JourneySelector } from './types';

export interface AndroidLayoutNode {
  text?: string;
  resourceId?: string;
  contentDescription?: string;
  className?: string;
  enabled: boolean;
  visible: boolean;
  bounds?: { left: number; top: number; right: number; bottom: number };
  pointOnly?: boolean;
  raw: Record<string, unknown>;
}

const TEXT_KEYS = ['text', 'label', 'name', 'value'];
const RESOURCE_ID_KEYS = ['resourceId', 'resource-id', 'resource_id', 'id'];
const CONTENT_DESCRIPTION_KEYS = [
  'contentDescription',
  'content-desc',
  'content_description',
  'accessibilityLabel',
];
const CLASS_KEYS = ['className', 'class', 'type', 'widgetClass'];
const BOUNDS_KEYS = ['bounds', 'boundsInScreen', 'rect', 'frame'];
const CENTER_KEYS = ['center', 'centerInScreen'];

function readString(
  object: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const value = object[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function readBoolean(
  object: Record<string, unknown>,
  keys: string[],
  defaultValue: boolean,
): boolean {
  for (const key of keys) {
    const value = object[key];
    if (typeof value === 'boolean') return value;
    if (value === 'true') return true;
    if (value === 'false') return false;
  }
  return defaultValue;
}

function finiteNumber(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function parseAndroidBounds(
  value: unknown,
): AndroidLayoutNode['bounds'] {
  if (typeof value === 'string') {
    const match = value.match(
      /\[\s*(-?\d+)\s*,\s*(-?\d+)\s*\]\s*\[\s*(-?\d+)\s*,\s*(-?\d+)\s*\]/,
    );
    if (match) {
      return {
        left: Number(match[1]),
        top: Number(match[2]),
        right: Number(match[3]),
        bottom: Number(match[4]),
      };
    }
  }
  if (Array.isArray(value) && value.length >= 4) {
    const [left, top, right, bottom] = value.map(finiteNumber);
    if ([left, top, right, bottom].every((part) => part !== undefined)) {
      return {
        left: left!,
        top: top!,
        right: right!,
        bottom: bottom!,
      };
    }
  }
  if (value && typeof value === 'object') {
    const rect = value as Record<string, unknown>;
    const left = finiteNumber(rect.left ?? rect.x);
    const top = finiteNumber(rect.top ?? rect.y);
    let right = finiteNumber(rect.right);
    let bottom = finiteNumber(rect.bottom);
    const width = finiteNumber(rect.width);
    const height = finiteNumber(rect.height);
    if (right === undefined && left !== undefined && width !== undefined) {
      right = left + width;
    }
    if (bottom === undefined && top !== undefined && height !== undefined) {
      bottom = top + height;
    }
    if ([left, top, right, bottom].every((part) => part !== undefined)) {
      return { left: left!, top: top!, right: right!, bottom: bottom! };
    }
  }
  return undefined;
}

function parseAndroidCenter(value: unknown): AndroidLayoutNode['bounds'] {
  let x: number | undefined;
  let y: number | undefined;
  if (typeof value === 'string') {
    const match = value.match(
      /\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]/,
    );
    if (match) {
      x = Number(match[1]);
      y = Number(match[2]);
    }
  } else if (Array.isArray(value) && value.length >= 2) {
    x = finiteNumber(value[0]);
    y = finiteNumber(value[1]);
  } else if (value && typeof value === 'object') {
    const center = value as Record<string, unknown>;
    x = finiteNumber(center.x);
    y = finiteNumber(center.y);
  }
  if (x === undefined || y === undefined) return undefined;
  return { left: x, top: y, right: x, bottom: y };
}

function normalizeLayoutNode(raw: Record<string, unknown>): AndroidLayoutNode {
  let bounds: AndroidLayoutNode['bounds'];
  let pointOnly = false;
  for (const key of BOUNDS_KEYS) {
    bounds = parseAndroidBounds(raw[key]);
    if (bounds) break;
  }
  if (!bounds) {
    for (const key of CENTER_KEYS) {
      bounds = parseAndroidCenter(raw[key]);
      if (bounds) {
        pointOnly = true;
        break;
      }
    }
  }
  return {
    text: readString(raw, TEXT_KEYS),
    resourceId: readString(raw, RESOURCE_ID_KEYS),
    contentDescription: readString(raw, CONTENT_DESCRIPTION_KEYS),
    className: readString(raw, CLASS_KEYS),
    enabled: readBoolean(raw, ['enabled', 'isEnabled'], true),
    visible: readBoolean(raw, ['visible', 'displayed', 'isVisible'], true),
    bounds,
    pointOnly,
    raw,
  };
}

function looksLikeNode(raw: Record<string, unknown>): boolean {
  return [
    ...TEXT_KEYS,
    ...RESOURCE_ID_KEYS,
    ...CONTENT_DESCRIPTION_KEYS,
    ...BOUNDS_KEYS,
    ...CENTER_KEYS,
  ].some((key) => key in raw);
}

export function flattenAndroidLayout(layout: unknown): AndroidLayoutNode[] {
  const nodes: AndroidLayoutNode[] = [];
  const seen = new Set<object>();
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object' || seen.has(value as object))
      return;
    seen.add(value as object);
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const object = value as Record<string, unknown>;
    if (looksLikeNode(object)) nodes.push(normalizeLayoutNode(object));
    Object.values(object).forEach(visit);
  };
  visit(layout);
  return nodes;
}

function nodeValue(
  node: AndroidLayoutNode,
  strategy: JourneySelector['strategy'],
): string | undefined {
  switch (strategy) {
    case 'resourceId':
      return node.resourceId;
    case 'contentDescription':
      return node.contentDescription;
    case 'text':
    case 'textContains':
    case 'textRegex':
      return node.text;
    case 'className':
      return node.className;
  }
}

function matches(
  node: AndroidLayoutNode,
  selector: Pick<JourneySelector, 'strategy' | 'value'>,
): boolean {
  const actual = nodeValue(node, selector.strategy);
  if (!actual) return false;
  if (selector.strategy === 'textContains') {
    return actual
      .toLocaleLowerCase()
      .includes(selector.value.toLocaleLowerCase());
  }
  if (selector.strategy === 'textRegex') {
    return new RegExp(selector.value, 'i').test(actual);
  }
  if (selector.strategy === 'resourceId' && !selector.value.includes(':id/')) {
    return (
      actual === selector.value || actual.endsWith(`:id/${selector.value}`)
    );
  }
  return actual.toLocaleLowerCase() === selector.value.toLocaleLowerCase();
}

export type JourneySelectorErrorCode =
  | 'NOT_FOUND'
  | 'AMBIGUOUS'
  | 'ORDINAL_OUT_OF_RANGE';

export class JourneySelectorError extends Error {
  constructor(
    readonly code: JourneySelectorErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'JourneySelectorError';
  }
}

export function resolveJourneySelector(
  nodes: AndroidLayoutNode[],
  selector: JourneySelector,
  options: { requireEnabled?: boolean } = {},
): JourneyMatchedNode {
  const candidates = [selector, ...(selector.alternatives ?? [])];
  for (const candidate of candidates) {
    const matching = nodes.filter(
      (node) =>
        node.visible &&
        (!options.requireEnabled || node.enabled) &&
        Boolean(node.bounds) &&
        matches(node, candidate),
    );
    if (matching.length === 0) continue;
    const ordinal = candidate.ordinal ?? selector.ordinal;
    if (ordinal === undefined && matching.length > 1) {
      throw new JourneySelectorError(
        'AMBIGUOUS',
        `Selector ${candidate.strategy}=${JSON.stringify(candidate.value)} matched ${matching.length} nodes; add ordinal`,
      );
    }
    const node = matching[ordinal ?? 0];
    if (!node) {
      throw new JourneySelectorError(
        'ORDINAL_OUT_OF_RANGE',
        `Selector ordinal ${ordinal} is out of range for ${matching.length} matches`,
      );
    }
    return {
      strategy: candidate.strategy,
      value: candidate.value,
      text: node.text,
      resourceId: node.resourceId,
      contentDescription: node.contentDescription,
      className: node.className,
      bounds: node.bounds!,
      pointOnly: node.pointOnly,
    };
  }
  throw new JourneySelectorError(
    'NOT_FOUND',
    `No visible node matched ${selector.strategy}=${JSON.stringify(selector.value)}`,
  );
}
