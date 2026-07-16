import { describe, expect, it } from 'vitest';
import { ExecFileJourneyCommandRunner } from '../../src/journey';

describe('Journey command runner', () => {
  it('redacts input text from command failures', async () => {
    const runner = new ExecFileJourneyCommandRunner();
    const secret = 'secret-user-input';

    await expect(
      runner.run(process.execPath, [
        '-e',
        'process.exit(2)',
        'shell',
        'input',
        'text',
        secret,
      ]),
    ).rejects.toSatisfy((error: Error) => {
      expect(error.message).toContain('[REDACTED]');
      expect(error.message).not.toContain(secret);
      return true;
    });
  });

  it('terminates a command after its timeout', async () => {
    const runner = new ExecFileJourneyCommandRunner();
    await expect(
      runner.run(
        process.execPath,
        ['-e', 'setTimeout(() => undefined, 10000)'],
        { timeoutMs: 10 },
      ),
    ).rejects.toThrow(/process failed/);
  });

  it('terminates a command when its Journey is cancelled', async () => {
    const runner = new ExecFileJourneyCommandRunner();
    const controller = new AbortController();
    const command = runner.run(
      process.execPath,
      ['-e', 'setTimeout(() => undefined, 10000)'],
      { signal: controller.signal },
    );
    controller.abort();
    await expect(command).rejects.toThrow(/process failed/);
  });
});
