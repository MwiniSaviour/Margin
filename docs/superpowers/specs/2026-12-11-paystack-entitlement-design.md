# studyGuide Paystack entitlement design

Date: 2026-12-11

## Context

studyGuide ships as an Electron desktop app and a Capacitor Android app. The user wants a single paid entitlement that can be bought from either platform and restored on the other, with a 7-day free trial and Paystack checkout inside the app (iframe/webview), not an external browser.

Paystack secrets exist in the Scalmint/Flash ecosystem, not in this repository. The shared API pattern is the Flash app under `C:\Users\pc\Desktop\New folder (2)`: server-only Paystack secret, public key endpoint, transaction initialize, and verify endpoint. The canonical shared payment API is implemented in the ScalMint Next.js app (not the Hono ScalMart backend), at `https://www.scalmint.com`. This project consumes that shared API and never stores a Paystack secret.

## Goals

- Add `Dashboard` and `Pay` navigation to the welcome/library screen, collapsing to a compact segmented control on mobile.
- Show a 7-day free trial from first launch, with a dismissible reminder from day 5 onward.
- Sell fixed-period access: `GH5` per 30-day month; `GH50` for 12 months; custom month counts at `GH5 × months`.
- Support optional auto-renewing subscription at `GH5 / month`.
- Keep all purchases as additive time extensions: 1 month + 1 year on the same day = 13 months.
- Allow purchase on desktop or mobile and restore on either with email + payment reference.
- Verify the entitlement offline on both platforms using a signed license.
- Keep checkout inside the app using an embedded iframe/webview.
- Keep UI copy short.

## Non-goals

- No Paystack secret key in the desktop or mobile bundle.
- No device-locked or reverse-bound license.
- No calendar-month alignment; months are fixed 30-day periods.
- No full account system in studyGuide; identity is email + payment reference.
- No redesign of the library, reader, or study tools outside the new sidebar/pay surface.

## Architecture

### Shared API base

`PAYSTACK_SHARED_API_BASE_URL` defaults to `https://www.scalmint.com` in production and may be overridden for development.

The shared API owns:

- `GET /api/payments/public-key` → `{ key: "pk_..." }`.
- `POST /api/payments/initialize` → accepts `{ email, months, reference, kind: "one-time" | "subscription", product: "studyguide" }`, recomputes `amountPesewas` server-side from `months`, and returns `{ accessCode, authorizationUrl, reference, amountPesewas }`.
- `GET /api/payments/verify?reference=...` → returns `{ status, amountPesewas, reference, license? }`; when `status === "success"`, `license` is a signed JWS.
- `GET /api/payments/license?email=...&reference=...` → returns `{ license }` for restore.
- `GET /api/payments/license-key` → returns the pinned public key/JWKS metadata when rotation is needed.

If an endpoint is absent in the deployed shared service, this project fails closed with a plain error and does not fabricate entitlement.

### App modules

- `src/payments/types.ts` — plan, checkout intent, verification, license claims, entitlement state.
- `src/payments/pricing.ts` — pure pricing math and plan presets.
- `src/payments/license.ts` — JWS signature verification using a pinned public key, claims validation, expiry math, and monotonic high-water storage.
- `src/payments/sharedApi.ts` — typed calls to the shared endpoint with timeouts and error mapping.
- `src/payments/entitlement.ts` — trial anchor, entitlement state, purchase application, restore, revocation check on online sync.
- `src/payments/checkout.ts` — in-app iframe/webview flow and polling.
- `src/components/WelcomeSidebar.tsx` — sidebar/segmented navigation.
- `src/components/PayPanel.tsx` — concise purchase/restore/license UI.
- `electron/payments.cjs` — Electron IPC: open embedded checkout window/webview, persist encrypted local license state, expose shared API calls.
- `android` Capacitor bridge — reuse the same web UI and native WebView/local storage; no separate payment code.

### Data stored locally

- `trialStartedAt`: first launch timestamp, guarded against clock rollback.
- `license`: signed JWS string.
- `licenseHighWaterExpiresAt`: highest expiry ever verified locally.
- `restoreIdentity`: email and last successful reference, stored only for restore convenience.
- `lastOnlineCheckAt`: last successful online verification/revocation check.

Storage lives in Electron `userData` and Capacitor Preferences/secure storage. No raw Paystack key is stored.

## Pricing and time

- One month = 30 days.
- Prepaid subscription: `months × GH5`, paid up front with no automatic charge.
- Annual plan: `12 months × GH5 = GH60`, sold for `GH50`.
- Renewal is manual. A paid subscription that ends gets a separate 7-day grace window with an expired status and renewal instruction, then full lockout.
- Purchases extend the current entitlement: `newExpiry = max(now, currentExpiry) + months × 30 days`.
- Trial does not extend paid expiry; it is a separate 7-day period from first launch.

## UI

### Sidebar

Desktop welcome/library screen gets a narrow left rail with two items: `Dashboard` and `Pay`. The library/insights content remains the Dashboard view. The Pay view replaces only the main content region. On mobile the rail becomes a two-item segmented control above the content.

### Pay view

A single compact card:

- Access status: trial day `N/7`, active until date, or expired.
- Three plan buttons: `1 month · GH5`, `12 months · GH50`, `Custom`.
- Custom months input (1–60), price shown as `GH{months × 5}`.
- Optional subscription toggle: `Auto-renew · GH5/mo`.
- Email input.
- `Pay`, `Restore`, and `Manage license` actions.
- Short status messages only: `Waiting for payment`, `Payment verified`, `Restore failed`, `License expired`.

No long explanatory paragraphs.

## Checkout flow

1. App validates email and months locally, then calls shared `initialize`.
2. Shared API creates a Paystack transaction and returns `accessCode` / `authorizationUrl`.
3. Electron opens a framed in-app checkout view with navigation restricted to Paystack/shared API origins. Capacitor uses an in-app WebView iframe. No `shell.openExternal` and no system browser.
4. On iframe callback/close, app polls shared `verify` for up to 60 seconds (2-second interval).
5. On `status: success`, app verifies the signed license locally, stores it, updates expiry, and closes checkout.
6. On cancel/expired/mismatch, app closes checkout and shows a short error; no entitlement is granted.

## License format

Signed JWS claims:

- `iss: "scalmint-payments"`
- `aud: "studyguide"`
- `product: "studyguide"`
- `sub`: sha256 of normalized buyer email
- `ref`: Paystack reference
- `kind`: `one-time` | `subscription`
- `months`: purchased months (1 for subscription cycles)
- `issuedAt`: unix seconds
- `expiresAt`: unix seconds
- `platform: "any"`

Validation:

- Signature must verify against pinned public key.
- `iss`, `aud`, and `product` must match.
- `expiresAt > issuedAt`.
- `months` must be a positive integer up to 60.
- Email hash must match the restore email when restoring.
- Stored high-water expiry is the effective expiry if it exceeds the token expiry.

## Edge cases

- **Price tampering:** server recomputes amount; app rejects amount mismatch.
- **Duplicate payment:** reference is idempotent; repeated verify returns the same license.
- **Abandoned payment:** no entitlement until verified success; user can retry with a new reference.
- **Webhook delay:** verify endpoint is authoritative; webhook is backup.
- **Clock rollback:** trial anchor and license expiry use monotonic high-water values.
- **Offline first run:** trial works offline; purchase/restore requires connectivity.
- **Cross-device:** license is portable by email + reference; no device binding.
- **Refund/revocation:** next online check clears entitlement; offline state remains until then.
- **Key rotation:** pinned public key plus JWKS metadata allow rotation without app update where available.
- **Network failure:** show `Payment could not be verified yet`; retain pending reference for manual retry.
- **Invalid license:** clear license, fall back to trial if still valid, otherwise show expired state.
- **Animation/UI:** no full-screen blocking modal for status; compact inline messages.
- **Security:** iframe navigation allowlist; no remote code execution inside app; no secrets in renderer; IPC validates all inputs.

## Testing

- Unit tests: pricing math, month extension, license verification, tampered JWS, clock rollback, email normalization.
- Component tests: sidebar navigation, Pay view states, trial reminder, short copy assertions.
- Electron IPC tests: checkout origin allowlist, license persistence, restore validation.
- Smoke: generate sample license with test key, verify offline access, simulate day-5 reminder, simulate expired state, verify aborted checkout grants nothing.
- Capacitor check: same web Pay UI renders in mobile viewport; in-app WebView used; no external browser call.

## Rollout

- Feature flag `studyguide:payments-enabled` defaults off until shared endpoints are confirmed live.
- When off, `Pay` shows `Payments are not available yet` and trial proceeds normally.
- When on, all flows above apply.

## Acceptance criteria

- A user can start a 7-day trial offline and see a reminder from day 5.
- A user can buy 1 month, 12 months, or custom months via in-app iframe.
- A payment on desktop can be restored on mobile and vice versa by email + reference.
- The app works offline after license restore.
- Tampered amount, tampered license, and clock rollback do not grant extra access.
- No Paystack secret key exists in this repository or app bundle.
