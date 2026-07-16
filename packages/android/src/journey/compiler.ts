import {
  JOURNEY_SCHEMA_VERSION,
  type JourneyCase,
  JourneyCaseSchema,
  type JourneySelector,
  JourneySelectorStrategySchema,
  type JourneyStep,
  type JourneyStepKind,
  JourneyStepKindSchema,
  JourneyStepSchema,
} from './types';
import type { ParsedJourneyXml, ParsedJourneyXmlAction } from './xml';

const ACTION_ATTRIBUTES = new Set([
  'type',
  'by',
  'target',
  'ordinal',
  'mode',
  'values',
  'input',
  'key',
  'direction',
  'durationMs',
  'timeoutMs',
  'optional',
  'destructive',
  'sensitive',
  'evidence',
]);

const ATTRIBUTES_BY_KIND: Record<JourneyStepKind, Set<string>> = {
  launch: new Set(),
  tap: new Set(['by', 'target', 'ordinal']),
  input: new Set(['by', 'target', 'ordinal', 'input']),
  press: new Set(['key']),
  swipe: new Set(['direction', 'durationMs']),
  assert: new Set(['by', 'target', 'ordinal', 'mode', 'values']),
  wait: new Set(['durationMs']),
};

const COMMON_ATTRIBUTES = new Set([
  'type',
  'timeoutMs',
  'optional',
  'destructive',
  'sensitive',
  'evidence',
]);

const quotedTextPattern = /["“”']([^"“”']+)["“”']/g;

function selectorForLabel(label: string): JourneySelector {
  return {
    strategy: 'text',
    value: label,
    alternatives: [
      { strategy: 'contentDescription', value: label },
      { strategy: 'textContains', value: label },
    ],
  };
}

function cleanTarget(value: string): string {
  return value
    .replace(/^(?:or|and)\s+/i, '')
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/\s+(button|tab|icon|link|field|input)$/i, '')
    .replace(/[.。]$/, '')
    .trim();
}

function quotedValues(instruction: string): string[] {
  return Array.from(instruction.matchAll(quotedTextPattern), (match) =>
    match[1].trim(),
  ).filter(Boolean);
}

function extractVisibleAlternatives(instruction: string): string[] {
  const quoted = quotedValues(instruction);
  if (quoted.length > 0) return quoted;

  const anchorMatch =
    instruction.match(/such as\s+(.+)/i) ??
    instruction.match(/(?:shows?|display(?:s|ed)?)\s+(.+)/i);
  if (!anchorMatch) return [];

  return anchorMatch[1]
    .replace(/\s+without crashing.*$/i, '')
    .replace(/[.。]$/, '')
    .split(/\s*,\s*|\s+or\s+/i)
    .map(cleanTarget)
    .filter((value) => value.length > 1 && value.length < 80)
    .slice(0, 12);
}

function parseBoolean(
  value: string | undefined,
  name: string,
): boolean | undefined {
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} must be "true" or "false"`);
}

function parsePositiveInteger(
  value: string | undefined,
  name: string,
): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return Number(value);
}

function parseOrdinal(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new Error('ordinal must be a non-negative integer');
  }
  return Number(value);
}

function inferredSafety(instruction: string) {
  const isVerification = /^(?:verify|check|assert)\b/i.test(instruction);
  const performsSensitiveAction =
    /^(?:tap|click|select|submit|confirm)\b/i.test(instruction) &&
    /(?:confirm (?:withdrawal|cash out)|submit|purchase|delete|pay now)/i.test(
      instruction,
    );
  const entersSensitiveData = /^(?:type|enter|input|fill)\b/i.test(instruction);
  const referencesSecret =
    /(?:password|passcode|one[- ]time code|verification code|\botp\b|access token|secret|card number|bank account|routing number)/i.test(
      instruction,
    );
  return {
    destructive: !isVerification && performsSensitiveAction,
    sensitive: !isVerification && (entersSensitiveData || referencesSecret),
    evidence: isVerification,
  };
}

function explicitSelector(
  attributes: Record<string, string>,
): JourneySelector | undefined {
  const by = attributes.by;
  const target = attributes.target;
  const ordinal = parseOrdinal(attributes.ordinal);
  if (by === undefined && target === undefined && ordinal === undefined) {
    return undefined;
  }
  if (!by || !target) {
    throw new Error('selector attributes require both by and target');
  }
  return {
    strategy: JourneySelectorStrategySchema.parse(by),
    value: target,
    ...(ordinal === undefined ? {} : { ordinal }),
  };
}

function explicitValues(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const values = value
    .split('|')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (values.length === 0) throw new Error('values must not be empty');
  return values;
}

function baseStep(
  id: string,
  action: ParsedJourneyXmlAction,
): Pick<
  JourneyStep,
  | 'id'
  | 'originalInstruction'
  | 'timeoutMs'
  | 'optional'
  | 'destructive'
  | 'sensitive'
  | 'evidence'
> {
  const inferred = inferredSafety(action.instruction);
  const explicitDestructive = parseBoolean(
    action.attributes.destructive,
    'destructive',
  );
  const explicitSensitive = parseBoolean(
    action.attributes.sensitive,
    'sensitive',
  );
  return {
    id,
    originalInstruction: action.instruction,
    timeoutMs:
      parsePositiveInteger(action.attributes.timeoutMs, 'timeoutMs') ?? 15_000,
    optional: parseBoolean(action.attributes.optional, 'optional') ?? false,
    destructive: inferred.destructive || explicitDestructive === true,
    sensitive: inferred.sensitive || explicitSensitive === true,
    evidence:
      parseBoolean(action.attributes.evidence, 'evidence') ?? inferred.evidence,
  };
}

function validateAttributes(
  kind: JourneyStepKind,
  attributes: Record<string, string>,
): void {
  const unknown = Object.keys(attributes).filter(
    (name) => !ACTION_ATTRIBUTES.has(name),
  );
  if (unknown.length > 0) {
    throw new Error(`unknown action attribute(s): ${unknown.join(', ')}`);
  }
  const invalid = Object.keys(attributes).filter(
    (name) =>
      !COMMON_ATTRIBUTES.has(name) && !ATTRIBUTES_BY_KIND[kind].has(name),
  );
  if (invalid.length > 0) {
    throw new Error(
      `${kind} action does not support attribute(s): ${invalid.join(', ')}`,
    );
  }
}

function inferJourneyStep(
  action: ParsedJourneyXmlAction,
  index: number,
): JourneyStep | undefined {
  const instruction = action.instruction;
  const id = `action-${String(index + 1).padStart(3, '0')}`;
  const common = baseStep(id, action);

  if (/^(?:launch|start)\b/i.test(instruction)) {
    return JourneyStepSchema.parse({
      ...common,
      kind: 'launch',
      evidence: true,
    });
  }

  if (/^(?:verify|check|assert)\b/i.test(instruction)) {
    if (
      /(?:stays? open|does not (?:show a system )?crash|not crash|app is running)/i.test(
        instruction,
      )
    ) {
      return JourneyStepSchema.parse({
        ...common,
        kind: 'assert',
        assertion: { mode: 'appAlive' },
      });
    }
    if (
      /(?:visually|clipped|color|separated|spacing|overlap|aligned)/i.test(
        instruction,
      )
    ) {
      return undefined;
    }
    const values = extractVisibleAlternatives(instruction);
    if (values.length > 0) {
      return JourneyStepSchema.parse({
        ...common,
        kind: 'assert',
        assertion: { mode: 'visibleAny', values },
      });
    }
    return undefined;
  }

  if (/^(?:press|tap)\s+(?:the\s+)?android back button/i.test(instruction)) {
    if (/\buntil\b/i.test(instruction)) return undefined;
    return JourneyStepSchema.parse({
      ...common,
      kind: 'press',
      pressKey: 'back',
      evidence: true,
    });
  }
  if (/^(?:press|tap)\s+(?:the\s+)?android home button/i.test(instruction)) {
    return JourneyStepSchema.parse({
      ...common,
      kind: 'press',
      pressKey: 'home',
      evidence: true,
    });
  }

  const tapMatch = instruction.match(
    /^(?:tap|click)\s+(.+?)(?:\s+in the bottom navigation)?[.。]?$/i,
  );
  if (tapMatch) {
    const rawTarget = tapMatch[1];
    if (/^(?:the\s+)?(?:first|last|visible|back arrow)/i.test(rawTarget)) {
      return undefined;
    }
    const label = quotedValues(rawTarget)[0] || cleanTarget(rawTarget);
    if (label) {
      return JourneyStepSchema.parse({
        ...common,
        kind: 'tap',
        selector: selectorForLabel(label),
        evidence: /(?:tab|cash out|continue|submit|confirm)/i.test(instruction),
      });
    }
  }

  const inputMatch = instruction.match(
    /^(?:type|enter|input)\s+["“”']([^"“”']+)["“”']\s+(?:in|into)\s+(.+?)[.。]?$/i,
  );
  if (inputMatch) {
    return JourneyStepSchema.parse({
      ...common,
      kind: 'input',
      value: inputMatch[1],
      selector: selectorForLabel(cleanTarget(inputMatch[2])),
    });
  }

  const swipeMatch = instruction.match(
    /^(?:swipe|scroll)\s+(up|down|left|right)/i,
  );
  if (swipeMatch) {
    return JourneyStepSchema.parse({
      ...common,
      kind: 'swipe',
      swipeDirection: swipeMatch[1].toLowerCase(),
    });
  }

  const waitMatch = instruction.match(
    /^(?:wait|sleep)(?:\s+for)?\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|seconds?)/i,
  );
  if (waitMatch) {
    const amount = Number(waitMatch[1]);
    const durationMs = /^m/i.test(waitMatch[2]) ? amount : amount * 1000;
    return JourneyStepSchema.parse({
      ...common,
      kind: 'wait',
      durationMs: Math.max(1, Math.round(durationMs)),
    });
  }
  return undefined;
}

function compileExplicitAction(
  action: ParsedJourneyXmlAction,
  index: number,
  inferred: JourneyStep | undefined,
): JourneyStep {
  const id = `action-${String(index + 1).padStart(3, '0')}`;
  const kind = JourneyStepKindSchema.parse(
    action.attributes.type ?? inferred?.kind,
  );
  validateAttributes(kind, action.attributes);
  const common = baseStep(id, action);
  const selector = explicitSelector(action.attributes) ?? inferred?.selector;
  const durationMs = parsePositiveInteger(
    action.attributes.durationMs,
    'durationMs',
  );

  switch (kind) {
    case 'launch':
      return JourneyStepSchema.parse({ ...common, kind });
    case 'tap':
      return JourneyStepSchema.parse({ ...common, kind, selector });
    case 'input':
      return JourneyStepSchema.parse({
        ...common,
        kind,
        selector,
        value: action.attributes.input ?? inferred?.value,
      });
    case 'press':
      return JourneyStepSchema.parse({
        ...common,
        kind,
        pressKey: action.attributes.key ?? inferred?.pressKey,
      });
    case 'swipe':
      return JourneyStepSchema.parse({
        ...common,
        kind,
        swipeDirection: action.attributes.direction ?? inferred?.swipeDirection,
        durationMs: durationMs ?? inferred?.durationMs,
      });
    case 'wait':
      return JourneyStepSchema.parse({
        ...common,
        kind,
        durationMs: durationMs ?? inferred?.durationMs,
      });
    case 'assert': {
      const mode = action.attributes.mode ?? inferred?.assertion?.mode;
      const values =
        explicitValues(action.attributes.values) ?? inferred?.assertion?.values;
      return JourneyStepSchema.parse({
        ...common,
        kind,
        assertion: {
          mode,
          ...(values ? { values } : {}),
          ...(selector ? { selector } : {}),
        },
      });
    }
  }
}

export function compileJourneyActionDeterministically(
  action: ParsedJourneyXmlAction | string,
  index: number,
): JourneyStep | undefined {
  const normalized =
    typeof action === 'string'
      ? { instruction: action, attributes: {} }
      : action;
  const inferred = inferJourneyStep(normalized, index);
  if (Object.keys(normalized.attributes).length === 0) return inferred;
  return compileExplicitAction(normalized, index, inferred);
}

export function compileJourney(source: ParsedJourneyXml): JourneyCase {
  const steps = source.actions.map((action, index) => {
    try {
      const step = compileJourneyActionDeterministically(action, index);
      if (step) return step;
      throw new Error(
        'unsupported instruction; add deterministic XML action attributes',
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Invalid Journey action ${index + 1} in ${source.sourcePath}: ${message}. Instruction: ${JSON.stringify(action.instruction)}`,
      );
    }
  });

  return JourneyCaseSchema.parse({
    schemaVersion: JOURNEY_SCHEMA_VERSION,
    sourcePath: source.sourcePath,
    id: source.id,
    name: source.name,
    description: source.description,
    steps,
  });
}
