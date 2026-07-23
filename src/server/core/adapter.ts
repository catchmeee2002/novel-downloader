import type { BookSnapshot, ParsedChapter } from "../../shared/types.js";

export interface TextResponse {
  url: string;
  status: number;
  headers: Record<string, string>;
  text: string;
}

export interface BinaryResponse {
  url: string;
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export interface SiteSession {
  fetchText(url: string, timeoutMs?: number): Promise<TextResponse>;
  fetchBinary(url: string, timeoutMs?: number): Promise<BinaryResponse>;
  open(url: string): Promise<void>;
}

export interface SiteAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly loginUrl: string;
  matches(url: string): boolean;
  normalizeBookUrl(url: string): string;
  discover(session: SiteSession, url: string): Promise<BookSnapshot>;
  fetchChapter(session: SiteSession, url: string, fallbackTitle: string): Promise<ParsedChapter>;
}
