export type EporchaEndpointType =
  | 'mouza-vittik-khatian'
  | 'mouza-vittik-dag'
  | 'survey-khatian'
  | 'namjari-khatian'
  | 'mouza-map'
  | 'khatian-index';

export type EporchaDocType =
  | 'MOUZA_KHATIAN_BOOK'
  | 'MOUZA_DAG_BOOK'
  | 'SURVEY_KHATIAN'
  | 'NAMJARI_KHATIAN'
  | 'MOUZA_MAP'
  | 'KHATIAN_INDEX';

export type SurveyType = 'CS' | 'SA' | 'RS' | 'BS' | 'MUTATION';

export interface BookStyleConfig {
  layout: 'new' | 'old';
  colorMode: 'color' | 'bw';
}

export interface MouzaNode {
  id: string;
  jlNo: string;
  nameEn: string;
  nameBn: string;
  unionNameEn: string;
  unionNameBn: string;
  availableSurveys: SurveyType[];
  estimatedKhatians: number;
  estimatedDags: number;
  mapSheets: number[];
}

export interface UpazilaNode {
  id: string;
  nameEn: string;
  nameBn: string;
  eporchaSlug: string;
  bbsCode?: string;
  districtBbsCode?: string;
  mouzas: MouzaNode[];
}

export interface DistrictNode {
  id: string;
  code: string;
  nameEn: string;
  nameBn: string;
  eporchaSlug: string;
  upazilas: UpazilaNode[];
}

export interface DivisionNode {
  id: string;
  nameEn: string;
  nameBn: string;
  eporchaSlug: string;
  districts: DistrictNode[];
}

export type GeoSourceStatus =
  | 'LIVE_SOURCE'
  | 'LOCAL_DATASET'
  | 'CACHED'
  | 'STALE'
  | 'UNVERIFIED'
  | 'FAILED'
  | 'NOT_FOUND';

export type TaskStatus =
  | 'QUEUED'
  | 'FETCHING_EPORCHA_TECH'
  | 'MAGIC_BYTE_VERIFIED'
  | 'CACHED_INDEXEDDB'
  | 'HTML_INDEX_EXTRACTED'
  | 'CORS_BRIDGE_REQUIRED'
  | 'NOT_AVAILABLE_ON_EPORCHA_TECH'
  | 'FAILED_RETRY'
  | 'PERMANENT_FAILURE'
  | 'PAUSED'
  | 'CANCELLED';

export type TransportMode =
  | 'CAPACITOR_NATIVE_HTTP'
  | 'SERVER_EXPRESS_RELAY'
  | 'TERMUX_LOCAL_PROXY'
  | 'CLOUDFLARE_WORKER_PROXY'
  | 'DIRECT_BROWSER_FETCH';

export interface QueueTask {
  id: string;
  endpointType: EporchaEndpointType;
  docType: EporchaDocType;
  divisionNameEn: string;
  districtNameEn: string;
  districtNameBn: string;
  upazilaNameEn: string;
  upazilaNameBn: string;
  unionNameEn: string;
  unionNameBn: string;
  mouzaId: string;
  mouzaJlNo: string;
  mouzaNameEn: string;
  mouzaNameBn: string;
  surveyType: SurveyType;
  bookStyle?: BookStyleConfig;
  khatianNo?: string;
  mapSheetNo?: number;
  batchIndex?: number;
  batchTotal?: number;
  batchSize?: number;
  fileName: string;
  targetUrl: string;
  finalUrl?: string;
  mimeType?: string;
  status: TaskStatus;
  httpStatus?: number;
  latencyMs?: number;
  byteLength?: number;
  magicBytesHex?: string;
  sha256?: string;
  pdfVerified: boolean;
  headerValid?: boolean;
  structurallyValid?: boolean;
  checksumRecorded?: boolean;
  sourceVerified?: boolean;
  officiallyAuthentic?: boolean;
  extractedRowCount?: number;
  transportUsed?: TransportMode;
  errorMessage?: string;
  retrievedAt?: string;
  createdAt: string;
  updatedAt: string;
  retryCount: number;
}

export interface BinaryValidationResult {
  isValidPdf: boolean;
  headerValid?: boolean;
  structurallyValid?: boolean;
  checksumRecorded?: boolean;
  sha256?: string;
  byteLength: number;
  magicBytesHex: string;
  isHtmlPayload: boolean;
  isJsonPayload: boolean;
  extractedRecords: KhatianRecord[];
  diagnosticReason: string;
}

export interface KhatianRecord {
  recordId: string;
  districtName: string;
  upazilaName: string;
  unionName: string;
  mouzaNameEn: string;
  mouzaNameBn: string;
  mouzaJlNo: string;
  surveyType: SurveyType;
  khatianNo: string;
  ownerName: string;
  fatherName?: string;
  ownerAddress?: string;
  sharePortion?: string;
  dagNo: string;
  totalLandAcres: string;
  sourceUrl: string;
  extractedAt: string;
}

export interface InheritanceHeirRecord {
  heirId: string;
  certificateId: string;
  heirName: string;
  fatherOrHusbandName: string;
  relation: string;
  sharePortion?: string;
  nidOrNotes?: string;
}

export interface InheritanceCertificate {
  certificateId: string;
  certificateTitle: string;
  fileName: string;
  fileType: 'JSON' | 'CSV' | 'EXCEL' | 'TEXT' | 'HTML' | 'PDF_TEXT' | 'MANUAL';
  deceasedName: string;
  deceasedFatherName?: string;
  issuingAuthority?: string;
  uploadedAt: string;
  heirs: InheritanceHeirRecord[];
}

export interface BulkInheritanceImportWarning {
  sheetName: string;
  rowNumber: number;
  heirName: string;
  reason: string;
}

export interface BulkInheritanceImportResult {
  certificates: InheritanceCertificate[];
  sheetCount: number;
  totalRowsScanned: number;
  importedHeirCount: number;
  skippedRowCount: number;
  missingFatherWarningCount: number;
  warnings: BulkInheritanceImportWarning[];
}

export interface GeoRecordInventoryGroup {
  groupKey: string;
  geographicalName: string;
  districtName: string;
  upazilaName: string;
  unionName: string;
  mouzaNameEn: string;
  mouzaNameBn: string;
  mouzaJlNo: string;
  surveys: SurveyType[];
  downloadedFileCount: number;
  khatianRecordCount: number;
  records: KhatianRecord[];
  downloadedFiles: QueueTask[];
}

export type InheritanceMatchType =
  | 'EXACT_NAME_AND_FATHER'
  | 'FUZZY_NAME_AND_FATHER'
  | 'DECEASED_AND_FATHER'
  | 'PARTIAL_NAME_ONLY';

export type MatchCategory = 'CONFIRMED' | 'PARTIAL' | 'UNRESOLVED';

export type NameDiffTag =
  | 'EXACT'
  | 'HONORIFIC_ONLY'
  | 'SPELLING_VARIATION'
  | 'MIDDLE_NAME_OMISSION'
  | 'TOKEN_MISMATCH';

export interface NameDiffSegment {
  text: string;
  status: 'MATCHED' | 'VARIATION' | 'MISSING' | 'EXTRA' | 'HONORIFIC';
}

export interface FieldNameDiff {
  tag: NameDiffTag;
  hasDiscrepancy: boolean;
  summary: string;
  recordTokens: NameDiffSegment[];
  certificateTokens: NameDiffSegment[];
}

export interface MatchDiscrepancyReport {
  overallSeverity: 'NONE' | 'LOW' | 'REVIEW';
  discrepancyCount: number;
  summaryLabel: string;
  personDiff: FieldNameDiff;
  fatherDiff: FieldNameDiff;
}

export interface InheritanceMatchResult {
  matchId: string;
  geographicalName: string;
  districtName: string;
  upazilaName: string;
  unionName: string;
  mouzaNameEn: string;
  mouzaNameBn: string;
  mouzaJlNo: string;
  surveyType: SurveyType;
  khatianNo: string;
  dagNo: string;
  totalLandAcres: string;
  recordId: string;
  recordOwnerName: string;
  recordFatherName: string;
  certificateId: string;
  certificateTitle: string;
  deceasedName: string;
  matchedRole: 'HEIR' | 'DECEASED';
  matchedPersonName: string;
  matchedFatherName: string;
  relation: string;
  sharePortion: string;
  matchScore: number;
  matchType: InheritanceMatchType;
  matchCategory?: MatchCategory;
  matchCategoryReason?: string;
  nameSimilarityPct?: number;
  fatherSimilarityPct?: number;
  levenshteinEditDistance?: number;
  diffReport?: MatchDiscrepancyReport;
  sourceUrl: string;
}

export interface PotentialMatchGroup {
  groupId: string;
  category: MatchCategory;
  subjectName: string;
  subjectFatherName: string;
  subjectRole: 'HEIR' | 'DECEASED';
  certificateId: string;
  certificateTitle: string;
  deceasedName: string;
  relation: string;
  sharePortion: string;
  bestScore: number;
  minLevenshteinDistance: number;
  matchedRecordCount: number;
  totalLandAcresSum: string;
  matches: InheritanceMatchResult[];
}

export type UnresolvedReason =
  | 'NO_KHATIAN_CANDIDATE'
  | 'FATHER_NAME_CONFLICT'
  | 'LOW_FUZZY_SCORE'
  | 'MISSING_FATHER_FIELD'
  | 'UNCLAIMED_KHATIAN_RECORD';

export interface UnresolvedInheritanceItem {
  unresolvedId: string;
  itemSource: 'CERTIFICATE_SUBJECT' | 'KHATIAN_RECORD';
  reason: UnresolvedReason;
  reasonLabel: string;
  subjectName: string;
  subjectFatherName: string;
  certificateId?: string;
  certificateTitle?: string;
  deceasedName?: string;
  relation?: string;
  geographicalName?: string;
  surveyType?: SurveyType;
  khatianNo?: string;
  dagNo?: string;
  totalLandAcres?: string;
  bestCandidateName?: string;
  bestCandidateFather?: string;
  bestCandidateKhatian?: string;
  bestScore?: number;
  levenshteinDistance?: number;
  sourceUrl?: string;
}

export interface AutoMatchOptions {
  similarityThreshold?: number; // defaults to 90 (> 90% similarity)
  selectedGroupKeys?: string[];
  enableAutoMatch?: boolean;
}

export interface AutoMatchEvaluationSummary {
  totalEvaluated: number;
  autoMatchedCount: number;
  promotedToConfirmedCount: number;
  confirmedCount: number;
  partialCount: number;
  unresolvedCount: number;
  thresholdApplied: number;
}

export interface AutoMatchExecutionResult {
  categorizedResults: CategorizedInheritanceResults;
  summary: AutoMatchEvaluationSummary;
  confirmedMatches: InheritanceMatchResult[];
  feedbackMessage: string;
}

export interface CategorizedInheritanceResults {
  confirmedMatches: InheritanceMatchResult[];
  partialMatches: InheritanceMatchResult[];
  allMatches: InheritanceMatchResult[];
  groupedPotentialMatches: PotentialMatchGroup[];
  unresolvedItems: UnresolvedInheritanceItem[];
  summary: {
    confirmedCount: number;
    partialCount: number;
    unresolvedCount: number;
    groupedCount: number;
    evaluatedHeirs: number;
    evaluatedRecords: number;
    autoMatchedCount?: number;
  };
}

export type MatchExportColumnKey =
  | 'geographicalName'
  | 'districtName'
  | 'upazilaName'
  | 'mouzaNameBn'
  | 'mouzaNameEn'
  | 'mouzaJlNo'
  | 'surveyType'
  | 'khatianNo'
  | 'dagNo'
  | 'totalLandAcres'
  | 'recordOwnerName'
  | 'recordFatherName'
  | 'certificateTitle'
  | 'deceasedName'
  | 'matchedRole'
  | 'matchedPersonName'
  | 'matchedFatherName'
  | 'relation'
  | 'sharePortion'
  | 'matchCategory'
  | 'matchType'
  | 'matchScore'
  | 'diffSummary'
  | 'sourceUrl';

export interface MatchExportColumnConfig {
  key: MatchExportColumnKey;
  defaultHeader: string;
  customHeader: string;
  enabled: boolean;
  weight?: number;
}

export interface MatchExportOptions {
  reportTitle: string;
  orientation: 'landscape' | 'portrait';
  includeSummaryHeader: boolean;
}

export interface VerifiedBlobRecord {
  taskId: string;
  fileName: string;
  mimeType: string;
  isPdfVerified: boolean;
  structurallyValid?: boolean;
  sha256?: string;
  byteLength: number;
  magicHex: string;
  buffer: ArrayBuffer;
  targetUrl: string;
  finalUrl?: string;
  verifiedAt: string;
}

export type ConcurrencyTier = 1 | 2 | 3 | 7;

export interface ProxyConfig {
  preferredMode: TransportMode;
  termuxProxyUrl: string;
  customCloudflareProxyUrl: string;
  concurrency: ConcurrencyTier;
  minDelayMs: number;
  maxDelayMs: number;
  autoTuneConcurrency?: boolean;
}

export interface ConcurrencyTunerTelemetry {
  autoTuneEnabled: boolean;
  currentConcurrency: ConcurrencyTier;
  rollingLatencyMs: number;
  lastLatencyMs: number;
  sampleCount: number;
  consecutiveFastCount: number;
  consecutiveSlowOrTimeoutCount: number;
  totalScaleUps: number;
  totalBackoffs: number;
  lastAdjustmentReason: string;
  regime: 'TURBO_7X' | 'FAST_3X' | 'BALANCED_2X' | 'SAFE_BACKOFF_1X';
}

export type SchedulerTimezoneMode = 'BD_STANDARD' | 'LOCAL_SYSTEM';

export interface SmartSchedulerConfig {
  enabled: boolean;
  startTime: string; // "HH:mm" e.g. "02:00"
  endTime: string;   // "HH:mm" e.g. "06:00"
  timezoneMode: SchedulerTimezoneMode;
  autoPauseOutsideWindow: boolean;
  autoRetryFailedOnWindowStart: boolean;
}

export interface WorkWindowEvaluation {
  isWithinWindow: boolean;
  currentTimeHHMM: string;
  currentTime12h: string;
  windowLabel12h: string;
  minutesUntilStart: number;
  minutesUntilEnd: number;
  countdownText: string;
  portalTrafficEstimate: 'OFF_PEAK_OPTIMAL' | 'MODERATE_TRAFFIC' | 'PEAK_PORTAL_LOAD';
}

export type SmartPauseActionMode = 'AUTO_SUSPEND_AND_NOTIFY' | 'NOTIFY_ONLY';

export type SmartPauseTriggerReason =
  | 'CONSECUTIVE_TIMEOUTS'
  | 'SUSTAINED_LATENCY_SPIKE'
  | null;

export interface SmartPauseConfig {
  enabled: boolean;
  actionMode: SmartPauseActionMode;
  consecutiveTimeoutsThreshold: number;
  sustainedLatencyThresholdMs: number;
  sustainedDurationMinutes: number;
  maxTaskRetryBudget: number;
}

export interface SmartPauseMonitorState {
  consecutiveTimeouts: number;
  highLatencyStartedAtMs: number | null;
  sustainedHighLatencyElapsedMs: number;
  isTriggered: boolean;
  triggerReason: SmartPauseTriggerReason;
  triggerMessage: string | null;
  triggeredAtIso: string | null;
  queueAutoSuspended: boolean;
}

export interface GithubReleaseAssetInfo {
  checkedAt: string;
  repoFullName: string;
  releaseFound: boolean;
  tagName: string;
  releaseName: string;
  publishedAt: string;
  apkAssetFound: boolean;
  apkFileName: string;
  apkDownloadUrl: string;
  apkSizeBytes: number;
  apkContentType: string;
  htmlReleaseUrl: string;
  statusMessage: string;
}

export interface GeoFetchDebugEntry {
  id: string;
  timestamp: string;
  transport: 'CAPACITOR_NATIVE_HTTP' | 'FETCH_PROXY' | 'FETCH_DIRECT';
  targetUrl: string;
  requestUrl: string;
  finalUrl?: string;
  httpStatus: number | null;
  statusText?: string;
  headers: Record<string, string>;
  rawBody: string;
  errorMessage: string;
}

export type MouzaLoadState =
  | { status: 'IDLE' }
  | {
      status: 'LOADING';
      upazilaId: string;
      districtId?: string | null;
      endpointOrAssetPath?: string;
    }
  | {
      status: 'SUCCESS';
      items: MouzaNode[];
      source: GeoSourceStatus;
      upazilaId: string;
      upazilaBbs?: string;
      districtBbs?: string;
      endpointOrAssetPath?: string;
      retrievedAt: string;
    }
  | {
      status: 'ERROR';
      upazilaId: string;
      upazilaBbs?: string;
      districtBbs?: string;
      httpCode: number | null;
      endpointOrAssetPath: string;
      rawMessage: string;
    };


