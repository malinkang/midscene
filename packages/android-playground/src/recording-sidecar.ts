import ScrcpyServer from './scrcpy-server';

function configuredPort(): number {
  const value = Number(process.env.MIDSCENE_RECORDING_PORT ?? 5801);
  if (!Number.isInteger(value) || value < 1 || value > 65_535) {
    throw new Error(`Invalid MIDSCENE_RECORDING_PORT: ${value}`);
  }
  return value;
}

async function main() {
  const server = new ScrcpyServer();
  await server.launch(configuredPort());

  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}

main().catch((error) => {
  console.error('Failed to start the Android recording sidecar:', error);
  process.exit(1);
});
