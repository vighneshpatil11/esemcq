import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CloudCheck,
  Lock,
  RefreshCw,
  WifiOff,
} from 'lucide-react';
import {
  ApiRequestError,
  computeBackoffDelayMs,
  generateIdempotencyKey,
} from '../lib/api';
import type {
  OptionKey,
  PublicQuestion,
  QuestionProgress,
  StoredOption,
  SyncStatus,
} from '../types';

const QUESTION_DURATION_MS = 30_000;
const OPTION_KEYS: OptionKey[] = ['A', 'B', 'C', 'D'];

export interface ActiveQuestionState {
  sessionId: string;
  sessionToken: string;
  rollNumber: string;
  questionIndex: number;
  totalQuestions: number;
  question: PublicQuestion;
  remainingMs: number;
  locked: boolean;
  progress: QuestionProgress[];
}

interface ExamScreenProps {
  questionState: ActiveQuestionState;
  syncStatus: SyncStatus;
  syncDetail: string | null;
  onNavigateQuestion: (params: {
    sessionToken: string;
    targetIndex: number;
    selectedOption: StoredOption;
    reason: 'manual' | 'timeout';
    idempotencyKey: string;
  }) => Promise<void>;
  onFinishExam: (params: {
    sessionToken: string;
    selectedOption: StoredOption;
    idempotencyKey: string;
  }) => Promise<void>;
  onSyncResyncNeeded: (rollNumber: string) => Promise<void>;
}

export const ExamScreen: React.FC<ExamScreenProps> = ({
  questionState,
  syncStatus,
  syncDetail,
  onNavigateQuestion,
  onFinishExam,
  onSyncResyncNeeded,
}) => {
  const currentProgress = questionState.progress[questionState.questionIndex];
  const initialSelected: OptionKey | null =
    currentProgress && currentProgress.selectedOption !== 'NONE'
      ? currentProgress.selectedOption
      : null;

  const [selectedOption, setSelectedOption] = useState<OptionKey | null>(
    initialSelected
  );
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [isConfirmingFinal, setIsConfirmingFinal] = useState(false);
  const [networkWarning, setNetworkWarning] = useState<string | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(questionState.remainingMs);

  const deadlineEpochRef = useRef<number>(Date.now() + questionState.remainingMs);
  const activeSessionTokenRef = useRef<string>(questionState.sessionToken);
  const activeQuestionIndexRef = useRef<number>(questionState.questionIndex);
  const transitionTokenLockRef = useRef<string>('');
  const selectedOptionRef = useRef<OptionKey | null>(initialSelected);

  useEffect(() => {
    selectedOptionRef.current = selectedOption;
  }, [selectedOption]);

  // Sync timer and selection whenever server + Firestore confirm transition
  useEffect(() => {
    activeSessionTokenRef.current = questionState.sessionToken;
    activeQuestionIndexRef.current = questionState.questionIndex;
    deadlineEpochRef.current = questionState.locked
      ? Date.now()
      : Date.now() + questionState.remainingMs;
    setRemainingMs(questionState.locked ? 0 : questionState.remainingMs);

    const prog = questionState.progress[questionState.questionIndex];
    const restored: OptionKey | null =
      prog && prog.selectedOption !== 'NONE' ? prog.selectedOption : null;
    setSelectedOption(restored);
    selectedOptionRef.current = restored;
    setIsTransitioning(false);
    setIsConfirmingFinal(false);
    setNetworkWarning(null);
  }, [
    questionState.questionIndex,
    questionState.remainingMs,
    questionState.sessionToken,
    questionState.locked,
    questionState.progress,
  ]);

  const executeNavigate = useCallback(
    async (targetIndex: number, reason: 'manual' | 'timeout') => {
      const tokenSnapshot = activeSessionTokenRef.current;
      if (transitionTokenLockRef.current === tokenSnapshot) {
        return;
      }
      transitionTokenLockRef.current = tokenSnapshot;
      setIsTransitioning(true);
      setNetworkWarning(null);

      // Single stable idempotency key per logical navigation action
      const idempotencyKey = generateIdempotencyKey(`nav_q${activeQuestionIndexRef.current}`);
      const optionToSend: StoredOption = selectedOptionRef.current ?? 'NONE';
      let attempt = 0;

      while (true) {
        try {
          await onNavigateQuestion({
            sessionToken: tokenSnapshot,
            targetIndex,
            selectedOption: optionToSend,
            reason,
            idempotencyKey,
          });
          return;
        } catch (err) {
          const isSyncConflict =
            (err instanceof ApiRequestError && err.status === 409) ||
            (err instanceof Error &&
              (err.message.includes('409') || err.message.includes('Outdated')));
          if (isSyncConflict) {
            transitionTokenLockRef.current = '';
            setIsTransitioning(false);
            await onSyncResyncNeeded(questionState.rollNumber);
            return;
          }

          attempt += 1;
          const delayMs = computeBackoffDelayMs(attempt, 800, 8000);
          setNetworkWarning(
            navigator.onLine
              ? `Saving to Firestore — retrying (#${attempt} in ${(delayMs / 1000).toFixed(1)}s)...`
              : 'Offline — holding answer safely and retrying once reconnected...'
          );
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    },
    [onNavigateQuestion, onSyncResyncNeeded, questionState.rollNumber]
  );

  const executeFinish = useCallback(async () => {
    const tokenSnapshot = activeSessionTokenRef.current;
    if (transitionTokenLockRef.current === tokenSnapshot) {
      return;
    }
    transitionTokenLockRef.current = tokenSnapshot;
    setIsTransitioning(true);
    setIsConfirmingFinal(true);
    setNetworkWarning(null);

    const idempotencyKey = generateIdempotencyKey('finish');
    const optionToSend: StoredOption = selectedOptionRef.current ?? 'NONE';
    let attempt = 0;

    while (true) {
      try {
        await onFinishExam({
          sessionToken: tokenSnapshot,
          selectedOption: optionToSend,
          idempotencyKey,
        });
        return;
      } catch (err) {
        const isSyncConflict =
          (err instanceof ApiRequestError && err.status === 409) ||
          (err instanceof Error && err.message.includes('409'));
        if (isSyncConflict) {
          transitionTokenLockRef.current = '';
          setIsTransitioning(false);
          setIsConfirmingFinal(false);
          await onSyncResyncNeeded(questionState.rollNumber);
          return;
        }

        const errMsg = err instanceof Error ? err.message : String(err);
        if (errMsg.includes('Missing or insufficient permissions') || errMsg.includes('permission-denied')) {
          transitionTokenLockRef.current = '';
          setIsTransitioning(false);
          setIsConfirmingFinal(false);
          setNetworkWarning(errMsg);
          return;
        }

        attempt += 1;
        const delayMs = computeBackoffDelayMs(attempt, 800, 8000);
        setNetworkWarning(
          navigator.onLine
            ? `Confirming Firestore submission — retry #${attempt} in ${(delayMs / 1000).toFixed(1)}s...`
            : 'Offline — waiting to confirm submission in Firestore before finishing...'
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }, [onFinishExam, onSyncResyncNeeded, questionState.rollNumber]);

  // Timestamp-based countdown for unlocked questions
  useEffect(() => {
    if (questionState.locked) {
      setRemainingMs(0);
      return;
    }

    const syncRemaining = () => {
      const left = Math.max(0, deadlineEpochRef.current - Date.now());
      setRemainingMs(left);
      if (
        left <= 0 &&
        transitionTokenLockRef.current !== activeSessionTokenRef.current
      ) {
        void executeNavigate(activeQuestionIndexRef.current, 'timeout');
      }
    };

    syncRemaining();
    const intervalId = window.setInterval(syncRemaining, 100);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncRemaining();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', syncRemaining);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', syncRemaining);
    };
  }, [
    executeNavigate,
    questionState.locked,
    questionState.questionIndex,
    questionState.sessionToken,
  ]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTransitioning || questionState.locked) return;
      const upper = e.key.toUpperCase();
      if (upper === 'A' || e.key === '1') setSelectedOption('A');
      else if (upper === 'B' || e.key === '2') setSelectedOption('B');
      else if (upper === 'C' || e.key === '3') setSelectedOption('C');
      else if (upper === 'D' || e.key === '4') setSelectedOption('D');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isTransitioning, questionState.locked]);

  const secondsLeft = questionState.locked ? 0 : Math.ceil(remainingMs / 1000);
  const progressRatio = questionState.locked
    ? 0
    : Math.max(0, Math.min(1, remainingMs / QUESTION_DURATION_MS));
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const strokeOffset = circumference * (1 - progressRatio);

  const isUrgent = !questionState.locked && secondsLeft <= 5;
  const isWarning = !questionState.locked && secondsLeft > 5 && secondsLeft <= 10;
  const ringStroke = questionState.locked
    ? 'stroke-slate-300'
    : isUrgent
    ? 'stroke-red-600'
    : isWarning
    ? 'stroke-amber-500'
    : 'stroke-blue-700';
  const timerTextColor = questionState.locked
    ? 'text-slate-500'
    : isUrgent
    ? 'text-red-600'
    : isWarning
    ? 'text-amber-700'
    : 'text-slate-900';

  const isFirstQuestion = questionState.questionIndex === 0;
  const isLastQuestion = questionState.questionIndex === questionState.totalQuestions - 1;
  const answeredCount = questionState.progress.filter(
    (p, idx) =>
      idx === questionState.questionIndex
        ? selectedOption !== null
        : p.selectedOption !== 'NONE'
  ).length;

  return (
    <div className="h-[100dvh] w-full overflow-hidden flex flex-col bg-slate-50 relative">
      {/* Compact Top Exam Header + Live Sync Indicator + Question Navigator */}
      <header className="shrink-0 bg-white border-b border-slate-200 px-3 sm:px-6 pt-safe pb-2.5">
        <div className="max-w-4xl mx-auto">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm sm:text-base font-semibold text-slate-900 tabular-nums">
                <span>
                  Question {questionState.questionIndex + 1} of{' '}
                  {questionState.totalQuestions}
                </span>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span className="font-mono text-xs sm:text-sm font-medium text-slate-500">
                  Roll {questionState.rollNumber}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px] sm:text-xs text-slate-500 tabular-nums">
                <span>
                  {answeredCount} of {questionState.totalQuestions} answered
                </span>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span
                  aria-live="polite"
                  className={`inline-flex items-center gap-1 font-medium ${
                    syncStatus === 'offline' || syncStatus === 'error'
                      ? 'text-red-700'
                      : syncStatus === 'retrying'
                      ? 'text-amber-700'
                      : syncStatus === 'syncing'
                      ? 'text-blue-700'
                      : 'text-emerald-700'
                  }`}
                >
                  {syncStatus === 'offline' ? (
                    <WifiOff className="w-3 h-3 shrink-0" />
                  ) : syncStatus === 'syncing' || syncStatus === 'retrying' ? (
                    <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
                  ) : (
                    <CloudCheck className="w-3 h-3 shrink-0" />
                  )}
                  <span className="truncate">
                    {syncStatus === 'offline'
                      ? 'Offline'
                      : syncStatus === 'retrying'
                      ? syncDetail || 'Retrying sync...'
                      : syncStatus === 'syncing'
                      ? 'Syncing...'
                      : 'Synced'}
                  </span>
                </span>
              </div>
            </div>

            {/* Circular Countdown Timer */}
            <div
              className="flex items-center gap-2 shrink-0"
              aria-live="polite"
              aria-label={`${secondsLeft} seconds remaining`}
            >
              <span className={`text-xs font-medium hidden sm:inline ${timerTextColor}`}>
                {questionState.locked
                  ? 'Time up'
                  : isUrgent
                  ? 'Hurry'
                  : 'Time left'}
              </span>
              <div className="relative w-11 h-11 sm:w-12 sm:h-12 flex items-center justify-center">
                <svg className="w-full h-full -rotate-90" viewBox="0 0 46 46">
                  <circle
                    cx="23"
                    cy="23"
                    r={radius}
                    fill="none"
                    className="stroke-slate-200"
                    strokeWidth="3.5"
                  />
                  <circle
                    cx="23"
                    cy="23"
                    r={radius}
                    fill="none"
                    className={`${ringStroke} transition-[stroke-dashoffset] duration-100 ease-linear`}
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    strokeDasharray={circumference}
                    strokeDashoffset={strokeOffset}
                  />
                </svg>
                <span
                  className={`absolute font-mono text-xs sm:text-sm font-bold tabular-nums ${timerTextColor}`}
                >
                  {secondsLeft}s
                </span>
              </div>
            </div>
          </div>

          {/* Interactive Question Navigator Strip */}
          <div
            className="grid grid-cols-5 sm:grid-cols-10 gap-1 mt-2"
            role="navigation"
            aria-label="Question navigator"
          >
            {questionState.progress.map((item) => {
              const isCurrent = item.index === questionState.questionIndex;
              const isAnswered = isCurrent
                ? selectedOption !== null
                : item.selectedOption !== 'NONE';
              return (
                <button
                  key={item.index}
                  type="button"
                  disabled={isTransitioning || isCurrent}
                  onClick={() => void executeNavigate(item.index, 'manual')}
                  aria-label={`Go to question ${item.index + 1}`}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`h-8 sm:h-9 rounded-lg font-mono text-xs font-semibold transition-colors flex items-center justify-center tabular-nums ${
                    isCurrent
                      ? 'bg-blue-700 text-white shadow-xs cursor-default'
                      : item.locked
                      ? 'bg-slate-200 text-slate-500 hover:bg-slate-300 cursor-pointer'
                      : isAnswered
                      ? 'bg-emerald-50 border border-emerald-300 text-emerald-800 hover:bg-emerald-100 cursor-pointer'
                      : 'bg-slate-50 border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer'
                  }`}
                >
                  {item.index + 1}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Single-Screen Question & Options Area */}
      <main className="flex-1 min-h-0 flex flex-col justify-start sm:justify-between overflow-y-auto sm:overflow-visible max-w-4xl w-full mx-auto px-4 sm:px-6 py-2.5 sm:py-5">
        {/* Question Prompt */}
        <div className="shrink-0 mb-2 sm:mb-4 space-y-1.5">
          {questionState.locked && (
            <div className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1">
              <Lock className="w-3.5 h-3.5" />
              <span>Time expired for this question — answer is locked</span>
            </div>
          )}
          <h2 className="font-display text-base sm:text-xl md:text-2xl font-semibold text-slate-900 leading-snug sm:leading-relaxed [text-wrap:balance]">
            {questionState.question.prompt}
          </h2>
        </div>

        {/* 4 Answer Options */}
        <div className="sm:flex-1 min-h-0 flex flex-col justify-start sm:justify-center">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 sm:gap-3.5">
            {OPTION_KEYS.map((key) => {
              const isSelected = selectedOption === key;
              const disabled = isTransitioning || questionState.locked;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    setSelectedOption((prev) => (prev === key ? null : key))
                  }
                  aria-pressed={isSelected}
                  className={`min-h-[46px] sm:min-h-[60px] w-full text-left px-3.5 py-2 sm:px-4 sm:py-3 rounded-xl border transition-colors flex items-center gap-3 ${
                    disabled
                      ? 'cursor-not-allowed opacity-85'
                      : 'active:scale-[0.99] cursor-pointer'
                  } ${
                    isSelected
                      ? 'border-blue-700 bg-blue-50 text-slate-900 ring-1 ring-blue-700'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <span
                    className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg font-mono text-xs sm:text-sm font-bold flex items-center justify-center shrink-0 transition-colors ${
                      isSelected
                        ? 'bg-blue-700 text-white'
                        : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {key}
                  </span>
                  <span className="text-sm sm:text-base font-medium leading-snug flex-1">
                    {questionState.question.options[key]}
                  </span>
                  {isSelected && (
                    <Check className="w-4 h-4 text-blue-700 shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Thumb-Zone Navigation & Submit Footer */}
        <div className="shrink-0 pt-3.5 sm:pt-2.5 pb-4 sm:pb-safe space-y-2">
          {networkWarning && (
            <div
              role="status"
              className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2"
            >
              {navigator.onLine ? (
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              ) : (
                <WifiOff className="w-4 h-4 text-amber-600 shrink-0" />
              )}
              <span>{networkWarning}</span>
            </div>
          )}

          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-between gap-2.5">
            <button
              type="button"
              disabled={isFirstQuestion || isTransitioning}
              onClick={() =>
                void executeNavigate(questionState.questionIndex - 1, 'manual')
              }
              className={`h-12 sm:h-13 px-4 sm:px-5 rounded-xl border font-semibold text-sm sm:text-base flex items-center justify-center gap-2 transition-colors ${
                isFirstQuestion || isTransitioning
                  ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                  : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800 cursor-pointer'
              }`}
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Previous</span>
            </button>

            <div className="flex items-center gap-2.5 sm:ml-auto">
              {!isLastQuestion ? (
                <button
                  type="button"
                  disabled={isTransitioning}
                  onClick={() =>
                    void executeNavigate(questionState.questionIndex + 1, 'manual')
                  }
                  className="w-full sm:w-auto sm:min-w-[170px] h-12 sm:h-13 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 text-white font-semibold text-sm sm:text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>{isTransitioning ? 'Persisting...' : 'Next'}</span>
                  {!isTransitioning && <ArrowRight className="w-4 h-4" />}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isTransitioning}
                  onClick={() => void executeFinish()}
                  className="w-full sm:w-auto sm:min-w-[190px] h-12 sm:h-13 px-5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:bg-emerald-400 text-white font-semibold text-sm sm:text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>
                    {isTransitioning ? 'Confirming Save...' : 'Submit Exam'}
                  </span>
                  {!isTransitioning && <Check className="w-4 h-4" />}
                </button>
              )}
            </div>
          </div>
        </div>
      </main>

      {/* Blocking Final Confirmation Overlay — Never shows Results until Firestore confirms */}
      {isConfirmingFinal && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Confirming examination submission"
        >
          <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 p-6 text-center space-y-3 shadow-lg">
            <div className="w-11 h-11 rounded-full bg-blue-50 text-blue-700 flex items-center justify-center mx-auto">
              <RefreshCw className="w-5 h-5 animate-spin" />
            </div>
            <h3 className="font-display text-lg font-bold text-slate-900">
              Confirming Database Persistence
            </h3>
            <p className="text-xs sm:text-sm text-slate-600">
              {networkWarning ||
                `Verifying your ${questionState.totalQuestions} answers and final score with Firestore before completing...`}
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
