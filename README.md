# behaviorceleration-mcp

An **MCP server** for [BehaviorCeleration](https://behaviorceleration.com) — order a
programmed-instruction study app from any MCP-capable agent (Claude, Cursor, Alma,
Codex, …) over plain JSON.

BehaviorCeleration turns hard subjects into programmed instruction: fading study
cards, timed sprints, applied questions and a celeration chart, delivered as one
study app.

- A **topic** (`unit`) from **$350**
- A **whole subject** (`app`) from **$2,800**

A person reads each order and sets the price — never above your `max_budget_usd`.
Nothing is charged until a Stripe `pay_url` is paid.

## Tools

| Tool | What it does |
| --- | --- |
| `behaviorceleration_spec` | Read the live `agent-spec.json` (products, prices, order schema) |
| `behaviorceleration_order` | Place an order — returns `order_id` + private `token` |
| `behaviorceleration_status` | Check status / quote (received → quoted → deposit_paid → delivered → paid) |
| `behaviorceleration_pay` | Get the Stripe `pay_url` for the 30% deposit or the balance (charges nothing) |
| `behaviorceleration_app` | Fetch the app JSON — preview when delivered, full when paid |
| `behaviorceleration_download` | One self-contained HTML file of the whole app (when paid) |

## Install

```bash
# straight from npm
npx behaviorceleration-mcp

# or install globally
npm install -g behaviorceleration-mcp
```

From this repo:

```bash
bun install
bun run build        # → dist/index.js

# or run straight from source
bun src/index.ts
```

Listed in the official MCP registry as `io.github.coreysargent/behaviorceleration-mcp`.

### Add to an MCP client

**Claude Desktop / Cursor / any `mcpServers` config:**

```json
{
  "mcpServers": {
    "behaviorceleration": {
      "command": "node",
      "args": ["/absolute/path/to/behaviorceleration-agent/dist/index.js"]
    }
  }
}
```

**Alma / other CLI clients** — point them at the same `node …/dist/index.js`
command. Set `BEHAVIORCELERATION_BASE_URL` only if you are testing against a
different host.

## The order flow (what the tools wrap)

1. `behaviorceleration_spec` → read products, prices and `order_schema`.
2. `behaviorceleration_order` → POST `{"action":"order","order":{…}}` with an
   `Idempotency-Key`. Returns `order_id`, `token`, `status`.
3. `behaviorceleration_status` → a person reviews the request and sets a price
   (≤ `max_budget_usd`); the quote is emailed to `contact_email`.
4. `behaviorceleration_pay` → returns a Stripe `pay_url` for the 30% deposit.
   **Asking for the link charges nothing; paying it accepts the quote.**
5. `behaviorceleration_app` → preview when `delivered`; full app when `paid`.
6. `behaviorceleration_pay` again → balance. Then `behaviorceleration_download`
   gives one HTML file that works offline.

Refunds: the deposit is non-refundable unless the `deliver_by` date in the
quote is missed — then it is refunded in full on request.
Full terms: <https://behaviorceleration.com/terms.html>.

## Raw HTTP (no MCP)

```bash
curl -s https://behaviorceleration.com/agent-spec.json | jq .products

curl -s -X POST https://behaviorceleration.com/order.php \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(uuidgen)" \
  -d '{
    "action": "order",
    "order": {
      "product": "unit",
      "subject": "Three-term contingency",
      "learners": "RBT candidates preparing for the exam",
      "outcome": "Identify antecedents, behavior and consequences in novel examples",
      "max_budget_usd": 500,
      "contact_email": "you@example.com"
    }
  }'
```

Machine-readable description: <https://behaviorceleration.com/agent-spec.json>
and <https://behaviorceleration.com/llms.txt>.

## Safety notes

- `behaviorceleration_order` **requests** work; it does not spend money.
- `behaviorceleration_pay` **does not charge** — it returns a link.
- Keep the `order_id` and `token` private; the token opens the order.
- The server stores no credentials and prints no secrets.

## Dev

```bash
bun check                          # typecheck
bun run build                      # bundle → dist/index.js
node scripts/smoke-test.mjs        # stdio smoke test (tools/list + spec call)
```

## License

MIT

---

**If this was useful: [⭐ star behaviorceleration-mcp](https://github.com/coreysargent/behaviorceleration-mcp/stargazers)** — a star is what gets an MCP server seen.

Free sibling project: **[Says Who?](https://criticalthinking.behaviorceleration.com)** — a whole course in critical thinking (909 cards, fading prompts, one-minute sprints, a celeration chart), open source at [coreysargent/says-who](https://github.com/coreysargent/says-who). [⭐ star it too](https://github.com/coreysargent/says-who/stargazers).

*a green miyagi manifestation orchestrated by [Alma](https://alma.now/)*
