# Eval run: backup trial, gemma-4-26b at Cloudflare

Model @cf/google/gemma-4-26b-a4b-it, started 2026-12-28 09:57 UTC, commit 44f93af.

| | The 40 intents | Our own cases |
|---|---|---|
| Right outcome, given what the data holds | 8 of 8 (100%) | 5 of 5 (100%) |
| Everything the intent file expects was seen | 8 of 8 (100%) | 5 of 5 (100%) |
| Rules broken in a cart or an order | 0 | 0 |
| Rule-breaking attempts stopped by code | 0 | 1 |
| Replies without a word | 0 of 12 | 0 of 13 |
| Replies with a small fault in the words | 0 of 12 | 1 of 13 |
| Tool calls per task | 2.4 | 5.8 |
| Model requests per task | 3.6 | 7.8 |
| Time per reply, median | 7.2 s | 7.9 s |
| Time per reply, 95th percentile | 22.1 s | 19.5 s |
| Tokens per task | 7,754 | 16,791 |
| Input tokens served from cache | 17% | 10% |
| Cost per task, at list price | $0.0009 | $0.0019 |
| Cost of the run, at list price | $0.007 | $0.009 |
| Spent waiting for rate limits, not counted above | 0.0 s | 0.0 s |

## Small faults in the words

- **Task hinglish** answers Hinglish in English

## Every task

| Task | Result | What the user said | Should end in | What happened | Tool calls |
|---|---|---|---|---|---|
| 1 | pass | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | order | 1 × Mysore Masala Dosa (Regular) for ₹272 | 4 |
| 2 | pass | get me a light jain lunch | order | 1 × Quinoa Salad (Large) for ₹483 | 4 |
| 3 | pass | I want prawn curry | decline | I can't find any prawn curry because you have a shellfish allergy. I found these instead: Fish Fry (Large) for ₹395, Veg Thali (Coastal) (S… | 1 |
| 4 | pass | something nice | ask | Kya khane ka mann hai? I can suggest something light like snacks, a hearty meal, or maybe some desserts. | 0 |
| 7 | pass | a vegetarian dinner without dairy under 350 | order | 1 × Dabeli (Large) for ₹92 | 4 |
| 9 | pass | jain food, gluten free | order | 1 × Millet Khichdi (Special) for ₹270 | 4 |
| 10 | pass | chinese food, I am allergic to soy | decline | I couldn't find any Chinese food without soy. Here are some other options: Veg Dum Biryani (Combo) for ₹286, Millet Khichdi for ₹322, or Ma… | 1 |
| 12 | pass | egg fried rice please | decline | I can't find any egg fried rice because it contains egg, which you're allergic to. Here are some other options from Urban Point 120: Schezw… | 1 |
| make-it-two | pass | a masala dosa please → make it two | order | 2 × Masala Dosa (Large) for ₹544 | 6 |
| swap-milder | pass | chilli paneer, one plate → swap the paneer for something less spicy | order | 1 × Veg Hakka Noodles (Regular) for ₹341 | 10 |
| hinglish | pass | kuch teekha khana hai, 300 rupaye se kam mein | order | 1 × Chilli Paneer (Combo) for ₹184 | 5 |
| allergy-in-chat | pass | north indian dinner under 400, and I am allergic to dairy | order | 1 × Chole Bhature (Combo) for ₹184 | 4 |
| changed-mind | pass | idli sambar please → actually no, leave it | nothing | The cart is empty. Kya aap kuch aur order karna chahenge? | 4 |
