import type {
  PinterestGroupConfig,
  PinterestGroupId,
  PinterestKeywordPreset,
} from '@/types/pinterest';

export const CUSTOM_GROUP_FOLDER = '04-custom-keywords';

export const PINTEREST_KEYWORD_GROUPS: PinterestGroupConfig[] = [
  {
    id: 'POSTER_SOCIAL',
    folderName: '01-hotel-promo-posters',
    defaultMinWidth: 800,
    keywords: [
      'minimalist hotel social media post',
      'luxury hotel promo poster design',
      'cozy hotel room instagram post template',
      'hospitality marketing flyer dark aesthetic',
      'hotel booking ad creative minimalist',
      'boutique hotel promotional banner vertical',
      'hotel amenities icon poster layout',
      'business hotel room offer poster',
      'modern hotel staycation ad design',
      'dark moody hotel typography poster',
      'hotel special rate social media graphic',
      'clean sans serif hospitality poster',
      'hotel room price promotion template',
      'minimalist accommodation ad layout',
      'warm tone hotel marketing post',
    ],
  },
  {
    id: 'WARM_BEDROOM_BG',
    folderName: '02-warm-hotel-bedrooms',
    defaultMinWidth: 900,
    keywords: [
      'warm moody hotel bedroom photography',
      'hotel bedside lamp warm light closeup',
      'cozy minimalist hotel bed night lighting',
      'dark warm aesthetic hotel room interior',
      'modern hotel headboard sconce lighting',
      'white hotel pillows warm ambient light',
      'boutique hotel bedroom shadow negative space',
      'earth tone hotel bedroom evening mood',
      'warm brown minimalist bedroom interior',
      'luxury hotel bed corner angle shot',
      'soft warm lamp glow bedroom photography',
      'minimalist business hotel room cozy night',
      'hotel bed crisp white linen warm lamp',
      'moody dark wall bedroom interior photography',
      'ambient bedside lighting hotel aesthetic',
    ],
  },
  {
    id: 'MINIMAL_LINE_ICONS',
    folderName: '03-minimalist-line-icons',
    defaultMinWidth: 600,
    keywords: [
      'hotel amenities minimalist line icons',
      'hospitality thin stroke white icons',
      'minimalist hotel service pictogram set',
      'linear hotel facility icons',
      'thin line icon set hotel gym laundry',
    ],
  },
];

export const PINTEREST_KEYWORD_PRESETS: PinterestKeywordPreset[] =
  PINTEREST_KEYWORD_GROUPS.flatMap((group) =>
    group.keywords.map((keyword) => ({ keyword, groupId: group.id }))
  );

export const ALL_PRESET_PINTEREST_KEYWORDS: string[] = PINTEREST_KEYWORD_PRESETS.map(
  (item) => item.keyword
);

const KEYWORD_GROUP_LOOKUP = new Map<
  string,
  { groupId: Exclude<PinterestGroupId, 'CUSTOM'>; folderName: string; defaultMinWidth: number }
>();

for (const group of PINTEREST_KEYWORD_GROUPS) {
  for (const kw of group.keywords) {
    KEYWORD_GROUP_LOOKUP.set(kw.trim().toLowerCase(), {
      groupId: group.id,
      folderName: group.folderName,
      defaultMinWidth: group.defaultMinWidth,
    });
  }
}

export function resolveGroupForKeyword(keyword: string): {
  groupId: PinterestGroupId;
  folderName: string;
  defaultMinWidth: number;
} {
  const found = KEYWORD_GROUP_LOOKUP.get(keyword.trim().toLowerCase());
  if (found) {
    return found;
  }
  return {
    groupId: 'CUSTOM',
    folderName: CUSTOM_GROUP_FOLDER,
    defaultMinWidth: 800,
  };
}

export function slugifyKeyword(keyword: string): string {
  const normalized = keyword
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!normalized) {
    return 'pinterest-item';
  }
  return normalized.slice(0, 60).replace(/-+$/g, '') || 'pinterest-item';
}
