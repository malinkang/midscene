import { z } from 'zod';

export const JOURNEY_SCHEMA_VERSION = 2;
export const JOURNEY_REDACTED_VALUE = '[REDACTED]';
export const JOURNEY_REDACTED_INSTRUCTION = '[REDACTED SENSITIVE STEP]';

const SafeArtifactIdSchema = z
  .string()
  .min(1)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, 'must be a safe artifact id');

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
]);
export type JourneyStepKind = z.infer<typeof JourneyStepKindSchema>;

export const JourneySelectorStrategySchema = z.enum([
  'resourceId',
  'contentDescription',
  'text',
  'textContains',
  'textRegex',
  'className',
]);

const JourneySelectorAlternativeBaseSchema = z.object({
  strategy: JourneySelectorStrategySchema,
  value: z.string().min(1),
  ordinal: z.number().int().nonnegative().optional(),
});

function validateTextRegex(
  selector: z.infer<typeof JourneySelectorAlternativeBaseSchema>,
  ctx: z.RefinementCtx,
) {
  if (selector.strategy !== 'textRegex') return;
  try {
    new RegExp(selector.value, 'i');
  } catch (error) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['value'],
      message: `invalid textRegex: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

const JourneySelectorAlternativeSchema =
  JourneySelectorAlternativeBaseSchema.superRefine(validateTextRegex);

export const JourneySelectorSchema =
  JourneySelectorAlternativeBaseSchema.extend({
    alternatives: z.array(JourneySelectorAlternativeSchema).optional(),
  }).superRefine(validateTextRegex);
export type JourneySelector = z.infer<typeof JourneySelectorSchema>;

export const JourneyAssertionSchema = z
  .object({
    mode: z.enum([
      'appAlive',
      'visibleAny',
      'visibleAll',
      'notVisible',
      'withinScreen',
    ]),
    values: z.array(z.string().min(1)).optional(),
    selector: JourneySelectorSchema.optional(),
  })
  .superRefine((assertion, ctx) => {
    if (
      ['visibleAny', 'visibleAll', 'notVisible'].includes(assertion.mode) &&
      !assertion.selector &&
      !assertion.values?.length
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['values'],
        message: `${assertion.mode} assertions require selector or values`,
      });
    }
    if (assertion.mode === 'withinScreen' && !assertion.selector) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['selector'],
        message: 'withinScreen assertions require a selector',
      });
    }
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
    optional: z.boolean().default(false),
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
        message: 'input steps require a selector and input value',
      });
    }
    if (step.kind === 'press' && !step.pressKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pressKey'],
        message: 'press steps require a key',
      });
    }
    if (step.kind === 'swipe' && !step.swipeDirection) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['swipeDirection'],
        message: 'swipe steps require a direction',
      });
    }
    if (step.kind === 'wait' && !step.durationMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['durationMs'],
        message: 'wait steps require durationMs',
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

export const JourneyCaseSchema = z.object({
  schemaVersion: z.literal(JOURNEY_SCHEMA_VERSION),
  sourcePath: z.string().min(1),
  id: SafeArtifactIdSchema,
  name: z.string().min(1),
  description: z.string().optional(),
  steps: z.array(JourneyStepSchema).min(1),
});
export type JourneyCase = z.infer<typeof JourneyCaseSchema>;

export const JourneyExecutionSchema = z.object({
  deviceId: z.string().optional(),
  packageName: z.string().optional(),
  activity: z.string().optional(),
  apk: z.string().optional(),
  installMode: z.enum(['once', 'perJourney', 'never']).default('once'),
  timeoutMs: z.number().int().positive().default(15_000),
  allowDestructive: z.boolean().default(false),
});
export type JourneyExecution = z.infer<typeof JourneyExecutionSchema>;

export const JourneyReportOptionsSchema = z.object({
  screenshots: z
    .enum(['failure-only', 'failure-and-key-steps', 'all'])
    .default('failure-and-key-steps'),
  recordVideo: z.boolean().default(false),
  recordingEndpoint: z.string().url().optional(),
});
export type JourneyReportOptions = z.infer<typeof JourneyReportOptionsSchema>;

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

export interface JourneyStepResult {
  stepId: string;
  instruction: string;
  status: JourneyStepStatus;
  sensitive?: boolean;
  engineUsed?: 'android-cli';
  matchedBy?: JourneyMatchedNode;
  commands: string[];
  beforeScreenshot?: string;
  afterScreenshot?: string;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  failureReason?: string;
  videoTimestampMs?: number;
  videoPath?: string;
}

export interface JourneyRunResult {
  journeyId: string;
  journeyName: string;
  sourcePath: string;
  engine: 'android-cli';
  status: JourneyStepStatus;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  reportPath?: string;
  videoPath?: string;
  recordingStatus?: 'disabled' | 'recorded' | 'unavailable';
  recordingFailureReason?: string;
  steps: JourneyStepResult[];
}
