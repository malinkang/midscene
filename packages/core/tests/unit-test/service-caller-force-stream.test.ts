import {
  type IModelConfig,
  MIDSCENE_MODEL_FORCE_STREAM,
} from '@midscene/shared/env';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockCreate = vi.fn();

vi.mock('openai', () => ({
  default: vi.fn().mockImplementation(() => ({
    chat: {
      completions: {
        create: mockCreate,
      },
    },
  })),
}));

const modelConfig: IModelConfig = {
  modelName: 'gpt-5.5',
  modelFamily: 'gpt-5',
  openaiApiKey: 'test-key',
  openaiBaseURL: 'https://example.com/v1',
  modelDescription: 'test model',
  intent: 'planning',
  slot: 'default',
};

function responseStream() {
  return Object.assign(
    (async function* () {
      yield {
        choices: [
          {
            delta: { content: '<action-type>Tap</action-type>' },
            finish_reason: null,
          },
        ],
        model: 'gpt-5.5',
      };
      yield {
        choices: [
          {
            delta: {
              content:
                '<action-param-json>{"locate":{"prompt":"Tasks"}}</action-param-json>',
            },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 8,
          total_tokens: 18,
        },
        model: 'gpt-5.5',
      };
    })(),
    { _request_id: 'req_force_stream' },
  );
}

describe('service-caller forced streaming', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env[MIDSCENE_MODEL_FORCE_STREAM] = 'true';
  });

  afterEach(() => {
    delete process.env[MIDSCENE_MODEL_FORCE_STREAM];
  });

  it('aggregates a streaming response when the caller has no chunk callback', async () => {
    const { callAI } = await import('@/ai-model/service-caller');
    const { getModelRuntime } = await import('@/ai-model/models');
    mockCreate.mockResolvedValue(responseStream());

    const result = await callAI(
      [{ role: 'user', content: 'Tap Tasks' }],
      getModelRuntime(modelConfig),
    );

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-5.5',
        stream: true,
      }),
      expect.objectContaining({ stream: true }),
    );
    expect(result.content).toBe(
      '<action-type>Tap</action-type><action-param-json>{"locate":{"prompt":"Tasks"}}</action-param-json>',
    );
    expect(result.isStreamed).toBe(true);
    expect(result.usage).toMatchObject({
      prompt_tokens: 10,
      completion_tokens: 8,
      total_tokens: 18,
      request_id: 'req_force_stream',
    });
  });

  it('keeps delivering chunks when the caller supplies a callback', async () => {
    const { callAI } = await import('@/ai-model/service-caller');
    const { getModelRuntime } = await import('@/ai-model/models');
    const onChunk = vi.fn();
    mockCreate.mockResolvedValue(responseStream());

    await callAI(
      [{ role: 'user', content: 'Tap Tasks' }],
      getModelRuntime(modelConfig),
      { stream: true, onChunk },
    );

    expect(onChunk).toHaveBeenCalledTimes(3);
    expect(onChunk).toHaveBeenLastCalledWith(
      expect.objectContaining({ isComplete: true }),
    );
  });
});
