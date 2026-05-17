import type { SessionAuth } from "./client.ts";

export const DEFAULT_SESSION_PATH = "~/.auth/cliat@suno.json";

export type BrowserCookie = {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
};

export type SessionFile = {
  version: 1;
  source: "playwright-cli" | "rookie" | "manual";
  createdAt: string;
  validatedAt?: string;
  fetchValidated?: boolean;
  browserValidated?: boolean;
  cookies: BrowserCookie[];
  auth?: Omit<SessionAuth, "cookie">;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function homeDir(): string {
  const home = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE");
  if (!home) {
    throw new Error("Cannot resolve ~ because HOME/USERPROFILE is not set.");
  }
  return home;
}

function joinPath(...parts: string[]): string {
  return parts
    .filter((part) => part.length > 0)
    .join(Deno.build.os === "windows" ? "\\" : "/")
    .replace(/[\\/]+/g, Deno.build.os === "windows" ? "\\" : "/");
}

function dirname(path: string): string {
  const normalized = path.replace(/[\\/]+$/g, "");
  const index = Math.max(
    normalized.lastIndexOf("/"),
    normalized.lastIndexOf("\\"),
  );
  return index <= 0 ? "." : normalized.slice(0, index);
}

function resolvePath(path: string): string {
  if (
    /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("/") ||
    path.startsWith("\\")
  ) {
    return path;
  }
  return joinPath(Deno.cwd(), path);
}

function normalizeSameSite(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value !== "number") return undefined;

  switch (value) {
    case 1:
      return "Lax";
    case 2:
      return "Strict";
    case 3:
      return "None";
    default:
      return undefined;
  }
}

export function normalizeBrowserCookie(
  value: unknown,
): BrowserCookie | undefined {
  if (!isRecord(value)) return undefined;

  const name = typeof value.name === "string" ? value.name : undefined;
  const cookieValue = typeof value.value === "string" ? value.value : undefined;
  if (!name || cookieValue === undefined) return undefined;

  return {
    name,
    value: cookieValue,
    domain: typeof value.domain === "string" ? value.domain : undefined,
    path: typeof value.path === "string" ? value.path : undefined,
    expires: typeof value.expires === "number" ? value.expires : undefined,
    httpOnly: typeof value.httpOnly === "boolean" ? value.httpOnly : undefined,
    secure: typeof value.secure === "boolean" ? value.secure : undefined,
    sameSite: normalizeSameSite(value.sameSite),
  };
}

export function expandPath(path = DEFAULT_SESSION_PATH): string {
  if (path === "~") return homeDir();
  if (path.startsWith("~/") || path.startsWith("~\\")) {
    return joinPath(homeDir(), path.slice(2));
  }
  return resolvePath(path);
}

export async function readSession(path: string): Promise<SessionFile> {
  const text = await Deno.readTextFile(expandPath(path));
  return JSON.parse(text) as SessionFile;
}

export async function writeSession(
  path: string,
  session: SessionFile,
): Promise<string> {
  const resolved = expandPath(path);
  await Deno.mkdir(dirname(resolved), { recursive: true });
  await Deno.writeTextFile(resolved, `${JSON.stringify(session, null, 2)}\n`);
  return resolved;
}

export function cookieHeader(cookies: BrowserCookie[]): string {
  return cookies
    .filter((cookie) => cookie.name && cookie.value)
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

export function hasCookieDomain(
  cookie: BrowserCookie,
  patterns: RegExp[],
): boolean {
  const domain = cookie.domain ?? "";
  return patterns.some((pattern) => pattern.test(domain));
}

function findCookie(
  cookies: BrowserCookie[],
  name: string,
): BrowserCookie | undefined {
  return cookies.find((cookie) =>
    cookie.name === name && hasCookieDomain(cookie, [/(^|\.)suno\.com$/i])
  ) ??
    cookies.find((cookie) => cookie.name === name);
}

export function sessionAuth(session: SessionFile): SessionAuth {
  const sessionCookie = findCookie(session.cookies, "__session");
  const deviceCookie = findCookie(session.cookies, "suno_device_id");
  return {
    ...session.auth,
    authorization: session.auth?.authorization ??
      (sessionCookie?.value ? `Bearer ${sessionCookie.value}` : undefined),
    deviceId: session.auth?.deviceId ?? deviceCookie?.value,
    cookie: cookieHeader(session.cookies),
  };
}
