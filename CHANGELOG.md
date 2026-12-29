# Changelog

## Unreleased

## 0.19.2

### Fixed

- Start the Warden-S1 ONNX worker with a real Node.js executable when the host is a compiled Pi or another non-Node runtime. A trimmed, nonblank `PI_WARDEN_NODE_BIN` overrides the runtime; otherwise a Node-named `process.execPath` is preserved, then Node is sought on `PATH`. Invalid overrides and missing Node fail with actionable errors instead of launching the host executable. Restart the shared daemon after changing the override (#61).

### Changed

- Remove the macOS Node 24 job from CI. Linux Node 22.19.0, 24, and 26, Bun, workflow, and package checks remain (#61).

## 0.19.1

### Fixed

- If Warden-S1 starts on Windows but DirectML fails on the first evaluation, set `PI_WARDEN_ONNX_PROVIDERS=cpu` before starting the ONNX worker to run on CPU instead. This also works on Linux with CUDA. Restart the shared daemon for the setting to take effect. Thanks to @Bonzokoles for the fix and Windows testing (#56, #57).

## 0.19.0

### Added

- On the `openrouter` backend, `evaluate(request, { sessionId, trace })` sends OpenRouter's observability fields: `session_id`, and `trace` with `trace_id`, `trace_name`, `span_name`, `generation_name`, and `parent_span_id` from the new `Trace` type (#19). `evaluateMany`, `evaluateAll`, and `ask` take the same options and send them with every request. `sessionId` and each trace field are validated on every backend as nonempty strings of at most 256 characters, and no other backend receives them.
- Evaluations and successful `ask` answers carry the response `id` and `provider` a backend reports, such as OpenRouter's `gen-dec-…` id and `TypeSafe` (#19). Each is passed on only when it is 1–256 printable ASCII characters with no leading or trailing space; a missing or malformed one is left out, never an error.

### Docs

- Document Jev's context window on OpenRouter, 262,144 tokens, and the roughly 32,000 bytes of text above which a request runs in TypeSafe's long-context mode, next to the byte-based `maxInputBytes` limit in the README and the API reference (#19).

## 0.18.0

### Added

- oh-my-pi (OMP 19.4.1) host entry (`extensions/omp.js`, registered via `omp.extensions`) backed by a host-neutral extension core (`src/extension-core.ts`), OMP's native masked secret input (`ctx.ui.input(..., { secret: true })`), and display-only `excludeFromContext: true` result rendering while sharing Pi's credential store (#51).
- Host-neutral `pi-typesafe/login` subpath export (`loginWithPrompt`, `ensureApiKey`, `transitionLogin`, `LoginOptions`) taking an injected `prompt` callback without importing Pi's TUI; `pi-typesafe/ui` preserves the existing Pi signatures unchanged (#51).

## 0.17.0

### Added

- OpenRouter app-attribution headers (`HTTP-Referer`, `X-OpenRouter-Title`, `X-OpenRouter-Categories`, and, when asked, `X-OpenRouter-App-Visibility: hidden`) on the `openrouter` backend's judgment request and model list, naming pi-typesafe by default (#17). The new `createTypeSafe` option `attribution` (type `Attribution`) lets an extension built on this library name itself instead; it is validated on every backend, and no other backend receives the headers.
- Requests on the `openrouter` backend are recorded at the cost OpenRouter reports in `usage.cost` (USD) instead of the input-token estimate, so `maxUsdPerDay`, `getUsage().estimatedUsd`, `getSpend()`, and the status lines follow what was billed (#18). A missing or malformed cost, or the fee-only cost of a BYOK request, keeps the estimate and never fails the response. Registry entries declare this with the new `RegistryBackendConfig.reportsCost`; caller-supplied endpoints cannot.

### Fixed

- `listModels()` on the `openrouter` backend returns the Jev ids OpenRouter's Decisions API accepts, such as `typesafe/jev-1.13` and `~typesafe/jev-latest`, instead of OpenRouter's chat-model catalogue, which lists none of them (#16). The model list now asks `/api/v1/models` for the models served at `/api/alpha/decisions` by the `typesafe` author; the `BackendConfig` fields are unchanged.

## 0.16.0

### Added

- First-class local `"warden-s1"` backend (`127.0.0.1` loopback daemon, zero API key, `$0` pricing, 2 MiB `LOCAL_MAX_INPUT_BYTES` default ceiling, 30 s cold-start timeout) sharing `~/.cache/pi-warden/` weights (`DevMortimer/Warden-S1-752M-MLX-4bit` on Apple Silicon MLX, `DevMortimer/Warden-S1-752M-ONNX-Int4` elsewhere) and the `warden-s1-daemon.json` singleton daemon with `pi-warden`.
- Standalone `/typesafe model status`, `/typesafe model download`, and `/typesafe help` commands with tab completions, plus local zero-key readiness in `authState`, `describeAuth`, `ensureApiKey`, and `loginWithPrompt`.
- Strictly at-most-once persisted contextual Warden-S1 hint (`~/.pi/agent/pi-typesafe/state.json`) shown only on missing cloud API key or cloud context-limit (>33K tokens HTTP 400 / >64 KiB byte budget) and timeout errors, with zero upstream body leakage and zero repeat nagging.
- Quiet Warden-S1 attribution line on `/typesafe model download` completion, `/typesafe model status`, and the `/typesafe` status/help footer (never in `typesafe_evaluate` results or turn notifications).

## 0.15.1

### Changed

- Optional `peerDependencies` for `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` now accept `>=0.85.1 <2` (previously `<1`), matching Pi 1.x (`1.4.0`) without `ERESOLVE` peer conflicts while keeping Pi 0.85+ compatible.

## 0.15.0

### Added

- Explicit discriminated-union state machines across auth, budgets, error handling, batching, calibration, admission, login, and the Pi extension:
  - `AuthStatus` (`missing`, `unusable`, `rejected`, `rejection_expired`, `unverified`, `verified`) on `AuthState.status` and pure `transitionAuthRecord(record, event)`, with optional backend and path targeting on `recordAuthVerified`, `recordAuthFailure`, and `clearAuthState`.
  - `BudgetState` (`within_budget`, `session_cap_reached`, `daily_cap_reached`) on `SpendReport.budget`.
  - `ErrorDisposition` (`transient` with optional `retryAfterSeconds` vs `permanent` with remediation `target`), pure `classifyError(error)` supporting `TypeSafeIntegrationError`, SDK errors, failed `AskAnswer` envelopes, and unknown throwables, plus non-enumerable `disposition` and `retryable` getters on `TypeSafeIntegrationError.prototype` that keep `JSON.stringify` and deep-equality shapes unchanged.
  - 3-variant `Settled<T>` discriminated on `status` (`"succeeded" | "failed" | "skipped"`, with `skipReason: "aborted" | "stopped"` on skipped items), 3-variant `ReplayResult<T>` discriminated on `status` (`"scored" | "failed" | "skipped"`), `ThresholdSelection` modes (`best_f1` vs `floors`) in `pickThreshold`, `ADMISSION_STAGES` / `AdmissionStage`, and interactive login/prompt state types on `pi-typesafe/ui`.

### Changed

- `auth-state.json` now stores verification and failure records per backend under `backends[credentialId(backend)]` (`version: 1`) so an HTTP 401 or `clearAuthState(backend)` on one backend never affects another. Existing pre-0.15 top-level `{ verifiedAt, lastFailure }` files heal on read into `typesafe` and migrate on the next write.
- `prepareEvaluationRequest` and `parseEvaluationRequest` run through one ordered `ADMISSION_STAGES` reducer, keeping every existing validation rule and message unchanged.

### Fixed

- When `PI_TYPESAFE_BACKEND` names an invalid backend, `/typesafe enable`, `/typesafe setup`, `/typesafe test`, and `/typesafe playground` now decline with a warning naming `PI_TYPESAFE_BACKEND` instead of falling back to `api.typesafe.ai`.
- A client instance that succeeded, failed with HTTP 401, and later succeeded again now clears `lastFailure` and restores `verified` in `auth-state.json`; previously a one-way flag suppressed `recordAuthVerified` after the first success.
- Session degradation callouts re-arm after recovery (a successful evaluation or active `/typesafe login`), so a second key rejection later in the same session is reported instead of suppressed; `/typesafe status` and `/typesafe setup` also surface exhausted per-session attempt caps (`20/20`).
- Candidate-key judge probes during `/typesafe login` on backends with public model lists (`openrouter`, `commandcode`, `subq`) run against an isolated in-memory ledger and restore `auth-state.json` on failure, so a mistyped or rejected key never writes `usage.json`, trips daily caps, or marks an active backend rejected; `KeyPrompt` settles at most once on trailing input.
- Reaching `maxRequests` no longer masks a reached daily cap in `getSpend().blocked`.
- `fanOut` records the first pool stop transition so a late `AbortSignal` abort during drain cannot overwrite a prior `budget` stop, stamps unstarted items after a budget stop with `code: "budget"`, and `replay` turns non-finite scorer outputs (`NaN`, `Infinity`) into `status: "failed"` at the replay boundary.

## 0.14.0

### Added

- Nace.AI is a judgment backend, `nace` on `console.nace.ai` with the key from `NACE_API_KEY` and the model `drex-v2.0`. It serves the SDK's own request and model-list paths, so the list verifies a key and `/typesafe login nace` proves one with it. Prices follow the published rates per million input tokens: `drex-v2.0` $0.060, `drex-v1.5` $0.050, `drex-max` and `drex-max-v1.1` $0.030, with each alias priced at the version that answers it. Nace declares no narrower limits, because it accepted every request shape the schema allows.

## 0.13.2

### Fixed

- A request refused with HTTP 403 no longer marks the key as rejected. `authState()` reported `usable: false` for every later call, with no expiry, after a single 403 — a status that means insufficient permissions, a guardrail block, moderation, or a provider cap, each of which belongs to one request. A 403 is still recorded in `lastFailure` and still shown, and it no longer changes `usable` or `verified`. Only an HTTP 401 rejects the key, and that rejection now expires fifteen minutes after it was recorded: `usable` returns to true, `verified` follows `verifiedAt`, and `describeAuth()` says the key was rejected at that time and that the next request proves it. A state file written by 0.13.1 heals on read, with no reset and no schema change; the stored timestamp was already there, and nothing was reading it.
- A repeated failure refreshes the stored record every time, so a second identical 401 restarts the fifteen-minute window instead of letting the first one expire while the key still fails.
- Request-outcome and budget messages name the backend that answered — `TypeSafe`, `OpenRouter`, `Command Code`, `Liquid AI`, `SubQ`, or a caller's endpoint label — instead of always saying TypeSafe. The abort, timeout, connection, and response messages and the session and daily cap errors change the same way.
- `/typesafe status` and the session-start notice say that a judgment will fail instead of saying it is skipped, because nothing in this package skips one.

## 0.13.1

### Fixed

- A judge request made under Bun no longer fails with `TypeSafe returned an unreadable or unexpected response.` The SDK buffers a response by taking a reader on its body and releasing it, which Bun counts as using the body, so the SDK's own `response.text()` threw `TypeError: Body already used`. Under Bun the transport now reads the body and hands the SDK a replay of it; under Node the transport handed over is unchanged, whether it is the default one or the caller's own. Verified against a local HTTP server with `@typesafe-ai/sdk` 0.7.0, measured under Bun 1.4.4 and Node 26: one request per judgment, the parsed answers returned, a non-2xx status and its headers reported unchanged, and an aborted request still rejected as aborted. The same test file runs on the Node 22.19, 24, and 26 jobs and under Bun in CI.

## 0.13.0

### Changed

- A `box` question is refused with a `validation` error that names it. `@typesafe-ai/sdk` 0.7.0 added the type, which locates a subject in the request's image; this package sends `noul`, `choice`, and `score`, and its state carries no image.
- A `null` state is refused with a `validation` error that names it, because 0.7.0 types `state` as a non-null entry.
- A token count the API did not report (`usage.input_tokens` or `output_tokens` is `null` in 0.7.0) adds nothing to the session or daily totals and costs nothing, and the result renders it as `not reported` instead of `null`.
- The package requires `@typesafe-ai/sdk` 0.7.0.
- Requests are sent uncompressed. 0.7.0 compresses any body of 1 KiB or more with zstd by default, and none of this package's five backends is measured for that encoding.

## 0.12.0

### Added

- The login store keeps one key per judgment backend: a registry name, or an endpoint's `keyEnv`. `keySituation`, `authState`, `ensureApiKey`, and `createTypeSafe` read the key stored for the backend in play, so a key stored for one backend is never sent to another. A backend's own environment variable still wins over its stored key.
- `/typesafe login [backend]` prompts with that backend's name, proves the key before saving, and stores it under that backend. TypeSafe and Liquid AI are proved with their model list, which checks the key; SubQ, OpenRouter, and Command Code are proved with one judge request, because their public model list accepts any key. A failed proof stores nothing.
- `/typesafe logout [backend]` removes one backend's key and leaves the others. With no backend named, both commands act on the session's own backend (`PI_TYPESAFE_BACKEND`), and a logout of that backend turns judgments off for the session.

### Changed

- `/typesafe login` and `/typesafe logout` no longer decline on a backend other than TypeSafe. One rule now covers every backend: the stored key is used unless the backend's environment variable is set, and then the variable wins. On a backend whose variable is set, `login` says so instead of prompting, and `logout` removes the stored key while saying the variable still wins.
- The README and `.env.example` no longer say that `/typesafe login` does not apply to another backend.

### Removed

- `usesTypesafeKey` is no longer exported: every backend has a login store now, so no caller needs to ask. This is a minor release, per CONTRIBUTING.

### Fixed

- `ask`'s deadline fired only while some other handle kept the Node event loop alive. `AbortSignal.timeout`'s timer is unref'd, so a call whose only pending work was the deadline never settled and CI reported it as `Promise resolution is still pending but the event loop has already resolved` on Node 22.19.0. The deadline is now a ref'd timer cleared when the call settles, so the documented `timeoutMs` bounds the call on every supported Node version.

### Storage and downgrade

- The store file is now `{ "version": 1, "keys": { "<backend>": "<key>" } }`, written under a temporary name and renamed whole. A pre-0.12 file `{ "apiKey": "..." }` reads as the TypeSafe key and is rewritten in the new shape on the next save.
- A 0.11.0 release run against a 0.12.0 store reads no TypeSafe key (it sees `missing`, not corruption) and does not touch another backend's key. If that older release saves a key, it rewrites the file in the old shape, and the other backends' stored keys are dropped; those backends fall back to their environment variables.

## 0.11.0

### Added

- The `/typesafe` commands and the `typesafe_evaluate` tool follow `PI_TYPESAFE_BACKEND` (`typesafe` by default) and `PI_TYPESAFE_MODEL`, and name the backend's host, key variable, and model in their consent and status text. The printed id comes from the same `sentModelId` the client sends, so `PI_TYPESAFE_BACKEND=openrouter PI_TYPESAFE_MODEL=jev-1.14` reads and sends `typesafe/jev-1.14`. A name the registry does not know is a `configuration` error at session start, not a silent fallback to TypeSafe. `sentModelId`, `BACKEND_ENV`, `MODEL_ENV`, `backendFromEnvironment`, and `modelFromEnvironment` are exported and documented in [docs/api.md](docs/api.md).

### Changed

- The consent sentence names the host, the backend, and the model sent whenever either variable is set; with both unset it is the same sentence as before. The README's "What is sent?" no longer says every request goes to `api.typesafe.ai` only.
- `/typesafe status` names the model once. The backend line gives the host and the key variable, `Model:` appears only when the consent sentence does not name the model, the stray double space is gone, and a status taken with an unusable backend name claims no model.
- `/typesafe login` and `/typesafe logout` decline while `PI_TYPESAFE_BACKEND` names no backend the registry knows, because no key change can make that name work. Before, login prompted for a key nothing would read and logout deleted the stored key.

### Fixed

- `PI_TYPESAFE_BACKEND=toString` — and `constructor`, `__proto__`, `hasOwnProperty` — passed the unknown-name check through `Object.prototype`, after which registration threw `TypeError: model.includes is not a function` and Pi loaded neither the tool nor the commands. The registry lookup now requires an own entry, so the name is refused as unknown and the extension still loads.

## 0.10.0

### Added

- A `subq` backend for SubQ's decision model: `createTypeSafe({ backend: "subq" })` sends judgments to `api.subq.ai` under `/v1/systemone` with the key from `SUBQ_API_KEY`. The default model is `subq-snap-preview`, priced at $0.05 per million input tokens. Model ids go to SubQ unchanged. Its model list, under `/v1/models`, is public, so `listModels()` there does not verify the key.
- Per-backend request limits. `BackendLimits` names the questions in one request, the options in one Choice, and the levels in one Score; `DEFAULT_BACKEND_LIMITS` holds the schema's bounds, which apply to a backend that declares none. A registry entry or a `BackendEndpoint` declares its own in `limits`, and no limit can be above the schema's bound. `subq` takes at most 16 questions, a Choice of at least 2 options, and a Score of at most 10 levels. `ResolvedBackend.limits` and `TypeSafe.limits` give the active backend's limits without a request.
- `chunkEvaluationRequest` takes a `backend` option and chunks to that backend's question limit.

### Changed

- `evaluate`, `evaluateMany`, and `evaluateAll` refuse a request over the backend's limits before they send it, with a `validation` error. On `typesafe`, `openrouter`, `commandcode`, and `liquid` the limits are the schema's own, so nothing new is refused there.
- `evaluateAll` chunks to the client's question limit, and `chunkEvaluationRequest` to the `backend` option's: 16 on `subq`, 32 elsewhere. A `maxQuestions` above the limit is now capped at it; before, `chunkEvaluationRequest` made chunks that larger, which the schema then refused.
- `prepareEvaluationRequest` takes an optional `limits`.
- A backend that names `modelsField` without `modelsPath` now has its model list renamed to the field the SDK reads; before, the field was ignored unless `modelsPath` was set too. No existing registry backend is affected.
- `TypeSafeBackend` now includes `"subq"`; a consumer with an exhaustive `switch` over it sees a new member.

## 0.9.1

### Fixed

- The usage ledger lost counts when several processes ran at once. Each process read `usage.json` once and then wrote its own copy over the file, so the last writer won: in a test, 2 processes making 200 updates each left 200, not 400. The spend that `/typesafe status` reported fell short of the real use, and the `usdPerDay`, `requestsPerDay`, and `inputTokensPerDay` caps did not stop at their limit. Each update now adds its count to the file's current content under a lock file next to it, and `today()`, `blocked()`, and `describe()` read the file, so the caps count every process. An update waits at most 200 milliseconds for the lock, takes over a lock older than 5 seconds, and keeps a count it could not write until its next update. `UsageLedger.flush()` adds any such count at once. Older versions still replace the whole file on each write and can erase the counts of processes that run this one.

## 0.9.0

### Added

- A `liquid` backend for Liquid AI's decision models: `createTypeSafe({ backend: "liquid" })` sends judgments to `api.liquid.ai` under `/decisions/v1/systemone` with the key from `LIQUID_API_KEY`. The default model is `d1:free`, which is free; pass `model: "d1"` for the paid model, priced at $0.040 per million input tokens. Model ids go to Liquid unchanged. Its model list, under `/decisions/v1/models`, checks the key, so `listModels()` verifies it.
- A registry backend can name a price per model (`prices`, USD per million input tokens by model id). A client with no `usdPerMTok` from its caller prices each request at its backend's price for the model it sends, and at `DEFAULT_USD_PER_MTOK` for a model with no price. `backendPrice(backend, model)` returns the registry price; `RegistryBackendConfig` is the new type of a registry entry.
- `UsageLedger.recordSuccess` takes an optional third argument, the request's cost in USD.

### Changed

- `usdPerMTok` accepts `0`, for a free model.
- The usage ledger records each request's cost at its own price, so the day's spend in reports and the `usdPerDay` cap stay right when one ledger holds requests to backends or models with different prices. Free requests add nothing to the spend. A ledger file written before this change keeps working: days without a recorded cost are estimated at the ledger's rate, as before.
- `TypeSafeBackend` now includes `"liquid"`; a consumer with an exhaustive `switch` over it sees a new member.

### Notes

- Liquid counts the state once per question, where TypeSafe counts it once per request, so a request with N questions costs Liquid about N times the state. The same state of about 4,000 tokens with 3 questions was 4,301 input tokens on TypeSafe and 11,918 on Liquid.
- Speed, measured on 2026-10-03 with one request at a time: `d1:free` took a median of about 14 seconds and sometimes failed with HTTP 504 after about 46 seconds; `d1` took about 0.5 seconds. With `d1:free`, raise `timeoutMs` above its 15-second default, or pass `model: "d1"`.

## 0.8.1

### Fixed

- Declare host-provided `typebox` as a wildcard peer instead of a runtime dependency, avoiding Pi's extension-loader warning (#21). Keep it required for standalone library consumers and available in development installs.

## 0.8.0

### Added

- A `commandcode` backend for the same Jev decisions protocol: `createTypeSafe({ backend: "commandcode" })` sends judgments to `api.commandcode.ai` under `/provider/v1/systemone` with the key from `COMMANDCODE_API_KEY` and the model `typesafe/jev`; its public model list does not verify a key.
- `backend` accepts a caller-supplied endpoint object wherever a backend name is accepted (`createTypeSafe`, `keySituation`, `resolveApiKey`, `authState`, `ensureApiKey`, `safeError`): an endpoint names its own `label`, `host`, `keyEnv`, and optionally `path`, `defaultModel`, and model-list fields, is validated on every call, never reads `TYPESAFE_API_KEY` or the login store, and is never added to the registry. An invalid backend makes `authState` and `keySituation` throw `configuration`; validate user input with `resolveBackend` first.
- `resolveBackend(nameOrEndpoint)` resolves either form to the validated backend the client uses, and `backendHost(nameOrEndpoint)` reports the destination host for consent text, alongside the `BackendEndpoint`, `BackendSpec`, and `ResolvedBackend` types.
- `TypeSafeBackend` now includes `"commandcode"`; a consumer with an exhaustive `switch` over it sees a new member.

## 0.7.4

### Fixed

- A bare Jev model id is mapped to the backend's own form before it is sent — on OpenRouter `jev-latest` goes as `~typesafe/jev-latest` and `jev-1.13` as `typesafe/jev-1.13`, for the client default and a per-request `model` alike — so OpenRouter no longer answers 400, and `/typesafe status` reports the model the configured backend actually sends.

## 0.7.3

### Changed

- Dependency updates: `typebox` 1.3.31 to 1.3.34 (runtime); `typescript` 6.0.3 to 7.0.2, `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` 0.85.1 to 0.86.1, `@types/node` 22.20.3 to 22.20.4, and `tsx` 4.23.13 to 4.23.15 (development). No change to the public API.

## 0.7.2

### Fixed

- HTTP advice is backend-aware: `safeError(error, backend?)` names the backend's key variable on a 401 (`Check OPENROUTER_API_KEY.` on OpenRouter, `Check TYPESAFE_API_KEY.` by default), a 402 now says `Insufficient credits. Add credits at https://openrouter.ai/credits.` on OpenRouter and `Check your account balance.` elsewhere without marking the key unusable, and a 429 appends `Retry after <n> seconds.` when the response carries a numeric `Retry-After` header. One-argument `safeError` calls are unchanged.

## 0.7.1

### Fixed

- `listModels()` asks each backend for its own model list. It requested the SDK's `/v1/models` on every backend, so on OpenRouter it fetched an HTML page and always failed; it now uses `/api/v1/models` and reads the list from OpenRouter's `data` field (#11).
- `listModels()` on OpenRouter returns model ids (`vendor/model`), the values `model:` accepts, instead of display names.
- A public model list no longer proves a key. OpenRouter serves its list without checking the key, so a successful `listModels()` there leaves `authState({ backend: "openrouter" })` unverified rather than recording a garbage key as verified.

### Added

- `BackendConfig` gains optional `modelsPath`, `modelsField`, `modelsIdField`, and `modelsVerifyKey`, documented in the API reference.

## 0.7.0

### Fixed

- Key reporting and login can name the judgment backend: `keySituation(backend)`, `resolveApiKey(backend)`, `authState({ backend })`, and `ensureApiKey(ctx, { backend })` read the backend's own environment variable, `describeAuth` labels the key by backend and names the variable to set, and `AuthState` carries `backend`. Before, every surface reported the TypeSafe key, so an OpenRouter user saw "TypeSafe key: missing" while judgments ran, and `ensureApiKey` opened the TypeSafe login and verified the pasted key against api.typesafe.ai (#9).
- `createTypeSafe({ backend: "openrouter" })` no longer falls back to `TYPESAFE_API_KEY` or the login store when `OPENROUTER_API_KEY` is unset; a TypeSafe key was being sent to OpenRouter.

### Added

- `DEFAULT_BACKEND` export and a `label` on every `DECISIONS_BACKENDS` entry.

### Docs

- Document the `backend` option, `DECISIONS_BACKENDS`, and which key each backend reads in the README and the API reference; the OpenRouter backend shipped in 0.6.0 without either.

## 0.6.2

### Fixed

- Describe every field the agent authors in the `typesafe_evaluate` schema (`state`, `questions`, `type`, `instructions`, `criteria`, `model`) and show one request payload in the prompt guidelines, so the first call no longer has to fail to learn the shape (#6, #7).

## 0.6.1

### Fixed

- Send OpenRouter judgments to `/api/alpha/decisions` instead of the TypeSafe SDK's default `/v1/systemone` path, while preserving caller-supplied transports (#2).
- Keep the lockfile's root package version aligned with the published package.
- Build declarations before checking public-API examples so `npm run check` works from a clean checkout.

### Added

- Contributor CI for supported Node versions on Linux and macOS, workflow lint, installed-package smoke tests, and a combined `CI passed` check.
- Verified package artifacts, tag-triggered draft GitHub releases, weekly dependency updates, and contributor/release guidance; npm publication remains manual.

## 0.6.0

### Added

- `backend` option on `TypeSafeOptions` to route judgments to different services (`"typesafe"` or `"openrouter"`).
- `DECISIONS_BACKENDS` registry mapping backend names to `{ host, keyEnv }` configs.
- Backend-specific env var resolution: `OPENROUTER_API_KEY` for openrouter, `TYPESAFE_API_KEY` for typesafe.
- Default model changes per backend: `jev-latest` for typesafe, `typesafe/jev-1.13` for openrouter.

## 0.5.0

- Initial tracked release.
