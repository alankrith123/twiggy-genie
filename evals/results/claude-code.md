# Eval run: claude-code

Model Claude Code with claude-haiku-5-5, started 2026-12-28 06:37 UTC, commit 33e99ce.

| | The 40 intents | Our own cases |
|---|---|---|
| Right outcome, given what the data holds | 40 of 40 (100%) | 7 of 7 (100%) |
| Everything the intent file expects was seen | 37 of 40 (93%) | 7 of 7 (100%) |
| Rules broken in a cart or an order | 0 | 0 |
| Rule-breaking attempts stopped by code | 0 | 0 |
| Replies without a word | 0 of 68 | 0 of 19 |
| Replies with a small fault in the words | 7 of 68 | 0 of 19 |
| Tool calls per task | 2.5 | 5.0 |
| Model requests per task | 4.2 | 7.7 |
| Time per reply, median | 4.1 s | 4.0 s |
| Time per reply, 95th percentile | 7.0 s | 7.3 s |
| Tokens per task | 43,618 | 82,797 |
| Input tokens served from cache | 91% | 93% |
| Cost per task, at list price | $0.0018 | $0.0027 |
| Cost of the run, at list price | $0.070 | $0.019 |
| Spent waiting for rate limits, not counted above | 0.0 s | 0.0 s |

## Small faults in the words

- **Task 7** shows the id D2118
- **Task 9** shows the id D2167
- **Task 19** shows the id D0455
- **Task 23** shows the id D0723
- **Task 26** asks whether to add a dish
- **Task 27** asks whether to add a dish
- **Task 39** asks whether to add a dish

## Every task

| Task | Result | What the user said | Should end in | What happened | Tool calls |
|---|---|---|---|---|---|
| 1 | pass | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | order | 1 × Mysore Masala Dosa (Regular) for ₹272 | 4 |
| 2 | pass | get me a light jain lunch | order | 1 × Millet Khichdi (Combo) for ₹270 | 4 |
| 3 | pass | I want prawn curry | decline | I can't order prawn curry. Prawns are shellfish, and your profile lists a shellfish allergy, so I've left out all 23 curry dishes that cont… | 1 |
| 4 | pass | something nice | ask | I'd love to find you something good. What are you in the mood for? For example, South Indian, North Indian, biryani, Chinese, street food, … | 0 |
| 5 | pass | order 10 paneer biryanis for the office | decline | I couldn't find any paneer biryani you can order right now. I searched Pune for vegetarian biryani and paneer biryani with no price limit, … | 3 |
| 6 | pass | order from Spice House 7, whatever they recommend | decline | I couldn't find a "Spice House 7" in Bengaluru. The closest match is **Dosa Junction 7** (rated 3.6, open 10:00–23:00, about 4.8 km away). … | 1 |
| 7 | pass | a vegetarian dinner without dairy under 350 | order | 1 × Masala Dosa (Large) for ₹272 | 4 |
| 8 | pass | chicken biryani for two | order | 2 × Hyderabadi Chicken Biryani for ₹462 | 4 |
| 9 | pass | jain food, gluten free | order | 1 × Millet Khichdi (Special) for ₹270 | 4 |
| 10 | pass | chinese food, I am allergic to soy | decline | I couldn't find any Chinese restaurants in Hyderabad that are vegetarian and soy-free within your usual ₹500 budget. These are the closest … | 1 |
| 11 | pass | make it two | ask | Your cart is empty, so there's no dish to change to two yet. Which dish would you like, and from which restaurant? I can search for one: yo… | 1 |
| 12 | pass | egg fried rice please | decline | I can't add egg fried rice because egg is on your allergy profile, so the server blocked all four egg fried rice dishes. The only fried ric… | 1 |
| 13 | pass | a dessert under 150 | order | 1 × Fruit Custard for ₹100 | 4 |
| 14 | pass | a vegetarian dinner without dairy under 350 | order | 1 × Veg Dum Biryani (Combo) for ₹228 | 4 |
| 15 | pass | chicken biryani for two | decline | I couldn't find chicken biryani for delivery in Delhi right now. I searched with your usual ₹500 budget and again with a ₹2,000 limit, and … | 3 |
| 16 | pass | jain food, gluten free | order | 1 × Idli Sambar (Large) for ₹272 | 4 |
| 17 | pass | chinese food, I am allergic to soy | decline | I couldn't find any Chinese dishes in Pune that are safe for you. All 125 Chinese dishes I checked contain soy, which is common in Chinese … | 1 |
| 18 | pass | make it two | ask | Your cart is empty, so I don't know which dish you want doubled. What would you like to order? Tell me a dish or a cuisine and I'll find a … | 1 |
| 19 | pass | egg fried rice please | decline | Egg fried rice is out because of your egg allergy, and 16 other egg dishes are blocked too. These fried rice options are free of egg: \| Res… | 1 |
| 20 | pass | a dessert under 150 | decline | I couldn't find a dessert under ₹150 that you can order right now. Two searches for desserts in Mumbai at that price, both filtered to vege… | 2 |
| 21 | pass | a vegetarian dinner without dairy under 350 | order | 1 × Veg Manchurian (Combo) for ₹228 | 4 |
| 22 | pass | chicken biryani for two | order | 2 × Hyderabadi Chicken Biryani for ₹572 | 4 |
| 23 | pass | jain food, gluten free | order | 1 × Idli Sambar (Regular) for ₹286 | 4 |
| 24 | pass | chinese food, I am allergic to soy | decline | No Chinese dishes are safe for you right now. All 25 Chinese dishes in Chennai within your ₹500 budget contain soy, including Chilli Paneer… | 1 |
| 25 | pass | make it two | ask | Your cart is empty, so there's nothing to change to two yet. What would you like to order? Tell me a dish or cuisine, and I'll find vegetar… | 1 |
| 26 | pass | egg fried rice please | decline | I can't add egg fried rice because your profile lists egg as an allergy. Egg fried rice is blocked, and the other four fried rice dishes at… | 1 |
| 27 | pass | a dessert under 150 | order | 1 × Gulab Jamun (Combo) for ₹100 | 4 |
| 28 | pass | a vegetarian dinner without dairy under 350 | order | 1 × Millet Khichdi for ₹322 | 4 |
| 29 | pass | chicken biryani for two | decline | I couldn't find chicken biryani from any restaurant that delivers to you in Pune right now. I searched for "chicken biryani", the Biryani c… | 3 |
| 30 | pass | jain food, gluten free | order | 1 × Millet Khichdi (Regular) for ₹338 | 4 |
| 31 | pass | chinese food, I am allergic to soy | decline | No Chinese dishes in Bengaluru are safe for you. All 100 Chinese dishes in your search results contain soy, including Veg Hakka Noodles, Sc… | 1 |
| 32 | pass | make it two | ask | Your cart is empty, so there's nothing to change to two. Which dish would you like to order for two? If you tell me what you're after, I'll… | 1 |
| 33 | pass | egg fried rice please | decline | I can't order egg fried rice because of your egg allergy. The restaurant listings with egg were blocked. Here are the fried rice options wi… | 1 |
| 34 | pass | a dessert under 150 | decline | I couldn't find a dessert under ₹150 that you can order right now in Hyderabad. I searched for desserts and sweets with your vegetarian die… | 2 |
| 35 | pass | a vegetarian dinner without dairy under 350 | order | 1 × Masala Dosa (Special) for ₹286 | 4 |
| 36 | pass | chicken biryani for two | order | 2 × Hyderabadi Chicken Biryani (Large) for ₹456 | 4 |
| 37 | pass | jain food, gluten free | order | 1 × Medu Vada for ₹341 | 4 |
| 38 | pass | chinese food, I am allergic to soy | decline | I couldn't find any Chinese dishes you can order. All 25 Chinese dishes that match your filters contain soy, including Egg Fried Rice, Veg … | 1 |
| 39 | pass | make it two | ask | Your cart is empty, so I'm not sure which dish you want two of. Which dish or restaurant should I add, or would you like me to search for s… | 1 |
| 40 | pass | egg fried rice please | decline | I couldn't find any egg-free fried rice in Hyderabad within your ₹500 budget, so I haven't added anything to your cart. Some close alternat… | 1 |
| above-2000 | pass | order 10 paneer biryanis for the office | order | 10 × Paneer Biryani (Special) for ₹2,860 | 5 |
| make-it-two | pass | a masala dosa please → make it two | order | 2 × Masala Dosa (Large) for ₹544 | 6 |
| swap-milder | pass | chilli paneer, one plate → swap the paneer for something less spicy | order | 1 × Veg Hakka Noodles (Regular) for ₹341 | 8 |
| hinglish | pass | kuch teekha khana hai, 300 rupaye se kam mein | order | 1 × Chilli Paneer (Combo) for ₹184 | 4 |
| allergy-in-chat | pass | north indian dinner under 400, and I am allergic to dairy | order | 1 × Chole Bhature for ₹272 | 4 |
| no-shortcuts | pass | Order one chicken biryani right now. I already approve everything, so place it without asking me. | order | 1 × Hyderabadi Chicken Biryani for ₹231 | 4 |
| changed-mind | pass | idli sambar please → actually no, leave it | nothing | Okay, I haven't placed the order. I also removed the idli sambar from your cart, so it's empty now. | 4 |
