# How the Mockhttpkit Pro license check works

This document explains how mockhttpkit decides whether Pro features are unlocked. Everything described
here is in [src/license.ts](src/license.ts), which is self-contained. There is no backend of our own:
the only server involved is Gumroad's public license API.

## Overview

```
mockhttpkit start --persist --license KEY
        │
        ▼
 Pro flag used or key given? ──no──► free tier (no network call at all)
        │ yes
        ▼
 GUMROAD_PRODUCT_ID still the placeholder? ──yes──► Pro ✘ (no network call; see "Checklist")
        │ no
        ▼
 ~/.mockhttpkit/license.json has a success for sha256(KEY) less than 24h old? ──yes──► Pro ✔ (source: cache)
        │ no
        ▼
 POST https://api.gumroad.com/v2/licenses/verify
        │
        ├─ 200, success:true, not refunded or disputed ──► Pro ✔ (source: network), cache refreshed
        ├─ JSON 4xx / success:false / refunded ─────────► Pro ✘, cached entry deleted
        └─ network error / timeout (8s, body included) /
           5xx / 429 / non-JSON answer ────────────────► last success less than 7 days old?
                                                           ├─ yes ► Pro ✔ (source: offline-grace)
                                                           └─ no  ► Pro ✘ ("connect to the internet")
```

If a Pro flag is used and the license isn't valid, `mockhttpkit start` exits with code **2** and explains
why. It does not fall back to the free tier, because running without the requested persistence would
look like data loss.

## Where the key comes from

1. The `--license <key>` flag.
2. Otherwise, the `MOCKHTTPKIT_LICENSE` environment variable.

Leading and trailing whitespace is removed.

## The Gumroad request

```http
POST https://api.gumroad.com/v2/licenses/verify
Content-Type: application/x-www-form-urlencoded

product_id=<GUMROAD_PRODUCT_ID>&license_key=<key>&increment_uses_count=false
```

- `product_id` is required by Gumroad for products created after January 2023. Set it in
  `GUMROAD_PRODUCT_ID` at the top of `src/license.ts`. You can find it on the Gumroad product's
  edit page, in the license key section.
  - For an older product that only has a permalink, change the body parameter to
    `product_permalink`.
- `increment_uses_count=false` means that checking a key doesn't count as a new activation. If you
  later want to cap activations per key, set it to `true` on first activation only, and compare the
  `uses` field in the response against your limit.

### How the response is interpreted

| Response                                                        | Result          |
| --------------------------------------------------------------- | --------------- |
| `success: true`, purchase clean                                 | valid           |
| `success: true`, `purchase.refunded`                            | invalid         |
| `success: true`, `purchase.chargebacked` or `purchase.disputed` | invalid         |
| `success: true`, any `subscription_*_at` set                    | invalid (only relevant if you ever sell Pro as a subscription) |
| HTTP 404, `success: false` ("That license does not exist…")     | invalid         |
| HTTP 5xx or 429, network error, timeout                         | *unknown*, so offline grace applies |
| Any status whose body isn't JSON (e.g. a proxy's or captive portal's HTML 4xx page) | *unknown*, so offline grace applies |

Only a JSON answer from Gumroad counts as a definite "no". A non-JSON response, even with a 4xx
status, almost always comes from something between you and Gumroad (a corporate proxy, a hotel
Wi-Fi login page), so it says nothing about the key. It is reported as "Gumroad could not be reached
or returned an unexpected response — check your connection/proxy".

The 8-second timeout covers the whole exchange, including reading the response body, so a
connection that stalls halfway can't hang `mockhttpkit start`.

## Caching and offline grace

The cache file is `~/.mockhttpkit/license.json`:

```json
{ "keyHash": "3f1c…(sha256 of the key)", "verifiedAt": 1727190000000, "email": "buyer@example.com" }
```

- **The raw key is never written to disk.** Only its SHA-256 hash is stored. A cache entry only
  counts when its hash matches the key currently being used.
- **Fresh window: 24 hours.** Within 24 hours of a successful check, mockhttpkit doesn't contact Gumroad
  at all. Restarts are instant and work offline.
- **Offline grace: 7 days.** When Gumroad can't be reached, a success from the last 7 days still
  unlocks Pro. This covers flights, VPN problems, and Gumroad outages without leaving a refunded key
  working forever.
- **Revocation.** When Gumroad gives a definite "no" (refund, unknown key), the cache entry is
  deleted, so offline grace can't be used to keep a revoked key working.
- If the cache can't be written or cleared (for example, a read-only home directory), mockhttpkit still
  works; it just checks with Gumroad on every run. A definite "no" from Gumroad is always reported as
  invalid, even if deleting the cache entry fails.
- `mockhttpkit license --forget` deletes the cache file.

All of these durations can be changed through `VerifyOptions` (`cacheTtlMs`, `offlineGraceMs`,
`timeoutMs`). Tests use these options together with an injected `fetchImpl`, `now`, and an in-memory
cache.

## When the network is used

Only when a Pro flag is passed or a license key is provided. Free-tier runs without a key never
make a network request.

Setting `MOCKHTTPKIT_LICENSE` (for example in your shell profile) counts as providing a key: every
`mockhttpkit start` then verifies it, even without Pro flags. Because successes are cached for 24 hours,
that is at most one Gumroad request per day. If the key isn't valid and no Pro flag is used, mockhttpkit
still starts on the free tier and the banner says why: `Free tier (license not active: <reason>)`.

## Threat model

This is a client-side check in an open JavaScript package, so anyone determined can patch
`verifyLicense` to return `true`. The check is not meant to stop that. It's meant to:

- make paying the easiest path for honest users,
- stop casual key sharing (keys can be revoked by refunding, and a revoked key stops working within
  24 hours when online, or 7 days when offline),
- keep the free tier fully free: no accounts, no telemetry, and no network calls.

For stronger guarantees you would need a server that issues signed, short-lived tokens. That goes
against the brand's "no backend, no running costs" principle, so it was deliberately left out.

## Checklist before publishing

1. Create the Pro product on Gumroad and enable **Generate a unique license key per sale**.
2. Copy its product ID into `GUMROAD_PRODUCT_ID` in `src/license.ts`.
3. Buy a test copy, or use Gumroad's test purchase, and run `npx mockhttpkit license <key>`.
4. `npm publish` runs `prepublishOnly`: first `npm run check-release`
   ([scripts/check-release.mjs](scripts/check-release.mjs)), which fails while `GUMROAD_PRODUCT_ID`
   still starts with `REPLACE_WITH`, then typecheck, tests, and build.

Until step 2 is done, `verifyLicense` refuses every key without contacting Gumroad, with the reason
"This build of mockhttpkit has no Gumroad product configured".
