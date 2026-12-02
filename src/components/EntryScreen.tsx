import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileCheck2,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { fetchJsonWithRetry, getApiUrl } from '../lib/api';
import { recoverRollStatusFromFirestore } from '../lib/firebase';
import {
  normalizeRollNumberInput,
  type ExamReceiptDoc,
  type ExamSessionDoc,
  type RecoveredRollState,
} from '../types';

interface EntryScreenProps {
  onStartExam: (normalizedRoll: string) => Promise<void>;
  onRecoverSession: (session: ExamSessionDoc) => Promise<void>;
  onOpenRecoveredReceipt: (receipt: ExamReceiptDoc) => void;
  onNavigateLeaderboard: () => void;
  onNavigateAdmin: () => void;
  isOnline: boolean;
}

type VerifiedState =
  | { kind: 'ready'; rollNumber: string }
  | { kind: 'in_progress'; rollNumber: string; session: ExamSessionDoc; savedCount: number }
  | { kind: 'completed'; rollNumber: string; receipt: ExamReceiptDoc | null };

export const EntryScreen: React.FC<EntryScreenProps> = ({
  onStartExam,
  onRecoverSession,
  onOpenRecoveredReceipt,
  onNavigateLeaderboard,
  onNavigateAdmin,
  isOnline,
}) => {
  const [rawRoll, setRawRoll] = useState('');
  const [totalQuestions, setTotalQuestions] = useState<number>(10);
  const [verifiedState, setVerifiedState] = useState<VerifiedState | null>(null);

  useEffect(() => {
    fetch(getApiUrl('/api/exam/config'))
      .then((r) => (r.ok ? r.json() : null))
      .then((cfg: { totalQuestions?: number } | null) => {
        if (cfg?.totalQuestions && cfg.totalQuestions > 0) {
          setTotalQuestions(cfg.totalQuestions);
        }
      })
      .catch(() => {});
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [isStarting, setIsStarting] = useState(false);

  const preview = normalizeRollNumberInput(rawRoll);

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsed = normalizeRollNumberInput(rawRoll);
    if (!parsed.valid || !parsed.normalizedRoll) {
      setError(parsed.error || 'Invalid roll number.');
      return;
    }

    const roll = parsed.normalizedRoll;
    setIsChecking(true);

    try {
      const recovered: RecoveredRollState = await recoverRollStatusFromFirestore(roll);

      if (recovered.status === 'completed') {
        setVerifiedState({
          kind: 'completed',
          rollNumber: roll,
          receipt: recovered.receipt,
        });
        return;
      }

      if (recovered.status === 'in_progress') {
        const savedCount = recovered.session.selections.filter(
          (s) => s !== 'NONE'
        ).length;
        setVerifiedState({
          kind: 'in_progress',
          rollNumber: roll,
          session: recovered.session,
          savedCount,
        });
        return;
      }

      const data = await fetchJsonWithRetry<{
        eligible?: boolean;
        alreadySubmitted?: boolean;
        normalizedRoll?: string;
        totalQuestions?: number;
        error?: string;
      }>('/api/exam/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rollNumber: rawRoll.trim() }),
      });

      if (!data.eligible || !data.normalizedRoll) {
        setError(data.error || 'This roll number is not eligible to start.');
        return;
      }

      if (data.totalQuestions && data.totalQuestions > 0) {
        setTotalQuestions(data.totalQuestions);
      }

      setVerifiedState({ kind: 'ready', rollNumber: data.normalizedRoll });
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Network error while verifying roll number. Please check your connection and try again.';
      setError(msg);
    } finally {
      setIsChecking(false);
    }
  };

  const handleStartClick = async () => {
    if (!verifiedState || verifiedState.kind !== 'ready' || isStarting) return;
    setError(null);
    setIsStarting(true);
    try {
      await onStartExam(verifiedState.rollNumber);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to start the examination.';
      setError(msg);
      setVerifiedState(null);
    } finally {
      setIsStarting(false);
    }
  };

  const handleResumeClick = async () => {
    if (!verifiedState || verifiedState.kind !== 'in_progress' || isStarting) return;
    setError(null);
    setIsStarting(true);
    try {
      await onRecoverSession(verifiedState.session);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to resume examination session.';
      setError(msg);
    } finally {
      setIsStarting(false);
    }
  };

  return (
    <div className="h-[100dvh] w-full overflow-hidden flex flex-col bg-slate-50">
      {/* Compact 3-zone header */}
      <header className="h-14 shrink-0 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 pt-safe">
        <div className="flex items-center gap-3">
          <span className="font-display font-bold text-lg tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            ApexEval
          </span>
          <span
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap"
            aria-live="polite"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isOnline ? 'bg-emerald-500' : 'bg-red-500'
              }`}
            />
            <span className="hidden xs:inline sm:inline">
              {isOnline ? 'Connected' : 'Offline'}
            </span>
          </span>
        </div>

        <nav className="flex items-center gap-4 sm:gap-6">
          <button
            type="button"
            onClick={onNavigateLeaderboard}
            className="min-h-[40px] px-2 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Leaderboard
          </button>
          <button
            type="button"
            onClick={onNavigateAdmin}
            className="min-h-[40px] px-2 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Admin
          </button>
        </nav>
      </header>

      <main className="flex-1 min-h-0 flex items-center justify-center p-4 sm:p-6 lg:p-10">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-12 items-center">
          {/* Desktop / Tablet Context Column */}
          <div className="lg:col-span-6 space-y-5 hidden sm:block">
            <div className="space-y-2">
              <p className="text-xs font-medium text-blue-700">
                Examination Instructions
              </p>
              <h1 className="font-display text-3xl lg:text-4xl font-bold text-slate-900 tracking-tight [text-wrap:balance]">
                Timed Multiple-Choice Assessment
              </h1>
              <p className="text-sm lg:text-base text-slate-600 leading-relaxed max-w-lg">
                Enter your assigned 5-digit roll number or its final two digits to verify eligibility or recover an existing session.
              </p>
            </div>

            <div className="border-t border-slate-200 pt-4 space-y-2.5 text-sm text-slate-700">
              <div className="flex items-center gap-2.5">
                <Clock className="w-4 h-4 text-slate-500 shrink-0" />
                <span>{totalQuestions} questions · 30 seconds independent timer per question</span>
              </div>
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-slate-500 shrink-0" />
                <span>10 base marks + speed bonus up to 20 marks per question</span>
              </div>
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-4 h-4 text-slate-500 shrink-0" />
                <span>Every answer is persisted immediately to cloud database</span>
              </div>
            </div>
          </div>

          {/* Entry Card */}
          <div className="lg:col-span-6 w-full max-w-md mx-auto lg:max-w-none">
            <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-7 shadow-xs">
              <div className="sm:hidden mb-4">
                <h1 className="font-display text-xl font-bold text-slate-900 tracking-tight">
                  Timed MCQ Examination
                </h1>
                <p className="mt-1 text-xs text-slate-500">
                  {totalQuestions} Questions · 30s each · {totalQuestions * 20} Max Marks
                </p>
              </div>

              {!verifiedState && (
                <form onSubmit={handleVerify} className="space-y-4">
                  <div>
                    <label
                      htmlFor="roll-input"
                      className="block text-sm font-semibold text-slate-900 mb-1.5"
                    >
                      Student Roll Number
                    </label>
                    <input
                      id="roll-input"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      autoComplete="off"
                      placeholder="e.g. 10925 or 25"
                      value={rawRoll}
                      onChange={(e) => {
                        setRawRoll(e.target.value);
                        if (error) setError(null);
                      }}
                      disabled={isChecking}
                      className="w-full h-12 sm:h-13 px-4 rounded-xl border border-slate-300 bg-white font-mono text-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600 transition-shadow tabular-nums"
                    />
                    <div className="mt-1.5 min-h-[18px] text-xs text-slate-500">
                      {rawRoll.trim() && preview.valid && preview.normalizedRoll ? (
                        <span>
                          Normalized roll number:{' '}
                          <strong className="font-mono text-slate-900 tabular-nums">
                            {preview.normalizedRoll}
                          </strong>
                        </span>
                      ) : (
                        <span>Enter full 5-digit roll (10925) or last 2 digits (25).</span>
                      )}
                    </div>
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800 flex items-start gap-2.5"
                    >
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span>{error}</span>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={isChecking || !isOnline}
                    className="w-full h-12 sm:h-13 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white font-semibold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    {isChecking
                      ? 'Checking Database...'
                      : !isOnline
                      ? 'Waiting for Connection...'
                      : 'Verify Roll Number'}
                  </button>
                </form>
              )}

              {verifiedState?.kind === 'ready' && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-medium text-slate-500">
                          Verified Student Roll
                        </p>
                        <p className="font-mono text-2xl font-bold text-slate-900 tabular-nums mt-0.5">
                          {verifiedState.rollNumber}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setVerifiedState(null);
                          setError(null);
                        }}
                        disabled={isStarting}
                        className="min-h-[40px] px-3 text-xs font-semibold text-slate-600 hover:text-slate-900 border border-slate-200 rounded-lg bg-white cursor-pointer"
                      >
                        Change
                      </button>
                    </div>
                  </div>

                  <div className="text-xs sm:text-sm text-slate-600 space-y-1">
                    <p>Timer starts immediately when you tap Start Test.</p>
                    <p>You can return to any question while its 30s timer remains.</p>
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800 flex items-start gap-2.5"
                    >
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span>{error}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleStartClick()}
                    disabled={isStarting}
                    className="w-full h-13 sm:h-14 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 text-white font-semibold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <span>{isStarting ? 'Creating Session...' : 'Start Test'}</span>
                    {!isStarting && <ArrowRight className="w-4 h-4" />}
                  </button>
                </div>
              )}

              {verifiedState?.kind === 'in_progress' && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-amber-50 border border-amber-200">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-amber-800">
                          Existing Session Found
                        </p>
                        <p className="font-mono text-2xl font-bold text-slate-900 tabular-nums mt-0.5">
                          Roll {verifiedState.rollNumber}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setVerifiedState(null);
                          setError(null);
                        }}
                        disabled={isStarting}
                        className="min-h-[40px] px-3 text-xs font-semibold text-slate-700 hover:text-slate-900 border border-amber-300 rounded-lg bg-white cursor-pointer"
                      >
                        Change
                      </button>
                    </div>
                    <p className="mt-2 text-xs sm:text-sm text-amber-900">
                      Question {verifiedState.session.activeIndex + 1} of{' '}
                      {verifiedState.session.selections.length || totalQuestions} ·{' '}
                      {verifiedState.savedCount} saved answer
                      {verifiedState.savedCount === 1 ? '' : 's'} preserved in Firestore.
                    </p>
                  </div>

                  {error && (
                    <div
                      role="alert"
                      className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800 flex items-start gap-2.5"
                    >
                      <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                      <span>{error}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleResumeClick()}
                    disabled={isStarting}
                    className="w-full h-13 sm:h-14 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 text-white font-semibold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>
                      {isStarting ? 'Restoring Session...' : 'Resume Examination'}
                    </span>
                  </button>
                </div>
              )}

              {verifiedState?.kind === 'completed' && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-emerald-800">
                          Examination Already Completed
                        </p>
                        <p className="font-mono text-2xl font-bold text-slate-900 tabular-nums mt-0.5">
                          Roll {verifiedState.rollNumber}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setVerifiedState(null);
                          setError(null);
                        }}
                        className="min-h-[40px] px-3 text-xs font-semibold text-slate-700 hover:text-slate-900 border border-emerald-300 rounded-lg bg-white cursor-pointer"
                      >
                        Change
                      </button>
                    </div>
                    <p className="mt-2 text-xs sm:text-sm text-emerald-900">
                      Only one attempt is permitted per roll number. Your submitted result is safely recorded.
                    </p>
                  </div>

                  {verifiedState.receipt ? (
                    <button
                      type="button"
                      onClick={() => onOpenRecoveredReceipt(verifiedState.receipt!)}
                      className="w-full h-13 sm:h-14 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold text-base flex items-center justify-center gap-2 transition-colors cursor-pointer"
                    >
                      <FileCheck2 className="w-4 h-4" />
                      <span>View Saved Result</span>
                    </button>
                  ) : (
                    <p className="text-xs text-slate-500 text-center">
                      This roll number is locked against duplicate submissions.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
