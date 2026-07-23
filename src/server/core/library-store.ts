import { mkdir, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type {
  BookManifest,
  ChapterRecord,
  LibraryItem,
  ParsedChapter
} from "../../shared/types.js";
import { atomicWriteFile, safeFileName, sha256 } from "./utils.js";

export interface StoredChapter {
  schemaVersion: 1;
  record: ChapterRecord;
  title: string;
  author: string;
  contentHtml: string;
  contentText: string;
}

export class LibraryStore {
  readonly libraryDir: string;

  constructor(private readonly dataDir: string) {
    this.libraryDir = path.join(dataDir, "library");
  }

  async initialize(): Promise<void> {
    await mkdir(this.libraryDir, { recursive: true });
  }

  bookKey(site: string, bookId: string): string {
    return `${safeFileName(site)}-${safeFileName(bookId)}`;
  }

  bookDir(bookKey: string): string {
    return path.join(this.libraryDir, safeFileName(bookKey));
  }

  async loadManifest(bookKey: string): Promise<BookManifest | null> {
    try {
      const raw = await readFile(path.join(this.bookDir(bookKey), "manifest.json"), "utf8");
      return JSON.parse(raw) as BookManifest;
    } catch {
      return null;
    }
  }

  async saveManifest(manifest: BookManifest): Promise<void> {
    await atomicWriteFile(
      path.join(this.bookDir(manifest.bookKey), "manifest.json"),
      JSON.stringify(manifest, null, 2)
    );
  }

  async saveChapter(
    bookKey: string,
    baseRecord: ChapterRecord,
    parsed: ParsedChapter,
    imageAssets: string[],
    imagesIncluded = false
  ): Promise<ChapterRecord> {
    const chapterFile = `chapters/${sha256(baseRecord.canonicalUrl || baseRecord.remoteId).slice(0, 24)}.json`;
    const record: ChapterRecord = {
      ...baseRecord,
      title: parsed.title || baseRecord.title,
      status: "success",
      fetchedAt: new Date().toISOString(),
      contentHash: sha256(`${parsed.title}\n${parsed.contentText}`),
      chapterFile,
      imageAssets,
      imagesIncluded,
      error: undefined,
      removed: false
    };
    const stored: StoredChapter = {
      schemaVersion: 1,
      record,
      title: record.title,
      author: parsed.author,
      contentHtml: parsed.contentHtml,
      contentText: parsed.contentText
    };
    await atomicWriteFile(
      path.join(this.bookDir(bookKey), chapterFile),
      JSON.stringify(stored, null, 2)
    );
    return record;
  }

  async readChapter(bookKey: string, record: ChapterRecord): Promise<StoredChapter | null> {
    if (!record.chapterFile) {
      return null;
    }
    try {
      const raw = await readFile(path.join(this.bookDir(bookKey), record.chapterFile), "utf8");
      return JSON.parse(raw) as StoredChapter;
    } catch {
      return null;
    }
  }

  async saveAsset(bookKey: string, assetName: string, body: Buffer): Promise<string> {
    const relativePath = `assets/${safeFileName(assetName)}`;
    await atomicWriteFile(path.join(this.bookDir(bookKey), relativePath), body);
    return relativePath;
  }

  async readAsset(bookKey: string, relativePath: string): Promise<Buffer | null> {
    try {
      return await readFile(path.join(this.bookDir(bookKey), relativePath));
    } catch {
      return null;
    }
  }

  async list(): Promise<LibraryItem[]> {
    await mkdir(this.libraryDir, { recursive: true });
    const entries = await readdir(this.libraryDir, { withFileTypes: true });
    const items: LibraryItem[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const manifest = await this.loadManifest(entry.name);
      if (!manifest) {
        continue;
      }
      const active = manifest.chapters.filter((chapter) => !chapter.removed);
      items.push({
        bookKey: manifest.bookKey,
        title: manifest.metadata.title,
        author: manifest.metadata.author,
        site: manifest.metadata.site,
        chapterCount: active.length,
        successfulCount: active.filter((chapter) => chapter.status === "success").length,
        issueCount: manifest.issues.length,
        updatedAt: manifest.updatedAt,
        lastExport: manifest.lastExport
      });
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
}
