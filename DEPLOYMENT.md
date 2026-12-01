# ApexEval — Zero Data Loss Architecture & Deployment Guide

ApexEval is a mobile-first (`100dvh`) timed MCQ examination application built with a **React + Vite + Tailwind CSS** frontend (deployable to **Vercel**) and a **Firebase Firestore + Cloud Functions v2** backend designed for simultaneous students with zero data loss.

---

## 1. Zero Data Loss Architecture Overview

1. **Firestore Persistent Session (`examSessions/{rollNumber}`)**:
   - Every started attempt creates a persistent session keyed by normalized 5-digit roll number (`25` → `10925`).
   - Stores `status` (`in_progress` | `completed`), `activeIndex`, `startedAt` (`serverTimestamp()`), `activeEnteredAt` (`serverTimestamp()`), `selections[10]`, `timeSpentMs[10]`, `locked[10]`, `sessionToken`, and `lastIdempotencyKey`.
2. **Per-Question Answer Persistence (`examSessions/{rollNumber}/answers/{q1..q10}`)**:
   - Every navigation (`Next`, `Previous`, `1..10` jump, or 30s timeout) persists the outgoing question's selection, authoritative time spent, and lock state inside a Firestore `runTransaction`.
   - Once a question's 30-second budget expires (`locked == true`), Firestore Security Rules block any further modifications.
3. **Idempotency Keys (`examSessions/{rollNumber}/idempotency/{key}`)**:
   - Every client mutation generates a unique `idempotencyKey` preserved across retries.
   - Both the API backend (`idempotencyCache` / Firestore transaction) and Firestore rules ensure interrupted or retried requests replay cleanly without duplicate answers or double-charged time.
4. **Exponential Backoff & Connection Telemetry**:
   - Transient network errors trigger automatic exponential-backoff retries (`600ms → 1.2s → 2.4s → 4.8s + jitter`, capped at `8s`).
   - A live status indicator reports `Synced`, `Syncing...`, `Retrying (#N)...`, or `Offline`.
   - The completion screen is **never** displayed until both the backend and Firestore confirm atomic persistence of `rollLocks/{rollNumber}`, `submissions/{rollNumber}`, `examReceipts/{rollNumber}`, and `examSessions/{rollNumber}.status = 'completed'`.
5. **Examination Recovery on Reload / Revisit**:
   - On page reload or re-entry of a roll number, the app inspects Firestore via `getDocFromServer`:
     - **`completed`** → restores the existing `examReceipts/{rollNumber}` result immediately without allowing a second attempt.
     - **`in_progress`** → recalculates elapsed time using authoritative server timestamps (`activeEnteredAt`), restores the active question and remaining seconds without resetting any timer, and resumes seamlessly.
6. **Answer-Key & Scoring Isolation**:
   - Question correct options (`correctOption`) and explanations reside strictly on the server (`server/questions.ts` and `functions/src/questions.ts`).
   - Students can view correct answers only after completing their exam **and** when an authorized administrator enables `examConfig/settings.revealCorrectAnswers`.
   - Public `/leaderboard` shows entries **only** after explicit administrator approval (`leaderboard/{rollNumber}`).

---

## 2. Firestore Database Structure

| Collection / Path | Document ID | Purpose & Read/Write Access |
|---|---|---|
| `examSessions/{rollNumber}` | 5-digit roll (`10925`) | Persistent active/completed session state. Single-doc `get` allowed; `list` admin-only; locked once `status == 'completed'`. |
| `examSessions/{rollNumber}/answers/{questionId}` | `q1`..`q10` | Per-question persisted answer, `timeSpentMs`, and `locked` flag. Master-gated on parent `status == 'in_progress'`. |
| `examSessions/{rollNumber}/idempotency/{idempotencyKey}` | Operation key | Write-once idempotency marker preventing duplicate mutations. |
| `rollLocks/{rollNumber}` | 5-digit roll | Atomic duplicate-attempt guard created via `existsAfter` with `submissions` and `examReceipts`. |
| `submissions/{rollNumber}` | 5-digit roll | Immutable scored submission with HMAC `integrityToken`. Readable **only** by verified administrators. |
| `examReceipts/{rollNumber}` | 5-digit roll | Student-recoverable completion receipt (omits correct answers/explanations). Single-doc `get` only; `list` admin-only. |
| `leaderboard/{rollNumber}` | 5-digit roll | Public leaderboard readable by all; writable **only** by verified administrators upon approval. |
| `examConfig/settings` | `settings` | Controls `revealCorrectAnswers` boolean (`get` public, `write` admin-only). |
| `admins/{uid}` | Firebase Auth UID | Authorized administrator registry. |

---

## 3. Firebase Configuration & Security Rules

1. **Firebase Project & Named Database**:
   - Client configuration is stored in `firebase-applet-config.json` (`projectId`, `apiKey`, `authDomain`, `firestoreDatabaseId`).
   - Enable **Authentication → Sign-in method → Google** in the Firebase Console for administrator login (`/admin`).
2. **Firestore Security Rules (`firestore.rules`)**:
   - Enforces strict field whitelisting (`keys().hasOnly`), type/bounds validation (`0 <= totalScore <= 200`, `0 <= timeSpentMs <= 30000`, 10-element arrays), `request.time` server timestamps, atomic `existsAfter` locks, and verified admin email checks (`email_verified == true`).
   - Lint rules locally before deploying:
     ```bash
     npx eslint firestore.rules
     ```
   - Deploy rules:
     ```bash
     firebase deploy --only firestore:rules
     ```

---

## 4. Environment Variables

Configure these variables across local development, Cloud Functions, and Vercel (see `.env.example`):

| Variable | Where Used | Description |
|---|---|---|
| `VITE_API_BASE_URL` | Vercel / Frontend | Base URL of deployed Firebase Cloud Function `api` (e.g. `https://us-central1-<project>.cloudfunctions.net/api`). Leave empty when running local integrated Express+Vite server. |
| `SESSION_SECRET` | Express / Cloud Functions | 32+ byte hex secret (`openssl rand -hex 32`) used to HMAC-sign `sessionToken`, `completionToken`, and `integrityToken`. |
| `ADMIN_EMAIL` | Express / Cloud Functions | Comma-separated verified Google emails authorized for `/admin` (default: `patilsavita3319@gmail.com`). |
| `FIREBASE_DATABASE_ID` | Cloud Functions | Named Firestore database ID (`ai-studio-54fb0a1e-fab4-403c-ad48-eb16c4392332`). |

---

## 5. Firebase Cloud Functions Setup & Deployment

The Cloud Functions backend lives in `/functions`:

```bash
cd functions
npm install
npm run build
```

Set the required production `SESSION_SECRET` in Firebase Secrets Manager:

```bash
firebase functions:secrets:set SESSION_SECRET
# Paste output of: openssl rand -hex 32
```

Deploy Cloud Functions and Firestore security rules:

```bash
firebase deploy --only functions,firestore:rules
```

Copy the resulting HTTPS trigger URL for `api` (for example: `https://us-central1-direct-canopy-96gf7.cloudfunctions.net/api`).

---

## 6. Production Build & Vercel Deployment

1. **Local Production Build Check**:
   ```bash
   npm install
   npm run lint
   npm run build
   ```
2. **Deploy Frontend to Vercel**:
   - Import the repository into Vercel (uses `/vercel.json` automatically: `npm run build`, output directory `dist`, SPA rewrites excluding `/api/*`).
   - In **Vercel Project Settings → Environment Variables**, add:
     - `VITE_API_BASE_URL` = `https://<region>-<project-id>.cloudfunctions.net/api`
   - Deploy via Vercel dashboard or CLI:
     ```bash
     npx vercel --prod
     ```
   - Add your Vercel domain (`your-app.vercel.app`) to **Firebase Console → Authentication → Settings → Authorized domains** so Admin Google Sign-In works on the production domain.

---

## 7. Verification & Testing Instructions

1. **Security Rules Static Analysis**:
   ```bash
   npx eslint firestore.rules
   ```
2. **TypeScript & Vite Build**:
   ```bash
   npm run lint
   npm run build
   ```
3. **Run Local Integrated Server**:
   ```bash
   npm run dev
   ```
4. **Functional & Zero Data Loss Verification Checklist**:
   - **Roll Normalization & Validation**: Verify `25` resolves to `10925` and rejects non-numeric/wrong-length inputs.
   - **Timer Continuity & Recovery**: Start an exam, wait 5 seconds on Q1, refresh the browser → verify Q1 resumes at ~25s (never resets to 30s).
   - **Idempotency**: Replay `/api/exam/navigate` with the identical `idempotencyKey` → verify identical response with `idempotentReplay: true` and no duplicate answer mutations.
   - **Concurrent Students**: Run simultaneous sessions (`99921`, `99922`) in separate browsers/contexts → confirm completely independent timers, answers, and scores.
   - **Completion Lock & Receipt Recovery**: Submit an exam → verify `rollLocks/{roll}`, `submissions/{roll}`, `examReceipts/{roll}`, and `examSessions/{roll}.status == 'completed'` are all persisted; revisiting with the same roll displays the saved result and blocks second attempts.
   - **Answer & Admin Protection**: Confirm `/api/exam/review` returns `403` until admin enables `revealCorrectAnswers`, and `/api/admin/*` returns `401`/`403` without a verified admin token.
