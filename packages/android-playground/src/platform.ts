import path from 'node:path';
import {
  AndroidAgent,
  AndroidDevice,
  type JourneyEngine,
  assertResolvedPathWithinRoot,
  createJourneyPlaygroundActions,
  getConnectedDevicesWithDetails,
  loadJourneyConfig,
} from '@midscene/android';
import {
  type PlaygroundSessionManager,
  type PlaygroundSessionTarget,
  createScrcpyPreviewDescriptor,
  definePlaygroundPlatform,
} from '@midscene/playground';
import {
  PLAYGROUND_SERVER_PORT,
  SCRCPY_SERVER_PORT,
} from '@midscene/shared/constants';
import { findAvailablePort } from '@midscene/shared/node';
import express from 'express';
import type ScrcpyServer from './scrcpy-server';

export interface AndroidPlatformOptions {
  staticDir?: string;
  scrcpyServer?: ScrcpyServer;
  scrcpyPort?: number;
}

async function getAdbTargets(): Promise<PlaygroundSessionTarget[]> {
  const devices = await getConnectedDevicesWithDetails();
  return devices
    .filter((device) => device.state === 'device')
    .map((device, index) => ({
      id: device.udid,
      label: device.udid,
      description:
        [device.model, device.resolution].filter(Boolean).join(' · ') ||
        device.state,
      status: device.state,
      isDefault: index === 0,
    }));
}

interface AdbTargetsResult {
  targets: PlaygroundSessionTarget[];
  error?: string;
}

async function getAdbTargetsSafe(): Promise<AdbTargetsResult> {
  try {
    return { targets: await getAdbTargets() };
  } catch (error) {
    return {
      targets: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function resolveJourneyReportRoot(journeyRoot: string): Promise<string> {
  const explicitRoot = process.env.MIDSCENE_JOURNEY_REPORT_ROOT;
  const reportRoot = explicitRoot
    ? path.resolve(explicitRoot)
    : await loadJourneyConfig(
        path.join(
          journeyRoot,
          process.env.MIDSCENE_JOURNEY_CONFIG ?? 'midscene.journey.yml',
        ),
        { allowedRoot: journeyRoot },
      )
        .then((loaded) => loaded.reportOutput)
        .catch(() => path.join(journeyRoot, 'midscene_run/journeys'));
  return assertResolvedPathWithinRoot(
    journeyRoot,
    reportRoot,
    'Journey report root',
  );
}

export const androidPlaygroundPlatform = definePlaygroundPlatform<
  AndroidPlatformOptions | undefined
>({
  id: 'android',
  title: 'Midscene Android Playground',
  description: 'Android playground platform descriptor',
  async prepare(options) {
    let activeAgent: AndroidAgent | undefined;
    let journeyEngine: JourneyEngine = 'hybrid';
    const staticDir =
      options?.staticDir || path.join(__dirname, '../../static');
    const [playgroundPort, resolvedScrcpyPort] = await Promise.all([
      findAvailablePort(PLAYGROUND_SERVER_PORT),
      options?.scrcpyPort
        ? Promise.resolve(options.scrcpyPort)
        : findAvailablePort(SCRCPY_SERVER_PORT),
    ]);
    const scrcpyPort = resolvedScrcpyPort;
    const journeyRoot = path.resolve(
      process.env.MIDSCENE_JOURNEY_ROOT ?? process.cwd(),
    );
    const journeyReportRoot = await resolveJourneyReportRoot(journeyRoot);

    if (playgroundPort !== PLAYGROUND_SERVER_PORT) {
      console.log(
        `⚠️  Port ${PLAYGROUND_SERVER_PORT} is busy, using port ${playgroundPort} instead`,
      );
    }
    if (scrcpyPort !== SCRCPY_SERVER_PORT) {
      console.log(
        `⚠️  Port ${SCRCPY_SERVER_PORT} is busy, using port ${scrcpyPort} instead`,
      );
    }

    const sessionManager: PlaygroundSessionManager = {
      async getSetupSchema() {
        const { targets, error } = await getAdbTargetsSafe();
        return {
          title: 'Welcome to\nMidscene.js Playground!',
          description:
            'Select an available ADB device to create the current Android Agent',
          primaryActionLabel: 'Create Agent',
          autoSubmitWhenReady: targets.length === 1,
          notice: error
            ? {
                type: 'warning',
                message: 'Android device discovery failed',
                description: error,
              }
            : undefined,
          fields: [
            {
              key: 'deviceId',
              label: 'ADB device',
              type: 'select',
              required: true,
              options: targets.map((target) => ({
                label: target.label,
                value: target.id,
                description: target.description,
              })),
              defaultValue: targets.find((target) => target.isDefault)?.id,
              placeholder: 'Select a connected Android device',
            },
            {
              key: 'journeyEngine',
              label: 'Journey engine',
              type: 'segmented',
              required: true,
              defaultValue: 'hybrid',
              options: [
                {
                  label: 'Hybrid',
                  value: 'hybrid',
                  description: 'Android CLI first, Midscene fallback',
                },
                {
                  label: 'Android CLI',
                  value: 'android-cli',
                  description: 'Deterministic UI Tree execution only',
                },
                {
                  label: 'Midscene',
                  value: 'midscene',
                  description: 'Original visual AI execution',
                },
              ],
            },
          ],
          targets,
        };
      },
      listTargets: async () => (await getAdbTargetsSafe()).targets,
      async createSession(input) {
        const targets = await getAdbTargets();
        const deviceId =
          typeof input?.deviceId === 'string' && input.deviceId
            ? input.deviceId
            : targets.find((target) => target.isDefault)?.id;

        if (!deviceId) {
          throw new Error(
            'No Android devices found. Connect a device with USB debugging enabled and try again.',
          );
        }

        const selectedJourneyEngine = input?.journeyEngine;
        journeyEngine =
          selectedJourneyEngine === 'midscene' ||
          selectedJourneyEngine === 'android-cli' ||
          selectedJourneyEngine === 'hybrid'
            ? selectedJourneyEngine
            : 'hybrid';

        const activeJourneyRuns = new Map<string, AbortController>();
        const connectAgent = async () => {
          const device = new AndroidDevice(deviceId, {
            customActions: createJourneyPlaygroundActions({
              getAgent: () => activeAgent,
              getDefaultEngine: () => journeyEngine,
              getRecordingEndpoint: () => `http://127.0.0.1:${scrcpyPort}`,
              activeRuns: activeJourneyRuns,
            }),
          });
          await device.connect();
          const agent = new AndroidAgent(device);
          activeAgent = agent;
          return agent;
        };

        if (options?.scrcpyServer) {
          options.scrcpyServer.currentDeviceId = deviceId;
        }

        const agent = await connectAgent();

        return {
          agent,
          agentFactory: connectAgent,
          executionHooks: {
            beforeCancel: () => {
              for (const controller of activeJourneyRuns.values()) {
                controller.abort();
              }
            },
          },
          preview: createScrcpyPreviewDescriptor(
            { scrcpyPort },
            { title: 'Android device preview' },
          ),
          displayName: deviceId,
          metadata: {
            deviceId,
            scrcpyPort,
            journeyEngine,
            journeyActions: [
              'CompileJourney',
              'ValidateJourney',
              'RunJourney',
              'CancelJourney',
            ],
          },
        };
      },
    };

    return {
      platformId: 'android',
      title: 'Midscene Android Playground',
      sessionManager,
      sidecars: options?.scrcpyServer
        ? [
            {
              id: 'android-scrcpy',
              start: async () => {
                await options.scrcpyServer?.launch(scrcpyPort);
              },
              stop: async () => {
                await options.scrcpyServer?.close();
              },
            },
          ]
        : undefined,
      launchOptions: {
        port: playgroundPort,
        openBrowser: false,
        verbose: false,
        staticPath: staticDir,
        configureServer(server) {
          server.scrcpyPort = scrcpyPort;
          server.app.use(
            '/journey-reports',
            express.static(journeyReportRoot, {
              dotfiles: 'deny',
              index: 'index.html',
            }),
          );
        },
      },
      preview: createScrcpyPreviewDescriptor(
        {
          scrcpyPort,
        },
        {
          title: 'Android device preview',
        },
      ),
      metadata: {
        scrcpyPort,
        sessionConnected: false,
        setupState: 'required',
      },
    };
  },
});
