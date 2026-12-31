import * as cheerio from 'cheerio';
import { fastFetchHtml, sleep } from '@/lib/async-queue';
import {
  extractMobilesWithContext,
  ingestRawMobileLead,
} from '@/services/duc-hoa-mobile-pipeline.service';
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

export async function runSource4RecruitmentKcn(
  config: MobileHarvesterConfig,
  ctx: HarvesterAdapterContext
): Promise<void> {
  const urls = (config.recruitmentUrls || [])
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\//i.test(u));

  if (urls.length === 0) {
    ctx.log(
      '[Nguồn 4 - Tuyển dụng & Kho xưởng KCN] Chưa có URL nào được nhập. Bỏ qua nguồn này.'
    );
    ctx.onProgress({ totalUnits: 0, completedUnits: 0, currentLabel: 'Chưa cấu hình URL' });
    return;
  }

  const maxPages = Math.max(1, Math.min(20, config.recruitmentMaxPagesPerUrl || 3));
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
    currentLabel: `Đang chuẩn bị quét ${pages.length} trang tuyển dụng/kho xưởng KCN...`,
  });
  ctx.log(
    `[Nguồn 4 - HR/Kho xưởng KCN] Bắt đầu quét ${urls.length} URL × tối đa ${maxPages} trang.`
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
      currentLabel: `HR KCN trang ${page.pageNum}: ${page.url.slice(0, 55)}`,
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
        const $ = cheerio.load(res.body);
        const cards = $(
          'article, .job-item, .posting-item, .card, .list-item, .listing-item, li'
        );

        let cardSaved = 0;
        const cardTasks: Array<{ title: string; text: string; phones: string[] }> = [];

        cards.each((_i, el) => {
          const innerHtml = $(el).html() || '';
          const text = $(el).text().replace(/\s+/g, ' ').trim();
          if (text.length < 30 || text.length > 2200) return;

          const phones = extractMobilesWithContext(innerHtml);
          if (phones.length === 0) return;

          const title =
            $(el).find('h2, h3, h4, strong, a').first().text().replace(/\s+/g, ' ').trim() ||
            text.slice(0, 80);

          cardTasks.push({ title, text, phones });
        });

        // Fallback: if no cards found, scan whole page context once
        if (cardTasks.length === 0) {
          const pagePhones = extractMobilesWithContext(res.body);
          if (pagePhones.length > 0) {
            cardTasks.push({
              title: $('title').text().trim() || page.url,
              text: $('body').text().replace(/\s+/g, ' ').trim().slice(0, 400),
              phones: pagePhones,
            });
          }
        }

        for (const task of cardTasks) {
          const ing = await ingestRawMobileLead({
            source: 'RECRUITMENT_KCN',
            companyName: task.title.slice(0, 120),
            rawPhones: task.phones,
            address: task.text.slice(0, 260),
            websiteUrl: page.url,
            category: 'Tuyển dụng / Kho xưởng KCN',
            audienceTag: 'HR / Hành chính KCN',
            knownCommuneFallback: 'Xã Đức Hòa',
          });
          if (ing.saved > 0) {
            cardSaved += ing.saved;
            ctx.onProgress({
              leadsFoundDelta: ing.saved,
              tier1SavedDelta: ing.tier1Saved,
            });
          }
        }

        ctx.log(`[Nguồn 4] Trang ${page.pageNum}: thu thập được +${cardSaved} SĐT HR/Kho xưởng.`);
      } else {
        ctx.log(`[Nguồn 4 - Cảnh báo] HTTP ${res.status} tại ${page.url}`);
      }
    } catch (err) {
      ctx.log(
        `[Nguồn 4 - Lỗi] ${page.url}: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    await ctx.markUnitDone(page.key);
    completed += 1;
    ctx.onProgress({ completedUnits: completed });

    await sleep(1500 + Math.floor(Math.random() * 1200));
  }

  ctx.log(`[Nguồn 4 - HR/Kho xưởng KCN] Hoàn tất ${completed}/${pages.length} trang.`);
}
