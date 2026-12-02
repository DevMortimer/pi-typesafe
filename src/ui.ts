// Interactive helpers that need Pi's TUI. Kept out of the root entry so the library stays usable without Pi.
export { promptForApiKey } from "./key-prompt.js";
export type { KeyPromptEvent, KeyPromptState, KeyPromptTransition } from "./key-prompt.js";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { BackendSpec } from "./backends.js";
import { promptForApiKey } from "./key-prompt.js";
import { loginWithPrompt as login, ensureApiKey as ensure } from "./login.js";

export function loginWithPrompt(ctx: ExtensionCommandContext, options: { backend?: BackendSpec } = {}) {
  return login(ctx, { ...options, prompt: label => promptForApiKey(ctx, label) });
}

export function ensureApiKey(ctx: ExtensionCommandContext, options: { backend?: BackendSpec } = {}) {
  return ensure(ctx, { ...options, prompt: label => promptForApiKey(ctx, label) });
}
export type { LoginEvent, LoginProbeMode, LoginResult, LoginState, EnsureApiKeyResult } from "./login.js";
