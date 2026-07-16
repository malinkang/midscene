import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';

export interface ScrcpyRecordingResult {
  outputPath: string;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  bytesReceived: number;
}

async function resolveFfmpegPath(): Promise<string> {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
  try {
    const module = await import('@ffmpeg-installer/ffmpeg');
    const installer = (module.default ?? module) as { path?: string };
    if (installer.path) return installer.path;
  } catch {
    // Fall back to PATH for hosts that provision ffmpeg themselves.
  }
  return 'ffmpeg';
}

export class ScrcpyRecorder {
  private process?: ChildProcessWithoutNullStreams;
  private outputPath?: string;
  private startedAt?: number;
  private bytesReceived = 0;
  private stderr = '';

  get active(): boolean {
    return Boolean(this.process);
  }

  get status() {
    return {
      active: this.active,
      outputPath: this.outputPath,
      startedAt: this.startedAt,
      bytesReceived: this.bytesReceived,
    };
  }

  async start(outputPath: string): Promise<void> {
    if (this.process) throw new Error('A scrcpy recording is already active');
    await mkdir(path.dirname(outputPath), { recursive: true });
    const ffmpegPath = await resolveFfmpegPath();
    this.outputPath = outputPath;
    this.startedAt = Date.now();
    this.bytesReceived = 0;
    this.stderr = '';
    const child = spawn(
      ffmpegPath,
      [
        '-y',
        '-loglevel',
        'error',
        '-use_wallclock_as_timestamps',
        '1',
        '-f',
        'h264',
        '-i',
        'pipe:0',
        '-an',
        '-c:v',
        'copy',
        '-copyts',
        '-start_at_zero',
        '-avoid_negative_ts',
        'make_zero',
        '-movflags',
        '+faststart',
        outputPath,
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.process = child;
    child.stdout.resume();
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = `${this.stderr}${chunk.toString('utf8')}`.slice(-16_384);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        child.once('error', onError);
        child.once('spawn', () => {
          child.off('error', onError);
          resolve();
        });
      });
    } catch (error) {
      this.process = undefined;
      this.outputPath = undefined;
      this.startedAt = undefined;
      throw error;
    }
  }

  write(packet: Uint8Array): void {
    if (!this.process || this.process.stdin.destroyed) return;
    this.bytesReceived += packet.byteLength;
    this.process.stdin.write(Buffer.from(packet));
  }

  async stop(): Promise<ScrcpyRecordingResult> {
    const child = this.process;
    const outputPath = this.outputPath;
    const startedAt = this.startedAt;
    if (!child || !outputPath || !startedAt) {
      throw new Error('No scrcpy recording is active');
    }
    this.process = undefined;
    child.stdin.end();
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    const finishedAt = Date.now();
    if (this.bytesReceived === 0) {
      await unlink(outputPath).catch(() => undefined);
      this.outputPath = undefined;
      this.startedAt = undefined;
      this.bytesReceived = 0;
      throw new Error(
        'scrcpy recording received no video frames; keep the Playground preview connected',
      );
    }
    if (exitCode !== 0) {
      await unlink(outputPath).catch(() => undefined);
      this.outputPath = undefined;
      this.startedAt = undefined;
      this.bytesReceived = 0;
      throw new Error(
        `ffmpeg failed to finalize scrcpy recording (${exitCode}): ${this.stderr.trim()}`,
      );
    }
    const result = {
      outputPath,
      startedAt,
      finishedAt,
      durationMs: finishedAt - startedAt,
      bytesReceived: this.bytesReceived,
    };
    this.outputPath = undefined;
    this.startedAt = undefined;
    this.bytesReceived = 0;
    return result;
  }
}
