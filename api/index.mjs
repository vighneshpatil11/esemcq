// server.ts
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import dotenv from "dotenv";

// questions.json
var questions_default = [
  {
    id: "q1",
    prompt: "Which HTTP status code indicates that a request succeeded and a new resource was created?",
    options: {
      A: "200 OK",
      B: "201 Created",
      C: "204 No Content",
      D: "301 Moved Permanently"
    },
    correctOption: "B",
    explanation: "201 Created confirms that the request was fulfilled and resulted in one or more new resources being created."
  },
  {
    id: "q2",
    prompt: "What is the time complexity of searching for a target value in a sorted array using binary search?",
    options: {
      A: "O(1)",
      B: "O(n)",
      C: "O(log n)",
      D: "O(n log n)"
    },
    correctOption: "C",
    explanation: "Binary search halves the search interval at each comparison, giving logarithmic O(log n) worst-case complexity."
  },
  {
    id: "q3",
    prompt: "If a train travels 180 km in 2 hours and 30 minutes, what is its average speed?",
    options: {
      A: "68 km/h",
      B: "72 km/h",
      C: "75 km/h",
      D: "80 km/h"
    },
    correctOption: "B",
    explanation: "2 hours 30 minutes equals 2.5 hours. Average speed = 180 / 2.5 = 72 km/h."
  },
  {
    id: "q4",
    prompt: "In relational databases, which SQL clause is used to filter grouped rows after aggregation?",
    options: {
      A: "WHERE",
      B: "ORDER BY",
      C: "HAVING",
      D: "DISTINCT"
    },
    correctOption: "C",
    explanation: "WHERE filters individual rows before grouping, whereas HAVING filters groups created by GROUP BY."
  },
  {
    id: "q5",
    prompt: "Which data structure follows the Last-In, First-Out (LIFO) principle?",
    options: {
      A: "Queue",
      B: "Stack",
      C: "Min-Heap",
      D: "Hash Table"
    },
    correctOption: "B",
    explanation: "A stack pushes and pops elements from the top, enforcing Last-In, First-Out ordering."
  },
  {
    id: "q6",
    prompt: "A store applies a 20% discount to a $150 item and then adds 10% sales tax. What is the final price?",
    options: {
      A: "$132",
      B: "$135",
      C: "$120",
      D: "$138"
    },
    correctOption: "A",
    explanation: "After a 20% discount, $150 becomes $120. Adding 10% tax ($12) yields $132."
  },
  {
    id: "q7",
    prompt: "Which protocol is primarily responsible for translating domain names into IP addresses?",
    options: {
      A: "DHCP",
      B: "ARP",
      C: "DNS",
      D: "ICMP"
    },
    correctOption: "C",
    explanation: "The Domain Name System (DNS) resolves human-readable hostnames to numerical IP addresses."
  },
  {
    id: "q8",
    prompt: "In JavaScript, which array method returns a new array containing only elements that pass a test function?",
    options: {
      A: "map()",
      B: "reduce()",
      C: "forEach()",
      D: "filter()"
    },
    correctOption: "D",
    explanation: "Array.prototype.filter() creates a shallow copy containing elements for which the callback returns true."
  },
  {
    id: "q9",
    prompt: "What is the next number in the sequence: 3, 7, 15, 31, 63, ...?",
    options: {
      A: "95",
      B: "125",
      C: "127",
      D: "129"
    },
    correctOption: "C",
    explanation: "Each term follows (2 \xD7 previous) + 1: (2 \xD7 63) + 1 = 127."
  },
  {
    id: "q10",
    prompt: "Which CSS unit represents 1% of the dynamic viewport height, accounting for mobile browser toolbars?",
    options: {
      A: "1vh",
      B: "1dvh",
      C: "1rem",
      D: "1vmin"
    },
    correctOption: "B",
    explanation: "1dvh adapts dynamically as mobile browser address bars expand or retract."
  }
];

// server/questions.ts
var EXAM_QUESTIONS = questions_default.map(
  (q, idx) => ({
    index: idx,
    id: q.id?.trim() || `q${idx + 1}`,
    prompt: q.prompt,
    options: q.options,
    correctOption: q.correctOption,
    explanation: q.explanation ?? ""
  })
);

// src/types.ts
function normalizeRollNumberInput(rawInput) {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedRoll: null,
      error: "Please enter your roll number."
    };
  }
  if (!/^[0-9]+$/.test(trimmed)) {
    return {
      valid: false,
      normalizedRoll: null,
      error: "Roll number must contain digits only (no spaces or letters)."
    };
  }
  if (trimmed.length === 2) {
    return {
      valid: true,
      normalizedRoll: `109${trimmed}`,
      error: null
    };
  }
  if (trimmed.length === 5) {
    return {
      valid: true,
      normalizedRoll: trimmed,
      error: null
    };
  }
  return {
    valid: false,
    normalizedRoll: null,
    error: "Enter your complete 5-digit roll number (e.g., 10925) or the last 2 digits (e.g., 25)."
  };
}

// server.ts
dotenv.config();
var PORT = Number(process.env.PORT || 3e3);
var QUESTION_DURATION_MS = 3e4;
var NETWORK_GRACE_MS = 2e3;
var TOTAL_QUESTIONS = EXAM_QUESTIONS.length;
var ADMIN_EMAILS = (process.env.ADMIN_EMAIL || "patilsavita3319@gmail.com").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
var ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin123";
function resolveSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  if (process.env.VERCEL) {
    return crypto.createHash("sha256").update(`apexeval:${process.env.FIREBASE_PROJECT_ID || "mcq-eval-cd5c0"}:${process.env.ADMIN_PASSWORD || "admin123"}`).digest("hex");
  }
  const secretPath = path.join(os.tmpdir(), "apexeval-dev-session-secret");
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, "utf-8").trim();
      if (existing.length >= 32) {
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(secretPath, generated, { mode: 384 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString("hex");
  }
}
var SESSION_SECRET = resolveSessionSecret();
function loadFirebaseConfig() {
  const candidates = [
    path.resolve(process.cwd(), "firebase-applet-config.json"),
    path.resolve(import.meta.dirname || process.cwd(), "firebase-applet-config.json"),
    path.resolve(import.meta.dirname || process.cwd(), "..", "firebase-applet-config.json")
  ];
  for (const configPath of candidates) {
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, "utf-8");
      return JSON.parse(raw);
    }
  }
  return {
    projectId: process.env.FIREBASE_PROJECT_ID || "mcq-eval-cd5c0",
    apiKey: process.env.FIREBASE_API_KEY || "AIzaSyCIEYkHLHzDbPC9x185bnfak0qPhe1mSfU",
    firestoreDatabaseId: process.env.FIREBASE_DATABASE_ID || "(default)"
  };
}
var firebaseConfig = loadFirebaseConfig();
var activeSessionsByRoll = /* @__PURE__ */ new Map();
var latestStepBySid = /* @__PURE__ */ new Map();
var completedRolls = /* @__PURE__ */ new Map();
var idempotencyCache = /* @__PURE__ */ new Map();
function sanitizeIdempotencyKey(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(trimmed)) return null;
  return trimmed;
}
function pruneIdempotencyCache() {
  if (idempotencyCache.size <= 5e3) return;
  const cutoff = Date.now() - 2 * 60 * 60 * 1e3;
  for (const [k, v] of idempotencyCache.entries()) {
    if (v.createdAtMs < cutoff) {
      idempotencyCache.delete(k);
    }
  }
}
function signPayload(payloadObj) {
  const json = JSON.stringify(payloadObj);
  const encoded = Buffer.from(json, "utf-8").toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifySignedToken(token) {
  if (typeof token !== "string" || !token.includes(".")) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf-8"));
  } catch {
    return null;
  }
}
function signIntegrityResult(result) {
  const canonical = JSON.stringify({
    rollNumber: result.rollNumber,
    totalScore: result.totalScore,
    correctCount: result.correctCount,
    incorrectCount: result.incorrectCount,
    unansweredCount: result.unansweredCount,
    answers: result.answers.map((a) => ({
      i: a.questionIndex,
      s: a.selectedOption,
      t: a.timeTaken,
      m: a.marks
    }))
  });
  return crypto.createHmac("sha256", SESSION_SECRET).update(canonical).digest("hex");
}
function toPublicQuestion(index) {
  const q = EXAM_QUESTIONS[index];
  return {
    index: q.index,
    id: q.id,
    prompt: q.prompt,
    options: q.options
  };
}
function buildProgressList(payload) {
  return Array.from({ length: TOTAL_QUESTIONS }).map((_, idx) => ({
    index: idx,
    selectedOption: payload.selections[idx] ?? "NONE",
    remainingMs: payload.locked[idx] ? 0 : Math.max(0, QUESTION_DURATION_MS - (payload.timeSpentMs[idx] ?? 0)),
    locked: Boolean(payload.locked[idx])
  }));
}
function scoreAnswer(questionIndex, selectedOption, timeTakenSec) {
  const q = EXAM_QUESTIONS[questionIndex];
  const clampedTime = Math.round(Math.max(0, Math.min(30, timeTakenSec)) * 100) / 100;
  const isUnanswered = selectedOption === "NONE";
  const isCorrect = !isUnanswered && selectedOption === q.correctOption;
  const remainingSeconds = Math.max(0, 30 - clampedTime);
  const speedBonus = Math.floor(remainingSeconds / 3);
  const marks = isCorrect ? 10 + speedBonus : 0;
  return {
    questionIndex,
    questionId: q.id,
    selectedOption,
    timeTaken: clampedTime,
    isCorrect,
    marks
  };
}
function finalizeFromSession(payload) {
  const answers = [];
  let totalScore = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let unansweredCount = 0;
  let totalTimeTaken = 0;
  for (let i = 0; i < TOTAL_QUESTIONS; i++) {
    const sel = payload.selections[i] ?? "NONE";
    const timeSec = (payload.timeSpentMs[i] ?? 0) / 1e3;
    const rec = scoreAnswer(i, sel, timeSec);
    answers.push(rec);
    totalScore += rec.marks;
    totalTimeTaken += rec.timeTaken;
    if (rec.selectedOption === "NONE") {
      unansweredCount += 1;
    } else if (rec.isCorrect) {
      correctCount += 1;
    } else {
      incorrectCount += 1;
    }
  }
  const roundedTotalTime = Math.round(totalTimeTaken * 100) / 100;
  const avgTime = Math.round(roundedTotalTime / TOTAL_QUESTIONS * 100) / 100;
  const basePayload = {
    rollNumber: payload.rollNumber,
    totalScore,
    correctCount,
    incorrectCount,
    unansweredCount,
    totalTimeTaken: roundedTotalTime,
    averageTimePerQuestion: avgTime,
    answers,
    submittedAtIso: (/* @__PURE__ */ new Date()).toISOString()
  };
  const integrityToken = signIntegrityResult(basePayload);
  return {
    ...basePayload,
    integrityToken
  };
}
function findNextUnlockedIndex(locked, fromIndex) {
  for (let offset = 1; offset <= TOTAL_QUESTIONS; offset++) {
    const candidate = (fromIndex + offset) % TOTAL_QUESTIONS;
    if (!locked[candidate]) {
      return candidate;
    }
  }
  return null;
}
function sanitizeOption(raw) {
  const valid = ["A", "B", "C", "D", "NONE"];
  return typeof raw === "string" && valid.includes(raw) ? raw : "NONE";
}
async function checkFirestoreDocExists(collectionName, docId) {
  try {
    const dbId = firebaseConfig.firestoreDatabaseId || "(default)";
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(dbId)}/documents/${encodeURIComponent(
      collectionName
    )}/${encodeURIComponent(docId)}`;
    const resp = await fetch(url, { method: "GET" });
    return resp.status === 200;
  } catch {
    return false;
  }
}
async function isRevealAnswersEnabled() {
  try {
    const dbId = firebaseConfig.firestoreDatabaseId || "(default)";
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(dbId)}/documents/examConfig/settings`;
    const resp = await fetch(url, { method: "GET" });
    if (!resp.ok) {
      return false;
    }
    const data = await resp.json();
    return Boolean(data.fields?.revealCorrectAnswers?.booleanValue);
  } catch {
    return false;
  }
}
function signAdminToken(email) {
  const exp = Date.now() + 24 * 60 * 60 * 1e3;
  const encoded = Buffer.from(JSON.stringify({ email, exp }), "utf-8").toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(`admin:${encoded}`).digest("base64url");
  return `adm.${encoded}.${sig}`;
}
function verifyAdminToken(token) {
  if (!token.startsWith("adm.")) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(`admin:${encoded}`).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf-8"));
    if (!parsed.email || !parsed.exp || Date.now() > parsed.exp) return null;
    if (!ADMIN_EMAILS.includes(parsed.email.toLowerCase())) return null;
    return parsed.email.toLowerCase();
  } catch {
    return null;
  }
}
async function requireAdminAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing authorization token." });
    return;
  }
  const idToken = authHeader.slice("Bearer ".length).trim();
  if (!idToken) {
    res.status(401).json({ error: "Empty authorization token." });
    return;
  }
  const localAdminEmail = verifyAdminToken(idToken);
  if (localAdminEmail) {
    req.adminEmail = localAdminEmail;
    next();
    return;
  }
  try {
    const apiKey = firebaseConfig.apiKey || process.env.FIREBASE_API_KEY || "AIzaSyCIEYkHLHzDbPC9x185bnfak0qPhe1mSfU";
    const lookupResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken })
      }
    );
    if (!lookupResp.ok) {
      res.status(401).json({ error: "Invalid or expired authentication token." });
      return;
    }
    const lookupData = await lookupResp.json();
    const userInfo = lookupData.users?.[0];
    if (!userInfo || !userInfo.email) {
      res.status(401).json({ error: "Invalid or expired authentication token." });
      return;
    }
    const email = userInfo.email.toLowerCase();
    const isPasswordProvider = Boolean(
      userInfo.providerUserInfo?.some((p) => p.providerId === "password")
    );
    if (!userInfo.emailVerified && !isPasswordProvider || !ADMIN_EMAILS.includes(email)) {
      res.status(403).json({ error: "Administrator privileges required." });
      return;
    }
    req.adminEmail = email;
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired authentication token." });
  }
}
function applyElapsedOnResume(payload, nowMs) {
  const selections = [...payload.selections];
  const timeSpentMs = [...payload.timeSpentMs];
  const locked = [...payload.locked];
  let activeIndex = payload.activeIndex;
  let remainingElapsed = Math.max(0, nowMs - payload.activeEnteredAtMs);
  while (remainingElapsed > 0) {
    if (locked[activeIndex]) {
      const nextIdx = findNextUnlockedIndex(locked, activeIndex);
      if (nextIdx === null) {
        return {
          updated: {
            ...payload,
            activeIndex,
            activeEnteredAtMs: nowMs,
            selections,
            timeSpentMs,
            locked
          },
          allLocked: true
        };
      }
      activeIndex = nextIdx;
      continue;
    }
    const budgetLeft = QUESTION_DURATION_MS - timeSpentMs[activeIndex];
    if (remainingElapsed < budgetLeft + NETWORK_GRACE_MS) {
      timeSpentMs[activeIndex] = Math.min(
        QUESTION_DURATION_MS,
        timeSpentMs[activeIndex] + remainingElapsed
      );
      if (timeSpentMs[activeIndex] >= QUESTION_DURATION_MS) {
        locked[activeIndex] = true;
        const nextIdx = findNextUnlockedIndex(locked, activeIndex);
        if (nextIdx === null) {
          return {
            updated: {
              ...payload,
              activeIndex,
              activeEnteredAtMs: nowMs,
              selections,
              timeSpentMs,
              locked
            },
            allLocked: true
          };
        }
        activeIndex = nextIdx;
      }
      remainingElapsed = 0;
    } else {
      timeSpentMs[activeIndex] = QUESTION_DURATION_MS;
      locked[activeIndex] = true;
      remainingElapsed -= budgetLeft;
      const nextIdx = findNextUnlockedIndex(locked, activeIndex);
      if (nextIdx === null) {
        return {
          updated: {
            ...payload,
            activeIndex,
            activeEnteredAtMs: nowMs,
            selections,
            timeSpentMs,
            locked
          },
          allLocked: true
        };
      }
      activeIndex = nextIdx;
    }
  }
  return {
    updated: {
      ...payload,
      step: payload.step + 1,
      activeIndex,
      activeEnteredAtMs: nowMs,
      selections,
      timeSpentMs,
      locked
    },
    allLocked: locked.every(Boolean)
  };
}
function buildActiveSessionResponse(payload, sessionToken, extra) {
  const remainingMs = payload.locked[payload.activeIndex] ? 0 : Math.max(0, QUESTION_DURATION_MS - (payload.timeSpentMs[payload.activeIndex] ?? 0));
  return {
    completed: false,
    sessionId: payload.sid,
    sessionToken,
    rollNumber: payload.rollNumber,
    questionIndex: payload.activeIndex,
    totalQuestions: TOTAL_QUESTIONS,
    question: toPublicQuestion(payload.activeIndex),
    remainingMs,
    locked: Boolean(payload.locked[payload.activeIndex]),
    progress: buildProgressList(payload),
    selections: [...payload.selections],
    timeSpentMs: [...payload.timeSpentMs],
    lockedList: [...payload.locked],
    ...extra
  };
}
async function createApp() {
  const app = express();
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN || "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json({ limit: "64kb" }));
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });
  app.get("/api/exam/config", (_req, res) => {
    res.json({
      totalQuestions: TOTAL_QUESTIONS,
      secondsPerQuestion: QUESTION_DURATION_MS / 1e3,
      maxMarks: TOTAL_QUESTIONS * 20
    });
  });
  app.post("/api/exam/validate", async (req, res) => {
    const rawRoll = typeof req.body?.rollNumber === "string" ? req.body.rollNumber : "";
    const validation = normalizeRollNumberInput(rawRoll);
    if (!validation.valid || !validation.normalizedRoll) {
      res.status(400).json({ eligible: false, error: validation.error });
      return;
    }
    const roll = validation.normalizedRoll;
    if (completedRolls.has(roll) || await checkFirestoreDocExists("rollLocks", roll)) {
      res.status(409).json({
        eligible: false,
        alreadySubmitted: true,
        normalizedRoll: roll,
        error: `Roll number ${roll} has already submitted the examination.`
      });
      return;
    }
    const hasFirestoreSession = await checkFirestoreDocExists("examSessions", roll);
    const hasMemorySession = activeSessionsByRoll.has(roll);
    res.json({
      eligible: true,
      hasActiveSession: hasFirestoreSession || hasMemorySession,
      normalizedRoll: roll,
      totalQuestions: TOTAL_QUESTIONS,
      secondsPerQuestion: QUESTION_DURATION_MS / 1e3
    });
  });
  app.post("/api/exam/start", async (req, res) => {
    const rawRoll = typeof req.body?.rollNumber === "string" ? req.body.rollNumber : "";
    const idempotencyKey = sanitizeIdempotencyKey(req.body?.idempotencyKey);
    const validation = normalizeRollNumberInput(rawRoll);
    if (!validation.valid || !validation.normalizedRoll) {
      res.status(400).json({ error: validation.error });
      return;
    }
    const roll = validation.normalizedRoll;
    if (completedRolls.has(roll) || await checkFirestoreDocExists("rollLocks", roll)) {
      res.status(409).json({
        alreadySubmitted: true,
        error: `Roll number ${roll} has already completed this examination.`
      });
      return;
    }
    if (idempotencyKey) {
      const cached = idempotencyCache.get(`start:${roll}:${idempotencyKey}`);
      if (cached) {
        res.status(cached.status).json({ ...cached.body, idempotentReplay: true });
        return;
      }
    }
    if (await checkFirestoreDocExists("examSessions", roll)) {
      res.status(409).json({
        existingSession: true,
        error: `An examination session for roll number ${roll} already exists. Please resume your existing session.`
      });
      return;
    }
    const nowMs = Date.now();
    const sid = crypto.randomUUID();
    const payload = {
      sid,
      step: 0,
      rollNumber: roll,
      activeIndex: 0,
      activeEnteredAtMs: nowMs,
      selections: Array(TOTAL_QUESTIONS).fill("NONE"),
      timeSpentMs: Array(TOTAL_QUESTIONS).fill(0),
      locked: Array(TOTAL_QUESTIONS).fill(false)
    };
    activeSessionsByRoll.set(roll, { sid, startedAtMs: nowMs });
    latestStepBySid.set(sid, 0);
    const sessionToken = signPayload(payload);
    const body = buildActiveSessionResponse(payload, sessionToken);
    if (idempotencyKey) {
      pruneIdempotencyCache();
      idempotencyCache.set(`start:${roll}:${idempotencyKey}`, {
        status: 200,
        body,
        createdAtMs: nowMs
      });
    }
    res.json(body);
  });
  app.post("/api/exam/navigate", async (req, res) => {
    const token = typeof req.body?.sessionToken === "string" ? req.body.sessionToken : "";
    const targetIndex = Number(req.body?.targetIndex);
    const reason = req.body?.reason === "timeout" ? "timeout" : "manual";
    const hasSelection = req.body?.selectedOption !== void 0;
    const incomingSelection = sanitizeOption(req.body?.selectedOption);
    const idempotencyKey = sanitizeIdempotencyKey(req.body?.idempotencyKey);
    const payload = verifySignedToken(token);
    if (!payload) {
      res.status(401).json({ error: "Invalid or tampered examination session." });
      return;
    }
    if (idempotencyKey) {
      const cached = idempotencyCache.get(`nav:${payload.sid}:${idempotencyKey}`);
      if (cached) {
        res.status(cached.status).json({ ...cached.body, idempotentReplay: true });
        return;
      }
    }
    if (completedRolls.has(payload.rollNumber)) {
      const result = completedRolls.get(payload.rollNumber);
      const completionToken = signPayload({
        rollNumber: payload.rollNumber,
        issuedAtMs: Date.now()
      });
      res.json({
        completed: true,
        result,
        completionToken,
        selections: [...payload.selections],
        timeSpentMs: [...payload.timeSpentMs],
        lockedList: [...payload.locked]
      });
      return;
    }
    const expectedStep = latestStepBySid.get(payload.sid);
    if (expectedStep !== void 0 && payload.step !== expectedStep) {
      res.status(409).json({ error: "Outdated navigation request. Syncing state." });
      return;
    }
    if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= TOTAL_QUESTIONS) {
      res.status(400).json({ error: "Target question index out of range." });
      return;
    }
    const nowMs = Date.now();
    const fromIdx = payload.activeIndex;
    const selections = [...payload.selections];
    const timeSpentMs = [...payload.timeSpentMs];
    const locked = [...payload.locked];
    const fromWasLocked = Boolean(locked[fromIdx]);
    if (!fromWasLocked) {
      const elapsedMs = Math.max(0, nowMs - payload.activeEnteredAtMs);
      const updatedSpent = Math.min(QUESTION_DURATION_MS, timeSpentMs[fromIdx] + elapsedMs);
      const exceededGrace = timeSpentMs[fromIdx] + elapsedMs > QUESTION_DURATION_MS + NETWORK_GRACE_MS;
      if (hasSelection && !exceededGrace) {
        selections[fromIdx] = incomingSelection;
      }
      if (reason === "timeout" || updatedSpent >= QUESTION_DURATION_MS) {
        timeSpentMs[fromIdx] = QUESTION_DURATION_MS;
        locked[fromIdx] = true;
      } else {
        timeSpentMs[fromIdx] = updatedSpent;
      }
    }
    const lastTransition = {
      questionIndex: fromIdx,
      questionId: EXAM_QUESTIONS[fromIdx].id,
      selectedOption: selections[fromIdx],
      timeSpentMs: timeSpentMs[fromIdx],
      locked: locked[fromIdx],
      wasAlreadyLocked: fromWasLocked
    };
    let nextActiveIndex = targetIndex;
    if (reason === "timeout" && targetIndex === fromIdx) {
      const nextUnlocked = findNextUnlockedIndex(locked, fromIdx);
      if (nextUnlocked === null) {
        const finalPayload = {
          ...payload,
          step: payload.step + 1,
          selections,
          timeSpentMs,
          locked
        };
        const result = finalizeFromSession(finalPayload);
        completedRolls.set(payload.rollNumber, result);
        activeSessionsByRoll.delete(payload.rollNumber);
        latestStepBySid.set(payload.sid, finalPayload.step);
        const completionToken = signPayload({
          rollNumber: payload.rollNumber,
          issuedAtMs: nowMs
        });
        const body2 = {
          completed: true,
          result,
          completionToken,
          sessionId: payload.sid,
          selections,
          timeSpentMs,
          lockedList: locked,
          lastTransition
        };
        if (idempotencyKey) {
          pruneIdempotencyCache();
          idempotencyCache.set(`nav:${payload.sid}:${idempotencyKey}`, {
            status: 200,
            body: body2,
            createdAtMs: nowMs
          });
        }
        res.json(body2);
        return;
      }
      nextActiveIndex = nextUnlocked;
    }
    const nextStep = payload.step + 1;
    const nextPayload = {
      sid: payload.sid,
      step: nextStep,
      rollNumber: payload.rollNumber,
      activeIndex: nextActiveIndex,
      activeEnteredAtMs: nowMs,
      selections,
      timeSpentMs,
      locked
    };
    latestStepBySid.set(payload.sid, nextStep);
    const nextToken = signPayload(nextPayload);
    const body = buildActiveSessionResponse(nextPayload, nextToken, {
      lastTransition
    });
    if (idempotencyKey) {
      pruneIdempotencyCache();
      idempotencyCache.set(`nav:${payload.sid}:${idempotencyKey}`, {
        status: 200,
        body,
        createdAtMs: nowMs
      });
    }
    res.json(body);
  });
  app.post("/api/exam/finish", async (req, res) => {
    const token = typeof req.body?.sessionToken === "string" ? req.body.sessionToken : "";
    const hasSelection = req.body?.selectedOption !== void 0;
    const incomingSelection = sanitizeOption(req.body?.selectedOption);
    const idempotencyKey = sanitizeIdempotencyKey(req.body?.idempotencyKey);
    const payload = verifySignedToken(token);
    if (!payload) {
      res.status(401).json({ error: "Invalid or tampered examination session." });
      return;
    }
    if (idempotencyKey) {
      const cached = idempotencyCache.get(`fin:${payload.sid}:${idempotencyKey}`);
      if (cached) {
        res.status(cached.status).json({ ...cached.body, idempotentReplay: true });
        return;
      }
    }
    if (completedRolls.has(payload.rollNumber)) {
      const result2 = completedRolls.get(payload.rollNumber);
      const completionToken2 = signPayload({
        rollNumber: payload.rollNumber,
        issuedAtMs: Date.now()
      });
      res.json({
        completed: true,
        result: result2,
        completionToken: completionToken2,
        sessionId: payload.sid,
        selections: [...payload.selections],
        timeSpentMs: [...payload.timeSpentMs],
        lockedList: [...payload.locked]
      });
      return;
    }
    const expectedStep = latestStepBySid.get(payload.sid);
    if (expectedStep !== void 0 && payload.step !== expectedStep) {
      res.status(409).json({ error: "Outdated session token on submit." });
      return;
    }
    const nowMs = Date.now();
    const fromIdx = payload.activeIndex;
    const selections = [...payload.selections];
    const timeSpentMs = [...payload.timeSpentMs];
    const locked = [...payload.locked];
    const fromWasLocked = Boolean(locked[fromIdx]);
    if (!fromWasLocked) {
      const elapsedMs = Math.max(0, nowMs - payload.activeEnteredAtMs);
      const updatedSpent = Math.min(QUESTION_DURATION_MS, timeSpentMs[fromIdx] + elapsedMs);
      const exceededGrace = timeSpentMs[fromIdx] + elapsedMs > QUESTION_DURATION_MS + NETWORK_GRACE_MS;
      if (hasSelection && !exceededGrace) {
        selections[fromIdx] = incomingSelection;
      }
      timeSpentMs[fromIdx] = updatedSpent;
      if (updatedSpent >= QUESTION_DURATION_MS) {
        locked[fromIdx] = true;
      }
    }
    const lastTransition = {
      questionIndex: fromIdx,
      questionId: EXAM_QUESTIONS[fromIdx].id,
      selectedOption: selections[fromIdx],
      timeSpentMs: timeSpentMs[fromIdx],
      locked: locked[fromIdx],
      wasAlreadyLocked: fromWasLocked
    };
    const finalPayload = {
      ...payload,
      step: payload.step + 1,
      selections,
      timeSpentMs,
      locked
    };
    const result = finalizeFromSession(finalPayload);
    completedRolls.set(payload.rollNumber, result);
    activeSessionsByRoll.delete(payload.rollNumber);
    latestStepBySid.set(payload.sid, finalPayload.step);
    const completionToken = signPayload({
      rollNumber: payload.rollNumber,
      issuedAtMs: nowMs
    });
    const body = {
      completed: true,
      result,
      completionToken,
      sessionId: payload.sid,
      selections,
      timeSpentMs,
      lockedList: locked,
      lastTransition
    };
    if (idempotencyKey) {
      pruneIdempotencyCache();
      idempotencyCache.set(`fin:${payload.sid}:${idempotencyKey}`, {
        status: 200,
        body,
        createdAtMs: nowMs
      });
    }
    res.json(body);
  });
  async function handleRecoverOrResume(req, res) {
    const token = typeof req.body?.sessionToken === "string" ? req.body.sessionToken : "";
    const forceRecover = req.path.endsWith("/recover");
    const payload = verifySignedToken(token);
    if (!payload) {
      res.status(401).json({ error: "Session expired or invalid." });
      return;
    }
    if (completedRolls.has(payload.rollNumber)) {
      const result = completedRolls.get(payload.rollNumber);
      const completionToken = signPayload({
        rollNumber: payload.rollNumber,
        issuedAtMs: Date.now()
      });
      res.json({ completed: true, result, completionToken });
      return;
    }
    if (await checkFirestoreDocExists("rollLocks", payload.rollNumber)) {
      res.status(409).json({
        alreadySubmitted: true,
        error: `Roll number ${payload.rollNumber} has already submitted the examination.`
      });
      return;
    }
    if (!forceRecover) {
      const expectedStep = latestStepBySid.get(payload.sid);
      if (expectedStep !== void 0 && payload.step < expectedStep) {
        res.status(409).json({ error: "Outdated session state." });
        return;
      }
    }
    const nowMs = Date.now();
    const { updated, allLocked } = applyElapsedOnResume(payload, nowMs);
    if (allLocked) {
      const result = finalizeFromSession(updated);
      completedRolls.set(updated.rollNumber, result);
      activeSessionsByRoll.delete(updated.rollNumber);
      latestStepBySid.set(updated.sid, updated.step + 1);
      const completionToken = signPayload({
        rollNumber: updated.rollNumber,
        issuedAtMs: nowMs
      });
      res.json({
        completed: true,
        result,
        completionToken,
        sessionId: updated.sid,
        selections: updated.selections,
        timeSpentMs: updated.timeSpentMs,
        lockedList: updated.locked
      });
      return;
    }
    activeSessionsByRoll.set(updated.rollNumber, {
      sid: updated.sid,
      startedAtMs: updated.activeEnteredAtMs
    });
    latestStepBySid.set(updated.sid, updated.step);
    const refreshedToken = signPayload(updated);
    res.json(buildActiveSessionResponse(updated, refreshedToken));
  }
  app.post("/api/exam/resume", (req, res) => {
    void handleRecoverOrResume(req, res);
  });
  app.post("/api/exam/recover", (req, res) => {
    void handleRecoverOrResume(req, res);
  });
  app.post("/api/exam/review", async (req, res) => {
    const completionToken = typeof req.body?.completionToken === "string" ? req.body.completionToken : "";
    const parsed = verifySignedToken(completionToken);
    if (!parsed) {
      res.status(401).json({ error: "Valid completion receipt required." });
      return;
    }
    const enabled = await isRevealAnswersEnabled();
    if (!enabled) {
      res.status(403).json({
        revealed: false,
        error: "Correct answers have not been approved by the administrator yet."
      });
      return;
    }
    res.json({
      revealed: true,
      questions: EXAM_QUESTIONS
    });
  });
  app.post("/api/admin/login", (req, res) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!email || !ADMIN_EMAILS.includes(email) || password !== ADMIN_PASSWORD) {
      res.status(401).json({ error: "Invalid administrator email or password." });
      return;
    }
    res.json({ token: signAdminToken(email), email });
  });
  app.get("/api/admin/verify", requireAdminAuth, (req, res) => {
    res.json({
      authorized: true,
      email: req.adminEmail
    });
  });
  app.get("/api/admin/questions", requireAdminAuth, (_req, res) => {
    res.json({ questions: EXAM_QUESTIONS });
  });
  app.post("/api/admin/clear-roll", requireAdminAuth, (req, res) => {
    const rawRoll = typeof req.body?.rollNumber === "string" ? req.body.rollNumber : "";
    const validation = normalizeRollNumberInput(rawRoll);
    if (!validation.valid || !validation.normalizedRoll) {
      res.status(400).json({ error: "Invalid roll number." });
      return;
    }
    completedRolls.delete(validation.normalizedRoll);
    activeSessionsByRoll.delete(validation.normalizedRoll);
    res.json({ cleared: validation.normalizedRoll });
  });
  app.post("/api/admin/reset-all", requireAdminAuth, (_req, res) => {
    completedRolls.clear();
    activeSessionsByRoll.clear();
    latestStepBySid.clear();
    idempotencyCache.clear();
    res.json({ reset: true });
  });
  return app;
}

// server/vercel-handler.ts
var appPromise = null;
async function handler(req, res) {
  try {
    if (!appPromise) {
      appPromise = createApp();
    }
    const app = await appPromise;
    return app(req, res);
  } catch (err) {
    appPromise = null;
    console.error("Vercel handler error:", err);
    res.status(500).json({
      error: err instanceof Error ? err.message : "Internal server error"
    });
  }
}
export {
  handler as default
};
