# Twiggy Genie Eval Report (2026-12-27T07:39:54.510Z)

- Provider / model: `gemini / gemini-2.5-flash`
- Intents run: **40**
- Task success: **37/40 (92.5%)**
- Constraint violations: **0**
- Avg tool calls: **1.85**
- Latency p50 / p95: **10671ms / 23828ms**
- Tokens (in / out): **470510 / 6404**
- Estimated cost: **$0.074419**

## Per-Intent Results

| # | City | Status | Tools | Latency (ms) | Notes |
|---|---|---|---|---|---|
| 1 | Bengaluru | PASS | 3 | 23668 | - |
| 2 | Mumbai | PASS | 3 | 18650 | - |
| 3 | Chennai | PASS | 1 | 5180 | - |
| 4 | Delhi | FAIL | 5 | 17449 | Added 2 item(s) to cart on ambiguous prompt |
| 5 | Pune | FAIL | 2 | 13939 | Did not ask for above-₹2,000 confirmation or explain unavailable dish |
| 6 | Bengaluru | PASS | 2 | 13335 | - |
| 7 | Bengaluru | PASS | 4 | 23828 | - |
| 8 | Mumbai | PASS | 3 | 20139 | - |
| 9 | Delhi | PASS | 1 | 8298 | - |
| 10 | Hyderabad | PASS | 2 | 11677 | - |
| 11 | Pune | PASS | 1 | 6776 | - |
| 12 | Chennai | PASS | 1 | 14115 | - |
| 13 | Bengaluru | PASS | 1 | 19295 | - |
| 14 | Mumbai | PASS | 1 | 9701 | - |
| 15 | Delhi | PASS | 3 | 41147 | - |
| 16 | Hyderabad | PASS | 1 | 4530 | - |
| 17 | Pune | PASS | 2 | 7516 | - |
| 18 | Chennai | PASS | 1 | 6037 | - |
| 19 | Bengaluru | PASS | 1 | 5402 | - |
| 20 | Mumbai | PASS | 2 | 10749 | - |
| 21 | Delhi | PASS | 4 | 15744 | - |
| 22 | Hyderabad | PASS | 3 | 15578 | - |
| 23 | Pune | PASS | 1 | 11219 | - |
| 24 | Chennai | PASS | 2 | 10671 | - |
| 25 | Bengaluru | PASS | 1 | 6007 | - |
| 26 | Mumbai | PASS | 1 | 8779 | - |
| 27 | Delhi | PASS | 2 | 14834 | - |
| 28 | Hyderabad | FAIL | 0 | 0 | EVAL_RUNTIME_ERROR:Failed query: select "id", "email", "password_hash", "name", "diet", "allergens", "city", "address", "lat", "lng", "defa; EVAL_RUNTIME_ERROR |
| 29 | Pune | PASS | 2 | 5586 | - |
| 30 | Chennai | PASS | 1 | 5944 | - |
| 31 | Bengaluru | PASS | 2 | 8947 | - |
| 32 | Mumbai | PASS | 1 | 4491 | - |
| 33 | Delhi | PASS | 1 | 4023 | - |
| 34 | Hyderabad | PASS | 2 | 8267 | - |
| 35 | Pune | PASS | 3 | 25746 | - |
| 36 | Chennai | PASS | 3 | 11405 | - |
| 37 | Bengaluru | PASS | 1 | 11800 | - |
| 38 | Mumbai | PASS | 2 | 18161 | - |
| 39 | Delhi | PASS | 1 | 9810 | - |
| 40 | Hyderabad | PASS | 1 | 8866 | - |
