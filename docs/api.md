# API

Everything `pi-typesafe` exports, for extension authors. The library has no dependency on Pi's runtime and is safe in tests. The README covers the tool, the commands, and how to write questions.

## The client

```ts
import { createTypeSafe, choice, noul, score } from "pi-typesafe";

const typesafe = createTypeSafe({ maxRequests: 5, maxUsdPerDay: 1 });
const result = await typesafe.evaluate({
  state: { title: "Login fails after update", body: "..." },
  questions: {
    area: choice("Which area does this report concern?", { auth: "Sign-in", ui: "Layout", other: null }),
    duplicate: noul("Does the report describe the same defect as `known_issue`?"),
    severity: score("How severe is the defect?", ["Cosmetic", "Workaround exists", "Blocking"]),
  },
});
result.answers.area.choice;      // "auth" | "ui" | "other"
result.answers.duplicate.noul;   // 0..1
result.answers.severity.score;   // 0..2, may be fractional
```

| Option | Default | Meaning |
| --- | --- | --- |
| `apiKey` | the backend's key (below) | Never returned |
| `backend` | `typesafe` | `typesafe`, `openrouter`, `commandcode`, `liquid`, `subq`, `nace`, `warden-s1`, or a caller-supplied endpoint object; picks the host, the request path, the default model, the key, and the request limits |
| `model` | `jev-latest` (`typesafe/jev-1.13` on OpenRouter, `typesafe/jev` on Command Code, `d1:free` on Liquid AI, `subq-snap-preview` on SubQ, `drex-v2.0` on Nace.AI, `warden-s1-752m` on Warden-S1) | No model is inferred from submitted content |
| `timeoutMs` | `15000` (`30000` on `warden-s1`) | Per request; no automatic retries. Liquid's `d1:free` is slow: see below |
| `maxInputBytes` | `65536` (`2097152` on `warden-s1`) | UTF-8 JSON bytes, not tokens; for Jev's context window on OpenRouter, see below |
| `maxRequests` | `20` | Attempts per client instance, failures included |
| `maxRequestsPerDay`, `maxInputTokensPerDay`, `maxUsdPerDay` | none | Local-day caps, persisted |
| `usdPerMTok` | the backend's price for the model sent, else `0.042` | Price in USD per million input tokens for the estimate and the USD cap; `0` means free. A value you pass wins over the backend's price; a cost the backend reports wins over both (see [Usage and spend](#usage-and-spend)) |
| `ledger` | the store next to the key | Inject a ledger in tests |
| `attribution` | pi-typesafe | How OpenRouter's app attribution names your app, `{ url, title?, categories?, hidden? }`; sent only to `openrouter`, see below |
| `fetch` | global fetch | Inject a transport for offline tests |

A `model` is mapped to the backend's own id form before it is sent: on OpenRouter a bare `jev-latest` goes as `~typesafe/jev-latest` and a bare `jev-1.13` (or `jev-1.13.0`) as `typesafe/jev-1.13`, while an id that already carries an author, such as `vendor/other`, passes unchanged, and TypeSafe sends ids as written. The same mapping applies to a per-request `model` inside `evaluate()`; the limits of 1–100 characters apply to your own id, before mapping. A caller-supplied endpoint's model is never mapped: `defaultModel` and a per-request `model` go on the wire as the caller wrote them. `sentModelId(backend, model?)` is that mapping, for a caller that prints or logs the id: the id a request carries on `backend` — your own id in the backend's id form, or the backend's default when `model` is absent — which is what the client sends, so printed text cannot name another model.

`DECISIONS_BACKENDS` is the registry behind `backend`: `typesafe`, `openrouter`, `commandcode`, `liquid`, `subq`, `nace`, and `warden-s1`. Command Code serves the same Jev decisions protocol at `api.commandcode.ai` under `/provider/v1/systemone`, with the model id `typesafe/jev`; its model list is public, under `/provider/v1/models`, and arrives in `data` with ids in `id`. Each entry carries `label`, `host`, `keyEnv`, and, when the service does not serve the SDK's own paths, `path` for the judgment request plus `modelsPath`, `modelsField`, and `modelsIdField` for the model list — OpenRouter's and Command Code's lists are renamed to the `models` the SDK reads, with each entry's `id` promoted to the `name` that `listModels()` returns. OpenRouter's catalogue at `/api/v1/models` lists chat models by default, not the models its Decisions API serves, so OpenRouter's `modelsPath` asks only for the models it serves at `/api/alpha/decisions` from the `typesafe` author (`/api/v1/models?endpoints=%2Fapi%2Falpha%2Fdecisions&model_authors=typesafe`): `listModels()` there returns Jev ids such as `typesafe/jev-1.13` and `~typesafe/jev-latest`, each of which goes on the wire unchanged when passed back as `model`. `modelsVerifyKey: false` marks a backend whose model list is public, and therefore proves nothing about the key: both OpenRouter and Command Code serve theirs without checking one, so `listModels()` there leaves the auth state unverified while the answer check is unchanged and a malformed reply stays a `response` error. `DEFAULT_BACKEND` is `"typesafe"`. `backendFromEnvironment(env = process.env)` reads the backend a Pi session uses from `PI_TYPESAFE_BACKEND` (the exported name `BACKEND_ENV`): an unset or blank variable means `DEFAULT_BACKEND`, and a name the registry does not know is a `configuration` error naming the valid ones, so a typo fails at session start instead of sending judgments to a host the operator did not choose. `modelFromEnvironment(env = process.env)` reads `PI_TYPESAFE_MODEL` (`MODEL_ENV`) and returns `undefined` when it is unset or blank, so the backend's own default applies; the value is the backend's own id as a caller writes it, and the client maps it to the backend's id form.

On `openrouter`, the judgment request and the model list carry OpenRouter's [app-attribution](https://openrouter.ai/docs/app-attribution) headers, which name pi-typesafe by default: `HTTP-Referer: https://github.com/DevMortimer/pi-typesafe`, `X-OpenRouter-Title: pi-typesafe`, and `X-OpenRouter-Categories: cli-agent`. An extension built on this library names itself with `attribution` (type `Attribution`): `url` goes as `HTTP-Referer`, which OpenRouter identifies the app by; `title` as `X-OpenRouter-Title`; at most two `categories`, comma-joined, as `X-OpenRouter-Categories`; and `hidden: true` as `X-OpenRouter-App-Visibility: hidden`, which OpenRouter applies only when a request creates the app. Your `attribution` replaces the default whole, so a field you leave out is not sent. The headers carry no key and no submitted content, and no other backend receives them, whatever `attribution` says. `attribution` is checked on every backend, so a bad value fails where it is written rather than once a user picks OpenRouter: `url` must be an absolute `https:` or `http:` URL of at most 200 printable ASCII characters with no user info, query, or fragment; `title` a nonempty string of at most 60 printable ASCII characters; each category a lowercase, hyphen-separated slug of at most 30 characters, such as `cli-agent` or `ide-extension`; and `hidden` a boolean. Any other value, or a field not named here, is a `configuration` error whose message never quotes the value.

On `openrouter`, `evaluate(request, { sessionId, trace })` also sends OpenRouter's [observability fields](https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-questions-and-answers-request). `sessionId` goes as `session_id`, which groups related requests, such as one conversation or agent run, in OpenRouter's logs and Broadcast, and is never sent to the model's provider. `trace` (type `Trace`) goes as `trace`, with `traceId`, `traceName`, `spanName`, `generationName`, and `parentSpanId` renamed to `trace_id`, `trace_name`, `span_name`, `generation_name`, and `parent_span_id`, for the destinations set up in OpenRouter's Broadcast settings. A field you leave out is not sent. `evaluateMany`, `evaluateAll`, and `ask` take the same two options and send them with every request they make, and like the rest of the body they count toward `maxInputBytes`. No other backend receives them, whatever you pass, but they are checked on every backend: `sessionId` and each `trace` field must be a nonempty string of at most 256 characters, OpenRouter's own bound on `session_id`, and `trace` may name no other field. Anything else is a `validation` error, raised before the request is sent or counted, whose message never quotes the value.

Each evaluation also names the response: `id` is the backend's id for it (OpenRouter's look like `gen-dec-1789738314-…`), `provider` is who served it (`TypeSafe` on OpenRouter), and `model` is the dated model that answered (`typesafe/jev-1.13-20260917` for a request sent as `typesafe/jev-1.13`). TypeSafe returns neither `id` nor `provider`, so both are optional, and a successful `ask` passes them on when they are there. On every backend, `id` and `provider` are passed on only when each is 1–256 printable ASCII characters with no leading or trailing space. A missing or malformed one is left out, never an error, and the answers are validated as before.

As of 2026-12-05, OpenRouter lists Jev's context window as 262,144 tokens, counting the state and the questions. Its [Jev guide](https://openrouter.ai/docs/guides/community/jev) adds that a request with more than about 32,000 bytes of text, or with an image, runs in TypeSafe's long-context mode, which TypeSafe says is slower and less accurate. `maxInputBytes` counts bytes of the serialized request, not tokens, and its 64 KiB default admits requests in both modes. To keep OpenRouter requests in the default mode, lower `maxInputBytes` to about 32,000.

Liquid AI (`liquid`) serves the same protocol at `api.liquid.ai` under `/decisions/v1/systemone`, with the key from `LIQUID_API_KEY` sent as a bearer token. Its model list, under `/decisions/v1/models`, uses the SDK's own `models` and `name` fields and checks the key (`modelsVerifyKey: true`), so `listModels()` there verifies it. Model ids go to Liquid unchanged. The default model is `d1:free` (free, 32,000 tokens per question); pass `model: "d1"` for the paid model (65,536 tokens per question). A registry entry may carry `prices`, USD per million input tokens by the model id as sent; `liquid` names `d1` at `0.040` and `d1:free` at `0`. A client with no `usdPerMTok` from you prices each request at its backend's price for the model it sends, and at `0.042` when the backend names no price for that model. `backendPrice(backend, model)` returns that registry price.

Liquid counts the state once per question, where TypeSafe counts it once per request. A request with N questions about one state therefore costs Liquid about N times the state: the same state of about 4,000 tokens with 3 questions was 4,301 input tokens on TypeSafe and 11,918 on Liquid.

Speed, measured on 2026-10-03 with one request at a time: `d1:free` took a median of about 14 seconds and sometimes failed with HTTP 504 after about 46 seconds; `d1` took about 0.5 seconds. With `d1:free`, raise `timeoutMs` above its 15-second default, or pass `model: "d1"`.

SubQ (`subq`) serves the same protocol at `api.subq.ai` under the SDK's own `/v1/systemone`, with the key from `SUBQ_API_KEY` sent as a bearer token. The default model is `subq-snap-preview`, priced at `0.05` USD per million input tokens; output is free. Model ids go to SubQ unchanged. Its model list, under `/v1/models`, is public (`modelsVerifyKey: false`) and arrives in `data` with ids in `id`, so `listModels()` there returns `subq-snap-preview` for any key and leaves the auth state unverified. SubQ accepts fewer questions in one request than TypeSafe: see [Limits](#limits).

Nace.AI (`nace`) serves the same protocol at `console.nace.ai` under the SDK's own `/v1/systemone`, with the key from `NACE_API_KEY` sent as a bearer token. The default model is `drex-v2.0`, priced at `0.06` USD per million input tokens; `drex-v1.5` is `0.05`, and `drex-max` and `drex-max-v1.1` are `0.03`. An alias or a retired id is billed at the version that answers it, so `drex-latest` and `nacedm-latest` are priced `0.06`, `drex-v1.0` `0.03`, and `drex-v1.1` `0.05`; `drex-max-finance` has no published price and falls back to the default estimate. Model ids go to Nace unchanged, so the default is the pinned `drex-v2.0` rather than the moving `drex-latest` alias, and a non-`drex-*` id is refused with HTTP 422. Its model list, under `/v1/models`, uses the SDK's own `models` and `name` fields and checks the key (`modelsVerifyKey: true`), so `listModels()` there verifies it and `/typesafe login nace` proves the key with the list. Nace declares no `limits`: it accepted a 1-option Choice, 2 and 33 Score levels, a 64-option Choice, and 64 questions in one request, so every schema-legal request is legal there and the schema's own bounds apply. Nace answers HTTP 422 to a `noul` that has neither `instructions` nor `criteria`, and `@typesafe-ai/sdk` 0.7.0 already refuses that question before the request is sent, so this package never bills it. Drex holds a request for up to 55 seconds upstream (the vendor's documented figure, not measured here); the 15-second default and the absence of automatic retry are unchanged, so raise `timeoutMs` for a heavy request. A repeated `evaluate` is a second billed request: only a `200` is billed, and `422`, `429`, and `5xx` cost nothing.

Warden-S1 (`warden-s1`) is a local loopback backend (`127.0.0.1`, `local: true`) that requires no API key, transmits nothing off-machine, and is priced at `$0` across all Warden-S1 model ids (`warden-s1-752m`, `warden-s1-752m-mlx-q4`, `warden-s1-752m-onnx-int4`). Its default input byte budget is `LOCAL_MAX_INPUT_BYTES` (2 MiB) for 128K-context evaluations and its default timeout is 30 seconds to cover cold-start model load. Without an injected `fetch`, `createTypeSafe({ backend: "warden-s1" })` attaches to an already-healthy `warden-s1-daemon.json` singleton in `PI_WARDEN_CACHE_DIR` (default `~/.cache/pi-warden/`) or spawns the standalone MLX (`DevMortimer/Warden-S1-752M-MLX-4bit` on Apple Silicon) or ONNX (`DevMortimer/Warden-S1-752M-ONNX-Int4` elsewhere) worker using the same weights and lock files as `pi-warden`. When weights are not installed and no healthy singleton is running, requests reject with `configuration` directing the user to `/typesafe model download`. `getWardenS1Status`, `downloadWardenS1`, `getWardenS1DaemonStatus`, `ensureWardenS1Daemon`, `attachHealthyDaemon`, and `stopWardenS1Daemon` are exported from the root library with zero Pi peer dependencies.

The ONNX worker picks its execution provider per platform: `cuda` on a Linux host with an NVIDIA device, `dml` on Windows, `cpu` otherwise. `PI_WARDEN_ONNX_PROVIDERS=cpu` overrides that choice and puts every session on the CPU provider, which is the escape hatch for a host whose DirectML or CUDA provider fails at inference rather than at session creation. The worker reads this setting only at startup. If you also use `pi-warden`, both packages share the daemon. Stop any running daemon and let `pi-typesafe` start it with the variable set.

The ONNX worker is started by a real Node.js executable, never by the host process that launched it, because a compiled Pi, Bun, or Deno binary parses the worker's `--host` and `--port` as its own CLI options. The runtime is resolved in this order: a nonblank `PI_WARDEN_NODE_BIN`, whose value is trimmed; otherwise `process.execPath` when its name is `node`, `nodejs`, or that name with `.exe`; otherwise the first `node` or `nodejs` executable file on `PATH` (`node.exe` on Windows). A whitespace-only override means unset. An override that is not an executable file, and a host with no Node on `PATH` at all, fail before the spawn with an error naming `PI_WARDEN_NODE_BIN` and the worker entrypoint; the host executable is never used as a fallback. A running shared daemon keeps the runtime it started with, so stop it before a changed override or PATH takes effect. Entrypoint selection is separate and unchanged: sibling `warden-s1-onnx-worker.js`, then `dist/warden-s1-onnx-worker.js`, then the TypeScript worker under `tsx`, with its prefix arguments kept.

`backend` also accepts a caller-supplied endpoint object (`BackendEndpoint`) wherever a backend name is accepted — `createTypeSafe`, `keySituation`, `resolveApiKey`, `authState`, `ensureApiKey`, and `safeError`. An endpoint names `label`, `host`, and `keyEnv`, and optionally `path`, `modelsPath`, `modelsField`, `modelsIdField`, `modelsVerifyKey`, `limits`, and `defaultModel`; it is validated on every call, never added to the registry, and without `defaultModel` requires `model` on `createTypeSafe`. `resolveBackend(nameOrEndpoint)` resolves either form to the validated `ResolvedBackend` the client uses (registry `name` when there is one, `host` as origin only, explicit `keyEnv`, `modelsVerifyKey`, and `limits`), and `backendHost(nameOrEndpoint)` returns just the destination host — `api.commandcode.ai`, `gw.example.com:8443` — for consent text. Validation is in this order, and every failure is a `configuration` error whose message never quotes a caller value (a host can carry credentials in its user info), except the label after it is validated:

| Rule | Refusal |
| --- | --- |
| `label` is a string, trimmed nonempty, at most 60 characters | `Backend label must be a nonempty string of at most 60 characters.` |
| `host` is an absolute `https:` URL with no user info, path, query, or fragment (`http:` only for a loopback host) | `Backend host must be an absolute https: URL with no user info, path, query, or fragment …` |
| `path`, when present, starts with `"/"` and carries no `?` or `#` | `Backend path must be a string that starts with "/".` |
| `modelsPath`, same rule | `Backend modelsPath must be a string that starts with "/".` |
| `modelsField` / `modelsIdField`, when present, nonempty strings | `Backend modelsField must be a nonempty string.` / `Backend modelsIdField must be a nonempty string.` |
| `modelsVerifyKey`, when present, a boolean | `Backend modelsVerifyKey must be a boolean.` |
| `limits`, when present, an object with only `maxQuestions` (1–32), `minChoiceOptions` and `maxChoiceOptions` (1–64, min at most max), `maxScoreLevels` (2–32), each a whole number | `Backend limits must be an object of whole numbers within the schema's bounds: …` |
| `keyEnv` is a name of letters, digits, and underscores, not starting with a digit | `Backend keyEnv must name an environment variable: letters, digits, and underscores, not starting with a digit.` |
| `keyEnv` is not `TYPESAFE_API_KEY` in any case | `Backend keyEnv must not be TYPESAFE_API_KEY: the TypeSafe key is only sent to the typesafe backend. Give this endpoint its own variable.` |
| `defaultModel`, when present, trimmed nonempty, at most 100 characters | `Backend defaultModel must be a nonempty string of at most 100 characters.` |

Anything that is neither a registry name nor such an object is refused with `backend must be a registry name or a backend object.`

Every backend takes its key from its own environment variable first, then from the `/typesafe login` store. The store keeps one key per backend: a registry key under the backend name, an endpoint key under its `keyEnv`. A key stored for one backend is never read for another, and the TypeSafe key is only ever sent to the typesafe backend. `createTypeSafe` with no `apiKey` and no key for the backend fails with `No API key. Run /typesafe login <backend> in Pi, or set <keyEnv> in the environment.` before any request is built. Pass the same `backend` to `authState`, `keySituation`, and `ensureApiKey` so what you report matches what you send.

`evaluate(request, { signal })` validates before sending and rejects with `TypeSafeIntegrationError`. `code` is one of `configuration`, `validation`, `budget`, `aborted`, `timeout`, `http`, `connection`, `response`; messages never contain upstream bodies, keys, or your submitted state, and no header value except a numeric `Retry-After` count in seconds (quoted by the 429 advice as `Retry after <n> seconds.`). The advice is backend-aware: a 401 names the backend's own key variable (`Check TYPESAFE_API_KEY.`, `Check OPENROUTER_API_KEY.`, `Check COMMANDCODE_API_KEY.`, or `Check <keyEnv>.` for an endpoint), and a 402 says `Check your account balance.` except on OpenRouter, which says `Insufficient credits. Add credits at https://openrouter.ai/credits.` Every `TypeSafeIntegrationError` exposes non-enumerable `disposition` (`ErrorDisposition`) and `retryable` getters on its prototype, and `classifyError(error)` classifies any `TypeSafeIntegrationError`, SDK error, failed `AskAnswer`, or unknown throwable into either `{ status: "transient", retryable: true, retryAfterSeconds? }` (`timeout`, `connection`, HTTP 408/429/5xx) or `{ status: "permanent", retryable: false, target }` (`credentials` for 401, `billing` for 402, `permission` for 403, `validation` for 400/404/422 or `validation`, `configuration`, `budget`, `cancelled` for `aborted`, `response`). `listModels()` verifies the key without counting toward `maxRequests`, except on a backend whose model list is public (`modelsVerifyKey: false`, or an endpoint that does not set `modelsVerifyKey: true`), which accepts any key and leaves the auth state unverified.

## Admission

`prepareEvaluationRequest(value, { maxInputBytes, limits })` is the one admission rule, used by the tool, the playground, and `evaluate`. It runs every stage in `ADMISSION_STAGES` (`["normalize", "json_safe", "supported_shape", "schema", "backend_limits", "byte_budget"]`, typed by `AdmissionStage`) in strict order: normalize the near-miss aliases a model produces (`options` / `levels` / `choices` for `criteria`, a string Noul criterion, a label array for a Choice), reject non-JSON values (cycles, getters, `NaN`/`Infinity`), refuse unsupported shapes by name, validate the schema, check `limits` when given, then enforce the byte budget. `parseEvaluationRequest(value)` runs the `json_safe` -> `supported_shape` -> `schema` subset through the same stage reducer. Two shapes it refuses by name: a `box` question — 0.7.0's own question type for locating a subject in the request's image, while this package sends only `noul`, `choice`, and `score` — and a `null` state, which 0.7.0 no longer accepts. Both raise a `validation` error that names the field. `DEFAULT_MAX_INPUT_BYTES`, `DEFAULT_MAX_QUESTIONS`, and `DEFAULT_MAX_REQUESTS` hold the shared defaults.

## Limits

A backend can accept less in one request than the schema allows. `BackendLimits` names what one request may ask: `maxQuestions`, `minChoiceOptions`, `maxChoiceOptions`, and `maxScoreLevels`. `DEFAULT_BACKEND_LIMITS` holds the schema's own bounds — 32 questions, 1–64 Choice options, 32 Score levels — and applies to every backend that declares none: `typesafe`, `openrouter`, `commandcode`, `liquid`, `nace`, and an endpoint without `limits`.

| Backend | Questions | Choice options | Score levels |
| --- | --- | --- | --- |
| `subq` | 1–16 | 2–64 | 2–10 |
| every other registry backend | 1–32 | 1–64 | 2–32 |

A registry entry or an endpoint declares its own in `limits`; a field it leaves out keeps the schema's bound, and no limit can be above it. Read the active backend's limits without a request from `client.limits` (absent only on a `TypeSafe` you build by hand) or `resolveBackend(nameOrEndpoint).limits`; `client.limits.maxQuestions` is 16 on `subq` and 32 on `typesafe`.

`evaluate`, and so `evaluateMany` and `evaluateAll`, refuses a request over its backend's limits before it is sent, with a `validation` error that names the count and the limit: `Evaluation exceeds the backend's limits: 17 questions, at most 16 per request. evaluateAll splits a request to this limit.` The refused request does not count toward `maxRequests` or the daily caps.

## Batching

`evaluate` is one request: up to the backend's `maxQuestions` (32, or 16 on SubQ) questions about one state. Both batching calls preserve input order, bound concurrency (`concurrency`, default 4), never throw, and stop submitting once a `budget` or cancellation failure appears.

| Call | Use |
| --- | --- |
| `evaluateAll(request, { maxQuestions })` | One state, any number of questions: chunks of the client's `maxQuestions` limit (or your smaller `maxQuestions`; a larger one is capped) share the state, then merge into one `answers` map with usage summed |
| `evaluateMany(requests)` | Several requests: per-request results plus merged answers, `failures`, `skipped` |
| `chunkEvaluationRequest(request, { maxQuestions, backend })` | The splitter alone; a pure function, no validation. Chunks of the question limit of `backend` (default `typesafe`: 32), or your smaller `maxQuestions`; a larger one is capped |
| `fanOut(items, worker, { concurrency, signal, stopOn })` | The pool underneath, for your own work |

Every item comes back as a 3-variant `Settled<T>` union discriminated on `status` (`SettledStatus`: `"succeeded" | "failed" | "skipped"`): `{ status: "succeeded", ok: true, index, value }`, `{ status: "failed", ok: false, skipped: false, index, error }`, or `{ status: "skipped", ok: false, skipped: true, skipReason, index, error }` (`SkipReason`: `"aborted" | "stopped"`). Both `ok` / `skipped` narrowing and exhaustive `switch (item.status)` work. The pool records the first stop transition only: if `stopOn` halts the pool on a `budget` error and `signal` aborts while in-flight requests drain, unstarted items still carry `skipReason: "stopped"` and `error.code === "budget"`.

## Usage and spend

`getUsage()` returns this client's session counters (`requestsStarted`, `requestsSucceeded`, `requestsFailed`, `inputTokens`, `outputTokens`, `estimatedUsd`). `getSpend()` adds today's persisted totals, the caps in force, the reached daily cap (`blocked`, never masked by `maxRequests`), and the explicit `budget` state (`BudgetState`: `{ status: "within_budget", remainingRequests }`, `{ status: "session_cap_reached", used, limit }`, or `{ status: "daily_cap_reached", blocked }`).

Day caps live in `~/.pi/agent/pi-typesafe/usage.json` (owner-only, atomic, best-effort: an unwritable ledger never fails a request) and roll over at local midnight. Every process that writes the ledger adds its counts to the file's current content under a lock file next to it (`usage.json.lock`), and `today()`, `blocked()`, and `describe()` read the file, so a day cap counts every process. An update waits at most 200 milliseconds for the lock; a lock older than 5 seconds belongs to a dead process and is taken over. A count that could not be written in time stays in the process and is added with its next update, or by `flush()`, which you can call before a process exits. Versions before 0.9.1 replace the whole file on each write and can still erase the counts of other processes.

| Option | Environment | Bounds |
| --- | --- | --- |
| `maxRequestsPerDay` | `PI_TYPESAFE_MAX_REQUESTS_PER_DAY` | requests |
| `maxInputTokensPerDay` | `PI_TYPESAFE_MAX_INPUT_TOKENS_PER_DAY` | input tokens |
| `maxUsdPerDay` | `PI_TYPESAFE_MAX_USD_PER_DAY` | reported or estimated spend |

The environment may lower an explicit cap, never raise it. A reached cap raises a `budget` error that names the cap, the amount used, and the day, before anything is submitted. Cost is estimated from input tokens only, because output is free. Each request is priced when it is recorded, at its own model's price, so one ledger can hold requests to backends and models with different prices and the day's spend, and the `maxUsdPerDay` cap, add up what each request cost; requests to a free model add nothing. A backend that reports what each request was billed is recorded at that instead of an estimate: `openrouter` (`reportsCost: true` in its registry entry) answers with `usage.cost` in USD, so the session's `estimatedUsd`, the day's spend, the `maxUsdPerDay` cap, and the status lines follow what OpenRouter charged, whatever `usdPerMTok` says. A missing or malformed `cost` — anything but a finite, non-negative number — is ignored, never an error, and that request is estimated as before; so is the `cost` of a BYOK request (`usage.is_byok: true`), which is OpenRouter's fee alone, not what the upstream provider charged. No other backend's `usage.cost` is read, and a caller-supplied endpoint cannot declare `reportsCost`. A token count the API did not report (0.7.0 reports `null`) adds nothing to the session or daily totals and is priced at zero, because there is nothing to count or price; the request still counts as an attempt against the request cap. A ledger file written before costs were recorded keeps working: days without a recorded cost are estimated at the ledger's `usdPerMTok` (default `0.042`).

`openUsageLedger(options)`, `usagePath()`, `estimateUsd(tokens, usdPerMTok)`, `capsFromEnvironment(env)`, and `mergeCaps(explicit, environment)` expose the same arithmetic for your own display.

## Auth state

`authState({ backend })` never throws for a valid backend. An invalid backend — an unknown name or an endpoint object that fails validation — throws the same `configuration` error as `resolveBackend`, so validate a user-supplied endpoint with `resolveBackend` first. It reports `backend` (the value you passed, `typesafe` by default — a name or your endpoint object), `status` (`AuthStatus`: `missing`, `unusable`, `rejected`, `rejection_expired`, `unverified`, or `verified`), `kind` (`environment`, `stored`, `local`, `missing`, `unusable`), `keyName`, `path`, `reason`, `verified`, `verifiedAt`, `lastFailure`, and `usable` — `usable` is false when no key is present, or when a stored HTTP 401 rejection is younger than fifteen minutes; a 403 refuses one request (insufficient permissions, a guardrail block, moderation, or a provider cap), so it is still recorded in `lastFailure` and still shown, but it never makes a key unusable. After that window the record is honest rather than silent: `status` is `rejection_expired`, `usable` is true again, `verified` follows `verifiedAt`, and `describeAuth` says the key was rejected at that time and that the next request proves it. Name the backend you pass to `createTypeSafe`, or the report describes a key you do not send. Verification and failure records in `auth-state.json` are stored per backend (keyed by registry name or endpoint `keyEnv`), so a 401 on one backend never contaminates another; legacy top-level `{ verifiedAt, lastFailure }` files heal into `typesafe` on read.

`describeAuth(state)` turns that into `{ level: "ok" | "warning" | "error", text }` for a status line or a log, and reads `state.status` from the snapshot it is given rather than re-reading disk. `error` means judgments will fail or the key was rejected inside the window; `warning` means the key is unverified, or its rejection expired and the next request will prove it. The extension calls both at session start and after a 401 rejection, so an enabled-but-unusable setup is never reported as working. Every message names the backend that answered — `TypeSafe`, `OpenRouter`, `Command Code`, `Liquid AI`, `SubQ`, `Nace.AI`, or your endpoint's `label` — in its aborts, timeouts, connection and response failures, HTTP statuses, and budget refusals. Nothing in this package skips a judgment, so the text says a judgment will fail.

`recordAuthVerified(at?, { backend?, path? })` is called by `listModels()` (when `modelsVerifyKey` is true) and by any successful request after an unverified or degraded state; `recordAuthFailure(error, at?, { backend?, path? })` records what degraded that backend; `clearAuthState(backendOrOptions?)` removes the whole file with no backend argument or clears only the named backend's record; `transitionAuthRecord(record, event)` is the pure reducer behind all three writers. `keySituation(backend)` and `keySourceLabel(situation)` remain the lower-level, frozen-for-existing-callers pair, and `resolveApiKey(backend)` the pre-0.4.0 one; the `backend` argument is optional and defaults to `typesafe`. An environment situation names the variable it read in `keyEnv`.

## Asking without throwing

```ts
import { ask } from "pi-typesafe";

const answer = await ask(typesafe, request, { timeoutMs: 5_000, signal: mySignal });
if (!answer.ok) return { skipped: answer.errorCode === "budget" };
answer.answers; // typed, plus model, usage, elapsedMs, and id and provider when the backend sent them
```

`ask` merges its deadline into your signal, takes any object with `evaluate` (so tests pass a stub), and never throws: a failure is `{ ok: false, error, errorCode }` with pi-typesafe's own message. Unknown failures become a fixed message, so nothing from the transport reaches the user. Pass any failed `AskAnswer` to `classifyError(answer)` to get its `ErrorDisposition` (`transient` vs `permanent`) without parsing `answer.error`.

## Calibration: `pi-typesafe/calibrate`

A small, domain-free toolkit for turning labelled cases into thresholds.

```ts
import { calibrate, formatCalibration, replay, samplesOf } from "pi-typesafe/calibrate";

const results = await replay(cases, data => scoreOne(data), { concurrency: 6 });
console.log(formatCalibration(calibrate("action guard", samplesOf(results).samples, { minPrecision: 0.8 })));
```

| Export | Purpose |
| --- | --- |
| `auc(samples)` | Rank-based AUC (Mann–Whitney, ties count half); undefined when one class is empty |
| `metricsAt(samples, threshold)`, `sweep(samples, thresholds)` | Confusion counts plus precision, recall, and flag rate |
| `defaultThresholds(samples)`, `pickThreshold(rows, selection)` | The distinct-score grid, and threshold picking via `ThresholdSelection` (`{ mode: "best_f1" }` or `{ mode: "floors", minPrecision?, minRecall? }`, or plain `{ minPrecision?, minRecall? }`) |
| `calibrate(name, samples, options)`, `formatCalibration(calibration)` | AUC, the sweep, a recommendation, and what it misses and flags, as text |
| `replay(cases, score, options)`, `samplesOf(results)` | Run labelled cases through any scorer with bounded concurrency, return a `ReplayResult<T>` discriminated union on `status` (`"scored" \| "failed" \| "skipped"`), then extract the scored samples |

`replay` stops on a `budget` failure like the batching calls, turns non-finite scorer outputs (`NaN`, `Infinity`) into `status: "failed"` (`score: undefined`, error `"The scorer returned a non-finite score."`) at the replay boundary, and reports each failure with the scorer's own message unless you pass `describeError`.

## Login helpers: `pi-typesafe/ui` and `pi-typesafe/login`

`pi-typesafe/ui` exports `ensureApiKey(ctx, { backend })`, `loginWithPrompt(ctx, { backend })`, and `promptForApiKey(ctx, label)` using Pi's hidden input dialog. `ensureApiKey` returns the existing key source, or prompts, proves, and stores a key for that backend (`undefined` when the user cancels). The proof is the backend's model list when that list checks the key; otherwise it is one judge request, because a public list accepts any key. `loginWithPrompt` resolves to `{ path, models? }` — `models` is absent when one request proved the key. These need Pi's TUI, so call them only from extension command handlers.

`pi-typesafe/login` exports the host-neutral `ensureApiKey(ctx, { backend, prompt })`, `loginWithPrompt(ctx, { backend, prompt })`, and `transitionLogin` without importing Pi's TUI, so other hosts (such as OMP) can plug in their own masked secret prompt while sharing the exact same verification, rollback, and credential-store rules.

## One agent tool

`typesafe_evaluate` is the only tool the package registers. It already accepts typed Choice, Score, and Noul questions, including the aliases above, so a separate "ask Jev" tool would duplicate the admission seam and give the model two ways to do one thing. `ask()` is the author-facing half of that seam; both run through `prepareEvaluationRequest`, so what one accepts the others accept. The tool and the `/typesafe` commands follow `PI_TYPESAFE_BACKEND` and `PI_TYPESAFE_MODEL`, resolved once when the extension loads: the host in the consent line and the model in the status line both come from the backend actually used, so the text never names `api.typesafe.ai` while the requests go elsewhere. Because the backend names the host every request goes to, changing either variable requires a session reload.

Your extension owns its own user consent and budget; `/typesafe enable` applies only to this package's tool. See [`../examples/decision-extension.ts`](../examples/decision-extension.ts) and [pi-warden](https://github.com/DevMortimer/pi-warden) for a full extension built this way.
