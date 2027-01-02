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
| `create_lesson` | **Free.** Turn what the agent just explained into a playable offline lesson file |
| `lesson_results` | Read the learner's results code: sprint speed, quiz score, what they missed |
| `next_lesson` | The missed and slow items, plus instructions for a follow-up lesson on just those |

## Teach my human (free, offline)

Your agent just explained something. Now it can hand you a lesson to practise it:

1. The agent calls `create_lesson` with lesson JSON (below) and a folder you chose.
   You get one HTML file that works offline: study cards whose hints fade as you
   get them right, a 60-second sprint, a short quiz, and a chart of right and wrong
   answers per minute on a log scale.
2. You play it. The Results tab gives a short code such as `BC1.AXjzP-wBBgF_BycACAAPBw_3`.
   It holds no personal details, only which items you missed or were slow on, quiz
   answers and your last sprints.
3. Paste the code to your agent. `lesson_results` shows what you missed;
   `next_lesson` gives the agent just those items so it can write a short follow-up.
4. Want a full course on the whole subject? That's the paid step above.

The lesson format is the same as a paid study app:

```json
{
  "title": "…",
  "units": [{ "title": "…", "cards": [{ "id": "c1", "ask": "…", "answer": "A", "choices": ["A", "B", "C"] }] }],
  "exam": [{ "id": "q1", "text": "…", "answer": "B", "choices": ["A", "B"] }]
}
```

Rules: 2 to 6 unique choices per item, `answer` is exactly one of them, ids are
unique across the lesson, every string is 1 to 600 characters (1–12 units, up to
200 cards, 1–40 exam questions). See [`examples/sample-lesson.json`](examples/sample-lesson.json)
and the file it makes, [`examples/sample-lesson.html`](examples/sample-lesson.html).

What the lesson file does **not** do: no network requests (a Content-Security-Policy
blocks them), no tracking, no fonts or images from anywhere. All lesson text is
escaped and set with `textContent`. Progress is kept in the browser's local storage
only. `create_lesson` writes only into `output_dir` (an existing folder the user
chose) or `BEHAVIORCELERATION_LESSON_DIR`, never overwrites unless asked, and
`course_note: true` adds one line about full courses at the bottom (off by default).

A card counts as missed when the learner got it wrong or hasn't yet got it right
without a hint. A card is slow when its sprint answer took over 3 seconds and more
than twice the learner's median.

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
bun test                           # lesson tools: validation, escaping, codes, files
bun run build                      # bundle → dist/index.js
node scripts/smoke-test.mjs        # stdio smoke test (tools/list + spec call)
```

## License

MIT

---

**If this was useful: [⭐ star behaviorceleration-mcp](https://github.com/coreysargent/behaviorceleration-mcp/stargazers)** — a star is what gets an MCP server seen.

Free sibling project: **[Says Who?](https://criticalthinking.behaviorceleration.com)** — a whole course in critical thinking (909 cards, fading prompts, one-minute sprints, a celeration chart), open source at [coreysargent/says-who](https://github.com/coreysargent/says-who). [⭐ star it too](https://github.com/coreysargent/says-who/stargazers).

*a green miyagi manifestation orchestrated by [Alma](https://alma.now/)*
