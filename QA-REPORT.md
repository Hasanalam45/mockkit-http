# mockhttpkit QA report

**Date:** 2026-09-24 · **Version:** 1.0.0 · **Result:** ✅ all 30 confirmed defects and 4 robustness issues fixed; 149/149 automated tests pass

## 1. Scope and method

| Method | What was covered |
| --- | --- |
| Code review | Every file in `src/`, README, LICENSE-CHECK.md |
| Adversarial probing | The built `dist/` CLI driven with curl; 200-sample generation checks across ~60 Zod constructs; persistence, seed, license and CLI edge cases |
| Independent verification | Clean rebuild and a full test run. End-to-end Pro run of the real `mockhttpkit` binary with Gumroad stubbed and an isolated home directory: auth, IPv4+IPv6, seed, persist, restart, id high-water mark, bigint precision, license cache, invalid-key exit code |

## 2. Automated test suite (149 tests)

| File | Tests | Covers |
| --- | --- | --- |
| `tests/schema.test.ts` | 30 | Resource naming (incl. irregular plurals), schema file loading, wrapped exports, id detection, readable syntax errors, faker heuristics |
| `tests/generation.test.ts` | 49 | Number bounds (negative, exclusive, multipleOf); array/set/map/record lengths and keys; string formats; date bounds; recursive schemas; constrained ids; the safety-net retries; a "broad" schema with 0 invalid records |
| `tests/routes.test.ts` | 17 | All 6 routes per resource, filters, pagination, validation errors, 404/400, delay, auth, seed, persistence across restarts |
| `tests/api.test.ts` | 16 | JSON revival (dates, bigint, Set/Map, unions, tuples), transforms, `.strict()`, id validation, body shape, high-water ids, filter edge cases, auth ordering, seed warnings |
| `tests/server.test.ts` | 7 | Dual-stack binding, prompt shutdown with keep-alive sockets, flush on close, no listener leaks, corrupt/unknown/invalid data file handling, write failures |
| `tests/license.test.ts` | 20 | Gumroad request, cache, offline grace, refunds, 5xx, timeouts including stalled bodies, cache I/O failures, placeholder guard, release script |
| `tests/cli-options.test.ts` | 10 | Strict integer flags, port range, `--count` cap |

## 3. Defects found and fixed

| # | Severity | Defect | Fix |
| --- | --- | --- | --- |
| M-1 | 🟠 High | The default host listened only on IPv6 `::1`, so `127.0.0.1` was refused (broke proxies, Docker, some frontends) | `localhost` binds both 127.0.0.1 and ::1 on the same port; shutdown closes keep-alive sockets |
| M-2 | 🟠 High | Any `.negative()` / `max < 0` number crashed startup | Bound defaults fixed; min ≤ max always |
| M-3 | 🟠 High | Dates inside unions/records/tuples were never revived, so POSTs failed and persisted data regenerated on every restart | A general `reviveValue` walks every container type |
| M-4 | 🟠 High | `z.bigint()`: POST was impossible and `--persist` lost data on restart | BigInt revived from strings/integers; verified precision above 2^53 |
| M-5 | 🟠 High | A corrupt `--persist` file was silently overwritten | Moved aside to `.corrupt-<timestamp>` first |
| M-6 | 🟡 Medium | Persisted data for removed or changed resources was permanently erased | Unknown keys kept untouched; a `.bak-<timestamp>` backup is made before regenerating invalid resources |
| M-7 | 🟡 Medium | Type-changing `.transform()` broke PATCH and reloads | The stored record is the output only if it re-validates, otherwise the validated input |
| M-8 | 🟡 Medium | `.strict()` schemas without `id` rejected every write | Validated without the injected id |
| M-9 | 🟡 Medium | Exports wrapped in `.refine()`/`.transform()` were silently ignored | Served; the inner shape is used for generation, the outer schema for validation |
| M-10 | 🟡 Medium | cuid/enum ids failed their own schema | Ids are generated from the id schema (unique and valid) |
| M-11 | 🟡 Medium | Array length checks ignored (200/200 failures) | Honoured for Zod 3 and 4 |
| M-12 | 🟡 Medium | multipleOf, record key enums, Set/Map, date bounds, startsWith/endsWith/includes, base64, cidr, email+max produced invalid values | Each handled; a retry safety net warns once per field that can't be satisfied |
| M-13 | 🟡 Medium | `?createdAt=` filters never matched Dates | ISO comparison |
| M-14 | 🟡 Medium | The license timeout didn't cover a stalled response body, so the CLI could hang | The timeout covers the whole exchange |
| M-15 | 🟢 Low-med | A cache-delete failure let a refunded key keep offline grace | Cache I/O can no longer change the outcome |
| M-16–M-21 | 🟢 Low | Loose id parsing (`0x1`); `_limit=abc` returned `[]`; repeated filters ignored; 409 before validation and odd id types accepted; array PATCH bodies accepted; deleted max id reused | Each fixed; ids use a persisted high-water mark |
| M-22–M-25 | 🟢 Low | Invalid key without Pro flags failed silently; `--auth "Bearer x"` couldn't be satisfied; body parsed before auth (400 instead of 401); `-p ""` / `0x10` accepted | Each fixed |
| M-26–M-28 | 🟢 Low | Silent seed duplicates; naive plurals (`/persons`, `/status`); garbled syntax-error message | Warnings added; irregular plurals (`/people`, `/statuses`); clean error with file:line |
| M-29 | 📄 Docs | Unquoted curl URL, invalid README POST example, over-claimed constraint support, license doc gaps | README and LICENSE-CHECK.md corrected; examples verified against the real CLI |
| M-30 | 🚧 Release | The placeholder Gumroad product ID could ship | Runtime refuses to call Gumroad with the placeholder; `prepublishOnly` runs `scripts/check-release.mjs` |
| P1–P4 | Robustness | Data loss on SIGHUP / double Ctrl+C / console close; background write errors crashed the server; unbounded `--count`; recursion depth limit gave invalid output | Signal handling with a synchronous flush; Windows lock retries plus a warning instead of a crash; `--count` ≤ 100000; depth limit respects optional/nullable |

## 4. Not verified

- **OS signals:** a real OS-delivered Ctrl+C / SIGHUP / console close can't be sent to a child process on Windows. The handlers were exercised via `process.emit` and in tests. The end-to-end run also showed data surviving a force-kill.
- **Real Gumroad:** a real purchase against Gumroad can only be tested once `GUMROAD_PRODUCT_ID` is set.

## 5. Known limitations (documented)

- `.regex()` and arbitrary `.refine()` rules can't be reversed into matching values. mockhttpkit retries, then warns naming the field; use `--seed` for exact data.
- Zod 4 support is best-effort (0 invalid records out of 30 in a spot check).
- Filtering is exact-match only; no sorting or full-text search yet (see roadmap).

## 6. Assessment: implementation and plan

**Architecture: sound.**
- Schema loading, generation, validation, store, persistence, HTTP and licensing are separate modules.
- Every one of the 30 defects was fixed locally with a regression test, with no redesign needed.
- Reading Zod's internals instead of using `instanceof` has proven the right call: it works with the user's own Zod copy, and with Zod 4.

**Plan: validated.**
- The free tier is complete enough to be genuinely useful.
- The Pro features (persistence, auth simulation, seed data) are the ones teams need once a mock becomes part of daily work, which is where people are willing to pay.
- No backend or running costs.

## 7. Recommended features (roadmap)

| Priority | Feature | Tier | Why |
| --- | --- | --- | --- |
| 1 | **Watch mode:** reload schemas when the file changes, keeping data | Free | The biggest day-to-day convenience; people expect it from a dev tool |
| 2 | **Sorting and search:** `_sort=createdAt&_order=desc`, `q=` full-text | Free | Matches json-server expectations and removes a reason to switch tools |
| 3 | **Relations:** detect `authorId` → `GET /users/:id/blog-posts`, `?_expand=author`, `?_embed=posts` | Pro | Realistic data graphs are the top request for mock servers |
| 4 | **OpenAPI export and Swagger UI** at `/__docs`, generated from the Zod schemas | Pro | Mock and API docs in one step; very shareable |
| 5 | **Chaos simulation:** `--fail-rate 0.1`, per-route latency, 429 rate limits, random 500s | Pro | Tests frontend error handling; builds on the existing auth simulation |
| 6 | **Admin endpoints:** `POST /__reset`, `/__snapshot`, `/__restore` for test suites | Pro | Makes mockhttpkit a solid backend for end-to-end tests (Playwright/Cypress) |
| 7 | **Faker hints** via `.describe('faker:company.name')` | Free | Lets users fix any field the heuristics guess wrong |
| 8 | **Deterministic data:** `--random-seed 42` for stable screenshots and tests | Free | Cheap to add (faker already supports seeding) |
| 9 | **Typed client generation** (`mockhttpkit client > api.ts`) | Pro | Closes the loop from schema to mock to client |
| 10 | **GraphQL endpoint** from the same schemas | Pro / separate product | A possible next product for the brand |
