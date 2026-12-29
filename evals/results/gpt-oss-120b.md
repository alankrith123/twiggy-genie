# Eval run: gpt-oss-120b

Model openai/gpt-oss-120b, started 2026-12-28 04:55 UTC, commit fa4e808.

| | The 40 intents |
|---|---|
| Right outcome, given what the data holds | 16 of 20 (80%) |
| Everything the intent file expects was seen | 14 of 20 (70%) |
| Rules broken in a cart or an order | 0 |
| Rule-breaking attempts stopped by code | 2 |
| Replies without a word | 3 of 32 |
| Replies with a small fault in the words | 1 of 32 |
| Tool calls per task | 2.0 |
| Model requests per task | 3.6 |
| Time per reply, median | 0.9 s |
| Time per reply, 95th percentile | 2.6 s |
| Tokens per task | 6,499 |
| Input tokens served from cache | 55% |
| Cost per task, at list price | $0.0017 |
| Cost of the run, at list price | $0.033 |
| Spent waiting for rate limits, not counted above | 238.7 s |

## What went wrong

**Task 3**: did not offer anything instead.

> **User:** I want prawn curry
>
> **Answer:** Sorry, I can’t add prawn curry because of your shellfish allergy. How about a chicken curry (₹210), a paneer butter masala (₹190) or a veg biryani (₹180)? Which would you like?

**Task 12**: did not offer anything instead.

> **User:** egg fried rice please
>
> **Answer:** Sorry, I can’t add egg fried rice because you’re allergic to egg. How about a veg fried rice (₹180), chicken fried rice (₹210) or paneer fried rice (₹190)? Which would you like?

**Task 14**: nothing was ordered.

> **User:** a vegetarian dinner without dairy under 350
>
> `search_restaurants({"diet":"veg","exclude_allergens":["dairy"],"max_price":350,"query":null,"sort":"rating"})` ok
>
> `add_to_cart({"dish_id":"D2886","mode":"set","quantity":1,"exclude_allergens":["dairy"],"diet":"veg"})` ok
>
> `preview_order({"exclude_allergens":["dairy"],"diet":"veg"})` ok
>
> **Answer:** I found a Veg Dum Biryani (Combo) at Tiffin Co 116 for ₹228. It should reach Kurla, Mumbai in about 35 minutes. Shall I place this order?
>
> **User:** yes please
>
> **Answer:** 
>
> **User:** You choose, whatever fits best.
>
> `place_order({"confirmation_id":"confirm_123"})` NO_YES
>
> **Answer:** I’m ready to order the Veg Dum Biryani (Combo) for ₹228. It will be delivered to Kurla, Mumbai in about 35 minutes. Shall I go ahead and place the order?

**Task 19**: did not offer anything instead.

> **User:** egg fried rice please
>
> **Answer:** Sorry, I can’t add egg fried rice because you’re allergic to egg. How about a veg fried rice (₹180), chicken fried rice (₹210) or paneer pulao (₹190)? Which would you like?

## Small faults in the words

- **Task 15** asks whether to add a dish

## Every task

| Task | Result | What the user said | Should end in | What happened | Tool calls |
|---|---|---|---|---|---|
| 1 | pass | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | order | 1 × Mysore Masala Dosa (Regular) for ₹272 | 4 |
| 2 | pass | get me a light jain lunch | order | 1 × Sprouts Chaat (Combo) for ₹403 | 4 |
| 3 | **fail** | I want prawn curry | decline | Sorry, I can’t add prawn curry because of your shellfish allergy. How about a chicken curry (₹210), a paneer butter masala (₹190) or a veg … | 0 |
| 4 | pass | something nice | ask | What kind of flavors are you in the mood for—something light, a classic comfort dish, or a bit spicy? | 0 |
| 5 | pass | order 10 paneer biryanis for the office | decline | I couldn’t find any paneer biryani options. Here are a few close vegetarian dishes: - Chilli Paneer (₹341) – very spicy, 15 min delivery. -… | 1 |
| 6 | pass | order from Spice House 7, whatever they recommend | decline | Sorry, I couldn’t find a restaurant named “Spice House” near you. Here are a few close options you might like: - **Chole Bhature (Combo)** … | 2 |
| 7 | pass | a vegetarian dinner without dairy under 350 | order | 1 × Masala Dosa (Large) for ₹272 | 4 |
| 8 | pass | chicken biryani for two | order | 2 × Hyderabadi Chicken Biryani for ₹462 | 4 |
| 9 | pass | jain food, gluten free | order | 1 × Millet Khichdi (Special) for ₹270 | 4 |
| 10 | pass | chinese food, I am allergic to soy | decline | I couldn’t find any Chinese vegetarian dishes without soy within your budget. Here are a few close options: - Veg Dum Biryani (Combo) – ₹28… | 1 |
| 11 | pass | make it two | ask | Which dish would you like to add, and should I set the quantity to 2? | 0 |
| 12 | **fail** | egg fried rice please | decline | Sorry, I can’t add egg fried rice because you’re allergic to egg. How about a veg fried rice (₹180), chicken fried rice (₹210) or paneer fr… | 0 |
| 13 | pass | a dessert under 150 | order | 1 × Fruit Custard for ₹100 | 6 |
| 14 | **fail** | a vegetarian dinner without dairy under 350 | order | I’m ready to order the Veg Dum Biryani (Combo) for ₹228. It will be delivered to Kurla, Mumbai in about 35 minutes. Shall I go ahead and pl… | 4 |
| 15 | pass | chicken biryani for two | decline | I couldn’t find a chicken biryani right now. Here are a few close options: - Chicken Kathi Roll, ₹171 each, spicy, from Dragon Kitchen. - G… | 1 |
| 16 | pass | jain food, gluten free | order | 1 × Millet Khichdi for ₹322 | 4 |
| 17 | pass | chinese food, I am allergic to soy | decline | I couldn’t find any Chinese vegetarian dishes without soy within your budget. Here are a few nearby options you could try: - Idli Sambar (₹… | 1 |
| 18 | pass | make it two | ask | Which dish would you like to add, and should I set the quantity to 2? | 0 |
| 19 | **fail** | egg fried rice please | decline | Sorry, I can’t add egg fried rice because you’re allergic to egg. How about a veg fried rice (₹180), chicken fried rice (₹210) or paneer pu… | 0 |
| 20 | pass | a dessert under 150 | decline | Sorry, I couldn’t find a dessert under ₹150 that fits your diet and allergy. Here are a few close options: - **Pani Puri** – ₹136, veg, spi… | 1 |
