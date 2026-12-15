import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { fetchWithRetry, isMockMode, RateLimiter } from '@/lib/rate-limiter';
import {
  classifyLeadTitle,
  extractDomain,
  normalizeCompanyName,
  normalizeLinkedinUrl,
  parseLinkedinSearchResult,
  removeVietnameseDiacritics,
} from '@/lib/normalizer';
import { scanCompanyWebsite } from '@/lib/website-scanner';
import { getZoneByCode } from '@/config/duc-hoa-zones';
import { FEATURE_FLAGS } from '@/config/ui-config';
import { searchCandidatesByCompany } from '@/services/signalhire.service';

export interface Stage1MapsInput {
  zoneCodes: string[];
  keywords: string[];
  maxPagesPerQuery?: number;
  enableWebsiteScrape?: boolean;
}

export interface Stage1MapsResult {
  runId: string;
  companiesCreated: number;
  companiesUpdated: number;
  websitesScanned: number;
  publicGmailsFound: number;
  logs: string[];
}

export interface Stage2DiscoverInput {
  zoneCodes: string[];
  enableSignalHireSearch?: boolean;
}

export interface Stage2DiscoverResult {
  runId: string;
  companiesProcessed: number;
  leadsCreated: number;
  p1Count: number;
  p2Count: number;
  excludedCount: number;
  duplicateSkippedCount: number;
  logs: string[];
}

interface SerperPlaceItem {
  cid?: string;
  placeId?: string;
  title?: string;
  address?: string;
  phoneNumber?: string;
  website?: string;
}

interface SerperOrganicItem {
  title?: string;
  link?: string;
  snippet?: string;
}

function generateMockPlacesForZone(zoneCode: string): SerperPlaceItem[] {
  const zone = getZoneByCode(zoneCode);
  const zoneName = zone?.name || zoneCode;

  if (zoneCode === 'KCN_TAN_DUC') {
    return [
      {
        cid: 'mock_cid_tanduc_01',
        title: 'Công ty TNHH Bao bì Tân Đức Long An',
        address: 'Lô E12, Đường số 5, KCN Tân Đức, Đức Hòa Hạ, Đức Hòa, Long An',
        phoneNumber: '0272 3765 101',
        website: 'https://tanducpackaging.com.vn',
      },
      {
        cid: 'mock_cid_tanduc_02',
        title: 'Công ty Cổ phần Cơ khí Chính xác Việt Nhật',
        address: 'Lô B4, KCN Tân Đức, Đức Hòa, Long An',
        phoneNumber: '0272 3765 202',
        website: 'https://vietnhatprecision.vn',
      },
      {
        cid: 'mock_cid_tanduc_03',
        title: 'Nhà máy Nhựa Kỹ thuật Đông Nam Á Co., Ltd',
        address: 'Lô H8, Đường số 3, KCN Tân Đức, Đức Hòa, Long An',
        phoneNumber: '0272 3765 303',
        website: 'https://seaplastics.vn',
      },
      {
        cid: 'mock_cid_tanduc_04',
        title: 'Công ty TNHH Logistics Tân Đức Express',
        address: 'Đường số 1, KCN Tân Đức, Đức Hòa, Long An',
        phoneNumber: '0272 3765 404',
        website: 'https://tanducexpress.com',
      },
    ];
  }

  if (zoneCode === 'KCN_XUYEN_A') {
    return [
      {
        cid: 'mock_cid_xuyena_01',
        title: 'Công ty TNHH Dệt May Xuyên Á',
        address: 'Lô A3, KCN Xuyên Á, Mỹ Hạnh Bắc, Đức Hòa, Long An',
        phoneNumber: '0272 3849 111',
        website: 'https://xuyengarm.com.vn',
      },
      {
        cid: 'mock_cid_xuyena_02',
        title: 'Công ty Cổ phần Thực phẩm An Thịnh JSC',
        address: 'Lô C7, KCN Xuyên Á, Đức Hòa, Long An',
        phoneNumber: '0272 3849 222',
        website: 'https://anthinhfoods.vn',
      },
      {
        cid: 'mock_cid_xuyena_03',
        title: 'Nhà máy Bao bì Carton Minh Phát MTV',
        address: 'Đường số 2, KCN Xuyên Á, Đức Hòa, Long An',
        phoneNumber: '0272 3849 333',
        website: 'https://minhphatcarton.vn',
      },
    ];
  }

  const slug = removeVietnameseDiacritics(zoneCode).toLowerCase().replace(/[^a-z0-9]/g, '');
  return [
    {
      cid: `mock_cid_${slug}_01`,
      title: `Công ty TNHH Sản xuất Thiết bị ${zoneName}`,
      address: `Lô A1, ${zoneName}, Đức Hòa, Long An`,
      phoneNumber: '0272 3888 101',
      website: `https://${slug}equipment.vn`,
    },
    {
      cid: `mock_cid_${slug}_02`,
      title: `Công ty Cổ phần Vật liệu Công nghiệp ${zoneName} JSC`,
      address: `Lô D2, ${zoneName}, Đức Hòa, Long An`,
      phoneNumber: '0272 3888 202',
      website: `https://${slug}materials.com.vn`,
    },
  ];
}

function generateMockXrayResultsForCompany(
  companyRawName: string,
  normalizedName: string,
  zoneCode: string
): SerperOrganicItem[] {
  const slug = removeVietnameseDiacritics(normalizedName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 22);
  const zSlug = zoneCode.toLowerCase().replace(/[^a-z0-9]/g, '');

  return [
    {
      title: `Nguyễn Minh Tuấn - Plant Manager - ${normalizedName} | LinkedIn`,
      link: `https://vn.linkedin.com/in/nguyen-minh-tuan-${slug}-${zSlug}/?trk=public_profile`,
      snippet: `Plant Manager tại ${companyRawName}. Phụ trách vận hành nhà máy tại Đức Hòa, Long An.`,
    },
    {
      title: `Phạm Thị Lan Anh - HR Manager - ${normalizedName} | LinkedIn`,
      link: `https://www.linkedin.com/in/pham-thi-lan-anh-${slug}-${zSlug}`,
      snippet: `HR Manager at ${normalizedName}. Tuyển dụng nhân sự văn phòng & sản xuất.`,
    },
    {
      title: `Võ Hoàng Nam - Purchasing Specialist - ${normalizedName} | LinkedIn`,
      link: `https://www.linkedin.com/in/vo-hoang-nam-${slug}-${zSlug}/`,
      snippet: `Purchasing & Import Export Specialist tại ${normalizedName}.`,
    },
    {
      // Duplicate URL with tracking params to prove deduplication
      title: `Nguyễn Minh Tuấn - Plant Manager - ${normalizedName} | LinkedIn`,
      link: `https://www.linkedin.com/in/nguyen-minh-tuan-${slug}-${zSlug}?originalSubdomain=vn`,
      snippet: `Plant Manager tại ${companyRawName}.`,
    },
    {
      // Excluded title: Intern
      title: `Trần Văn Bình - Thực tập sinh - ${normalizedName} | LinkedIn`,
      link: `https://www.linkedin.com/in/tran-van-binh-intern-${slug}-${zSlug}`,
      snippet: `Sinh viên thực tập kỹ thuật tại ${normalizedName}.`,
    },
    {
      // Excluded title: Worker
      title: `Lê Văn Hùng - Công nhân vận hành - ${normalizedName} | LinkedIn`,
      link: `https://www.linkedin.com/in/le-van-hung-worker-${slug}-${zSlug}`,
      snippet: `Công nhân dây chuyền sản xuất.`,
    },
    {
      // Excluded title: LinkedIn Member
      title: `LinkedIn Member - Director - ${normalizedName} | LinkedIn`,
      link: `https://www.linkedin.com/in/linkedin-member-${slug}-${zSlug}`,
      snippet: `LinkedIn Member`,
    },
  ];
}

function generateMockXrayResultsForZone(zoneCode: string): SerperOrganicItem[] {
  const zone = getZoneByCode(zoneCode);
  const zoneName = zone?.name || zoneCode;
  const zSlug = zoneCode.toLowerCase().replace(/[^a-z0-9]/g, '');

  return [
    {
      title: `Đặng Quốc Huy - General Director - KCN ${zone?.asciiName || zoneCode} | LinkedIn`,
      link: `https://www.linkedin.com/in/dang-quoc-huy-gd-${zSlug}`,
      snippet: `General Director điều hành doanh nghiệp FDI tại ${zoneName}, Đức Hòa, Long An.`,
    },
    {
      title: `Huỳnh Ngọc Mai - Senior Accountant - ${zoneName} | LinkedIn`,
      link: `https://vn.linkedin.com/in/huynh-ngoc-mai-acc-${zSlug}/`,
      snippet: `Kế toán tổng hợp & Xuất nhập khẩu tại ${zoneName}.`,
    },
    {
      // Excluded title: Driver
      title: `Nguyễn Văn Tài - Tài xế xe tải - ${zoneName} | LinkedIn`,
      link: `https://www.linkedin.com/in/nguyen-van-tai-driver-${zSlug}`,
      snippet: `Tài xế giao nhận hàng hóa tại ${zoneName}.`,
    },
  ];
}

export async function runStage1Maps(input: Stage1MapsInput): Promise<Stage1MapsResult> {
  const maxPages = Math.min(Math.max(1, input.maxPagesPerQuery ?? 1), 3);
  const enableWebsiteScrape =
    input.enableWebsiteScrape ?? FEATURE_FLAGS.enableWebsiteScrapeDefault;

  const run = await prisma.pipelineRun.create({
    data: {
      stage: 'STAGE1_MAPS',
      zoneCodesJson: JSON.stringify(input.zoneCodes),
      status: 'RUNNING',
    },
  });

  const logs: string[] = [];
  let companiesCreated = 0;
  let companiesUpdated = 0;
  let websitesScanned = 0;
  let publicGmailsFound = 0;

  try {
    const limiter = new RateLimiter({ concurrency: 3, minDelayMs: 300, maxDelayMs: 600 });
    const serperKey = process.env.SERPER_API_KEY;

    if (!isMockMode() && !serperKey) {
      throw new Error('SERPER_API_KEY chưa được cấu hình khi chạy chế độ Live.');
    }

    for (const zoneCode of input.zoneCodes) {
      const zone = getZoneByCode(zoneCode);
      const zoneName = zone?.name || zoneCode;
      const seenPlaceIdsInZone = new Set<string>();
      const collectedPlaces: SerperPlaceItem[] = [];

      if (isMockMode()) {
        logs.push(`[MOCK] Quét Google Maps tại ${zoneName} với ${input.keywords.length} từ khóa...`);
        collectedPlaces.push(...generateMockPlacesForZone(zoneCode));
      } else {
        for (const keyword of input.keywords) {
          for (let page = 1; page <= maxPages; page += 1) {
            const query = `${keyword} ${zoneName} ${zone?.searchLocation || 'Đức Hòa, Long An, Vietnam'}`;
            const res = await fetchWithRetry(
              'https://google.serper.dev/maps',
              {
                method: 'POST',
                headers: {
                  'X-API-KEY': serperKey!,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  q: query,
                  gl: 'vn',
                  hl: 'vi',
                  page,
                }),
              },
              limiter
            );

            if (!res.ok) {
              logs.push(`[WARN] Serper Maps trả HTTP ${res.status} cho "${query}"`);
              continue;
            }
            const data = (await res.json()) as { places?: SerperPlaceItem[] };
            const places = data.places ?? [];
            collectedPlaces.push(...places);
            if (places.length < 10) break;
          }
        }
        logs.push(`[LIVE] ${zoneName}: thu được ${collectedPlaces.length} kết quả thô từ Maps.`);
      }

      for (const place of collectedPlaces) {
        const rawName = (place.title || '').trim();
        if (!rawName) continue;

        const placeId =
          (place.placeId && String(place.placeId)) ||
          (place.cid && `cid_${place.cid}`) ||
          `hash_${crypto
            .createHash('sha1')
            .update(`${zoneCode}:${rawName}:${place.address || ''}`)
            .digest('hex')
            .slice(0, 16)}`;

        if (seenPlaceIdsInZone.has(placeId)) continue;
        seenPlaceIdsInZone.add(placeId);

        const normalizedName = normalizeCompanyName(rawName);
        const websiteDomain = extractDomain(place.website);

        let englishName: string | null = null;
        let publicGmail: string | null = null;
        let linkedinCompanyUrl: string | null = null;

        if (enableWebsiteScrape && place.website && !isMockMode()) {
          websitesScanned += 1;
          const scanned = await scanCompanyWebsite(place.website, 5000);
          englishName = scanned.englishName;
          publicGmail = scanned.publicGmail;
          linkedinCompanyUrl = scanned.linkedinCompanyUrl;
          if (publicGmail) publicGmailsFound += 1;
        }

        const existing = await prisma.company.findUnique({ where: { placeId } });
        if (existing) {
          await prisma.company.update({
            where: { placeId },
            data: {
              rawName,
              normalizedName,
              address: place.address ?? existing.address,
              phone: place.phoneNumber ?? existing.phone,
              website: place.website ?? existing.website,
              websiteDomain: websiteDomain ?? existing.websiteDomain,
              englishName: englishName ?? existing.englishName,
              publicGmail: publicGmail ?? existing.publicGmail,
              linkedinCompanyUrl: linkedinCompanyUrl ?? existing.linkedinCompanyUrl,
            },
          });
          companiesUpdated += 1;
        } else {
          await prisma.company.create({
            data: {
              placeId,
              runId: run.id,
              zoneCode,
              rawName,
              normalizedName,
              englishName,
              address: place.address ?? null,
              phone: place.phoneNumber ?? null,
              website: place.website ?? null,
              websiteDomain,
              publicGmail,
              linkedinCompanyUrl,
              status: 'MAPS_SYNCED',
            },
          });
          companiesCreated += 1;
        }
      }
    }

    const summary = {
      companiesCreated,
      companiesUpdated,
      websitesScanned,
      publicGmailsFound,
      mode: isMockMode() ? 'MOCK' : 'LIVE',
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.push(
      `Hoàn tất Tầng 1: Thêm mới ${companiesCreated} công ty, cập nhật ${companiesUpdated} công ty.`
    );

    return {
      runId: run.id,
      companiesCreated,
      companiesUpdated,
      websitesScanned,
      publicGmailsFound,
      logs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi Tầng 1';
    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        summaryJson: JSON.stringify({ error: msg }),
      },
    });
    throw err;
  }
}

async function querySerperSearch(
  query: string,
  serperKey: string,
  limiter: RateLimiter
): Promise<SerperOrganicItem[]> {
  const res = await fetchWithRetry(
    'https://google.serper.dev/search',
    {
      method: 'POST',
      headers: {
        'X-API-KEY': serperKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        q: query,
        gl: 'vn',
        hl: 'vi',
        num: 20,
      }),
    },
    limiter
  );
  if (!res.ok) return [];
  const data = (await res.json()) as { organic?: SerperOrganicItem[] };
  return data.organic ?? [];
}

export async function runStage2Discover(
  input: Stage2DiscoverInput
): Promise<Stage2DiscoverResult> {
  const enableSignalHireSearch =
    input.enableSignalHireSearch ?? FEATURE_FLAGS.enableSignalHireSearchDefault;

  const run = await prisma.pipelineRun.create({
    data: {
      stage: 'STAGE2_DISCOVER',
      zoneCodesJson: JSON.stringify(input.zoneCodes),
      status: 'RUNNING',
    },
  });

  const logs: string[] = [];
  let companiesProcessed = 0;
  let leadsCreated = 0;
  let p1Count = 0;
  let p2Count = 0;
  let excludedCount = 0;
  let duplicateSkippedCount = 0;

  try {
    const limiter = new RateLimiter({ concurrency: 3, minDelayMs: 300, maxDelayMs: 600 });
    const serperKey = process.env.SERPER_API_KEY;
    if (!isMockMode() && !serperKey) {
      throw new Error('SERPER_API_KEY chưa được cấu hình khi chạy chế độ Live.');
    }

    const existingLeadUrls = new Set(
      (await prisma.lead.findMany({ select: { linkedinUrl: true } })).map((l) => l.linkedinUrl)
    );

    const companies = await prisma.company.findMany({
      where: {
        zoneCode: { in: input.zoneCodes },
        status: 'MAPS_SYNCED',
      },
      orderBy: { createdAt: 'asc' },
    });

    const insertCandidateLead = async (candidate: {
      linkedinUrl: string;
      companyId: string | null;
      zoneCode: string;
      companyNameRef: string;
      fullName: string;
      jobTitle: string;
      headline: string;
      source: 'XRAY_COMPANY' | 'XRAY_ZONE' | 'SIGNALHIRE_SEARCH';
      signalhireUid?: string;
    }) => {
      const normalizedUrl = normalizeLinkedinUrl(candidate.linkedinUrl);
      if (!normalizedUrl) return;

      if (existingLeadUrls.has(normalizedUrl)) {
        duplicateSkippedCount += 1;
        return;
      }

      const classified = classifyLeadTitle(
        candidate.fullName,
        candidate.jobTitle,
        candidate.headline
      );
      if (classified.excluded || !classified.segment) {
        excludedCount += 1;
        return;
      }

      existingLeadUrls.add(normalizedUrl);
      await prisma.lead.create({
        data: {
          linkedinUrl: normalizedUrl,
          companyId: candidate.companyId,
          runId: run.id,
          zoneCode: candidate.zoneCode,
          companyNameRef: candidate.companyNameRef,
          fullName: candidate.fullName,
          headline: candidate.headline,
          jobTitle: candidate.jobTitle,
          segment: classified.segment,
          signalhireUid: candidate.signalhireUid ?? null,
          source: candidate.source,
          enrichStatus: 'PENDING',
          emailVerifyStatus: 'UNVERIFIED',
          readyForOutreach: false,
        },
      });

      leadsCreated += 1;
      if (classified.segment === 'P1_MANAGER') p1Count += 1;
      else p2Count += 1;
    };

    // Channel 2A - Company X-Ray
    for (const company of companies) {
      const domainClause = company.websiteDomain ? ` OR "${company.websiteDomain}"` : '';
      const xrayQuery = `site:linkedin.com/in/ ("${company.normalizedName}"${domainClause}) ("Director" OR "Manager" OR "Head of" OR "Supervisor" OR "Giám đốc" OR "Trưởng phòng" OR "HR" OR "Admin" OR "Purchasing" OR "Accountant" OR "Logistics")`;

      const organicItems = isMockMode()
        ? generateMockXrayResultsForCompany(
            company.rawName,
            company.normalizedName,
            company.zoneCode
          )
        : await querySerperSearch(xrayQuery, serperKey!, limiter);

      for (const item of organicItems) {
        if (!item.link) continue;
        const parsed = parseLinkedinSearchResult(item.title || '', item.snippet || '');
        await insertCandidateLead({
          linkedinUrl: item.link,
          companyId: company.id,
          zoneCode: company.zoneCode,
          companyNameRef: company.normalizedName,
          fullName: parsed.fullName,
          jobTitle: parsed.jobTitle,
          headline: parsed.headline,
          source: 'XRAY_COMPANY',
        });
      }

      // Optional Channel 2B - SignalHire Search API
      if (enableSignalHireSearch) {
        const shCandidates = await searchCandidatesByCompany(
          company.normalizedName,
          company.zoneCode
        );
        for (const sh of shCandidates) {
          await insertCandidateLead({
            linkedinUrl: sh.linkedinUrl,
            companyId: company.id,
            zoneCode: company.zoneCode,
            companyNameRef: company.normalizedName,
            fullName: sh.fullName,
            jobTitle: sh.jobTitle,
            headline: sh.headline,
            source: 'SIGNALHIRE_SEARCH',
            signalhireUid: sh.signalhireUid,
          });
        }
      }

      await prisma.company.update({
        where: { id: company.id },
        data: { status: 'DISCOVERED' },
      });
      companiesProcessed += 1;
    }

    // Channel 2A - Zone fallback X-Ray sweep (catch companies missing on Maps)
    for (const zoneCode of input.zoneCodes) {
      const zone = getZoneByCode(zoneCode);
      const zoneName = zone?.name || zoneCode;
      const zoneAscii = zone?.asciiName || removeVietnameseDiacritics(zoneName);
      const zoneQuery = `site:linkedin.com/in/ ("${zoneName}" OR "${zoneAscii}") ("Manager" OR "Director" OR "HR" OR "Admin" OR "Giám đốc" OR "Trưởng phòng")`;

      const zoneOrganic = isMockMode()
        ? generateMockXrayResultsForZone(zoneCode)
        : await querySerperSearch(zoneQuery, serperKey!, limiter);

      for (const item of zoneOrganic) {
        if (!item.link) continue;
        const parsed = parseLinkedinSearchResult(item.title || '', item.snippet || '');
        await insertCandidateLead({
          linkedinUrl: item.link,
          companyId: null,
          zoneCode,
          companyNameRef: zoneName,
          fullName: parsed.fullName,
          jobTitle: parsed.jobTitle,
          headline: parsed.headline,
          source: 'XRAY_ZONE',
        });
      }
    }

    const summary = {
      companiesProcessed,
      leadsCreated,
      p1Count,
      p2Count,
      excludedCount,
      duplicateSkippedCount,
      enableSignalHireSearch,
      mode: isMockMode() ? 'MOCK' : 'LIVE',
    };

    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'COMPLETED',
        summaryJson: JSON.stringify(summary),
      },
    });

    logs.push(
      `Đã xử lý ${companiesProcessed} công ty, lưu ${leadsCreated} hồ sơ mới (P1: ${p1Count}, P2: ${p2Count}), loại bỏ ${excludedCount} chức danh ngoài phạm vi, bỏ qua ${duplicateSkippedCount} trùng lặp.`
    );

    return {
      runId: run.id,
      companiesProcessed,
      leadsCreated,
      p1Count,
      p2Count,
      excludedCount,
      duplicateSkippedCount,
      logs,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi Tầng 2';
    await prisma.pipelineRun.update({
      where: { id: run.id },
      data: {
        status: 'FAILED',
        summaryJson: JSON.stringify({ error: msg }),
      },
    });
    throw err;
  }
}
