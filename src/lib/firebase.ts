import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  writeBatch,
  type DocumentReference,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { computeBackoffDelayMs } from './api';
import type {
  ExamConfigDoc,
  ExamReceiptDoc,
  ExamResultPayload,
  ExamSessionDoc,
  LastTransitionRecord,
  LeaderboardEntry,
  RecoveredRollState,
  SessionAnswerDoc,
  StoredOption,
  SubmissionDocument,
} from '../types';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function isTransientFirestoreError(error: unknown): boolean {
  const code = (error as { code?: string })?.code || '';
  if (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'aborted' ||
    code === 'resource-exhausted' ||
    code === 'internal' ||
    code === 'unknown'
  ) {
    return true;
  }
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    if (
      msg.includes('offline') ||
      msg.includes('network') ||
      msg.includes('failed to get document because the client is offline') ||
      msg.includes('transport') ||
      msg.includes('timeout')
    ) {
      return true;
    }
  }
  return false;
}

export interface BackoffOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  onRetry?: (attempt: number, delayMs: number, reason: string) => void;
}

export async function withExponentialBackoff<T>(
  operation: () => Promise<T>,
  options: BackoffOptions = {}
): Promise<T> {
  const {
    maxRetries = 4,
    baseDelayMs = 600,
    maxDelayMs = 8000,
    onRetry,
  } = options;

  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (error) {
      if (!isTransientFirestoreError(error) || attempt >= maxRetries) {
        throw error;
      }
      attempt += 1;
      const delayMs = computeBackoffDelayMs(attempt, baseDelayMs, maxDelayMs);
      const reason =
        typeof navigator !== 'undefined' && !navigator.onLine
          ? 'Device offline'
          : 'Temporary Firestore connection issue';
      onRetry?.(attempt, delayMs, reason);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return false;
  }
}

void testConnection();

export async function checkRollLockExists(rollNumber: string): Promise<boolean> {
  const path = `rollLocks/${rollNumber}`;
  try {
    const snap = await withExponentialBackoff(() =>
      getDocFromServer(doc(db, 'rollLocks', rollNumber))
    );
    return snap.exists();
  } catch (error) {
    const code = (error as { code?: string })?.code || '';
    if (code === 'permission-denied') {
      handleFirestoreError(error, OperationType.GET, path);
    }
    throw error;
  }
}

export async function recoverRollStatusFromFirestore(
  rollNumber: string,
  backoffOptions?: BackoffOptions
): Promise<RecoveredRollState> {
  const path = `examSessions/${rollNumber}`;
  try {
    const [lockSnap, receiptSnap, sessionSnap] = await withExponentialBackoff(
      () =>
        Promise.all([
          getDocFromServer(doc(db, 'rollLocks', rollNumber)),
          getDocFromServer(doc(db, 'examReceipts', rollNumber)),
          getDocFromServer(doc(db, 'examSessions', rollNumber)),
        ]),
      backoffOptions
    );

    if (lockSnap.exists() || receiptSnap.exists()) {
      return {
        status: 'completed',
        receipt: receiptSnap.exists()
          ? (receiptSnap.data() as ExamReceiptDoc)
          : null,
      };
    }

    if (sessionSnap.exists()) {
      const session = sessionSnap.data() as ExamSessionDoc;
      if (session.status === 'completed') {
        return { status: 'completed', receipt: null };
      }

      const qCount = Math.max(1, session.selections?.length || 10);
      // Load individual persisted question answers using single-doc gets
      const answerSnaps = await withExponentialBackoff(
        () =>
          Promise.all(
            Array.from({ length: qCount }, (_, idx) =>
              getDocFromServer(
                doc(db, 'examSessions', rollNumber, 'answers', `q${idx + 1}`)
              )
            )
          ),
        backoffOptions
      );

      const answersByQuestionId: Record<string, SessionAnswerDoc> = {};
      for (const snap of answerSnaps) {
        if (snap.exists()) {
          const data = snap.data() as SessionAnswerDoc;
          answersByQuestionId[data.questionId] = data;
        }
      }

      return {
        status: 'in_progress',
        session,
        answersByQuestionId,
      };
    }

    return { status: 'none' };
  } catch (error) {
    const code = (error as { code?: string })?.code || '';
    if (code === 'permission-denied') {
      handleFirestoreError(error, OperationType.GET, path);
    }
    throw error;
  }
}

export async function createExamSessionTransaction(
  params: {
    rollNumber: string;
    sessionId: string;
    sessionToken: string;
    selections: StoredOption[];
    timeSpentMs: number[];
    locked: boolean[];
    idempotencyKey: string;
  },
  backoffOptions?: BackoffOptions
): Promise<{ created: boolean; existingSession?: ExamSessionDoc }> {
  const path = `examSessions/${params.rollNumber}`;
  try {
    return await withExponentialBackoff(
      () =>
        runTransaction(db, async (tx) => {
          const lockRef = doc(db, 'rollLocks', params.rollNumber);
          const sessionRef = doc(db, 'examSessions', params.rollNumber);

          const [lockSnap, sessionSnap] = await Promise.all([
            tx.get(lockRef),
            tx.get(sessionRef),
          ]);

          if (lockSnap.exists()) {
            throw new Error('ALREADY_SUBMITTED');
          }

          if (sessionSnap.exists()) {
            const existing = sessionSnap.data() as ExamSessionDoc;
            if (existing.status === 'completed') {
              throw new Error('ALREADY_SUBMITTED');
            }
            return { created: false, existingSession: existing };
          }

          tx.set(sessionRef, {
            rollNumber: params.rollNumber,
            sessionId: params.sessionId,
            status: 'in_progress',
            activeIndex: 0,
            startedAt: serverTimestamp(),
            activeEnteredAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            selections: params.selections,
            timeSpentMs: params.timeSpentMs,
            locked: params.locked,
            sessionToken: params.sessionToken,
            lastIdempotencyKey: params.idempotencyKey,
          });

          return { created: true };
        }),
      backoffOptions
    );
  } catch (error) {
    const code = (error as { code?: string })?.code || '';
    if (code === 'permission-denied') {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
    throw error;
  }
}

export async function persistNavigationTransaction(
  params: {
    rollNumber: string;
    activeIndex: number;
    selections: StoredOption[];
    timeSpentMs: number[];
    locked: boolean[];
    sessionToken: string;
    idempotencyKey: string;
    transition: LastTransitionRecord;
  },
  backoffOptions?: BackoffOptions
): Promise<{ idempotentReplay: boolean }> {
  const path = `examSessions/${params.rollNumber}`;
  try {
    return await withExponentialBackoff(
      () =>
        runTransaction(db, async (tx) => {
          const sessionRef = doc(db, 'examSessions', params.rollNumber);
          const idempRef = doc(
            db,
            'examSessions',
            params.rollNumber,
            'idempotency',
            params.idempotencyKey
          );
          const answerRef = doc(
            db,
            'examSessions',
            params.rollNumber,
            'answers',
            params.transition.questionId
          );

          const [sessionSnap, idempSnap, answerSnap] = await Promise.all([
            tx.get(sessionRef),
            tx.get(idempRef),
            tx.get(answerRef),
          ]);

          if (idempSnap.exists()) {
            return { idempotentReplay: true };
          }

          if (!sessionSnap.exists()) {
            throw new Error('SESSION_NOT_FOUND');
          }

          const existingSession = sessionSnap.data() as ExamSessionDoc;
          if (existingSession.status === 'completed') {
            return { idempotentReplay: true };
          }

          tx.set(idempRef, {
            key: params.idempotencyKey,
            questionIndex: params.transition.questionIndex,
            createdAt: serverTimestamp(),
          });

          if (!answerSnap.exists()) {
            tx.set(answerRef, {
              rollNumber: params.rollNumber,
              questionIndex: params.transition.questionIndex,
              questionId: params.transition.questionId,
              selectedOption: params.transition.selectedOption,
              timeSpentMs: params.transition.timeSpentMs,
              locked: params.transition.locked,
              idempotencyKey: params.idempotencyKey,
              updatedAt: serverTimestamp(),
            });
          } else if ((answerSnap.data() as SessionAnswerDoc).locked === false) {
            tx.update(answerRef, {
              selectedOption: params.transition.selectedOption,
              timeSpentMs: params.transition.timeSpentMs,
              locked: params.transition.locked,
              idempotencyKey: params.idempotencyKey,
              updatedAt: serverTimestamp(),
            });
          }

          tx.update(sessionRef, {
            status: 'in_progress',
            activeIndex: params.activeIndex,
            activeEnteredAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            selections: params.selections,
            timeSpentMs: params.timeSpentMs,
            locked: params.locked,
            sessionToken: params.sessionToken,
            lastIdempotencyKey: params.idempotencyKey,
          });

          return { idempotentReplay: false };
        }),
      backoffOptions
    );
  } catch (error) {
    const code = (error as { code?: string })?.code || '';
    if (code === 'permission-denied') {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
    throw error;
  }
}

export async function saveExamSubmissionAtomic(
  params: {
    result: ExamResultPayload;
    completionToken: string;
    idempotencyKey: string;
    finalTransition?: LastTransitionRecord;
    finalSelections?: StoredOption[];
    finalTimeSpentMs?: number[];
    finalLocked?: boolean[];
  },
  backoffOptions?: BackoffOptions
): Promise<void> {
  const { result, completionToken, idempotencyKey } = params;
  const rollNumber = result.rollNumber;
  const path = `submissions/${rollNumber}`;

  try {
    await withExponentialBackoff(
      () =>
        runTransaction(db, async (tx) => {
          const lockRef = doc(db, 'rollLocks', rollNumber);
          const submissionRef = doc(db, 'submissions', rollNumber);
          const receiptRef = doc(db, 'examReceipts', rollNumber);
          const sessionRef = doc(db, 'examSessions', rollNumber);
          const idempRef = doc(
            db,
            'examSessions',
            rollNumber,
            'idempotency',
            idempotencyKey
          );
          const answerRef = params.finalTransition
            ? doc(
                db,
                'examSessions',
                rollNumber,
                'answers',
                params.finalTransition.questionId
              )
            : null;

          const [lockSnap, receiptSnap, sessionSnap, idempSnap] =
            await Promise.all([
              tx.get(lockRef),
              tx.get(receiptRef),
              tx.get(sessionRef),
              tx.get(idempRef),
            ]);
          const answerSnap = answerRef ? await tx.get(answerRef) : null;

          if (lockSnap.exists() || receiptSnap.exists()) {
            throw new Error('ALREADY_SUBMITTED');
          }

          const canonicalAnswers = result.answers.map((a) => ({
            questionIndex: a.questionIndex,
            questionId: a.questionId,
            selectedOption: a.selectedOption,
            timeTaken: a.timeTaken,
            isCorrect: a.isCorrect,
            marks: a.marks,
          }));

          const baseSubmissionDoc = {
            rollNumber: result.rollNumber,
            submittedAt: serverTimestamp(),
            totalScore: result.totalScore,
            correctCount: result.correctCount,
            incorrectCount: result.incorrectCount,
            unansweredCount: result.unansweredCount,
            totalTimeTaken: result.totalTimeTaken,
            averageTimePerQuestion: result.averageTimePerQuestion,
            answers: canonicalAnswers,
            integrityToken: result.integrityToken,
          };

          tx.set(lockRef, {
            rollNumber,
            submittedAt: serverTimestamp(),
          });

          tx.set(submissionRef, baseSubmissionDoc);

          tx.set(receiptRef, {
            ...baseSubmissionDoc,
            completionToken,
          });

          const leaderboardRef = doc(db, 'leaderboard', rollNumber);
          tx.set(leaderboardRef, {
            rollNumber: result.rollNumber,
            totalScore: result.totalScore,
            correctCount: result.correctCount,
            totalTimeTaken: result.totalTimeTaken,
            averageTimePerQuestion: result.averageTimePerQuestion,
            approvedAt: serverTimestamp(),
            approvedBy: 'auto',
          });

          if (sessionSnap.exists()) {
            const sessionData = sessionSnap.data() as ExamSessionDoc;
            if (sessionData.status === 'in_progress') {
              if (!idempSnap.exists()) {
                tx.set(idempRef, {
                  key: idempotencyKey,
                  questionIndex:
                    params.finalTransition?.questionIndex ?? sessionData.activeIndex,
                  createdAt: serverTimestamp(),
                });
              }

              if (params.finalTransition && answerRef) {
                if (!answerSnap || !answerSnap.exists()) {
                  tx.set(answerRef, {
                    rollNumber,
                    questionIndex: params.finalTransition.questionIndex,
                    questionId: params.finalTransition.questionId,
                    selectedOption: params.finalTransition.selectedOption,
                    timeSpentMs: params.finalTransition.timeSpentMs,
                    locked: params.finalTransition.locked,
                    idempotencyKey,
                    updatedAt: serverTimestamp(),
                  });
                } else if ((answerSnap.data() as SessionAnswerDoc).locked === false) {
                  tx.update(answerRef, {
                    selectedOption: params.finalTransition.selectedOption,
                    timeSpentMs: params.finalTransition.timeSpentMs,
                    locked: params.finalTransition.locked,
                    idempotencyKey,
                    updatedAt: serverTimestamp(),
                  });
                }
              }

              tx.update(sessionRef, {
                status: 'completed',
                activeIndex: sessionData.activeIndex,
                activeEnteredAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
                selections: params.finalSelections ?? sessionData.selections,
                timeSpentMs: params.finalTimeSpentMs ?? sessionData.timeSpentMs,
                locked: params.finalLocked ?? sessionData.locked,
                sessionToken: sessionData.sessionToken,
                lastIdempotencyKey: idempotencyKey,
              });
            }
          }
        }),
      backoffOptions
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'ALREADY_SUBMITTED') {
      throw error;
    }
    const code = (error as { code?: string })?.code || '';
    if (code === 'permission-denied') {
      try {
        const lockSnap = await getDocFromServer(doc(db, 'rollLocks', rollNumber));
        if (lockSnap.exists()) {
          throw new Error('ALREADY_SUBMITTED');
        }
      } catch (inner) {
        if (inner instanceof Error && inner.message === 'ALREADY_SUBMITTED') {
          throw inner;
        }
      }

      // Fallback: isolate atomic submission (rollLocks + submissions + examReceipts)
      // in case examSessions/answers/idempotency rules rejected session cleanup.
      try {
        await runTransaction(db, async (tx) => {
          const lockRef = doc(db, 'rollLocks', rollNumber);
          const submissionRef = doc(db, 'submissions', rollNumber);
          const receiptRef = doc(db, 'examReceipts', rollNumber);
          const [lockSnap, receiptSnap] = await Promise.all([
            tx.get(lockRef),
            tx.get(receiptRef),
          ]);
          if (lockSnap.exists() || receiptSnap.exists()) {
            throw new Error('ALREADY_SUBMITTED');
          }
          const canonicalAnswers = result.answers.map((a) => ({
            questionIndex: a.questionIndex,
            questionId: a.questionId,
            selectedOption: a.selectedOption,
            timeTaken: a.timeTaken,
            isCorrect: a.isCorrect,
            marks: a.marks,
          }));
          const baseSubmissionDoc = {
            rollNumber: result.rollNumber,
            submittedAt: serverTimestamp(),
            totalScore: result.totalScore,
            correctCount: result.correctCount,
            incorrectCount: result.incorrectCount,
            unansweredCount: result.unansweredCount,
            totalTimeTaken: result.totalTimeTaken,
            averageTimePerQuestion: result.averageTimePerQuestion,
            answers: canonicalAnswers,
            integrityToken: result.integrityToken,
          };
          tx.set(lockRef, {
            rollNumber,
            submittedAt: serverTimestamp(),
          });
          tx.set(submissionRef, baseSubmissionDoc);
          tx.set(receiptRef, {
            ...baseSubmissionDoc,
            completionToken,
          });

          const leaderboardRef = doc(db, 'leaderboard', rollNumber);
          tx.set(leaderboardRef, {
            rollNumber: result.rollNumber,
            totalScore: result.totalScore,
            correctCount: result.correctCount,
            totalTimeTaken: result.totalTimeTaken,
            averageTimePerQuestion: result.averageTimePerQuestion,
            approvedAt: serverTimestamp(),
            approvedBy: 'auto',
          });
        });
        return;
      } catch (fallbackErr) {
        if (fallbackErr instanceof Error && fallbackErr.message === 'ALREADY_SUBMITTED') {
          throw fallbackErr;
        }
        handleFirestoreError(fallbackErr, OperationType.WRITE, path);
      }
    }
    throw error;
  }
}

export function subscribeExamConfig(
  onUpdate: (config: ExamConfigDoc) => void
): Unsubscribe {
  const path = 'examConfig/settings';
  return onSnapshot(
    doc(db, 'examConfig', 'settings'),
    (snap) => {
      if (!snap.exists()) {
        onUpdate({ revealCorrectAnswers: false });
      } else {
        onUpdate(snap.data() as ExamConfigDoc);
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

export async function setRevealCorrectAnswers(
  revealCorrectAnswers: boolean,
  updatedBy: string
): Promise<void> {
  const path = 'examConfig/settings';
  try {
    await setDoc(doc(db, 'examConfig', 'settings'), {
      revealCorrectAnswers,
      updatedAt: serverTimestamp(),
      updatedBy: updatedBy.slice(0, 128),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeSubmissions(
  onData: (submissions: SubmissionDocument[]) => void,
  onPermissionError: (err: Error) => void
): Unsubscribe {
  const path = 'submissions';
  const q = query(collection(db, 'submissions'), orderBy('submittedAt', 'desc'));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: SubmissionDocument[] = snapshot.docs.map(
        (d) => d.data() as SubmissionDocument
      );
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onPermissionError(
          wrapped instanceof Error ? wrapped : new Error(String(wrapped))
        );
      }
    }
  );
}

export function subscribePublicLeaderboard(
  onData: (entries: LeaderboardEntry[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = 'leaderboard';
  return onSnapshot(
    collection(db, 'leaderboard'),
    (snapshot) => {
      const entries: LeaderboardEntry[] = snapshot.docs.map(
        (d) => d.data() as LeaderboardEntry
      );
      entries.sort((a, b) => {
        if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
        if (a.totalTimeTaken !== b.totalTimeTaken) {
          return a.totalTimeTaken - b.totalTimeTaken;
        }
        return a.rollNumber.localeCompare(b.rollNumber);
      });
      onData(entries);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError) {
          onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      }
    }
  );
}

export async function approveLeaderboardEntries(
  submissions: SubmissionDocument[],
  approvedBy: string
): Promise<void> {
  if (submissions.length === 0) return;
  const path = 'leaderboard';
  try {
    const chunkSize = 400;
    for (let i = 0; i < submissions.length; i += chunkSize) {
      const chunk = submissions.slice(i, i + chunkSize);
      const batch = writeBatch(db);
      for (const sub of chunk) {
        batch.set(doc(db, 'leaderboard', sub.rollNumber), {
          rollNumber: sub.rollNumber,
          totalScore: sub.totalScore,
          correctCount: sub.correctCount,
          totalTimeTaken: sub.totalTimeTaken,
          averageTimePerQuestion: sub.averageTimePerQuestion,
          approvedAt: serverTimestamp(),
          approvedBy: approvedBy.slice(0, 128),
        });
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeLeaderboardEntry(rollNumber: string): Promise<void> {
  const path = `leaderboard/${rollNumber}`;
  try {
    await deleteDoc(doc(db, 'leaderboard', rollNumber));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

async function deleteRefsInChunks(refs: DocumentReference[]): Promise<void> {
  const chunkSize = 400;
  for (let i = 0; i < refs.length; i += chunkSize) {
    const batch = writeBatch(db);
    for (const ref of refs.slice(i, i + chunkSize)) {
      batch.delete(ref);
    }
    await batch.commit();
  }
}

export async function deleteSubmissionAtomic(rollNumber: string): Promise<void> {
  const path = `submissions/${rollNumber}`;
  try {
    const [answersSnap, idempSnap] = await Promise.all([
      getDocs(collection(db, 'examSessions', rollNumber, 'answers')).catch(
        () => null
      ),
      getDocs(collection(db, 'examSessions', rollNumber, 'idempotency')).catch(
        () => null
      ),
    ]);

    const refs: DocumentReference[] = [
      doc(db, 'submissions', rollNumber),
      doc(db, 'rollLocks', rollNumber),
      doc(db, 'leaderboard', rollNumber),
      doc(db, 'examReceipts', rollNumber),
      doc(db, 'examSessions', rollNumber),
      ...(answersSnap ? answersSnap.docs.map((d) => d.ref) : []),
      ...(idempSnap ? idempSnap.docs.map((d) => d.ref) : []),
    ];

    await deleteRefsInChunks(refs);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function resetAllExamDataAtomic(adminEmail: string): Promise<void> {
  const path = 'submissions';
  try {
    const [subsSnap, locksSnap, lbSnap, receiptsSnap, sessionsSnap] =
      await Promise.all([
        getDocs(collection(db, 'submissions')),
        getDocs(collection(db, 'rollLocks')),
        getDocs(collection(db, 'leaderboard')),
        getDocs(collection(db, 'examReceipts')),
        getDocs(collection(db, 'examSessions')),
      ]);

    const subRefs: DocumentReference[] = [];
    for (const sessionDoc of sessionsSnap.docs) {
      const [ansSnap, idempSnap] = await Promise.all([
        getDocs(collection(db, 'examSessions', sessionDoc.id, 'answers')),
        getDocs(collection(db, 'examSessions', sessionDoc.id, 'idempotency')),
      ]);
      subRefs.push(
        ...ansSnap.docs.map((d) => d.ref),
        ...idempSnap.docs.map((d) => d.ref)
      );
    }

    const refs: DocumentReference[] = [
      ...subRefs,
      ...sessionsSnap.docs.map((d) => d.ref),
      ...receiptsSnap.docs.map((d) => d.ref),
      ...subsSnap.docs.map((d) => d.ref),
      ...locksSnap.docs.map((d) => d.ref),
      ...lbSnap.docs.map((d) => d.ref),
    ];

    await deleteRefsInChunks(refs);

    await setDoc(doc(db, 'examConfig', 'settings'), {
      revealCorrectAnswers: false,
      updatedAt: serverTimestamp(),
      updatedBy: adminEmail.slice(0, 128),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
