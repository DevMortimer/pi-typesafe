import type { Questions, SystemOneRequest } from "@typesafe-ai/sdk";
import type { Evaluation, EvaluationOptions, TypeSafe } from "./client.js";
import { TypeSafeIntegrationError, attachErrorDisposition } from "./errors.js";
import type { IntegrationErrorCode } from "./errors.js";

/** Anything with pi-typesafe's `evaluate`: the real client in a session, a stub in tests. */
export type Judge = Pick<TypeSafe, "evaluate">;

/** Default per-ask deadline; matches the client's own request timeout. */
export const DEFAULT_ASK_TIMEOUT_MS = 15_000;

const FALLBACK_MESSAGE = "TypeSafe request failed.";

/** The deadline, plus what `evaluate` takes: the caller's signal, and the session and trace the request carries. */
export interface AskOptions extends EvaluationOptions {
  /** Per-ask deadline, merged with the caller's own signal. Default: DEFAULT_ASK_TIMEOUT_MS. */
  timeoutMs?: number;
}

export type AskAnswer<Q extends Questions> =
  | {
    readonly ok: true;
    /** The backend's id for the response, when it reported one. */
    readonly id?: string;
    /** The provider that served the request, when the backend reported it. */
    readonly provider?: string;
    readonly answers: Evaluation<Q>["answers"];
    readonly model: string;
    readonly usage: Evaluation<Q>["usage"];
    readonly elapsedMs: number;
  }
  | { readonly ok: false; readonly error: string; readonly errorCode?: IntegrationErrorCode };

/**
 * One typed Jev request that never throws: a failure comes back as `{ ok: false }` with pi-typesafe's own message
 * (which carries no upstream body, header, key, or submitted state) and its code, so a caller can stop asking after a
 * `budget` error. The per-ask timeout is merged into the caller's signal, so either can cancel the request.
 *
 * This is the author-facing "ask Jev" seam. Agents get the same admission through the `typesafe_evaluate` tool; the two
 * share `prepareEvaluationRequest`, so what one accepts the other accepts.
 */
export async function ask<Q extends Questions>(judge: Judge, request: SystemOneRequest<Q>, options: AskOptions = {}): Promise<AskAnswer<Q>> {
  const { timeoutMs, signal: callerSignal, ...traced } = options;
  // AbortSignal.timeout's timer is unref'd, so a deadline that is the only pending work never fires: node:test on
  // Node 22.19 reported this promise as never settling (CI run 39945731438). A ref'd timer, cleared when the ask
  // settles, makes the documented deadline real and leaves no handle behind.
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs ?? DEFAULT_ASK_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  try {
    const { id, provider, answers, model, usage, elapsedMs } = await judge.evaluate(request, { ...traced, signal });
    return { ok: true, ...(id === undefined ? {} : { id }), ...(provider === undefined ? {} : { provider }), answers, model, usage, elapsedMs };
  } catch (error) {
    if (error instanceof TypeSafeIntegrationError) {
      const failed: AskAnswer<Q> = { ok: false, error: error.message, errorCode: error.code };
      attachErrorDisposition(failed, error.disposition);
      return failed;
    }
    return { ok: false, error: FALLBACK_MESSAGE };
  } finally {
    clearTimeout(timer);
  }
}
