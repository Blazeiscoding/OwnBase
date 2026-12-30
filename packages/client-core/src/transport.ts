import {
  errorCodeOf,
  fillPath,
  type AnswerOf,
  type BodyIn,
  type Endpoint,
  type EndpointSpec,
  type ErrorCode,
  type ParamsIn,
  type QueryIn,
} from "@ownbase/protocol";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: ErrorCode,
    message?: string,
    /** How long the server asked to be left alone, from its Retry-After, when it said. */
    public retryAfterMs?: number,
  ) {
    super(message ?? code);
  }
}

/** Retry-After in seconds as milliseconds; a date or nothing gives undefined. */
function retryAfter(header: string | null): number | undefined {
  const seconds = Number(header);
  return header && Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

/** A refusal as the server words it, `{ error, message }`, from any answer that is not a success. */
function apiError(status: number, text: string, retryAfterHeader: string | null): ApiError {
  let code: ErrorCode = "http_error";
  let message: string | undefined;
  try {
    const data = JSON.parse(text) as { error?: unknown; message?: unknown };
    code = errorCodeOf(data.error);
    if (typeof data.message === "string") message = data.message;
  } catch {
    /* not JSON */
  }
  return new ApiError(status, code, message, retryAfter(retryAfterHeader));
}

async function refusal(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => "");
  return apiError(res.status, text, res.headers.get("retry-after"));
}

type BodyGiven<B> = B extends "image"
  ? Blob
  : B extends "slack" | "signed"
    ? unknown
    : BodyIn<{ body: B }>;

// A file goes as a form of its own, beside the input: see `upload`.
type BodyPart<E> = E extends { body: infer B }
  ? B extends "file"
    ? { body?: undefined }
    : E extends { bodyOptional: true }
      ? { body?: BodyGiven<B> }
      : { body: BodyGiven<B> }
  : { body?: undefined };

/** What a call names: its path's parameters, its query and its body, as the endpoint declares. */
type CallInput<E extends EndpointSpec> = ([keyof ParamsIn<E>] extends [never]
  ? { params?: undefined }
  : { params: ParamsIn<E> }) &
  (E extends { query: unknown } ? { query?: QueryIn<E> } : { query?: undefined }) &
  BodyPart<E>;

export interface CallOptions {
  signal?: AbortSignal;
  /** For bytes: only these, first to last inclusive, by a `Range` header. */
  range?: readonly [first: number, last: number];
  /** With `range`: a server that sends the whole file instead is refused, with status 200. */
  exact?: boolean;
  /** For bytes: how the browser's own cache is used, as `fetch` takes it. */
  cache?: RequestCache;
}

/** An upload quiet for this long has stalled: the line is gone, or the device slept. */
const STALLED_AFTER_MS = 10_000;

/** The arguments of a call: the input may be left out when nothing in it is required. */
export type CallArgs<E extends EndpointSpec> =
  Record<string, never> extends CallInput<E>
    ? [input?: CallInput<E>, opts?: CallOptions]
    : [input: CallInput<E>, opts?: CallOptions];

/**
 * The one way this client reaches a workspace server: the URL built from an
 * endpoint's declaration, its path ids always encoded, the session sent with
 * it, the endpoint's own timeout, and every refusal read into an `ApiError`.
 */
export class Transport {
  constructor(
    public baseUrl: string,
    private readonly token: string | null = null,
  ) {}

  url(endpoint: EndpointSpec, input: { params?: unknown; query?: unknown } = {}): string {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries((input.query ?? {}) as object))
      if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
    const path = fillPath(endpoint.path, input.params as Record<string, unknown> | undefined);
    return `${this.baseUrl}${path}${query.size > 0 ? `?${query}` : ""}`;
  }

  private headers(contentType?: string): Record<string, string> {
    return {
      ...(contentType ? { "content-type": contentType } : {}),
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
    };
  }

  private signal(endpoint: Endpoint, signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(endpoint.timeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  /**
   * Asks whoever is here to show it is them: true once they have, false when
   * they would rather not. Set by the interface; without it, a change the
   * server wants that for is refused as anything else is.
   */
  confirm: (() => Promise<boolean>) | null = null;
  private confirming: Promise<boolean> | null = null;
  private confirmations = 0;

  /**
   * Calls a JSON route. One refused until the person shows it is them
   * (`confirm_required`) asks, then sends the same request again, once.
   * Requests refused together ask together, and one refused on its way while
   * another asked is only sent again. Someone who would rather not gets
   * `confirm_cancelled`, which nothing needs to be said about.
   */
  async json<E extends Endpoint>(endpoint: E, ...args: CallArgs<E>): Promise<AnswerOf<E>> {
    const before = this.confirmations;
    try {
      return await this.send(endpoint, ...args);
    } catch (error) {
      if (!this.confirm || !(error instanceof ApiError) || error.code !== "confirm_required")
        throw error;
    }
    if (before === this.confirmations) {
      this.confirming ??= this.confirm().finally(() => (this.confirming = null));
      if (!(await this.confirming)) throw new ApiError(403, "confirm_cancelled", "");
      this.confirmations++;
    }
    return this.send(endpoint, ...args);
  }

  /** One request. A Blob is sent as itself, with its own type; any other body as JSON. */
  private async send<E extends Endpoint>(
    endpoint: E,
    ...[input, opts]: CallArgs<E>
  ): Promise<AnswerOf<E>> {
    const body = (input as { body?: unknown } | undefined)?.body;
    const file = typeof Blob !== "undefined" && body instanceof Blob ? body : null;
    const res = await fetch(this.url(endpoint, input), {
      method: endpoint.method,
      headers: this.headers(
        body === undefined
          ? undefined
          : file
            ? file.type || "application/octet-stream"
            : "application/json",
      ),
      body: file ?? (body !== undefined ? JSON.stringify(body) : undefined),
      signal: this.signal(endpoint, opts?.signal),
    });
    if (!res.ok) throw await refusal(res);
    return (await res.json()) as AnswerOf<E>;
  }

  async bytes<E extends Endpoint>(endpoint: E, ...[input, opts]: CallArgs<E>): Promise<Blob> {
    const range = opts?.range;
    const res = await fetch(this.url(endpoint, input), {
      cache: opts?.cache,
      headers: { ...this.headers(), ...(range ? { range: `bytes=${range[0]}-${range[1]}` } : {}) },
      signal: this.signal(endpoint, opts?.signal),
    });
    if (!res.ok) throw await refusal(res);
    if (!range || res.status !== 200) return res.blob();
    if (opts.exact) {
      void res.body?.cancel();
      throw new ApiError(200, "http_error");
    }
    // A server that sends the whole file anyway (an older one answers
    // `accept-ranges: none`) is read only as far as was asked for, then cut
    // off, so a preview of a large log never downloads all of it.
    const type = res.headers.get("content-type") ?? "";
    const reader = res.body?.getReader();
    if (!reader) return (await res.blob()).slice(range[0], range[1] + 1, type);
    const wanted = range[1] + 1;
    const chunks: Uint8Array[] = [];
    let read = 0;
    try {
      while (read < wanted) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        read += value.byteLength;
      }
    } finally {
      if (read >= wanted) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    return new Blob(chunks as BlobPart[]).slice(range[0], wanted, type);
  }

  /**
   * Sends a form with one file, reporting how much has gone. XMLHttpRequest
   * rather than fetch: only it reports an upload's progress.
   *
   * Out of time, it fails with `upload_timeout` only when the file was still
   * on its way and too big for this line; the time it stalled does not count.
   * One that stalled fails as a lost connection does, and may go another time.
   */
  upload<E extends Endpoint>(
    endpoint: E,
    input: CallInput<E>,
    form: FormData,
    opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
  ): Promise<AnswerOf<E>> {
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(new ApiError(0, "aborted"));
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open(endpoint.method, this.url(endpoint, input));
      xhr.timeout = endpoint.timeoutMs;
      for (const [name, value] of Object.entries(this.headers())) xhr.setRequestHeader(name, value);
      const startedAt = Date.now();
      let movedAt = startedAt;
      let stalledMs = 0;
      let sent = 0;
      xhr.upload.addEventListener("progress", (e) => {
        const now = Date.now();
        if (now - movedAt >= STALLED_AFTER_MS) stalledMs += now - movedAt;
        movedAt = now;
        if (!e.lengthComputable) return;
        sent = e.loaded / e.total;
        opts.onProgress?.(sent);
      });
      xhr.addEventListener("load", () => {
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(apiError(xhr.status, xhr.responseText, xhr.getResponseHeader("retry-after")));
          return;
        }
        try {
          resolve(JSON.parse(xhr.responseText) as AnswerOf<E>);
        } catch {
          reject(new ApiError(0, "invalid_response"));
        }
      });
      xhr.addEventListener("error", () => reject(new ApiError(0, "network_error")));
      xhr.addEventListener("abort", () => reject(new ApiError(0, "aborted")));
      xhr.addEventListener("timeout", () => {
        const now = Date.now();
        const wholeMs = (now - startedAt - stalledMs) / sent;
        const tooSlow = now - movedAt < STALLED_AFTER_MS && wholeMs >= endpoint.timeoutMs;
        reject(new ApiError(0, tooSlow ? "upload_timeout" : "network_error"));
      });
      const abort = () => xhr.abort();
      opts.signal?.addEventListener("abort", abort, { once: true });
      xhr.addEventListener("loadend", () => opts.signal?.removeEventListener("abort", abort));
      xhr.send(form);
    });
  }

  /**
   * Posts to an incoming webhook at the address the server gave it, the way
   * any other tool would. The address is the webhook's whole authority, so no
   * session goes with it, and success is Slack's plain-text "ok".
   */
  async postToWebhook(endpoint: Endpoint, url: string, payload: unknown): Promise<void> {
    const res = await fetch(url, {
      method: endpoint.method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: this.signal(endpoint),
    });
    if (!res.ok) throw await refusal(res);
  }
}
