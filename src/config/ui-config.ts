export const APP_FEATURES = {
  defaultMaxPages: 5,
  minMaxPages: 1,
  maxMaxPages: 50,
  websiteBatchSize: 25,
  verifyBatchSize: 50,
  maxSubpages: 5,
  directoryConcurrency: 6,
  websiteConcurrency: 24,
  verifyConcurrency: 15,
  maxHtmlBytes: 220 * 1024,
} as const;

export type TurboSpeedProfileId = 'STANDARD' | 'TURBO' | 'MAX_THROUGHPUT';

export interface TurboSpeedProfileConfig {
  id: TurboSpeedProfileId;
  label: string;
  shortLabel: string;
  description: string;
  websiteConcurrency: number;
  pageConcurrency: number;
  detailConcurrency: number;
  corpVerifyConcurrency: number;
  gmailVerifyConcurrency: number;
}

export type Tv247PaceModeId = 'SINGLE_MACHINE' | 'MULTI_MACHINE_SAFE';

export interface Tv247PaceModeConfig {
  id: Tv247PaceModeId;
  label: string;
  description: string;
}

export const TV247_PACE_MODES: Record<Tv247PaceModeId, Tv247PaceModeConfig> = {
  SINGLE_MACHINE: {
    id: 'SINGLE_MACHINE',
    label: 'Nhịp chuẩn 1 máy (Tối đa 2 luồng TV247 + 32/50 luồng Website)',
    description:
      'Khóa tối đa 2 kết nối đồng thời có giãn nhịp 450-850ms tới trangvang247.com, vẫn cào tối đa 15/32/50 website song song.',
  },
  MULTI_MACHINE_SAFE: {
    id: 'MULTI_MACHINE_SAFE',
    label: 'An toàn Đa máy chung Wi-Fi (1 luồng TV247 giãn nhịp chống 502 + 32/50 luồng Website)',
    description:
      'Khuyên dùng khi bật 2-5 máy chung mạng IP WAN: đi từng trang tuần tự cách 1.1-1.8s để tránh quá tải HTTP 502 trên trangvang247.com.',
  },
};

export const TURBO_SPEED_PROFILES: Record<TurboSpeedProfileId, TurboSpeedProfileConfig> = {
  STANDARD: {
    id: 'STANDARD',
    label: 'Mức 1: Tiêu chuẩn - Máy yếu (15 luồng Website)',
    shortLabel: 'Máy yếu (15 luồng Web)',
    description: 'Nhẹ CPU và băng thông (15 luồng Website độc lập, Làn 1 khóa 1-2 luồng chống 502).',
    websiteConcurrency: 15,
    pageConcurrency: 2,
    detailConcurrency: 2,
    corpVerifyConcurrency: 10,
    gmailVerifyConcurrency: 2,
  },
  TURBO: {
    id: 'TURBO',
    label: 'Mức 2: Turbo Mặc định (32 luồng Website)',
    shortLabel: 'Turbo (32 luồng Web)',
    description:
      'Gối đầu 3 làn bất đối xứng: Làn 1 điều tiết 1-2 luồng chống 502, Làn 2 chạy 32 luồng Website.',
    websiteConcurrency: 32,
    pageConcurrency: 2,
    detailConcurrency: 2,
    corpVerifyConcurrency: 15,
    gmailVerifyConcurrency: 2,
  },
  MAX_THROUGHPUT: {
    id: 'MAX_THROUGHPUT',
    label: 'Mức 3: Tối đa công suất - Máy mạnh (50 luồng Website)',
    shortLabel: 'Tối đa (50 luồng Web)',
    description:
      'Tốc độ cào 50 luồng Website song song cho máy khỏe, Làn 1 vẫn giữ nhịp an toàn chống 502.',
    websiteConcurrency: 50,
    pageConcurrency: 2,
    detailConcurrency: 2,
    corpVerifyConcurrency: 20,
    gmailVerifyConcurrency: 2,
  },
};

export const PRIORITY_REGION_CODES = [
  'ho-chi-minh',
  'tay-ninh',
  'dong-nai',
  'ha-noi',
  'da-nang',
  'can-tho',
  'hai-phong',
  'bac-ninh',
] as const;

export const UI_CONFIG = {
  app: {
    title: 'TrangVang247 Multi-Domain Live Email Pipeline',
    subtitle:
      'Quét doanh nghiệp từ trangvang247.com -> Mở Website doanh nghiệp -> Hợp nhất Email tên miền công ty & @gmail.com -> Xác thực MX/ESMTP đa tên miền & Catch-All',
    metaTitle: 'TrangVang247 Live Email Pipeline | Email Công Ty & Gmail Doanh Nghiệp',
    metaDescription:
      'Thu thập website doanh nghiệp từ trangvang247.com, đồng bộ 100% Email tên miền công ty và @gmail.com, kiểm tra DNS MX + Port 25 + Catch-All và xuất CSV/Excel.',
  },
  funnel: {
    title: 'Phễu Chuyển Đổi Thực Tế (TrangVang247 -> Website -> Email Khả Dụng)',
    step1Title: '1. Doanh nghiệp đã quét',
    step1SubPrefix: 'Đợt chạy:',
    step2Title: '2. Có Website riêng',
    step2RateSuffix: 'tỷ lệ có Web',
    step3Title: '3. Tổng Email thu được',
    step3SubCorp: 'Email công ty',
    step3SubGmail: '@gmail.com',
    step3SubOther: 'Khác:',
    step4Title: '4. Email Khả Dụng (Sống + MX OK)',
    step4SubLivePrefix: '250 OK:',
    step4SubMxPrefix: 'Catch-All/MX:',
    step4SubDeadPrefix: 'Chết:',
    refreshBtn: 'Làm mới',
    exportCsvBtn: 'Xuất CSV (BOM)',
    exportXlsxBtn: 'Xuất Excel (.xlsx)',
  },
  tabs: {
    harvest: '1. Quét TrangVang247 & Website',
    companies: '2. Đối Chứng Doanh Nghiệp & Website',
    gmails: '3. Kho Email Doanh Nghiệp & Xuất File',
  },
  harvest: {
    taxonomyTitle: 'Bước 1: Chọn Khu vực & Danh mục từ trangvang247.com',
    syncTaxonomyBtn: 'Đồng bộ lại Khu vực & Danh mục từ trangvang247.com',
    syncingTaxonomyBtn: 'Đang đồng bộ danh mục...',
    regionSearchPlaceholder: 'Tìm nhanh tỉnh / thành phố...',
    categorySearchPlaceholder: 'Tìm nhanh ngành nghề...',
    regionsLabel: 'Khu vực (Tỉnh / Thành phố - chọn 1 hoặc nhiều)',
    categoriesLabel: 'Danh mục ngành nghề (chọn 1 hoặc nhiều)',
    selectAllBtn: 'Chọn tất cả',
    clearSelectBtn: 'Bỏ chọn',
    quickPresetsLabel: 'Chọn nhanh khu vực trọng điểm:',
    keywordLabel: 'Lọc từ khóa Quận/Huyện/KCN hoặc tên công ty (tùy chọn - param q)',
    keywordPlaceholder: 'Ví dụ: Đức Hòa, Bình Chánh, Quận 1, KCN Tân Đức...',
    directUrlLabel:
      'Hoặc dán trực tiếp URL danh sách từ trangvang247.com (mỗi dòng 1 URL, ưu tiên nếu nhập)',
    directUrlPlaceholder:
      'Ví dụ:\nhttps://trangvang247.com/ho-chi-minh/xay-dung\nhttps://trangvang247.com/tay-ninh',
    maxPagesLabel: 'Số trang tối đa mỗi tổ hợp (mỗi trang 20 doanh nghiệp):',
    chromeSectionLabel:
      'Mở Chrome thật cổng 9222 để quan sát trực tiếp quá trình vào trangvang247.com & Website doanh nghiệp (Profile lưu tại thư mục tạm OS - 0MB rác dự án)',
    chromeStatusOpen: 'Chrome 9222 đang mở (Profile tạm)',
    chromeStatusClosed: 'Đang dùng HTTP Fetch siêu nhanh (0MB ổ cứng)',
    closeChromeBtn: 'Đóng & Xóa Chrome tạm',
    previewBtn: 'Xem Thử 1 Trang Đầu (Preview Không Lưu DB)',
    previewingBtn: 'Đang tải thử trang 1...',
    runFullBtn:
      'Chạy Trọn Luồng Tự Động: Quét TrangVang247 -> Vào Website Lấy Email -> Kiểm Tra Sống',
    crawlPendingBtn: 'Chỉ Cào Tiếp Các Website Đang Chờ (PENDING)',
    pauseBtn: 'Tạm dừng',
    resumeBtn: 'Tiếp tục',
    stopBtn: 'Dừng hẳn',
    progressIdle: 'Sẵn sàng thực thi',
    progressPreviewDone: 'Kết quả xem thử trang đầu (chưa ghi vào Database)',
    previewCols: {
      company: 'Tên doanh nghiệp',
      regionCategory: 'Khu vực / Danh mục',
      website: 'Website bóc được',
      contact: 'Điện thoại / Email TV247',
      source: 'Nguồn bóc Website',
    },
    logsTitle: 'Nhật ký thực thi trực tiếp',
    logsEmpty:
      'Chưa có nhật ký. Hãy chọn Khu vực và Danh mục (hoặc dán URL trangvang247.com) rồi bấm "Xem Thử 1 Trang Đầu" hoặc "Chạy Trọn Luồng Tự Động".',
    turbo: {
      panelTitle: 'Cấu Hình Động Cơ Turbo Streaming (Bất Đối Xứng Chống 502 + Gối Đầu 3 Làn)',
      speedLabel: 'Tốc độ Làn 2 (Website doanh nghiệp):',
      paceLabel: 'Nhịp quét Làn 1 (TrangVang247 chống HTTP 502):',
      earlyExitLabel: 'Cắt sớm trang con ngay khi trang chủ đã có Email (Tăng tốc gấp 4 lần)',
      skipVerifyLabel:
        'Chế độ Máy Vệ Tinh: Bỏ qua kiểm tra Sống/Chết khi cào (Để dành sang bước sau hoặc gửi về Máy Chính)',
      gaugeTitle: 'Đồng Hồ Tốc Độ & Trạng Thái 3 Làn Turbo',
      websitesPerMinLabel: 'Website / phút',
      emailsPerMinLabel: 'Email / phút',
      verifiedPerMinLabel: 'Xác thực / phút',
      elapsedLabel: 'Thời gian chạy',
      lane1Label: 'Làn 1 (TrangVang247 Producer)',
      lane2Label: 'Làn 2 (Website Worker Pool)',
      lane3Label: 'Làn 3 (Xác thực Sống 2 Làn)',
      lane3BypassedText: 'Đang tắt kiểm tra (Chế độ Máy Vệ Tinh)',
      stateLabels: {
        IDLE: 'Sẵn sàng',
        RUNNING: 'Đang chạy Turbo Streaming',
        PAUSED: 'Đang tạm dừng',
        STOPPING: 'Đang dừng và lưu bộ đệm SQLite...',
        COMPLETED: 'Hoàn tất Turbo Streaming',
        STOPPED: 'Đã dừng an toàn',
        ERROR: 'Gặp lỗi khi chạy',
      } as Record<string, string>,
    },
    tv247Health: {
      checkBtn: 'Kiểm tra kết nối TrangVang247',
      checkingBtn: 'Đang kiểm tra TV247...',
      statusLabels: {
        ONLINE: 'TrangVang247: Ổn định',
        SLOW: 'TrangVang247: Phản hồi chậm',
        UPSTREAM_502: 'TrangVang247: Đang lỗi Gateway 502',
      } as Record<string, string>,
    },
  },
  companies: {
    title: 'Đối Chứng Doanh Nghiệp TrangVang247 -> Trạng Thái Cào Website',
    searchPlaceholder: 'Tìm tên công ty, domain, email tên miền, số điện thoại...',
    filterRegion: 'Lọc Khu vực',
    filterCategory: 'Lọc Danh mục',
    filterStatus: 'Trạng thái cào Web',
    allOption: 'Tất cả',
    empty: 'Chưa có doanh nghiệp nào khớp bộ lọc hiện tại.',
    openTv247Btn: 'TrangVang247',
    openWebBtn: 'Mở Website',
    subpagesLabel: 'Trang con:',
    workEmailsLabel: 'Email tên miền:',
    cols: {
      company: 'Doanh nghiệp & Địa chỉ',
      regionCategory: 'Khu vực & Ngành',
      website: 'Website gốc & Link TV247',
      crawlResult: 'Kết quả cào HTTP & Trang con',
      emailsFound: 'Email công ty & Gmail thu được',
    },
  },
  gmails: {
    title: 'Kho Email Doanh Nghiệp & @gmail.com Hợp Nhất',
    searchPlaceholder: 'Tìm Email, tên miền, tên công ty, địa chỉ, website, SĐT...',
    filterEmailType: 'Loại Email',
    filterRegion: 'Lọc Khu vực',
    filterCategory: 'Lọc Danh mục',
    filterStatus: 'Trạng thái xác thực',
    filterOrigin: 'Nguồn bắt',
    allOption: 'Tất cả',
    emailTypeOptions: [
      { code: 'ALL', label: 'Tất cả Email (Email công ty + @gmail.com)' },
      { code: 'CORPORATE', label: 'Chỉ Email tên miền công ty (@tencongty.vn, .com...)' },
      { code: 'GMAIL', label: 'Chỉ @gmail.com' },
      { code: 'OTHER_PROVIDER', label: 'Yahoo / Outlook / Khác' },
    ],
    statusOptions: [
      { code: 'ALL_USABLE', label: 'Tất cả Email khả dụng (Loại trừ Email chết)' },
      { code: 'LIVE', label: 'Chỉ Email SỐNG xác thực 250 OK' },
      { code: 'CATCH_ALL_OR_MX', label: 'Máy chủ công ty Catch-All / Có MX sống' },
      { code: 'UNVERIFIED', label: 'Chưa kiểm tra / Tạm hoãn' },
      { code: 'DEAD', label: 'Email Chết / Tên miền lỗi' },
    ],
    originOptions: [
      { code: 'ALL', label: 'Tất cả nguồn' },
      { code: 'COMPANY_WEBSITE', label: 'Từ Website doanh nghiệp' },
      { code: 'TV247_DIRECT', label: 'Trực tiếp trên TrangVang247' },
      { code: 'MULTI_MACHINE_IMPORT', label: 'Nhập gộp từ máy khác' },
    ],
    backfillBtn: 'Đồng bộ Email công ty từ dữ liệu cũ',
    backfillingBtn: 'Đang đồng bộ Email công ty...',
    copyBtn: 'Sao chép danh sách Email đang lọc',
    copiedBtn: 'Đã sao chép',
    verifyPendingBtn: 'Kiểm tra Sống/Chết Email chưa xác thực',
    reverifyAllBtn: 'Kiểm tra lại toàn bộ',
    verifyingBtn: 'Đang kiểm tra DNS MX & Port 25...',
    exportCsvBtn: 'Xuất CSV (UTF-8 BOM)',
    exportXlsxBtn: 'Xuất Excel (.xlsx)',
    empty: 'Chưa có địa chỉ Email nào khớp bộ lọc hiện tại.',
    cols: {
      gmail: 'Địa chỉ Email & Loại',
      verify: 'Xác thực MX / ESMTP',
      company: 'Doanh nghiệp & Khu vực',
      contact: 'SĐT & Địa chỉ',
      source: 'Trang nguồn tìm thấy',
    },
    batchesTitle: 'Lịch Sử Các Đợt Quét (ScrapeBatch) & Rollback An Toàn',
    batchesEmpty: 'Chưa có đợt chạy nào.',
    dryRunBtn: 'Xem trước Rollback',
    confirmRollbackBtn: 'Xác nhận xóa đợt chạy này',
    cancelRollbackBtn: 'Hủy',
    batchCols: {
      id: 'Mã đợt chạy',
      scope: 'Khu vực x Danh mục',
      counts: 'DN / Web / Email',
      status: 'Trạng thái',
      createdAt: 'Thời gian',
      action: 'Hoàn tác',
    },
  },
  statusLabels: {
    emailType: {
      CORPORATE: 'Email Công Ty',
      GMAIL: 'Gmail',
      OTHER_PROVIDER: 'Yahoo/Outlook',
    } as Record<string, string>,
    emailTypeExport: {
      CORPORATE: 'Email doanh nghiệp',
      GMAIL: 'Gmail',
      OTHER_PROVIDER: 'Khác',
    } as Record<string, string>,
    webCrawlStatus: {
      PENDING: 'Chờ cào Website',
      CRAWLING: 'Đang cào...',
      DONE_HAS_GMAIL: 'Thu được @gmail.com',
      DONE_WORK_EMAIL_ONLY: 'Đã lấy Email công ty',
      DONE_NO_EMAIL: 'Web sống - Không có email',
      WEB_DEAD: 'Web chết / Lỗi kết nối',
      NO_WEBSITE: 'Không có Website trên TV247',
      SOCIAL_SKIPPED: 'Bỏ qua MXH / Sàn TMĐT',
    } as Record<string, string>,
    verifyStatus: {
      LIVE: 'SỐNG 100% (250 OK)',
      CATCH_ALL: 'Catch-All (MX nhận mọi thư)',
      SYNTAX_MX_OK: 'MX sống (Chặn ping trực tiếp)',
      TEMP_DEFERRED: 'Tạm hoãn (4xx)',
      DEAD: 'CHẾT / Lỗi tên miền',
      UNVERIFIED: 'Chưa kiểm tra',
    } as Record<string, string>,
    foundOrigin: {
      COMPANY_WEBSITE: 'Website công ty',
      TV247_DIRECT: 'TrangVang247 trực tiếp',
      MULTI_MACHINE_IMPORT: 'Nhập gộp đa máy',
    } as Record<string, string>,
    batchStatus: {
      RUNNING: 'Đang chạy',
      COMPLETED: 'Hoàn tất',
      STOPPED: 'Đã dừng',
      ROLLED_BACK: 'Đã Rollback',
    } as Record<string, string>,
  },
  exportColumns: {
    email: 'Địa chỉ Email',
    emailType: 'Loại Email',
    emailDomain: 'Tên miền Email',
    verifyStatus: 'Trạng thái xác thực',
    verifyNote: 'Ghi chú máy chủ Mail',
    companyName: 'Tên doanh nghiệp',
    regionName: 'Khu vực',
    categoryName: 'Danh mục ngành nghề',
    phone: 'Số điện thoại',
    address: 'Địa chỉ',
    websiteUrl: 'Website doanh nghiệp',
    foundOnUrl: 'Trang nguồn tìm thấy',
    createdAt: 'Thời gian thu thập',
  },
  importMerge: {
    toggleBtn: 'Tổng Hợp File Excel / CSV Từ Máy Khác',
    panelTitle: 'Nhập & Hợp Nhất Dữ Liệu Đa Máy (Smart Merge - Bảo Toàn 100% Dữ Liệu Cũ)',
    dropzoneTitle: 'Kéo thả nhiều file .xlsx, .xls, .csv vào đây hoặc bấm để chọn file',
    dropzoneHint: 'Hỗ trợ chọn cùng lúc nhiều file và tự động đọc tất cả các Sheet hợp lệ.',
    selectedFilesLabel: 'Các file đã chọn:',
    sourceMachineLabel: 'Tên máy nguồn / Ghi chú đợt gộp (tùy chọn):',
    sourceMachinePlaceholder: 'Ví dụ: May-02-HCM (để trống sẽ lấy theo tên file đầu tiên)',
    markWebsitesLabel:
      'Tự động đánh dấu Website trong file là đã quét để máy này không cào trùng lại',
    previewBtn: '1. Phân Tích & Đối Soát Trước Khi Gộp (Dry-run)',
    previewingBtn: 'Đang đọc file & đối soát...',
    reportTitle: 'Báo Cáo Đối Soát Dữ Liệu Trước Khi Gộp',
    statRowsRead: 'Tổng dòng đọc được',
    statNewEmails: 'Email MỚI sẽ thêm vào kho',
    statUpgrade: 'Email TRÙNG được nâng cấp Sống / bù SĐT',
    statSkip: 'Email TRÙNG giữ nguyên (Bỏ qua)',
    statWebsites: 'Website mới đánh dấu đã quét',
    detectedColsLabel: 'Các cột tự động nhận diện được:',
    sampleTableTitle: 'Xem trước 8 dòng mẫu đầu tiên:',
    commitBtn: '2. Xác Nhận Gộp Vào Cơ Sở Dữ Liệu Máy Chính',
    committingBtn: 'Đang gộp theo lô 200 dòng...',
    cancelBtn: 'Hủy Bỏ',
    clearFilesBtn: 'Chọn lại file',
    verifyImportedBtn: 'Kiểm tra Sống/Chết ngay cho các Email mới nhập chưa xác thực',
    verifyingImportedBtn: 'Đang kiểm tra lô mới nhập...',
    actionBadges: {
      NEW: 'THÊM MỚI',
      UPGRADE: 'NÂNG CẤP / BÙ DỮ LIỆU',
      SKIP: 'GIỮ NGUYÊN',
    } as Record<string, string>,
  },
  messages: {
    taxonomySynced: 'Đã đồng bộ xong Khu vực và Danh mục mới nhất từ trangvang247.com.',
    previewLoaded: 'Đã tải xong dữ liệu xem thử trang đầu từ trangvang247.com.',
    fullPipelineDone: 'Hoàn tất trọn luồng Quét TrangVang247 -> Website -> Kiểm tra Email sống.',
    crawlPendingDone: 'Hoàn tất cào bổ sung các Website đang chờ.',
    verifyDone: 'Hoàn tất kiểm tra hộp thư Email qua DNS MX & ESMTP Port 25.',
    backfillDone: 'Đã đồng bộ xong Email tên miền công ty từ dữ liệu Website đã quét.',
    importPreviewDone: 'Đã phân tích và đối soát xong các file từ máy khác (chưa ghi vào DB).',
    importCommitDone: 'Đã gộp dữ liệu từ máy khác vào kho máy chính thành công.',
    stoppedRun: 'Đã gửi lệnh dừng khẩn cấp tiến trình.',
    chromeClosed: 'Đã đóng cửa sổ Chrome 9222 và xóa sạch thư mục tạm ngoài dự án.',
    copiedGmails: 'Đã sao chép danh sách Email đang lọc vào bộ nhớ tạm.',
    rollbackDone: 'Đã hoàn tác đợt chạy an toàn.',
  },
  errors: {
    missingInput:
      'Vui lòng chọn ít nhất 1 Khu vực / Danh mục hoặc dán tối thiểu 1 URL trangvang247.com.',
    noPendingWebsites: 'Không còn website nào ở trạng thái Chờ cào (PENDING).',
    noImportFilesSelected: 'Vui lòng chọn ít nhất 1 file .xlsx, .xls hoặc .csv trước khi phân tích.',
    networkError: 'Không thể kết nối máy chủ. Vui lòng thử lại.',
    genericError: 'Đã xảy ra lỗi khi xử lý yêu cầu.',
    invalidUrl: 'URL không hợp lệ hoặc không thuộc trangvang247.com.',
  },
} as const;
