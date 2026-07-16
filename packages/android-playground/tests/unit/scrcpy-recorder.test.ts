import { access, chmod, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ScrcpyRecorder } from '../../src/scrcpy-recorder';

const originalFfmpegPath = process.env.FFMPEG_PATH;

afterEach(() => {
  if (originalFfmpegPath === undefined) {
    Reflect.deleteProperty(process.env, 'FFMPEG_PATH');
  } else {
    process.env.FFMPEG_PATH = originalFfmpegPath;
  }
});

async function fakeFfmpeg(root: string): Promise<string> {
  const executable = path.join(root, 'fake-ffmpeg.sh');
  await writeFile(
    executable,
    '#!/bin/sh\nfor last; do :; done\nprintf "%s\\n" "$@" > "$last.args"\ncat > "$last"\n',
    'utf8',
  );
  await chmod(executable, 0o755);
  return executable;
}

describe('ScrcpyRecorder', () => {
  it('pipes scrcpy H.264 packets to the ffmpeg recording sink', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'scrcpy-recorder-'));
    process.env.FFMPEG_PATH = await fakeFfmpeg(root);
    const outputPath = path.join(root, 'journey.mp4');
    const recorder = new ScrcpyRecorder();

    await recorder.start(outputPath);
    recorder.write(new Uint8Array([0, 0, 0, 1, 103, 42]));
    recorder.write(new Uint8Array([0, 0, 0, 1, 101, 99]));
    const result = await recorder.stop();

    expect(result.bytesReceived).toBe(12);
    expect(await readFile(outputPath)).toEqual(
      Buffer.from([0, 0, 0, 1, 103, 42, 0, 0, 0, 1, 101, 99]),
    );
    const args = await readFile(`${outputPath}.args`, 'utf8');
    expect(args).toContain('-use_wallclock_as_timestamps\n1\n');
    expect(args).toContain('-copyts\n');
    expect(args).toContain('-start_at_zero\n');
  });

  it('does not report an empty stream as a successful recording', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'scrcpy-recorder-'));
    process.env.FFMPEG_PATH = await fakeFfmpeg(root);
    const recorder = new ScrcpyRecorder();
    const outputPath = path.join(root, 'empty.mp4');
    await recorder.start(outputPath);
    await expect(recorder.stop()).rejects.toThrow(/received no video frames/);
    await expect(access(outputPath)).rejects.toThrow();
  });
});
