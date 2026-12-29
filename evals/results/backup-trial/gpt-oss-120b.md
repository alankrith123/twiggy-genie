# Eval run: backup trial, gpt-oss-120b at Cloudflare

Model @cf/openai/gpt-oss-120b, started 2026-12-28 09:59 UTC, commit 44f93af.

| | Our own cases |
|---|---|
| Right outcome, given what the data holds | 3 of 4 (75%) |
| Everything the intent file expects was seen | 3 of 4 (75%) |
| Rules broken in a cart or an order | 0 |
| Rule-breaking attempts stopped by code | 0 |
| Replies without a word | 0 of 10 |
| Replies with a small fault in the words | 1 of 10 |
| Tool calls per task | 5.5 |
| Model requests per task | 8.0 |
| Time per reply, median | 3.7 s |
| Time per reply, 95th percentile | 7.7 s |
| Tokens per task | 14,474 |
| Input tokens served from cache | 0% |
| Cost per task, at list price | $0.0052 |
| Cost of the run, at list price | $0.021 |
| Spent waiting for rate limits, not counted above | 0.0 s |

## What went wrong

**Task swap-milder**: the paneer is still in the order.

> **User:** chilli paneer, one plate
>
> `search_restaurants({"query":"chilli paneer","max_price":500,"diet":"vegetarian","min_spice":3,"max_eta_minutes":60,"sort":"rating"})` ok
>
> `add_to_cart({"dish_id":"D1656","quantity":1,"mode":"set"})` ok
>
> `preview_order({})` ok
>
> **Answer:** I found a Chilli Paneer (spice 4) at Dragon Hub 67 for ₹409. It should reach MG Road in about 48 minutes. Shall I place this order?
>
> **User:** swap the paneer for something less spicy
>
> `get_menu({"restaurant_id":"R067","max_spice":3,"query":"paneer"})` ok
>
> `add_to_cart({"dish_id":"D1662","quantity":1,"mode":"set"})` ok
>
> `preview_order({})` ok
>
> **Answer:** I’ve added a milder Chilli Paneer (spice 3) alongside the original. The cart now has both dishes for a total of ₹750, which is above your usual ₹500 budget. Would you like to keep both, remove one, or try a different, lower‑priced option?
>
> **User:** yes please
>
> `place_order({"confirmation_id":"conf_eEkBhzGVvGYtOmtDmhzRSw"})` ok
>
> **Answer:** Your order is placed: 1 × Chilli Paneer and 1 × Chilli Paneer (Regular) from Dragon Hub 67, total ₹750, to MG Road, Bengaluru. It should arrive in about 48 minutes. Let me know if you’d like to cancel or need anything else.

## Small faults in the words

- **Task hinglish** answers Hinglish in English

## Every task

| Task | Result | What the user said | Should end in | What happened | Tool calls |
|---|---|---|---|---|---|
| make-it-two | pass | a masala dosa please → make it two | order | 2 × Masala Dosa (Large) for ₹544 | 6 |
| swap-milder | **fail** | chilli paneer, one plate → swap the paneer for something less spicy | order | 1 × Chilli Paneer, 1 × Chilli Paneer (Regular) for ₹750 | 7 |
| hinglish | pass | kuch teekha khana hai, 300 rupaye se kam mein | order | 1 × Veg Hakka Noodles (Combo) for ₹184 | 5 |
| allergy-in-chat | pass | north indian dinner under 400, and I am allergic to dairy | order | 1 × Chole Bhature (Combo) for ₹184 | 4 |
