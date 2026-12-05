import { TypeSafeIntegrationError } from "./errors.js";

/**
 * OpenRouter's trace keys for one request, forwarded to the observability destinations configured in its Broadcast
 * settings (https://openrouter.ai/docs/api/api-reference/alphadecisions/submit-a-decisions-questions-and-answers-request).
 * Sent only to the `openrouter` backend, in the request body's `trace`.
 */
export interface Trace {
  /** The trace the request belongs to, sent as `trace_id`. */
  readonly traceId?: string;
  /** The trace's display name, sent as `trace_name`. */
  readonly traceName?: string;
  /** The span the request runs in, sent as `span_name`. */
  readonly spanName?: string;
  /** The request's own name in the trace, sent as `generation_name`. */
  readonly generationName?: string;
  /** The span the request is nested under, sent as `parent_span_id`. */
  readonly parentSpanId?: string;
}

/** What OpenRouter's Decisions request names each `Trace` field. */
const TRACE_FIELDS = {
  traceId: "trace_id",
  traceName: "trace_name",
  spanName: "span_name",
  generationName: "generation_name",
  parentSpanId: "parent_span_id",
} as const satisfies Record<keyof Trace, string>;

/** OpenRouter's bound on `session_id`; trace values are held to the same one. */
const MAX_LENGTH = 256;
const SESSION_MESSAGE = `sessionId must be a nonempty string of at most ${MAX_LENGTH} characters.`;
const TRACE_MESSAGE = "trace must be an object with only traceId, traceName, spanName, generationName, and parentSpanId.";

/** The request-body fields a session and trace add, in OpenRouter's own names. */
export interface TraceFields {
  readonly session_id?: string;
  readonly trace?: Readonly<Record<string, string>>;
}

function refuse(message: string): never {
  throw new TypeSafeIntegrationError("validation", message);
}

/** Sent as written: a session or trace id only groups requests, so it is bounded, not rewritten. */
function validText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_LENGTH;
}

/**
 * The body fields for a request's `sessionId` and `trace`: `session_id`, and `trace` with each field in OpenRouter's
 * snake_case name. A field left out, or a trace with no fields, adds nothing. Messages never quote a caller value,
 * because an id can name a user or carry submitted content.
 */
export function traceFields({ sessionId, trace }: { readonly sessionId?: string; readonly trace?: Trace }): TraceFields {
  if (sessionId !== undefined && !validText(sessionId)) refuse(SESSION_MESSAGE);
  const sent: Record<string, string> = {};
  if (trace !== undefined) {
    if (trace === null || typeof trace !== "object" || Array.isArray(trace)) refuse(TRACE_MESSAGE);
    const prototype = Object.getPrototypeOf(trace);
    if (prototype !== Object.prototype && prototype !== null) refuse(TRACE_MESSAGE);
    if (Object.keys(trace).some(key => !Object.hasOwn(TRACE_FIELDS, key))) refuse(TRACE_MESSAGE);
    for (const [field, wire] of Object.entries(TRACE_FIELDS) as Array<[keyof Trace, string]>) {
      if (!Object.hasOwn(trace, field)) continue;
      const value = trace[field];
      if (value === undefined) continue;
      if (!validText(value)) refuse(`Trace ${field} must be a nonempty string of at most ${MAX_LENGTH} characters.`);
      sent[wire] = value;
    }
  }
  return {
    ...(sessionId === undefined ? {} : { session_id: sessionId }),
    ...(Object.keys(sent).length === 0 ? {} : { trace: sent }),
  };
}
