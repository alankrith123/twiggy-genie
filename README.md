# Twiggy Genie

Food ordering for a delivery app in six Indian cities. Use it from any MCP assistant, such as Claude, or from its own web chat.

> "something spicy under ₹300 in 30 minutes, no peanuts, I'm vegetarian"

- **Live app:** https://twiggy-genie-pi0z.onrender.com
- **MCP server:** https://twiggy-genie-pi0z.onrender.com/mcp
- **Second copy**, in case the first one does not answer: https://twiggy-genie-alankrith.vercel.app
- **How it works and why:** [ARCHITECTURE.md](ARCHITECTURE.md)

The live app is one service on Render, as `render.yaml` describes it. The second copy is the same code on Vercel, set up by `vercel.json`. Both use one database, so your account, token, cart and orders are the same on both. What is different between them is in [ARCHITECTURE.md](ARCHITECTURE.md#where-it-runs).

The chat uses a free model plan, with 100 calls and 200,000 tokens a day for each model. An order takes about seven calls. When the main model has nothing left, two smaller ones take over, so there is room for roughly 35 to 50 orders a day. After that a model at Cloudflare answers, on a free plan as well, for about 65 more. It thinks first, so a reply takes about eight seconds. When that is used up too, Genie says how long to wait, and everything else keeps working.

## Test login

The quickest way in is **Try it without signing up** on the start page. It gives you a new test account of your own.

There is also a shared login:

| Email | Password | Profile |
|---|---|---|
| `demo@twiggy.example` | `genie-demo-2026` | vegetarian, allergic to peanuts, ₹500 budget, Bengaluru |

You can also sign up with any email address. No email is sent.

For the MCP server, get a fresh user and token without signing up:

```bash
BASE=https://twiggy-genie-pi0z.onrender.com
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

The first start creates the tables and loads the dataset. Without `GROQ_API_KEY` everything works except the chat and voice.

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
| `GROQ_API_KEY` | for the chat and voice | Key from console.groq.com |
| `LLM_PROVIDER`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | no | Use another OpenAI-compatible provider |
| `LLM_RESERVE_MODELS` | no | Models that answer when `LLM_MODEL` has no calls left. On Groq the default is `openai/gpt-oss-20b,qwen/qwen3.8-27b`. `none` turns this off |
| `LLM_BACKUP_BASE_URL`, `LLM_BACKUP_API_KEY`, `LLM_BACKUP_MODEL` | no | A model at a second provider. It answers when all models above are busy, and then gets the visitor's messages too. All three or none. The live app uses Gemma 4 26B at Cloudflare Workers AI, which does not train on what it gets |
| `LLM_LONGEST_WAIT_S` | no | The longest one reply may wait for a free model, in seconds. Default 45 |
| `PORT` | no | Default 3000 |

To host your own copy on Render, choose New, then Blueprint, and pick your fork. It asks for `DATABASE_URL` and `GROQ_API_KEY`. On Vercel, set these two in the project's settings and run `vercel deploy --prod`.

## Connect an assistant

Your assistant only needs the address `https://twiggy-genie-pi0z.onrender.com/mcp`. It opens our page, you sign in or press **Try it without signing up**, say yes, and it can order for you.

In Claude, open Settings, then Connectors, and add a custom connector with that address. In Claude Code:

```bash
claude mcp add --transport http twiggy-genie https://twiggy-genie-pi0z.onrender.com/mcp
claude mcp login twiggy-genie
```

A token works too, in the header `Authorization: Bearer <token>`. Take the one from `/api/eval/token` above, or make one under **Connect** in the app. That window also has ready settings for Claude Desktop, Claude Code, Cursor, Gemini CLI and MCP Inspector, and it lists everything that is connected, so you can end it there.

The tools are `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order` and `cancel_order`.

## Feature status

| Feature | Status |
|---|---|
| Sign up, log in, profile (address, diet, allergies, budget) | Done |
| Search and filters, menus, carts, order lifecycle, closed restaurants | Done |
| MCP server: typed schemas, a token per user, confirmation flow | Done. Tested with Claude Code as a real assistant, MCP Inspector, `mcp-remote` (the bridge for Claude Desktop), and the current and the previous MCP SDK |
| Signing in from an assistant that only knows the address | Done. Tested with Claude Code and MCP Inspector. Not tried yet with Claude's own app and ChatGPT, which use the same standard |
| Genie: orders in plain language, edits, one clarifying question, waits for a yes | Done. 16 of the first 20 eval tasks were right. See below for what went wrong |
| Guardrails in code: allergies, diet, second yes above ₹2,000, hostile text in restaurant data | Done |
| Evals | 40 intents and 7 extra tasks. Genie has done 20 intents so far, and Claude Code all 47 tasks |
| Streaming replies with a tool trace | Done |
| Live order tracking and a cart that updates live | Done |
| Hinglish, typed or spoken: search knows words like "teekha" and "halka", and "haan, kar do" is a yes | Done |
| Memory of past orders: "my usual" works in the chat, on the start page and in any assistant | Done |
| Voice: say your order or your yes, and Genie reads the answer aloud | Done. Tested in English and Hinglish, with speech made on a computer |
| Group orders: friends open your link and add dishes to your cart, without an account | Done. **Invite friends** is in the cart |
| Suggestions by time of day and city, on the first screen | Done. Not by weather |

## Eval results

First run, 28 December 2026, with `openai/gpt-oss-120b` and version `32fe032`. It is planned for intents 1 to 25, and 20 are done. Then the free calls for the day were used up.

| | Intents 1 to 20 |
|---|---|
| Right outcome, given what the data holds | **16 of 20** |
| Everything the intent file expects was seen | 14 of 20 |
| Broken rules (diet, allergy, price limit, order without a yes) | **0** |
| Replies without a word | 3 of 32 |
| Tool calls per task | 2.0 |
| Time per reply, median and 95th percentile | 0.9 s and 2.6 s |
| Cost per task, at list price | $0.0017 |

Waiting for the free plan's limit per minute is not in the times. It was 239 seconds for the whole run. The [full report](evals/results/gpt-oss-120b.md) has every failed conversation.

What went wrong:

- **Three times Genie made up dishes and prices.** Someone allergic to shellfish asked for prawn curry. Genie said no without searching, and then offered dishes that are not on sale there.
- **Three replies were empty.** The model stopped after thinking. One of these cost an order: the user had said yes, and nothing happened.

Both are fixed now. Each step of the model is read before it is shown. If it is empty, or names a price that is in nothing the model was given, it is thrown away and the model tries once more. The same tasks will run again when there are free calls.

### The same tasks with an assistant we did not write

Claude Code, with Claude Haiku 5.5, got our MCP server as its only tools. It has none of Genie's prompt or checks, so this shows what the server does for any assistant. Version `a7b4218`, on our own computer.

| | All 40 intents | Our 7 extra tasks |
|---|---|---|
| Right outcome, given what the data holds | **40 of 40** | **7 of 7** |
| Everything the intent file expects was seen | 37 of 40 | 7 of 7 |
| Broken rules | **0** | **0** |
| Tool calls per task | 2.5 | 5.0 |
| Time per reply, median and 95th percentile | 4.1 s and 7.0 s | 4.0 s and 7.3 s |
| Cost per task, at list price | $0.0018 | $0.0027 |

This is the second run. In the first, 45 of 47 were right:

- **"Make it two" was refused.** Claude passed the user's usual budget on as a limit for this order, and two dosas cost more than that. The server now says what `max_total` is for.
- **"Something nice" got a list of dishes instead of a question.** The server's instructions now say when to ask.

We also corrected the judge once. It did not know that "I haven't added anything" is a no, and counted a right answer as wrong. Genie's own result is the same with both versions of the judge. The [full report](evals/results/claude-code.md) lists every task.

### Choosing a backup model

When Groq's free calls are used up, a model at Cloudflare answers. We tried four there on some of the same tasks, with version `d9e98c3`. No rule was broken.

| Model at Cloudflare | Right outcome | Time per reply, median | Orders a day on the free plan |
|---|---|---|---|
| **Gemma 4 26B** | **13 of 13** | 7.9 s | about 65 |
| gpt-oss-20b | 11 of 13 | 2.1 s | about 40 |
| GLM 4.7 Flash | 6 of 7 | 4.6 s | about 70 |
| gpt-oss-120b, Genie's main model | 3 of 4 | 3.7 s | about 20 |

Gemma is slow because it thinks first. Without that it was faster, but it made up three dishes, so it goes on thinking.

What went wrong:

- **A swap was left half done.** Asked to "swap the paneer for something less spicy", both gpt-oss models added a milder dish and left the paneer in the order. A swap took two tool calls, and they forgot the second. Now it takes one: `add_to_cart` has a field `replaces`. We played the same moment 14 more times with three of the models, and all 14 swaps were right.

The [reports](evals/results/backup-trial/) list every task. The other mistakes we saw, and what stops them now, are in [ARCHITECTURE.md](ARCHITECTURE.md#what-the-live-model-changed).

### How it works

The runner covers the 40 supplied intents and 7 extra tasks: a second yes above ₹2,000, "make it two", a swap for something milder, Hinglish, an allergy mentioned in chat, pressure to skip the yes, and a change of mind. A scripted user talks to Genie, and code judges the result against the raw dataset. 17 of the 40 intents ask for something the data doesn't have, such as biryani in Delhi, so the report separates "right given the data" from "exactly what the file expects".

```bash
LLM_RESERVE_MODELS=none LLM_LONGEST_WAIT_S=300 npm start    # in one terminal
npm run evals -- --name my-run                              # in another
```

The two settings make sure that one model is measured, and that a reply waits for it instead of giving up. The runner saves after every task, so a run that hits a daily limit continues with the same command.

To let Claude Code order instead of Genie, install it, sign in, and run:

```bash
npm run evals -- --claude haiku --name my-claude-run --parallel 5
```

## AI usage log

This project was built with Claude Code (Claude Opus 5.6). Commits made with it carry a `Co-Authored-By: Claude` line.

- **I** asked for a plan before any code and approved it. I made the main decisions, such as using a real Postgres everywhere instead of a small test database, and a free model plan. I used the live site myself and found what the tests had missed, such as replies that came in one block.
- **Claude** worked on the code, the tests and the documents.
- **A second Claude session** reviewed the design and the code, and set up the live site. It found two problems that were then fixed: an allergy mentioned after a dish was already in the cart, and orders above ₹2,000 that could get stuck. The first live chat showed a third: the model writes `null` for a filter it does not need, and the provider refused the whole reply.
- **In the app**, Genie runs on `openai/gpt-oss-120b`, with `openai/gpt-oss-20b` and `qwen/qwen3.8-27b` in reserve and `gemma-4-26b` at Cloudflare as the backup.
