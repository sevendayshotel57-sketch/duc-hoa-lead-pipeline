import { EventEmitter } from 'node:events';
import type {
  DiagnosticActiveIssue,
  DiagnosticEvent,
  DiagnosticLane,
  DiagnosticLevel,
  DiagnosticLivenessSnapshot,
  DiagnosticSnapshot,
  DiagnosticSourceMetric,
  InFlightRequestItem,
} from '@/types/tv247';

const MAX_RING_BUFFER = 2000;

export interface DiagnosticLogInput {
  level: DiagnosticLevel;
  lane: DiagnosticLane;
  source: string;
  code: string;
  message: string;
  detail?: string;
  url?: string;
  httpStatus?: number;
  latencyMs?: number;
  autoAction?: string;
}

export interface RecordMetricInput {
  ok: boolean;
  httpStatus?: number;
  latencyMs?: number;
  errorKind?: '403' | '429' | '5XX' | 'TIMEOUT' | 'DNS' | 'SSL' | 'OTHER';
  statusLabel?: string;
}

export type DiagnosticBusMessage =
  | { type: 'log'; event: DiagnosticEvent; activeIssues: DiagnosticActiveIssue[]; sourceMetrics: DiagnosticSourceMetric[] }
  | { type: 'state'; activeIssues: DiagnosticActiveIssue[]; sourceMetrics: DiagnosticSourceMetric[]; latestSeq: number };

interface InFlightEntry {
  lane: 'LANE1_DIR' | 'LANE2_WEB';
  source: string;
  url: string;
  startedAtMs: number;
}

interface DiagnosticBusState {
  seq: number;
  events: DiagnosticEvent[];
  activeIssues: Map<string, DiagnosticActiveIssue>;
  sourceMetrics: Map<string, DiagnosticSourceMetric>;
  emitter: EventEmitter;
  inFlightSeq: number;
  inFlightMap: Map<string, InFlightEntry>;
  totalHttpRequestsCompleted: number;
  lastNetworkActivityAtMs: number;
}

const globalBus = globalThis as unknown as {
  __ducHoaDiagnosticBus?: DiagnosticBusState;
};

function formatDiagnosticTime(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function getBusState(): DiagnosticBusState {
  if (!globalBus.__ducHoaDiagnosticBus) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(60);
    globalBus.__ducHoaDiagnosticBus = {
      seq: 0,
      events: [],
      activeIssues: new Map<string, DiagnosticActiveIssue>(),
      sourceMetrics: new Map<string, DiagnosticSourceMetric>(),
      emitter,
      inFlightSeq: 0,
      inFlightMap: new Map<string, InFlightEntry>(),
      totalHttpRequestsCompleted: 0,
      lastNetworkActivityAtMs: 0,
    };
  } else {
    const existing = globalBus.__ducHoaDiagnosticBus;
    if (typeof existing.inFlightSeq !== 'number') existing.inFlightSeq = 0;
    if (!(existing.inFlightMap instanceof Map)) existing.inFlightMap = new Map<string, InFlightEntry>();
    if (typeof existing.totalHttpRequestsCompleted !== 'number') {
      existing.totalHttpRequestsCompleted = 0;
    }
    if (typeof existing.lastNetworkActivityAtMs !== 'number') {
      existing.lastNetworkActivityAtMs = 0;
    }
  }
  return globalBus.__ducHoaDiagnosticBus;
}

function sortedActiveIssues(state: DiagnosticBusState): DiagnosticActiveIssue[] {
  return Array.from(state.activeIssues.values()).sort((a, b) => {
    if (a.resolved !== b.resolved) return a.resolved ? 1 : -1;
    const rank = { CRITICAL: 3, ERROR: 2, WARN: 1 };
    const diff = (rank[b.level] || 0) - (rank[a.level] || 0);
    if (diff !== 0) return diff;
    return b.count - a.count;
  });
}

function sortedSourceMetrics(state: DiagnosticBusState): DiagnosticSourceMetric[] {
  return Array.from(state.sourceMetrics.values()).sort((a, b) =>
    a.source.localeCompare(b.source)
  );
}

export const diagnosticLogger = {
  log(input: DiagnosticLogInput): DiagnosticEvent {
    const state = getBusState();
    const now = new Date();
    const ts = formatDiagnosticTime(now);
    state.seq += 1;

    const event: DiagnosticEvent = {
      seq: state.seq,
      ts,
      epochMs: now.getTime(),
      level: input.level,
      lane: input.lane,
      source: input.source,
      code: input.code,
      message: input.message,
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.url ? { url: input.url } : {}),
      ...(typeof input.httpStatus === 'number' ? { httpStatus: input.httpStatus } : {}),
      ...(typeof input.latencyMs === 'number' ? { latencyMs: Math.round(input.latencyMs) } : {}),
      ...(input.autoAction ? { autoAction: input.autoAction } : {}),
    };

    state.events.push(event);
    if (state.events.length > MAX_RING_BUFFER) {
      state.events.splice(0, state.events.length - MAX_RING_BUFFER);
    }

    if (input.level === 'WARN' || input.level === 'ERROR' || input.level === 'CRITICAL') {
      const key = `${input.source}::${input.code}`;
      const existing = state.activeIssues.get(key);
      if (existing) {
        existing.count += 1;
        existing.lastSeenAt = ts;
        existing.level = input.level;
        existing.latestMessage = input.message;
        if (input.url) existing.latestUrl = input.url;
        if (input.autoAction) existing.autoAction = input.autoAction;
        existing.resolved = false;
        existing.resolvedAt = undefined;
      } else {
        state.activeIssues.set(key, {
          key,
          code: input.code,
          source: input.source,
          lane: input.lane,
          level: input.level,
          count: 1,
          firstSeenAt: ts,
          lastSeenAt: ts,
          latestMessage: input.message,
          latestUrl: input.url,
          autoAction: input.autoAction,
          resolved: false,
        });
      }
    }

    const msg: DiagnosticBusMessage = {
      type: 'log',
      event,
      activeIssues: sortedActiveIssues(state),
      sourceMetrics: sortedSourceMetrics(state),
    };
    state.emitter.emit('message', msg);
    return event;
  },

  hasUnresolvedIssue(source: string, code: string): boolean {
    const state = getBusState();
    const existing = state.activeIssues.get(`${source}::${code}`);
    return Boolean(existing && !existing.resolved);
  },

  acknowledgeChallengePassed(params: {
    source?: string;
    url?: string;
    durationMs: number;
    htmlBytes?: number;
  }): boolean {
    const source = params.source || 'TRANGVANGVIETNAM';
    const state = getBusState();
    const ts = formatDiagnosticTime();
    let changed = false;

    for (const code of ['CF_403_BLOCKED', 'CF_TURNSTILE_CHALLENGE']) {
      const existing = state.activeIssues.get(`${source}::${code}`);
      if (existing && !existing.resolved) {
        existing.resolved = true;
        existing.resolvedAt = ts;
        changed = true;
      }
    }

    const durationMs = Math.max(0, Math.round(params.durationMs));
    const htmlBytes = Math.max(0, Math.round(params.htmlBytes ?? 0));
    this.log({
      level: 'INFO',
      lane: 'CHROME_9222',
      source,
      code: 'CF_CHALLENGE_PASSED',
      message: `Đã vượt qua CF_TURNSTILE_CHALLENGE trên Chrome 9222 sau ${durationMs}ms và đọc lại DOM doanh nghiệp (${htmlBytes} bytes).`,
      url: params.url,
      httpStatus: 200,
      latencyMs: durationMs,
    });

    if (changed) {
      state.emitter.emit('message', {
        type: 'state',
        activeIssues: sortedActiveIssues(state),
        sourceMetrics: sortedSourceMetrics(state),
        latestSeq: state.seq,
      } satisfies DiagnosticBusMessage);
    }

    return changed;
  },

  resolveIssue(source: string, code: string, recoveryMessage?: string): boolean {
    const state = getBusState();
    const key = `${source}::${code}`;
    const existing = state.activeIssues.get(key);
    let changed = false;
    if (existing && !existing.resolved) {
      existing.resolved = true;
      existing.resolvedAt = formatDiagnosticTime();
      changed = true;
    }
    if (changed && recoveryMessage) {
      this.log({
        level: 'SUCCESS',
        lane: existing?.lane || 'SYSTEM',
        source,
        code: `${code}_RESOLVED`,
        message: recoveryMessage,
      });
    } else if (changed) {
      state.emitter.emit('message', {
        type: 'state',
        activeIssues: sortedActiveIssues(state),
        sourceMetrics: sortedSourceMetrics(state),
        latestSeq: state.seq,
      } satisfies DiagnosticBusMessage);
    }
    return changed;
  },

  recordRequestMetric(source: string, input: RecordMetricInput): DiagnosticSourceMetric {
    const state = getBusState();
    const nowTs = formatDiagnosticTime();
    let metric = state.sourceMetrics.get(source);
    if (!metric) {
      metric = {
        source,
        okCount: 0,
        err403Count: 0,
        err429Count: 0,
        err5xxCount: 0,
        timeoutCount: 0,
        dnsErrCount: 0,
        totalLatencyMs: 0,
        requestCount: 0,
        avgLatencyMs: 0,
        lastStatus: 'IDLE',
        lastUpdatedAt: nowTs,
      };
      state.sourceMetrics.set(source, metric);
    }

    metric.requestCount += 1;
    metric.lastUpdatedAt = nowTs;
    if (typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs) && input.latencyMs >= 0) {
      metric.totalLatencyMs += Math.round(input.latencyMs);
      metric.avgLatencyMs = Math.round(metric.totalLatencyMs / metric.requestCount);
    }

    if (input.ok) {
      metric.okCount += 1;
      metric.lastStatus = input.statusLabel || `HTTP ${input.httpStatus || 200}`;
    } else {
      const code = input.httpStatus || 0;
      const kind = input.errorKind;
      if (kind === '403' || code === 403) {
        metric.err403Count += 1;
        metric.lastStatus = input.statusLabel || 'HTTP 403';
      } else if (kind === '429' || code === 429) {
        metric.err429Count += 1;
        metric.lastStatus = input.statusLabel || 'HTTP 429';
      } else if (kind === '5XX' || code >= 500) {
        metric.err5xxCount += 1;
        metric.lastStatus = input.statusLabel || `HTTP ${code || 500}`;
      } else if (kind === 'TIMEOUT') {
        metric.timeoutCount += 1;
        metric.lastStatus = input.statusLabel || 'TIMEOUT';
      } else if (kind === 'DNS') {
        metric.dnsErrCount += 1;
        metric.lastStatus = input.statusLabel || 'DNS_ERR';
      } else {
        metric.lastStatus = input.statusLabel || (code > 0 ? `HTTP ${code}` : 'ERR');
      }
    }

    state.emitter.emit('message', {
      type: 'state',
      activeIssues: sortedActiveIssues(state),
      sourceMetrics: sortedSourceMetrics(state),
      latestSeq: state.seq,
    } satisfies DiagnosticBusMessage);

    return { ...metric };
  },

  getSnapshot(limit = 300): DiagnosticSnapshot {
    const state = getBusState();
    const safeLimit = Math.max(1, Math.min(MAX_RING_BUFFER, limit));
    return {
      latestSeq: state.seq,
      events: state.events.slice(-safeLimit),
      activeIssues: sortedActiveIssues(state),
      sourceMetrics: sortedSourceMetrics(state),
    };
  },

  getEventsSince(sinceSeq: number): DiagnosticSnapshot {
    const state = getBusState();
    const events = state.events.filter((ev) => ev.seq > sinceSeq);
    return {
      latestSeq: state.seq,
      events,
      activeIssues: sortedActiveIssues(state),
      sourceMetrics: sortedSourceMetrics(state),
    };
  },

  clearLogs(): void {
    const state = getBusState();
    state.events = [];
    state.activeIssues.clear();
    state.sourceMetrics.clear();
    state.emitter.emit('message', {
      type: 'state',
      activeIssues: [],
      sourceMetrics: [],
      latestSeq: state.seq,
    } satisfies DiagnosticBusMessage);
  },

  resolveAllIssues(): void {
    const state = getBusState();
    const ts = formatDiagnosticTime();
    for (const issue of state.activeIssues.values()) {
      if (!issue.resolved) {
        issue.resolved = true;
        issue.resolvedAt = ts;
      }
    }
    state.emitter.emit('message', {
      type: 'state',
      activeIssues: sortedActiveIssues(state),
      sourceMetrics: sortedSourceMetrics(state),
      latestSeq: state.seq,
    } satisfies DiagnosticBusMessage);
  },

  subscribe(listener: (msg: DiagnosticBusMessage) => void): () => void {
    const state = getBusState();
    state.emitter.on('message', listener);
    return () => {
      state.emitter.off('message', listener);
    };
  },

  beginInFlight(lane: 'LANE1_DIR' | 'LANE2_WEB', source: string, url: string): string {
    const state = getBusState();
    const now = Date.now();
    state.inFlightSeq += 1;
    const reqId = `req-${state.inFlightSeq}`;
    state.inFlightMap.set(reqId, {
      lane,
      source,
      url,
      startedAtMs: now,
    });
    state.lastNetworkActivityAtMs = now;
    return reqId;
  },

  endInFlight(reqId: string): void {
    if (!reqId) return;
    const state = getBusState();
    if (state.inFlightMap.delete(reqId)) {
      state.totalHttpRequestsCompleted += 1;
      state.lastNetworkActivityAtMs = Date.now();
    }
  },

  getLivenessSnapshot(): DiagnosticLivenessSnapshot {
    const state = getBusState();
    const now = Date.now();
    const items: InFlightRequestItem[] = [];
    for (const [id, entry] of state.inFlightMap.entries()) {
      const elapsedMs = Math.max(0, now - entry.startedAtMs);
      if (elapsedMs > 120_000) {
        state.inFlightMap.delete(id);
        continue;
      }
      items.push({
        id,
        lane: entry.lane,
        source: entry.source,
        url: entry.url,
        elapsedMs,
      });
    }
    items.sort((a, b) => {
      if (a.lane !== b.lane) return a.lane === 'LANE1_DIR' ? -1 : 1;
      return b.elapsedMs - a.elapsedMs;
    });
    return {
      totalHttpRequestsCompleted: state.totalHttpRequestsCompleted,
      lastNetworkActivityAtMs: state.lastNetworkActivityAtMs,
      inFlightCount: state.inFlightMap.size,
      inFlightSample: items.slice(0, 4),
    };
  },
};
