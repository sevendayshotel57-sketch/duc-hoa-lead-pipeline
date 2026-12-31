'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  MobileHarvesterConfig,
  MobileHarvesterSourceId,
  MobileHarvesterStatus,
} from '@/types/tv247';
import {
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  StopIcon,
} from '@/components/Icons';

interface DucHoaMobileHarvesterTabProps {
  onNotify: (type: 'success' | 'error', message: string) => void;
  onGoToMobileTab: () => void;
}

const DEFAULT_AREAS = [
  'Đức Hòa Tây Ninh',
  'Đức Hòa Long An',
  'Mỹ Hạnh Nam',
  'Mỹ Hạnh Bắc',
  'Đức Hòa Hạ',
  'Đức Hòa Đông',
  'Hựu Thạnh',
  'Hậu Nghĩa',
  'Hòa Khánh',
  'Hiệp Hòa',
  'KCN Tân Đức',
  'KCN Hải Sơn',
  'KCN Xuyên Á',
  'KCN Tân Đô',
  'KCN Đức Hòa 3',
];

const DEFAULT_CATEGORIES = [
  'công ty sản xuất',
  'cơ khí',
  'bao bì',
  'nhựa',
  'gỗ',
  'dệt may',
  'logistics vận tải',
  'kho xưởng',
  'vật liệu xây dựng',
  'điện lạnh công nghiệp',
  'suất ăn công nghiệp',
  'bất động sản',
  'nhà hàng',
  'nha khoa phòng khám',
  'gara ô tô',
];

const SOURCE_META: Record<
  MobileHarvesterSourceId,
  { title: string; badge: string; desc: string }
> = {
  WAREHOUSE_WEB: {
    title: 'Nguồn 1: Vét sâu Kho hiện có + Website (tel: / zalo.me/)',
    badge: 'Nhanh • 0đ',
    desc: 'Quét lại toàn bộ DN Long An / Tây Ninh vùng Đức Hòa trong DB, mở trang chủ & /lien-he bắt SĐT di động.',
  },
  GOOGLE_MAPS: {
    title: 'Nguồn 2: Google Maps theo lưới Xã & KCN Đức Hòa',
    badge: 'Ưu tiên cao nhất',
    desc: 'Chạy Chrome cổng 9222 theo ma trận Ngành × Khu vực Đức Hòa, xác thực địa chỉ & GPS bounding box.',
  },
  PUBLIC_MST: {
    title: 'Nguồn 3: Danh mục Doanh nghiệp / MST công khai',
    badge: 'Chống dính MST',
    desc: 'Phân trang URL danh mục DN theo xã Đức Hòa (delay 1.5–3s), lọc DN mới 2023–2026 & chặn trùng MST.',
  },
  RECRUITMENT_KCN: {
    title: 'Nguồn 4: Tin Tuyển dụng & Kho xưởng KCN Đức Hòa',
    badge: 'HR / Hành chính KCN',
    desc: 'Bắt SĐT & Zalo công khai từ tin tuyển dụng / cho thuê kho xưởng tại các KCN Đức Hòa.',
  },
};

const STATE_BADGE: Record<string, string> = {
  IDLE: 'bg-slate-100 text-slate-600',
  QUEUED: 'bg-slate-100 text-slate-600',
  RUNNING: 'bg-emerald-100 text-emerald-800',
  WAITING_CAPTCHA: 'bg-orange-100 text-orange-900 ring-1 ring-orange-300',
  PAUSED: 'bg-amber-100 text-amber-800',
  STOPPING: 'bg-orange-100 text-orange-800',
  DONE: 'bg-blue-100 text-blue-800',
  COMPLETED: 'bg-blue-100 text-blue-800',
  STOPPED: 'bg-slate-200 text-slate-700',
  ERROR: 'bg-rose-100 text-rose-800',
};

export function DucHoaMobileHarvesterTab({
  onNotify,
  onGoToMobileTab,
}: DucHoaMobileHarvesterTabProps) {
  const [status, setStatus] = useState<MobileHarvesterStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const restoredConfigRef = React.useRef(false);

  const [enabledSources, setEnabledSources] = useState<
    Record<MobileHarvesterSourceId, boolean>
  >({
    WAREHOUSE_WEB: true,
    GOOGLE_MAPS: true,
    PUBLIC_MST: false,
    RECRUITMENT_KCN: false,
  });

  // Source 1
  const [source1ScanWebsites, setSource1ScanWebsites] = useState(true);
  const [source1ScanDirectoryKeywords, setSource1ScanDirectoryKeywords] = useState(true);
  const [source1MaxWebsites, setSource1MaxWebsites] = useState(400);

  // Source 2
  const [mapsAreas, setMapsAreas] = useState<string[]>(DEFAULT_AREAS.slice(0, 6));
  const [mapsCategories, setMapsCategories] = useState<string[]>(
    DEFAULT_CATEGORIES.slice(0, 6)
  );
  const [mapsMaxScrolls, setMapsMaxScrolls] = useState(5);

  // Source 3
  const [mstUrlsText, setMstUrlsText] = useState('');
  const [mstMaxPages, setMstMaxPages] = useState(5);
  const [mstOnlyRecentYears, setMstOnlyRecentYears] = useState(false);

  // Source 4
  const [recruitmentUrlsText, setRecruitmentUrlsText] = useState('');
  const [recruitmentMaxPages, setRecruitmentMaxPages] = useState(3);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/mobile-harvester/status', { cache: 'no-store' });
      if (!res.ok) return;
      const json = (await res.json()) as MobileHarvesterStatus;
      setStatus(json);
      // Auto-restore saved config from SQLite once on mount
      if (!restoredConfigRef.current && json.persistedJob?.config) {
        const cfg = json.persistedJob.config;
        restoredConfigRef.current = true;
        if (cfg.enabledSources) setEnabledSources(cfg.enabledSources);
        if (typeof cfg.source1ScanWebsites === 'boolean') {
          setSource1ScanWebsites(cfg.source1ScanWebsites);
        }
        if (typeof cfg.source1ScanDirectoryKeywords === 'boolean') {
          setSource1ScanDirectoryKeywords(cfg.source1ScanDirectoryKeywords);
        }
        if (cfg.source1MaxWebsites) setSource1MaxWebsites(cfg.source1MaxWebsites);
        if (Array.isArray(cfg.mapsAreas) && cfg.mapsAreas.length > 0) {
          setMapsAreas(cfg.mapsAreas);
        }
        if (Array.isArray(cfg.mapsCategories) && cfg.mapsCategories.length > 0) {
          setMapsCategories(cfg.mapsCategories);
        }
        if (cfg.mapsMaxScrollsPerQuery) setMapsMaxScrolls(cfg.mapsMaxScrollsPerQuery);
        if (Array.isArray(cfg.mstUrls)) setMstUrlsText(cfg.mstUrls.join('\n'));
        if (cfg.mstMaxPagesPerUrl) setMstMaxPages(cfg.mstMaxPagesPerUrl);
        if (typeof cfg.mstOnlyRecentYears === 'boolean') {
          setMstOnlyRecentYears(cfg.mstOnlyRecentYears);
        }
        if (Array.isArray(cfg.recruitmentUrls)) {
          setRecruitmentUrlsText(cfg.recruitmentUrls.join('\n'));
        }
        if (cfg.recruitmentMaxPagesPerUrl) {
          setRecruitmentMaxPages(cfg.recruitmentMaxPagesPerUrl);
        }
      }
    } catch {
      // ignore transient polling error
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    const active =
      status?.state === 'RUNNING' ||
      status?.state === 'WAITING_CAPTCHA' ||
      status?.state === 'PAUSED' ||
      status?.state === 'STOPPING';
    const interval = setInterval(
      () => {
        void fetchStatus();
      },
      active ? 1500 : 8000
    );
    return () => clearInterval(interval);
  }, [status?.state, fetchStatus]);

  const buildConfig = useCallback((): MobileHarvesterConfig => {
    return {
      enabledSources,
      source1ScanWebsites,
      source1ScanDirectoryKeywords,
      source1MaxWebsites,
      mapsAreas,
      mapsCategories,
      mapsMaxScrollsPerQuery: mapsMaxScrolls,
      mapsUseChrome9222: true,
      mstUrls: mstUrlsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
      mstMaxPagesPerUrl: mstMaxPages,
      mstOnlyRecentYears,
      recruitmentUrls: recruitmentUrlsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
      recruitmentMaxPagesPerUrl: recruitmentMaxPages,
    };
  }, [
    enabledSources,
    source1ScanWebsites,
    source1ScanDirectoryKeywords,
    source1MaxWebsites,
    mapsAreas,
    mapsCategories,
    mapsMaxScrolls,
    mstUrlsText,
    mstMaxPages,
    mstOnlyRecentYears,
    recruitmentUrlsText,
    recruitmentMaxPages,
  ]);

  const sendAction = async (
    action: 'start' | 'pause' | 'resume' | 'stop' | 'reset_checkpoint',
    resumeFromCheckpoint = true
  ) => {
    setBusy(true);
    try {
      const res = await fetch('/api/mobile-harvester/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          resumeFromCheckpoint,
          ...(action === 'start' ? { config: buildConfig() } : {}),
        }),
      });
      const json = (await res.json()) as MobileHarvesterStatus & { error?: string };
      if (!res.ok) throw new Error(json.error || 'Lỗi điều khiển tiến trình.');
      setStatus(json);
      if (action === 'start') onNotify('success', 'Đã bắt đầu chạy bộ cào SĐT Đức Hòa.');
      if (action === 'reset_checkpoint') onNotify('success', 'Đã xóa checkpoint cũ.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi kết nối.');
    } finally {
      setBusy(false);
    }
  };

  const toggleItem = (
    list: string[],
    setList: React.Dispatch<React.SetStateAction<string[]>>,
    value: string
  ) => {
    setList((prev) =>
      prev.includes(value) ? prev.filter((x) => x !== value) : [...prev, value]
    );
  };

  const summary = status?.summary;
  const tier1Total = summary?.tier1Total ?? 0;
  const targetTier1 = summary?.targetTier1 ?? 1000;
  const tier1Pct = Math.min(100, Math.round((tier1Total / targetTier1) * 100));

  const isRunning = status?.state === 'RUNNING';
  const isWaitingCaptcha = status?.state === 'WAITING_CAPTCHA';
  const isPaused = status?.state === 'PAUSED';
  const isStopping = status?.state === 'STOPPING';

  const mapsQueryCount = useMemo(
    () => mapsAreas.length * mapsCategories.length,
    [mapsAreas.length, mapsCategories.length]
  );

  return (
    <div className="space-y-4">
      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-800">
            <span>Tổng SĐT Đức Hòa (Tier 1)</span>
            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px]">
              {tier1Pct}%
            </span>
          </div>
          <div className="mt-1 text-xl font-bold text-emerald-900 sm:text-2xl">
            {tier1Total.toLocaleString('vi-VN')}{' '}
            <span className="text-xs font-medium text-emerald-700">/ 1.000</span>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-emerald-200/70">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all"
              style={{ width: `${tier1Pct}%` }}
            />
          </div>
        </div>

        <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-3.5">
          <div className="text-[11px] font-medium text-[#64748B]">
            SĐT từ Google Maps
          </div>
          <div className="mt-1 text-xl font-bold text-blue-700 sm:text-2xl">
            {(summary?.fromMaps ?? 0).toLocaleString('vi-VN')}
          </div>
          <div className="mt-1 text-[11px] text-[#64748B]">
            Xác thực địa giới + GPS
          </div>
        </div>

        <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-3.5">
          <div className="text-[11px] font-medium text-[#64748B]">
            SĐT từ Danh bạ &amp; Website
          </div>
          <div className="mt-1 text-xl font-bold text-[#0F172A] sm:text-2xl">
            {(summary?.fromWarehouseWeb ?? 0).toLocaleString('vi-VN')}
          </div>
          <div className="mt-1 text-[11px] text-[#64748B]">
            tel: / zalo.me/ / Hotline
          </div>
        </div>

        <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-3.5">
          <div className="text-[11px] font-medium text-[#64748B]">
            SĐT từ MST &amp; Tuyển dụng KCN
          </div>
          <div className="mt-1 text-xl font-bold text-indigo-700 sm:text-2xl">
            {(summary?.fromMstAndRecruitment ?? 0).toLocaleString('vi-VN')}
          </div>
          <div className="mt-1 text-[11px] text-[#64748B]">
            MST: {summary?.fromMst ?? 0} • HR KCN: {summary?.fromRecruitment ?? 0}
          </div>
        </div>
      </div>

      {/* Control Bar */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-[#0F172A] sm:text-base">
                6. Cào SĐT Đức Hòa – Tây Ninh (4 Nguồn Độc Lập)
              </h2>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  STATE_BADGE[status?.state || 'IDLE'] || STATE_BADGE.IDLE
                }`}
              >
                {status?.state || 'IDLE'}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[#64748B]">
              {status?.activeLabel || 'Mọi kết quả tự động chuẩn hóa, lọc kép Đức Hòa & đổ thẳng vào Tab 5.'}
              {status?.hasCheckpoint && status.checkpointUpdatedAt && (
                <span className="ml-2 text-amber-700">
                  • Đã lưu checkpoint ({new Date(status.checkpointUpdatedAt).toLocaleString('vi-VN')})
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isRunning && !isWaitingCaptcha && !isPaused && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void sendAction('start', true)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#0F172A] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50"
                >
                  <PlayIcon className="h-3.5 w-3.5" />
                  <span>
                    {status?.hasCheckpoint ? 'Chạy tiếp (Checkpoint)' : 'Bắt đầu cào'}
                  </span>
                </button>
                {status?.hasCheckpoint && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void sendAction('reset_checkpoint')}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Xóa checkpoint
                  </button>
                )}
              </>
            )}

            {isRunning && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendAction('pause')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              >
                <PauseIcon className="h-3.5 w-3.5" />
                <span>Tạm dừng</span>
              </button>
            )}

            {isPaused && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendAction('resume')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <PlayIcon className="h-3.5 w-3.5" />
                <span>Chạy tiếp</span>
              </button>
            )}

            {(isRunning || isWaitingCaptcha || isPaused || isStopping) && (
              <button
                type="button"
                disabled={busy || isStopping}
                onClick={() => void sendAction('stop')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3.5 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50"
              >
                <StopIcon className="h-3.5 w-3.5" />
                <span>{isStopping ? 'Đang dừng...' : 'Dừng an toàn'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void fetchStatus()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshIcon className="h-3.5 w-3.5" />
              <span>Làm mới</span>
            </button>

            <button
              type="button"
              onClick={onGoToMobileTab}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
            >
              Sang Tab 5: Xem &amp; Xuất Excel
            </button>
          </div>
        </div>

        {/* CAPTCHA Warning Banner */}
        {isWaitingCaptcha && (
          <div className="mt-3 flex flex-col gap-1 rounded-xl border border-orange-300 bg-orange-50 px-3.5 py-2.5 text-xs text-orange-950 sm:flex-row sm:items-center sm:justify-between">
            <div className="font-semibold">
              Phát hiện CAPTCHA trên Chrome 9222 — hãy giải thủ công, hệ thống đang tạm chờ...
            </div>
            <div className="text-[11px] text-orange-800">
              Không tự reload / chuyển trang / đóng tab • Tự chạy tiếp sau khi giải xong (tối đa 5 phút)
            </div>
          </div>
        )}

        {/* Persistent SQLite Resume Banner (when server restarted or job paused) */}
        {!isRunning && !isWaitingCaptcha && !isPaused && status?.persistedJob && (
          <div className="mt-3 flex flex-col gap-2.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-950 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="font-semibold">
                Phát hiện tiến trình đang lưu trong SQLite ({status.persistedJob.status}):{' '}
                {status.persistedJob.completedCount} / {status.persistedJob.totalQueries || '?'}{' '}
                truy vấn đã xong
              </div>
              <div className="mt-0.5 text-[11px] text-blue-800">
                Cập nhật lần cuối:{' '}
                {new Date(status.persistedJob.updatedAt).toLocaleString('vi-VN')} • Đã tự khôi phục đúng cấu hình đã chọn.
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendAction('start', true)}
                className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                Chạy tiếp từ mốc đã lưu
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      'Bạn chắc chắn muốn xóa toàn bộ tiến trình đã lưu và chạy mới từ đầu?'
                    )
                  ) {
                    void sendAction('reset_checkpoint');
                  }
                }}
                className="rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-medium text-blue-900 hover:bg-blue-100 disabled:opacity-50"
              >
                Xóa tiến trình &amp; Chạy mới
              </button>
            </div>
          </div>
        )}

        {/* 4 Independent Source Cards */}
        <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
          {/* Card 1 */}
          <div
            className={`rounded-xl border p-3.5 transition ${
              enabledSources.WAREHOUSE_WEB
                ? 'border-[#0F172A] bg-[#FFFFFF]'
                : 'border-[#E2E8F0] bg-[#F8FAFC]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={enabledSources.WAREHOUSE_WEB}
                  onChange={(e) =>
                    setEnabledSources((p) => ({ ...p, WAREHOUSE_WEB: e.target.checked }))
                  }
                  className="mt-0.5 h-4 w-4 rounded border-slate-300"
                />
                <div>
                  <div className="text-xs font-semibold text-[#0F172A]">
                    {SOURCE_META.WAREHOUSE_WEB.title}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#64748B]">
                    {SOURCE_META.WAREHOUSE_WEB.desc}
                  </div>
                </div>
              </label>
              <span className="shrink-0 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                {SOURCE_META.WAREHOUSE_WEB.badge}
              </span>
            </div>

            <div className="mt-3 space-y-2 border-t border-[#E2E8F0] pt-2.5 text-xs text-slate-700">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={source1ScanWebsites}
                  onChange={(e) => setSource1ScanWebsites(e.target.checked)}
                />
                <span>Mở trang chủ &amp; /lien-he bắt SĐT khi thiếu số di động</span>
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={source1ScanDirectoryKeywords}
                  onChange={(e) => setSource1ScanDirectoryKeywords(e.target.checked)}
                />
                <span>Ưu tiên khớp từ khóa Đức Hòa, Mỹ Hạnh, Hậu Nghĩa, KCN...</span>
              </label>
              <div className="flex items-center gap-2">
                <span>Giới hạn DN quét mỗi đợt:</span>
                <input
                  type="number"
                  min={50}
                  max={2000}
                  value={source1MaxWebsites}
                  onChange={(e) => setSource1MaxWebsites(Number(e.target.value) || 400)}
                  className="w-24 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 text-xs"
                />
              </div>
              <SourceProgressBar prog={status?.progressBySource.WAREHOUSE_WEB} />
            </div>
          </div>

          {/* Card 2 */}
          <div
            className={`rounded-xl border p-3.5 transition ${
              enabledSources.GOOGLE_MAPS
                ? 'border-[#0F172A] bg-[#FFFFFF]'
                : 'border-[#E2E8F0] bg-[#F8FAFC]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={enabledSources.GOOGLE_MAPS}
                  onChange={(e) =>
                    setEnabledSources((p) => ({ ...p, GOOGLE_MAPS: e.target.checked }))
                  }
                  className="mt-0.5 h-4 w-4 rounded border-slate-300"
                />
                <div>
                  <div className="text-xs font-semibold text-[#0F172A]">
                    {SOURCE_META.GOOGLE_MAPS.title}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#64748B]">
                    {SOURCE_META.GOOGLE_MAPS.desc}
                  </div>
                </div>
              </label>
              <span className="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-blue-700">
                {SOURCE_META.GOOGLE_MAPS.badge}
              </span>
            </div>

            <div className="mt-3 space-y-2 border-t border-[#E2E8F0] pt-2.5 text-xs">
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-600">
                  <span>Khu vực ({mapsAreas.length}/{DEFAULT_AREAS.length})</span>
                  <button
                    type="button"
                    onClick={() =>
                      setMapsAreas((prev) =>
                        prev.length === DEFAULT_AREAS.length ? DEFAULT_AREAS.slice(0, 6) : [...DEFAULT_AREAS]
                      )
                    }
                    className="text-blue-700 hover:underline"
                  >
                    {mapsAreas.length === DEFAULT_AREAS.length ? 'Thu gọn' : 'Chọn tất cả'}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {DEFAULT_AREAS.map((a) => (
                    <button
                      key={a}
                      type="button"
                      onClick={() => toggleItem(mapsAreas, setMapsAreas, a)}
                      className={`rounded-full border px-2 py-0.5 text-[10px] transition ${
                        mapsAreas.includes(a)
                          ? 'border-[#0F172A] bg-[#0F172A] text-white'
                          : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-600'
                      }`}
                    >
                      {a}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-slate-600">
                  <span>Ngành nghề ({mapsCategories.length}/{DEFAULT_CATEGORIES.length})</span>
                  <button
                    type="button"
                    onClick={() =>
                      setMapsCategories((prev) =>
                        prev.length === DEFAULT_CATEGORIES.length
                          ? DEFAULT_CATEGORIES.slice(0, 6)
                          : [...DEFAULT_CATEGORIES]
                      )
                    }
                    className="text-blue-700 hover:underline"
                  >
                    {mapsCategories.length === DEFAULT_CATEGORIES.length ? 'Thu gọn' : 'Chọn tất cả'}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {DEFAULT_CATEGORIES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => toggleItem(mapsCategories, setMapsCategories, c)}
                      className={`rounded-full border px-2 py-0.5 text-[10px] transition ${
                        mapsCategories.includes(c)
                          ? 'border-blue-700 bg-blue-700 text-white'
                          : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-600'
                      }`}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                <span>Tổng truy vấn ma trận: <strong>{mapsQueryCount}</strong></span>
                <label className="flex items-center gap-1.5">
                  <span>Số lần cuộn:</span>
                  <input
                    type="number"
                    min={2}
                    max={15}
                    value={mapsMaxScrolls}
                    onChange={(e) => setMapsMaxScrolls(Number(e.target.value) || 5)}
                    className="w-16 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-xs"
                  />
                </label>
              </div>
              <SourceProgressBar prog={status?.progressBySource.GOOGLE_MAPS} />
            </div>
          </div>

          {/* Card 3 */}
          <div
            className={`rounded-xl border p-3.5 transition ${
              enabledSources.PUBLIC_MST
                ? 'border-[#0F172A] bg-[#FFFFFF]'
                : 'border-[#E2E8F0] bg-[#F8FAFC]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={enabledSources.PUBLIC_MST}
                  onChange={(e) =>
                    setEnabledSources((p) => ({ ...p, PUBLIC_MST: e.target.checked }))
                  }
                  className="mt-0.5 h-4 w-4 rounded border-slate-300"
                />
                <div>
                  <div className="text-xs font-semibold text-[#0F172A]">
                    {SOURCE_META.PUBLIC_MST.title}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#64748B]">
                    {SOURCE_META.PUBLIC_MST.desc}
                  </div>
                </div>
              </label>
              <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                {SOURCE_META.PUBLIC_MST.badge}
              </span>
            </div>

            <div className="mt-3 space-y-2 border-t border-[#E2E8F0] pt-2.5 text-xs">
              <textarea
                rows={3}
                value={mstUrlsText}
                onChange={(e) => setMstUrlsText(e.target.value)}
                placeholder="Dán URL danh mục DN / MST theo xã Đức Hòa (mỗi dòng 1 URL)..."
                className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2 text-xs outline-none focus:border-slate-400"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 text-slate-700">
                <label className="flex items-center gap-1.5">
                  <span>Số trang/URL:</span>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={mstMaxPages}
                    onChange={(e) => setMstMaxPages(Number(e.target.value) || 5)}
                    className="w-16 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-xs"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={mstOnlyRecentYears}
                    onChange={(e) => setMstOnlyRecentYears(e.target.checked)}
                  />
                  <span>Chỉ ưu tiên DN 2023–2026</span>
                </label>
              </div>
              <SourceProgressBar prog={status?.progressBySource.PUBLIC_MST} />
            </div>
          </div>

          {/* Card 4 */}
          <div
            className={`rounded-xl border p-3.5 transition ${
              enabledSources.RECRUITMENT_KCN
                ? 'border-[#0F172A] bg-[#FFFFFF]'
                : 'border-[#E2E8F0] bg-[#F8FAFC]'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={enabledSources.RECRUITMENT_KCN}
                  onChange={(e) =>
                    setEnabledSources((p) => ({ ...p, RECRUITMENT_KCN: e.target.checked }))
                  }
                  className="mt-0.5 h-4 w-4 rounded border-slate-300"
                />
                <div>
                  <div className="text-xs font-semibold text-[#0F172A]">
                    {SOURCE_META.RECRUITMENT_KCN.title}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#64748B]">
                    {SOURCE_META.RECRUITMENT_KCN.desc}
                  </div>
                </div>
              </label>
              <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                {SOURCE_META.RECRUITMENT_KCN.badge}
              </span>
            </div>

            <div className="mt-3 space-y-2 border-t border-[#E2E8F0] pt-2.5 text-xs">
              <textarea
                rows={3}
                value={recruitmentUrlsText}
                onChange={(e) => setRecruitmentUrlsText(e.target.value)}
                placeholder="Dán URL tìm việc làm / cho thuê kho xưởng KCN Tân Đức, Hải Sơn, Xuyên Á..."
                className="w-full rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2 text-xs outline-none focus:border-slate-400"
              />
              <div className="flex items-center gap-2 text-slate-700">
                <span>Số trang/URL:</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={recruitmentMaxPages}
                  onChange={(e) => setRecruitmentMaxPages(Number(e.target.value) || 3)}
                  className="w-16 rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-0.5 text-xs"
                />
              </div>
              <SourceProgressBar prog={status?.progressBySource.RECRUITMENT_KCN} />
            </div>
          </div>
        </div>

        {/* Live Logs */}
        <div className="mt-4 rounded-xl border border-[#E2E8F0] bg-[#0F172A] p-3 text-[11px] text-slate-200">
          <div className="mb-1.5 flex items-center justify-between text-slate-400">
            <span className="font-semibold">Nhật ký trực tiếp</span>
            <span>Thời gian chạy: {status?.elapsedSec ?? 0}s</span>
          </div>
          <div className="max-h-56 space-y-0.5 overflow-y-auto font-mono leading-relaxed">
            {status?.logs && status.logs.length > 0 ? (
              status.logs.map((line, idx) => (
                <div key={idx} className="whitespace-pre-wrap break-words">
                  {line}
                </div>
              ))
            ) : (
              <div className="text-slate-500">
                Chưa có nhật ký. Hãy bật nguồn mong muốn rồi bấm &quot;Bắt đầu cào&quot;.
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

function SourceProgressBar({
  prog,
}: {
  prog?: MobileHarvesterStatus['progressBySource'][MobileHarvesterSourceId];
}) {
  if (!prog) return null;
  const pct =
    prog.totalUnits > 0
      ? Math.min(100, Math.round((prog.completedUnits / prog.totalUnits) * 100))
      : 0;
  return (
    <div className="mt-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2">
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="truncate text-slate-600">{prog.currentLabel}</span>
        <span
          className={`shrink-0 rounded px-1.5 py-0.5 font-semibold ${
            STATE_BADGE[prog.state] || STATE_BADGE.IDLE
          }`}
        >
          {prog.state}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
        <div
          className="h-full rounded-full bg-emerald-600 transition-all"
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="mt-1 flex items-center justify-between text-[10px] text-slate-500">
        <span>
          Tiến độ: {prog.completedUnits}/{prog.totalUnits} ({pct}%)
        </span>
        <span>
          +{prog.leadsFound} SĐT (Tier 1: {prog.tier1Saved})
        </span>
      </div>
    </div>
  );
}
