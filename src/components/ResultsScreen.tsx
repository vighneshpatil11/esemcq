import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Award,
  CheckCircle2,
  Clock,
  Eye,
  MinusCircle,
  RefreshCw,
  X,
  XCircle,
} from 'lucide-react';
import { fetchJsonWithRetry } from '../lib/api';
import { subscribeExamConfig } from '../lib/firebase';
import type { AdminQuestion, ExamResultPayload } from '../types';

export type SaveSyncStatus = 'saving' | 'saved' | 'error';

interface ResultsScreenProps {
  result: ExamResultPayload;
  completionToken: string | null;
  saveStatus: SaveSyncStatus;
  saveError: string | null;
  onRetrySave: () => Promise<void>;
  onNavigateLeaderboard: () => void;
  onNavigateAdmin: () => void;
}

export const ResultsScreen: React.FC<ResultsScreenProps> = ({
  result,
  completionToken,
  saveStatus,
  saveError,
  onRetrySave,
  onNavigateLeaderboard,
  onNavigateAdmin,
}) => {
  const [revealEnabled, setRevealEnabled] = useState(false);
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [reviewQuestions, setReviewQuestions] = useState<AdminQuestion[] | null>(
    null
  );
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);

  useEffect(() => {
    const unsub = subscribeExamConfig((cfg) => {
      const enabled = Boolean(cfg.revealCorrectAnswers);
      setRevealEnabled(enabled);
      if (!enabled) {
        setShowReviewModal(false);
        setReviewQuestions(null);
      }
    });
    return () => unsub();
  }, []);

  // Automatically fetch correct answers as soon as administrator approves revealCorrectAnswers
  useEffect(() => {
    if (!revealEnabled || !completionToken || reviewQuestions) return;
    let cancelled = false;

    const loadApprovedAnswers = async () => {
      setReviewLoading(true);
      setReviewError(null);
      try {
        const data = await fetchJsonWithRetry<{
          revealed?: boolean;
          questions?: AdminQuestion[];
          error?: string;
        }>('/api/exam/review', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ completionToken }),
        });
        if (!cancelled) {
          if (data.revealed && data.questions) {
            setReviewQuestions(data.questions);
          } else {
            setReviewError(
              data.error || 'Correct answers have not been approved yet.'
            );
          }
        }
      } catch (err) {
        if (!cancelled) {
          setReviewError(
            err instanceof Error
              ? err.message
              : 'Could not load approved answers. Check your connection.'
          );
        }
      } finally {
        if (!cancelled) {
          setReviewLoading(false);
        }
      }
    };

    void loadApprovedAnswers();
    return () => {
      cancelled = true;
    };
  }, [completionToken, revealEnabled, reviewQuestions]);

  return (
    <div className="h-[100dvh] w-full overflow-hidden flex flex-col bg-slate-50">
      <header className="h-14 shrink-0 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between pt-safe">
        <span className="font-display font-bold text-lg tracking-tight text-slate-900 whitespace-nowrap">
          ApexEval
        </span>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={onNavigateLeaderboard}
            className="text-xs sm:text-sm font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            Leaderboard
          </button>
          <button
            type="button"
            onClick={onNavigateAdmin}
            className="text-xs sm:text-sm font-medium text-slate-500 hover:text-slate-900 cursor-pointer"
          >
            Admin
          </button>
        </div>
      </header>

      <main className="flex-1 min-h-0 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-xl bg-white border border-slate-200 rounded-2xl p-5 sm:p-7 shadow-xs">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900">
              Examination Completed
            </h1>
            <p className="mt-1 text-xs sm:text-sm text-slate-500">
              Roll Number{' '}
              <span className="font-mono font-semibold text-slate-800 tabular-nums">
                {result.rollNumber}
              </span>{' '}
              · Attempt locked
            </p>
          </div>

          {/* Primary Score Summary */}
          <div className="mt-4 py-3.5 border-y border-slate-100 flex items-baseline justify-between gap-4">
            <span className="text-sm font-medium text-slate-600">
              Total Marks Obtained
            </span>
            <div className="font-mono tabular-nums">
              <span className="text-3xl sm:text-4xl font-bold text-blue-700">
                {result.totalScore}
              </span>
              <span className="text-base sm:text-lg font-semibold text-slate-400 ml-1">
                / 200
              </span>
            </div>
          </div>

          {/* 6 Breakdown Metrics */}
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3">
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="flex items-center gap-1.5 text-xs text-slate-500">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                <span>Correct</span>
              </div>
              <p className="mt-1 font-mono text-lg sm:text-xl font-bold text-slate-900 tabular-nums">
                {result.correctCount}
              </p>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="flex items-center gap-1.5 text-xs text-slate-500">
                <XCircle className="w-3.5 h-3.5 text-red-600" />
                <span>Incorrect</span>
              </div>
              <p className="mt-1 font-mono text-lg sm:text-xl font-bold text-slate-900 tabular-nums">
                {result.incorrectCount}
              </p>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="flex items-center gap-1.5 text-xs text-slate-500">
                <MinusCircle className="w-3.5 h-3.5 text-slate-500" />
                <span>Unanswered</span>
              </div>
              <p className="mt-1 font-mono text-lg sm:text-xl font-bold text-slate-900 tabular-nums">
                {result.unansweredCount}
              </p>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div className="flex items-center gap-1.5 text-xs text-slate-500">
                <Clock className="w-3.5 h-3.5 text-slate-500" />
                <span>Total Time</span>
              </div>
              <p className="mt-1 font-mono text-lg sm:text-xl font-bold text-slate-900 tabular-nums">
                {result.totalTimeTaken.toFixed(1)}s
              </p>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 col-span-2 sm:col-span-2">
              <div className="flex items-center gap-1.5 text-xs text-slate-500">
                <Clock className="w-3.5 h-3.5 text-slate-500" />
                <span>Average Time per Question</span>
              </div>
              <p className="mt-1 font-mono text-lg sm:text-xl font-bold text-slate-900 tabular-nums">
                {result.averageTimePerQuestion.toFixed(2)}s
              </p>
            </div>
          </div>

          {/* Database Persistence Status */}
          <div className="mt-4">
            {saveStatus === 'saving' && (
              <div className="p-3 rounded-xl bg-slate-100 text-xs sm:text-sm text-slate-700 flex items-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin text-slate-600 shrink-0" />
                <span>Saving your examination result to the database...</span>
              </div>
            )}

            {saveStatus === 'saved' && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs sm:text-sm text-emerald-900 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Result saved permanently.</span>
              </div>
            )}

            {saveStatus === 'error' && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>
                    {saveError ||
                      'Network issue saving result. Your score is preserved locally.'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void onRetrySave()}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-semibold shrink-0 cursor-pointer"
                >
                  Retry Save
                </button>
              </div>
            )}
          </div>

          {/* Actions Row: Public Leaderboard + Admin-Approved Correct Answers */}
          <div className="mt-4 flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              onClick={onNavigateLeaderboard}
              className="flex-1 h-11 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Award className="w-4 h-4" />
              <span>View Public Leaderboard</span>
            </button>

            {revealEnabled && completionToken && (
              <button
                type="button"
                onClick={() => setShowReviewModal(true)}
                className="flex-1 h-11 rounded-xl border border-blue-700 bg-blue-50 hover:bg-blue-100 text-blue-800 text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Eye className="w-4 h-4" />
                <span>View Correct Answers</span>
              </button>
            )}
          </div>

          {!revealEnabled && (
            <p className="mt-3 text-xs text-slate-500 text-center">
              Correct answers will appear here automatically once approved by the administrator.
            </p>
          )}
        </div>
      </main>

      {/* Contained Approved Answer Review Modal */}
      {showReviewModal && revealEnabled && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Approved Correct Answers"
        >
          <div className="w-full sm:max-w-2xl max-h-[88dvh] bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 flex flex-col overflow-hidden">
            <div className="shrink-0 px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-slate-900">
                Approved Answers · Roll {result.rollNumber}
              </h2>
              <button
                type="button"
                onClick={() => setShowReviewModal(false)}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                aria-label="Close review"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
              {reviewLoading && (
                <p className="text-sm text-slate-500">Loading approved answers...</p>
              )}
              {reviewError && (
                <p className="text-sm text-red-700">{reviewError}</p>
              )}
              {reviewQuestions &&
                result.answers.map((ans, idx) => {
                  const q = reviewQuestions[idx];
                  if (!q) return null;
                  return (
                    <div
                      key={q.id}
                      className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500 font-mono tabular-nums">
                        <span>Question {idx + 1}</span>
                        <span>
                          {ans.timeTaken.toFixed(1)}s · {ans.marks} / 20 marks
                        </span>
                      </div>
                      <p className="text-sm font-semibold text-slate-900">
                        {q.prompt}
                      </p>
                      <div className="text-xs space-y-1">
                        <p>
                          Your answer:{' '}
                          <strong
                            className={
                              ans.isCorrect
                                ? 'text-emerald-700'
                                : ans.selectedOption === 'NONE'
                                ? 'text-slate-600'
                                : 'text-red-700'
                            }
                          >
                            {ans.selectedOption === 'NONE'
                              ? 'Unanswered'
                              : `${ans.selectedOption}. ${
                                  q.options[ans.selectedOption]
                                }`}
                          </strong>
                        </p>
                        <p>
                          Correct answer:{' '}
                          <strong className="text-emerald-700">
                            {q.correctOption}. {q.options[q.correctOption]}
                          </strong>
                        </p>
                        <p className="text-slate-600 pt-1">{q.explanation}</p>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
