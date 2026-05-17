import { Command } from "@cliffy/command";
import denoJson from "./deno.json" with { type: "json" };
import { SunoClient, SunoError } from "./mod.ts";
import type { CreateSongResult, Song } from "./mod.ts";
import { parseDuration, sleep } from "./lib/time.ts";
import {
  DEFAULT_SESSION_PATH,
  expandPath,
  readSession,
  sessionAuth,
  writeSession,
} from "./lib/session.ts";
import { runPlaywrightCli } from "./lib/playwright_cli.ts";
import { getSunoCookies } from "./lib/rookie.ts";
import { readPlaywrightState } from "./lib/playwright_state.ts";

type GlobalOptions = {
  json?: boolean;
  sessionPath?: string;
};

type PublicCreateSongResult = Omit<CreateSongResult, "raw" | "songs"> & {
  songs?: Array<Omit<Song, "raw">>;
};

type AuthOptions = GlobalOptions & { browser?: string };
type LoginOptions = GlobalOptions & { timeout?: string };
type SongsCreateOptions = GlobalOptions & {
  prompt: string;
  style?: string;
  lyrics?: string;
  title?: string;
  instrumental?: boolean;
};
type SongsWaitOptions = GlobalOptions & { timeout: string };
type SongsDownloadOptions = GlobalOptions & { out: string };

const VERSION = denoJson.version;

function jsonEnabled(options: GlobalOptions): boolean {
  return options.json === true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatBytes(bytes: unknown): string | undefined {
  if (typeof bytes !== "number" || !Number.isFinite(bytes)) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

function joinLines(lines: Array<string | undefined>): string {
  return lines.filter((line): line is string => !!line).join("\n");
}

function formatSong(value: Record<string, unknown>): string {
  return joinLines([
    `Song: ${value.id}`,
    value.title ? `Title: ${value.title}` : undefined,
    value.status ? `Status: ${value.status}` : undefined,
    value.audioUrl ? `Audio: ${value.audioUrl}` : undefined,
    value.videoUrl ? `Video: ${value.videoUrl}` : undefined,
    value.imageUrl ? `Image: ${value.imageUrl}` : undefined,
  ]);
}

function formatHuman(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map(formatHuman).join("\n\n");
  }
  if (!isRecord(value)) {
    return Deno.inspect(value, { colors: false, depth: 10, compact: false });
  }

  if (value.ok === false) {
    return joinLines([
      `Error: ${value.message ?? "Command failed."}`,
      value.fallback ? `Fallback: ${value.fallback}` : undefined,
    ]);
  }

  if (value.ok === true && value.method && value.path) {
    return joinLines([
      `Authenticated with ${value.method}.`,
      `Session: ${value.path}`,
      typeof value.cookieCount === "number"
        ? `Cookies: ${value.cookieCount}`
        : undefined,
      value.fetchValidated === true ? "Fetch validation: passed" : undefined,
    ]);
  }

  if (
    value.ok === true && value.id && value.path &&
    typeof value.bytes === "number"
  ) {
    return [
      `Downloaded song ${value.id}.`,
      `Saved to: ${value.path}`,
      `Size: ${formatBytes(value.bytes) ?? value.bytes}`,
    ].join("\n");
  }

  if (value.id && value.status && ("songs" in value || "jobId" in value)) {
    const lines: Array<string | undefined> = [
      `Created song request ${value.id}.`,
      value.jobId ? `Job ID: ${value.jobId}` : undefined,
      `Status: ${value.status}`,
    ];
    if (Array.isArray(value.songs) && value.songs.length > 0) {
      lines.push(
        "Songs:",
        ...value.songs
          .filter(isRecord)
          .map((song) => `- ${song.id} (${song.status ?? "unknown"})`),
      );
    }
    return joinLines(lines);
  }

  if (value.id && value.status) return formatSong(value);

  return Deno.inspect(value, { colors: false, depth: 10, compact: false });
}

function print(value: unknown, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(value, null, 2));
    return;
  }
  console.log(formatHuman(value));
}

function formatError(message: string, json: boolean): string {
  return json ? JSON.stringify({ ok: false, message }, null, 2) : message;
}

function publicSong(song: Song): Omit<Song, "raw"> {
  return {
    id: song.id,
    title: song.title,
    status: song.status,
    audioUrl: song.audioUrl,
    videoUrl: song.videoUrl,
    imageUrl: song.imageUrl,
  };
}

function publicCreate(result: CreateSongResult): PublicCreateSongResult {
  return {
    id: result.id,
    jobId: result.jobId,
    status: result.status,
    songs: result.songs?.map(publicSong),
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof SunoError && error.body) {
    return `${error.message}\n${error.body.slice(0, 500)}`;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

function printCookieAuthFailure(
  message: string,
  json: boolean,
  includeSupported = false,
): void {
  if (json) {
    print({
      ok: false,
      ...(includeSupported ? { supported: false } : {}),
      message,
      fallback: "suno auth login",
    }, true);
    return;
  }

  console.error(message);
  console.error("Fallback: suno auth login");
}

async function clientFromSession(options: GlobalOptions): Promise<SunoClient> {
  const sessionPath = options.sessionPath ?? DEFAULT_SESSION_PATH;
  let session;
  try {
    session = await readSession(sessionPath);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) {
      throw new Error(
        `No Suno session found at ${expandPath(sessionPath)}. Run: suno auth`,
      );
    }
    throw error;
  }
  return new SunoClient({ auth: sessionAuth(session) });
}

async function saveValidatedCookies(
  options: AuthOptions,
): Promise<{ path: string; fetchValidated: boolean; cookieCount: number }> {
  const session = await getSunoCookies(options);
  const client = new SunoClient({ auth: sessionAuth(session) });
  const probe = await client.probeSession();
  session.fetchValidated = probe.ok;
  session.validatedAt = new Date().toISOString();
  if (!probe.ok) {
    throw new Error(
      `Rookie found cookies, but Suno fetch validation failed with HTTP ${probe.status}. Use: suno auth login`,
    );
  }
  const path = await writeSession(
    options.sessionPath ?? DEFAULT_SESSION_PATH,
    session,
  );
  return { path, fetchValidated: true, cookieCount: session.cookies.length };
}

async function authenticateWithCookies(
  options: AuthOptions,
  includeSupported = false,
): Promise<void> {
  const json = jsonEnabled(options);
  try {
    const result = await saveValidatedCookies(options);
    print({ ok: true, method: "rookie", ...result }, json);
  } catch (error) {
    printCookieAuthFailure(errorMessage(error), json, includeSupported);
    Deno.exitCode = 1;
  }
}

async function readValidatedPlaywrightSession(
  sessionName: string,
  tempPath: string,
  sessionPath: string,
): Promise<
  | { cookieCount: number; fetchValidated: true; path: string }
  | { error: string }
> {
  const saved = await runPlaywrightCli([`-s=${sessionName}`, "state-save", tempPath]);
  if (saved.code !== 0) {
    return {
      error: saved.stderr.trim() || saved.stdout.trim() ||
        "playwright-cli state-save failed.",
    };
  }

  try {
    const session = await readPlaywrightState(tempPath);
    const client = new SunoClient({ auth: sessionAuth(session) });
    const probe = await client.probeSession();
    session.fetchValidated = probe.ok;
    session.validatedAt = new Date().toISOString();
    if (!probe.ok) {
      return {
        error:
          `Suno fetch validation returned HTTP ${probe.status}. Waiting for login to finish.`,
      };
    }

    const path = await writeSession(sessionPath, session);
    return {
      cookieCount: session.cookies.length,
      fetchValidated: true,
      path,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

async function saveValidatedPlaywrightLogin(
  options: LoginOptions,
): Promise<{ path: string; fetchValidated: boolean; cookieCount: number }> {
  const sessionName = "suno_auth";
  const timeout = parseDuration(options.timeout ?? "10m");
  const deadline = Date.now() + timeout;
  const tempPath = await Deno.makeTempFile({
    prefix: "cliat-suno-",
    suffix: ".json",
  });

  await runPlaywrightCli([`-s=${sessionName}`, "open", "https://suno.com"]);
  if (!jsonEnabled(options)) {
    console.error(
      "Opened Suno in playwright-cli. Complete login in the browser; this command will continue automatically.",
    );
  }

  try {
    let lastError = "Suno login has not validated yet.";
    while (Date.now() < deadline) {
      const result = await readValidatedPlaywrightSession(
        sessionName,
        tempPath,
        options.sessionPath ?? DEFAULT_SESSION_PATH,
      );
      if ("error" in result) {
        lastError = result.error;
        await sleep(2000);
        continue;
      }

      await runPlaywrightCli([`-s=${sessionName}`, "close"]);
      return result;
    }

    throw new Error(
      `Timed out waiting for Suno login after ${
        options.timeout ?? "10m"
      }. ${lastError}`,
    );
  } finally {
    try {
      await Deno.remove(tempPath);
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }
}

export function buildCli(): Command<any, any, any, any, any, any, any, any> {
  const cli = new Command()
    .noExit()
    .name("suno")
    .version(VERSION)
    .versionOption("-v, --version")
    .description("Automate Suno text-only song creation from a reusable CLI.")
    .globalOption("--json", "Emit schema-stable JSON to stdout.")
    .globalOption(
      "-s, --session-path <path:string>",
      `Session path. Default: ${DEFAULT_SESSION_PATH}`,
    )
    .action(() => {
      cli.showHelp();
    });

  const auth = new Command()
    .description("Create or reuse Suno session material.")
    .action(async (options) => {
      await authenticateWithCookies(options as unknown as AuthOptions, true);
    });

  auth.command("login")
    .description("Open Suno in Chrome, wait for login, and save fetch auth.")
    .example("Manual login", "suno auth login")
    .option("--timeout <duration:string>", "Maximum login wait. Example: 10m", {
      default: "10m",
    })
    .action(async (options: LoginOptions) => {
      const result = await saveValidatedPlaywrightLogin(options);
      print({
        ok: true,
        method: "playwright-cli",
        ...result,
      }, jsonEnabled(options));
    });

  auth.command("get-cookies")
    .description(
      "Extract Suno cookies with Rookie and validate them with fetch.",
    )
    .option(
      "--browser <name:string>",
      "Restrict Rookie to one browser.",
    )
    .action(async (options: AuthOptions) => {
      await authenticateWithCookies(options);
    });

  cli.command("auth", auth);

  const songs = new Command().description(
    "Create, inspect, wait for, and download songs.",
  );

  songs.command("create")
    .description("Create a text-only Suno song.")
    .option("--prompt <text:string>", "Song idea or prompt.", {
      required: true,
    })
    .option("--style <text:string>", "Style tags.")
    .option(
      "--lyrics <text:string>",
      "Explicit lyrics to use instead of generated lyrics.",
    )
    .option("--title <text:string>", "Song title.")
    .option("--instrumental", "Create an instrumental track.")
    .action(async (options: SongsCreateOptions) => {
      const client = await clientFromSession(options);
      const result = await client.createSong(options);
      print(publicCreate(result), jsonEnabled(options));
    });

  songs.command("get <song-or-job-id:string>")
    .description("Fetch a song by stable Suno ID.")
    .action(async (options, id: string) => {
      const globalOptions = options as unknown as GlobalOptions;
      const client = await clientFromSession(globalOptions);
      print(publicSong(await client.getSong(id)), jsonEnabled(globalOptions));
    });

  songs.command("wait <song-or-job-id:string>")
    .description("Poll a song until it completes or fails.")
    .option("--timeout <duration:string>", "Maximum wait. Example: 10m", {
      default: "10m",
    })
    .action(async (options: SongsWaitOptions, id: string) => {
      const client = await clientFromSession(options);
      const deadline = Date.now() + parseDuration(options.timeout);
      while (true) {
        const song = await client.getSong(id);
        if (song.status === "complete" || song.status === "failed") {
          print(publicSong(song), jsonEnabled(options));
          return;
        }
        if (Date.now() >= deadline) {
          throw new Error(
            `Timed out waiting for ${id}; last status was ${song.status}.`,
          );
        }
        await sleep(5000);
      }
    });

  songs.command("download <song-id:string>")
    .description("Download a completed song audio file.")
    .option("-o, --out <dir:string>", "Output directory.", { required: true })
    .action(async (options: SongsDownloadOptions, id: string) => {
      const client = await clientFromSession(options);
      const response = await client.downloadSong(id);
      await Deno.mkdir(options.out, { recursive: true });
      const path = `${options.out.replace(/[\\\/]$/, "")}/${id}.mp3`;
      const bytes = new Uint8Array(await response.arrayBuffer());
      await Deno.writeFile(path, bytes);
      print(
        { ok: true, id, path, bytes: bytes.byteLength },
        jsonEnabled(options),
      );
    });

  cli.command("songs", songs);

  return cli;
}

export async function runCli(args: string[] = Deno.args): Promise<void> {
  try {
    await buildCli().parse(args);
  } catch (error) {
    console.error(formatError(errorMessage(error), args.includes("--json")));
    if (Deno.exitCode === 0) Deno.exitCode = 1;
  }
}

if (import.meta.main) {
  await runCli();
}
