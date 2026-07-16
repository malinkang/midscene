import { z } from 'zod';

export const JOURNEY_SCHEMA_VERSION = 1;
export const JOURNEY_COMPILER_VERSION = '1.1.0';
export const JOURNEY_REDACTED_VALUE = '[REDACTED]';
export const JOURNEY_REDACTED_INSTRUCTION = '[REDACTED SENSITIVE STEP]';
const SafeArtifactIdSchema = z
  .string()
  .min(1)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, 'must be a safe artifact id');

export const JourneyEngineSchema = z.enum([
  'midscene',
  'android-cli',
  'hybrid',
]);
export type JourneyEngine = z.infer<typeof JourneyEngineSchema>;

export const JourneyStepStatusSchema = z.enum(['PASSED', 'FAILED', 'SKIPPED']);
export type JourneyStepStatus = z.infer<typeof JourneyStepStatusSchema>;

export const JourneyStepKindSchema = z.enum([
  'launch',
  'tap',
  'input',
  'press',
  'swipe',
  'assert',
  'wait',
  'midscene',
]);
export type JourneyStepKind = z.infer<typeof JourneyStepKindSchema>;

export const JourneySelectorStrategySchema = z.enum([
  'resourceId',
  'contentDescription',
  'text',
  'textContains',
  'className',
]);

const JourneySelectorAlternativeSchema = z.object({
  strategy: JourneySelectorStrategySchema,
  value: z.string().min(1),
  ordinal: z.number().int().nonnegative().optional(),
});

export const JourneySelectorSchema = JourneySelectorAlternativeSchema.extend({
  alternatives: z.array(JourneySelectorAlternativeSchema).optional(),
});
export type JourneySelector = z.infer<typeof JourneySelectorSchema>;

export const JourneyAssertionSchema = z.object({
  mode: z.enum(['appAlive', 'visibleAny', 'visibleAll', 'notVisible']),
  values: z.array(z.string().min(1)).optional(),
  selector: JourneySelectorSchema.optional(),
});
export type JourneyAssertion = z.infer<typeof JourneyAssertionSchema>;

export const JourneyStepSchema = z
  .object({
    id: SafeArtifactIdSchema,
    originalInstruction: z.string().min(1),
    kind: JourneyStepKindSchema,
    selector: JourneySelectorSchema.optional(),
    assertion: JourneyAssertionSchema.optional(),
    value: z.string().optional(),
    pressKey: z.enum(['back', 'home', 'recent']).optional(),
    swipeDirection: z.enum(['up', 'down', 'left', 'right']).optional(),
    durationMs: z.number().int().positive().optional(),
    timeoutMs: z.number().int().positive().default(15_000),
    destructive: z.boolean().default(false),
    sensitive: z.boolean().default(false),
    evidence: z.boolean().default(false),
  })
  .superRefine((step, ctx) => {
    if (step.kind === 'tap' && !step.selector) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['selector'],
        message: 'tap steps require a selector',
      });
    }
    if (step.kind === 'assert' && !step.assertion) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['assertion'],
        message: 'assert steps require assertion details',
      });
    }
    if (step.kind === 'input' && (!step.selector || step.value === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['selector'],
        message: 'input steps require a selector and value',
      });
    }
    if (step.kind === 'press' && !step.pressKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pressKey'],
        message: 'press steps require pressKey',
      });
    }
    if (step.kind === 'swipe' && !step.swipeDirection) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['swipeDirection'],
        message: 'swipe steps require swipeDirection',
      });
    }
  });
export type JourneyStep = z.infer<typeof JourneyStepSchema>;

export function redactJourneyStep(step: JourneyStep): JourneyStep {
  if (!step.sensitive) return step;
  return {
    ...step,
    originalInstruction: JOURNEY_REDACTED_INSTRUCTION,
    value: step.value === undefined ? undefined : JOURNEY_REDACTED_VALUE,
  };
}

export const JourneySourceSchema = z.object({
  path: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export const JourneyCaseSchema = z.object({
  schemaVersion: z.literal(JOURNEY_SCHEMA_VERSION),
  compilerVersion: z.string().min(1),
  source: JourneySourceSchema,
  id: SafeArtifactIdSchema,
  name: z.string().min(1),
  description: z.string().optional(),
  steps: z.array(JourneyStepSchema).min(1),
  compiler: z
    .object({
      usedAI: z.boolean(),
      model: z.string().optional(),
      promptTokens: z.number().int().nonnegative().optional(),
      completionTokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});
export type JourneyCase = z.infer<typeof JourneyCaseSchema>;

export interface JourneyMatchedNode {
  strategy: z.infer<typeof JourneySelectorStrategySchema>;
  value: string;
  text?: string;
  resourceId?: string;
  contentDescription?: string;
  className?: string;
  bounds: { left: number; top: number; right: number; bottom: number };
  pointOnly?: boolean;
}

export interface JourneyAIUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  timeCostMs: number;
  calls: number;
}

export interface JourneyStepResult {
  stepId: string;
  instruction: string;
  status: JourneyStepStatus;
  sensitive?: boolean;
  engineUsed?: Exclude<JourneyEngine, 'hybrid'>;
  matchedBy?: JourneyMatchedNode;
  commands: string[];
  beforeScreenshot?: string;
  afterScreenshot?: string;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  failureReason?: string;
  aiUsage?: JourneyAIUsage;
  videoTimestampMs?: number;
  videoPath?: string;
}

export interface JourneyRunResult {
  journeyId: string;
  journeyName: string;
  sourcePath: string;
  engine: JourneyEngine;
  status: JourneyStepStatus;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  reportPath?: string;
  videoPath?: string;
  recordingStatus?: 'disabled' | 'recorded' | 'unavailable';
  recordingFailureReason?: string;
  aiTokensUsed: number;
  steps: JourneyStepResult[];
}
