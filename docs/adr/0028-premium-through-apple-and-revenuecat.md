# ADR 0028 — Premium is sold through Apple, read through RevenueCat

**Status**: Accepted for implementation; prices and product ids are pending Ori

**Decision date**: 2026-12-12

**Supersedes**: ADR-0019 §1 (no purchase rail). ADR-0015 rules still apply.

## Context

HealthyFlow now does one job: say it, check one list, it is in your calendar.
Ori asked to sell it as part of this release: Apple purchase through RevenueCat,
an offer shown at 80% of the free package, and metrics to see whether it works.

## Decision

1. **One product, Premium**, an auto-renewing subscription bought only through
   Apple in-app purchase, configured in RevenueCat under the entitlement `pro`.
   No external checkout or steering. Free stays: Guest 10 once, claimed account
   15 a month (ADR-0017/0018).
2. **What Premium includes**: text AI actions (every dictation) without a
   monthly limit, up to 100 a day (`SUB_TEXT_DAILY_CAP`). Photo and premium-model
   actions still draw the balance. Premium does not include Cloud sync, so it is
   stored in its own table, `premium_entitlements`, not in
   `user_credit_subscriptions` (whose `active` turns Cloud on).
3. **The server decides.** RevenueCat App User ID = HealthyFlow user-row id. The
   webhook (`POST /api/premium/revenuecat`, shared Authorization header) only
   says who changed; the server re-reads that person from RevenueCat's REST API
   and stores the expiry, so replays and out-of-order events cannot leave a wrong
   state. The app calls `POST /api/premium/refresh` right after a purchase or
   restore. A failed read is `billing_unavailable`, never free and never charged.
4. **The offer** (`src/utils/paywall.ts`): shown on iPhone after a capture once
   80% of the free package is used (12 of 15, Guest 8 of 10), once a month (once
   for a Guest), and again when actions run out. Never for Premium, an unreadable
   entitlement, or an unverified address. Restore and Terms/Privacy are always
   on the sheet; the price is Apple's localized string.
5. **Metrics**: PostHog events `capture_submitted → capture_reviewed →
   capture_added → capture_in_calendar`, and `paywall_viewed → purchase_started
   → purchase_completed` with `trigger` (`usage_80`, `exhausted`, `settings`),
   plus `purchase_cancelled`, `purchase_failed` (stage), `purchase_restored`
   and person property `premium_active`. Revenue and renewals are read in
   RevenueCat, which can also forward its events to PostHog.

## Pending (Ori)

Price, product id and trial are not decided here. Code reads whatever the current
RevenueCat offering holds. Earlier numbers in code ($9 founding / $19 regular,
$5 for 300 actions) belong to the Cloud model and are not Premium's price.
