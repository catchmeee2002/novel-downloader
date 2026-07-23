export type ProxyMode = "system" | "custom";
export type BrowserChannel = "auto" | "chrome" | "msedge" | "chromium";
export type RefreshMode = "incremental" | "full";
export type ChapterStatus = "pending" | "success" | "failed" | "external" | "missing" | "forbidden";
export type JobState =
  | "queued"
  | "discovering"
  | "waiting_for_login"
  | "running"
  | "paused"
  | "completed"
  | "completed_incomplete"
  | "failed"
  | "cancelled";

export interface ProxySettings {
  mode: ProxyMode;
  server: string;
  username: string;
  password?: string;
  bypass: string;
}

export interface AppSettings {
  outputDir: string;
  browserChannel: BrowserChannel;
  browserExecutablePath: string;
  concurrency: number;
  includeImages: boolean;
  proxy: ProxySettings;
}

export interface BookMetadata {
  site: string;
  bookId: string;
  title: string;
  author: string;
  description: string;
  tags: string[];
  coverUrl?: string;
  sourceUrl: string;
}

export interface ChapterRef {
  index: number;
  remoteId: string;
  title: string;
  url: string;
  canonicalUrl: string;
  status: ChapterStatus;
  reason?: string;
}

export interface BookSnapshot {
  metadata: BookMetadata;
  chapters: ChapterRef[];
}

export interface ChapterImageRef {
  sourceUrl: string;
  assetName: string;
  mediaType?: string;
}

export interface ParsedChapter {
  title: string;
  author: string;
  contentHtml: string;
  contentText: string;
  images: ChapterImageRef[];
}

export interface ChapterRecord extends ChapterRef {
  status: ChapterStatus;
  fetchedAt?: string;
  contentHash?: string;
  chapterFile?: string;
  imageAssets?: string[];
  imagesIncluded?: boolean;
  error?: string;
  removed?: boolean;
}

export type IntegrityReason =
  | "external"
  | "missing_link"
  | "forbidden"
  | "fetch_failed"
  | "parse_failed"
  | "image_failed";

export interface IntegrityIssue {
  chapterIndex: number;
  chapterTitle: string;
  url: string;
  reason: IntegrityReason;
  message: string;
}

export interface BookManifest {
  schemaVersion: 1;
  bookKey: string;
  metadata: BookMetadata;
  chapters: ChapterRecord[];
  issues: IntegrityIssue[];
  coverAsset?: string;
  createdAt: string;
  updatedAt: string;
  lastExport?: ExportResult;
}

export interface ExportResult {
  outputDir: string;
  epubPath: string;
  txtPath: string;
  reportPath: string;
  incomplete: boolean;
  issueCount: number;
  exportedAt: string;
}

export interface DownloadJobOptions {
  includeImages: boolean;
  refreshMode: RefreshMode;
}

export interface DownloadJob {
  id: string;
  sourceUrl: string;
  adapterId: string;
  state: JobState;
  options: DownloadJobOptions;
  bookKey?: string;
  bookTitle?: string;
  totalChapters: number;
  completedChapters: number;
  successfulChapters: number;
  issueCount: number;
  message: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
  exportResult?: ExportResult;
}

export interface LibraryItem {
  bookKey: string;
  title: string;
  author: string;
  site: string;
  chapterCount: number;
  successfulCount: number;
  issueCount: number;
  updatedAt: string;
  lastExport?: ExportResult;
}
