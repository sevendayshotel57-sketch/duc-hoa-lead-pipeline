export type ClusterCode =
  | 'CLUSTER_1_MY_HANH'
  | 'CLUSTER_2_DUC_HOA_HA'
  | 'CLUSTER_3_HUU_THANH';

export interface IndustrialZone {
  code: string;
  clusterCode: ClusterCode;
  name: string;
  asciiName: string;
  searchLocation: string;
  aliases: string[];
  subZones?: string[];
}

export interface IndustrialCluster {
  code: ClusterCode;
  name: string;
  shortName: string;
  zones: IndustrialZone[];
}

export const INDUSTRIAL_CLUSTERS: IndustrialCluster[] = [
  {
    code: 'CLUSTER_1_MY_HANH',
    name: 'Cụm 1 - Mỹ Hạnh & Đức Lập Hạ',
    shortName: 'Mỹ Hạnh & Đức Lập Hạ',
    zones: [
      {
        code: 'KCN_XUYEN_A',
        clusterCode: 'CLUSTER_1_MY_HANH',
        name: 'KCN Xuyên Á',
        asciiName: 'KCN Xuyen A',
        searchLocation: 'Đức Hòa, Long An, Vietnam',
        aliases: ['Khu công nghiệp Xuyên Á', 'Xuyen A Industrial Park', 'Xuyen A IP'],
      },
      {
        code: 'KCN_HOANG_GIA',
        clusterCode: 'CLUSTER_1_MY_HANH',
        name: 'KCN Hoàng Gia',
        asciiName: 'KCN Hoang Gia',
        searchLocation: 'Đức Hòa, Long An, Vietnam',
        aliases: ['Khu công nghiệp Hoàng Gia', 'Hoang Gia Industrial Park', 'Royal IP'],
      },
      {
        code: 'KCN_DUC_HOA_3',
        clusterCode: 'CLUSTER_1_MY_HANH',
        name: 'Tổ hợp KCN Đức Hòa III',
        asciiName: 'KCN Duc Hoa III',
        searchLocation: 'Đức Hòa, Long An, Vietnam',
        aliases: [
          'KCN Đức Hòa 3',
          'KCN Duc Hoa 3',
          'Duc Hoa III Industrial Park',
          'KCN Thái Hòa',
          'KCN Việt Hóa',
          'KCN Resco',
          'KCN Ánh Hồng',
          'KCN Hồng Đạt',
          'KCN Slico',
        ],
        subZones: [
          'Resco',
          'Việt Hóa',
          'Thái Hòa',
          'Ánh Hồng',
          'Hồng Đạt',
          'Slico',
          'Song Tân',
          'Liên Thành',
          'Long Việt',
          'Minh Ngân',
          'Cali Long Đức',
        ],
      },
    ],
  },
  {
    code: 'CLUSTER_2_DUC_HOA_HA',
    name: 'Cụm 2 - Đức Hòa Hạ & Đức Hòa Đông',
    shortName: 'Đức Hòa Hạ & Đức Hòa Đông',
    zones: [
      {
        code: 'KCN_TAN_DUC',
        clusterCode: 'CLUSTER_2_DUC_HOA_HA',
        name: 'KCN Tân Đức',
        asciiName: 'KCN Tan Duc',
        searchLocation: 'Đức Hòa, Long An, Vietnam',
        aliases: ['Khu công nghiệp Tân Đức', 'Tan Duc Industrial Park', 'Tan Duc IP'],
      },
      {
        code: 'KCN_TAN_DO',
        clusterCode: 'CLUSTER_2_DUC_HOA_HA',
        name: 'KCN Tân Đô',
        asciiName: 'KCN Tan Do',
        searchLocation: 'Đức Hòa, Long An, Vietnam',
        aliases: ['Khu công nghiệp Tân Đô', 'Tan Do Industrial Park', 'Tan Do IP'],
      },
      {
        code: 'KCN_HAI_SON',
        clusterCode: 'CLUSTER_2_DUC_HOA_HA',
        name: 'KCN Hải Sơn (và Hải Sơn - Đức Hòa Đông)',
        asciiName: 'KCN Hai Son',
        searchLocation: 'Đức Hòa, Long An, Vietnam',
        aliases: [
          'KCN Hải Sơn',
          'KCN Hải Sơn Đức Hòa Đông',
          'Hai Son Industrial Park',
          'Hai Son - Duc Hoa Dong',
        ],
      },
      {
        code: 'KCN_DUC_HOA_1',
        clusterCode: 'CLUSTER_2_DUC_HOA_HA',
        name: 'KCN Đức Hòa I - Hạnh Phúc',
        asciiName: 'KCN Duc Hoa I - Hanh Phuc',
        searchLocation: 'Đức Hòa, Long An, Vietnam',
        aliases: [
          'KCN Đức Hòa 1',
          'KCN Hạnh Phúc',
          'Duc Hoa I Industrial Park',
          'Hanh Phuc Industrial Park',
        ],
      },
      {
        code: 'KCN_NAM_THUAN',
        clusterCode: 'CLUSTER_2_DUC_HOA_HA',
        name: 'KCN Nam Thuận (Đại Lộc)',
        asciiName: 'KCN Nam Thuan',
        searchLocation: 'Đức Hòa, Long An, Vietnam',
        aliases: ['KCN Đại Lộc', 'Nam Thuan Industrial Park', 'Dai Loc Industrial Park'],
      },
    ],
  },
  {
    code: 'CLUSTER_3_HUU_THANH',
    name: 'Cụm 3 - Hựu Thạnh & Tân Phú',
    shortName: 'Hựu Thạnh & Tân Phú',
    zones: [
      {
        code: 'KCN_HUU_THANH',
        clusterCode: 'CLUSTER_3_HUU_THANH',
        name: 'KCN Hựu Thạnh (IDICO)',
        asciiName: 'KCN Huu Thanh IDICO',
        searchLocation: 'Đức Hòa, Long An, Vietnam',
        aliases: ['Khu công nghiệp Hựu Thạnh', 'IDICO Huu Thanh', 'Huu Thanh Industrial Park'],
      },
      {
        code: 'KCN_TRAN_ANH_TAN_PHU',
        clusterCode: 'CLUSTER_3_HUU_THANH',
        name: 'KCN Trần Anh - Tân Phú',
        asciiName: 'KCN Tran Anh Tan Phu',
        searchLocation: 'Đức Hòa, Long An, Vietnam',
        aliases: ['KCN Tân Phú', 'Tran Anh Tan Phu Industrial Park', 'Khu công nghiệp Trần Anh Tân Phú'],
      },
    ],
  },
];

export const ALL_ZONES: IndustrialZone[] = INDUSTRIAL_CLUSTERS.flatMap((cluster) => cluster.zones);

export const ZONE_MAP: Record<string, IndustrialZone> = Object.fromEntries(
  ALL_ZONES.map((zone) => [zone.code, zone])
);

export function getZoneByCode(code: string): IndustrialZone | undefined {
  return ZONE_MAP[code];
}

export const DEFAULT_MAPS_KEYWORDS: string[] = [
  'Công ty',
  'Nhà máy',
  'Factory',
  'Co., Ltd',
  'Logistics',
  'Bao bì',
  'Cơ khí',
  'May mặc',
  'Nhựa',
  'Thực phẩm',
];

export const COMPANY_STOP_WORDS: string[] = [
  'Công ty TNHH',
  'TNHH',
  'MTV',
  'Một thành viên',
  'Cổ phần',
  'CP',
  'CN',
  'Chi nhánh',
  'Nhà máy',
  'Xưởng',
  'Lô',
  'Đường số',
  'KCN',
  'Khu công nghiệp',
  'Co., Ltd',
  'JSC',
  'Company Limited',
];

export const P1_MANAGER_TITLES: string[] = [
  'CEO',
  'Founder',
  'Co-Founder',
  'Owner',
  'President',
  'Chairman',
  'Director',
  'Deputy Director',
  'General Manager',
  'GM',
  'Plant Manager',
  'Factory Manager',
  'Operations Manager',
  'Manager',
  'Head of',
  'Lead',
  'Team Lead',
  'Supervisor',
  'Chief',
  'Giám đốc',
  'Phó giám đốc',
  'Tổng giám đốc',
  'Trưởng phòng',
  'Phó phòng',
  'Quản lý',
  'Quản đốc',
  'HR Manager',
  'Admin Manager',
  'Purchasing Manager',
  'Kế toán trưởng',
];

export const P2_OFFICE_TITLES: string[] = [
  'Executive',
  'Specialist',
  'Officer',
  'Coordinator',
  'Staff',
  'Accountant',
  'HR',
  'Admin',
  'Purchasing',
  'Procurement',
  'Sales',
  'Marketing',
  'Logistics',
  'Import Export',
  'Merchandising',
  'Planner',
  'Engineer',
  'Chuyên viên',
  'Nhân viên văn phòng',
  'Kế toán',
  'Hành chính',
  'Nhân sự',
  'Thu mua',
  'Xuất nhập khẩu',
];

export const EXCLUDED_TITLES: string[] = [
  'Intern',
  'Thực tập sinh',
  'Student',
  'Sinh viên',
  'Worker',
  'Công nhân',
  'Driver',
  'Tài xế',
  'Security',
  'Bảo vệ',
  'Former',
  'Ex-',
  'LinkedIn Member',
];
