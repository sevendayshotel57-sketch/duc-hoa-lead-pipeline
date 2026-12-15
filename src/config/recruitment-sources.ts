import { getZoneByCode } from '@/config/duc-hoa-zones';

export type VisualSourceGroupCode =
  | 'GOOGLE_LINKEDIN_SAFE'
  | 'RECRUITMENT_PORTALS_DEEP'
  | 'PUBLIC_SOCIAL_CLASSIFIEDS'
  | 'OPEN_WEB_ALL_GMAILS'
  | 'MAPS_AND_COMPANY_WEBSITES';

export type VisualTaskMode =
  | 'SERPER_TURBO_TO_CHROME'
  | 'DIRECT_PORTAL_URL'
  | 'WEB_SERP_ONLY'
  | 'WEB_SERP_AND_OPEN'
  | 'GOOGLE_SERP_ONLY'
  | 'GOOGLE_SERP_AND_OPEN'
  | 'COMPANY_WEBSITES_BATCH';

export interface RecruitmentPortalConfig {
  domain: string;
  name: string;
  searchUrl?: string;
}

export interface VisualChromeTask {
  id: string;
  sourceGroup: VisualSourceGroupCode;
  zoneCode: string;
  label: string;
  mode: VisualTaskMode;
  queryOrUrl: string;
  serperFlatQueries?: string[];
  pages: number[];
  maxDetailPagesToOpen?: number;
  portalDomain?: string;
}

export const TOP_HIGH_YIELD_ZONES = [
  'KCN_TAN_DUC',
  'KCN_HAI_SON',
  'KCN_XUYEN_A',
  'KCN_HUU_THANH',
  'KCN_TAN_DO',
  'KCN_HOANG_GIA',
  'KCN_NAM_THUAN',
  'KCN_DUC_HOA_3',
];

export const RECRUITMENT_PORTALS: RecruitmentPortalConfig[] = [
  {
    domain: 'vieclamlongan.vn',
    name: 'Việc Làm Long An',
    searchUrl: 'https://vieclamlongan.vn/',
  },
  {
    domain: 'vieclamnhamay.vn',
    name: 'Việc Làm Nhà Máy',
  },
  {
    domain: 'khucongnghiep.com.vn',
    name: 'Khu Công Nghiệp VN',
  },
  {
    domain: 'vieclamtot.com',
    name: 'Chợ Tốt Việc Làm',
    searchUrl: 'https://www.vieclamtot.com/viec-lam-huyen-duc-hoa-long-an',
  },
  {
    domain: 'timviec365.vn',
    name: 'TimViec365',
    searchUrl: 'https://timviec365.vn/tim-kiem?keyword=%C4%90%E1%BB%A9c+H%C3%B2a',
  },
  {
    domain: '123job.vn',
    name: '123Job',
    searchUrl: 'https://123job.vn/tuyen-dung?q=%C4%90%E1%BB%A9c+H%C3%B2a',
  },
  {
    domain: 'jobsgo.vn',
    name: 'JobsGO',
    searchUrl: 'https://jobsgo.vn/viec-lam-tai-duc-hoa-long-an.html',
  },
  {
    domain: 'vieclam24h.vn',
    name: 'Việc Làm 24h',
    searchUrl: 'https://vieclam24h.vn/tim-kiem-viec-lam-nhanh?q=%C4%90%E1%BB%A9c+H%C3%B2a',
  },
  {
    domain: 'careerlink.vn',
    name: 'CareerLink',
    searchUrl: 'https://www.careerlink.vn/vieclam/tim-kiem?keyword=%C4%90%E1%BB%A9c+H%C3%B2a',
  },
  {
    domain: 'careerviet.vn',
    name: 'CareerViet',
    searchUrl: 'https://careerviet.vn/viec-lam/duc-hoa-k-vi.html',
  },
  {
    domain: 'topcv.vn',
    name: 'TopCV',
  },
  {
    domain: 'mywork.com.vn',
    name: 'MyWork',
  },
  {
    domain: 'joboko.com',
    name: 'Joboko',
    searchUrl: 'https://vn.joboko.com/jobs?q=%C4%90%E1%BB%A9c+H%C3%B2a',
  },
  {
    domain: 'glints.com',
    name: 'Glints Vietnam',
  },
  {
    domain: 'vieclam88.vn',
    name: 'Việc Làm 88',
  },
  {
    domain: 'vieclam123.vn',
    name: 'Việc Làm 123',
  },
  {
    domain: 'tuyendung.com.vn',
    name: 'Tuyển Dụng VN',
  },
  {
    domain: 'hoteljob.vn',
    name: 'HotelJob',
  },
  {
    domain: 'ybox.vn',
    name: 'YBox',
  },
];

export const DIRECT_DIRECTORY_PORTALS: Array<{
  domain: string;
  name: string;
  searchUrl: string;
}> = [
  {
    domain: 'trangvangvietnam.com',
    name: 'Trang Vàng (Đức Hòa)',
    searchUrl: 'https://trangvangvietnam.com/srch/long_an/%C4%91%E1%BB%A9c_h%C3%B2a.html',
  },
  {
    domain: 'trangvangvietnam.com',
    name: 'Trang Vàng (KCN Tân Đức)',
    searchUrl:
      'https://trangvangvietnam.com/srch/long_an/kcn_t%C3%A2n_%C4%91%E1%BB%A9c.html',
  },
  {
    domain: 'trangvangvietnam.com',
    name: 'Trang Vàng (KCN Hải Sơn)',
    searchUrl:
      'https://trangvangvietnam.com/srch/long_an/kcn_h%E1%BA%A3i_s%C6%A1n.html',
  },
  {
    domain: 'trangvangvietnam.com',
    name: 'Trang Vàng (KCN Xuyên Á)',
    searchUrl:
      'https://trangvangvietnam.com/srch/long_an/kcn_xuy%C3%AAn_%C3%A1.html',
  },
  {
    domain: 'trangvangvietnam.com',
    name: 'Trang Vàng (Mỹ Hạnh)',
    searchUrl:
      'https://trangvangvietnam.com/srch/long_an/m%E1%BB%B9_h%E1%BA%A1nh.html',
  },
  {
    domain: 'trangvangvietnam.com',
    name: 'Trang Vàng (Hựu Thạnh)',
    searchUrl:
      'https://trangvangvietnam.com/srch/long_an/h%E1%BB%B1u_th%E1%BA%A1nh.html',
  },
  {
    domain: 'hosocongty.vn',
    name: 'Hồ Sơ Công Ty (Đức Hòa)',
    searchUrl: 'https://hosocongty.vn/tim-kiem?q=%C4%90%E1%BB%A9c+H%C3%B2a',
  },
];

export const DIRECTORY_AND_CLASSIFIED_SITES = [
  'trangvangvietnam.com',
  'yellowpages.vn',
  'hosocongty.vn',
  'muaban.net',
  'batdongsan.com.vn',
  'alonhatro.com',
];

function orderZonesByYield(zoneCodes: string[]): string[] {
  const rank = new Map(TOP_HIGH_YIELD_ZONES.map((z, idx) => [z, idx]));
  return [...zoneCodes].sort((a, b) => {
    const ra = rank.has(a) ? rank.get(a)! : 999;
    const rb = rank.has(b) ? rank.get(b)! : 999;
    return ra - rb;
  });
}

export function buildVisualTaskQueue(
  sourceGroups: VisualSourceGroupCode[],
  zoneCodes: string[],
  deepMode = false
): VisualChromeTask[] {
  const priority1SerperTasks: VisualChromeTask[] = [];
  const priority2DirectPortalTasks: VisualChromeTask[] = [];
  const priority3SerpTasks: VisualChromeTask[] = [];
  const priority4WebsiteTasks: VisualChromeTask[] = [];

  const orderedZones = orderZonesByYield(zoneCodes);
  const topZones = orderedZones.slice(0, deepMode ? orderedZones.length : 8);
  const primaryZoneCode = orderedZones[0] || 'KCN_TAN_DUC';
  const serpPages = deepMode ? [1, 2] : [1];

  // =========================================================================
  // PRIORITY 1: SERPER TURBO -> CHROME POOL (Fastest yield, zero 403/junk)
  // =========================================================================
  if (sourceGroups.includes('GOOGLE_LINKEDIN_SAFE')) {
    priority1SerperTasks.push(
      {
        id: 'serper_turbo_lk_duchoa',
        sourceGroup: 'GOOGLE_LINKEDIN_SAFE',
        zoneCode: primaryZoneCode,
        label: 'Serper Turbo -> LinkedIn Đức Hòa',
        mode: 'SERPER_TURBO_TO_CHROME',
        queryOrUrl: '"gmail.com" "Đức Hòa" linkedin',
        serperFlatQueries: [
          'site:linkedin.com "gmail.com" "Đức Hòa"',
          '"gmail.com" "Đức Hòa" linkedin',
        ],
        pages: deepMode ? [1, 2, 3] : [1, 2],
        maxDetailPagesToOpen: 0,
      },
      {
        id: 'serper_turbo_lk_longan_fdi',
        sourceGroup: 'GOOGLE_LINKEDIN_SAFE',
        zoneCode: primaryZoneCode,
        label: 'Serper Turbo -> LinkedIn Long An & FDI Tiếng Trung',
        mode: 'SERPER_TURBO_TO_CHROME',
        queryOrUrl: '"gmail.com" "Long An" tuyển dụng linkedin',
        serperFlatQueries: [
          'site:linkedin.com "gmail.com" "Long An" tuyển dụng',
          '"gmail.com" "tiếng Trung" "Long An" linkedin',
        ],
        pages: deepMode ? [1, 2, 3] : [1, 2],
        maxDetailPagesToOpen: 0,
      }
    );
  }

  if (sourceGroups.includes('RECRUITMENT_PORTALS_DEEP')) {
    priority1SerperTasks.push(
      {
        id: 'serper_turbo_jobs_duchoa',
        sourceGroup: 'RECRUITMENT_PORTALS_DEEP',
        zoneCode: primaryZoneCode,
        label: 'Serper Turbo -> Đẩy Sàn Tuyển Dụng Đức Hòa vào Pool Chrome',
        mode: 'SERPER_TURBO_TO_CHROME',
        queryOrUrl: '"gmail.com" "Đức Hòa" "tuyển dụng"',
        serperFlatQueries: [
          '"gmail.com" "Đức Hòa" tuyển dụng',
          '"gmail.com" "Long An" "Đức Hòa" nộp hồ sơ',
        ],
        pages: deepMode ? [1, 2, 3] : [1, 2],
        maxDetailPagesToOpen: deepMode ? 12 : 9,
      },
      {
        id: 'serper_turbo_fdi_chinese',
        sourceGroup: 'RECRUITMENT_PORTALS_DEEP',
        zoneCode: primaryZoneCode,
        label: 'Serper Turbo -> Nhà Máy Tiếng Trung Đức Hòa',
        mode: 'SERPER_TURBO_TO_CHROME',
        queryOrUrl: '"gmail.com" "Đức Hòa" "tiếng Trung"',
        serperFlatQueries: [
          '"gmail.com" "Đức Hòa" "tiếng Trung"',
          '"gmail.com" "tổng vụ" "Đức Hòa"',
        ],
        pages: deepMode ? [1, 2] : [1],
        maxDetailPagesToOpen: 8,
      }
    );
  }

  if (sourceGroups.includes('OPEN_WEB_ALL_GMAILS')) {
    priority1SerperTasks.push({
      id: 'serper_turbo_open_duchoa',
      sourceGroup: 'OPEN_WEB_ALL_GMAILS',
      zoneCode: primaryZoneCode,
      label: 'Serper Turbo -> Web Doanh Nghiệp & KCN Đức Hòa',
      mode: 'SERPER_TURBO_TO_CHROME',
      queryOrUrl: '"gmail.com" "Công ty TNHH" "Đức Hòa"',
      serperFlatQueries: [
        '"gmail.com" "Công ty TNHH" "Đức Hòa"',
        '"gmail.com" "Đức Hòa" liên hệ',
      ],
      pages: deepMode ? [1, 2, 3] : [1, 2],
      maxDetailPagesToOpen: deepMode ? 12 : 9,
    });

    for (const zc of topZones) {
      const shortName = getZoneByCode(zc)?.shortQueryName || zc;
      priority1SerperTasks.push({
        id: `serper_turbo_zone_${zc}`,
        sourceGroup: 'OPEN_WEB_ALL_GMAILS',
        zoneCode: zc,
        label: `Serper Turbo (${shortName}) -> Pool Chrome`,
        mode: 'SERPER_TURBO_TO_CHROME',
        queryOrUrl: `"gmail.com" "${shortName}"`,
        serperFlatQueries: [`"gmail.com" "${shortName}"`, `${shortName} tuyển dụng gmail.com`],
        pages: [1],
        maxDetailPagesToOpen: 6,
      });
    }
  }

  // =========================================================================
  // PRIORITY 2: DIRECT PORTAL URLS (Zero Google/Bing dependence)
  // =========================================================================
  if (sourceGroups.includes('RECRUITMENT_PORTALS_DEEP')) {
    for (const portal of RECRUITMENT_PORTALS) {
      if (portal.searchUrl) {
        priority2DirectPortalTasks.push({
          id: `portal_direct_${portal.domain}`,
          sourceGroup: 'RECRUITMENT_PORTALS_DEEP',
          zoneCode: primaryZoneCode,
          label: `Sàn trực tiếp: ${portal.name} (Đức Hòa)`,
          mode: 'DIRECT_PORTAL_URL',
          queryOrUrl: portal.searchUrl,
          pages: [1],
          maxDetailPagesToOpen: deepMode ? 8 : 6,
          portalDomain: portal.domain,
        });
      }
    }
  }

  if (sourceGroups.includes('PUBLIC_SOCIAL_CLASSIFIEDS')) {
    for (let idx = 0; idx < DIRECT_DIRECTORY_PORTALS.length; idx += 1) {
      const dirPortal = DIRECT_DIRECTORY_PORTALS[idx];
      priority2DirectPortalTasks.push({
        id: `dir_direct_${idx}_${dirPortal.domain}`,
        sourceGroup: 'PUBLIC_SOCIAL_CLASSIFIEDS',
        zoneCode: primaryZoneCode,
        label: `Danh bạ trực tiếp: ${dirPortal.name}`,
        mode: 'DIRECT_PORTAL_URL',
        queryOrUrl: dirPortal.searchUrl,
        pages: [1],
        maxDetailPagesToOpen: deepMode ? 8 : 6,
        portalDomain: dirPortal.domain,
      });
    }
  }

  // =========================================================================
  // PRIORITY 3: BING/YAHOO TURBO SERP + <20MS EARLY BAILOUT
  // (Uses clean site:linkedin.com without /posts and short zone names)
  // =========================================================================
  if (sourceGroups.includes('GOOGLE_LINKEDIN_SAFE')) {
    const lkBroadQueries = [
      {
        label: 'Bing/Yahoo -> LinkedIn (Đức Hòa)',
        q: 'site:linkedin.com "gmail.com" "Đức Hòa"',
      },
      {
        label: 'Bing/Yahoo -> LinkedIn (Long An Tuyển dụng)',
        q: 'site:linkedin.com "gmail.com" "Long An" tuyển dụng',
      },
      {
        label: 'Bing/Yahoo -> LinkedIn (Tiếng Trung Long An)',
        q: 'site:linkedin.com "gmail.com" "tiếng Trung" "Long An"',
      },
      {
        label: 'Bing/Yahoo -> LinkedIn (Mỹ Hạnh)',
        q: 'site:linkedin.com "gmail.com" "Mỹ Hạnh"',
      },
    ];

    for (let i = 0; i < lkBroadQueries.length; i += 1) {
      priority3SerpTasks.push({
        id: `lk_broad_${i}`,
        sourceGroup: 'GOOGLE_LINKEDIN_SAFE',
        zoneCode: primaryZoneCode,
        label: lkBroadQueries[i].label,
        mode: 'WEB_SERP_ONLY',
        queryOrUrl: lkBroadQueries[i].q,
        pages: serpPages,
        portalDomain: 'linkedin.com',
      });
    }

    for (const zc of topZones) {
      const shortName = getZoneByCode(zc)?.shortQueryName || zc;
      priority3SerpTasks.push({
        id: `lk_zone_${zc}`,
        sourceGroup: 'GOOGLE_LINKEDIN_SAFE',
        zoneCode: zc,
        label: `Bing/Yahoo -> LinkedIn (${shortName})`,
        mode: 'WEB_SERP_ONLY',
        queryOrUrl: `site:linkedin.com "gmail.com" "${shortName}"`,
        pages: [1],
        portalDomain: 'linkedin.com',
      });
    }
  }

  if (sourceGroups.includes('RECRUITMENT_PORTALS_DEEP')) {
    const topPortals = RECRUITMENT_PORTALS.slice(0, deepMode ? 12 : 8);
    for (const portal of topPortals) {
      priority3SerpTasks.push({
        id: `portal_serp_duchoa_${portal.domain}`,
        sourceGroup: 'RECRUITMENT_PORTALS_DEEP',
        zoneCode: primaryZoneCode,
        label: `SERP + Mở sàn ${portal.name} (Đức Hòa)`,
        mode: 'WEB_SERP_AND_OPEN',
        queryOrUrl: `site:${portal.domain} "gmail.com" "Đức Hòa"`,
        pages: serpPages,
        maxDetailPagesToOpen: 4,
        portalDomain: portal.domain,
      });
    }
  }

  if (sourceGroups.includes('PUBLIC_SOCIAL_CLASSIFIEDS')) {
    priority3SerpTasks.push(
      {
        id: 'fb_region_duchoa',
        sourceGroup: 'PUBLIC_SOCIAL_CLASSIFIEDS',
        zoneCode: primaryZoneCode,
        label: 'SERP -> Facebook Công Khai (Đức Hòa)',
        mode: 'WEB_SERP_ONLY',
        queryOrUrl: 'site:facebook.com "gmail.com" "Đức Hòa"',
        pages: serpPages,
        portalDomain: 'facebook.com',
      },
      {
        id: 'fb_region_tuyendung',
        sourceGroup: 'PUBLIC_SOCIAL_CLASSIFIEDS',
        zoneCode: primaryZoneCode,
        label: 'SERP -> Facebook Tuyển dụng Đức Hòa',
        mode: 'WEB_SERP_ONLY',
        queryOrUrl: 'site:facebook.com "gmail.com" "tuyển dụng" "Đức Hòa"',
        pages: serpPages,
        portalDomain: 'facebook.com',
      }
    );

    for (const zc of topZones.slice(0, 5)) {
      const shortName = getZoneByCode(zc)?.shortQueryName || zc;
      priority3SerpTasks.push({
        id: `fb_zone_${zc}`,
        sourceGroup: 'PUBLIC_SOCIAL_CLASSIFIEDS',
        zoneCode: zc,
        label: `SERP -> Facebook (${shortName})`,
        mode: 'WEB_SERP_ONLY',
        queryOrUrl: `site:facebook.com "gmail.com" "${shortName}"`,
        pages: [1],
        portalDomain: 'facebook.com',
      });
    }

    for (const dirDomain of DIRECTORY_AND_CLASSIFIED_SITES) {
      priority3SerpTasks.push({
        id: `dir_duchoa_${dirDomain}`,
        sourceGroup: 'PUBLIC_SOCIAL_CLASSIFIEDS',
        zoneCode: primaryZoneCode,
        label: `Danh bạ ${dirDomain} (Đức Hòa)`,
        mode: 'WEB_SERP_AND_OPEN',
        queryOrUrl: `site:${dirDomain} "gmail.com" "Đức Hòa"`,
        pages: [1],
        maxDetailPagesToOpen: 4,
        portalDomain: dirDomain,
      });
    }
  }

  if (sourceGroups.includes('OPEN_WEB_ALL_GMAILS')) {
    const highDensityQueries = [
      {
        label: 'Web mở: Tuyển dụng Đức Hòa (gmail.com)',
        q: '"Đức Hòa" "tuyển dụng" "gmail.com"',
      },
      {
        label: 'Web mở: Công ty Đức Hòa (gmail.com)',
        q: '"gmail.com" "Đức Hòa" "Công ty"',
      },
      {
        label: 'Web mở: Xã Mỹ Hạnh (gmail.com)',
        q: '"gmail.com" "Mỹ Hạnh" "Đức Hòa"',
      },
      {
        label: 'Web mở: Trục ĐT825 Đức Hòa',
        q: '"gmail.com" "ĐT825" "Đức Hòa"',
      },
      {
        label: 'Web mở: Đức Hòa Hạ Long An',
        q: '"gmail.com" "Đức Hòa Hạ" "Long An"',
      },
    ];

    for (let i = 0; i < highDensityQueries.length; i += 1) {
      priority3SerpTasks.push({
        id: `open_road_${i}`,
        sourceGroup: 'OPEN_WEB_ALL_GMAILS',
        zoneCode: primaryZoneCode,
        label: highDensityQueries[i].label,
        mode: 'WEB_SERP_AND_OPEN',
        queryOrUrl: highDensityQueries[i].q,
        pages: serpPages,
        maxDetailPagesToOpen: 5,
      });
    }

    for (const zc of orderedZones) {
      const shortName = getZoneByCode(zc)?.shortQueryName || zc;
      priority3SerpTasks.push({
        id: `open_zone_${zc}`,
        sourceGroup: 'OPEN_WEB_ALL_GMAILS',
        zoneCode: zc,
        label: `Web mở (${shortName})`,
        mode: 'WEB_SERP_AND_OPEN',
        queryOrUrl: `"${shortName}" "gmail.com"`,
        pages: [1],
        maxDetailPagesToOpen: 4,
      });
    }
  }

  // =========================================================================
  // PRIORITY 4: COMPANY WEBSITES BATCH
  // =========================================================================
  if (sourceGroups.includes('MAPS_AND_COMPANY_WEBSITES')) {
    for (const zc of orderedZones) {
      const shortName = getZoneByCode(zc)?.shortQueryName || zc;
      priority4WebsiteTasks.push({
        id: `comp_web_${zc}`,
        sourceGroup: 'MAPS_AND_COMPANY_WEBSITES',
        zoneCode: zc,
        label: `Website doanh nghiệp (${shortName})`,
        mode: 'COMPANY_WEBSITES_BATCH',
        queryOrUrl: zc,
        pages: [1],
      });
    }
  }

  return [
    ...priority1SerperTasks,
    ...priority2DirectPortalTasks,
    ...priority3SerpTasks,
    ...priority4WebsiteTasks,
  ];
}
