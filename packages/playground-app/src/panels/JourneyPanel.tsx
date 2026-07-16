import type { PlaygroundSDK } from '@midscene/playground';
import {
  Alert,
  Button,
  Checkbox,
  Input,
  Segmented,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useRef, useState } from 'react';
import './JourneyPanel.less';

type JourneyEngine = 'hybrid' | 'android-cli' | 'midscene';

interface JourneyPanelProps {
  playgroundSDK: PlaygroundSDK;
  serverUrl?: string;
  defaultEngine?: JourneyEngine;
}

interface JourneyActionEnvelope<T> {
  result?: T;
  error?: string | null;
}

interface JourneyRunActionResult {
  runId: string;
  passed: number;
  failed: number;
  cancelled: boolean;
  reportUrls: Array<string | undefined>;
}

interface JourneyLiveStatus {
  runId?: string;
  state?: 'running' | 'completed' | 'failed' | 'cancelled';
  totalJourneys?: number;
  completedJourneys?: number;
  failureReason?: string;
  reportIds?: string[];
  steps?: Array<{
    journeyName?: string;
    result?: {
      instruction?: string;
      status?: string;
      engineUsed?: string;
    };
  }>;
}

const JOURNEY_SETTINGS_STORAGE_KEY = 'midscene:journey-panel-settings';
const JOURNEY_ACTIVE_RUN_STORAGE_KEY = 'midscene:journey-active-run';

interface JourneyPanelSettings {
  configPath: string;
  source: string;
  engine: JourneyEngine;
  useAI: boolean;
}

interface ActiveJourneyRun {
  runId: string;
  requestId: string;
  startedAt: number;
}

function loadJourneyPanelSettings(
  defaultEngine: JourneyEngine,
): JourneyPanelSettings {
  const defaults = {
    configPath: 'midscene.journey.yml',
    source: '',
    engine: defaultEngine,
    useAI: false,
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const serialized =
      window.localStorage.getItem(JOURNEY_SETTINGS_STORAGE_KEY) ||
      window.sessionStorage.getItem(JOURNEY_SETTINGS_STORAGE_KEY) ||
      '{}';
    const stored = JSON.parse(serialized) as Partial<JourneyPanelSettings>;
    return {
      configPath:
        typeof stored.configPath === 'string'
          ? stored.configPath
          : defaults.configPath,
      source: typeof stored.source === 'string' ? stored.source : '',
      engine:
        stored.engine === 'hybrid' ||
        stored.engine === 'android-cli' ||
        stored.engine === 'midscene'
          ? stored.engine
          : defaults.engine,
      useAI: typeof stored.useAI === 'boolean' ? stored.useAI : false,
    };
  } catch {
    return defaults;
  }
}

function loadActiveJourneyRun(): ActiveJourneyRun | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const stored = JSON.parse(
      window.sessionStorage.getItem(JOURNEY_ACTIVE_RUN_STORAGE_KEY) || '{}',
    ) as Partial<ActiveJourneyRun>;
    if (
      typeof stored.runId === 'string' &&
      typeof stored.requestId === 'string' &&
      typeof stored.startedAt === 'number' &&
      Date.now() - stored.startedAt < 60 * 60 * 1000
    ) {
      return stored as ActiveJourneyRun;
    }
  } catch {
    // A malformed or unavailable session store is treated as no active run.
  }
  try {
    window.sessionStorage.removeItem(JOURNEY_ACTIVE_RUN_STORAGE_KEY);
  } catch {
    // Ignore storage access failures.
  }
  return undefined;
}

function storeJourneyPanelSettings(settings: JourneyPanelSettings): void {
  try {
    window.localStorage.setItem(
      JOURNEY_SETTINGS_STORAGE_KEY,
      JSON.stringify(settings),
    );
  } catch {
    // Persistence is a convenience; private browsing may disable storage.
  }
}

function storeActiveJourneyRun(run: ActiveJourneyRun | undefined): void {
  try {
    if (run) {
      window.sessionStorage.setItem(
        JOURNEY_ACTIVE_RUN_STORAGE_KEY,
        JSON.stringify(run),
      );
    } else {
      window.sessionStorage.removeItem(JOURNEY_ACTIVE_RUN_STORAGE_KEY);
    }
  } catch {
    // The panel still works without recovery across a remount.
  }
}

function reportUrlForId(id: string): string {
  return `/journey-reports/${encodeURIComponent(id)}/index.html`;
}

function requestId(prefix: string): string {
  const suffix =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${suffix}`;
}

function actionResult<T>(response: unknown): T {
  const envelope = response as JourneyActionEnvelope<T>;
  if (envelope?.error) throw new Error(envelope.error);
  return (envelope?.result ?? response) as T;
}

async function loadJourneyLiveStatus(
  base: string,
  expectedRunId?: string,
): Promise<JourneyLiveStatus | undefined> {
  const statusUrl = new URL('/journey-reports/journey-live-status.json', base);
  statusUrl.searchParams.set('t', String(Date.now()));
  const response = await fetch(statusUrl, { cache: 'no-store' });
  if (!response.ok) return undefined;
  const status = (await response.json()) as JourneyLiveStatus;
  return expectedRunId && status.runId !== expectedRunId ? undefined : status;
}

export function JourneyPanel({
  playgroundSDK,
  serverUrl,
  defaultEngine = 'hybrid',
}: JourneyPanelProps) {
  const initialSettings = useRef(loadJourneyPanelSettings(defaultEngine));
  const [configPath, setConfigPath] = useState(
    initialSettings.current.configPath,
  );
  const [source, setSource] = useState(initialSettings.current.source);
  const [engine, setEngine] = useState<JourneyEngine>(
    initialSettings.current.engine,
  );
  const [useAI, setUseAI] = useState(initialSettings.current.useAI);
  const [allowDestructive, setAllowDestructive] = useState(false);
  const initialActiveRun = useRef(loadActiveJourneyRun());
  const [operation, setOperation] = useState<string | undefined>(
    initialActiveRun.current ? 'run' : undefined,
  );
  const [message, setMessage] = useState(
    initialActiveRun.current ? 'Running Journey' : 'Ready',
  );
  const [error, setError] = useState<string>();
  const [liveStatus, setLiveStatus] = useState<JourneyLiveStatus>();
  const [reportUrls, setReportUrls] = useState<string[]>([]);
  const runIdRef = useRef<string | undefined>(initialActiveRun.current?.runId);
  const requestIdRef = useRef<string | undefined>(
    initialActiveRun.current?.requestId,
  );
  const isRunning = operation === 'run';

  const currentSettings = (): JourneyPanelSettings => ({
    configPath,
    source,
    engine,
    useAI,
  });

  useEffect(() => {
    storeJourneyPanelSettings(currentSettings());
  }, [configPath, source, engine, useAI]);

  const execute = async <T,>(
    action: string,
    params: Record<string, unknown>,
    actionRequestId = requestId(action.toLowerCase()),
  ): Promise<T> =>
    actionResult<T>(
      await playgroundSDK.executeAction(
        action,
        { type: action, params },
        { requestId: actionRequestId },
      ),
    );

  const runOperation = async (
    name: 'compile' | 'validate',
    task: () => Promise<string>,
  ) => {
    setOperation(name);
    setError(undefined);
    try {
      setMessage(await task());
    } catch (taskError) {
      setError(
        taskError instanceof Error ? taskError.message : String(taskError),
      );
    } finally {
      setOperation(undefined);
    }
  };

  useEffect(() => {
    if (!isRunning) return;
    const base = serverUrl || window.location.origin;
    const poll = async () => {
      try {
        const nextStatus = await loadJourneyLiveStatus(base, runIdRef.current);
        if (nextStatus) {
          setLiveStatus(nextStatus);
          if (
            nextStatus.state === 'completed' ||
            nextStatus.state === 'failed' ||
            nextStatus.state === 'cancelled'
          ) {
            setReportUrls((nextStatus.reportIds ?? []).map(reportUrlForId));
            setMessage(
              nextStatus.state === 'cancelled'
                ? 'Journey cancelled'
                : nextStatus.state === 'completed'
                  ? 'Journey completed'
                  : 'Journey failed',
            );
            if (nextStatus.state === 'failed') {
              setError(nextStatus.failureReason || 'Journey failed');
            }
            storeActiveJourneyRun(undefined);
            runIdRef.current = undefined;
            requestIdRef.current = undefined;
            setOperation(undefined);
          }
        }
      } catch {
        // The first poll can happen before the run creates its status file.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 750);
    return () => window.clearInterval(timer);
  }, [isRunning, serverUrl]);

  const handleRun = async () => {
    storeJourneyPanelSettings(currentSettings());
    const runId = requestId('journey');
    const runRequestId = requestId('run');
    runIdRef.current = runId;
    requestIdRef.current = runRequestId;
    storeActiveJourneyRun({
      runId,
      requestId: runRequestId,
      startedAt: Date.now(),
    });
    setOperation('run');
    setError(undefined);
    setLiveStatus({ runId, state: 'running', steps: [] });
    setReportUrls([]);
    setMessage('Running Journey');
    try {
      const result = await execute<JourneyRunActionResult>(
        'RunJourney',
        {
          configPath,
          source: source || undefined,
          engine,
          allowDestructive,
          runId,
        },
        runRequestId,
      );
      try {
        const finalStatus = await loadJourneyLiveStatus(
          serverUrl || window.location.origin,
          runId,
        );
        if (finalStatus) setLiveStatus(finalStatus);
      } catch {
        // The execution result still provides the report links and status.
      }
      setReportUrls(
        result.reportUrls.filter((url): url is string => Boolean(url)),
      );
      setMessage(
        result.cancelled
          ? 'Journey cancelled'
          : result.failed === 0
            ? `${result.passed} Journey passed`
            : `${result.failed} Journey failed`,
      );
      if (!result.cancelled && result.failed > 0)
        setError('One or more Journey cases failed');
    } catch (taskError) {
      setError(
        taskError instanceof Error ? taskError.message : String(taskError),
      );
    } finally {
      runIdRef.current = undefined;
      requestIdRef.current = undefined;
      storeActiveJourneyRun(undefined);
      setOperation(undefined);
    }
  };

  const handleStop = async () => {
    const runId = runIdRef.current;
    const activeRequestId = requestIdRef.current;
    if (!runId) return;
    setMessage('Stopping Journey');
    if (activeRequestId) {
      await playgroundSDK.cancelExecution(activeRequestId);
    } else {
      await execute('CancelJourney', { runId });
    }
  };

  const lastStep = liveStatus?.steps?.at(-1);
  const base = serverUrl || window.location.origin;

  return (
    <section className="journey-panel" aria-label="Android Journey runner">
      <div className="journey-panel-heading">
        <div>
          <strong>Journey</strong>
          <Tag color={isRunning ? 'processing' : error ? 'error' : 'success'}>
            {isRunning ? 'RUNNING' : error ? 'FAILED' : 'READY'}
          </Tag>
        </div>
        <Segmented
          size="small"
          value={engine}
          disabled={isRunning}
          onChange={(value) => {
            const nextEngine = value as JourneyEngine;
            setEngine(nextEngine);
            storeJourneyPanelSettings({
              ...currentSettings(),
              engine: nextEngine,
            });
          }}
          options={[
            { label: 'Hybrid', value: 'hybrid' },
            { label: 'CLI', value: 'android-cli' },
            { label: 'AI', value: 'midscene' },
          ]}
        />
      </div>

      <div className="journey-panel-fields">
        <Input
          size="small"
          aria-label="Journey config path"
          value={configPath}
          disabled={isRunning}
          onChange={(event) => {
            const nextConfigPath = event.target.value;
            setConfigPath(nextConfigPath);
            storeJourneyPanelSettings({
              ...currentSettings(),
              configPath: nextConfigPath,
            });
          }}
          placeholder="midscene.journey.yml"
        />
        <Input
          size="small"
          aria-label="Journey source files"
          value={source}
          disabled={isRunning}
          onChange={(event) => {
            const nextSource = event.target.value;
            setSource(nextSource);
            storeJourneyPanelSettings({
              ...currentSettings(),
              source: nextSource,
            });
          }}
          placeholder="Source glob or comma-separated files"
        />
      </div>

      <div className="journey-panel-actions">
        <Space size={6} wrap>
          <Button
            size="small"
            disabled={isRunning}
            loading={operation === 'compile'}
            onClick={() =>
              void runOperation('compile', async () => {
                storeJourneyPanelSettings(currentSettings());
                const result = await execute<{ artifacts: string[] }>(
                  'CompileJourney',
                  { configPath, source: source || undefined, useAI },
                );
                return `${result.artifacts.length} Journey compiled`;
              })
            }
          >
            Compile
          </Button>
          <Button
            size="small"
            disabled={isRunning}
            loading={operation === 'validate'}
            onClick={() =>
              void runOperation('validate', async () => {
                storeJourneyPanelSettings(currentSettings());
                const result = await execute<{
                  journeys: Array<{ id: string }>;
                }>('ValidateJourney', {
                  configPath,
                  source: source || undefined,
                });
                return `${result.journeys.length} Journey validated`;
              })
            }
          >
            Validate
          </Button>
          {isRunning ? (
            <Button size="small" danger onClick={() => void handleStop()}>
              Stop
            </Button>
          ) : (
            <Button
              size="small"
              type="primary"
              onClick={() => void handleRun()}
            >
              Run
            </Button>
          )}
        </Space>
        <Space size={12} wrap>
          <Checkbox
            checked={useAI}
            disabled={isRunning}
            onChange={(event) => {
              const nextUseAI = event.target.checked;
              setUseAI(nextUseAI);
              storeJourneyPanelSettings({
                ...currentSettings(),
                useAI: nextUseAI,
              });
            }}
          >
            AI compile
          </Checkbox>
          <Checkbox
            checked={allowDestructive}
            disabled={isRunning}
            onChange={(event) => setAllowDestructive(event.target.checked)}
          >
            Destructive
          </Checkbox>
        </Space>
      </div>

      <div className="journey-panel-status" aria-live="polite">
        <Typography.Text ellipsis>{message}</Typography.Text>
        {lastStep?.result ? (
          <Typography.Text type="secondary" ellipsis>
            {lastStep.result.status} · {lastStep.result.engineUsed || 'pending'}{' '}
            · {lastStep.result.instruction}
          </Typography.Text>
        ) : null}
        {liveStatus?.totalJourneys ? (
          <Typography.Text type="secondary">
            {liveStatus.completedJourneys || 0}/{liveStatus.totalJourneys} cases
            · {liveStatus.steps?.length || 0} steps
          </Typography.Text>
        ) : null}
        {reportUrls.length > 0 ? (
          <Space size={8} wrap>
            {reportUrls.map((url, index) => (
              <a
                key={url}
                href={new URL(url, base).toString()}
                target="_blank"
                rel="noreferrer"
              >
                Report {index + 1}
              </a>
            ))}
          </Space>
        ) : null}
      </div>
      {error ? <Alert type="error" showIcon message={error} /> : null}
    </section>
  );
}
