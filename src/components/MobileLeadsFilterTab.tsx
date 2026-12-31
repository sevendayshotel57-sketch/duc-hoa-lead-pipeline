'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { UI_CONFIG } from '@/config/ui-config';
import type {
  MobileConfidenceTier,
  MobileFilterResponse,
  MobileLeadItem,
} from '@/types/tv247';
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  RefreshIcon,
} from '@/components/Icons';

interface MobileLeadsFilterTabProps {
  onNotify: (type: 'success' | 'error', message: string) => void;
}

const TARGET_TIER1 = 1000;

const TIER_BADGE: Record<
  MobileConfidenceTier,
  { label: string; className: string }
> = {
  TIER_1: {
    label: 'Tier 1 • Chuẩn Đức Hòa',
    className: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  },
  TIER_2: {
    label: 'Tier 2 • Tây Ninh MR',
    className: 'border-blue-200 bg-blue-50 text-blue-800',
  },
  TIER_3: {
    label: 'Tier 3 • Cần duyệt',
    className: 'border-amber-200 bg-amber-50 text-amber-800',
  },
};

export function MobileLeadsFilterTab({ onNotify }: MobileLeadsFilterTabProps) {
  const [tier, setTier] = useState<'ALL' | MobileConfidenceTier>('TIER_1');
  const [newCommune, setNewCommune] = useState('ALL');
  const [carrier, setCarrier] = useState('ALL');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [hideAgency, setHideAgency] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const [data, setData] = useState<MobileFilterResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [copyingAll, setCopyingAll] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearchQuery(searchInput.trim());
      setPage(1);
    }, 280);
    return () => clearTimeout(t);
  }, [searchInput]);

  const fetchLeads = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({
          tier,
          newCommune,
          carrier,
          q: searchQuery,
          hideAgency: String(hideAgency),
          page: String(page),
          pageSize: String(pageSize),
        });
        if (forceRefresh) qs.set('refresh', '1');
        const res = await fetch(`/api/mobile-leads?${qs.toString()}`, {
          cache: 'no-store',
        });
        const json = (await res.json()) as MobileFilterResponse & { error?: string };
        if (!res.ok) throw new Error(json.error || 'Không thể tải danh sách SĐT.');
        setData(json);
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'Lỗi tải dữ liệu SĐT.');
      } finally {
        setLoading(false);
      }
    },
    [tier, newCommune, carrier, searchQuery, hideAgency, page, pageSize, onNotify]
  );

  useEffect(() => {
    void fetchLeads(false);
  }, [fetchLeads]);

  const exportQuerySuffix = useMemo(() => {
    return new URLSearchParams({
      tier,
      newCommune,
      carrier,
      q: searchQuery,
      hideAgency: String(hideAgency),
    }).toString();
  }, [tier, newCommune, carrier, searchQuery, hideAgency]);

  const exportXlsxHref = `/api/mobile-leads/export?format=xlsx&${exportQuerySuffix}`;

  const handleCopyOne = async (phone: string) => {
    try {
      await navigator.clipboard.writeText(phone);
      setCopiedPhone(phone);
      setTimeout(() => {
        setCopiedPhone((prev) => (prev === phone ? null : prev));
      }, 1500);
    } catch {
      onNotify('error', 'Không thể sao chép vào clipboard.');
    }
  };

  const handleCopyAllFiltered = async () => {
    setCopyingAll(true);
    try {
      const res = await fetch(
        `/api/mobile-leads/export?format=copy&${exportQuerySuffix}`,
        { cache: 'no-store' }
      );
      const json = (await res.json()) as { count?: number; phones?: string[]; error?: string };
      if (!res.ok) throw new Error(json.error || 'Lỗi lấy danh sách SĐT.');
      const phones = json.phones || [];
      if (phones.length === 0) {
        onNotify('error', 'Không có SĐT nào khớp bộ lọc để sao chép.');
        return;
      }
      await navigator.clipboard.writeText(phones.join('\n'));
      onNotify(
        'success',
        `Đã sao chép ${phones.length.toLocaleString('vi-VN')} SĐT di động vào bộ nhớ tạm.`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Lỗi sao chép SĐT.');
    } finally {
      setCopyingAll(false);
    }
  };

  const summary = data?.summary;
  const items = data?.items ?? [];
  const pagination = data?.pagination ?? {
    page: 1,
    pageSize,
    totalFiltered: 0,
    totalPages: 1,
  };
  const tier1Pct = Math.min(
    100,
    Math.round(((summary?.tier1Count ?? 0) / TARGET_TIER1) * 100)
  );

  return (
    <div className="space-y-4">
      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-3.5">
          <div className="text-[11px] font-medium text-[#64748B]">
            Tổng SĐT di động toàn kho
          </div>
          <div className="mt-1 text-xl font-bold text-[#0F172A] sm:text-2xl">
            {(summary?.totalAllMobile ?? 0).toLocaleString('vi-VN')}
          </div>
          <div className="mt-1 text-[11px] text-[#64748B]">
            Từ {(summary?.totalCompaniesScanned ?? 0).toLocaleString('vi-VN')} DN
          </div>
        </div>

        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
          <div className="flex items-center justify-between gap-1 text-[11px] font-semibold text-emerald-800">
            <span>Tier 1 — Chuẩn Đức Hòa</span>
            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px]">
              {tier1Pct}% mục tiêu
            </span>
          </div>
          <div className="mt-1 text-xl font-bold text-emerald-900 sm:text-2xl">
            {(summary?.tier1Count ?? 0).toLocaleString('vi-VN')}{' '}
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
            Tier 2 — Tây Ninh mở rộng
          </div>
          <div className="mt-1 text-xl font-bold text-blue-700 sm:text-2xl">
            {(summary?.tier2Count ?? 0).toLocaleString('vi-VN')}
          </div>
          <div className="mt-1 text-[11px] text-[#64748B]">
            Cần duyệt (Tier 3): {(summary?.tier3Count ?? 0).toLocaleString('vi-VN')}
          </div>
        </div>

        <div className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-3.5">
          <div className="text-[11px] font-medium text-[#64748B]">
            Số bị loại (Trùng / MST / Cò DV)
          </div>
          <div className="mt-1 text-xl font-bold text-rose-700 sm:text-2xl">
            {(summary?.excludedTotalCount ?? 0).toLocaleString('vi-VN')}
          </div>
          <div className="mt-1 text-[11px] text-[#64748B]">
            Trùng: {(summary?.excludedDuplicateCount ?? 0).toLocaleString('vi-VN')} • MST:{' '}
            {(summary?.excludedMstCount ?? 0).toLocaleString('vi-VN')} • Cò:{' '}
            {(summary?.excludedAgencyCount ?? 0).toLocaleString('vi-VN')}
          </div>
        </div>
      </div>

      {/* Main Card: Filters + Actions + Table */}
      <section className="rounded-xl border border-[#E2E8F0] bg-[#FFFFFF] p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A] sm:text-base">
              {UI_CONFIG.tabs.mobileLeads}{' '}
              <span className="font-normal text-[#64748B]">
                ({pagination.totalFiltered.toLocaleString('vi-VN')} số)
              </span>
            </h2>
            <p className="mt-0.5 text-xs text-[#64748B]">
              Lọc kép địa giới Đức Hòa trước & sau sáp nhập 01/07/2025, chống dính MST & số cò dịch vụ.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void fetchLeads(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshIcon className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Làm mới</span>
            </button>

            <button
              type="button"
              disabled={copyingAll || pagination.totalFiltered === 0}
              onClick={() => void handleCopyAllFiltered()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
            >
              <CopyIcon className="h-3.5 w-3.5" />
              <span>{copyingAll ? 'Đang sao chép...' : 'Sao chép danh sách SĐT'}</span>
            </button>

            <a
              href={exportXlsxHref}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#0F172A] px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800"
            >
              <DownloadIcon className="h-3.5 w-3.5" />
              <span>Xuất Excel (.xlsx)</span>
            </a>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <select
            value={tier}
            onChange={(e) => {
              setTier(e.target.value as 'ALL' | MobileConfidenceTier);
              setPage(1);
            }}
            className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-xs text-[#0F172A] outline-none focus:border-slate-400"
          >
            <option value="TIER_1">Tier 1 - Chuẩn Đức Hòa</option>
            <option value="TIER_2">Tier 2 - Tây Ninh mở rộng</option>
            <option value="TIER_3">Tier 3 - Cần duyệt</option>
            <option value="ALL">Tất cả 3 tầng</option>
          </select>

          <select
            value={newCommune}
            onChange={(e) => {
              setNewCommune(e.target.value);
              setPage(1);
            }}
            className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-xs text-[#0F172A] outline-none focus:border-slate-400"
          >
            <option value="ALL">Tất cả Xã mới (2025)</option>
            {(data?.filterOptions.communes ?? []).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <select
            value={carrier}
            onChange={(e) => {
              setCarrier(e.target.value);
              setPage(1);
            }}
            className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-xs text-[#0F172A] outline-none focus:border-slate-400"
          >
            <option value="ALL">Tất cả Nhà mạng</option>
            {(data?.filterOptions.carriers ?? []).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Tìm SĐT / tên công ty / KCN..."
            className="min-h-[38px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 text-xs text-[#0F172A] placeholder:text-slate-400 outline-none focus:border-slate-400"
          />
        </div>

        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569]">
          <label className="inline-flex cursor-pointer items-center gap-2 select-none">
            <input
              type="checkbox"
              checked={hideAgency}
              onChange={(e) => {
                setHideAgency(e.target.checked);
                setPage(1);
              }}
              className="h-4 w-4 rounded border-slate-300 text-[#0F172A]"
            />
            <span>Ẩn SĐT trùng &gt;= 3 công ty (mặc định BẬT)</span>
          </label>

          {summary && summary.communeBreakdown.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {summary.communeBreakdown.slice(0, 7).map((c) => (
                <button
                  key={c.name}
                  type="button"
                  onClick={() => {
                    setTier('TIER_1');
                    setNewCommune((prev) => (prev === c.name ? 'ALL' : c.name));
                    setPage(1);
                  }}
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
                    newCommune === c.name
                      ? 'border-[#0F172A] bg-[#0F172A] text-white'
                      : 'border-[#E2E8F0] bg-[#F8FAFC] text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {c.name.replace(/^Xã /, '')}: {c.count}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Table */}
        <div className="mt-3 overflow-x-auto rounded-lg border border-[#E2E8F0]">
          <table className="min-w-full divide-y divide-[#E2E8F0] text-left text-xs">
            <thead className="bg-[#F8FAFC] text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5">SĐT Di Động</th>
                <th className="whitespace-nowrap px-3 py-2.5">Nhà mạng</th>
                <th className="min-w-[200px] px-3 py-2.5">Tên Doanh Nghiệp</th>
                <th className="whitespace-nowrap px-3 py-2.5">Xã mới (2025)</th>
                <th className="min-w-[220px] px-3 py-2.5">Địa chỉ gốc</th>
                <th className="whitespace-nowrap px-3 py-2.5">KCN</th>
                <th className="min-w-[160px] px-3 py-2.5">Email liên kết</th>
                <th className="whitespace-nowrap px-3 py-2.5">Tầng</th>
                <th className="whitespace-nowrap px-3 py-2.5">Nguồn</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] bg-[#FFFFFF]">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                    Đang trích xuất &amp; chuẩn hóa SĐT di động từ database...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-500">
                    Không có SĐT di động nào khớp bộ lọc hiện tại.
                  </td>
                </tr>
              ) : (
                items.map((item: MobileLeadItem) => {
                  const badge = TIER_BADGE[item.confidenceTier];
                  return (
                    <tr key={item.phone} className="hover:bg-slate-50/70">
                      <td className="whitespace-nowrap px-3 py-2.5 align-top">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-semibold text-[#0F172A]">
                            {item.phone}
                          </span>
                          <button
                            type="button"
                            title="Sao chép SĐT"
                            onClick={() => void handleCopyOne(item.phone)}
                            className="rounded border border-[#E2E8F0] p-1 text-slate-500 hover:bg-slate-100 hover:text-[#0F172A]"
                          >
                            {copiedPhone === item.phone ? (
                              <CheckIcon className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <CopyIcon className="h-3 w-3" />
                            )}
                          </button>
                          <a
                            href={`https://zalo.me/${item.phone}`}
                            target="_blank"
                            rel="noreferrer"
                            title="Mở Zalo"
                            className="inline-flex items-center gap-0.5 rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 hover:bg-sky-100"
                          >
                            Zalo
                            <ExternalLinkIcon className="h-2.5 w-2.5" />
                          </a>
                        </div>
                        {item.companyCount > 1 && (
                          <div
                            className={`mt-0.5 text-[10px] ${
                              item.isAgencySuspect
                                ? 'font-semibold text-rose-600'
                                : 'text-slate-500'
                            }`}
                          >
                            Dùng chung: {item.companyCount} DN
                            {item.isAgencySuspect ? ' (Nghi cò DV)' : ''}
                          </div>
                        )}
                      </td>

                      <td className="whitespace-nowrap px-3 py-2.5 align-top text-slate-700">
                        {item.carrier}
                      </td>

                      <td className="px-3 py-2.5 align-top font-medium text-[#0F172A]">
                        {item.companyName}
                      </td>

                      <td className="whitespace-nowrap px-3 py-2.5 align-top text-slate-700">
                        {item.newCommune}
                      </td>

                      <td className="px-3 py-2.5 align-top text-slate-600">
                        {item.address || '—'}
                      </td>

                      <td className="whitespace-nowrap px-3 py-2.5 align-top">
                        {item.kcn ? (
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                            {item.kcn}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      <td className="px-3 py-2.5 align-top">
                        {item.linkedEmails.length > 0 ? (
                          <div className="space-y-0.5">
                            {item.linkedEmails.slice(0, 2).map((em) => (
                              <div key={em} className="truncate font-mono text-[11px] text-slate-700">
                                {em}
                              </div>
                            ))}
                            {item.linkedEmails.length > 2 && (
                              <div className="text-[10px] text-slate-400">
                                +{item.linkedEmails.length - 2} email khác
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      <td className="whitespace-nowrap px-3 py-2.5 align-top">
                        <span
                          title={item.tierReason}
                          className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </td>

                      <td className="whitespace-nowrap px-3 py-2.5 align-top text-[11px] text-slate-600">
                        {item.sources
                          .map((s) => UI_CONFIG.companies.sourceDirectoryLabels[s] || s)
                          .join(', ') || '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="mt-3 flex flex-col gap-2 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <span>
              Hiển thị {items.length} / {pagination.totalFiltered.toLocaleString('vi-VN')} kết quả
            </span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 text-xs"
            >
              <option value={25}>25 / trang</option>
              <option value={50}>50 / trang</option>
              <option value={100}>100 / trang</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={pagination.page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40"
            >
              Trước
            </button>
            <span className="font-medium text-[#0F172A]">
              Trang {pagination.page} / {pagination.totalPages}
            </span>
            <button
              type="button"
              disabled={pagination.page >= pagination.totalPages || loading}
              onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
              className="rounded-lg border border-[#E2E8F0] bg-[#FFFFFF] px-3 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40"
            >
              Sau
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
