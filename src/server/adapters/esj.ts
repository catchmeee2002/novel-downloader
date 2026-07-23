import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";
import sanitizeHtml from "sanitize-html";
import type { BookSnapshot, ChapterImageRef, ChapterRef, ParsedChapter } from "../../shared/types.js";
import type { SiteAdapter, SiteSession, TextResponse } from "../core/adapter.js";
import { ForbiddenError, LoginRequiredError, UnsupportedUrlError } from "../core/errors.js";
import { sha256 } from "../core/utils.js";

const ESJ_HOSTS = new Set(["www.esjzone.cc", "esjzone.cc"]);
const DETAIL_PATTERN = /^\/detail\/(\d+)\.html\/?$/;
const CHAPTER_PATTERN = /^\/forum\/(\d+)\/(\d+)\.html\/?$/;

export class EsjAdapter implements SiteAdapter {
  readonly id = "esjzone";
  readonly displayName = "ESJ Zone";
  readonly loginUrl = "https://www.esjzone.cc/my/login";

  matches(rawUrl: string): boolean {
    try {
      const url = new URL(rawUrl);
      if (!ESJ_HOSTS.has(url.hostname.toLowerCase())) {
        return false;
      }
      return DETAIL_PATTERN.test(url.pathname) || this.forumBookId(url.pathname) !== null;
    } catch {
      return false;
    }
  }

  normalizeBookUrl(rawUrl: string): string {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new UnsupportedUrlError("请输入完整的 ESJ 小说详情页或书籍论坛页 URL");
    }
    if (!ESJ_HOSTS.has(url.hostname.toLowerCase())) {
      throw new UnsupportedUrlError("当前只支持 esjzone.cc");
    }
    url.hash = "";
    url.search = "";
    if (!DETAIL_PATTERN.test(url.pathname) && this.forumBookId(url.pathname) === null) {
      throw new UnsupportedUrlError("请输入 /detail/{id}.html 或书籍论坛目录页，首页和单章页不能直接创建任务");
    }
    return url.toString();
  }

  async discover(session: SiteSession, rawUrl: string): Promise<BookSnapshot> {
    const normalized = this.normalizeBookUrl(rawUrl);
    const source = new URL(normalized);
    const detailMatch = source.pathname.match(DETAIL_PATTERN);
    const bookId = detailMatch?.[1] || this.forumBookId(source.pathname);
    if (!bookId) {
      throw new UnsupportedUrlError("无法从 URL 解析 ESJ 书籍 ID");
    }

    const detailUrl = new URL(`/detail/${bookId}.html`, source.origin).toString();
    const response = await session.fetchText(detailUrl);
    this.assertReadable(response, "书籍详情页");
    const $ = cheerio.load(response.text);

    const rawTitle = $(".book-detail h2.text-normal").first().text().trim() || $("title").text().split(" - ")[0].trim();
    const title = rawTitle || `ESJ-${bookId}`;
    const author = this.parseAuthor($);
    const description = this.cleanText($("#details .description, .description").first());
    const tags = Array.from(
      new Set(
        $("section.widget-tags a.tag")
          .map((_, element) => $(element).text().trim())
          .get()
          .filter(Boolean)
      )
    );
    const coverSrc = $(".product-gallery img").first().attr("src");
    const coverUrl = coverSrc ? new URL(coverSrc, detailUrl).toString() : undefined;
    const chapters = this.parseChapterList($, detailUrl);
    if (chapters.length === 0) {
      throw new Error("未找到 #chapterList 中的章节；站点页面结构可能已变化");
    }

    return {
      metadata: {
        site: this.id,
        bookId,
        title,
        author,
        description,
        tags,
        coverUrl,
        sourceUrl: detailUrl
      },
      chapters
    };
  }

  async fetchChapter(session: SiteSession, url: string, fallbackTitle: string): Promise<ParsedChapter> {
    const response = await session.fetchText(url);
    this.assertReadable(response, fallbackTitle);
    const $ = cheerio.load(response.text);
    const content = $(".forum-content").first();
    if (content.length === 0) {
      throw new Error("章节正文选择器 .forum-content 未匹配");
    }

    content.find("script, style, iframe, object, embed, form, input, button, noscript").remove();
    const title = $("h2").first().text().trim() || fallbackTitle;
    const author = $(".single-post-meta div").first().text().trim();
    const images: ChapterImageRef[] = [];

    content.find("img").each((_, element) => {
      const node = $(element);
      const rawSrc = node.attr("data-src") || node.attr("data-original") || node.attr("src");
      if (!rawSrc || rawSrc.startsWith("data:")) {
        node.remove();
        return;
      }
      try {
        const sourceUrl = new URL(rawSrc, url).toString();
        if (!/^https?:$/.test(new URL(sourceUrl).protocol)) {
          node.remove();
          return;
        }
        const ext = imageExtension(sourceUrl);
        const assetName = `image-${sha256(sourceUrl).slice(0, 20)}${ext}`;
        images.push({ sourceUrl, assetName });
        node.attr("src", `assets/${assetName}`);
        node.removeAttr("data-src data-original srcset style onload onclick");
        node.attr("src", `assets/${assetName}`);
      } catch {
        node.remove();
      }
    });

    content.find("*").each((_, element) => {
      const node = $(element);
      for (const attribute of Object.keys(element.attribs || {})) {
        if (/^on/i.test(attribute) || ["style", "class", "id", "srcset"].includes(attribute)) {
          node.removeAttr(attribute);
        }
      }
    });

    const contentHtml = sanitizeHtml(content.html() || "", {
      allowedTags: ["p", "br", "hr", "div", "span", "strong", "b", "em", "i", "u", "s", "blockquote", "ul", "ol", "li", "ruby", "rt", "rp", "img"],
      allowedAttributes: {
        img: ["src", "alt", "title"]
      },
      allowedSchemes: ["http", "https"],
      allowedSchemesByTag: { img: [] }
    });
    const contentText = this.contentToText(content.clone());
    if (!contentText.trim() && !contentHtml.trim()) {
      throw new Error("章节正文为空");
    }

    return { title, author, contentHtml, contentText, images };
  }

  private parseChapterList($: cheerio.CheerioAPI, detailUrl: string): ChapterRef[] {
    const refs: ChapterRef[] = [];
    const seen = new Set<string>();
    $("#chapterList a").each((_, element) => {
      const node = $(element);
      const title = node.attr("data-title")?.trim() || node.text().trim() || `第 ${refs.length + 1} 章`;
      const href = node.attr("href")?.trim();
      if (!href || href === "#" || href.startsWith("javascript:")) {
        refs.push({
          index: refs.length,
          remoteId: `missing-${refs.length}`,
          title,
          url: "",
          canonicalUrl: "",
          status: "missing",
          reason: "目录项没有可访问链接"
        });
        return;
      }

      let chapterUrl: URL;
      try {
        chapterUrl = new URL(href, detailUrl);
        chapterUrl.hash = "";
      } catch {
        refs.push({
          index: refs.length,
          remoteId: `missing-${refs.length}`,
          title,
          url: href,
          canonicalUrl: href,
          status: "missing",
          reason: "章节 URL 无法解析"
        });
        return;
      }

      const canonicalUrl = chapterUrl.toString();
      if (seen.has(canonicalUrl)) {
        return;
      }
      seen.add(canonicalUrl);
      const chapterMatch = chapterUrl.pathname.match(CHAPTER_PATTERN);
      const internal = ESJ_HOSTS.has(chapterUrl.hostname.toLowerCase()) && Boolean(chapterMatch);
      refs.push({
        index: refs.length,
        remoteId: chapterMatch ? `${chapterMatch[1]}-${chapterMatch[2]}` : sha256(canonicalUrl).slice(0, 20),
        title,
        url: canonicalUrl,
        canonicalUrl,
        status: internal ? "pending" : "external",
        reason: internal ? undefined : "站外链接或非标准 ESJ 章节链接"
      });
    });
    return refs;
  }

  private parseAuthor($: cheerio.CheerioAPI): string {
    let author = "未知作者";
    $("ul.book-detail li").each((_, element) => {
      const node = $(element);
      const text = node.text().replace(/\s+/g, " ").trim();
      if (text.includes("作者")) {
        author = node.find("a").first().text().trim() || text.replace(/作者\s*[:：]?/g, "").trim() || author;
      }
    });
    return author;
  }

  private assertReadable(response: TextResponse, label: string): void {
    if (response.status === 401 || /\/my\/login(?:[/?#]|$)/.test(new URL(response.url).pathname)) {
      throw new LoginRequiredError(`${label}需要登录`);
    }
    const looksLikeLogin = /<input[^>]+type=["']password["']/i.test(response.text) && /\/my\/login/i.test(response.text);
    if (looksLikeLogin) {
      throw new LoginRequiredError(`${label}返回了登录页面`);
    }
    if (response.status === 403) {
      throw new ForbiddenError(`${label}无权访问`);
    }
    if (response.status < 200 || response.status >= 400) {
      throw new Error(`${label}请求失败：HTTP ${response.status}`);
    }
  }

  private forumBookId(pathname: string): string | null {
    if (!pathname.startsWith("/forum/") || CHAPTER_PATTERN.test(pathname)) {
      return null;
    }
    const parts = pathname.split("/").filter(Boolean);
    const last = [...parts].reverse().find((part) => /^\d+$/.test(part));
    return last || null;
  }

  private cleanText(node: cheerio.Cheerio<AnyNode>): string {
    const clone = node.clone();
    clone.find("br").replaceWith("\n");
    clone.find("p, div, li").append("\n");
    return clone.text().replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  private contentToText(node: cheerio.Cheerio<AnyNode>): string {
    node.find("br").replaceWith("\n");
    node.find("p, div, blockquote, li").append("\n");
    const text = node.text().replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return text;
  }
}

function imageExtension(rawUrl: string): string {
  try {
    const pathname = new URL(rawUrl).pathname.toLowerCase();
    const match = pathname.match(/\.(png|jpe?g|gif|webp|svg)$/);
    if (match) {
      return match[1] === "jpeg" ? ".jpg" : `.${match[1]}`;
    }
  } catch {
    // Keep the safe default.
  }
  return ".jpg";
}
