import React, { useEffect, useState } from 'react';
import { ArrowLeft, Award, Clock } from 'lucide-react';
import { subscribePublicLeaderboard } from '../lib/firebase';
import { getApiUrl } from '../lib/api';
import type { LeaderboardEntry } from '../types';

interface LeaderboardViewProps {
  highlightRoll?: string | null;
  onBack: () => void;
  onNavigateAdmin: () => void;
}

export const LeaderboardView: React.FC<LeaderboardViewProps> = ({
  highlightRoll,
  onBack,
  onNavigateAdmin,
}) => {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [totalQuestions, setTotalQuestions] = useState<number>(10);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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

  useEffect(() => {
    const unsub = subscribePublicLeaderboard(
      (list) => {
        setEntries(list);
        setLoading(false);
        setError(null);
      },
      (err) => {
        setError(err.message);
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  return (
    <div className="min-h-[100dvh] bg-slate-50 flex flex-col">
      <header className="h-14 shrink-0 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30 pt-safe">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[40px] min-w-[40px] -ml-2 flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
            aria-label="Go back"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className="font-display font-bold text-base sm:text-lg text-slate-900 truncate">
            Public Leaderboard
          </span>
        </div>

        <button
          type="button"
          onClick={onNavigateAdmin}
          className="min-h-[40px] px-3 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Admin
        </button>
      </header>

      <main className="flex-1 w-full max-w-4xl mx-auto p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900">
              Official Standings
            </h1>
            <p className="text-xs sm:text-sm text-slate-500">
              Rankings update only when approved and published by the administrator.
            </p>
          </div>
          {entries.length > 0 && (
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {entries.length} approved {entries.length === 1 ? 'entry' : 'entries'}
            </span>
          )}
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800">
            Unable to load leaderboard right now. Please try again later.
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
          {loading ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Loading leaderboard...
            </div>
          ) : entries.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Award className="w-7 h-7 text-slate-400 mx-auto" />
              <p className="text-sm font-medium text-slate-700">
                No leaderboard results published yet
              </p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Standings will appear here as soon as the administrator approves and publishes submitted scores.
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                      <th className="py-3 px-4 w-20">Rank</th>
                      <th className="py-3 px-4">Roll Number</th>
                      <th className="py-3 px-4">Score</th>
                      <th className="py-3 px-4">Correct</th>
                      <th className="py-3 px-4">Total Time</th>
                      <th className="py-3 px-4">Avg / Q</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {entries.map((entry, idx) => {
                      const isMe = highlightRoll === entry.rollNumber;
                      return (
                        <tr
                          key={entry.rollNumber}
                          className={isMe ? 'bg-blue-50/70' : 'hover:bg-slate-50'}
                        >
                          <td className="py-3 px-4 font-mono font-bold text-slate-900 tabular-nums">
                            #{idx + 1}
                          </td>
                          <td className="py-3 px-4 font-mono font-semibold text-slate-900 tabular-nums">
                            {entry.rollNumber}
                            {isMe && (
                              <span className="ml-2 text-xs font-sans font-semibold text-blue-700">
                                (You)
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-blue-700 tabular-nums">
                            {entry.totalScore} / {totalQuestions * 20}
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-700 tabular-nums">
                            {entry.correctCount} / {totalQuestions}
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-700 tabular-nums">
                            {entry.totalTimeTaken.toFixed(1)}s
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-500 tabular-nums">
                            {entry.averageTimePerQuestion.toFixed(2)}s
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile List */}
              <div className="sm:hidden divide-y divide-slate-100">
                {entries.map((entry, idx) => {
                  const isMe = highlightRoll === entry.rollNumber;
                  return (
                    <div
                      key={entry.rollNumber}
                      className={`p-4 flex items-center justify-between gap-3 ${
                        isMe ? 'bg-blue-50/70' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-8 h-8 rounded-lg bg-slate-100 font-mono text-xs font-bold text-slate-800 flex items-center justify-center shrink-0 tabular-nums">
                          #{idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="font-mono font-bold text-base text-slate-900 tabular-nums">
                            {entry.rollNumber}
                            {isMe && (
                              <span className="ml-1.5 text-xs font-sans font-semibold text-blue-700">
                                (You)
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-slate-500 font-mono flex items-center gap-1.5 tabular-nums">
                            <span>{entry.correctCount}/{totalQuestions} correct</span>
                            <span>·</span>
                            <Clock className="w-3 h-3 inline" />
                            <span>{entry.totalTimeTaken.toFixed(1)}s</span>
                          </p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-mono text-lg font-bold text-blue-700 tabular-nums">
                          {entry.totalScore}
                        </p>
                        <p className="font-mono text-[11px] text-slate-400">/ 200</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
};
