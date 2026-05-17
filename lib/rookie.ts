import {
  type BrowserCookie,
  hasCookieDomain,
  normalizeBrowserCookie,
  type SessionFile,
} from "./session.ts";

export const ROOKIE_INSTALL =
  `deno eval "await import('npm:@rookie-rs/api@0.5.6')"`;

const SUNO_DOMAINS = ["suno.com", "auth.suno.com", "clerk.suno.com"];
const DEFAULT_BROWSERS = ["chrome", "edge", "brave", "firefox"] as const;

type SupportedBrowser = typeof DEFAULT_BROWSERS[number];
type RookieCookieReader = (domains?: string[] | null) => unknown[];
type RookieModule = Record<string, unknown>;

const SUPPORTED_BROWSERS = new Set<string>(DEFAULT_BROWSERS);

function isSunoCookie(cookie: BrowserCookie): boolean {
  return hasCookieDomain(cookie, [
    /(^|\.)suno\.com$/i,
    /(^|\.)auth\.suno\.com$/i,
    /(^|\.)clerk/i,
  ]);
}

function browserOrder(browser?: string): SupportedBrowser[] {
  if (!browser) return [...DEFAULT_BROWSERS];
  const normalized = browser.toLowerCase();
  if (!SUPPORTED_BROWSERS.has(normalized)) {
    throw new Error(
      `Unsupported browser "${browser}". Choose one of the browsers supported by Rookie for this CLI.`,
    );
  }
  return [normalized as SupportedBrowser];
}

function readerFor(
  module: RookieModule,
  browser: SupportedBrowser,
): RookieCookieReader {
  const reader = module[browser];
  if (typeof reader !== "function") {
    throw new Error(
      `Rookie loaded, but its ${browser} cookie API was not recognized by this CLI.`,
    );
  }
  return reader as RookieCookieReader;
}

export async function getSunoCookies(
  options: { browser?: string } = {},
): Promise<SessionFile> {
  let module: RookieModule;
  try {
    module = await import("npm:@rookie-rs/api@0.5.6") as RookieModule;
  } catch (error) {
    throw new Error(
      `Rookie could not be loaded. Verify Deno npm access with: ${ROOKIE_INSTALL}\n${error}`,
    );
  }

  const browsers = browserOrder(options.browser);
  const errors: string[] = [];

  for (const browser of browsers) {
    try {
      const rawCookies = readerFor(module, browser)(SUNO_DOMAINS);
      const cookies = rawCookies
        .map(normalizeBrowserCookie)
        .filter((cookie): cookie is BrowserCookie => !!cookie)
        .filter(isSunoCookie);

      if (cookies.length > 0) {
        return {
          version: 1,
          source: "rookie",
          createdAt: new Date().toISOString(),
          fetchValidated: false,
          browserValidated: false,
          cookies,
        };
      }
      errors.push(`${browser}: no Suno or Clerk cookies found`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${browser}: ${message}`);
    }
  }

  throw new Error(
    `Rookie did not find Suno or Clerk cookies in ${
      options.browser
        ? `the ${options.browser} browser`
        : "any supported browser"
    }. Tried: ${browsers.join(", ")}. ${errors.join("; ")}.`,
  );
}
