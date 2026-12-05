import { TypeSafeClient } from "@typesafe-ai/sdk";
import type { Fetch, Questions, SystemOneRequest, SystemOneResult } from "@typesafe-ai/sdk";
import { attributionHeaders } from "./attribution.js";
import type { Attribution } from "./attribution.js";
import { recordAuthFailure, recordAuthVerified } from "./auth.js";
import { backendPrice, resolveBackend, sentModelId } from "./backends.js";
import type { BackendConfig, BackendSpec, RegistryBackendConfig, ResolvedBackend } from "./backends.js";
import type { BatchEvaluation, BatchOptions } from "./batch.js";
import { evaluateAll, evaluateMany } from "./batch.js";
import { keySituation } from "./credentials.js";
import { TypeSafeIntegrationError, safeError } from "./errors.js";
import { MOCK_WEIGHTS_ENV, getWardenS1Status } from "./local-model.js";
import { DEFAULT_MAX_INPUT_BYTES, LOCAL_MAX_INPUT_BYTES, assertWithinByteLimit, prepareEvaluationRequest } from "./schema.js";
import type { BackendLimits } from "./schema.js";
import { traceFields } from "./trace.js";
import type { Trace } from "./trace.js";
import { DEFAULT_USD_PER_MTOK, capsFromEnvironment, estimateUsd, mergeCaps, openUsageLedger } from "./usage.js";
import type { BlockedCap, SpendCaps, UsageLedger, UsageReport } from "./usage.js";
import { attachHealthyDaemon, defaultWardenS1StateDir, ensureWardenS1Daemon } from "./warden-s1-daemon.js";
import type { DaemonEndpoint } from "./warden-s1-daemon.js";

export { BACKEND_ENV, MODEL_ENV, backendFromEnvironment, backendHost, backendPrice, modelFromEnvironment, resolveBackend, sentModelId, DECISIONS_BACKENDS, DEFAULT_BACKEND } from "./backends.js";
export type { BackendConfig, BackendEndpoint, BackendSpec, RegistryBackendConfig, ResolvedBackend, TypeSafeBackend } from "./backends.js";
export type { Attribution } from "./attribution.js";
export type { Trace } from "./trace.js";

/** The paths the SDK appends to whatever base URL it is given. */
const SDK_PATH = "/v1/systemone";
const SDK_MODELS_PATH = "/v1/models";

/**
 * Send the SDK's fixed paths to the backend's own, preserving any caller-supplied transport. A backend that serves
 * its model list under another path also gets that list renamed to the field the SDK reads.
 */
function backendFetch(backend: BackendConfig, inner: Fetch = fetch): Fetch {
  const { path, modelsPath, modelsField } = backend;
  return async (input, init) => {
    const url = String(input);
    const models = (modelsPath !== undefined || modelsField !== undefined) && url.includes(SDK_MODELS_PATH);
    const rewrite = models ? modelsPath : path;
    const response = await inner(rewrite === undefined ? url : url.replace(models ? SDK_MODELS_PATH : SDK_PATH, rewrite), init);
    return models && modelsField !== undefined ? translateModels(response, backend) : response;
  };
}

/**
 * Hand the SDK the list it expects: the field it reads, and the entry value callers pass as `model:` when the backend
 * labels models differently. Status and headers survive; a body without the declared field is passed through
 * unchanged, so the SDK still reports its own shape error.
 */
async function translateModels(response: Response, backend: BackendConfig): Promise<Response> {
  const { modelsField, modelsIdField } = backend;
  const text = await response.text();
  let wire: unknown;
  try { wire = JSON.parse(text); } catch { wire = undefined; }
  const list = modelsField !== undefined && wire !== null && typeof wire === "object" ? (wire as Record<string, unknown>)[modelsField] : undefined;
  const headers = new Headers(response.headers);
  // The body is replaced, so a copied length would describe the old one.
  headers.delete("content-length");
  headers.delete("content-encoding");
  const send = (body: string) => new Response(body, { status: response.status, statusText: response.statusText, headers });
  if (!Array.isArray(list)) return send(text);
  const models = list.map(entry => {
    if (modelsIdField === undefined || entry === null || typeof entry !== "object") return entry;
    const id = (entry as Record<string, unknown>)[modelsIdField];
    return typeof id === "string" && id.length > 0 ? { ...entry, name: id } : entry;
  });
  return send(JSON.stringify({ models }));
}

/** Runtime detection rather than a config flag: the transport below differs only because Bun reads a body differently. */
const BUN_VERSION: string | undefined = (process.versions as { bun?: string }).bun;

/**
 * A response with no body, answering `text()` and `json()` from bytes already read. Bun 1.4.4 throws `TypeError: Body
 * already used` from the SDK's own `res.text()`: the SDK's buffering step takes a reader on `response.body` and releases
 * it, which Bun counts as using the body (measured 28 Oct 2026 on Bun 1.4.4; Node 26 read the body after that step, and
 * the Node 22.19, 24, and 26 jobs run the same assertion in CI).
 * A plain `Response` built from a string is stamped by Bun on a reader exactly the same way, so the replay carries no
 * body for that step to touch. The SDK reads only `status`, `ok`, `headers` and `text()` from a response.
 */
class ReplayedResponse extends Response {
  readonly #body: string;
  constructor(body: string, init: ResponseInit) {
    super(null, init);
    this.#body = body;
  }
  override text(): Promise<string> {
    return Promise.resolve(this.#body);
  }
  override json(): Promise<unknown> {
    return Promise.resolve<unknown>(JSON.parse(this.#body));
  }
}

/**
 * Read the body here and hand the SDK a response that has none, keeping it readable past the SDK's buffering step.
 * Wraps whatever transport is in play — the default, a path rewrite, or the caller's own — because Bun stamps a response
 * `translateModels` builds on a reader exactly as it stamps a network one, and two wrappers stacked stay harmless.
 */
function readableTransport(inner: Fetch): Fetch {
  return async (input, init) => {
    const response = await inner(input, init);
    // Read under the caller's signal, so an abort still rejects with its reason instead of a half-read body.
    const body = await response.text();
    const headers = new Headers(response.headers);
    // The body is replayed, so a copied length or encoding would describe bytes that are no longer on the wire.
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new ReplayedResponse(body, { status: response.status, statusText: response.statusText, headers });
  };
}

export interface TypeSafeOptions {
  /** Defaults to TYPESAFE_API_KEY, then the key saved by `/typesafe login`; never returned. */
  apiKey?: string;
  /** Judgment backend: a registry name or a caller-supplied endpoint. When omitted, routes to the default TypeSafe host. */
  backend?: BackendSpec;
  /** Defaults to the backend's own default (`jev-latest`, `typesafe/jev-1.13` on OpenRouter); a bare Jev id is mapped to the backend's id form before sending. No model is inferred from submitted content. */
  model?: string;
  /** Per request. Default: 15 seconds. No automatic retries. */
  timeoutMs?: number;
  /** UTF-8 JSON bytes, including model/questions. Default: 64 KiB. Not a token limit. */
  maxInputBytes?: number;
  /** Attempts per client instance, including failed network requests. Default: 20. */
  maxRequests?: number;
  /** Requests per local day, counted across processes and restarts. Unlimited by default. */
  maxRequestsPerDay?: number;
  /** Input tokens per local day. Unlimited by default. */
  maxInputTokensPerDay?: number;
  /** Spend per local day, in US dollars: what the backend reported, else the estimate. Unlimited by default. */
  maxUsdPerDay?: number;
  /** Price in USD per million input tokens, used for a request's cost and the USD cap when the backend reports no cost; 0 means free. Default: the backend's price for the model sent, else DEFAULT_USD_PER_MTOK. */
  usdPerMTok?: number;
  /** The usage ledger; defaults to the store next to the key. Injected by tests. */
  ledger?: UsageLedger;
  /** How OpenRouter's app attribution names your app; sent only to the `openrouter` backend. Default: pi-typesafe. Validated on every backend. */
  attribution?: Attribution;
  /** Transport injection for extension authors and offline tests. */
  fetch?: Fetch;
}
export interface EvaluationOptions {
  signal?: AbortSignal;
  /** Groups related requests in OpenRouter's logs and Broadcast; at most 256 characters. Sent only to the `openrouter` backend, never to the model's provider. Validated on every backend. */
  sessionId?: string;
  /** OpenRouter's trace keys for this request, forwarded to its Broadcast destinations. Sent only to the `openrouter` backend. Validated on every backend. */
  trace?: Trace;
}
export type Evaluation<Q extends Questions> = SystemOneResult<Q> & {
  /** The backend's id for this response, such as OpenRouter's `gen-dec-…`; absent when the backend sends none, or none that validates. */
  readonly id?: string;
  /** The provider that served the request, such as `TypeSafe` on OpenRouter; absent when the backend sends none, or none that validates. */
  readonly provider?: string;
  readonly elapsedMs: number;
};

/** Session counters for one client instance, plus what they cost: the cost a backend reported, else the estimate. */
export interface UsageSnapshot {
  readonly requestsStarted: number;
  readonly requestsSucceeded: number;
  readonly requestsFailed: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly estimatedUsd: number;
}

/** Explicit budget machine: daily cap takes precedence over session cap because it persists across client instances. */
export type BudgetState =
  | { readonly status: "within_budget"; readonly remainingRequests: number }
  | { readonly status: "session_cap_reached"; readonly used: number; readonly limit: number }
  | { readonly status: "daily_cap_reached"; readonly blocked: BlockedCap };

/** Session counters, today's persisted counters, the caps in force, and the cap that is currently reached. */
export interface SpendReport {
  readonly session: UsageSnapshot;
  readonly today: UsageReport;
  readonly caps: SpendCaps;
  /** The price of this client's default model. A request that names another model may be priced differently. */
  readonly usdPerMTok: number;
  readonly blocked?: BlockedCap;
  readonly budget: BudgetState;
}

export interface TypeSafe {
  /** What one request may ask on this client's backend; known without a request. Absent only on a hand-built TypeSafe, which gets the schema's bounds. */
  readonly limits?: BackendLimits;
  evaluate<Q extends Questions>(request: SystemOneRequest<Q>, options?: EvaluationOptions): Promise<Evaluation<Q>>;
  /** Several requests with bounded concurrency; answers, usage, and model merged. Never throws. */
  evaluateMany<Q extends Questions>(requests: readonly SystemOneRequest<Q>[], options?: BatchOptions): Promise<BatchEvaluation<Q>>;
  /** One state, any number of questions: chunk to the backend's question limit, then fan out. Never throws. */
  evaluateAll<Q extends Questions>(request: SystemOneRequest<Q>, options?: BatchOptions & { maxQuestions?: number }): Promise<BatchEvaluation<Q>>;
  /** Model names available to the account. Verifies the key; does not count toward maxRequests. */
  listModels(options?: Pick<EvaluationOptions, "signal">): Promise<string[]>;
  /** This client's session counters. */
  getUsage(): UsageSnapshot;
  /** Session counters, today's persisted totals, and the caps that stop the next request. */
  getSpend(): SpendReport;
}

/** Default attempts per client instance; the extension quotes the same number in its consent copy. */
export const DEFAULT_MAX_REQUESTS = 20;

function positiveInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeSafeIntegrationError("configuration", `${label} must be a positive safe integer.`);
  }
  return value;
}

function nonNegativeNumber(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeSafeIntegrationError("configuration", `${label} must be a non-negative number.`);
  }
  return value;
}

function positiveNumber(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new TypeSafeIntegrationError("configuration", `${label} must be a positive number.`);
  }
  return value;
}

function validResult<Q extends Questions>(result: SystemOneResult<Q>, questions: Q): boolean {
  const probability = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
  if (!result || typeof result.model !== "string" || !result.model || !result.usage || !result.answers) return false;
  // 0.7.0 reports a token count it did not measure as null; that is not malformed, it is unreported.
  for (const count of [result.usage.input_tokens, result.usage.output_tokens]) {
    if (count !== null && (!Number.isSafeInteger(count) || count < 0)) return false;
  }
  if (Object.keys(result.answers).length !== Object.keys(questions).length) return false;
  for (const [id, question] of Object.entries(questions)) {
    const answer = result.answers[id];
    if (!answer || answer.type !== question.type) return false;
    if (answer.type === "noul") {
      if (!probability(answer.noul)) return false;
      continue;
    }
    // A box answer answers a question this package refuses to send, so it never validates.
    if (answer.type === "box") return false;
    if (!probability(answer.confidence) || !answer.probabilities) return false;
    // Rubric length, not its elements: 0.7.0's content type is recursive and mapping it exhausts the compiler.
    const keys = question.type === "choice" ? Object.keys(question.criteria)
      : question.type === "score" ? Array.from({ length: question.criteria.length }, (_, index) => String(index)) : [];
    const probabilities = new Map(Object.entries(answer.probabilities));
    if (probabilities.size !== keys.length || keys.some(key => !probability(probabilities.get(key) ?? NaN))) return false;
    if (answer.type === "choice" && !keys.includes(answer.choice)) return false;
    // Presence of own `legend`, not its value: 0.7.0's legend type carries the recursive content type, which exhausts the compiler.
    if (answer.type === "score" && (!Number.isFinite(answer.score) || answer.score < 0 || answer.score > keys.length - 1 || !Object.hasOwn(answer, "legend"))) return false;
  }
  return true;
}

/**
 * What a response says the request cost, in USD: OpenRouter's `usage.cost`. On a BYOK request that `cost` is
 * OpenRouter's fee alone, while the upstream provider bills the inference, so it does not stand for the request's cost.
 * A missing, malformed, or BYOK cost is undefined, which leaves the request to the estimate; it is never an error.
 */
function reportedUsd(usage: unknown): number | undefined {
  if (usage === null || typeof usage !== "object") return undefined;
  const { cost, is_byok: byok } = usage as { cost?: unknown; is_byok?: unknown };
  return byok !== true && typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

/** Printable ASCII with no leading or trailing space, so an upstream id or provider name carries no control character or terminal escape. */
function validLabel(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && /^[\x20-\x7E]+$/.test(value) && value.trim() === value;
}

/**
 * The response `id` and `provider` a backend reported, OpenRouter's among them, each only when it validates. They name
 * the response rather than answer a question, so a missing or malformed one is left out, never an error.
 */
function responseIdentity(id: unknown, provider: unknown): { id?: string; provider?: string } {
  return { ...(validLabel(id) ? { id } : {}), ...(validLabel(provider) ? { provider } : {}) };
}

const CAP_LABELS: Record<BlockedCap["cap"], string> = {
  requestsPerDay: "daily request cap",
  inputTokensPerDay: "daily input-token cap",
  usdPerDay: "daily spend cap",
};

function capsDescription(caps: SpendCaps): string {
  const parts = [
    caps.maxRequests === undefined ? undefined : `${caps.maxRequests} per session`,
    caps.maxRequestsPerDay === undefined ? undefined : `${caps.maxRequestsPerDay} requests per day`,
    caps.maxInputTokensPerDay === undefined ? undefined : `${caps.maxInputTokensPerDay} input tokens per day`,
    caps.maxUsdPerDay === undefined ? undefined : `$${caps.maxUsdPerDay} per day`,
  ].filter((part): part is string => part !== undefined);
  return parts.length ? `Caps: ${parts.join(", ")}.` : "No request or spend caps are set.";
}

function evaluateBudget(requestsStarted: number, maxRequests: number, dailyBlocked: BlockedCap | undefined): BudgetState {
  if (dailyBlocked !== undefined) return { status: "daily_cap_reached", blocked: dailyBlocked };
  if (requestsStarted >= maxRequests) return { status: "session_cap_reached", used: requestsStarted, limit: maxRequests };
  return { status: "within_budget", remainingRequests: maxRequests - requestsStarted };
}

type ClientAuthSync = "unsynced" | "verified" | "degraded";
type AuthSyncEvent =
  | { readonly type: "verified" }
  | { readonly type: "failed"; readonly error: TypeSafeIntegrationError };

type AttemptState = "in_flight" | "succeeded" | "failed";
interface Attempt {
  succeed(inputTokens: number, outputTokens: number, costUsd: number): boolean;
  fail(): boolean;
}

function normalizeScoreLegends<Q extends Questions>(result: SystemOneResult<Q>): SystemOneResult<Q> {
  if (!result || typeof result !== "object" || !result.answers || typeof result.answers !== "object") return result;
  let changed = false;
  const answers: Record<string, unknown> = {};
  for (const [id, answer] of Object.entries(result.answers)) {
    if (answer && typeof answer === "object" && (answer as { type?: unknown }).type === "score" && Array.isArray((answer as { legend?: unknown }).legend)) {
      const legend = Object.fromEntries((answer as { legend: unknown[] }).legend.map((item, idx) => [String(idx), item]));
      answers[id] = { ...answer, legend };
      changed = true;
    } else {
      answers[id] = answer;
    }
  }
  return changed ? ({ ...result, answers } as SystemOneResult<Q>) : result;
}

const LOCAL_DEFAULT_TIMEOUT_MS = 30_000;

function createLocalWardenS1Transport(): {
  resolveEndpoint(forceRefresh?: boolean): Promise<DaemonEndpoint>;
  fetch: Fetch;
} {
  let cachedEndpoint: DaemonEndpoint | undefined;

  const resolveEndpoint = async (forceRefresh = false): Promise<DaemonEndpoint> => {
    if (!forceRefresh && cachedEndpoint) return cachedEndpoint;
    const stateDir = defaultWardenS1StateDir();
    const attached = await attachHealthyDaemon(stateDir);
    if (attached) {
      cachedEndpoint = attached;
      return attached;
    }
    if (process.env[MOCK_WEIGHTS_ENV] === "1") {
      cachedEndpoint = await ensureWardenS1Daemon({ runtime: "onnx", mockWeights: true, stateDir });
      return cachedEndpoint;
    }
    let status = getWardenS1Status();
    if (!status.ready && status.installed && status.runtime === "mlx" && !status.mlxPython) {
      status = getWardenS1Status(undefined, { refreshProbe: true });
    }
    if (!status.ready) {
      throw new TypeSafeIntegrationError(
        "configuration",
        status.diagnostic
          ? `Warden-S1 is not ready: ${status.diagnostic}`
          : "Warden-S1 local weights are not installed. Run /typesafe model download first.",
      );
    }
    cachedEndpoint = await ensureWardenS1Daemon({
      runtime: status.runtime,
      modelDir: status.modelDir,
      modelId: status.modelId,
      stateDir,
      ...(status.mlxPython ? { pythonBin: status.mlxPython } : {}),
      ...(status.ortRuntimePath ? { ortPath: status.ortRuntimePath } : {}),
    });
    return cachedEndpoint;
  };

  const localFetch: Fetch = async (input, init) => {
    const parsed = new URL(String(input));
    const suffix = `${parsed.pathname}${parsed.search}`;
    const dispatch = (endpoint: DaemonEndpoint): Promise<Response> => {
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${endpoint.token}`);
      return globalThis.fetch(`${endpoint.url}${suffix}`, { ...init, headers });
    };
    const hadCached = cachedEndpoint !== undefined;
    const endpoint = await resolveEndpoint(false);
    try {
      const response = await dispatch(endpoint);
      if (response.status === 401 && !init?.signal?.aborted) {
        // Singleton rotated its instance token; re-probe once.
        cachedEndpoint = undefined;
        const fresh = await resolveEndpoint(true);
        return await dispatch(fresh);
      }
      return response;
    } catch (error) {
      if (error instanceof TypeSafeIntegrationError || init?.signal?.aborted || !hadCached) throw error;
      // Cached singleton idle-exited; re-resolve or respawn once.
      cachedEndpoint = undefined;
      const fresh = await resolveEndpoint(true);
      return await dispatch(fresh);
    }
  };

  return { resolveEndpoint, fetch: localFetch };
}

/** A bounded, server-side TypeSafe client independent of Pi's runtime. */
export function createTypeSafe(options: TypeSafeOptions = {}): TypeSafe {
  const backend: ResolvedBackend = resolveBackend(options.backend);
  let apiKey = backend.local ? "warden-s1-local" : options.apiKey?.trim();
  const baseURL = backend.host;
  // Only a registry backend maps ids; a caller-supplied endpoint's model is sent as the caller wrote it. This is the
  // same derivation the extension prints, so the consent text and the request body cannot name different models.
  const mapModel = (model: string): string => (backend.name === undefined ? model : sentModelId(backend.name, model));

  if (!apiKey) {
    // The same resolution that authState() and ensureApiKey() report, so the status line and the request agree.
    const situation = keySituation(options.backend);
    if (situation.kind === "unusable") throw new TypeSafeIntegrationError("configuration", situation.reason);
    if (situation.kind === "environment" || situation.kind === "stored") apiKey = situation.key;
  }
  if (!apiKey) {
    const how = `Run /typesafe login${backend.name ? ` ${backend.name}` : ""} in Pi, or set ${backend.keyEnv}`;
    throw new TypeSafeIntegrationError("configuration", `No API key. ${how} in the environment.`);
  }
  const timeout = positiveInteger(options.timeoutMs ?? (backend.local ? LOCAL_DEFAULT_TIMEOUT_MS : 15_000), "timeoutMs");
  const maxInputBytes = positiveInteger(options.maxInputBytes ?? (backend.local ? LOCAL_MAX_INPUT_BYTES : DEFAULT_MAX_INPUT_BYTES), "maxInputBytes");
  const maxRequests = positiveInteger(options.maxRequests ?? DEFAULT_MAX_REQUESTS, "maxRequests");
  const callerRate = options.usdPerMTok === undefined ? undefined : nonNegativeNumber(options.usdPerMTok, "usdPerMTok");
  const caps = mergeCaps({
    maxRequests,
    ...(options.maxRequestsPerDay === undefined ? {} : { maxRequestsPerDay: positiveInteger(options.maxRequestsPerDay, "maxRequestsPerDay") }),
    ...(options.maxInputTokensPerDay === undefined ? {} : { maxInputTokensPerDay: positiveInteger(options.maxInputTokensPerDay, "maxInputTokensPerDay") }),
    ...(options.maxUsdPerDay === undefined ? {} : { maxUsdPerDay: positiveNumber(options.maxUsdPerDay, "maxUsdPerDay") }),
  }, capsFromEnvironment());
  const localTransport = backend.local && options.fetch === undefined ? createLocalWardenS1Transport() : undefined;
  const baseFetch = localTransport ? localTransport.fetch : options.fetch;
  // A backend with its own paths or model list fields gets a transport that rewrites them; the default backend keeps the caller's.
  const routed = backend.path !== undefined || backend.modelsPath !== undefined || backend.modelsField !== undefined ? backendFetch(backend, baseFetch) : baseFetch;
  // One wrapper ahead of both, so the backend's paths and the caller's own transport are covered; on Node the transport stays as it was.
  const transport = BUN_VERSION === undefined ? routed : readableTransport(routed ?? fetch);
  // The caller's input is validated as written, then mapped to the backend's id form; omitting it sends the backend's
  // own default, which the mapping leaves unchanged.
  const requested = options.model ?? backend.defaultModel;
  if (requested === undefined) throw new TypeSafeIntegrationError("configuration", `Backend "${backend.label}" names no defaultModel; pass model to createTypeSafe.`);
  if (typeof requested !== "string" || !requested.trim() || requested.length > 100) throw new TypeSafeIntegrationError("configuration", "model must be a nonempty string of at most 100 characters.");
  const model = mapModel(requested);
  // Checked on every backend, so a bad value fails where it is written rather than only once a user picks OpenRouter.
  const attribution = attributionHeaders(options.attribution);
  // Do not inherit SDK debug logging or alternate destinations from the environment.
  const client = new TypeSafeClient({
    apiKey,
    defaultModel: model,
    baseURL,
    timeout,
    retry: { maxRetries: 0 },
    // 0.7.0 zstd-compresses any body of 1 KiB or more by default; this package's five backends are unmeasured for it.
    compression: false,
    logLevel: "off",
    // App attribution is OpenRouter's own convention; every other backend gets exactly the SDK's headers.
    ...(backend.name === "openrouter" ? { defaultHeaders: attribution } : {}),
    ...(transport ? { fetch: transport } : {}),
  });
  // The caller's price wins; else the backend's price for the model sent; else the default. Each request is priced alone,
  // and only when its backend reports no cost.
  const rateFor = (sent: string): number => callerRate ?? backendPrice(backend, sent) ?? DEFAULT_USD_PER_MTOK;
  const usdPerMTok = rateFor(model);
  // The ledger's own rate only estimates input tokens that carry no recorded cost, so it follows the caller's price alone.
  const ledger = options.ledger ?? openUsageLedger(callerRate === undefined ? {} : { usdPerMTok: callerRate });
  let sessionUsd = 0;
  const usage = { requestsStarted: 0, requestsSucceeded: 0, requestsFailed: 0, inputTokens: 0, outputTokens: 0 };
  const authTarget = options.backend === undefined ? {} : { backend: options.backend };
  let authSync: ClientAuthSync = "unsynced";

  const syncAuth = (event: AuthSyncEvent): void => {
    switch (event.type) {
      case "verified":
        // Skip redundant disk writes while already verified; degraded transitions back to verified to clear lastFailure.
        if (authSync === "verified") return;
        authSync = "verified";
        recordAuthVerified(undefined, authTarget);
        return;
      case "failed":
        // Every failure writes because its timestamp anchors the rejection window.
        authSync = "degraded";
        recordAuthFailure(event.error, undefined, authTarget);
        return;
    }
  };

  // Single-settlement attempt machine keeps requestsStarted === requestsSucceeded + requestsFailed by construction.
  const startAttempt = (): Attempt => {
    let state: AttemptState = "in_flight";
    usage.requestsStarted += 1;
    ledger.recordStart();
    return {
      succeed(inputTokens: number, outputTokens: number, costUsd: number): boolean {
        if (state !== "in_flight") return false;
        state = "succeeded";
        usage.requestsSucceeded += 1;
        usage.inputTokens += inputTokens;
        usage.outputTokens += outputTokens;
        sessionUsd += costUsd;
        ledger.recordSuccess(inputTokens, outputTokens, costUsd);
        return true;
      },
      fail(): boolean {
        if (state !== "in_flight") return false;
        state = "failed";
        usage.requestsFailed += 1;
        ledger.recordFailure();
        return true;
      },
    };
  };

  const snapshot = (): UsageSnapshot => ({ ...usage, estimatedUsd: Math.round(sessionUsd * 1e6) / 1e6 });

  const typesafe: TypeSafe = {
    limits: backend.limits,
    getUsage: snapshot,
    getSpend: () => {
      const reached = ledger.blocked(caps);
      return {
        session: snapshot(),
        today: ledger.today(),
        caps,
        usdPerMTok,
        ...(reached === undefined ? {} : { blocked: reached }),
        budget: evaluateBudget(usage.requestsStarted, maxRequests, reached),
      };
    },
    async listModels(callOptions: Pick<EvaluationOptions, "signal"> = {}): Promise<string[]> {
      try {
        const models = await client.models.list(callOptions.signal === undefined ? {} : { signal: callOptions.signal });
        if (!Array.isArray(models)) throw new TypeSafeIntegrationError("response", `${backend.label} returned an unexpected model list.`);
        // A backend that serves its list publicly accepts any key, so a success there proves nothing about one.
        if (backend.modelsVerifyKey) syncAuth({ type: "verified" });
        return models.map(card => card?.name).filter((name): name is string => typeof name === "string" && name.length > 0 && name.length <= 100);
      } catch (error) {
        throw safeError(error, backend);
      }
    },
    async evaluate<Q extends Questions>(input: SystemOneRequest<Q>, callOptions: EvaluationOptions = {}): Promise<Evaluation<Q>> {
      const validated = prepareEvaluationRequest(input, { maxInputBytes, limits: backend.limits });
      // Checked on every backend, like `attribution`, and sent only to OpenRouter, whose request defines them.
      const traced = traceFields(callOptions);
      // A per-request model meets the same mapping as the client default; the schema already limited the caller's own id.
      const sentModel = validated.model === undefined ? model : mapModel(validated.model);
      const body = JSON.stringify({ ...validated, model: sentModel, ...(backend.name === "openrouter" ? traced : {}) });
      assertWithinByteLimit(body, maxInputBytes);
      if (callOptions.signal?.aborted) throw new TypeSafeIntegrationError("aborted", `${backend.label} request cancelled before submission.`);
      const budget = evaluateBudget(usage.requestsStarted, maxRequests, ledger.blocked(caps));
      if (budget.status === "daily_cap_reached") {
        // Name the cap, the used amount, and the day, so a long run stops loudly instead of burning tokens unnoticed.
        const reached = budget.blocked;
        throw new TypeSafeIntegrationError("budget", `${backend.label} ${CAP_LABELS[reached.cap]} reached (${reached.used} of ${reached.limit} on ${reached.day}); no request was submitted. Requests resume after the local day rolls over, or raise the cap deliberately.`);
      }
      if (budget.status === "session_cap_reached") {
        throw new TypeSafeIntegrationError("budget", `${backend.label} request limit reached (${budget.limit} attempts per client instance). ${capsDescription(caps)}`);
      }
      // Snapshot before awaiting so later mutations cannot change the request or validation.
      const request = JSON.parse(body) as SystemOneRequest<Q>;
      if (localTransport !== undefined) {
        await localTransport.resolveEndpoint(false);
      }
      const attempt = startAttempt();
      const start = performance.now();
      try {
        // The SDK takes the signal alone; the session and trace already travel in the body.
        const rawResult = await client.systemOne(request, callOptions.signal === undefined ? {} : { signal: callOptions.signal });
        const result = backend.local ? normalizeScoreLegends(rawResult) : rawResult;
        if (!validResult(result, request.questions)) throw new TypeSafeIntegrationError("response", `${backend.label} returned an unexpected answer or usage format.`);
        // An unreported count is not a count this package can add, price, or charge against a token cap.
        const inputTokens = result.usage.input_tokens ?? 0;
        const outputTokens = result.usage.output_tokens ?? 0;
        // What the backend billed, where it says so; else the estimate. Unrounded: a small request must still count toward the cap.
        const cost = (backend.reportsCost === true ? reportedUsd(result.usage) : undefined) ?? (inputTokens * rateFor(sentModel)) / 1e6;
        attempt.succeed(inputTokens, outputTokens, cost);
        syncAuth({ type: "verified" });
        const { id, provider } = result as { id?: unknown; provider?: unknown };
        return {
          ...responseIdentity(id, provider),
          model: result.model,
          answers: result.answers,
          usage: result.usage,
          elapsedMs: Math.round(performance.now() - start),
        };
      } catch (error) {
        const safe = safeError(error, backend);
        // The request was submitted, so it counts even when it fails; the reason stays visible in `authState()`.
        attempt.fail();
        syncAuth({ type: "failed", error: safe });
        throw safe;
      }
    },
    evaluateMany: <Q extends Questions>(requests: readonly SystemOneRequest<Q>[], batchOptions: BatchOptions = {}) => evaluateMany(typesafe, requests, batchOptions),
    evaluateAll: <Q extends Questions>(request: SystemOneRequest<Q>, batchOptions: BatchOptions & { maxQuestions?: number } = {}) => evaluateAll(typesafe, request, batchOptions),
  };
  return typesafe;
}
