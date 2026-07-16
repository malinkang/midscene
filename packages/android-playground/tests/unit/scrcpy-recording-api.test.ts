import { chmod, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ScrcpyServer from '../../src/scrcpy-server';

const originalFfmpegPath = process.env.FFMPEG_PATH;

afterEach(() => {
  if (originalFfmpegPath === undefined) {
    Reflect.deleteProperty(process.env, 'FFMPEG_PATH');
  } else process.env.FFMPEG_PATH = originalFfmpegPath;
});

async function fakeFfmpeg(root: string): Promise<string> {
  const executable = path.join(root, 'fake-ffmpeg.sh');
  await writeFile(
    executable,
    '#!/bin/sh\nfor last; do :; done\ncat > "$last"\n',
    'utf8',
  );
  await chmod(executable, 0o755);
  return executable;
}

describe('scrcpy recording API', () => {
  it('records a headless stream without a Playground preview client', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'scrcpy-api-'));
    process.env.FFMPEG_PATH = await fakeFfmpeg(root);
    const close = vi.fn(async () => undefined);
    const sourceFactory = vi.fn(async () => ({
      packets: (async function* () {
        yield new Uint8Array([0, 0, 0, 1, 103, 42]);
        yield new Uint8Array([0, 0, 0, 1, 101, 99]);
      })(),
      close,
    }));
    const server = new ScrcpyServer({
      recordingAllowedRoot: root,
      recordingSourceFactory: sourceFactory,
      deviceListSource: {
        getDevices: async () => [],
        subscribe: () => () => undefined,
      },
    });
    await server.launch(0);

    try {
      const endpoint = `http://127.0.0.1:${server.port}`;
      const outputPath = path.join(root, 'journey.mp4');
      const start = await fetch(`${endpoint}/api/recording/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outputPath, deviceId: 'device-1' }),
      });
      expect(start.ok).toBe(true);

      await vi.waitFor(async () => {
        const status = await fetch(`${endpoint}/api/recording/status`).then(
          (response) => response.json() as Promise<{ bytesReceived: number }>,
        );
        expect(status.bytesReceived).toBe(12);
      });

      const stop = await fetch(`${endpoint}/api/recording/stop`, {
        method: 'POST',
      });
      expect(stop.ok).toBe(true);
      expect(sourceFactory).toHaveBeenCalledWith('device-1');
      expect(close).toHaveBeenCalledOnce();
      expect(await readFile(outputPath)).toEqual(
        Buffer.from([0, 0, 0, 1, 103, 42, 0, 0, 0, 1, 101, 99]),
      );
    } finally {
      await server.close();
    }
  });

  it('rejects a recording path that escapes through a symlink', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'scrcpy-api-'));
    const outside = await mkdtemp(path.join(os.tmpdir(), 'scrcpy-outside-'));
    await symlink(outside, path.join(root, 'recordings'));
    const server = new ScrcpyServer({
      recordingAllowedRoot: root,
      recordingSourceFactory: vi.fn(),
      deviceListSource: {
        getDevices: async () => [],
        subscribe: () => () => undefined,
      },
    });
    await server.launch(0);

    try {
      const response = await fetch(
        `http://127.0.0.1:${server.port}/api/recording/start`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            outputPath: path.join(root, 'recordings', 'journey.mp4'),
          }),
        },
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        error: expect.stringContaining('Recording output must be under'),
      });
    } finally {
      await server.close();
    }
  });
});
