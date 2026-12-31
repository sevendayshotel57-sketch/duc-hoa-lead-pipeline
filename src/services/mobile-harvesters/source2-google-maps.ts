import type { Page } from 'puppeteer-core';
import { sleep } from '@/lib/async-queue';
import { launchOrConnectTempChrome } from '@/lib/chrome-temp-9222';
import {
  DUC_HOA_DEFAULT_MAPS_AREAS,
  DUC_HOA_DEFAULT_MAPS_CATEGORIES,
  ingestRawMobileLead,
  isInsideDucHoaBoundingBox,
} from '@/services/duc-hoa-mobile-pipeline.service';
import type { MobileHarvesterConfig } from '@/types/tv247';
import type { HarvesterAdapterContext } from '@/services/mobile-harvesters/source1-warehouse-web';

const CAPTCHA_WAIT_MESSAGE =
  'Phát hiện CAPTCHA trên Chrome 9222 — hãy giải thủ công, hệ thống đang tạm chờ...';
const CAPTCHA_POLL_INTERVAL_MS = 2000;
const CAPTCHA_MAX_WAIT_MS = 5 * 60 * 1000; // 5 minutes

function parseCoordsFromMapsUrl(url: string): { lat: number | null; lng: number | null } {
  const m1 = url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
  if (m1) return { lat: Number(m1[1]), lng: Number(m1[2]) };
  const m2 = url.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (m2) return { lat: Number(m2[1]), lng: Number(m2[2]) };
  return { lat: null, lng: null };
}

/**
 * Checks if the current Chrome page is showing Google's CAPTCHA / sorry challenge.
 * Safe to call repeatedly — NEVER reloads, navigates, or closes the tab.
 */
export async function isGoogleCaptchaPage(page: Page): Promise<boolean> {
  try {
    const url = page.url() || '';
    if (url.includes('/sorry/')) return true;
    const hasCaptchaDom = await page.evaluate(() => {
      return Boolean(
        document.querySelector('iframe[src*="recaptcha"], #captcha-form')
      );
    });
    return hasCaptchaDom;
  } catch {
    return false;
  }
}

/**
 * Pauses the crawler while keeping the exact current tab open (no reload, no goto, no close).
 * Polls every 2 seconds for up to 5 minutes until the user solves the CAPTCHA manually.
 * Returns true if resolved, false if stopped by user or timed out.
 */
async function waitForCaptchaResolution(
  page: Page,
  ctx: HarvesterAdapterContext
): Promise<'RESOLVED' | 'TIMEOUT' | 'STOPPED'> {
  ctx.setWaitingCaptcha?.(true, CAPTCHA_WAIT_MESSAGE);
  ctx.log(`[Nguồn 2 - CAPTCHA] ${CAPTCHA_WAIT_MESSAGE} (tối đa 5 phút)`);

  const maxChecks = Math.ceil(CAPTCHA_MAX_WAIT_MS / CAPTCHA_POLL_INTERVAL_MS);
  for (let i = 0; i < maxChecks; i++) {
    if (ctx.shouldStop()) {
      ctx.setWaitingCaptcha?.(false);
      return 'STOPPED';
    }
    await sleep(CAPTCHA_POLL_INTERVAL_MS);
    if (ctx.shouldStop()) {
      ctx.setWaitingCaptcha?.(false);
      return 'STOPPED';
    }
    const stillCaptcha = await isGoogleCaptchaPage(page);
    if (!stillCaptcha) {
      ctx.setWaitingCaptcha?.(false);
      ctx.log(
        '[Nguồn 2 - CAPTCHA] CAPTCHA đã được giải xong! Đang tiếp tục cào đúng từ khóa đang dở...'
      );
      await sleep(2000);
      return 'RESOLVED';
    }
  }

  ctx.setWaitingCaptcha?.(false);
  ctx.log(
    '[Nguồn 2 - CAPTCHA] Đã quá 5 phút chờ giải CAPTCHA. Tạm dừng tại đúng từ khóa hiện tại (không chuyển trang, không đóng tab).'
  );
  return 'TIMEOUT';
}

export async function runSource2GoogleMaps(
  config: MobileHarvesterConfig,
  ctx: HarvesterAdapterContext
): Promise<void> {
  const areas =
    config.mapsAreas && config.mapsAreas.length > 0
      ? config.mapsAreas
      : DUC_HOA_DEFAULT_MAPS_AREAS;
  const categories =
    config.mapsCategories && config.mapsCategories.length > 0
      ? config.mapsCategories
      : DUC_HOA_DEFAULT_MAPS_CATEGORIES;

  const queries: Array<{ key: string; query: string; area: string; category: string }> = [];
  for (const area of areas) {
    for (const cat of categories) {
      const query = `${cat} ${area}`;
      queries.push({ key: query, query, area, category: cat });
    }
  }

  ctx.onProgress({
    totalUnits: queries.length,
    completedUnits: 0,
    currentLabel: `Đang mở/kết nối Chrome cổng 9222 cho ${queries.length} truy vấn Maps...`,
  });
  ctx.log(
    `[Nguồn 2 - Google Maps] Khởi chạy ma trận ${areas.length} khu vực × ${categories.length} ngành = ${queries.length} truy vấn (1 tab duy nhất, profile cố định giữ cookie).`
  );

  // Strictly use a single tab on Chrome 9222 (persistent userDataDir keeps solved CAPTCHA cookies)
  let page: Page;
  try {
    const conn = await launchOrConnectTempChrome('google.com');
    page = conn.page;
  } catch (err) {
    ctx.log(
      `[Nguồn 2 - LỖI] Không kết nối được Chrome 9222: ${err instanceof Error ? err.message : String(err)}`
    );
    return;
  }

  const maxScrolls = Math.max(2, Math.min(15, config.mapsMaxScrollsPerQuery || 5));
  let completed = 0;
  let abortedByCaptchaTimeout = false;

  for (let qi = 0; qi < queries.length; qi++) {
    const item = queries[qi];
    if (ctx.shouldStop() || abortedByCaptchaTimeout) break;
    if (!(await ctx.waitIfPaused())) break;

    if (ctx.doneKeys.has(item.key)) {
      completed += 1;
      ctx.onProgress({ completedUnits: completed });
      continue;
    }

    ctx.onProgress({
      completedUnits: completed,
      currentLabel: `Maps: "${item.query}"`,
    });

    try {
      const searchUrl = `https://www.google.com/maps/search/${encodeURIComponent(item.query)}?hl=vi`;

      // If the tab is currently stuck on CAPTCHA before navigating, wait first (never navigate away)
      if (await isGoogleCaptchaPage(page)) {
        const res = await waitForCaptchaResolution(page, ctx);
        if (res !== 'RESOLVED') {
          abortedByCaptchaTimeout = true;
          break;
        }
      }

      await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
      await sleep(1800);

      // Check CAPTCHA immediately after page.goto() and BEFORE waiting for feed selector
      if (await isGoogleCaptchaPage(page)) {
        const res = await waitForCaptchaResolution(page, ctx);
        if (res !== 'RESOLVED') {
          abortedByCaptchaTimeout = true;
          break;
        }
      }

      // Auto-scroll the results feed panel (1-2s random delay per scroll)
      for (let s = 0; s < maxScrolls; s++) {
        if (ctx.shouldStop()) break;
        if (!(await ctx.waitIfPaused())) break;
        if (await isGoogleCaptchaPage(page)) {
          const res = await waitForCaptchaResolution(page, ctx);
          if (res !== 'RESOLVED') {
            abortedByCaptchaTimeout = true;
            break;
          }
        }
        const scrolled = await page.evaluate(() => {
          const feed = document.querySelector('div[role="feed"]');
          if (!feed) return false;
          feed.scrollTop += 1400;
          return true;
        });
        if (!scrolled) break;
        await sleep(1000 + Math.floor(Math.random() * 1000));
      }

      if (abortedByCaptchaTimeout || ctx.shouldStop()) break;

      // Extract place card links (unique)
      const placeLinks = await page.evaluate(() => {
        const anchors = Array.from(document.querySelectorAll('a[href*="/maps/place/"]'));
        const seen = new Set<string>();
        const out: Array<{ name: string; href: string }> = [];
        for (const a of anchors) {
          const href = (a as HTMLAnchorElement).href || '';
          const name = (a.getAttribute('aria-label') || a.textContent || '').trim();
          if (!href || !name || seen.has(href)) continue;
          seen.add(href);
          out.push({ name, href });
        }
        return out.slice(0, 25);
      });

      ctx.log(
        `[Nguồn 2] "${item.query}": thấy ${placeLinks.length} địa điểm, đang mở chi tiết lấy SĐT...`
      );

      for (const place of placeLinks) {
        if (ctx.shouldStop() || abortedByCaptchaTimeout) break;
        if (!(await ctx.waitIfPaused())) break;

        try {
          if (await isGoogleCaptchaPage(page)) {
            const res = await waitForCaptchaResolution(page, ctx);
            if (res !== 'RESOLVED') {
              abortedByCaptchaTimeout = true;
              break;
            }
          }

          await page.goto(place.href, { waitUntil: 'domcontentloaded', timeout: 20000 });
          await sleep(1200 + Math.floor(Math.random() * 600));

          // Check CAPTCHA immediately after detail page.goto() before reading DOM
          if (await isGoogleCaptchaPage(page)) {
            const res = await waitForCaptchaResolution(page, ctx);
            if (res !== 'RESOLVED') {
              abortedByCaptchaTimeout = true;
              break;
            }
          }

          const detail = await page.evaluate(() => {
            const titleEl = document.querySelector('h1');
            const name = (titleEl?.textContent || '').trim();
            const addrBtn = document.querySelector('button[data-item-id="address"]');
            const address = (
              addrBtn?.getAttribute('aria-label') ||
              addrBtn?.textContent ||
              ''
            )
              .replace(/^Địa chỉ:\s*/i, '')
              .trim();
            const phoneBtn = document.querySelector('button[data-item-id^="phone:"]');
            const phone = (
              phoneBtn?.getAttribute('aria-label') ||
              phoneBtn?.textContent ||
              ''
            )
              .replace(/^Điện thoại:\s*/i, '')
              .trim();
            const webAnchor = document.querySelector('a[data-item-id="authority"]');
            const website = webAnchor ? (webAnchor as HTMLAnchorElement).href || '' : '';
            return { name, address, phone, website, url: location.href };
          });

          const coords = parseCoordsFromMapsUrl(detail.url || place.href);
          const inBox = isInsideDucHoaBoundingBox(coords.lat, coords.lng);

          if (detail.phone) {
            const res = await ingestRawMobileLead({
              source: 'GOOGLE_MAPS',
              companyName: detail.name || place.name,
              rawPhones: detail.phone,
              address: detail.address || item.area,
              websiteUrl: detail.website || null,
              mapsUrl: detail.url || place.href,
              lat: coords.lat,
              lng: coords.lng,
              category: item.category,
              knownCommuneFallback: inBox ? 'Xã Đức Hòa' : null,
            });
            if (res.saved > 0) {
              ctx.onProgress({
                leadsFoundDelta: res.saved,
                tier1SavedDelta: res.tier1Saved,
              });
            }
          }
        } catch {
          // Continue to next place
        }
      }
    } catch (err) {
      ctx.log(
        `[Nguồn 2 - Cảnh báo] Lỗi truy vấn "${item.query}": ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (abortedByCaptchaTimeout || ctx.shouldStop()) break;

    await ctx.markUnitDone(item.key);
    completed += 1;
    ctx.onProgress({ completedUnits: completed });

    // Random 4-8 seconds delay before searching the next keyword to reduce CAPTCHA risk
    if (qi < queries.length - 1 && !ctx.shouldStop()) {
      const waitMs = 4000 + Math.floor(Math.random() * 4000);
      await sleep(waitMs);
    }
  }

  ctx.log(
    `[Nguồn 2 - Google Maps] Đã hoàn tất ${completed}/${queries.length} truy vấn${
      abortedByCaptchaTimeout ? ' (đã dừng chờ CAPTCHA, checkpoint đã lưu).' : '.'
    }`
  );
}
