import * as cheerio from 'cheerio';
import { prisma } from '@/lib/prisma';
import { fastFetchHtml, sleep } from '@/lib/async-queue';
import { classifyDucHoaAddress, extractValidMobiles } from '@/services/mobile-filter.service';
import {
  DUC_HOA_DIRECTORY_KEYWORDS,
  extractMobilesWithContext,
  ingestRawMobileLead,
} from '@/services/duc-hoa-mobile-pipeline.service';
import type { MobileHarvesterConfig } from '@/types/tv247';

export interface HarvesterAdapterContext {
  shouldStop: () => boolean;
  waitIfPaused: () => Promise<boolean>; // returns false if stopped while paused
  setWaitingCaptcha?: (waiting: boolean, message?: string) => void;
  log: (msg: string) => void;
  onProgress: (patch: {
    totalUnits?: number;
    completedUnits?: number;
    leadsFoundDelta?: number;
    tier1SavedDelta?: number;
    currentLabel?: string;
  }) => void;
  markUnitDone: (unitKey: string) => Promise<void>;
  doneKeys: Set<string>;
}

function findContactSubpageUrl(html: string, baseUrl: string): string | null {
  try {
    const $ = cheerio.load(html);
    let best: string | null = null;
    $('a[href]').each((_i, el) => {
      if (best) return;
      const href = ($(el).attr('href') || '').trim();
      const text = ($(el).text() || '').toLowerCase();
      if (!href || /^(?:mailto:|tel:|javascript:|#)/i.test(href)) return;
      const lowerHref = href.toLowerCase();
      if (
        lowerHref.includes('lien-he') ||
        lowerHref.includes('contact') ||
        text.includes('liên hệ') ||
        text.includes('contact')
      ) {
        try {
          best = new URL(href, baseUrl).toString();
        } catch {
          // ignore invalid url
        }
      }
    });
    return best;
  } catch {
    return null;
  }
}

export async function runSource1WarehouseAndWeb(
  config: MobileHarvesterConfig,
  ctx: HarvesterAdapterContext
): Promise<void> {
  ctx.log('[Nguồn 1] Đang nạp danh sách doanh nghiệp Long An / Tây Ninh / Đức Hòa từ kho DB...');

  const allSites = await prisma.businessSite.findMany({
    where: {
      OR: [
        { address: { contains: 'Long An' } },
        { address: { contains: 'long an' } },
        { address: { contains: 'Tây Ninh' } },
        { address: { contains: 'Tay Ninh' } },
        { address: { contains: 'Đức Hòa' } },
        { address: { contains: 'Duc Hoa' } },
        { regionName: { contains: 'Long An' } },
        { regionName: { contains: 'Tây Ninh' } },
        { regionName: { contains: 'Đức Hòa' } },
      ],
    },
    select: {
      id: true,
      companyName: true,
      address: true,
      phone: true,
      websiteUrl: true,
      regionName: true,
      categoryName: true,
      sourceDirectory: true,
    },
  });

  // Prioritize Đức Hòa addresses first, then Long An / Tây Ninh
  const targetSites = allSites
    .map((s) => ({
      site: s,
      cls: classifyDucHoaAddress(s.address),
    }))
    .filter(({ site, cls }) => {
      if (cls.baseTier === 'TIER_1' || cls.baseTier === 'TIER_3') return true;
      if (cls.baseTier === 'TIER_2' && config.source1ScanWebsites && site.websiteUrl) return true;
      if (config.source1ScanDirectoryKeywords) {
        const hay = `${site.address || ''} ${site.companyName || ''}`.toLowerCase();
        return DUC_HOA_DIRECTORY_KEYWORDS.some((kw) => hay.includes(kw.toLowerCase()));
      }
      return false;
    })
    .sort((a, b) => {
      const rank = (t: string) => (t === 'TIER_1' ? 3 : t === 'TIER_3' ? 2 : 1);
      return rank(b.cls.baseTier) - rank(a.cls.baseTier);
    });

  const maxLimit = Math.max(50, Math.min(2000, config.source1MaxWebsites || 400));
  const queue = targetSites.slice(0, maxLimit);
  ctx.onProgress({
    totalUnits: queue.length,
    completedUnits: 0,
    currentLabel: `Đã lọc ${queue.length} DN Đức Hòa / Tây Ninh để vét sâu`,
  });

  ctx.log(
    `[Nguồn 1] Tìm thấy ${targetSites.length} DN tiềm năng (sẽ xử lý ${queue.length} DN ưu tiên Tier 1 trước).`
  );

  let completed = 0;
  let webCrawled = 0;

  for (const { site, cls } of queue) {
    if (ctx.shouldStop()) break;
    if (!(await ctx.waitIfPaused())) break;

    if (ctx.doneKeys.has(site.id)) {
      completed += 1;
      ctx.onProgress({ completedUnits: completed });
      continue;
    }

    ctx.onProgress({
      completedUnits: completed,
      currentLabel: site.companyName.slice(0, 60),
    });

    const phonesToIngest = new Set<string>();
    const existingExt = extractValidMobiles(site.phone);
    for (const p of existingExt.mobiles) phonesToIngest.add(p);

    // If missing mobile phone and website exists, fetch homepage + /lien-he
    if (
      config.source1ScanWebsites &&
      site.websiteUrl &&
      phonesToIngest.size === 0 &&
      /^https?:\/\//i.test(site.websiteUrl)
    ) {
      webCrawled += 1;
      try {
        const homeRes = await fastFetchHtml(site.websiteUrl, {
          dnsTimeoutMs: 2500,
          connectTimeoutMs: 4000,
          headerTimeoutMs: 4000,
          bodyTimeoutMs: 4000,
          totalTimeoutMs: 9000,
          maxBytes: 220 * 1024,
          allowInsecureTls: true,
        });

        if (homeRes.ok && homeRes.body) {
          for (const p of extractMobilesWithContext(homeRes.body)) phonesToIngest.add(p);

          if (phonesToIngest.size === 0) {
            const contactUrl = findContactSubpageUrl(
              homeRes.body,
              homeRes.finalUrl || site.websiteUrl
            );
            if (contactUrl && contactUrl !== homeRes.finalUrl) {
              const contactRes = await fastFetchHtml(contactUrl, {
                dnsTimeoutMs: 2500,
                connectTimeoutMs: 4000,
                headerTimeoutMs: 4000,
                bodyTimeoutMs: 4000,
                totalTimeoutMs: 9000,
                maxBytes: 220 * 1024,
                allowInsecureTls: true,
              });
              if (contactRes.ok && contactRes.body) {
                for (const p of extractMobilesWithContext(contactRes.body)) {
                  phonesToIngest.add(p);
                }
              }
            }
          }
        }
      } catch {
        // Skip unreachable website cleanly
      }
      await sleep(120);
    }

    if (phonesToIngest.size > 0) {
      const res = await ingestRawMobileLead({
        source: 'WAREHOUSE_WEB',
        companyName: site.companyName,
        rawPhones: Array.from(phonesToIngest),
        address: site.address,
        websiteUrl: site.websiteUrl,
        category: site.categoryName,
        knownCommuneFallback: cls.baseTier === 'TIER_1' ? cls.newCommune : null,
      });
      if (res.saved > 0) {
        ctx.onProgress({
          leadsFoundDelta: res.saved,
          tier1SavedDelta: res.tier1Saved,
        });
        ctx.log(
          `[Nguồn 1] +${res.saved} SĐT (${Array.from(phonesToIngest).join(', ')}) — ${site.companyName}`
        );
      }
    }

    await ctx.markUnitDone(site.id);
    completed += 1;
    ctx.onProgress({ completedUnits: completed });
  }

  ctx.log(
    `[Nguồn 1] Hoàn tất vòng quét: đã xử lý ${completed}/${queue.length} DN (mở HTTP cào web: ${webCrawled}).`
  );
}
