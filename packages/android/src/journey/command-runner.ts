import { type ExecFileException, execFile } from 'node:child_process';

export interface JourneyCommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  encoding?: BufferEncoding | 'buffer';
  signal?: AbortSignal;
}

export interface JourneyCommandResult {
  stdout: string | Buffer;
  stderr: string | Buffer;
}

export interface JourneyCommandRunner {
  run(
    command: string,
    args: string[],
    options?: JourneyCommandOptions,
  ): Promise<JourneyCommandResult>;
}

export class ExecFileJourneyCommandRunner implements JourneyCommandRunner {
  run(
    command: string,
    args: string[],
    options: JourneyCommandOptions = {},
  ): Promise<JourneyCommandResult> {
    return new Promise((resolve, reject) => {
      execFile(
        command,
        args,
        {
          cwd: options.cwd,
          env: options.env,
          timeout: options.timeoutMs,
          signal: options.signal,
          maxBuffer: 20 * 1024 * 1024,
          encoding:
            options.encoding === 'buffer' ? null : (options.encoding ?? 'utf8'),
        },
        (
          error: ExecFileException | null,
          stdout: string | Buffer,
          stderr: string | Buffer,
        ) => {
          if (error) {
            const detail = Buffer.isBuffer(stderr)
              ? stderr.toString('utf8')
              : stderr;
            const recordedCommand = formatRecordedCommand(command, args);
            const failureDetail =
              String(detail).trim() ||
              `process failed (${error.code ?? error.signal ?? 'unknown'})`;
            reject(
              new Error(`${recordedCommand} failed: ${failureDetail}`, {
                cause: error,
              }),
            );
            return;
          }
          resolve({
            stdout: stdout as string | Buffer,
            stderr: stderr as string | Buffer,
          });
        },
      );
    });
  }
}

export function formatRecordedCommand(command: string, args: string[]): string {
  const safeArgs = [...args];
  const inputIndex = safeArgs.findIndex(
    (arg, index) => arg === 'text' && safeArgs[index - 1] === 'input',
  );
  if (inputIndex >= 0 && inputIndex + 1 < safeArgs.length) {
    safeArgs[inputIndex + 1] = '[REDACTED]';
  }
  return [command, ...safeArgs]
    .map((part) =>
      /^[a-zA-Z0-9_./:=,-]+$/.test(part) ? part : JSON.stringify(part),
    )
    .join(' ');
}
