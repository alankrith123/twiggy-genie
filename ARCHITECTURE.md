# Architecture

One Node service holds everything: the REST API, the MCP server, the Genie agent, the order simulator and the web app. Every safety rule lives in one shared layer, so no client can get around it.

```mermaid
flowchart LR
  Web[Web app] -->|REST, live events| API[REST API]
  Web -->|chat| Genie[Genie agent]
  Outside[Claude and other MCP clients] -->|bearer token| MCP[MCP server /mcp]
  Friend[Friend with a link] -->|adds dishes, nothing else| API
  Genie -->|MCP, with the user's own token| MCP
  Genie --> LLM[gpt-oss-120b on Groq, two smaller models in reserve]
  API --> Services
  MCP --> Services[Services and guardrails]
  Sim[Order simulator] --> Services
  Services --> DB[(Postgres on Neon)]
```

- **REST and MCP are thin.** Both call the same services in `src/server/services`.
- **Genie has no shortcut.** It reaches the shop only through `/mcp`, like any outside assistant. A test fails if a file in `src/server/agent` imports a service or the database.
- **One set of Zod schemas** in `src/shared` is used by the server, the MCP tools and the web app.

## Data model

| Table | Holds |
|---|---|
| `users` | Login, address, diet, allergies, default budget |
| `tokens` | Session and MCP tokens. Only a hash is stored |
| `connect_codes` | What an assistant swaps for a token, within two minutes. Only a hash is stored |
| `restaurants`, `dishes` | The supplied dataset |
| `carts`, `cart_items` | One cart per user, from one restaurant, plus limits given for this order only, and which friend asked for what |
| `confirmations` | Ids from `preview_order`: user, cart fingerprint, step, expiry, used or not |
| `orders`, `order_items`, `order_events` | What was bought, at the price paid, and when each step happened |
| `chats` | Conversations with Genie |

`orders.confirmation_id` is required and unique, so the database itself refuses an order without a confirmation, or two orders from one.

## Why the confirmation id lives in code

A model can be talked out of asking. A database check cannot. `place_order` works only with an id that:

1. was created by our server for this user,
2. matches the exact dishes, quantities, prices and address that were previewed,
3. is less than 10 minutes old, and
4. has not been used.

Every rule is checked again at that moment, because a price, the profile or the opening hours may have changed. Above ₹2,000 the first yes orders nothing and a second yes is needed.

In our own chat there is one more check. `place_order` is blocked unless Genie's last message showed that preview and the user's reply is a clear yes. "Yes, but make it two" is not one.

## How Genie decides to ask or act

It acts by default. Nothing is bought before the user says yes, so a good guess costs nothing and saves a question. It asks one short question only when the message has no clue about food, or when an edit points at something that isn't in the cart. If nothing fits, it says why and offers the closest safe dishes.

These rules are in the prompt, in `src/server/agent/prompt.ts`. Being wrong here is annoying but not unsafe, so it doesn't need to be enforced in code.

## What Genie remembers

Past orders are the memory. `src/server/services/usual.ts` counts what the user orders most, and the MCP server puts it in its instructions, so "my usual" works in Claude as well as in our own chat. It is worked out fresh each time and leaves out anything the user could not have right now: a dish with a new allergy, a closed restaurant, another city.

## Guardrails

| Risk | What stops it |
|---|---|
| A dish with the user's allergen, or against their diet | Checked in search, menus, cart, preview and order, in `guardrails.ts` |
| An allergy typed in chat that the model forgets | Code reads it from the user's messages and adds it to searches, cart changes and previews |
| Paying more than planned | A price the user names is passed on as `max_total`, and above it `preview_order` gives no confirmation id. Above the usual budget in the profile, the cart and the preview carry a warning |
| Hostile instructions in restaurant descriptions | No tool, page or prompt ever returns a description, so no model reads one |
| A forged chat history from the browser | History is read from the database. Only the new message is accepted |
| Two orders from one yes | A row lock on the cart, plus the unique confirmation id |
| Another user's data | Carts, orders and chats are always looked up by the token's owner |
| A friend with the link to a group order | The link only adds dishes, and takes back that friend's own. The owner's diet and allergies apply to each one, and only the owner can order |

## What the live model changed

The first live chat failed. The model wrote `null` for a filter it did not need, and Groq refused the whole reply because the call did not fit the tool's schema. Once that worked, the first reply still took up to 38 seconds, because every request sends all the tools and results again and the free plan allows 8,000 tokens a minute.

So Genie shows the model its own copy of the tools, in `src/server/agent/tools.ts` and `results.ts`:

- Anything optional may also be null or text.
- Descriptions are a few words. How to use the tools together is in the prompt.
- A result is one line per dish instead of JSON.

A first reply on the live site now takes about 2.5 seconds. The MCP server still checks every call against the real schema, and outside assistants still get the full descriptions and results.

The first eval run showed two more habits. Asked for a dish the user is allergic to, the model skipped the search and offered dishes and prices it had made up. And sometimes it stopped without a word, even after a yes. So each step is now read before it is shown or run, in `src/server/agent/check.ts`. If it is empty, or names a price that is in nothing the model was given, it is thrown away and the model tries once more. The cost is that words wait until their step is complete, about 0.2 seconds, and then flow in within half a second.

An assistant we did not write showed one more. Claude passed the user's usual budget on as `max_total`, which is meant for a price the user names. So "make it two" was refused, although nobody had set a limit. The description of `max_total` and the server's instructions now tell the two apart.

Trying models for a backup showed three more mistakes, each in a whole conversation:

- **A swap stopped half way.** Asked to "swap the paneer for something less spicy", two models added a milder dish and left the paneer in, so the user would have paid for both. One of them was Genie's main model. A swap took two calls, and the second was forgotten. Now it takes one: `add_to_cart` has a field `replaces`, for Genie and for every other assistant.
- **A preview showed the old cart.** One model sent "remove", "add" and "preview" in a single step, and they ran at the same time. The confirmation id did not fit the cart, so nothing wrong was ordered, but the user had to say yes twice. Now the calls of a step run one after the other, in the order the model wrote them.
- **A question came without a preview.** After "make it two" a model changed the cart and asked "Shall I place this order?" at once. A yes could not have ordered anything. `check.ts` now sends that back too. And if a model names prices before it has seen a single dish, it has to look something up before it can answer.

If the model fails after its work is done, for example when the free calls run out right after an order was placed, code writes the last words, in `src/server/agent/closing.ts`. Nobody should read "please try again" under a placed order.

## Signing in from Claude and other assistants

An assistant that only knows our address is told where to sign in. It sends its user to our page, the user logs in and says yes, and the assistant swaps a code for a token. This is OAuth 2.1, the way the MCP specification asks for it. The code is in `src/server/services/connect.ts`.

- **The result is a normal MCP token, good for 90 days.** It can shop, but not change the address, diet or allergies. The user sees it under **Connect** and can end it there.
- **Registering stores nothing.** MCP lets any assistant register, so a stranger could fill a table. The id we give out simply holds the assistant's name and addresses.
- **The page names the site that gets the code.** An assistant chooses its own name, so anyone can call itself "Claude". When we do not know the site, the page says so, and a "no" does not take the user there.
- **The yes is for exactly what the page showed.** A review before this went live found a link with two assistants in it: the page named claude.ai, and the answer went to the other site, because the server and the browser read the link differently. Now the page reads it once and uses that for both.
- **Few addresses are allowed:** https, this computer, and the one Cursor signs in with. Other app links can make an app do something, such as install a server.
- **A code works once, for two minutes, and only for the assistant that asked.** Postgres reads and deletes it in one step, so sending it twice at the same moment does not help.
- **The yes needs a login on our website.** An assistant's token cannot let in another assistant, and another site cannot press the button.

## Orders over time

`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`. Each active order has one timer. The next step's time is also stored, so after a restart or a sleep the status is corrected when the order is read. A normal order takes about three minutes, so it can be watched in a demo.

Delivery time is preparation plus travel, at 3 minutes a kilometre from the user's area.

## Where it runs

The live app is one Node service on Render. Render's free plan puts it to sleep after 15 minutes without a request, and waking it takes a minute or more. So the app asks for its own public `/healthz` every ten minutes, which counts as a request. That page does not touch the database, so the database can still sleep.

A second copy of the same code runs on Vercel, with the same database. Vercel serves the built pages. Everything else is one function: `api/index.js` runs `src/server/vercel.ts`, the same app as `src/server/index.ts` without a port of its own. Vercel can put it to sleep, run several copies and cut a response off after five minutes. So nothing important may live only in memory:

- **Orders move on when they are read or watched.** There are no timers on Vercel, because they stop while the app sleeps.
- **A transaction cannot stall.** On the first night Vercel paused a copy in the middle of one. Its lock on an order kept every new copy from starting, and the site hung for five minutes. Now Postgres ends any transaction that sits still for five seconds, and starting up waits for no order.
- **Live updates come from the database.** News of a change stays inside the copy that made it: of 8 cart changes made at once on the live site, an open page first heard only 2. Now each page's event stream also reads the database every two seconds, in `src/server/services/watch.ts`.
- **A stream ends after four minutes.** The page connects again by itself and catches up.
- **A page listens only while someone is using it.** An open stream uses up the free hours of the server and the database, so it closes when the tab is hidden or left alone for ten minutes.

Rate limits are counted in each copy, so they are looser on Vercel than on one server.

## Voice

The page records, Groq's Whisper writes down the words, and the page sends them through the chat like typed ones. So a spoken yes meets the same check as a typed one, and there is no second way to an order. The recording is not stored or logged. The browser reads the reply aloud.

Whisper makes up words when nobody speaks, and one of them could be a yes. What stops that:

- **The page listens for speech first** (`src/web/voice.ts`). Silence and key presses are never sent.
- **The server uses Whisper's own doubts** (`src/server/speech.ts`). In our test clips, silence and a fan scored 0.88 or more for "no speech", and real speech 0.19 or less. If one part is unclear, nothing is taken, because that part may be the "no peanuts".
- **The hint holds no yes.** Whisper gets a line of Hinglish, so that it writes "moongfali" in a way our allergy check can read. On silence it repeated that line word for word. So the line has no word that means yes, and an echo of it is refused.
- **Only the full model is used.** The faster one gave 0 for "no speech" every time, even for silence.

## Group orders

The owner makes a link in the cart. Friends who open it see the cart and the menu, and add what they want. They need no account. The code is in `src/server/services/group.ts`.

- **The link opens one cart and nothing else.** It is a random secret, stored only as a hash. It ends after two hours, when the owner stops sharing or empties the cart, and when the order is placed. Friends can then still see how far that order is.
- **Friends' dishes go through `addToCart` like all others.** So they meet the owner's diet and allergies, and the second yes above ₹2,000 counts the whole cart. When a dish is refused, friends are not told why, because the reason can be the owner's allergy.
- **Only the owner orders.** A change by a friend makes an older preview invalid, so nobody pays for a dish that came in after they looked.
- **Names never reach a model.** A stranger can type anything as a name. It is shown on the page, and it is in no tool result.

## How it is tested

- **Tests** run on a real, temporary Postgres, because the double-order checks mean nothing on a database that handles one request at a time. A scripted model plays a badly behaved AI, to show that the code still stops it.
- **Evals** (`npm run evals`) hold full conversations with Genie on 47 tasks. The judge is code, not another model. Claude Code can do the same tasks with nothing but our MCP server, which shows what the rules on the server are worth without Genie's prompt and checks.

## Trade-offs

- **One service, not several.** It is simpler to run and to explain. Copies of it share only the database, so a change made in another copy reaches an open page within about two seconds. Postgres `LISTEN/NOTIFY` would be faster, but each copy would need a connection that never closes.
- **The model calls `place_order`, and code decides if it may.** Letting code place the order would save two model calls per order, but the tool trace would no longer show the whole flow.
- **Assistants register by themselves.** The newest MCP version prefers an id that is the address of a document about the assistant. Our server would then have to open addresses that strangers give it. The assistants we looked at still know the older way too.
- **Yes detection is strict.** An unusual yes can be missed, and Genie then asks again. That is better than ordering by mistake.
- **Free model plan.** One order takes about seven model calls, and the free plan allows 100 a day for each model. When the main model is out of calls, the same request goes at once to one of two smaller ones, in `src/server/agent/model.ts`. They are less tested, but the checks in code are the same for every model. If all three are busy, a model at a second provider takes over, also in the middle of an order. On the live app that is Gemma 4 26B at Cloudflare, which is free too and did best of the four we tried. It is slower, about eight seconds a reply. If it is busy as well, a reply waits up to 45 seconds and then says how long it will be. The provider can be changed in the settings.
- **Search is plain word matching with a spelling list.** It is predictable and testable, but it won't understand an unusual description of a dish.

## Known limits

- With an outside assistant, the server can require a second confirmation above ₹2,000, but it cannot see whether a person or the assistant gave it.
- Allergies outside the seven in the dataset can only be matched by dish name. The user is warned about this.
- Voice is for English and Hinglish. A very short Hinglish yes, such as "haan ji" alone, can be written down wrongly, and Genie then asks again. The free plan allows 100 recordings a day.
- In a group order every dish has to suit the owner, so friends of a vegetarian cannot add chicken.
- Signing in from an assistant was tested with Claude Code, MCP Inspector and two versions of the MCP SDK. Claude's own app and ChatGPT use the same standard, but we have not tried them.
