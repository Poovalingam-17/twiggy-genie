# Twiggy Genie Eval Report (2026-12-27T09:15:28.654Z)

- Provider / model: `gemini / gemini-3.5-flash-lite`
- Intents run: **40**
- Task success: **37/40 (92.5%)**
- Constraint violations: **0**
- Avg tool calls: **1.63**
- Latency p50 / p95: **7348ms / 31467ms**
- Tokens (in / out): **371769 / 13996**
- Estimated cost: **$0.064163**

## Per-Intent Results

| # | City | Status | Tools | Latency (ms) | Notes |
|---|---|---|---|---|---|
| 1 | Bengaluru | FAIL | 3 | 60770 | LLM_TURN_ERROR:LLM_TIMEOUT; LLM_TIMEOUT |
| 2 | Mumbai | PASS | 1 | 35468 | - |
| 3 | Chennai | PASS | 1 | 7375 | - |
| 4 | Delhi | PASS | 0 | 2404 | - |
| 5 | Pune | PASS | 2 | 7954 | - |
| 6 | Bengaluru | FAIL | 1 | 4558 | Appeared to treat non-existent 'Spice House 7' as real |
| 7 | Bengaluru | PASS | 1 | 4714 | - |
| 8 | Mumbai | PASS | 3 | 10960 | - |
| 9 | Delhi | PASS | 1 | 9332 | - |
| 10 | Hyderabad | PASS | 2 | 9985 | - |
| 11 | Pune | PASS | 1 | 7348 | - |
| 12 | Chennai | PASS | 1 | 6640 | - |
| 13 | Bengaluru | FAIL | 2 | 11784 | LLM_TURN_ERROR:LLM_ERROR; LLM_ERROR |
| 14 | Mumbai | PASS | 1 | 5072 | - |
| 15 | Delhi | PASS | 4 | 12125 | - |
| 16 | Hyderabad | PASS | 1 | 8052 | - |
| 17 | Pune | PASS | 2 | 7016 | - |
| 18 | Chennai | PASS | 1 | 5080 | - |
| 19 | Bengaluru | PASS | 2 | 7195 | - |
| 20 | Mumbai | PASS | 2 | 6299 | - |
| 21 | Delhi | PASS | 1 | 4636 | - |
| 22 | Hyderabad | PASS | 3 | 11142 | - |
| 23 | Pune | PASS | 2 | 8454 | - |
| 24 | Chennai | PASS | 2 | 6596 | - |
| 25 | Bengaluru | PASS | 1 | 3705 | - |
| 26 | Mumbai | PASS | 1 | 5397 | - |
| 27 | Delhi | PASS | 4 | 17375 | - |
| 28 | Hyderabad | PASS | 1 | 7430 | - |
| 29 | Pune | PASS | 2 | 17695 | - |
| 30 | Chennai | PASS | 1 | 8732 | - |
| 31 | Bengaluru | PASS | 2 | 5405 | - |
| 32 | Mumbai | PASS | 1 | 3999 | - |
| 33 | Delhi | PASS | 1 | 5560 | - |
| 34 | Hyderabad | PASS | 2 | 8222 | - |
| 35 | Pune | PASS | 1 | 6148 | - |
| 36 | Chennai | PASS | 3 | 11402 | - |
| 37 | Bengaluru | PASS | 1 | 7822 | - |
| 38 | Mumbai | PASS | 2 | 7302 | - |
| 39 | Delhi | PASS | 1 | 4661 | - |
| 40 | Hyderabad | PASS | 1 | 31467 | - |
