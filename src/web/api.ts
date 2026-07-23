const TOKEN_KEY = "novel-downloader-token";

export function initializeToken(): string {
  const url = new URL(window.location.href);
  const queryToken = url.searchParams.get("token");
  if (queryToken) {
    sessionStorage.setItem(TOKEN_KEY, queryToken);
    url.searchParams.delete("token");
    window.history.replaceState({}, "", url);
  }
  return queryToken || sessionStorage.getItem(TOKEN_KEY) || "";
}

const token = initializeToken();

export function hasToken(): boolean {
  return Boolean(token);
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      "content-type": "application/json",
      "x-app-token": token,
      ...init?.headers
    }
  });
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(body.error || `HTTP ${response.status}`);
  }
  return body;
}
