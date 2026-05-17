export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type SessionAuth = {
  cookie?: string;
  authorization?: string;
  csrfToken?: string;
  userAgent?: string;
  deviceId?: string;
};

export type SunoClientOptions = {
  baseUrl?: string | URL;
  fetch?: FetchLike;
  auth?: SessionAuth;
};

export type CreateSongInput = {
  prompt: string;
  style?: string;
  lyrics?: string;
  title?: string;
  instrumental?: boolean;
};

export type SongStatus =
  | "submitted"
  | "queued"
  | "running"
  | "complete"
  | "streaming"
  | "failed"
  | "unknown";

export type Song = {
  id: string;
  title?: string;
  status: SongStatus;
  audioUrl?: string;
  videoUrl?: string;
  imageUrl?: string;
  raw?: unknown;
};

export type CreateSongResult = {
  id: string;
  jobId?: string;
  status: SongStatus;
  songs?: Song[];
  raw?: unknown;
};

export const DEFAULT_API_BASE_URL = "https://studio-api-prod.suno.com";

function trimSlashes(value: string): string {
  return value.replace(/^\/+|\/+$/g, "");
}

function resolveBaseUrl(baseUrl?: string | URL): URL {
  const value = baseUrl ?? DEFAULT_API_BASE_URL;
  return value instanceof URL ? value : new URL(value);
}

function mergeHeaders(...sets: Array<HeadersInit | undefined>): Headers {
  const headers = new Headers();
  for (const set of sets) {
    if (!set) continue;
    for (const [name, value] of new Headers(set).entries()) {
      headers.set(name, value);
    }
  }
  return headers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function normalizeStatus(value: unknown): SongStatus {
  const text = String(value ?? "").toLowerCase();
  if (
    ["submitted", "queued", "running", "complete", "streaming", "failed"]
      .includes(text)
  ) {
    return text as SongStatus;
  }
  if (["generating", "pending"].includes(text)) return "running";
  if (["completed", "succeeded", "success"].includes(text)) {
    return "complete";
  }
  if (["error", "rejected"].includes(text)) return "failed";
  return "unknown";
}

function findId(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;
  for (const key of ["id", "clip_id", "song_id", "task_id", "job_id"]) {
    const id = asString(payload[key]);
    if (id) return id;
  }
  for (const key of ["clips", "songs", "data"]) {
    const value = payload[key];
    if (Array.isArray(value)) {
      const id = findId(value[0]);
      if (id) return id;
    } else {
      const id = findId(value);
      if (id) return id;
    }
  }
  return undefined;
}

function normalizeSong(payload: unknown): Song | undefined {
  if (!isRecord(payload)) return undefined;
  const id = findId(payload);
  if (!id) return undefined;
  return {
    id,
    title: asString(payload.title) ?? asString(payload.name),
    status: normalizeStatus(payload.status ?? payload.state),
    audioUrl: asString(payload.audio_url) ?? asString(payload.audioUrl) ??
      asMediaUrl(payload, "audio"),
    videoUrl: asString(payload.video_url) ?? asString(payload.videoUrl),
    imageUrl: asString(payload.image_url) ?? asString(payload.imageUrl),
    raw: payload,
  };
}

function asMediaUrl(
  payload: Record<string, unknown>,
  kind: string,
): string | undefined {
  const mediaUrls = payload.media_urls;
  if (!isRecord(mediaUrls)) return undefined;
  const value = mediaUrls[kind];
  if (isRecord(value)) return asString(value.url);
  return asString(value);
}

function browserToken(): string {
  const encoded = btoa(JSON.stringify({ timestamp: Date.now() }));
  return JSON.stringify({ token: encoded });
}

function extractSongs(payload: unknown): Song[] {
  if (Array.isArray(payload)) {
    return payload.map(normalizeSong).filter((song): song is Song => !!song);
  }
  if (!isRecord(payload)) return [];
  for (const key of ["clips", "songs", "data", "items"]) {
    const value = payload[key];
    if (Array.isArray(value)) return extractSongs(value);
  }
  const song = normalizeSong(payload);
  return song ? [song] : [];
}

export class SunoError extends Error {
  readonly status?: number;
  readonly body?: string;

  constructor(
    message: string,
    options: { status?: number; body?: string } = {},
  ) {
    super(message);
    this.name = "SunoError";
    this.status = options.status;
    this.body = options.body;
  }
}

export class SunoClient {
  readonly #baseUrl: URL;
  readonly #fetch: FetchLike;
  readonly #auth?: SessionAuth;

  constructor(options: SunoClientOptions = {}) {
    this.#baseUrl = resolveBaseUrl(options.baseUrl);
    this.#fetch = options.fetch ?? fetch;
    this.#auth = options.auth;
  }

  get baseUrl(): string {
    return this.#baseUrl.toString();
  }

  async request(path: string | URL, init: RequestInit = {}): Promise<Response> {
    const authHeaders: HeadersInit = {};
    if (this.#auth?.cookie) authHeaders["cookie"] = this.#auth.cookie;
    if (this.#auth?.authorization) {
      authHeaders["authorization"] = this.#auth.authorization;
    }
    if (this.#auth?.csrfToken) {
      authHeaders["x-csrf-token"] = this.#auth.csrfToken;
    }
    if (this.#auth?.userAgent) authHeaders["user-agent"] = this.#auth.userAgent;
    if (this.#auth?.deviceId) authHeaders["device-id"] = this.#auth.deviceId;

    return await this.#fetch(this.resolveUrl(path), {
      ...init,
      headers: mergeHeaders(
        {
          "accept": "*/*",
          "browser-token": browserToken(),
          "origin": "https://suno.com",
          "referer": "https://suno.com/",
          "referring-origin": "https://suno.com",
          "referring-pathname": "/",
        },
        authHeaders,
        init.headers,
      ),
    });
  }

  async requestJson<T>(path: string | URL, init: RequestInit = {}): Promise<T> {
    const response = await this.request(path, init);
    const text = await response.text();
    if (!response.ok) {
      throw new SunoError(
        `Suno request failed: ${response.status} ${response.statusText}`,
        { status: response.status, body: text },
      );
    }
    return text ? JSON.parse(text) as T : undefined as T;
  }

  async probeSession(): Promise<{ ok: boolean; status: number; path: string }> {
    const path = "/api/feed/v3";
    const response = await this.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filters: {
          ids: {
            presence: "True",
            clipIds: ["00000000-0000-0000-0000-000000000000"],
          },
        },
        limit: 1,
      }),
    });
    return { ok: response.ok, status: response.status, path };
  }

  async createSong(input: CreateSongInput): Promise<CreateSongResult> {
    const custom = !!(input.lyrics || input.style || input.title);
    const body: Record<string, unknown> = {
      token: null,
      generation_type: "TEXT",
      mv: "chirp-auk-turbo",
      prompt: input.lyrics ?? "",
      gpt_description_prompt: input.prompt,
      make_instrumental: input.instrumental === true,
      user_uploaded_images_b64: null,
      metadata: {
        web_client_pathname: "/create",
        is_max_mode: false,
        create_mode: custom ? "custom" : "simple",
        create_session_token: crypto.randomUUID(),
        disable_volume_normalization: false,
        lyrics_model: "default",
      },
      override_fields: [],
      cover_clip_id: null,
      cover_start_s: null,
      cover_end_s: null,
      persona_id: null,
      artist_clip_id: null,
      artist_start_s: null,
      artist_end_s: null,
      continue_clip_id: null,
      continued_aligned_prompt: null,
      continue_at: null,
      transaction_uuid: crypto.randomUUID(),
      token_provider: null,
    };
    if (input.style) body.tags = input.style;
    if (input.title) body.title = input.title;

    const raw = await this.requestJson<unknown>("/api/generate/v2-web/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const songs = extractSongs(raw);
    const jobId = findId(raw);
    const id = songs[0]?.id ?? jobId;
    if (!id) {
      throw new SunoError(
        "Suno create response did not include a stable song or job id.",
      );
    }
    return {
      id,
      jobId: jobId && jobId !== id ? jobId : undefined,
      status: songs[0]?.status ??
        normalizeStatus(isRecord(raw) ? raw.status : undefined),
      songs: songs.length > 0 ? songs : undefined,
      raw,
    };
  }

  async getSong(id: string): Promise<Song> {
    const raw = await this.requestJson<unknown>("/api/feed/v3", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filters: {
          ids: {
            presence: "True",
            clipIds: [id],
          },
        },
        limit: 1,
      }),
    });
    const song = extractSongs(raw)[0] ?? normalizeSong(raw);
    if (!song) throw new SunoError(`Suno response did not include song ${id}.`);
    return song;
  }

  async downloadSong(id: string): Promise<Response> {
    const song = await this.getSong(id);
    if (!song.audioUrl) {
      throw new SunoError(`Song ${id} does not expose an audio URL yet.`);
    }
    const response = await this.#fetch(song.audioUrl);
    if (!response.ok) {
      throw new SunoError(
        `Download failed: ${response.status} ${response.statusText}`,
        { status: response.status, body: await response.text() },
      );
    }
    return response;
  }

  resolveUrl(path: string | URL): URL {
    if (path instanceof URL) return path;
    if (/^https?:\/\//i.test(path)) return new URL(path);
    return new URL(`/${trimSlashes(path)}`, this.#baseUrl);
  }
}

export function createClient(options: SunoClientOptions = {}): SunoClient {
  return new SunoClient(options);
}
