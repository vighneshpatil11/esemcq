import { useCallback, useEffect, useState } from 'react';
import { AdminDashboard } from './components/AdminDashboard';
import { EntryScreen } from './components/EntryScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ExamScreen, type ActiveQuestionState } from './components/ExamScreen';
import { LeaderboardView } from './components/LeaderboardView';
import { ResultsScreen, type SaveSyncStatus } from './components/ResultsScreen';
import { fetchJsonWithRetry, generateIdempotencyKey } from './lib/api';
import {
  createExamSessionTransaction,
  persistNavigationTransaction,
  recoverRollStatusFromFirestore,
  saveExamSubmissionAtomic,
} from './lib/firebase';
import type {
  ExamReceiptDoc,
  ExamResultPayload,
  ExamSessionDoc,
  ServerQuestionPayload,
  StoredOption,
  SyncStatus,
} from './types';

// Minimal local hint ONLY to identify which rollNumber to recover from Firestore on reload
const ACTIVE_ROLL_HINT_KEY = 'apexeval_roll_hint_v3';

// Clean up any legacy pre-Firestore localStorage keys
try {
  localStorage.removeItem('apexeval_active_session_v1');
  localStorage.removeItem('apexeval_completed_receipt_v1');
  localStorage.removeItem('apexeval_pending_sync_v1');
  localStorage.removeItem('apexeval_active_session_v2');
  localStorage.removeItem('apexeval_completed_receipt_v2');
  localStorage.removeItem('apexeval_pending_sync_v2');
} catch {
  // Ignore storage access errors
}

function saveRollHint(rollNumber: string): void {
  try {
    localStorage.setItem(ACTIVE_ROLL_HINT_KEY, rollNumber);
  } catch {
    // Ignore storage errors
  }
}

function readRollHint(): string | null {
  try {
    const val = localStorage.getItem(ACTIVE_ROLL_HINT_KEY);
    return val && /^[0-9]{5}$/.test(val) ? val : null;
  } catch {
    return null;
  }
}

function clearRollHint(): void {
  try {
    localStorage.removeItem(ACTIVE_ROLL_HINT_KEY);
  } catch {
    // Ignore storage errors
  }
}

type AppRoute = 'exam' | 'leaderboard' | 'admin';
type ExamPhase = 'entry' | 'active' | 'results';

function resolveRouteFromPath(pathname: string): AppRoute {
  if (pathname.startsWith('/admin')) return 'admin';
  if (pathname.startsWith('/leaderboard')) return 'leaderboard';
  return 'exam';
}

function toActiveQuestionState(data: ServerQuestionPayload): ActiveQuestionState | null {
  if (
    !data.sessionId ||
    !data.sessionToken ||
    !data.rollNumber ||
    !data.question ||
    !Array.isArray(data.progress) ||
    typeof data.questionIndex !== 'number'
  ) {
    return null;
  }

  return {
    sessionId: data.sessionId,
    sessionToken: data.sessionToken,
    rollNumber: data.rollNumber,
    questionIndex: data.questionIndex,
    totalQuestions: data.totalQuestions ?? 10,
    question: data.question,
    remainingMs: data.remainingMs ?? 30_000,
    locked: Boolean(data.locked),
    progress: data.progress,
  };
}

function AppContent() {
  const [route, setRoute] = useState<AppRoute>(() =>
    resolveRouteFromPath(window.location.pathname)
  );
  const [phase, setPhase] = useState<ExamPhase>('entry');
  const [isRestoring, setIsRestoring] = useState(true);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'synced'
  );
  const [syncDetail, setSyncDetail] = useState<string | null>(null);

  const [questionState, setQuestionState] = useState<ActiveQuestionState | null>(
    null
  );
  const [finalResult, setFinalResult] = useState<ExamResultPayload | null>(null);
  const [completionToken, setCompletionToken] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveSyncStatus>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    const handlePopState = () => {
      setRoute(resolveRouteFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setSyncStatus((prev) => (prev === 'offline' ? 'synced' : prev));
      setSyncDetail(null);
    };
    const handleOffline = () => {
      setIsOnline(false);
      setSyncStatus('offline');
      setSyncDetail('Offline');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const navigateTo = useCallback((nextRoute: AppRoute) => {
    const targetPath =
      nextRoute === 'admin'
        ? '/admin'
        : nextRoute === 'leaderboard'
        ? '/leaderboard'
        : '/';
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRoute(nextRoute);
  }, []);

  const openReceipt = useCallback((receipt: ExamReceiptDoc) => {
    saveRollHint(receipt.rollNumber);
    setFinalResult({
      rollNumber: receipt.rollNumber,
      totalScore: receipt.totalScore,
      correctCount: receipt.correctCount,
      incorrectCount: receipt.incorrectCount,
      unansweredCount: receipt.unansweredCount,
      totalTimeTaken: receipt.totalTimeTaken,
      averageTimePerQuestion: receipt.averageTimePerQuestion,
      answers: receipt.answers,
      integrityToken: receipt.integrityToken,
    });
    setCompletionToken(receipt.completionToken);
    setSaveStatus('saved');
    setSaveError(null);
    setSyncStatus('synced');
    setPhase('results');
  }, []);

  const finalizeAndPersistCompletion = useCallback(
    async (data: ServerQuestionPayload, idempotencyKey: string) => {
      if (!data.result || !data.completionToken) {
        throw new Error('Incomplete submission response from server.');
      }
      setSyncStatus('syncing');
      setSyncDetail('Confirming Firestore persistence...');

      try {
        await saveExamSubmissionAtomic(
          {
            result: data.result,
            completionToken: data.completionToken,
            idempotencyKey,
            finalTransition: data.lastTransition,
            finalSelections: data.selections,
            finalTimeSpentMs: data.timeSpentMs,
            finalLocked: data.lockedList,
          },
          {
            maxRetries: 4,
            onRetry: (attempt, delayMs) => {
              setSyncStatus('retrying');
              setSyncDetail(
                `Retrying save (#${attempt} in ${(delayMs / 1000).toFixed(1)}s)`
              );
            },
          }
        );
      } catch (err) {
        if (!(err instanceof Error && err.message === 'ALREADY_SUBMITTED')) {
          setSyncStatus('error');
          throw err;
        }
      }

      // Transition ONLY after Firestore confirms persistence
      saveRollHint(data.result.rollNumber);
      setFinalResult(data.result);
      setCompletionToken(data.completionToken);
      setSaveStatus('saved');
      setSaveError(null);
      setSyncStatus('synced');
      setSyncDetail(null);
      setPhase('results');
    },
    []
  );

  const recoverSessionFromDoc = useCallback(
    async (session: ExamSessionDoc) => {
      setSyncStatus('syncing');
      setSyncDetail('Restoring session...');

      const data = await fetchJsonWithRetry<ServerQuestionPayload>(
        '/api/exam/recover',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionToken: session.sessionToken }),
        },
        {
          maxRetries: 4,
          onRetry: (attempt, delayMs) => {
            setSyncStatus('retrying');
            setSyncDetail(`Retrying recover (#${attempt} in ${(delayMs / 1000).toFixed(1)}s)`);
          },
        }
      );

      if (data.completed && data.result) {
        await finalizeAndPersistCompletion(
          data,
          generateIdempotencyKey('recover_fin')
        );
        return;
      }

      const active = toActiveQuestionState(data);
      if (!active) {
        throw new Error(data.error || 'Unable to restore session state.');
      }

      saveRollHint(active.rollNumber);
      setQuestionState(active);
      setSyncStatus('synced');
      setSyncDetail(null);
      setPhase('active');
    },
    [finalizeAndPersistCompletion]
  );

  const recoverByRollNumber = useCallback(
    async (rollNumber: string) => {
      const recovered = await recoverRollStatusFromFirestore(rollNumber);
      if (recovered.status === 'completed') {
        if (recovered.receipt) {
          openReceipt(recovered.receipt);
        } else {
          clearRollHint();
          setPhase('entry');
        }
        return;
      }
      if (recovered.status === 'in_progress') {
        await recoverSessionFromDoc(recovered.session);
        return;
      }
      clearRollHint();
      setPhase('entry');
    },
    [openReceipt, recoverSessionFromDoc]
  );

  // Automatic Firestore-backed recovery on page reload / revisit
  useEffect(() => {
    let cancelled = false;

    const runInitialRecovery = async () => {
      const hintedRoll = readRollHint();
      if (!hintedRoll) {
        if (!cancelled) setIsRestoring(false);
        return;
      }

      try {
        await recoverByRollNumber(hintedRoll);
      } catch {
        if (!cancelled) {
          setPhase('entry');
        }
      } finally {
        if (!cancelled) {
          setIsRestoring(false);
        }
      }
    };

    void runInitialRecovery();
    return () => {
      cancelled = true;
    };
  }, [recoverByRollNumber]);

  const handleStartExam = async (normalizedRoll: string) => {
    const existing = await recoverRollStatusFromFirestore(normalizedRoll);
    if (existing.status === 'completed' && existing.receipt) {
      openReceipt(existing.receipt);
      return;
    }
    if (existing.status === 'in_progress') {
      await recoverSessionFromDoc(existing.session);
      return;
    }

    const startIdempKey = generateIdempotencyKey('start');
    setSyncStatus('syncing');
    setSyncDetail('Creating session...');

    const data = await fetchJsonWithRetry<ServerQuestionPayload>(
      '/api/exam/start',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rollNumber: normalizedRoll,
          idempotencyKey: startIdempKey,
        }),
      },
      {
        maxRetries: 3,
        onRetry: (attempt, delayMs) => {
          setSyncStatus('retrying');
          setSyncDetail(`Retry #${attempt} (${(delayMs / 1000).toFixed(1)}s)`);
        },
      }
    );

    const active = toActiveQuestionState(data);
    if (!active || !data.selections || !data.timeSpentMs || !data.lockedList) {
      setSyncStatus('error');
      throw new Error(data.error || 'Unable to start examination.');
    }

    const txRes = await createExamSessionTransaction(
      {
        rollNumber: active.rollNumber,
        sessionId: active.sessionId,
        sessionToken: active.sessionToken,
        selections: data.selections,
        timeSpentMs: data.timeSpentMs,
        locked: data.lockedList,
        idempotencyKey: startIdempKey,
      },
      {
        maxRetries: 4,
        onRetry: (attempt, delayMs) => {
          setSyncStatus('retrying');
          setSyncDetail(`Firestore retry #${attempt} (${(delayMs / 1000).toFixed(1)}s)`);
        },
      }
    );

    if (!txRes.created && txRes.existingSession) {
      await recoverSessionFromDoc(txRes.existingSession);
      return;
    }

    saveRollHint(active.rollNumber);
    setQuestionState(active);
    setSyncStatus('synced');
    setSyncDetail(null);
    setPhase('active');
  };

  const handleNavigateQuestion = async (params: {
    sessionToken: string;
    targetIndex: number;
    selectedOption: StoredOption;
    reason: 'manual' | 'timeout';
    idempotencyKey: string;
  }) => {
    setSyncStatus('syncing');
    setSyncDetail('Saving answer...');

    const data = await fetchJsonWithRetry<ServerQuestionPayload>(
      '/api/exam/navigate',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      },
      {
        maxRetries: 2,
        onRetry: (attempt, delayMs) => {
          setSyncStatus('retrying');
          setSyncDetail(`Server retry #${attempt} (${(delayMs / 1000).toFixed(1)}s)`);
        },
      }
    );

    if (data.completed && data.result) {
      await finalizeAndPersistCompletion(data, params.idempotencyKey);
      return;
    }

    const active = toActiveQuestionState(data);
    if (
      !active ||
      !data.selections ||
      !data.timeSpentMs ||
      !data.lockedList ||
      !data.lastTransition
    ) {
      throw new Error(data.error || 'Invalid navigation response.');
    }

    await persistNavigationTransaction(
      {
        rollNumber: active.rollNumber,
        activeIndex: active.questionIndex,
        selections: data.selections,
        timeSpentMs: data.timeSpentMs,
        locked: data.lockedList,
        sessionToken: active.sessionToken,
        idempotencyKey: params.idempotencyKey,
        transition: data.lastTransition,
      },
      {
        maxRetries: 3,
        onRetry: (attempt, delayMs) => {
          setSyncStatus('retrying');
          setSyncDetail(`Firestore retry #${attempt} (${(delayMs / 1000).toFixed(1)}s)`);
        },
      }
    );

    setQuestionState(active);
    setSyncStatus('synced');
    setSyncDetail(null);
    setPhase('active');
  };

  const handleFinishExam = async (params: {
    sessionToken: string;
    selectedOption: StoredOption;
    idempotencyKey: string;
  }) => {
    setSyncStatus('syncing');
    setSyncDetail('Submitting exam...');

    const data = await fetchJsonWithRetry<ServerQuestionPayload>(
      '/api/exam/finish',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      },
      {
        maxRetries: 2,
        onRetry: (attempt, delayMs) => {
          setSyncStatus('retrying');
          setSyncDetail(`Server retry #${attempt} (${(delayMs / 1000).toFixed(1)}s)`);
        },
      }
    );

    await finalizeAndPersistCompletion(data, params.idempotencyKey);
  };

  if (route === 'admin') {
    return (
      <AdminDashboard
        onBackToExam={() => navigateTo('exam')}
        onNavigateLeaderboard={() => navigateTo('leaderboard')}
      />
    );
  }

  if (route === 'leaderboard') {
    return (
      <LeaderboardView
        highlightRoll={finalResult?.rollNumber ?? null}
        onBack={() => navigateTo('exam')}
        onNavigateAdmin={() => navigateTo('admin')}
      />
    );
  }

  if (isRestoring) {
    return (
      <div className="h-[100dvh] w-full bg-slate-50 flex items-center justify-center p-4">
        <p className="text-sm font-medium text-slate-500">
          Checking session in Firestore...
        </p>
      </div>
    );
  }

  if (phase === 'active' && questionState) {
    return (
      <ExamScreen
        questionState={questionState}
        syncStatus={syncStatus}
        syncDetail={syncDetail}
        onNavigateQuestion={handleNavigateQuestion}
        onFinishExam={handleFinishExam}
        onSyncResyncNeeded={recoverByRollNumber}
      />
    );
  }

  if (phase === 'results' && finalResult) {
    return (
      <ResultsScreen
        result={finalResult}
        completionToken={completionToken}
        saveStatus={saveStatus}
        saveError={saveError}
        onRetrySave={async () => {
          if (!finalResult || !completionToken) return;
          await saveExamSubmissionAtomic({
            result: finalResult,
            completionToken,
            idempotencyKey: generateIdempotencyKey('retry_fin'),
          });
        }}
        onNavigateLeaderboard={() => navigateTo('leaderboard')}
        onNavigateAdmin={() => navigateTo('admin')}
      />
    );
  }

  return (
    <EntryScreen
      onStartExam={handleStartExam}
      onRecoverSession={recoverSessionFromDoc}
      onOpenRecoveredReceipt={openReceipt}
      onNavigateLeaderboard={() => navigateTo('leaderboard')}
      onNavigateAdmin={() => navigateTo('admin')}
      isOnline={isOnline}
    />
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
