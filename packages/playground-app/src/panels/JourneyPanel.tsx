import type { PlaygroundSDK } from '@midscene/playground';
import { Alert, Button, Checkbox, Input, Space, Tag, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import './JourneyPanel.less';

interface JourneyPanelProps {
  playgroundSDK: PlaygroundSDK;
  serverUrl?: string;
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
    };
  }>;
}

const JOURNEY_SETTINGS_STORAGE_KEY = 'midscene:journey-panel-settings';
const JOURNEY_ACTIVE_RUN_STORAGE_KEY = 'midscene:journey-active-run';

interface JourneyPanelSettings {
  journeyDir: string;
  source: string;
}

interface ActiveJourneyRun {
  runId: string;
  requestId: string;
  startedAt: number;
}

function loadJourneyPanelSettings(): JourneyPanelSettings {
  const defaults = {
    journeyDir: 'app/src/journeysTest',
    source: '*.journey.xml',
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const serialized =
      window.localStorage.getItem(JOURNEY_SETTINGS_STORAGE_KEY) ||
      window.sessionStorage.getItem(JOURNEY_SETTINGS_STORAGE_KEY) ||
      '{}';
    const stored = JSON.parse(serialized) as Partial<JourneyPanelSettings> & {
      configPath?: string;
    };
    return {
      journeyDir:
        typeof stored.journeyDir === 'string'
          ? stored.journeyDir
          : defaults.journeyDir,
      source:
        typeof stored.source === 'string' ? stored.source : defaults.source,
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
    // Persistence is optional in private browsing contexts.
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

export function JourneyPanel({ playgroundSDK, serverUrl }: JourneyPanelProps) {
  const initialSettings = useRef(loadJourneyPanelSettings());
  const [journeyDir, setJourneyDir] = useState(
    initialSettings.current.journeyDir,
  );
  const [source, setSource] = useState(initialSettings.current.source);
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

  useEffect(() => {
    storeJourneyPanelSettings({ journeyDir, source });
  }, [journeyDir, source]);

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

  useEffect(() => {
    if (!isRunning) return;
    const base = serverUrl || window.location.origin;
    const poll = async () => {
      try {
        const nextStatus = await loadJourneyLiveStatus(base, runIdRef.current);
        if (!nextStatus) return;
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
      } catch {
        // The first poll can happen before the run creates its status file.
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 750);
    return () => window.clearInterval(timer);
  }, [isRunning, serverUrl]);

  const handleValidate = async () => {
    setOperation('validate');
    setError(undefined);
    try {
      storeJourneyPanelSettings({ journeyDir, source });
      const result = await execute<{
        journeys: Array<{ id: string; steps: number }>;
      }>('ValidateJourney', { journeyDir, source });
      const steps = result.journeys.reduce(
        (total, journey) => total + journey.steps,
        0,
      );
      setMessage(`${result.journeys.length} Journey validated, ${steps} steps`);
    } catch (taskError) {
      setError(
        taskError instanceof Error ? taskError.message : String(taskError),
      );
    } finally {
      setOperation(undefined);
    }
  };

  const handleRun = async () => {
    storeJourneyPanelSettings({ journeyDir, source });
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
        { journeyDir, source, allowDestructive, runId },
        runRequestId,
      );
      try {
        const finalStatus = await loadJourneyLiveStatus(
          serverUrl || window.location.origin,
          runId,
        );
        if (finalStatus) setLiveStatus(finalStatus);
      } catch {
        // The execution result still provides the final report links.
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
      if (!result.cancelled && result.failed > 0) {
        setError('One or more Journey cases failed');
      }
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
          <strong>Android Journey</strong>
          <Tag color={isRunning ? 'processing' : error ? 'error' : 'success'}>
            {isRunning ? 'RUNNING' : error ? 'FAILED' : 'READY'}
          </Tag>
        </div>
        <Typography.Text type="secondary">Android CLI</Typography.Text>
      </div>

      <div className="journey-panel-fields">
        <Input
          size="small"
          aria-label="Journey directory"
          value={journeyDir}
          disabled={isRunning}
          onChange={(event) => setJourneyDir(event.target.value)}
          placeholder="app/src/journeysTest"
        />
        <Input
          size="small"
          aria-label="Journey source files"
          value={source}
          disabled={isRunning}
          onChange={(event) => setSource(event.target.value)}
          placeholder="*.journey.xml"
        />
      </div>

      <div className="journey-panel-actions">
        <Space size={6} wrap>
          <Button
            size="small"
            disabled={isRunning}
            loading={operation === 'validate'}
            onClick={() => void handleValidate()}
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
        <Checkbox
          checked={allowDestructive}
          disabled={isRunning}
          onChange={(event) => setAllowDestructive(event.target.checked)}
        >
          Destructive
        </Checkbox>
      </div>

      <div className="journey-panel-status" aria-live="polite">
        <Typography.Text ellipsis>{message}</Typography.Text>
        {lastStep?.result ? (
          <Typography.Text type="secondary" ellipsis>
            {lastStep.result.status} · {lastStep.result.instruction}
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
