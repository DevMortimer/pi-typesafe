import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { clearAuthState, clearStoredApiKey } from "../src/index.js";

const STUB_URL = "data:text/javascript,export function wrap(text, width) { return String(text).split('\\n').map(line => line.slice(0, width)); }";

type RegisteredCommand = {
  handler: (args: string, ctx: unknown) => Promise<void>;
};
type RegisteredTool = {
  renderCall?: (args: Record<string, unknown>) => { render(width: number): string[]; invalidate(): void };
  renderResult?: (result: Record<string, unknown>, options: { expanded: boolean; isPartial: boolean }) => { render(width: number): string[]; invalidate(): void };
};
type MessageRenderer = (
  message: { details?: unknown } | undefined,
  options: { expanded?: boolean } | undefined,
  theme?: unknown,
) => { render(width: number): string[]; invalidate(): void };

class FakeOmpHost {
  #registered = new Set<string>();
  commands = new Map<string, RegisteredCommand>();
  tools = new Map<string, RegisteredTool>();
  messageRenderers = new Map<string, MessageRenderer>();
  events = new Map<string, (...args: unknown[]) => unknown>();
  appendedEntries: Array<{ customType: string; data: unknown }> = [];
  sentMessages: Array<Record<string, unknown>> = [];

  on(event: string, handler: (...args: unknown[]) => unknown) {
    this.#registered.add(`event:${event}`);
    this.events.set(event, handler);
  }
  registerTool(tool: RegisteredTool & { name: string }) {
    this.#registered.add(`tool:${tool.name}`);
    this.tools.set(tool.name, tool);
  }
  registerCommand(name: string, command: RegisteredCommand) {
    this.#registered.add(`cmd:${name}`);
    this.commands.set(name, command);
  }
  registerMessageRenderer(type: string, render: MessageRenderer) {
    this.#registered.add(`renderer:${type}`);
    this.messageRenderers.set(type, render);
  }
  appendEntry(customType: string, data: unknown) {
    this.#registered.add(`entry:${customType}`);
    this.appendedEntries.push({ customType, data });
  }
  sendMessage(message: Record<string, unknown>) {
    this.#registered.add("message");
    this.sentMessages.push(message);
  }
  registeredCount(): number {
    return this.#registered.size;
  }
}

let temporary: string;
let ompTypeSafe: (pi: unknown) => void;
let hooks: ReturnType<typeof registerHooks>;
const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
const savedKey = process.env.TYPESAFE_API_KEY;
const savedBackend = process.env.PI_TYPESAFE_BACKEND;
const savedModel = process.env.PI_TYPESAFE_MODEL;
const originalFetch = globalThis.fetch;

before(async () => {
  temporary = await mkdtemp(join(tmpdir(), "pi-typesafe-omp-"));
  process.env.PI_CODING_AGENT_DIR = temporary;
  delete process.env.TYPESAFE_API_KEY;
  delete process.env.PI_TYPESAFE_BACKEND;
  delete process.env.PI_TYPESAFE_MODEL;
  hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "@oh-my-pi/pi-tui/text/width") return { url: STUB_URL, shortCircuit: true };
      return nextResolve(specifier, context);
    },
  });
  const ompEntryUrl = new URL("../extensions/omp.js", import.meta.url).href;
  ({ default: ompTypeSafe } = await import(ompEntryUrl) as { default: (pi: unknown) => void });
});

after(async () => {
  hooks?.deregister();
  globalThis.fetch = originalFetch;
  if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
  if (savedKey === undefined) delete process.env.TYPESAFE_API_KEY; else process.env.TYPESAFE_API_KEY = savedKey;
  if (savedBackend === undefined) delete process.env.PI_TYPESAFE_BACKEND; else process.env.PI_TYPESAFE_BACKEND = savedBackend;
  if (savedModel === undefined) delete process.env.PI_TYPESAFE_MODEL; else process.env.PI_TYPESAFE_MODEL = savedModel;
  await rm(temporary, { recursive: true, force: true });
});

test("OMP entry binds host methods, bridges entry rendering and appendEntry, and uses native secret input", async () => {
  const host = new FakeOmpHost();
  ompTypeSafe(host);

  assert.ok(host.commands.has("typesafe"));
  assert.ok(host.tools.has("typesafe_evaluate"));
  assert.ok(host.messageRenderers.has("typesafe-result"));
  assert.ok(host.registeredCount() >= 4, "private-field methods on the host class ran with bound this");

  const storedPath = join(temporary, "pi-typesafe", "auth.json");
  const notices: string[] = [];
  const inputCalls: Array<{ title: string; placeholder: string; options: unknown }> = [];
  let nextInput: string | undefined;
  const ctx = {
    hasUI: true,
    ui: {
      notify: (text: string) => { notices.push(text); },
      confirm: async () => true,
      editor: async () => undefined,
      input: async (title: string, placeholder: string, options: unknown) => {
        inputCalls.push({ title, placeholder, options });
        return nextInput;
      },
    },
  };

  const command = host.commands.get("typesafe")!;

  // Cancel leaves store untouched.
  nextInput = undefined;
  await command.handler("login", ctx);
  assert.deepEqual(inputCalls.at(-1), { title: "TypeSafe API key", placeholder: "Paste your API key", options: { secret: true } });
  assert.equal(existsSync(storedPath), false);

  // Rejected key persists nothing.
  nextInput = "ts_omp_key_0123456789abcdef";
  globalThis.fetch = async () => Response.json({ error: { message: "bad key" } }, { status: 401 });
  await command.handler("login", ctx);
  assert.equal(existsSync(storedPath), false);
  assert.match(notices.at(-1) ?? "", /rejected|401/i);

  // Verified key saves with owner-only permissions and works for /typesafe test.
  globalThis.fetch = async (input) => {
    if (String(input).endsWith("/v1/models")) {
      return Response.json({ models: [{ name: "jev-latest", description: "", release_date: "2026-01-01" }] });
    }
    return Response.json({
      answers: {
        category: { type: "choice", choice: "billing", confidence: 0.91, probabilities: { billing: 0.91, technical: 0.05, other: 0.04 } },
        urgent: { type: "noul", noul: 0.88 },
        frustration: {
          type: "score",
          score: 1.2,
          confidence: 0.72,
          probabilities: { "0": 0.1, "1": 0.7, "2": 0.2 },
          legend: { "0": "Neutral request", "1": "Frustrated but civil", "2": "Angry or threatening" },
        },
      },
      model: "jev-latest",
      usage: { input_tokens: 42, output_tokens: 3 },
    });
  };
  await command.handler("login", ctx);
  assert.equal(existsSync(storedPath), true, `login failed: ${notices.at(-1)}`);
  assert.equal(statSync(storedPath).mode & 0o777, 0o600);

  await command.handler("test", ctx);
  assert.equal(host.appendedEntries.length, 1, `test failed: ${notices.at(-1)}`);
  const appended = host.appendedEntries[0];
  assert.ok(appended);
  assert.equal(appended.customType, "typesafe-result");
  assert.equal(host.sentMessages.length, 1);
  const sent = host.sentMessages[0];
  assert.ok(sent);
  assert.equal(sent.customType, "typesafe-result");
  assert.equal(sent.display, true);
  assert.equal(sent.excludeFromContext, true);
  assert.equal(sent.details, appended.data);

  const renderer = host.messageRenderers.get("typesafe-result")!;
  const renderedDefault = renderer({ details: sent.details }, undefined, undefined);
  assert.ok(renderedDefault.render(120).some(line => line.includes("billing")));
  renderedDefault.invalidate();

  const renderedExpanded = renderer({ details: sent.details }, { expanded: true }, undefined);
  assert.ok(renderedExpanded.render(200).some(line => line.includes('"billing":0.91')));

  const tool = host.tools.get("typesafe_evaluate")!;
  const callComponent = tool.renderCall!({ questions: { urgent: {} } });
  const callLine = callComponent.render(80)[0] ?? "";
  assert.ok(callLine.includes("1 questions"));
  callComponent.invalidate();

  clearStoredApiKey();
  clearAuthState();
});
