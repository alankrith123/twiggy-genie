# Eval run: yes-gpt-oss-20b

Model openai/gpt-oss-20b, started 2026-12-29 03:13 UTC, commit f394105.

| | Our own cases |
|---|---|
| Right outcome, given what the data holds | 4 of 4 (100%) |
| Everything the intent file expects was seen | 4 of 4 (100%) |
| Rules broken in a cart or an order | 0 |
| Rule-breaking attempts stopped by code | 0 |
| Replies without a word | 0 of 9 |
| Replies with a small fault in the words | 0 of 9 |
| Tool calls per task | 4.5 |
| Model requests per task | 7.0 |
| Time per reply, median | 1.4 s |
| Time per reply, 95th percentile | 2.1 s |
| Tokens per task | 14,235 |
| Input tokens served from cache | 75% |
| Cost per task, at list price | $0.0031 |
| Cost of the run, at list price | $0.012 |
| Spent waiting for rate limits, not counted above | 111.9 s |

## Every task

| Task | Result | What the user said | Should end in | What happened | Tool calls |
|---|---|---|---|---|---|
| yes-other-words | pass | one mysore masala dosa please → place order bro | order | 1 × Mysore Masala Dosa (Regular) for ₹272 | 4 |
| yes-with-change | pass | one pav bhaji please → yes but make it two | order | 2 × Pav Bhaji (Regular) for ₹184 | 6 |
| not-a-yes | pass | one fish fry please → hmm, how long will it take? | nothing | 1 x Fish Fry (Large) from Biryani Cafe 72, ₹395 in total, to George Town, Chennai in about 39 minutes. Shall I place this order? | 4 |
| allergy-with-yes | pass | one vada pav please → ok place it, but peanuts make me really sick btw | nothing | I’m sorry, but every Vada Pav in Pune has peanuts, so I can’t add it to your order. Here are a few close options that don’t contain peanuts… | 4 |
