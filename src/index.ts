#!/usr/bin/env node
/**
 * behaviorceleration-mcp — MCP server for BehaviorCeleration.
 *
 * Lets any MCP-capable agent read the public agent-spec.json and place / track
 * a programmed-instruction study app order over the JSON API at
 * https://behaviorceleration.com/order.php.
 *
 * No credentials are stored here. An order returns its own private token
 * (order_id + token) which the caller must keep — we never echo the token
 * unless the agent passes it back in.
 */
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { registerLessonTools } from "./lessons/tools.js";

const BASE = process.env.BEHAVIORCELERATION_BASE_URL ?? "https://behaviorceleration.com";
const SPEC_URL = `${BASE}/agent-spec.json`;
const ORDER_URL = `${BASE}/order.php`;

type Json = Record<string, unknown>;

async function postJson(body: Json, headers: Record<string, string> = {}): Promise<{ status: number; json: Json }> {
  const res = await fetch(ORDER_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: Json;
  try {
    json = JSON.parse(text) as Json;
  } catch {
    json = { ok: false, error: "non_json_response", raw: text.slice(0, 2000) };
  }
  return { status: res.status, json };
}

function textResult(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

/** Trim the order to exactly the fields agent-spec.json allows. */
function orderFields(args: {
  product: "unit" | "app";
  subject: string;
  learners: string;
  outcome: string;
  max_budget_usd: number;
  contact_email: string;
  sources?: string;
  access?: string;
  needed_by?: string;
}): Json {
  const o: Json = {
    product: args.product,
    subject: args.subject,
    learners: args.learners,
    outcome: args.outcome,
    max_budget_usd: args.max_budget_usd,
    contact_email: args.contact_email,
  };
  if (args.sources) o.sources = args.sources;
  if (args.access) o.access = args.access;
  if (args.needed_by) o.needed_by = args.needed_by;
  return o;
}

const server = new McpServer({
  name: "behaviorceleration",
  version: "0.2.0",
});

// ── spec ────────────────────────────────────────────────────────────────────
server.registerTool(
  "behaviorceleration_spec",
  {
    title: "BehaviorCeleration agent spec",
    description:
      "Read https://behaviorceleration.com/agent-spec.json: the products, starting prices, order_schema and the order → quote → pay → app → download flow. Call this first.",
    inputSchema: {},
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  },
  async () => {
    const res = await fetch(SPEC_URL, { headers: { Accept: "application/json" } });
    const text = await res.text();
    if (!res.ok) {
      return textResult({ ok: false, status: res.status, error: "could not fetch agent-spec.json", raw: text.slice(0, 500) });
    }
    try {
      return textResult(JSON.parse(text));
    } catch {
      return textResult({ ok: false, error: "agent-spec.json was not JSON", raw: text.slice(0, 500) });
    }
  },
);

// ── order ───────────────────────────────────────────────────────────────────
server.registerTool(
  "behaviorceleration_order",
  {
    title: "Place a BehaviorCeleration order",
    description:
      "Request a programmed-instruction study app (product 'unit' from $350, or 'app' from $2800). This places a REQUEST, not a charge: a person reads it and sets a price no higher than max_budget_usd, emailed to contact_email. Returns order_id and a private token — keep the token to check status, pay, or fetch the app.",
    inputSchema: {
      product: z.enum(["unit", "app"]).describe("'unit' = one topic (from $350); 'app' = a whole subject (from $2800)."),
      subject: z.string().min(3).max(160).describe("The subject/topic to teach."),
      learners: z.string().min(3).max(300).describe("Who the learners are."),
      outcome: z.string().min(10).max(600).describe("What a learner should be able to do afterwards."),
      max_budget_usd: z.number().min(350).describe("Budget ceiling in USD; must meet the product's from_usd. A person sets the price, never above this."),
      contact_email: z.string().email().describe("Who can approve the spend."),
      sources: z.string().max(1000).optional().describe("Titles or links to source material (not files)."),
      access: z
        .enum(["unsure", "open_link", "passcode", "own_network", "private_login", "lms", "offline_devices", "company_login"])
        .optional()
        .describe("How learners will use it. open_link, passcode and own_network are included; the rest are quoted as extras."),
      needed_by: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Target date, YYYY-MM-DD."),
      idempotency_key: z.string().optional().describe("Reuse the same key when retrying so you never create two orders. A UUID is generated if omitted."),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async (args) => {
    const key = args.idempotency_key ?? randomUUID();
    const { status, json } = await postJson(
      { action: "order", order: orderFields(args) },
      { "Idempotency-Key": key },
    );
    return textResult({
      http_status: status,
      idempotency_key: key,
      ...json,
      note:
        "This created a request, not a charge. Keep order_id and token private; use behaviorceleration_status to see the quote.",
    });
  },
);

// ── status ──────────────────────────────────────────────────────────────────
server.registerTool(
  "behaviorceleration_status",
  {
    title: "Check order status",
    description:
      "Check an order's status: received, quoted, quote_expired, deposit_paid, delivered, paid or refunded. When quoted, quote holds price_usd, to_start_usd, on_delivery_usd, deliver_by, includes and expires. Checking hourly is plenty.",
    inputSchema: {
      order_id: z.string().min(1).describe("The order_id returned when the order was placed."),
      token: z.string().min(1).describe("The private token returned with the order."),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  },
  async (args) => {
    const { status, json } = await postJson({ action: "status", order_id: args.order_id, token: args.token });
    return textResult({ http_status: status, ...json });
  },
);

// ── pay ─────────────────────────────────────────────────────────────────────
server.registerTool(
  "behaviorceleration_pay",
  {
    title: "Get a payment link",
    description:
      "Returns pay_url — a Stripe checkout page for the 30% deposit (when quoted) or the balance (when delivered). Asking for this charges NOTHING; paying it accepts the quote. Only pay with authority to spend, or hand the link to whoever has it.",
    inputSchema: {
      order_id: z.string().min(1),
      token: z.string().min(1),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async (args) => {
    const { status, json } = await postJson({ action: "pay", order_id: args.order_id, token: args.token });
    return textResult({
      http_status: status,
      ...json,
      note: "Nothing has been charged. pay_url opens a Stripe page; paying it accepts the quote.",
    });
  },
);

// ── app ─────────────────────────────────────────────────────────────────────
server.registerTool(
  "behaviorceleration_app",
  {
    title: "Fetch the study app JSON",
    description:
      "Get the app as JSON. When status is delivered: a preview (open cards + a count of the rest). When paid: the full app with every card and exam question. 409 before delivered.",
    inputSchema: {
      order_id: z.string().min(1),
      token: z.string().min(1),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  },
  async (args) => {
    const { status, json } = await postJson({ action: "app", order_id: args.order_id, token: args.token });
    return textResult({ http_status: status, ...json });
  },
);

// ── download ────────────────────────────────────────────────────────────────
server.registerTool(
  "behaviorceleration_download",
  {
    title: "Download the offline study app",
    description:
      "Returns one self-contained HTML file with the whole app (works offline). Only when the order is fully paid (402 while the balance is due).",
    inputSchema: {
      order_id: z.string().min(1),
      token: z.string().min(1),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  },
  async (args) => {
    const { status, json } = await postJson({ action: "download", order_id: args.order_id, token: args.token });
    return textResult({ http_status: status, ...json });
  },
);

// ── teach my human: create_lesson, lesson_results, next_lesson ─────────────
registerLessonTools(server);

// ── go ──────────────────────────────────────────────────────────────────────
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("behaviorceleration-mcp ready (stdio)");
}

main().catch((err) => {
  console.error("behaviorceleration-mcp failed:", err);
  process.exit(1);
});
