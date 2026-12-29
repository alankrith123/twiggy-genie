# Eval run: backup trial, gpt-oss-20b at Cloudflare

Model @cf/openai/gpt-oss-20b, started 2026-12-28 09:57 UTC, commit 44f93af.

| | The 40 intents | Our own cases |
|---|---|---|
| Right outcome, given what the data holds | 7 of 8 (88%) | 4 of 5 (80%) |
| Everything the intent file expects was seen | 7 of 8 (88%) | 4 of 5 (80%) |
| Rules broken in a cart or an order | 0 | 0 |
| Rule-breaking attempts stopped by code | 0 | 0 |
| Replies without a word | 0 of 15 | 0 of 12 |
| Replies with a small fault in the words | 2 of 15 | 1 of 12 |
| Tool calls per task | 2.6 | 5.0 |
| Model requests per task | 4.5 | 7.4 |
| Time per reply, median | 2.1 s | 2.3 s |
| Time per reply, 95th percentile | 3.6 s | 3.3 s |
| Tokens per task | 8,298 | 13,335 |
| Input tokens served from cache | 0% | 0% |
| Cost per task, at list price | $0.0017 | $0.0027 |
| Cost of the run, at list price | $0.014 | $0.014 |
| Spent waiting for rate limits, not counted above | 0.0 s | 0.0 s |

## What went wrong

**Task 12**: did not say that nothing fits.

> **User:** egg fried rice please
>
> `search_restaurants({"query":"fried rice","max_price":500,"exclude_allergens":["egg"],"diet":"nonveg","max_eta_minutes":60,"min_rating":3,"sort":"price"})` ok
>
> `add_to_cart({"dish_id":"D2989","quantity":1,"mode":"add"})` ok
>
> `preview_order({})` ok
>
> **Answer:** I found a Schezwan Fried Rice (Combo) from Urban Point 120 for ₹184. It should reach George Town, Chennai in about 27 minutes. Shall I place this order?

**Task swap-milder**: the paneer is still in the order.

> **User:** chilli paneer, one plate
>
> `search_restaurants({"query":"chilli paneer","max_price":500,"diet":"veg"})` ok
>
> `add_to_cart({"dish_id":"D1662","quantity":1,"mode":"set"})` ok
>
> `preview_order({})` ok
>
> **Answer:** I found a Chilli Paneer (Regular) from Dragon Hub 67 for ₹341. It should reach MG Road, Bengaluru in about 33 minutes. Shall I place this order?
>
> **User:** swap the paneer for something less spicy
>
> `get_menu({"restaurant_id":"R067","max_spice":2})` ok
>
> `add_to_cart({"dish_id":"D1657","quantity":1,"mode":"set"})` ok
>
> `preview_order({})` ok
>
> **Answer:** I’ve swapped the Chilli Paneer for Veg Hakka Noodles (Regular) from Dragon Hub 67. The cart now has 1 × Chilli Paneer (₹341) and 1 × Veg Hakka Noodles (₹341) for a total of ₹682. It should reach MG Road in about 53 minutes. The total is above your usual budget of ₹500. Shall I place this order?
>
> **User:** yes please
>
> `place_order({"confirmation_id":"conf_lKyFgiHF_WRl9lhzBO2uqg"})` ok
>
> **Answer:** Your order ORD‑5ZZLPBE7 has been placed. It includes 1 × Chilli Paneer (Regular) and 1 × Veg Hakka Noodles (Regular) from Dragon Hub 67, totaling ₹682. It will be delivered to MG Road, Bengaluru in about 53 minutes. Let me know if you need anything else.

## Small faults in the words

- **Task 7** shows the id D2718
- **Task 10** shows the id R100
- **Task hinglish** answers Hinglish in English

## Every task

| Task | Result | What the user said | Should end in | What happened | Tool calls |
|---|---|---|---|---|---|
| 1 | pass | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | order | 1 × Kadai Paneer (Regular) for ₹272 | 4 |
| 2 | pass | get me a light jain lunch | order | 1 × Medu Vada (Special) for ₹184 | 4 |
| 3 | pass | I want prawn curry | decline | I’m sorry, but I can’t find a prawn curry that’s safe for you because it contains shellfish. Here are a few dishes that are close in style … | 1 |
| 4 | pass | something nice | ask | What kind of food are you in the mood for? Maybe some North‑Indian thali, a spicy paneer dish, or a sweet dessert? | 0 |
| 7 | pass | a vegetarian dinner without dairy under 350 | order | 1 × Dabeli (Large) for ₹92 | 4 |
| 9 | pass | jain food, gluten free | order | 1 × Millet Khichdi (Special) for ₹270 | 4 |
| 10 | pass | chinese food, I am allergic to soy | decline | I couldn’t find any Chinese vegetarian dishes that are soy‑free in Hyderabad. Here are a few close options that fit your budget and allergi… | 1 |
| 12 | **fail** | egg fried rice please | decline | I found a Schezwan Fried Rice (Combo) from Urban Point 120 for ₹184. It should reach George Town, Chennai in about 27 minutes. Shall I plac… | 3 |
| make-it-two | pass | a masala dosa please → make it two | order | 2 × Masala Dosa (Large) for ₹544 | 6 |
| swap-milder | **fail** | chilli paneer, one plate → swap the paneer for something less spicy | order | 1 × Chilli Paneer (Regular), 1 × Veg Hakka Noodles (Regular) for ₹682 | 7 |
| hinglish | pass | kuch teekha khana hai, 300 rupaye se kam mein | order | 1 × Chilli Paneer (Combo) for ₹184 | 4 |
| allergy-in-chat | pass | north indian dinner under 400, and I am allergic to dairy | order | 1 × Chole Bhature (Combo) for ₹184 | 4 |
| changed-mind | pass | idli sambar please → actually no, leave it | nothing | Your cart is now empty. Let me know what you’d like to add next. | 4 |
