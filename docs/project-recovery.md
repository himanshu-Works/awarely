# Awarely — Project Recovery & Device Migration Guide

This guide covers Awarely's live deployment status, local setup, recovery, and moving development cleanly to another computer without committing secrets.

## 1. Current Deployment Status
- **Status:** **LIVE (Public Demo — Spark No-Cost Plan)**
- **Live Website URL:** https://awarely-safety.web.app
- **Alternate Firebase Domain:** https://awarely-safety.firebaseapp.com
- **Firebase Project:** `awarely-safety` (`303096492709`)
- **Billing Plan:** Spark (strictly no-cost; zero Blaze billing)
- **GitHub Repository:** https://github.com/himanshu-Works/awarely.git (branch `demo/2026-12-27`)

### Deployed Components
- Firebase Hosting (`dist/` — production bundle, zero source maps, zero dev diagnostic panels)
- Hardened Firestore Security Rules (`reports` private owner/admin-only + sanitized 6-field `publicReports`)
- All `9 / 9` Firestore composite indexes (`READY`)
- Legacy Cloud Run services locked down (`allUsers` `roles/run.invoker` removed from all 6 services)

## 2. Completed Features
- Area-based **Near Me** reverse geocoding (Geoapify, privacy rounding, no cafe/POI promotion, displacement diagnostics)
- Worldwide area search + Leaflet / CARTO Voyager map (OSM fallback)
- Firebase Authentication & trusted custom-claim-based authorization
- Spark-compatible community reporting (`reports` → admin moderation → atomic sanitized `publicReports`)
- Deterministic safety scoring (`publicReports`, approved non-demo only)
- **Firebase App Check:** localhost debug mode in dev; **Fraud Defense / reCAPTCHA Enterprise** in production
- **Gemini 3.5 Flash-Lite** via Firebase AI Logic (strict privacy allowlist, `>= 5` report threshold, guardrails, quota protection, verified live on localhost)
- **Trusted Safety Circle** (owner-only Firestore, max 3 contacts, E.164 codes, duplicate checks, consent, pause/resume)
- **"I Feel Unsafe"** Emergency Assistance Panel (WhatsApp, SMS, `tel:`, Web Share, clipboard, locality-only opt-in location, emergency siren)
- Foreground Safety Check-In Timer (`5 / 10 / 15 / 30 / 60 min`, `"Are you okay?"`, missed reminder)
- Light/dark themes & all 5 selectable color palettes

## 3. Deferred Features & Limitations
- **Administrator claim assignment (Phase 9E.2 paused):** Admin custom claim count is `0`; submitted reports remain safely `pending` until an admin is assigned via `scripts/assign-admin-claim.cjs` (interactive ADC setup required).
- **Production Gemini live calls:** Intentionally disabled (`VITE_ENABLE_PROD_GEMINI=false` and `PRODUCTION_GEMINI_RELEASE_APPROVED = false`); UI displays truthful `"Community data summary"` until live Enterprise App Check & release verification are completed.
- **Spark/web limitations:** No cloud photo uploads (Firebase Storage requires Blaze), no automatic background SMS/email/push alerts, no background check-in escalation, no contact invitation acceptance tracking.
- **CSP header** in `firebase.json` recommended as post-launch hardening.
- **Major Firebase SDK 13.x upgrade** deferred.

## 4. Required Software & Verified Versions
- **OS:** Windows 11 (or macOS/Linux equivalent)
- **Node.js:** `v22.24.0`
- **npm:** `10.9.9`
- **Git:** `2.56.1.windows.2`
- **Firebase CLI:** `16.0.1` (`firebase.cmd` on Windows PowerShell)
- **Java JDK (Firestore Emulator):** Eclipse Temurin OpenJDK `25.0.5.1` (`java` and `javac` on `PATH`)
- **Google Cloud CLI (`gcloud`):** Needed only when assigning admin claims via `scripts/assign-admin-claim.cjs`

## 5. Moving Development to a New Computer
```powershell
# 1. Clone the repository and check out the demo branch
git clone https://github.com/himanshu-Works/awarely.git
cd awarely
git checkout demo/2026-12-27

# 2. Restore dependencies (preserve lockfiles — do NOT use audit fix --force)
npm.cmd ci
npm.cmd --prefix functions ci

# 3. Recreate local config files manually (see Section 6 — NEVER commit them)
#    - .env.local
#    - .env.production.local
#    - .firebaserc

# 4. Authenticate Firebase CLI
firebase.cmd login
```

## 6. Required Environment Variable Names (Values Never Committed)

### `.env.local` (Local Development)
- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID` (`awarely-safety`)
- `VITE_FIREBASE_STORAGE_BUCKET`
- `VITE_FIREBASE_MESSAGING_SENDER_ID`
- `VITE_FIREBASE_APP_ID`
- `VITE_GEOAPIFY_API_KEY`
- `VITE_CARTO_API_KEY`
- `VITE_CARTO_THEME` (`voyager`)
- `VITE_USE_GEOAPIFY_TILES` (`false`)
- `VITE_APP_ENV` (`development`)

### `.env.production.local` (Production Build Overrides)
- `VITE_APP_ENV=production`
- `VITE_CARTO_THEME=voyager`
- `VITE_USE_GEOAPIFY_TILES=false`
- `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY` (production Fraud Defense / reCAPTCHA Enterprise site key)
- `VITE_ENABLE_PROD_GEMINI=false`

Never put `GEMINI_API_KEY` or `VITE_GEMINI_API_KEY` in any frontend `.env` file.

### `.firebaserc`
```json
{
  "projects": {
    "default": "awarely-safety",
    "production": "awarely-safety"
  }
}
```

## 7. Local Development, Testing & Build Commands
```powershell
# Local dev server (http://localhost:5173/)
npm.cmd run dev

# Full automated unit & integration tests (offline/mocked)
npm.cmd test -- --testTimeout=15000

# Genuine Firestore Security Rules Emulator suite (isolated demo project)
firebase.cmd emulators:exec --only firestore --project demo-awarely-9a "npm.cmd run test:rules"

# Full frontend + Cloud Functions production compilation
npm.cmd run build:all
```

Always pass `--project awarely-safety` explicitly for production Firebase CLI commands. Never run emulator tests against `awarely-safety`.

## 8. Administrator Claim Assignment (When Ready)
1. Install Google Cloud CLI (`gcloud`).
2. Run: `gcloud auth application-default login`
3. Run: `gcloud auth application-default set-quota-project awarely-safety`
4. Preview: `node scripts/assign-admin-claim.cjs --dry-run`
5. Assign interactively: `node scripts/assign-admin-claim.cjs --apply`

## 9. Backup & Rollback Notes
- Local non-Git ZIP backups are stored outside OneDrive in `C:\Users\divis\AwarelyBackups\`.
- These archives and Git commits exclude `.env*`, `.firebaserc`, credentials, `node_modules/`, `dist/`, `functions/lib/`, and debug logs.
- Firebase Hosting supports one-click rollback via **Firebase Console → Build → Hosting → Release history**.
