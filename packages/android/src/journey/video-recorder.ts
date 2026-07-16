export interface JourneyVideoRecording {
  outputPath: string;
  startedAt: number;
}

export interface JourneyVideoRecorder {
  start(outputPath: string): Promise<JourneyVideoRecording>;
  stop(): Promise<{
    outputPath: string;
    startedAt: number;
    finishedAt: number;
  }>;
}

async function jsonResponse(
  response: Response,
): Promise<Record<string, unknown>> {
  const payload = (await response.json()) as Record<string, unknown>;
  if (!response.ok || payload.ok === false) {
    throw new Error(
      typeof payload.error === 'string'
        ? payload.error
        : `Scrcpy recording endpoint returned HTTP ${response.status}`,
    );
  }
  return payload;
}

export class ScrcpyHttpJourneyVideoRecorder implements JourneyVideoRecorder {
  constructor(
    private readonly endpoint: string,
    private readonly deviceId?: string,
  ) {}

  async start(outputPath: string): Promise<JourneyVideoRecording> {
    const response = await fetch(
      `${this.endpoint.replace(/\/$/, '')}/api/recording/start`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outputPath, deviceId: this.deviceId }),
      },
    );
    const payload = await jsonResponse(response);
    return {
      outputPath,
      startedAt:
        typeof payload.startedAt === 'number' ? payload.startedAt : Date.now(),
    };
  }

  async stop() {
    const response = await fetch(
      `${this.endpoint.replace(/\/$/, '')}/api/recording/stop`,
      { method: 'POST' },
    );
    const payload = await jsonResponse(response);
    if (
      typeof payload.outputPath !== 'string' ||
      typeof payload.startedAt !== 'number' ||
      typeof payload.finishedAt !== 'number'
    ) {
      throw new Error('Scrcpy recording endpoint returned an invalid result');
    }
    return {
      outputPath: payload.outputPath,
      startedAt: payload.startedAt,
      finishedAt: payload.finishedAt,
    };
  }
}
