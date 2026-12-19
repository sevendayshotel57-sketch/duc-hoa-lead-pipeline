export type PinterestGroupId =
  | 'POSTER_SOCIAL'
  | 'WARM_BEDROOM_BG'
  | 'MINIMAL_LINE_ICONS'
  | 'CUSTOM';

export type PinterestAspectFilter = 'ALL' | 'PORTRAIT' | 'LANDSCAPE' | 'SQUARE';

export type PinterestFolderMode = 'GROUP_FOLDERS' | 'KEYWORD_SUBFOLDERS';

export interface PinterestKeywordPreset {
  keyword: string;
  groupId: Exclude<PinterestGroupId, 'CUSTOM'>;
}

export interface PinterestGroupConfig {
  id: Exclude<PinterestGroupId, 'CUSTOM'>;
  folderName: string;
  defaultMinWidth: number;
  keywords: string[];
}

export type PinterestJobStatusState =
  | 'IDLE'
  | 'RUNNING'
  | 'STOPPING'
  | 'COMPLETED'
  | 'STOPPED'
  | 'ERROR';

export interface PinterestManifestItem {
  id: string;
  pinHash: string;
  pinId?: string;
  sha256: string;
  keyword: string;
  groupId: PinterestGroupId;
  folderName: string;
  relativePath: string;
  fileName: string;
  width: number;
  height: number;
  format: 'jpg' | 'png' | 'webp';
  bytes: number;
  sourceUrl: string;
  pinUrl?: string;
  title?: string;
  downloadedAt: string;
}

export interface PinterestManifestFile {
  version: 1;
  updatedAt: string;
  items: PinterestManifestItem[];
}

export interface PinterestStartRequest {
  outputRootDir?: string;
  selectedKeywords: string[];
  customKeywords?: string[];
  maxImagesPerKeyword: number;
  minWidth: number;
  minHeight?: number;
  aspectFilter: PinterestAspectFilter;
  folderMode: PinterestFolderMode;
  concurrency?: number;
  useHeadless?: boolean;
}

export interface PinterestStatusResponse {
  status: PinterestJobStatusState;
  outputRootDir: string;
  defaultOutputRootDir: string;
  currentKeyword: string;
  currentKeywordIndex: number;
  totalKeywords: number;
  totalDiscovered: number;
  totalDownloaded: number;
  totalSkippedDup: number;
  totalSkippedLowRes: number;
  totalSkippedAspect: number;
  totalFailed: number;
  keywordCounts: Record<string, number>;
  groupCounts: Record<string, number>;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
  chromeLoginOpen: boolean;
  logs: string[];
}

export interface PinterestGalleryResponse {
  outputRootDir: string;
  total: number;
  groupCounts: Record<string, number>;
  keywordCounts: Record<string, number>;
  items: PinterestManifestItem[];
}
