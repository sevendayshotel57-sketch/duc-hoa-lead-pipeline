'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { UI_CONFIG } from '@/config/ui-config';
import type {
  DiagnosticActiveIssue,
  DiagnosticEvent,
  DiagnosticSnapshot,
  DiagnosticSourceMetric,
} from '@/types/tv247';

interface RealTimeDiagnosticConsoleProps {
  fallbackLogs?: string[];
  hideSmtpFilter?: boolean;
  onNotify?: (type: 'success' | 'error', text: string) => void;
}

type ConsoleFilterCode =
  | 'ALL'
  | 'ISSUES'
  | 'LANE1_DIR'
  | 'LANE2_WEB'
  | 'LANE3_SMTP'
  | 'CHROME_9222';

const LEVEL_BADGE_MAP: Record<string, string> = {
  INFO: 'bg-slate-100 text-slate-700 border-slate-200',
  SUCCESS: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  WARN: 'bg-amber-50 text-amber-900 border-amber-300',
  ERROR: 'bg-rose-50 text-rose-800 border-rose-300',
  CRITICAL: 'bg-rose-700 text-white border-rose-800',
};

export function RealTimeDiagnosticConsole({
  fallbackLogs = [],
  hideSmtpFilter = false,
  onNotify,
}: RealTimeDiagnosticConsoleProps) {
  const copy = UI_CONFIG.harvest.diagnosticConsole;

  const [connMode, setConnMode] = useState<'CONNECTING' | 'SSE' | 'RECONNECTING' | 'POLLING'>(
    'CONNECTING'
  );
  const [events, setEvents] = useState<DiagnosticEvent[]>([]);
  const [activeIssues, setActiveIssues] = useState<DiagnosticActiveIssue[]>([]);
  const [sourceMetrics, setSourceMetrics] = useState<DiagnosticSourceMetric[]>([]);
  const [filterCode, setFilterCode] = useState<ConsoleFilterCode>('ALL');
  const [searchText, setSearchText] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [showHeartbeat, setShowHeartbeat] = useState(true);
  const [lastHeartbeatTime, setLastHeartbeatTime] = useState<string | null>(null);

  const latestSeqRef = useRef(0);
  const lastSignalMsRef = useRef<number>(Date.now());
  const logContainerRef = useRef<HTMLDivElement | null>(null);

  const stampHeartbeat = useCallback((isoOrEpoch?: string | number) => {
    const d = isoOrEpoch ? new Date(isoOrEpoch) : new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    setLastHeartbeatTime(`${hh}:${mm}:${ss}`);
    lastSignalMsRef.current = Date.now();
  }, []);

  const applySnapshot = useCallback(
    (snap: DiagnosticSnapshot) => {
      latestSeqRef.current = Math.max(latestSeqRef.current, snap.latestSeq || 0);
      setEvents(snap.events.slice(-600));
      setActiveIssues(snap.activeIssues || []);
      setSourceMetrics(snap.sourceMetrics || []);
      stampHeartbeat();
    },
    [stampHeartbeat]
  );

  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    let pollTimer: number | null = null;
    let watchdogTimer: number | null = null;
    let reconnectAttempts = 0;

    const closeEventSource = () => {
      if (es) {
        es.close();
        es = null;
      }
    };

    const startPolling = () => {
      if (closed || pollTimer !== null) return;
      closeEventSource();
      setConnMode('POLLING');
      pollTimer = window.setInterval(() => {
        void (async () => {
          try {
            const res = await fetch(
              `/api/telemetry/stream?mode=poll&sinceSeq=${latestSeqRef.current}`,
              { cache: 'no-store' }
            );
            if (!res.ok) return;
            const snap = (await res.json()) as DiagnosticSnapshot;
            latestSeqRef.current = Math.max(latestSeqRef.current, snap.latestSeq || 0);
            if (snap.events.length > 0) {
              setEvents((prev) => [...prev, ...snap.events].slice(-600));
            }
            setActiveIssues(snap.activeIssues || []);
            setSourceMetrics(snap.sourceMetrics || []);
            stampHeartbeat();
          } catch {
            // Keep polling quietly
          }
        })();
      }, 1500);
    };

    const openEventSource = () => {
      if (closed || pollTimer !== null) return;
      closeEventSource();
      try {
        es = new EventSource('/api/telemetry/stream');
        lastSignalMsRef.current = Date.now();
        es.addEventListener('snapshot', (e) => {
          if (closed) return;
          reconnectAttempts = 0;
          setConnMode('SSE');
          try {
            applySnapshot(JSON.parse((e as MessageEvent).data) as DiagnosticSnapshot);
          } catch {
            // ignore malformed payload
          }
        });
        es.addEventListener('heartbeat', (e) => {
          if (closed) return;
          reconnectAttempts = 0;
          setConnMode('SSE');
          try {
            const hb = JSON.parse((e as MessageEvent).data) as { ts?: string; latestSeq?: number };
            if (typeof hb.latestSeq === 'number') {
              latestSeqRef.current = Math.max(latestSeqRef.current, hb.latestSeq);
            }
            stampHeartbeat(hb.ts);
          } catch {
            stampHeartbeat();
          }
        });
        es.addEventListener('log', (e) => {
          if (closed) return;
          setConnMode('SSE');
          try {
            const payload = JSON.parse((e as MessageEvent).data) as {
              event: DiagnosticEvent;
              activeIssues: DiagnosticActiveIssue[];
              sourceMetrics: DiagnosticSourceMetric[];
            };
            latestSeqRef.current = Math.max(latestSeqRef.current, payload.event.seq);
            setEvents((prev) => [...prev, payload.event].slice(-600));
            setActiveIssues(payload.activeIssues || []);
            setSourceMetrics(payload.sourceMetrics || []);
            stampHeartbeat(payload.event.epochMs);
          } catch {
            // ignore malformed payload
          }
        });
        es.addEventListener('state', (e) => {
          if (closed) return;
          setConnMode('SSE');
          try {
            const payload = JSON.parse((e as MessageEvent).data) as {
              activeIssues: DiagnosticActiveIssue[];
              sourceMetrics: DiagnosticSourceMetric[];
              latestSeq: number;
            };
            latestSeqRef.current = Math.max(latestSeqRef.current, payload.latestSeq || 0);
            setActiveIssues(payload.activeIssues || []);
            setSourceMetrics(payload.sourceMetrics || []);
            stampHeartbeat();
          } catch {
            // ignore malformed payload
          }
        });
        es.onerror = () => {
          closeEventSource();
          if (reconnectAttempts < 1) {
            reconnectAttempts += 1;
            setConnMode('RECONNECTING');
            window.setTimeout(() => {
              if (!closed && pollTimer === null) openEventSource();
            }, 1000);
          } else {
            startPolling();
          }
        };
      } catch {
        startPolling();
      }
    };

    const connectTimer = window.setTimeout(() => {
      if (!closed) openEventSource();
    }, 80);

    // 10-second client watchdog: auto-reconnect SSE or fall back to 1.5s polling
    watchdogTimer = window.setInterval(() => {
      if (closed || pollTimer !== null) return;
      if (Date.now() - lastSignalMsRef.current > 10_000) {
        if (reconnectAttempts < 1) {
          reconnectAttempts += 1;
          setConnMode('RECONNECTING');
          openEventSource();
        } else {
          startPolling();
        }
      }
    }, 2000);

    return () => {
      closed = true;
      window.clearTimeout(connectTimer);
      closeEventSource();
      if (pollTimer !== null) window.clearInterval(pollTimer);
      if (watchdogTimer !== null) window.clearInterval(watchdogTimer);
    };
  }, [applySnapshot, stampHeartbeat]);

  useEffect(() => {
    if (!autoScroll || !logContainerRef.current) return;
    logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
  }, [events, autoScroll]);

  const unresolvedIssues = useMemo(
    () => activeIssues.filter((i) => !i.resolved),
    [activeIssues]
  );

  const warnCount = useMemo(
    () => events.filter((e) => e.level === 'WARN').length,
    [events]
  );
  const errorCount = useMemo(
    () => events.filter((e) => e.level === 'ERROR' || e.level === 'CRITICAL').length,
    [events]
  );

  const filteredEvents = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return events.filter((ev) => {
      if (!showHeartbeat && ev.code === 'HEARTBEAT_PROGRESS') return false;
      if (filterCode === 'ISSUES') {
        if (ev.level !== 'WARN' && ev.level !== 'ERROR' && ev.level !== 'CRITICAL') return false;
      } else if (filterCode !== 'ALL' && ev.lane !== filterCode) {
        return false;
      }
      if (q) {
        const hay = `${ev.source} ${ev.code} ${ev.message} ${ev.url || ''} ${ev.httpStatus || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [events, filterCode, searchText, showHeartbeat]);

  const buildReportText = () => {
    const lines: string[] = [
      '=== BAO CAO CHAN DOAN HE THONG ===',
      `Tong su kien: ${events.length} | Canh bao: ${warnCount} | Loi: ${errorCount}`,
      '',
      '--- VAN DE DANG PHAT SINH ---',
      ...(unresolvedIssues.length === 0
        ? ['Khong co su co chua xu ly.']
        : unresolvedIssues.map(
            (it) =>
              `[${it.level}] ${it.source} / ${it.code} (x${it.count}): ${it.latestMessage}${
                it.latestUrl ? ` | URL: ${it.latestUrl}` : ''
              }${it.autoAction ? ` | Auto: ${it.autoAction}` : ''}`
          )),
      '',
      '--- CHI TIET NHAT KY ---',
      ...filteredEvents.map(
        (ev) =>
          `${ev.ts} [${ev.level}] [${ev.lane}/${ev.source}] ${ev.code}${
            ev.httpStatus ? ` HTTP ${ev.httpStatus}` : ''
          }${typeof ev.latencyMs === 'number' ? ` ${ev.latencyMs}ms` : ''} - ${ev.message}${
            ev.url ? ` | ${ev.url}` : ''
          }`
      ),
    ];
    return lines.join('\n');
  };

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(buildReportText());
      onNotify?.('success', 'Đã sao chép báo cáo chẩn đoán vào bộ nhớ tạm.');
    } catch {
      onNotify?.('error', 'Không thể sao chép vào bộ nhớ tạm.');
    }
  };

  const handleExportTxt = () => {
    const blob = new Blob([buildReportText()], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diagnostic-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleClear = async (action: 'CLEAR_ALL' | 'RESOLVE_ISSUES') => {
    try {
      const res = await fetch('/api/telemetry/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) return;
      if (action === 'CLEAR_ALL') {
        setEvents([]);
        setActiveIssues([]);
        setSourceMetrics([]);
      } else {
        setActiveIssues((prev) => prev.map((it) => ({ ...it, resolved: true })));
      }
    } catch {
      // ignore transient error
    }
  };

  return (
    <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
      {/* Header & Live Health Strip */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-[#0F172A]">{copy.title}</h3>
          <span
            className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
              connMode === 'SSE'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                : connMode === 'POLLING' || connMode === 'RECONNECTING'
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-slate-200 bg-slate-100 text-slate-600'
            }`}
          >
            {connMode === 'SSE'
              ? copy.liveBadge
              : connMode === 'RECONNECTING'
                ? copy.reconnectingBadge
                : connMode === 'POLLING'
                  ? copy.pollBadge
                  : copy.connectingBadge}
          </span>
          {lastHeartbeatTime && (
            <span className="rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
              {`${copy.lastHeartbeatPrefix} ${lastHeartbeatTime}`}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 font-semibold text-[#0F172A]">
            {`${copy.totalEventsLabel}: ${events.length}`}
          </span>
          <span className="rounded border border-amber-200 bg-amber-50 px-2 py-1 font-semibold text-amber-900">
            {`${copy.warnLabel}: ${warnCount}`}
          </span>
          <span className="rounded border border-rose-200 bg-rose-50 px-2 py-1 font-semibold text-rose-800">
            {`${copy.errorLabel}: ${errorCount}`}
          </span>
        </div>
      </div>

      {/* Mini Source Metric Cards */}
      {sourceMetrics.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {sourceMetrics.map((m) => {
            const errTotal = m.err403Count + m.err429Count + m.err5xxCount + m.timeoutCount + m.dnsErrCount;
            return (
              <div
                key={m.source}
                className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2 text-[11px]"
              >
                <div className="truncate font-semibold text-[#0F172A]">
                  {copy.metricSourceLabels[m.source] || m.source}
                </div>
                <div className="mt-0.5 text-slate-600">
                  {`OK: ${m.okCount} | Lỗi: ${errTotal}`}
                </div>
                <div className="text-[10px] text-slate-500">
                  {`${m.avgLatencyMs}ms | ${m.lastStatus}`}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pinned Active Issues Box */}
      <div className="mt-3">
        {unresolvedIssues.length === 0 ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
            {copy.healthyBanner}
          </div>
        ) : (
          <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-amber-950">
                {`${copy.pinnedTitle} (${unresolvedIssues.length})`}
              </span>
              <button
                type="button"
                onClick={() => void handleClear('RESOLVE_ISSUES')}
                className="rounded border border-amber-400 bg-white px-2 py-0.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
              >
                {copy.markResolvedBtn}
              </button>
            </div>
            <div className="space-y-1.5">
              {unresolvedIssues.slice(0, 8).map((issue) => (
                <div
                  key={issue.key}
                  className="rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                        LEVEL_BADGE_MAP[issue.level] || LEVEL_BADGE_MAP.WARN
                      }`}
                    >
                      {issue.level}
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-[#0F172A]">
                      {`${issue.source} / ${issue.code}`}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                      {`${copy.occurrencesPrefix} ${issue.count}`}
                    </span>
                    <span className="text-[10px] text-slate-500">{issue.lastSeenAt}</span>
                  </div>
                  <div className="mt-1 text-slate-800">{issue.latestMessage}</div>
                  {issue.latestUrl && (
                    <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                      {issue.latestUrl}
                    </div>
                  )}
                  {issue.autoAction && (
                    <div className="mt-0.5 text-[11px] font-medium text-[#1D4ED8]">
                      {`${copy.autoActionPrefix} ${issue.autoAction}`}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Filters & Toolbar */}
      <div className="mt-3 flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {copy.filters
            .filter((f) => !(hideSmtpFilter && f.code === 'LANE3_SMTP'))
            .map((f) => {
            const active = filterCode === f.code;
            return (
              <button
                key={f.code}
                type="button"
                onClick={() => setFilterCode(f.code as ConsoleFilterCode)}
                className={`min-h-[34px] rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                  active
                    ? 'border-[#1D4ED8] bg-[#1D4ED8] text-white'
                    : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] hover:bg-slate-100'
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-[11px] font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={showHeartbeat}
              onChange={(e) => setShowHeartbeat(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300"
            />
            <span>{copy.showHeartbeatToggle}</span>
          </label>
          <input
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder={copy.searchPlaceholder}
            className="min-h-[36px] min-w-[170px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1 text-base text-[#0F172A] outline-none focus:border-[#1D4ED8] sm:text-xs"
          />
          <button
            type="button"
            onClick={() => setAutoScroll((v) => !v)}
            className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0F172A] hover:bg-slate-50"
          >
            {autoScroll ? copy.pauseScrollBtn : copy.resumeScrollBtn}
          </button>
          <button
            type="button"
            onClick={() => void handleCopyReport()}
            className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0F172A] hover:bg-slate-50"
          >
            {copy.copyReportBtn}
          </button>
          <button
            type="button"
            onClick={handleExportTxt}
            className="min-h-[36px] rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0F172A] hover:bg-slate-50"
          >
            {copy.exportTxtBtn}
          </button>
          <button
            type="button"
            onClick={() => void handleClear('CLEAR_ALL')}
            className="min-h-[36px] rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
          >
            {copy.clearBtn}
          </button>
        </div>
      </div>

      {/* Live Diagnostic Stream */}
      {filteredEvents.length > 0 && fallbackLogs.length > 0 && (
        <div className="mt-2 truncate rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-1.5 font-mono text-[11px] text-blue-950">
          <strong className="font-sans font-semibold">{copy.latestFallbackPrefix}</strong>{' '}
          {fallbackLogs[0]}
        </div>
      )}
      <div
        ref={logContainerRef}
        className="mt-2.5 max-h-72 overflow-y-auto rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-3 font-mono text-[11px] leading-relaxed text-slate-800 sm:text-xs"
      >
        {filteredEvents.length > 0 ? (
          <ul className="space-y-1">
            {filteredEvents.map((ev) => (
              <li
                key={ev.seq}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 border-b border-slate-200/60 pb-1 last:border-b-0"
              >
                <span className="shrink-0 text-[10px] text-slate-500">{ev.ts}</span>
                <span
                  className={`shrink-0 rounded border px-1 py-0 text-[10px] font-bold ${
                    LEVEL_BADGE_MAP[ev.level] || LEVEL_BADGE_MAP.INFO
                  }`}
                >
                  {ev.level}
                </span>
                <span className="shrink-0 font-semibold text-[#1D4ED8]">{ev.source}</span>
                <span className="shrink-0 text-[10px] font-semibold text-slate-600">
                  {ev.code}
                </span>
                {typeof ev.httpStatus === 'number' && ev.httpStatus > 0 && (
                  <span className="shrink-0 rounded bg-slate-200/80 px-1 text-[10px] font-semibold text-slate-800">
                    {`HTTP ${ev.httpStatus}`}
                  </span>
                )}
                {typeof ev.latencyMs === 'number' && (
                  <span className="shrink-0 text-[10px] text-slate-500">{`${ev.latencyMs}ms`}</span>
                )}
                <span className="break-words text-slate-800">{ev.message}</span>
              </li>
            ))}
          </ul>
        ) : fallbackLogs.length > 0 ? (
          <ul className="space-y-1">
            {fallbackLogs.map((line, i) => (
              <li key={i} className="whitespace-pre-wrap break-words text-slate-700">
                {line}
              </li>
            ))}
          </ul>
        ) : (
          <p className="font-sans text-slate-500">{copy.emptyLogs}</p>
        )}
      </div>
    </section>
  );
}
