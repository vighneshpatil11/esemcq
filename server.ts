import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import dotenv from 'dotenv';
import { EXAM_QUESTIONS } from './server/questions';
import { normalizeRollNumberInput } from './src/types';
import type {
  AnswerRecord,
  ExamResultPayload,
  PublicQuestion,
  QuestionProgress,
  ServerQuestionPayload,
  StoredOption,
} from './src/types.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const QUESTION_DURATION_MS = 30_000;
const NETWORK_GRACE_MS = 2_000;
const TOTAL_QUESTIONS = EXAM_QUESTIONS.length;
const ADMIN_EMAILS = (process.env.ADMIN_EMAIL || 'patilsavita3319@gmail.com')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

function resolveSessionSecret(): string {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16) {
    return process.env.SESSION_SECRET;
  }
  if (process.env.VERCEL) {
    return crypto
      .createHash('sha256')
      .update(`apexeval:${process.env.FIREBASE_PROJECT_ID || 'mcq-eval-cd5c0'}:${process.env.ADMIN_PASSWORD || 'admin123'}`)
      .digest('hex');
  }
  const secretPath = path.join(os.tmpdir(), 'apexeval-dev-session-secret');
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf-8').trim();
      if (existing.length >= 32) {
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SESSION_SECRET = resolveSessionSecret();

interface FirebaseConfigFile {
  projectId: string;
  apiKey?: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseConfig(): FirebaseConfigFile {
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(import.meta.dirname || process.cwd(), 'firebase-applet-config.json'),
    path.resolve(import.meta.dirname || process.cwd(), '..', 'firebase-applet-config.json'),
  ];
  for (const configPath of candidates) {
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, 'utf-8');
      return JSON.parse(raw) as FirebaseConfigFile;
    }
  }
  return {
    projectId: process.env.FIREBASE_PROJECT_ID || 'mcq-eval-cd5c0',
    apiKey: process.env.FIREBASE_API_KEY || 'AIzaSyCIEYkHLHzDbPC9x185bnfak0qPhe1mSfU',
    firestoreDatabaseId: process.env.FIREBASE_DATABASE_ID || '(default)',
  };
}

const firebaseConfig = loadFirebaseConfig();

interface SessionTokenPayload {
  sid: string;
  step: number;
  rollNumber: string;
  activeIndex: number;
  activeEnteredAtMs: number;
  selections: StoredOption[];
  timeSpentMs: number[];
  locked: boolean[];
}

interface CompletionTokenPayload {
  rollNumber: string;
  issuedAtMs: number;
}

interface ActiveSessionMeta {
  sid: string;
  startedAtMs: number;
}

interface CachedIdempotentResponse {
  status: number;
  body: ServerQuestionPayload;
  createdAtMs: number;
}

const activeSessionsByRoll = new Map<string, ActiveSessionMeta>();
const latestStepBySid = new Map<string, number>();
const completedRolls = new Map<string, ExamResultPayload>();
const idempotencyCache = new Map<string, CachedIdempotentResponse>();

function sanitizeIdempotencyKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(trimmed)) return null;
  return trimmed;
}

function pruneIdempotencyCache(): void {
  if (idempotencyCache.size <= 5000) return;
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [k, v] of idempotencyCache.entries()) {
    if (v.createdAtMs < cutoff) {
      idempotencyCache.delete(k);
    }
  }
}

function signPayload(payloadObj: unknown): string {
  const json = JSON.stringify(payloadObj);
  const encoded = Buffer.from(json, 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedToken<T>(token: string): T | null {
  if (typeof token !== 'string' || !token.includes('.')) {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as T;
  } catch {
    return null;
  }
}

function signIntegrityResult(result: Omit<ExamResultPayload, 'integrityToken'>): string {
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
      m: a.marks,
    })),
  });
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(canonical)
    .digest('hex');
}

function toPublicQuestion(index: number): PublicQuestion {
  const q = EXAM_QUESTIONS[index];
  return {
    index: q.index,
    id: q.id,
    prompt: q.prompt,
    options: q.options,
  };
}

function buildProgressList(payload: SessionTokenPayload): QuestionProgress[] {
  return Array.from({ length: TOTAL_QUESTIONS }).map((_, idx) => ({
    index: idx,
    selectedOption: payload.selections[idx] ?? 'NONE',
    remainingMs: payload.locked[idx]
      ? 0
      : Math.max(0, QUESTION_DURATION_MS - (payload.timeSpentMs[idx] ?? 0)),
    locked: Boolean(payload.locked[idx]),
  }));
}

function scoreAnswer(questionIndex: number, selectedOption: StoredOption, timeTakenSec: number): AnswerRecord {
  const q = EXAM_QUESTIONS[questionIndex];
  const clampedTime = Math.round(Math.max(0, Math.min(30, timeTakenSec)) * 100) / 100;
  const isUnanswered = selectedOption === 'NONE';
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
    marks,
  };
}

function finalizeFromSession(payload: SessionTokenPayload): ExamResultPayload {
  const answers: AnswerRecord[] = [];
  let totalScore = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let unansweredCount = 0;
  let totalTimeTaken = 0;

  for (let i = 0; i < TOTAL_QUESTIONS; i++) {
    const sel = payload.selections[i] ?? 'NONE';
    const timeSec = (payload.timeSpentMs[i] ?? 0) / 1000;
    const rec = scoreAnswer(i, sel, timeSec);
    answers.push(rec);
    totalScore += rec.marks;
    totalTimeTaken += rec.timeTaken;
    if (rec.selectedOption === 'NONE') {
      unansweredCount += 1;
    } else if (rec.isCorrect) {
      correctCount += 1;
    } else {
      incorrectCount += 1;
    }
  }

  const roundedTotalTime = Math.round(totalTimeTaken * 100) / 100;
  const avgTime = Math.round((roundedTotalTime / TOTAL_QUESTIONS) * 100) / 100;

  const basePayload = {
    rollNumber: payload.rollNumber,
    totalScore,
    correctCount,
    incorrectCount,
    unansweredCount,
    totalTimeTaken: roundedTotalTime,
    averageTimePerQuestion: avgTime,
    answers,
    submittedAtIso: new Date().toISOString(),
  };

  const integrityToken = signIntegrityResult(basePayload);
  return {
    ...basePayload,
    integrityToken,
  };
}

function findNextUnlockedIndex(locked: boolean[], fromIndex: number): number | null {
  for (let offset = 1; offset <= TOTAL_QUESTIONS; offset++) {
    const candidate = (fromIndex + offset) % TOTAL_QUESTIONS;
    if (!locked[candidate]) {
      return candidate;
    }
  }
  return null;
}

function sanitizeOption(raw: unknown): StoredOption {
  const valid: StoredOption[] = ['A', 'B', 'C', 'D', 'NONE'];
  return typeof raw === 'string' && valid.includes(raw as StoredOption)
    ? (raw as StoredOption)
    : 'NONE';
}

async function checkFirestoreDocExists(collectionName: string, docId: string): Promise<boolean> {
  try {
    const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(dbId)}/documents/${encodeURIComponent(
      collectionName
    )}/${encodeURIComponent(docId)}`;
    const resp = await fetch(url, { method: 'GET' });
    return resp.status === 200;
  } catch {
    return false;
  }
}

async function isRevealAnswersEnabled(): Promise<boolean> {
  try {
    const dbId = firebaseConfig.firestoreDatabaseId || '(default)';
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      firebaseConfig.projectId
    )}/databases/${encodeURIComponent(dbId)}/documents/examConfig/settings`;
    const resp = await fetch(url, { method: 'GET' });
    if (!resp.ok) {
      return false;
    }
    const data = (await resp.json()) as {
      fields?: { revealCorrectAnswers?: { booleanValue?: boolean } };
    };
    return Boolean(data.fields?.revealCorrectAnswers?.booleanValue);
  } catch {
    return false;
  }
}

interface AuthenticatedRequest extends Request {
  adminEmail?: string;
}

function signAdminToken(email: string): string {
  const exp = Date.now() + 24 * 60 * 60 * 1000;
  const encoded = Buffer.from(JSON.stringify({ email, exp }), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(`admin:${encoded}`).digest('base64url');
  return `adm.${encoded}.${sig}`;
}

function verifyAdminToken(token: string): string | null {
  if (!token.startsWith('adm.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(`admin:${encoded}`).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as {
      email?: string;
      exp?: number;
    };
    if (!parsed.email || !parsed.exp || Date.now() > parsed.exp) return null;
    if (!ADMIN_EMAILS.includes(parsed.email.toLowerCase())) return null;
    return parsed.email.toLowerCase();
  } catch {
    return null;
  }
}

async function requireAdminAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing authorization token.' });
    return;
  }
  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    res.status(401).json({ error: 'Empty authorization token.' });
    return;
  }
  const localAdminEmail = verifyAdminToken(idToken);
  if (localAdminEmail) {
    req.adminEmail = localAdminEmail;
    next();
    return;
  }
  try {
    const apiKey =
      firebaseConfig.apiKey ||
      process.env.FIREBASE_API_KEY ||
      'AIzaSyCIEYkHLHzDbPC9x185bnfak0qPhe1mSfU';
    const lookupResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!lookupResp.ok) {
      res.status(401).json({ error: 'Invalid or expired authentication token.' });
      return;
    }
    const lookupData = (await lookupResp.json()) as {
      users?: Array<{
        email?: string;
        emailVerified?: boolean;
        providerUserInfo?: Array<{ providerId?: string }>;
      }>;
    };
    const userInfo = lookupData.users?.[0];
    if (!userInfo || !userInfo.email) {
      res.status(401).json({ error: 'Invalid or expired authentication token.' });
      return;
    }
    const email = userInfo.email.toLowerCase();
    const isPasswordProvider = Boolean(
      userInfo.providerUserInfo?.some((p) => p.providerId === 'password')
    );
    if ((!userInfo.emailVerified && !isPasswordProvider) || !ADMIN_EMAILS.includes(email)) {
      res.status(403).json({ error: 'Administrator privileges required.' });
      return;
    }
    req.adminEmail = email;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

function applyElapsedOnResume(
  payload: SessionTokenPayload,
  nowMs: number
): { updated: SessionTokenPayload; allLocked: boolean } {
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
            locked,
          },
          allLocked: true,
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
              locked,
            },
            allLocked: true,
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
            locked,
          },
          allLocked: true,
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
      locked,
    },
    allLocked: locked.every(Boolean),
  };
}

function buildActiveSessionResponse(
  payload: SessionTokenPayload,
  sessionToken: string,
  extra?: Partial<ServerQuestionPayload>
): ServerQuestionPayload {
  const remainingMs = payload.locked[payload.activeIndex]
    ? 0
    : Math.max(0, QUESTION_DURATION_MS - (payload.timeSpentMs[payload.activeIndex] ?? 0));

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
    ...extra,
  };
}

export async function createApp() {
  const app = express();

  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  app.get('/api/exam/config', (_req, res) => {
    res.json({
      totalQuestions: TOTAL_QUESTIONS,
      secondsPerQuestion: QUESTION_DURATION_MS / 1000,
      maxMarks: TOTAL_QUESTIONS * 20,
    });
  });

  // 1. Validate roll number eligibility without starting timer
  app.post('/api/exam/validate', async (req, res) => {
    const rawRoll = typeof req.body?.rollNumber === 'string' ? req.body.rollNumber : '';
    const validation = normalizeRollNumberInput(rawRoll);

    if (!validation.valid || !validation.normalizedRoll) {
      res.status(400).json({ eligible: false, error: validation.error });
      return;
    }

    const roll = validation.normalizedRoll;
    if (completedRolls.has(roll) || (await checkFirestoreDocExists('rollLocks', roll))) {
      res.status(409).json({
        eligible: false,
        alreadySubmitted: true,
        normalizedRoll: roll,
        error: `Roll number ${roll} has already submitted the examination.`,
      });
      return;
    }

    const hasFirestoreSession = await checkFirestoreDocExists('examSessions', roll);
    const hasMemorySession = activeSessionsByRoll.has(roll);

    res.json({
      eligible: true,
      hasActiveSession: hasFirestoreSession || hasMemorySession,
      normalizedRoll: roll,
      totalQuestions: TOTAL_QUESTIONS,
      secondsPerQuestion: QUESTION_DURATION_MS / 1000,
    });
  });

  // 2. Start examination (initializes all 10 question timers & opens Q1)
  app.post('/api/exam/start', async (req, res) => {
    const rawRoll = typeof req.body?.rollNumber === 'string' ? req.body.rollNumber : '';
    const idempotencyKey = sanitizeIdempotencyKey(req.body?.idempotencyKey);
    const validation = normalizeRollNumberInput(rawRoll);

    if (!validation.valid || !validation.normalizedRoll) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const roll = validation.normalizedRoll;
    if (completedRolls.has(roll) || (await checkFirestoreDocExists('rollLocks', roll))) {
      res.status(409).json({
        alreadySubmitted: true,
        error: `Roll number ${roll} has already completed this examination.`,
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

    if (await checkFirestoreDocExists('examSessions', roll)) {
      res.status(409).json({
        existingSession: true,
        error: `An examination session for roll number ${roll} already exists. Please resume your existing session.`,
      });
      return;
    }

    const nowMs = Date.now();
    const sid = crypto.randomUUID();
    const payload: SessionTokenPayload = {
      sid,
      step: 0,
      rollNumber: roll,
      activeIndex: 0,
      activeEnteredAtMs: nowMs,
      selections: Array<StoredOption>(TOTAL_QUESTIONS).fill('NONE'),
      timeSpentMs: Array<number>(TOTAL_QUESTIONS).fill(0),
      locked: Array<boolean>(TOTAL_QUESTIONS).fill(false),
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
        createdAtMs: nowMs,
      });
    }

    res.json(body);
  });

  // 3. Navigate between ANY questions with idempotency protection
  app.post('/api/exam/navigate', async (req, res) => {
    const token = typeof req.body?.sessionToken === 'string' ? req.body.sessionToken : '';
    const targetIndex = Number(req.body?.targetIndex);
    const reason = req.body?.reason === 'timeout' ? 'timeout' : 'manual';
    const hasSelection = req.body?.selectedOption !== undefined;
    const incomingSelection = sanitizeOption(req.body?.selectedOption);
    const idempotencyKey = sanitizeIdempotencyKey(req.body?.idempotencyKey);

    const payload = verifySignedToken<SessionTokenPayload>(token);
    if (!payload) {
      res.status(401).json({ error: 'Invalid or tampered examination session.' });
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
      const result = completedRolls.get(payload.rollNumber)!;
      const completionToken = signPayload({
        rollNumber: payload.rollNumber,
        issuedAtMs: Date.now(),
      } satisfies CompletionTokenPayload);
      res.json({
        completed: true,
        result,
        completionToken,
        selections: [...payload.selections],
        timeSpentMs: [...payload.timeSpentMs],
        lockedList: [...payload.locked],
      } satisfies ServerQuestionPayload);
      return;
    }

    const expectedStep = latestStepBySid.get(payload.sid);
    if (expectedStep !== undefined && payload.step !== expectedStep) {
      res.status(409).json({ error: 'Outdated navigation request. Syncing state.' });
      return;
    }

    if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= TOTAL_QUESTIONS) {
      res.status(400).json({ error: 'Target question index out of range.' });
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

      if (reason === 'timeout' || updatedSpent >= QUESTION_DURATION_MS) {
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
      wasAlreadyLocked: fromWasLocked,
    };

    let nextActiveIndex = targetIndex;
    if (reason === 'timeout' && targetIndex === fromIdx) {
      const nextUnlocked = findNextUnlockedIndex(locked, fromIdx);
      if (nextUnlocked === null) {
        const finalPayload: SessionTokenPayload = {
          ...payload,
          step: payload.step + 1,
          selections,
          timeSpentMs,
          locked,
        };
        const result = finalizeFromSession(finalPayload);
        completedRolls.set(payload.rollNumber, result);
        activeSessionsByRoll.delete(payload.rollNumber);
        latestStepBySid.set(payload.sid, finalPayload.step);
        const completionToken = signPayload({
          rollNumber: payload.rollNumber,
          issuedAtMs: nowMs,
        } satisfies CompletionTokenPayload);
        const body: ServerQuestionPayload = {
          completed: true,
          result,
          completionToken,
          sessionId: payload.sid,
          selections,
          timeSpentMs,
          lockedList: locked,
          lastTransition,
        };
        if (idempotencyKey) {
          pruneIdempotencyCache();
          idempotencyCache.set(`nav:${payload.sid}:${idempotencyKey}`, {
            status: 200,
            body,
            createdAtMs: nowMs,
          });
        }
        res.json(body);
        return;
      }
      nextActiveIndex = nextUnlocked;
    }

    const nextStep = payload.step + 1;
    const nextPayload: SessionTokenPayload = {
      sid: payload.sid,
      step: nextStep,
      rollNumber: payload.rollNumber,
      activeIndex: nextActiveIndex,
      activeEnteredAtMs: nowMs,
      selections,
      timeSpentMs,
      locked,
    };

    latestStepBySid.set(payload.sid, nextStep);
    const nextToken = signPayload(nextPayload);
    const body = buildActiveSessionResponse(nextPayload, nextToken, {
      lastTransition,
    });

    if (idempotencyKey) {
      pruneIdempotencyCache();
      idempotencyCache.set(`nav:${payload.sid}:${idempotencyKey}`, {
        status: 200,
        body,
        createdAtMs: nowMs,
      });
    }

    res.json(body);
  });

  // 4. Explicit final submission of examination with idempotency protection
  app.post('/api/exam/finish', async (req, res) => {
    const token = typeof req.body?.sessionToken === 'string' ? req.body.sessionToken : '';
    const hasSelection = req.body?.selectedOption !== undefined;
    const incomingSelection = sanitizeOption(req.body?.selectedOption);
    const idempotencyKey = sanitizeIdempotencyKey(req.body?.idempotencyKey);

    const payload = verifySignedToken<SessionTokenPayload>(token);
    if (!payload) {
      res.status(401).json({ error: 'Invalid or tampered examination session.' });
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
      const result = completedRolls.get(payload.rollNumber)!;
      const completionToken = signPayload({
        rollNumber: payload.rollNumber,
        issuedAtMs: Date.now(),
      } satisfies CompletionTokenPayload);
      res.json({
        completed: true,
        result,
        completionToken,
        sessionId: payload.sid,
        selections: [...payload.selections],
        timeSpentMs: [...payload.timeSpentMs],
        lockedList: [...payload.locked],
      } satisfies ServerQuestionPayload);
      return;
    }

    const expectedStep = latestStepBySid.get(payload.sid);
    if (expectedStep !== undefined && payload.step !== expectedStep) {
      res.status(409).json({ error: 'Outdated session token on submit.' });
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
      wasAlreadyLocked: fromWasLocked,
    };

    const finalPayload: SessionTokenPayload = {
      ...payload,
      step: payload.step + 1,
      selections,
      timeSpentMs,
      locked,
    };

    const result = finalizeFromSession(finalPayload);
    completedRolls.set(payload.rollNumber, result);
    activeSessionsByRoll.delete(payload.rollNumber);
    latestStepBySid.set(payload.sid, finalPayload.step);

    const completionToken = signPayload({
      rollNumber: payload.rollNumber,
      issuedAtMs: nowMs,
    } satisfies CompletionTokenPayload);

    const body: ServerQuestionPayload = {
      completed: true,
      result,
      completionToken,
      sessionId: payload.sid,
      selections,
      timeSpentMs,
      lockedList: locked,
      lastTransition,
    };

    if (idempotencyKey) {
      pruneIdempotencyCache();
      idempotencyCache.set(`fin:${payload.sid}:${idempotencyKey}`, {
        status: 200,
        body,
        createdAtMs: nowMs,
      });
    }

    res.json(body);
  });

  // 5. Recover or resume session from persisted sessionToken (across refresh or another browser)
  async function handleRecoverOrResume(req: Request, res: Response): Promise<void> {
    const token = typeof req.body?.sessionToken === 'string' ? req.body.sessionToken : '';
    const forceRecover = req.path.endsWith('/recover');
    const payload = verifySignedToken<SessionTokenPayload>(token);
    if (!payload) {
      res.status(401).json({ error: 'Session expired or invalid.' });
      return;
    }

    if (completedRolls.has(payload.rollNumber)) {
      const result = completedRolls.get(payload.rollNumber)!;
      const completionToken = signPayload({
        rollNumber: payload.rollNumber,
        issuedAtMs: Date.now(),
      } satisfies CompletionTokenPayload);
      res.json({ completed: true, result, completionToken } satisfies ServerQuestionPayload);
      return;
    }

    if (await checkFirestoreDocExists('rollLocks', payload.rollNumber)) {
      res.status(409).json({
        alreadySubmitted: true,
        error: `Roll number ${payload.rollNumber} has already submitted the examination.`,
      });
      return;
    }

    if (!forceRecover) {
      const expectedStep = latestStepBySid.get(payload.sid);
      if (expectedStep !== undefined && payload.step < expectedStep) {
        res.status(409).json({ error: 'Outdated session state.' });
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
        issuedAtMs: nowMs,
      } satisfies CompletionTokenPayload);
      res.json({
        completed: true,
        result,
        completionToken,
        sessionId: updated.sid,
        selections: updated.selections,
        timeSpentMs: updated.timeSpentMs,
        lockedList: updated.locked,
      } satisfies ServerQuestionPayload);
      return;
    }

    activeSessionsByRoll.set(updated.rollNumber, {
      sid: updated.sid,
      startedAtMs: updated.activeEnteredAtMs,
    });
    latestStepBySid.set(updated.sid, updated.step);
    const refreshedToken = signPayload(updated);
    res.json(buildActiveSessionResponse(updated, refreshedToken));
  }

  app.post('/api/exam/resume', (req, res) => {
    void handleRecoverOrResume(req, res);
  });

  app.post('/api/exam/recover', (req, res) => {
    void handleRecoverOrResume(req, res);
  });

  // 6. Reveal answer review ONLY when admin approved revealCorrectAnswers
  app.post('/api/exam/review', async (req, res) => {
    const completionToken =
      typeof req.body?.completionToken === 'string' ? req.body.completionToken : '';
    const parsed = verifySignedToken<CompletionTokenPayload>(completionToken);
    if (!parsed) {
      res.status(401).json({ error: 'Valid completion receipt required.' });
      return;
    }

    const enabled = await isRevealAnswersEnabled();
    if (!enabled) {
      res.status(403).json({
        revealed: false,
        error: 'Correct answers have not been approved by the administrator yet.',
      });
      return;
    }

    res.json({
      revealed: true,
      questions: EXAM_QUESTIONS,
    });
  });

  // 7. Admin verification & answer-key routes
  app.post('/api/admin/login', (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !ADMIN_EMAILS.includes(email) || password !== ADMIN_PASSWORD) {
      res.status(401).json({ error: 'Invalid administrator email or password.' });
      return;
    }
    res.json({ token: signAdminToken(email), email });
  });

  app.get('/api/admin/verify', requireAdminAuth, (req: AuthenticatedRequest, res) => {
    res.json({
      authorized: true,
      email: req.adminEmail,
    });
  });

  app.get('/api/admin/questions', requireAdminAuth, (_req, res) => {
    res.json({ questions: EXAM_QUESTIONS });
  });

  app.post('/api/admin/clear-roll', requireAdminAuth, (req, res) => {
    const rawRoll = typeof req.body?.rollNumber === 'string' ? req.body.rollNumber : '';
    const validation = normalizeRollNumberInput(rawRoll);
    if (!validation.valid || !validation.normalizedRoll) {
      res.status(400).json({ error: 'Invalid roll number.' });
      return;
    }
    completedRolls.delete(validation.normalizedRoll);
    activeSessionsByRoll.delete(validation.normalizedRoll);
    res.json({ cleared: validation.normalizedRoll });
  });

  app.post('/api/admin/reset-all', requireAdminAuth, (_req, res) => {
    completedRolls.clear();
    activeSessionsByRoll.clear();
    latestStepBySid.clear();
    idempotencyCache.clear();
    res.json({ reset: true });
  });

  return app;
}
