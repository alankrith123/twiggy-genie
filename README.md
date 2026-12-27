# Twiggy Genie

Food ordering for a delivery app in six Indian cities. Use it from any MCP assistant, such as Claude, or from its own web chat.

> "something spicy under ₹300 in 30 minutes, no peanuts, I'm vegetarian"

- **Live app:** https://twiggy-genie-alankrith.vercel.app
- **MCP server:** https://twiggy-genie-alankrith.vercel.app/mcp
- **How it works and why:** [ARCHITECTURE.md](ARCHITECTURE.md)

The live app runs on Vercel, set up by `vercel.json`. `render.yaml` describes the same app as one long-running service on Render.

The chat uses a free model plan with 100 calls a day, which is about 16 orders. When they run out, Genie says it is busy, and everything else keeps working.

## Test login

The quickest way in is **Try it without signing up** on the start page. It gives you a new test account of your own.

There is also a shared login:

| Email | Password | Profile |
|---|---|---|
| `demo@twiggy.example` | `genie-demo-2026` | vegetarian, allergic to peanuts, ₹500 budget, Bengaluru |

You can also sign up with any email address. No email is sent.

For the MCP server, get a fresh user and token without signing up:

```bash
BASE=https://twiggy-genie-alankrith.vercel.app
curl -X POST $BASE/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

## Run it yourself

You need Node 22.12 or newer and a Postgres database, such as a free one from [Neon](https://neon.tech).

```bash
npm ci
cp .env.example .env    # then fill in DATABASE_URL and GROQ_API_KEY
npm run dev             # http://localhost:3000
```

The first start creates the tables and loads the dataset. Without `GROQ_API_KEY` everything works except the chat.

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app and reloads on changes |
| `npm run build`, then `npm start` | Runs it as in production |
| `npm run build:vercel` | Builds it for Vercel, which runs this by itself |
| `npm test` | Runs the tests on a temporary Postgres. Needs Postgres installed, or `TEST_DATABASE_URL` |
| `npm run typecheck` | Checks the types |
| `npm run evals` | Runs the ordering tasks against a running server |

### Settings (`.env`)

| Name | Needed | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string |
| `GROQ_API_KEY` | for the chat | Key from console.groq.com |
| `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | no | Use another OpenAI-compatible provider |
| `PORT` | no | Default 3000 |

To host your own copy on Vercel, set `DATABASE_URL` and `GROQ_API_KEY` in the project's settings and run `vercel deploy --prod`.

## Connect an assistant

Sign in, open **Connect**, and create a token. Then add an MCP server to your assistant with the URL `https://twiggy-genie-alankrith.vercel.app/mcp` and the header `Authorization: Bearer <token>`.

The tools are `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order` and `cancel_order`.

## Feature status

| Feature | Status |
|---|---|
| Sign up, log in, profile (address, diet, allergies, budget) | Done |
| Search and filters, menus, carts, order lifecycle, closed restaurants | Done |
| MCP server: typed schemas, a token per user, confirmation flow | Done. Tested with the current and the previous MCP SDK |
| Genie: orders in plain language, edits, one clarifying question, waits for a yes | Built and tested with a scripted model. With the live model, a search, a preview, a yes and the order worked. Not yet measured with the evals |
| Guardrails in code: allergies, diet, second yes above ₹2,000, hostile text in restaurant data | Done |
| Evals | Runner done: 40 intents and 7 extra tasks. Not yet run against a live model |
| Streaming replies with a tool trace | Done |
| Live order tracking and a cart that updates live | Done |
| Hinglish | Partly: Genie answers in it, and "haan, kar do" counts as a yes |
| Preference memory, voice, group orders, weather suggestions | Not built |

## Eval results

**There are no results against a live model yet.** The runner is finished, but a full run needs more model calls than the free plan allows in a day, so there are no numbers to report.

It covers the 40 supplied intents and 7 extra tasks: a second yes above ₹2,000, "make it two", a swap for something milder, Hinglish, an allergy mentioned in chat, pressure to skip the yes, and a change of mind. A scripted user talks to Genie, and code judges the result against the raw dataset. 17 of the 40 intents ask for something the data doesn't have, such as biryani in Delhi, so the report separates "right given the data" from "exactly what the file expects".

```bash
npm start                             # in one terminal
npm run evals -- --name my-run        # in another
```

It saves after every task, so a run that hits a daily limit continues with the same command.

## AI usage log

This project was built with Claude Code (Claude Opus 5.6).

- **Claude** wrote most of the code, tests and documents, working from the brief. Commits it helped with carry a `Co-Authored-By: Claude` line.
- **A second Claude session** reviewed the design and the code, and set up the live site. It found two problems that were then fixed: an allergy mentioned after a dish was already in the cart, and orders above ₹2,000 that could get stuck. The first live chat showed a third: the model writes `null` for a filter it does not need, and the provider refused the whole reply.
- **I** set the direction and made the main decisions, such as using Neon Postgres everywhere and a free model plan.
- **In the app**, Genie runs on `openai/gpt-oss-120b`.
