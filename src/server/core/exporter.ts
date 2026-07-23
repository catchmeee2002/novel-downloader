import { mkdir } from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import mime from "mime-types";
import sanitizeHtml from "sanitize-html";
import type { BookManifest, ChapterRecord, ExportResult, IntegrityIssue } from "../../shared/types.js";
import type { AppSettings } from "../../shared/types.js";
import { LibraryStore, type StoredChapter } from "./library-store.js";
import { atomicWriteFile, escapeXml, nowIso, safeFileName } from "./utils.js";

export class Exporter {
  constructor(
    private readonly library: LibraryStore,
    private readonly settingsProvider: () => AppSettings
  ) {}

  async exportBook(bookKey: string): Promise<ExportResult> {
    const manifest = await this.library.loadManifest(bookKey);
    if (!manifest) {
      throw new Error(`找不到书籍缓存：${bookKey}`);
    }

    const activeChapters = manifest.chapters.filter((chapter) => !chapter.removed).sort((a, b) => a.index - b.index);
    const stored = new Map<string, StoredChapter>();
    for (const chapter of activeChapters) {
      const value = await this.library.readChapter(bookKey, chapter);
      if (value) {
        stored.set(chapter.remoteId, value);
      }
    }

    const issues = collectIssues(manifest, activeChapters, stored);
    const incomplete = issues.length > 0;
    const suffix = incomplete ? ` [incomplete-${issues.length}]` : "";
    const baseName = safeFileName(`${manifest.metadata.title}${suffix}`);
    const outputDir = path.join(this.settingsProvider().outputDir, safeFileName(manifest.metadata.title));
    await mkdir(outputDir, { recursive: true });

    const txtPath = path.join(outputDir, `${baseName}.txt`);
    const epubPath = path.join(outputDir, `${baseName}.epub`);
    const reportPath = path.join(outputDir, "integrity-report.json");

    await atomicWriteFile(txtPath, this.buildTxt(manifest, activeChapters, stored, issues));
    await atomicWriteFile(epubPath, await this.buildEpub(manifest, activeChapters, stored, issues));
    await atomicWriteFile(
      reportPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          bookKey,
          title: manifest.metadata.title,
          sourceUrl: manifest.metadata.sourceUrl,
          complete: !incomplete,
          chapterCount: activeChapters.length,
          successfulCount: activeChapters.filter((chapter) => stored.has(chapter.remoteId)).length,
          issues,
          generatedAt: nowIso()
        },
        null,
        2
      )
    );

    const result: ExportResult = {
      outputDir,
      epubPath,
      txtPath,
      reportPath,
      incomplete,
      issueCount: issues.length,
      exportedAt: nowIso()
    };
    manifest.issues = issues;
    manifest.lastExport = result;
    manifest.updatedAt = nowIso();
    await this.library.saveManifest(manifest);
    return result;
  }

  private buildTxt(
    manifest: BookManifest,
    chapters: ChapterRecord[],
    stored: Map<string, StoredChapter>,
    issues: IntegrityIssue[]
  ): string {
    const lines = [
      `书名：${manifest.metadata.title}`,
      `作者：${manifest.metadata.author}`,
      `来源：${manifest.metadata.sourceUrl}`,
      manifest.metadata.tags.length ? `标签：${manifest.metadata.tags.join("、")}` : "",
      "",
      manifest.metadata.description,
      "",
      "========================================",
      ""
    ];
    const issueByIndex = new Map(issues.map((issue) => [issue.chapterIndex, issue]));
    for (const chapter of chapters) {
      const cached = stored.get(chapter.remoteId);
      lines.push(chapter.title, "");
      if (cached) {
        if (cached.author) {
          lines.push(cached.author, "");
        }
        lines.push(cached.contentText.trim(), "");
      } else {
        const issue = issueByIndex.get(chapter.index);
        lines.push(`[本章缺失：${issue?.message || chapter.error || chapter.reason || "未成功获取"}]`, "");
      }
      lines.push("========================================", "");
    }
    return lines.filter((line, index) => line !== "" || index > 2).join("\n").replace(/\n{4,}/g, "\n\n\n");
  }

  private async buildEpub(
    manifest: BookManifest,
    chapters: ChapterRecord[],
    stored: Map<string, StoredChapter>,
    issues: IntegrityIssue[]
  ): Promise<Buffer> {
    const zip = new JSZip();
    zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
    zip.folder("META-INF")?.file(
      "container.xml",
      '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    );
    const oebps = zip.folder("OEBPS");
    if (!oebps) {
      throw new Error("无法创建 EPUB 目录");
    }

    const manifestItems: string[] = [];
    const spineItems: string[] = [];
    const navItems: string[] = [];
    const addedAssets = new Set<string>();
    let coverMeta = "";

    if (manifest.coverAsset) {
      const cover = await this.library.readAsset(manifest.bookKey, manifest.coverAsset);
      if (cover) {
        const coverName = path.basename(manifest.coverAsset);
        const mediaType = mime.lookup(coverName) || "image/jpeg";
        oebps.folder("assets")?.file(coverName, cover);
        manifestItems.push(`<item id="cover-image" href="assets/${escapeXml(coverName)}" media-type="${mediaType}" properties="cover-image"/>`);
        coverMeta = '<meta name="cover" content="cover-image"/>';
        addedAssets.add(manifest.coverAsset);
      }
    }

    const issueByIndex = new Map(issues.map((issue) => [issue.chapterIndex, issue]));
    for (const [position, chapter] of chapters.entries()) {
      const id = `chapter-${position + 1}`;
      const filename = `${id}.xhtml`;
      const cached = stored.get(chapter.remoteId);
      let body: string;
      if (cached) {
        body = toXhtml(cached.contentHtml);
        for (const assetPath of chapter.imageAssets || []) {
          if (addedAssets.has(assetPath)) {
            continue;
          }
          const asset = await this.library.readAsset(manifest.bookKey, assetPath);
          if (!asset) {
            continue;
          }
          const assetName = path.basename(assetPath);
          const mediaType = mime.lookup(assetName) || "application/octet-stream";
          oebps.folder("assets")?.file(assetName, asset);
          manifestItems.push(`<item id="asset-${addedAssets.size}" href="assets/${escapeXml(assetName)}" media-type="${mediaType}"/>`);
          addedAssets.add(assetPath);
        }
      } else {
        const issue = issueByIndex.get(chapter.index);
        body = `<p class="missing">${escapeXml(`本章缺失：${issue?.message || chapter.error || chapter.reason || "未成功获取"}`)}</p>`;
      }
      const xhtml = `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="zh-CN"><head><meta charset="UTF-8"/><title>${escapeXml(chapter.title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body><h2>${escapeXml(chapter.title)}</h2>${body}</body></html>`;
      oebps.file(filename, xhtml);
      manifestItems.push(`<item id="${id}" href="${filename}" media-type="application/xhtml+xml"/>`);
      spineItems.push(`<itemref idref="${id}"/>`);
      navItems.push(`<li><a href="${filename}">${escapeXml(chapter.title)}</a></li>`);
    }

    oebps.file("style.css", "body{font-family:serif;line-height:1.75;margin:5%;}img{max-width:100%;height:auto;}h2{line-height:1.4}.missing{padding:1em;border:1px solid #b45309;background:#fff7ed;color:#9a3412}");
    manifestItems.push('<item id="style" href="style.css" media-type="text/css"/>');
    oebps.file(
      "nav.xhtml",
      `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="zh-CN"><head><title>目录</title></head><body><nav epub:type="toc"><h1>目录</h1><ol>${navItems.join("")}</ol></nav></body></html>`
    );
    manifestItems.push('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>');

    const subjects = manifest.metadata.tags.map((tag) => `<dc:subject>${escapeXml(tag)}</dc:subject>`).join("");
    const modified = nowIso().replace(/\.\d{3}Z$/, "Z");
    oebps.file(
      "content.opf",
      `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="book-id" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">urn:novel-downloader:${escapeXml(manifest.bookKey)}</dc:identifier><dc:title>${escapeXml(manifest.metadata.title)}</dc:title><dc:creator>${escapeXml(manifest.metadata.author)}</dc:creator><dc:language>zh-CN</dc:language><dc:description>${escapeXml(manifest.metadata.description)}</dc:description>${subjects}<meta property="dcterms:modified">${modified}</meta>${coverMeta}</metadata><manifest>${manifestItems.join("")}</manifest><spine>${spineItems.join("")}</spine></package>`
    );
    return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  }
}

function collectIssues(
  manifest: BookManifest,
  chapters: ChapterRecord[],
  stored: Map<string, StoredChapter>
): IntegrityIssue[] {
  const existingImages = manifest.issues.filter((issue) => issue.reason === "image_failed");
  const issues: IntegrityIssue[] = [...existingImages];
  for (const chapter of chapters) {
    if (stored.has(chapter.remoteId)) {
      continue;
    }
    const reason = chapter.status === "external"
      ? "external"
      : chapter.status === "missing"
        ? "missing_link"
        : chapter.status === "forbidden"
          ? "forbidden"
          : chapter.error?.includes("解析")
            ? "parse_failed"
            : "fetch_failed";
    issues.push({
      chapterIndex: chapter.index,
      chapterTitle: chapter.title,
      url: chapter.url,
      reason,
      message: chapter.error || chapter.reason || "章节未成功获取"
    });
  }
  return issues.sort((a, b) => a.chapterIndex - b.chapterIndex);
}

function toXhtml(html: string): string {
  const cleaned = sanitizeHtml(html, {
    allowedTags: ["p", "br", "hr", "div", "span", "strong", "b", "em", "i", "u", "s", "blockquote", "ul", "ol", "li", "ruby", "rt", "rp", "img"],
    allowedAttributes: { img: ["src", "alt", "title"] },
    allowedSchemes: [],
    allowedSchemesByTag: { img: [] }
  });
  return cleaned
    .replace(/<br\s*>/gi, "<br/>")
    .replace(/<hr\s*>/gi, "<hr/>")
    .replace(/<img([^>]*?)(?<!\/)\s*>/gi, "<img$1/>");
}
