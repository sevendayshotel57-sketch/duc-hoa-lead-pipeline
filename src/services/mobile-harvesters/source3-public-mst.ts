import * as cheerio from 'cheerio';
import { fastFetchHtml, sleep } from '@/lib/async-queue';
import { extractValidMobiles } from '@/services/mobile-filter.service';
import { ingestRawMobileLead } from '@/services/duc-hoa-mobile-pipeline.service';
import type { MobileHarvesterConfig } from '@/types/tv247';
import type { HarvesterAdapterContext } from '@/services/mobile-harvesters/source1-warehouse-web';

function buildPageUrl(baseUrl: string, pageNum: number): string {
  if (pageNum <= 1) return baseUrl;
  try {
    const u = new URL(baseUrl);
    u.searchParams.set('page', String(pageNum));
    return u.toString();
  } catch {
    return baseUrl;
  }
}

function isRecentFoundingYear(foundingText: string | null | undefined): boolean {
  if (!foundingText) return false;
  return /\b(2023|2024|2025|2026)\b/.test(foundingText);
}

/**
 * Generic safe parser for public Vietnamese business directory / MST listing pages.
 * Extracts company name, tax code (MST), address, phone, founding date.
 * Always passes `taxCode` into `ingestRawMobileLead` to prevent MST collisions.
 */
function parsePublicMstListingHtml(html: string) {
  const $ = cheerio.load(html);
  const items: Array<{
    companyName: string;
    taxCode: string | null;
    address: string | null;
    phone: string | null;
    foundingDate: string | null;
  }> = [];

  const containers = $(
    'article, .tax-listing > div, .company-item, .list-group-item, .item, tr'
  );

  containers.each((_i, el) => {
    const text = $(el).text().replace(/\s+/g, ' ').trim();
    if (text.length < 20 || text.length > 1800) return;

    const mstMatch = text.match(
      /(?:mã số thuế|ma so thue|mst)\s*[:\-]?\s*(\d{10}(?:-\d{3})?)/i
    );
    const addrMatch = text.match(
      /(?:địa chỉ|dia chi)\s*[:\-]?\s*([^;\n|]{10,180})/i
    );
    const phoneMatch = text.match(
      /(?:điện thoại|dien thoai|sđt|sdt|hotline|tel|mobile)\s*[:\-]?\s*([+]?[\d\s.\-()\/]{8,28})/i
    );
    const dateMatch = text.match(
      /(?:ngày hoạt động|ngay hoat dong|ngày cấp|ngay cap|thành lập)\s*[:\-]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{4}|\d{4}-\d{2}-\d{2})/i
    );

    const heading =
      $(el).find('h2, h3, h4, strong, a').first().text().replace(/\s+/g, ' ').trim() ||
      '';

    if (!heading && !mstMatch) return;
    if (!phoneMatch && !extractValidMobiles(text, mstMatch?.[1]).mobiles.length) return;

    items.push({
      companyName: heading || `DN MST ${mstMatch?.[1] || ''}`,
      taxCode: mstMatch ? mstMatch[1] : null,
      address: addrMatch ? addrMatch[1].trim() : text.slice(0, 220),
      phone: phoneMatch ? phoneMatch[1].trim() : text,
      foundingDate: dateMatch ? dateMatch[1] : null,
    });
  });

  return items;
}

export async function runSource3PublicMst(
  config: MobileHarvesterConfig,
  ctx: HarvesterAdapterContext
): Promise<void> {
  const urls = (config.mstUrls || [])
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\//i.test(u));

  if (urls.length === 0) {
    ctx.log(
      '[Nguồn 3 - MST công khai] Chưa có URL chuyên mục MST/danh bạ nào được nhập. Bỏ qua nguồn này.'
    );
    ctx.onProgress({ totalUnits: 0, completedUnits: 0, currentLabel: 'Chưa cấu hình URL' });
    return;
  }

  const maxPages = Math.max(1, Math.min(30, config.mstMaxPagesPerUrl || 5));
  const pages: Array<{ key: string; url: string; pageNum: number }> = [];
  for (const base of urls) {
    for (let p = 1; p <= maxPages; p++) {
      const fullUrl = buildPageUrl(base, p);
      pages.push({ key: fullUrl, url: fullUrl, pageNum: p });
    }
  }

  ctx.onProgress({
    totalUnits: pages.length,
    completedUnits: 0,
    currentLabel: `Đang chuẩn bị quét ${pages.length} trang MST công khai...`,
  });
  ctx.log(
    `[Nguồn 3 - MST] Bắt đầu quét ${urls.length} URL × tối đa ${maxPages} trang (giãn nhịp 1.5–3s/trang).`
  );

  let completed = 0;

  for (const page of pages) {
    if (ctx.shouldStop()) break;
    if (!(await ctx.waitIfPaused())) break;

    if (ctx.doneKeys.has(page.key)) {
      completed += 1;
      ctx.onProgress({ completedUnits: completed });
      continue;
    }

    ctx.onProgress({
      completedUnits: completed,
      currentLabel: `MST trang ${page.pageNum}: ${page.url.slice(0, 55)}`,
    });

    try {
      const res = await fastFetchHtml(page.url, {
        dnsTimeoutMs: 3000,
        connectTimeoutMs: 5000,
        headerTimeoutMs: 6000,
        bodyTimeoutMs: 6000,
        totalTimeoutMs: 12000,
        maxBytes: 450 * 1024,
        allowInsecureTls: true,
      });

      if (res.ok && res.body) {
        const parsed = parsePublicMstListingHtml(res.body);
        ctx.log(`[Nguồn 3] Trang ${page.pageNum}: tách được ${parsed.length} mục DN có SĐT.`);

        for (const item of parsed) {
          if (config.mstOnlyRecentYears && item.foundingDate && !isRecentFoundingYear(item.foundingDate)) {
            continue;
          }
          const ing = await ingestRawMobileLead({
            source: 'PUBLIC_MST',
            companyName: item.companyName,
            rawPhones: item.phone || '',
            taxCode: item.taxCode,
            foundingDate: item.foundingDate,
            address: item.address,
            category: 'MST công khai',
          });
          if (ing.saved > 0) {
            ctx.onProgress({
              leadsFoundDelta: ing.saved,
              tier1SavedDelta: ing.tier1Saved,
            });
          }
        }
      } else {
        ctx.log(`[Nguồn 3 - Cảnh báo] HTTP ${res.status} tại ${page.url}`);
      }
    } catch (err) {
      ctx.log(
        `[Nguồn 3 - Lỗi] ${page.url}: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    await ctx.markUnitDone(page.key);
    completed += 1;
    ctx.onProgress({ completedUnits: completed });

    // Safe anti-block delay: 1.5 - 3.0 seconds per page
    await sleep(1500 + Math.floor(Math.random() * 1500));
  }

  ctx.log(`[Nguồn 3 - MST] Hoàn tất ${completed}/${pages.length} trang.`);
}
