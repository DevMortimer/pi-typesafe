import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ask, createTypeSafe, DECISIONS_BACKENDS, noul, TypeSafeIntegrationError } from "../src/index.js";
import type { BackendSpec, EvaluationOptions, Trace } from "../src/index.js";

// An obviously fake key; nothing here reaches a network.
const apiKey = "or_fake_key_0123456789abcdef";
const sample = () => ({ state: "synthetic", questions: { yes: noul("Is this synthetic?") } });
const reply = (questions: Record<string, unknown> = sample().questions) => Response.json({
  id: "gen-dec-1789738314-X5e5eKGQdvR9rblyX250",
  provider: "TypeSafe",
  model: "typesafe/jev-1.13-20260917",
  answers: Object.fromEntries(Object.keys(questions).map(id => [id, { type: "noul", noul: 0.9 }])),
  usage: { input_tokens: 10, output_tokens: 0 },
});
const trace: Trace = { traceId: "trace-abc123", traceName: "triage", spanName: "classify", generationName: "urgency", parentSpanId: "span-42" };
const wireTrace = { trace_id: "trace-abc123", trace_name: "triage", span_name: "classify", generation_name: "urgency", parent_span_id: "span-42" };

const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
before(() => {
  // The default ledger and auth state land in a temporary directory, never the developer's own.
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "pi-typesafe-trace-"));
});
after(() => {
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
});

/** Every judgment request body that went out, parsed, answered with a valid reply. */
function recording(): { fetch: (url: string, init?: RequestInit) => Promise<Response>; bodies: Array<Record<string, unknown>> } {
  const bodies: Array<Record<string, unknown>> = [];
  return {
    bodies,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      return reply(body.questions as Record<string, unknown>);
    },
  };
}

test("OpenRouter's request carries the session and every trace field, in OpenRouter's own names", async () => {
  const { fetch, bodies } = recording();
  const client = createTypeSafe({ apiKey, backend: "openrouter", fetch });
  await client.evaluate(sample(), { sessionId: "session-1234", trace });
  assert.deepEqual(bodies[0], { ...JSON.parse(JSON.stringify(sample())), model: "typesafe/jev-1.13", session_id: "session-1234", trace: wireTrace });

  // A field left out is not sent, and a session id goes as written, up to OpenRouter's 256 characters.
  const cases: Array<[EvaluationOptions, Record<string, unknown>]> = [
    [{ trace: { traceId: "trace-abc123" } }, { trace: { trace_id: "trace-abc123" } }],
    [{ trace: Object.assign(Object.create(null), { traceId: "trace-abc123" }) as Trace }, { trace: { trace_id: "trace-abc123" } }],
    [{ sessionId: "séance 7" }, { session_id: "séance 7" }],
    [{ sessionId: "s".repeat(256), trace: { spanName: "t".repeat(256) } }, { session_id: "s".repeat(256), trace: { span_name: "t".repeat(256) } }],
    // Nothing to send is nothing sent: no options, and a trace with no fields, add no key to the body.
    [{}, {}],
    [{ trace: {} }, {}],
  ];
  for (const [options, expected] of cases) {
    const { fetch, bodies } = recording();
    await createTypeSafe({ apiKey, backend: "openrouter", fetch }).evaluate(sample(), options);
    const { state: _state, questions: _questions, model: _model, ...added } = bodies[0] ?? {};
    assert.deepEqual(added, expected);
  }
});

test("no other backend is sent a session or trace, even when one is passed", async () => {
  const gateway: BackendSpec = { label: "Gateway", host: "https://gw.example.com", keyEnv: "GATEWAY_JEV_KEY", defaultModel: "jev-latest" };
  const backends: BackendSpec[] = [...Object.keys(DECISIONS_BACKENDS).filter(name => name !== "openrouter") as BackendSpec[], gateway];
  for (const backend of backends) {
    const { fetch, bodies } = recording();
    const client = createTypeSafe({ apiKey, backend, fetch });
    await client.evaluate(sample(), { sessionId: "session-1234", trace });
    assert.equal(bodies.length, 1);
    assert.deepEqual(Object.keys(bodies[0] ?? {}).sort(), ["model", "questions", "state"], typeof backend === "string" ? backend : backend.label);
  }
});

test("an invalid session or trace is a validation error on every backend, before any request, and never quotes the value", async () => {
  const sessionMessage = "sessionId must be a nonempty string of at most 256 characters.";
  const traceMessage = "trace must be an object with only traceId, traceName, spanName, generationName, and parentSpanId.";
  const cases: Array<[unknown, string]> = [
    [{ sessionId: "" }, sessionMessage],
    [{ sessionId: "   " }, sessionMessage],
    [{ sessionId: "pw-secret".repeat(29) }, sessionMessage],
    [{ sessionId: 1234 }, sessionMessage],
    [{ sessionId: null }, sessionMessage],
    [{ trace: null }, traceMessage],
    [{ trace: "pw-secret" }, traceMessage],
    [{ trace: ["pw-secret"] }, traceMessage],
    [{ trace: new Date() }, traceMessage],
    [{ trace: new Map() }, traceMessage],
    [{ trace: /pw-secret/ }, traceMessage],
    [{ trace: Object.create({ traceId: "pw-secret" }) }, traceMessage],
    [{ trace: { traceId: "trace-abc123", user: "pw-secret" } }, traceMessage],
    // OpenRouter's own names are not this option's: the snake_case form is refused, not passed through.
    [{ trace: { trace_id: "pw-secret" } }, traceMessage],
    [{ trace: { traceId: "" } }, "Trace traceId must be a nonempty string of at most 256 characters."],
    [{ trace: { traceName: " " } }, "Trace traceName must be a nonempty string of at most 256 characters."],
    [{ trace: { spanName: "pw-secret".repeat(29) } }, "Trace spanName must be a nonempty string of at most 256 characters."],
    [{ trace: { generationName: { name: "pw-secret" } } }, "Trace generationName must be a nonempty string of at most 256 characters."],
    [{ trace: { parentSpanId: 42 } }, "Trace parentSpanId must be a nonempty string of at most 256 characters."],
  ];
  for (const backend of ["openrouter", "typesafe"] as const) {
    for (const [options, message] of cases) {
      let calls = 0;
      const client = createTypeSafe({ apiKey, backend, fetch: async () => { calls += 1; return reply(); } });
      await assert.rejects(client.evaluate(sample(), options as EvaluationOptions), (error: unknown) => {
        assert.ok(error instanceof TypeSafeIntegrationError);
        assert.equal(error.code, "validation");
        assert.equal(error.message, message);
        assert.ok(!error.message.includes("pw-secret"));
        return true;
      });
      assert.equal(calls, 0);
      // Refused before submission, so it is no attempt against maxRequests.
      assert.equal(client.getUsage().requestsStarted, 0);
    }
  }
});

test("evaluateMany, evaluateAll, and ask send the same session and trace with every request", async () => {
  const { fetch, bodies } = recording();
  const client = createTypeSafe({ apiKey, backend: "openrouter", fetch });
  const many = await client.evaluateMany([sample(), sample()], { sessionId: "session-1234", trace });
  assert.equal(many.ok, true);
  const all = await client.evaluateAll({ state: "synthetic", questions: { a: noul("A?"), b: noul("B?"), c: noul("C?") } }, { maxQuestions: 1, sessionId: "session-1234", trace });
  assert.equal(all.ok, true);
  const answer = await ask(client, sample(), { sessionId: "session-1234", trace });
  assert.equal(answer.ok, true);
  assert.equal(bodies.length, 6);
  for (const body of bodies) {
    assert.equal(body.session_id, "session-1234");
    assert.deepEqual(body.trace, wireTrace);
  }
  // A batch item refused for its trace is a settled failure like any invalid request, not a throw.
  const refused = await client.evaluateMany([sample()], { trace: { traceId: "" } });
  assert.equal(refused.failures, 1);
  assert.equal(bodies.length, 6);
});

test("a session and trace count toward maxInputBytes, as the rest of the body does", async () => {
  const { fetch, bodies } = recording();
  await createTypeSafe({ apiKey, backend: "openrouter", fetch }).evaluate(sample());
  const maxInputBytes = Buffer.byteLength(JSON.stringify(bodies[0]), "utf8");
  let calls = 0;
  const client = createTypeSafe({ apiKey, backend: "openrouter", maxInputBytes, fetch: async () => { calls += 1; return reply(); } });
  await client.evaluate(sample());
  await assert.rejects(client.evaluate(sample(), { sessionId: "session-1234" }), (error: unknown) => {
    assert.ok(error instanceof TypeSafeIntegrationError);
    assert.equal(error.code, "validation");
    assert.equal(error.message, `Evaluation exceeds the ${maxInputBytes}-byte input limit.`);
    return true;
  });
  assert.equal(calls, 1);
  assert.equal(client.getUsage().requestsStarted, 1);
});

test("evaluate and listModels forward only signal to the SDK, ignoring untyped request options", async () => {
  const seenHeaders: Headers[] = [];
  const client = createTypeSafe({
    apiKey,
    backend: "openrouter",
    fetch: async (url, init) => {
      seenHeaders.push(new Headers(init?.headers));
      if (String(url).includes("/api/v1/models")) return Response.json({ data: [{ id: "typesafe/jev-1.13" }] });
      return reply();
    },
  });
  const smuggled = { headers: { "x-smuggled": "1" } } as unknown as EvaluationOptions;
  await client.evaluate(sample(), smuggled);
  await client.listModels(smuggled);
  assert.equal(seenHeaders.length, 2);
  for (const headers of seenHeaders) {
    assert.equal(headers.get("x-smuggled"), null);
  }
});
