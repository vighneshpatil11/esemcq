import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import { EXAM_QUESTIONS, type OptionKey } from './questions';

type StoredOption = OptionKey | 'NONE';

const QUESTION_DURATION_MS = 30_000;
const NETWORK_GRACE_MS = 2_000;
const TOTAL_QUESTIONS = EXAM_QUESTIONS.length;
const ADMIN_EMAILS = (process.env.ADMIN_EMAIL || 'patilsavita3319@gmail.com')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const FIRESTORE_DATABASE_ID =
  process.env.FIREBASE_DATABASE_ID || 'ai-studio-54fb0a1e-fab4-403c-ad48-eb16c4392332';

const adminApp = getApps().length ? getApps()[0] : initializeApp();
const adminAuth = getAuth(adminApp);
const db = getFirestore(adminApp, FIRESTORE_DATABASE_ID);

function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET || '';
  if (!secret || secret.length < 16) {
    throw new Error(
      'SESSION_SECRET environment secret must be configured (>= 16 characters).'
    );
  }
  return secret;
}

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

interface AnswerRecord {
  questionIndex: number;
  questionId: string;
  selectedOption: StoredOption;
  timeTaken: number;
  isCorrect: boolean;
  marks: number;
}

interface ExamResultPayload {
  rollNumber: string;
  totalScore: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  totalTimeTaken: number;
  averageTimePerQuestion: number;
  answers: AnswerRecord[];
  integrityToken: string;
}

function normalizeRollNumberInput(rawInput: string): {
  valid: boolean;
  normalizedRoll: string | null;
  error: string | null;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { valid: false, normalizedRoll: null, error: 'Please enter your roll number.' };
  }
  if (!/^[0-9]+$/.test(trimmed)) {
    return {
      valid: false,
      normalizedRoll: null,
      error: 'Roll number must contain digits only.',
    };
  }
  if (trimmed.length === 2) {
    return { valid: true, normalizedRoll: `109${trimmed}`, error: null };
  }
  if (trimmed.length === 5) {
    return { valid: true, normalizedRoll: trimmed, error: null };
  }
  return {
    valid: false,
    normalizedRoll: null,
    error: 'Enter a 5-digit roll number or last 2 digits.',
  };
}

function sanitizeIdempotencyKey(raw: unknown): string {
  if (typeof raw === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(raw.trim())) {
    return raw.trim();
  }
  return `srv_${crypto.randomUUID()}`;
}

function sanitizeOption(raw: unknown): StoredOption {
  const valid: StoredOption[] = ['A', 'B', 'C', 'D', 'NONE'];
  return typeof raw === 'string' && valid.includes(raw as StoredOption)
    ? (raw as StoredOption)
    : 'NONE';
}

function signPayload(payloadObj: unknown): string {
  const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySignedToken<T>(token: string): T | null {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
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
  return crypto.createHmac('sha256', getSessionSecret()).update(canonical).digest('hex');
}

function toPublicQuestion(index: number) {
  const q = EXAM_QUESTIONS[index];
  return { index: q.index, id: q.id, prompt: q.prompt, options: q.options };
}

function buildProgressList(
  selections: StoredOption[],
  timeSpentMs: number[],
  locked: boolean[]
) {
  return Array.from({ length: TOTAL_QUESTIONS }).map((_, idx) => ({
    index: idx,
    selectedOption: selections[idx] ?? 'NONE',
    remainingMs: locked[idx]
      ? 0
      : Math.max(0, QUESTION_DURATION_MS - (timeSpentMs[idx] ?? 0)),
    locked: Boolean(locked[idx]),
  }));
}

function scoreAnswer(
  questionIndex: number,
  selectedOption: StoredOption,
  timeTakenSec: number
): AnswerRecord {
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

function finalizeResult(
  rollNumber: string,
  selections: StoredOption[],
  timeSpentMs: number[]
): ExamResultPayload {
  const answers: AnswerRecord[] = [];
  let totalScore = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let unansweredCount = 0;
  let totalTimeTaken = 0;

  for (let i = 0; i < TOTAL_QUESTIONS; i++) {
    const rec = scoreAnswer(i, selections[i] ?? 'NONE', (timeSpentMs[i] ?? 0) / 1000);
    answers.push(rec);
    totalScore += rec.marks;
    totalTimeTaken += rec.timeTaken;
    if (rec.selectedOption === 'NONE') unansweredCount += 1;
    else if (rec.isCorrect) correctCount += 1;
    else incorrectCount += 1;
  }

  const roundedTotalTime = Math.round(totalTimeTaken * 100) / 100;
  const avgTime = Math.round((roundedTotalTime / TOTAL_QUESTIONS) * 100) / 100;
  const base = {
    rollNumber,
    totalScore,
    correctCount,
    incorrectCount,
    unansweredCount,
    totalTimeTaken: roundedTotalTime,
    averageTimePerQuestion: avgTime,
    answers,
  };
  return { ...base, integrityToken: signIntegrityResult(base) };
}

function findNextUnlockedIndex(locked: boolean[], fromIndex: number): number | null {
  for (let offset = 1; offset <= TOTAL_QUESTIONS; offset++) {
    const candidate = (fromIndex + offset) % TOTAL_QUESTIONS;
    if (!locked[candidate]) return candidate;
  }
  return null;
}

interface AuthenticatedRequest extends Request {
  adminEmail?: string;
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
  try {
    const decoded = await adminAuth.verifyIdToken(authHeader.slice(7).trim());
    const email = (decoded.email || '').toLowerCase();
    if (!decoded.email_verified || !ADMIN_EMAILS.includes(email)) {
      res.status(403).json({ error: 'Administrator privileges required.' });
      return;
    }
    req.adminEmail = email;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

const app = express();
app.use(express.json({ limit: '64kb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'apexeval-cloud-functions', timestamp: Date.now() });
});

app.post('/api/exam/validate', async (req, res) => {
  const rawRoll = typeof req.body?.rollNumber === 'string' ? req.body.rollNumber : '';
  const validation = normalizeRollNumberInput(rawRoll);
  if (!validation.valid || !validation.normalizedRoll) {
    res.status(400).json({ eligible: false, error: validation.error });
    return;
  }

  const roll = validation.normalizedRoll;
  const [lockSnap, sessionSnap] = await Promise.all([
    db.doc(`rollLocks/${roll}`).get(),
    db.doc(`examSessions/${roll}`).get(),
  ]);

  if (lockSnap.exists) {
    res.status(409).json({
      eligible: false,
      alreadySubmitted: true,
      normalizedRoll: roll,
      error: `Roll number ${roll} has already submitted the examination.`,
    });
    return;
  }

  res.json({
    eligible: true,
    hasActiveSession: sessionSnap.exists,
    normalizedRoll: roll,
    totalQuestions: TOTAL_QUESTIONS,
    secondsPerQuestion: QUESTION_DURATION_MS / 1000,
  });
});

app.post('/api/exam/start', async (req, res) => {
  const rawRoll = typeof req.body?.rollNumber === 'string' ? req.body.rollNumber : '';
  const idempotencyKey = sanitizeIdempotencyKey(req.body?.idempotencyKey);
  const validation = normalizeRollNumberInput(rawRoll);
  if (!validation.valid || !validation.normalizedRoll) {
    res.status(400).json({ error: validation.error });
    return;
  }

  const roll = validation.normalizedRoll;
  const nowMs = Date.now();

  try {
    const outcome = await db.runTransaction(async (tx) => {
      const lockRef = db.doc(`rollLocks/${roll}`);
      const sessionRef = db.doc(`examSessions/${roll}`);
      const [lockSnap, sessionSnap] = await Promise.all([
        tx.get(lockRef),
        tx.get(sessionRef),
      ]);

      if (lockSnap.exists) {
        return { kind: 'already_submitted' as const };
      }
      if (sessionSnap.exists) {
        return { kind: 'existing_session' as const };
      }

      const sid = crypto.randomUUID();
      const selections = Array<StoredOption>(TOTAL_QUESTIONS).fill('NONE');
      const timeSpentMs = Array<number>(TOTAL_QUESTIONS).fill(0);
      const locked = Array<boolean>(TOTAL_QUESTIONS).fill(false);

      const payload: SessionTokenPayload = {
        sid,
        step: 0,
        rollNumber: roll,
        activeIndex: 0,
        activeEnteredAtMs: nowMs,
        selections,
        timeSpentMs,
        locked,
      };
      const sessionToken = signPayload(payload);

      tx.set(sessionRef, {
        rollNumber: roll,
        sessionId: sid,
        status: 'in_progress',
        activeIndex: 0,
        startedAt: FieldValue.serverTimestamp(),
        activeEnteredAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        selections,
        timeSpentMs,
        locked,
        sessionToken,
        lastIdempotencyKey: idempotencyKey,
      });

      return { kind: 'created' as const, payload, sessionToken };
    });

    if (outcome.kind === 'already_submitted') {
      res.status(409).json({
        alreadySubmitted: true,
        error: `Roll number ${roll} has already completed this examination.`,
      });
      return;
    }

    if (outcome.kind === 'existing_session') {
      res.status(409).json({
        existingSession: true,
        error: `An examination session for roll ${roll} already exists.`,
      });
      return;
    }

    const { payload, sessionToken } = outcome;
    res.json({
      completed: false,
      sessionId: payload.sid,
      sessionToken,
      rollNumber: roll,
      questionIndex: 0,
      totalQuestions: TOTAL_QUESTIONS,
      question: toPublicQuestion(0),
      remainingMs: QUESTION_DURATION_MS,
      locked: false,
      progress: buildProgressList(payload.selections, payload.timeSpentMs, payload.locked),
      selections: payload.selections,
      timeSpentMs: payload.timeSpentMs,
      lockedList: payload.locked,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to initialize session.',
    });
  }
});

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
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= TOTAL_QUESTIONS) {
    res.status(400).json({ error: 'Target question index out of range.' });
    return;
  }

  const roll = payload.rollNumber;
  const nowMs = Date.now();

  try {
    const responseBody = await db.runTransaction(async (tx) => {
      const sessionRef = db.doc(`examSessions/${roll}`);
      const idempRef = db.doc(`examSessions/${roll}/idempotency/${idempotencyKey}`);
      const receiptRef = db.doc(`examReceipts/${roll}`);
      const [sessionSnap, idempSnap, receiptSnap] = await Promise.all([
        tx.get(sessionRef),
        tx.get(idempRef),
        tx.get(receiptRef),
      ]);

      if (receiptSnap.exists) {
        const receipt = receiptSnap.data() as ExamResultPayload & { completionToken: string };
        return {
          completed: true,
          idempotentReplay: true,
          result: receipt,
          completionToken: receipt.completionToken,
        };
      }

      if (!sessionSnap.exists) {
        throw new Error('SESSION_NOT_FOUND');
      }

      const sessionData = sessionSnap.data() as {
        status: string;
        activeIndex: number;
        activeEnteredAt?: Timestamp;
        selections: StoredOption[];
        timeSpentMs: number[];
        locked: boolean[];
        sessionToken: string;
      };

      if (idempSnap.exists) {
        const parsedCurrent =
          verifySignedToken<SessionTokenPayload>(sessionData.sessionToken) || payload;
        return {
          completed: false,
          idempotentReplay: true,
          sessionId: parsedCurrent.sid,
          sessionToken: sessionData.sessionToken,
          rollNumber: roll,
          questionIndex: sessionData.activeIndex,
          totalQuestions: TOTAL_QUESTIONS,
          question: toPublicQuestion(sessionData.activeIndex),
          remainingMs: sessionData.locked[sessionData.activeIndex]
            ? 0
            : Math.max(
                0,
                QUESTION_DURATION_MS - (sessionData.timeSpentMs[sessionData.activeIndex] ?? 0)
              ),
          locked: Boolean(sessionData.locked[sessionData.activeIndex]),
          progress: buildProgressList(
            sessionData.selections,
            sessionData.timeSpentMs,
            sessionData.locked
          ),
          selections: sessionData.selections,
          timeSpentMs: sessionData.timeSpentMs,
          lockedList: sessionData.locked,
        };
      }

      const fromIdx = sessionData.activeIndex;
      const selections = [...sessionData.selections];
      const timeSpentMs = [...sessionData.timeSpentMs];
      const locked = [...sessionData.locked];
      const fromWasLocked = Boolean(locked[fromIdx]);
      const enteredAtMs = sessionData.activeEnteredAt
        ? sessionData.activeEnteredAt.toMillis()
        : payload.activeEnteredAtMs;

      if (!fromWasLocked) {
        const elapsedMs = Math.max(0, nowMs - enteredAtMs);
        const updatedSpent = Math.min(
          QUESTION_DURATION_MS,
          (timeSpentMs[fromIdx] ?? 0) + elapsedMs
        );
        const exceededGrace =
          (timeSpentMs[fromIdx] ?? 0) + elapsedMs > QUESTION_DURATION_MS + NETWORK_GRACE_MS;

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

      const answerRef = db.doc(
        `examSessions/${roll}/answers/${lastTransition.questionId}`
      );
      const answerSnap = await tx.get(answerRef);

      tx.set(idempRef, {
        key: idempotencyKey,
        questionIndex: fromIdx,
        createdAt: FieldValue.serverTimestamp(),
      });

      if (!answerSnap.exists) {
        tx.set(answerRef, {
          rollNumber: roll,
          questionIndex: fromIdx,
          questionId: lastTransition.questionId,
          selectedOption: lastTransition.selectedOption,
          timeSpentMs: lastTransition.timeSpentMs,
          locked: lastTransition.locked,
          idempotencyKey,
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else if (answerSnap.data()?.locked === false) {
        tx.update(answerRef, {
          selectedOption: lastTransition.selectedOption,
          timeSpentMs: lastTransition.timeSpentMs,
          locked: lastTransition.locked,
          idempotencyKey,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      let nextActiveIndex = targetIndex;
      if (reason === 'timeout' && targetIndex === fromIdx) {
        const nextUnlocked = findNextUnlockedIndex(locked, fromIdx);
        if (nextUnlocked === null) {
          const result = finalizeResult(roll, selections, timeSpentMs);
          const completionToken = signPayload({
            rollNumber: roll,
            issuedAtMs: nowMs,
          } satisfies CompletionTokenPayload);

          tx.set(db.doc(`rollLocks/${roll}`), {
            rollNumber: roll,
            submittedAt: FieldValue.serverTimestamp(),
          });
          tx.set(db.doc(`submissions/${roll}`), {
            ...result,
            submittedAt: FieldValue.serverTimestamp(),
          });
          tx.set(receiptRef, {
            ...result,
            submittedAt: FieldValue.serverTimestamp(),
            completionToken,
          });
          tx.update(sessionRef, {
            status: 'completed',
            activeEnteredAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            selections,
            timeSpentMs,
            locked,
            lastIdempotencyKey: idempotencyKey,
          });

          return {
            completed: true,
            result,
            completionToken,
            sessionId: payload.sid,
            selections,
            timeSpentMs,
            lockedList: locked,
            lastTransition,
          };
        }
        nextActiveIndex = nextUnlocked;
      }

      const nextPayload: SessionTokenPayload = {
        sid: payload.sid,
        step: payload.step + 1,
        rollNumber: roll,
        activeIndex: nextActiveIndex,
        activeEnteredAtMs: nowMs,
        selections,
        timeSpentMs,
        locked,
      };
      const nextToken = signPayload(nextPayload);

      tx.update(sessionRef, {
        status: 'in_progress',
        activeIndex: nextActiveIndex,
        activeEnteredAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        selections,
        timeSpentMs,
        locked,
        sessionToken: nextToken,
        lastIdempotencyKey: idempotencyKey,
      });

      return {
        completed: false,
        sessionId: nextPayload.sid,
        sessionToken: nextToken,
        rollNumber: roll,
        questionIndex: nextActiveIndex,
        totalQuestions: TOTAL_QUESTIONS,
        question: toPublicQuestion(nextActiveIndex),
        remainingMs: locked[nextActiveIndex]
          ? 0
          : Math.max(0, QUESTION_DURATION_MS - timeSpentMs[nextActiveIndex]),
        locked: Boolean(locked[nextActiveIndex]),
        progress: buildProgressList(selections, timeSpentMs, locked),
        selections,
        timeSpentMs,
        lockedList: locked,
        lastTransition,
      };
    });

    res.json(responseBody);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Navigation transaction failed.',
    });
  }
});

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

  const roll = payload.rollNumber;
  const nowMs = Date.now();

  try {
    const responseBody = await db.runTransaction(async (tx) => {
      const lockRef = db.doc(`rollLocks/${roll}`);
      const receiptRef = db.doc(`examReceipts/${roll}`);
      const sessionRef = db.doc(`examSessions/${roll}`);
      const idempRef = db.doc(`examSessions/${roll}/idempotency/${idempotencyKey}`);

      const [lockSnap, receiptSnap, sessionSnap, idempSnap] = await Promise.all([
        tx.get(lockRef),
        tx.get(receiptRef),
        tx.get(sessionRef),
        tx.get(idempRef),
      ]);

      if (receiptSnap.exists) {
        const receipt = receiptSnap.data() as ExamResultPayload & { completionToken: string };
        return {
          completed: true,
          idempotentReplay: true,
          result: receipt,
          completionToken: receipt.completionToken,
        };
      }
      if (lockSnap.exists || !sessionSnap.exists) {
        throw new Error('ALREADY_SUBMITTED_OR_MISSING_SESSION');
      }

      const sessionData = sessionSnap.data() as {
        activeIndex: number;
        activeEnteredAt?: Timestamp;
        selections: StoredOption[];
        timeSpentMs: number[];
        locked: boolean[];
      };

      const fromIdx = sessionData.activeIndex;
      const selections = [...sessionData.selections];
      const timeSpentMs = [...sessionData.timeSpentMs];
      const locked = [...sessionData.locked];
      const fromWasLocked = Boolean(locked[fromIdx]);
      const enteredAtMs = sessionData.activeEnteredAt
        ? sessionData.activeEnteredAt.toMillis()
        : payload.activeEnteredAtMs;

      if (!fromWasLocked) {
        const elapsedMs = Math.max(0, nowMs - enteredAtMs);
        const updatedSpent = Math.min(
          QUESTION_DURATION_MS,
          (timeSpentMs[fromIdx] ?? 0) + elapsedMs
        );
        const exceededGrace =
          (timeSpentMs[fromIdx] ?? 0) + elapsedMs > QUESTION_DURATION_MS + NETWORK_GRACE_MS;

        if (hasSelection && !exceededGrace) {
          selections[fromIdx] = incomingSelection;
        }
        timeSpentMs[fromIdx] = updatedSpent;
        if (updatedSpent >= QUESTION_DURATION_MS) locked[fromIdx] = true;
      }

      const lastTransition = {
        questionIndex: fromIdx,
        questionId: EXAM_QUESTIONS[fromIdx].id,
        selectedOption: selections[fromIdx],
        timeSpentMs: timeSpentMs[fromIdx],
        locked: locked[fromIdx],
        wasAlreadyLocked: fromWasLocked,
      };

      const answerRef = db.doc(`examSessions/${roll}/answers/${lastTransition.questionId}`);
      const answerSnap = await tx.get(answerRef);

      if (!idempSnap.exists) {
        tx.set(idempRef, {
          key: idempotencyKey,
          questionIndex: fromIdx,
          createdAt: FieldValue.serverTimestamp(),
        });
      }

      if (!answerSnap.exists) {
        tx.set(answerRef, {
          rollNumber: roll,
          questionIndex: fromIdx,
          questionId: lastTransition.questionId,
          selectedOption: lastTransition.selectedOption,
          timeSpentMs: lastTransition.timeSpentMs,
          locked: lastTransition.locked,
          idempotencyKey,
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else if (answerSnap.data()?.locked === false) {
        tx.update(answerRef, {
          selectedOption: lastTransition.selectedOption,
          timeSpentMs: lastTransition.timeSpentMs,
          locked: lastTransition.locked,
          idempotencyKey,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      const result = finalizeResult(roll, selections, timeSpentMs);
      const completionToken = signPayload({
        rollNumber: roll,
        issuedAtMs: nowMs,
      } satisfies CompletionTokenPayload);

      tx.set(lockRef, {
        rollNumber: roll,
        submittedAt: FieldValue.serverTimestamp(),
      });
      tx.set(db.doc(`submissions/${roll}`), {
        ...result,
        submittedAt: FieldValue.serverTimestamp(),
      });
      tx.set(receiptRef, {
        ...result,
        submittedAt: FieldValue.serverTimestamp(),
        completionToken,
      });
      tx.update(sessionRef, {
        status: 'completed',
        activeEnteredAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        selections,
        timeSpentMs,
        locked,
        lastIdempotencyKey: idempotencyKey,
      });

      return {
        completed: true,
        result,
        completionToken,
        sessionId: payload.sid,
        selections,
        timeSpentMs,
        lockedList: locked,
        lastTransition,
      };
    });

    res.json(responseBody);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Submission transaction failed.',
    });
  }
});

app.post('/api/exam/recover', async (req, res) => {
  const token = typeof req.body?.sessionToken === 'string' ? req.body.sessionToken : '';
  const payload = verifySignedToken<SessionTokenPayload>(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired examination session.' });
    return;
  }

  const roll = payload.rollNumber;
  const [receiptSnap, sessionSnap] = await Promise.all([
    db.doc(`examReceipts/${roll}`).get(),
    db.doc(`examSessions/${roll}`).get(),
  ]);

  if (receiptSnap.exists) {
    const receipt = receiptSnap.data() as ExamResultPayload & { completionToken: string };
    res.json({
      completed: true,
      result: receipt,
      completionToken: receipt.completionToken,
    });
    return;
  }

  if (!sessionSnap.exists) {
    res.status(404).json({ error: 'Examination session not found.' });
    return;
  }

  const sessionData = sessionSnap.data() as {
    activeIndex: number;
    activeEnteredAt?: Timestamp;
    selections: StoredOption[];
    timeSpentMs: number[];
    locked: boolean[];
    sessionId: string;
  };

  const nowMs = Date.now();
  const selections = [...sessionData.selections];
  const timeSpentMs = [...sessionData.timeSpentMs];
  const locked = [...sessionData.locked];
  let activeIndex = sessionData.activeIndex;
  const enteredAtMs = sessionData.activeEnteredAt
    ? sessionData.activeEnteredAt.toMillis()
    : payload.activeEnteredAtMs;
  let remainingElapsed = Math.max(0, nowMs - enteredAtMs);

  while (remainingElapsed > 0) {
    if (locked[activeIndex]) {
      const nextIdx = findNextUnlockedIndex(locked, activeIndex);
      if (nextIdx === null) break;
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
        if (nextIdx !== null) activeIndex = nextIdx;
      }
      remainingElapsed = 0;
    } else {
      timeSpentMs[activeIndex] = QUESTION_DURATION_MS;
      locked[activeIndex] = true;
      remainingElapsed -= budgetLeft;
      const nextIdx = findNextUnlockedIndex(locked, activeIndex);
      if (nextIdx === null) break;
      activeIndex = nextIdx;
    }
  }

  const refreshedPayload: SessionTokenPayload = {
    sid: sessionData.sessionId,
    step: payload.step + 1,
    rollNumber: roll,
    activeIndex,
    activeEnteredAtMs: nowMs,
    selections,
    timeSpentMs,
    locked,
  };
  const refreshedToken = signPayload(refreshedPayload);

  res.json({
    completed: false,
    sessionId: sessionData.sessionId,
    sessionToken: refreshedToken,
    rollNumber: roll,
    questionIndex: activeIndex,
    totalQuestions: TOTAL_QUESTIONS,
    question: toPublicQuestion(activeIndex),
    remainingMs: locked[activeIndex]
      ? 0
      : Math.max(0, QUESTION_DURATION_MS - timeSpentMs[activeIndex]),
    locked: Boolean(locked[activeIndex]),
    progress: buildProgressList(selections, timeSpentMs, locked),
    selections,
    timeSpentMs,
    lockedList: locked,
  });
});

app.post('/api/exam/review', async (req, res) => {
  const completionToken =
    typeof req.body?.completionToken === 'string' ? req.body.completionToken : '';
  const parsed = verifySignedToken<CompletionTokenPayload>(completionToken);
  if (!parsed) {
    res.status(401).json({ error: 'Valid completion receipt required.' });
    return;
  }

  const cfgSnap = await db.doc('examConfig/settings').get();
  const enabled = Boolean(cfgSnap.exists && cfgSnap.data()?.revealCorrectAnswers);
  if (!enabled) {
    res.status(403).json({
      revealed: false,
      error: 'Correct answers have not been approved by the administrator yet.',
    });
    return;
  }

  res.json({ revealed: true, questions: EXAM_QUESTIONS });
});

app.get('/api/admin/verify', requireAdminAuth, (req: AuthenticatedRequest, res) => {
  res.json({ authorized: true, email: req.adminEmail });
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
  res.json({ cleared: validation.normalizedRoll });
});

app.post('/api/admin/reset-all', requireAdminAuth, (_req, res) => {
  res.json({ reset: true });
});

export const api = onRequest(
  {
    cors: true,
    region: 'us-central1',
    secrets: ['SESSION_SECRET'],
  },
  app
);
