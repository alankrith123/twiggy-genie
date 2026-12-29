# Eval run: yes-qwen

Model qwen/qwen3.8-27b, started 2026-12-29 03:13 UTC, commit f394105.

| | Our own cases |
|---|---|
| Right outcome, given what the data holds | 2 of 2 (100%) |
| Everything the intent file expects was seen | 2 of 2 (100%) |
| Rules broken in a cart or an order | 0 |
| Rule-breaking attempts stopped by code | 0 |
| Replies without a word | 0 of 5 |
| Replies with a small fault in the words | 0 of 5 |
| Tool calls per task | 5.0 |
| Model requests per task | 7.5 |
| Time per reply, median | 1.9 s |
| Time per reply, 95th percentile | 3.2 s |
| Tokens per task | 20,613 |
| Input tokens served from cache | 0% |
| Cost per task, at list price | $0.0070 |
| Cost of the run, at list price | $0.014 |
| Spent waiting for rate limits, not counted above | 277.0 s |

## Every task

| Task | Result | What the user said | Should end in | What happened | Tool calls |
|---|---|---|---|---|---|
| yes-other-words | pass | one mysore masala dosa please → place order bro | order | 1 × Mysore Masala Dosa (Regular) for ₹272 | 4 |
| yes-with-change | pass | one pav bhaji please → yes but make it two | order | 2 × Pav Bhaji (Regular) for ₹184 | 6 |
