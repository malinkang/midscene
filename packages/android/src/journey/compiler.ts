import type { AIUsageInfo } from '@midscene/core';
import {
  type ChatCompletionMessageParam,
  callAIWithObjectResponse,
  getModelRuntime,
} from '@midscene/core/ai-model';
import { globalModelConfigManager } from '@midscene/shared/env';
import {
  JOURNEY_COMPILER_VERSION,
  JOURNEY_SCHEMA_VERSION,
  type JourneyCase,
  JourneyCaseSchema,
  type JourneySelector,
  type JourneyStep,
  JourneyStepSchema,
} from './types';
import type { ParsedJourneyXml } from './xml';

export interface JourneyAICompileResult {
  steps: JourneyStep[];
  model?: string;
  usage?: AIUsageInfo;
}

export type JourneyAICompiler = (
  actions: Array<{ id: string; instruction: string }>,
) => Promise<JourneyAICompileResult>;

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

function baseStep(
  id: string,
  instruction: string,
): Pick<
  JourneyStep,
  | 'id'
  | 'originalInstruction'
  | 'timeoutMs'
  | 'destructive'
  | 'sensitive'
  | 'evidence'
> {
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
    id,
    originalInstruction: instruction,
    timeoutMs: 15_000,
    destructive: !isVerification && performsSensitiveAction,
    sensitive: !isVerification && (entersSensitiveData || referencesSecret),
    evidence: isVerification,
  };
}

export function compileJourneyActionDeterministically(
  instruction: string,
  index: number,
): JourneyStep | null {
  const id = `action-${String(index + 1).padStart(3, '0')}`;
  const common = baseStep(id, instruction);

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
      return null;
    }

    const values = extractVisibleAlternatives(instruction);
    if (values.length > 0) {
      return JourneyStepSchema.parse({
        ...common,
        kind: 'assert',
        assertion: { mode: 'visibleAny', values },
      });
    }
    return null;
  }

  if (/^(?:press|tap)\s+(?:the\s+)?android back button/i.test(instruction)) {
    if (/\buntil\b/i.test(instruction)) return null;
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
      return null;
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
    const label = cleanTarget(inputMatch[2]);
    return JourneyStepSchema.parse({
      ...common,
      kind: 'input',
      value: inputMatch[1],
      selector: selectorForLabel(label),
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

  return null;
}

export async function compileJourney(
  source: ParsedJourneyXml,
  options: { aiCompiler?: JourneyAICompiler } = {},
): Promise<JourneyCase> {
  const compiled: Array<JourneyStep | null> = source.actions.map(
    (instruction, index) =>
      compileJourneyActionDeterministically(instruction, index),
  );
  const unresolved = compiled
    .map((step, index) =>
      step
        ? null
        : {
            id: `action-${String(index + 1).padStart(3, '0')}`,
            instruction: source.actions[index],
            index,
          },
    )
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  let aiResult: JourneyAICompileResult | undefined;
  if (unresolved.length > 0 && options.aiCompiler) {
    aiResult = await options.aiCompiler(
      unresolved.map(({ id, instruction }) => ({ id, instruction })),
    );
    const byId = new Map(aiResult.steps.map((step) => [step.id, step]));
    for (const entry of unresolved) {
      const aiStep = byId.get(entry.id);
      if (aiStep) {
        const baseline = baseStep(entry.id, entry.instruction);
        compiled[entry.index] = JourneyStepSchema.parse({
          ...aiStep,
          id: entry.id,
          originalInstruction: entry.instruction,
          destructive: baseline.destructive || aiStep.destructive,
          sensitive: baseline.sensitive || aiStep.sensitive,
        });
      }
    }
  }

  for (const entry of unresolved) {
    if (!compiled[entry.index]) {
      compiled[entry.index] = JourneyStepSchema.parse({
        ...baseStep(entry.id, entry.instruction),
        kind: 'midscene',
        evidence: true,
      });
    }
  }

  return JourneyCaseSchema.parse({
    schemaVersion: JOURNEY_SCHEMA_VERSION,
    compilerVersion: JOURNEY_COMPILER_VERSION,
    source: { path: source.sourcePath, sha256: source.sourceHash },
    id: source.id,
    name: source.name,
    description: source.description,
    steps: compiled,
    compiler: {
      usedAI: Boolean(aiResult),
      model: aiResult?.model,
      promptTokens: aiResult?.usage?.prompt_tokens,
      completionTokens: aiResult?.usage?.completion_tokens,
    },
  });
}

export async function compileUnknownJourneyStepsWithAI(
  actions: Array<{ id: string; instruction: string }>,
): Promise<JourneyAICompileResult> {
  const modelConfig = globalModelConfigManager.getModelConfig('planning');
  const modelRuntime = getModelRuntime(modelConfig);
  const messages: ChatCompletionMessageParam[] = [
    {
      role: 'system',
      content:
        'Compile Android Journey instructions into safe structured steps. Return JSON only as {"steps": [...]}. Allowed kinds are tap, input, press, swipe, assert, wait, and midscene. Never emit shell commands or coordinates. Use midscene when the instruction requires visual judgement, relative layout, WebView/Canvas understanding, an ambiguous target, repeated-until behavior, or cannot be represented safely. Preserve every supplied id.',
    },
    {
      role: 'user',
      content: JSON.stringify({
        schema: {
          id: 'string',
          originalInstruction: 'string',
          kind: 'tap|input|press|swipe|assert|wait|midscene',
          selector:
            'optional {strategy: resourceId|contentDescription|text|textContains|className, value, ordinal?, alternatives?}',
          assertion:
            'optional {mode: appAlive|visibleAny|visibleAll|notVisible, values?, selector?}',
          value: 'optional string',
          pressKey: 'optional back|home|recent',
          swipeDirection: 'optional up|down|left|right',
          durationMs: 'optional positive integer',
          timeoutMs: 15000,
          destructive: 'boolean',
          sensitive:
            'boolean; true for credentials, tokens, payment data, or other private input',
          evidence: 'boolean',
        },
        actions,
      }),
    },
  ];
  const response = await callAIWithObjectResponse<{ steps: unknown[] }>(
    messages,
    modelRuntime,
    { jsonParserSource: 'generic-object', retryTimes: 1 },
  );

  if (!Array.isArray(response.content.steps)) {
    throw new Error('Journey compiler model response is missing steps[]');
  }

  return {
    steps: response.content.steps.map((step) => JourneyStepSchema.parse(step)),
    model: modelConfig.modelName,
    usage: response.usage,
  };
}
