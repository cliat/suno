import {
  type BrowserCookie,
  hasCookieDomain,
  normalizeBrowserCookie,
  type SessionFile,
} from "./session.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSunoCookie(cookie: BrowserCookie): boolean {
  return hasCookieDomain(cookie, [
    /(^|\.)suno\.com$/i,
    /studio-api-prod\.suno\.com$/i,
  ]);
}

export async function readPlaywrightState(path: string): Promise<SessionFile> {
  const state = JSON.parse(await Deno.readTextFile(path)) as unknown;
  if (!isRecord(state) || !Array.isArray(state.cookies)) {
    throw new Error("Playwright storage state did not include cookies.");
  }
  const cookies = state.cookies
    .map(normalizeBrowserCookie)
    .filter((cookie): cookie is BrowserCookie => !!cookie)
    .filter(isSunoCookie);
  if (cookies.length === 0) {
    throw new Error("Playwright storage state did not contain Suno cookies.");
  }
  return {
    version: 1,
    source: "playwright-cli",
    createdAt: new Date().toISOString(),
    fetchValidated: false,
    browserValidated: true,
    cookies,
  };
}
