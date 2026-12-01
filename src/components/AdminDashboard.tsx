import React, { useEffect, useMemo, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  Award,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  LogOut,
  MinusCircle,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  approveLeaderboardEntries,
  auth,
  deleteSubmissionAtomic,
  googleProvider,
  removeLeaderboardEntry,
  resetAllExamDataAtomic,
  setRevealCorrectAnswers,
  subscribeExamConfig,
  subscribePublicLeaderboard,
  subscribeSubmissions,
} from '../lib/firebase';
import { getApiUrl } from '../lib/api';
import type {
  AdminQuestion,
  LeaderboardEntry,
  SubmissionDocument,
} from '../types';

type SortOption = 'time-desc' | 'time-asc' | 'marks-desc' | 'marks-asc';

interface AdminDashboardProps {
  onBackToExam: () => void;
  onNavigateLeaderboard: () => void;
}

function getSubmissionMillis(sub: SubmissionDocument): number {
  const ts = sub.submittedAt as { toMillis?: () => number; seconds?: number } | undefined;
  if (ts && typeof ts.toMillis === 'function') {
    return ts.toMillis();
  }
  if (ts && typeof ts.seconds === 'number') {
    return ts.seconds * 1000;
  }
  if (sub.submittedAtIso) {
    const parsed = Date.parse(sub.submittedAtIso);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function formatSubmissionTime(sub: SubmissionDocument): string {
  const ms = getSubmissionMillis(sub);
  if (!ms) return 'Just now';
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function csvEscape(value: string | number): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  onBackToExam,
  onNavigateLeaderboard,
}) => {
  const [user, setUser] = useState<User | null>(null);
  const [localAdminToken, setLocalAdminToken] = useState<string | null>(() =>
    sessionStorage.getItem('apexeval_admin_token')
  );
  const [localAdminEmail, setLocalAdminEmail] = useState<string | null>(() =>
    sessionStorage.getItem('apexeval_admin_email')
  );
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authReady, setAuthReady] = useState(false);
  const [isAuthorizedAdmin, setIsAuthorizedAdmin] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [submissions, setSubmissions] = useState<SubmissionDocument[]>([]);
  const [leaderboardEntries, setLeaderboardEntries] = useState<LeaderboardEntry[]>([]);
  const [adminQuestions, setAdminQuestions] = useState<AdminQuestion[]>([]);
  const [revealAnswers, setRevealAnswers] = useState(false);
  const [togglingReveal, setTogglingReveal] = useState(false);
  const [approvingLeaderboard, setApprovingLeaderboard] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('time-desc');
  const [selectedSubmission, setSelectedSubmission] =
    useState<SubmissionDocument | null>(null);
  const [confirmDeleteRoll, setConfirmDeleteRoll] = useState<string | null>(null);
  const [deletingRoll, setDeletingRoll] = useState(false);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [resettingAll, setResettingAll] = useState(false);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (!currentUser && !localAdminToken) {
        setIsAuthorizedAdmin(false);
        setSubmissions([]);
      }
    });
    return () => unsub();
  }, [localAdminToken]);

  useEffect(() => {
    if (!user && !localAdminToken) return;
    let cancelled = false;

    const verifyAndLoadKey = async () => {
      setAuthError(null);
      try {
        const token = localAdminToken || (user ? await user.getIdToken() : '');
        if (!token) return;
        const verifyResp = await fetch(getApiUrl('/api/admin/verify'), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!verifyResp.ok) {
          if (!cancelled) {
            if (localAdminToken) {
              sessionStorage.removeItem('apexeval_admin_token');
              sessionStorage.removeItem('apexeval_admin_email');
              setLocalAdminToken(null);
              setLocalAdminEmail(null);
            }
            setIsAuthorizedAdmin(false);
            setAuthError(
              'This account is not authorized for administrator access.'
            );
          }
          return;
        }
        if (cancelled) return;
        setIsAuthorizedAdmin(true);

        const qResp = await fetch(getApiUrl('/api/admin/questions'), {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (qResp.ok) {
          const qData = (await qResp.json()) as { questions?: AdminQuestion[] };
          if (!cancelled && qData.questions) {
            setAdminQuestions(qData.questions);
          }
        }
      } catch {
        if (!cancelled) {
          setIsAuthorizedAdmin(false);
          setAuthError('Unable to verify administrator session.');
        }
      }
    };

    void verifyAndLoadKey();
    return () => {
      cancelled = true;
    };
  }, [user, localAdminToken]);

  useEffect(() => {
    if (!isAuthorizedAdmin) return;

    const unsubSubs = subscribeSubmissions(
      (docs) => {
        setSubmissions(docs);
        setDataError(null);
      },
      (err) => {
        setDataError(err.message);
      }
    );

    const unsubLeaderboard = subscribePublicLeaderboard(
      (entries) => {
        setLeaderboardEntries(entries);
      },
      (err) => {
        setDataError(err.message);
      }
    );

    const unsubConfig = subscribeExamConfig((cfg) => {
      setRevealAnswers(Boolean(cfg.revealCorrectAnswers));
    });

    return () => {
      unsubSubs();
      unsubLeaderboard();
      unsubConfig();
    };
  }, [isAuthorizedAdmin]);

  const leaderboardByRoll = useMemo(() => {
    const map = new Map<string, LeaderboardEntry>();
    for (const entry of leaderboardEntries) {
      map.set(entry.rollNumber, entry);
    }
    return map;
  }, [leaderboardEntries]);

  const pendingLeaderboardSubs = useMemo(() => {
    return submissions.filter((sub) => {
      const existing = leaderboardByRoll.get(sub.rollNumber);
      if (!existing) return true;
      return (
        existing.totalScore !== sub.totalScore ||
        existing.totalTimeTaken !== sub.totalTimeTaken
      );
    });
  }, [submissions, leaderboardByRoll]);

  const activeAdminEmail = localAdminEmail || user?.email || '';

  const getAdminToken = async (): Promise<string> => {
    if (localAdminToken) return localAdminToken;
    if (user) return user.getIdToken();
    return '';
  };

  const handleEmailPasswordSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setSigningIn(true);
    setAuthError(null);
    try {
      const resp = await fetch(getApiUrl('/api/admin/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailInput.trim(), password: passwordInput }),
      });
      const data = (await resp.json()) as { token?: string; email?: string; error?: string };
      if (!resp.ok || !data.token || !data.email) {
        setAuthError(data.error || 'Invalid administrator email or password.');
        return;
      }
      sessionStorage.setItem('apexeval_admin_token', data.token);
      sessionStorage.setItem('apexeval_admin_email', data.email);
      setLocalAdminToken(data.token);
      setLocalAdminEmail(data.email);
      setPasswordInput('');
    } catch {
      setAuthError('Unable to reach authentication server.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Google sign-in was cancelled.';
      setAuthError(msg);
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    sessionStorage.removeItem('apexeval_admin_token');
    sessionStorage.removeItem('apexeval_admin_email');
    setLocalAdminToken(null);
    setLocalAdminEmail(null);
    await signOut(auth);
    setIsAuthorizedAdmin(false);
    setSelectedSubmission(null);
  };

  const handleToggleReveal = async () => {
    if (!user?.email || togglingReveal) return;
    setTogglingReveal(true);
    try {
      await setRevealCorrectAnswers(!revealAnswers, user.email);
    } catch (err) {
      setDataError(
        err instanceof Error ? err.message : 'Failed to update answer approval.'
      );
    } finally {
      setTogglingReveal(false);
    }
  };

  const handleApproveAllLeaderboard = async () => {
    if (!user?.email || approvingLeaderboard || pendingLeaderboardSubs.length === 0) {
      return;
    }
    setApprovingLeaderboard(true);
    try {
      await approveLeaderboardEntries(pendingLeaderboardSubs, user.email);
    } catch (err) {
      setDataError(
        err instanceof Error ? err.message : 'Failed to publish leaderboard updates.'
      );
    } finally {
      setApprovingLeaderboard(false);
    }
  };

  const handleApproveSingleLeaderboard = async (sub: SubmissionDocument) => {
    if (!user?.email || approvingLeaderboard) return;
    setApprovingLeaderboard(true);
    try {
      await approveLeaderboardEntries([sub], user.email);
    } catch (err) {
      setDataError(
        err instanceof Error ? err.message : 'Failed to approve leaderboard entry.'
      );
    } finally {
      setApprovingLeaderboard(false);
    }
  };

  const handleRemoveSingleLeaderboard = async (rollNumber: string) => {
    if (approvingLeaderboard) return;
    setApprovingLeaderboard(true);
    try {
      await removeLeaderboardEntry(rollNumber);
    } catch (err) {
      setDataError(
        err instanceof Error ? err.message : 'Failed to remove leaderboard entry.'
      );
    } finally {
      setApprovingLeaderboard(false);
    }
  };

  const handleDeleteRoll = async (rollNumber: string) => {
    if (!user || deletingRoll) return;
    setDeletingRoll(true);
    try {
      await deleteSubmissionAtomic(rollNumber);
      const token = await user.getIdToken();
      await fetch(getApiUrl('/api/admin/clear-roll'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ rollNumber }),
      });
      setConfirmDeleteRoll(null);
      setSelectedSubmission(null);
    } catch (err) {
      setDataError(
        err instanceof Error ? err.message : 'Could not delete submission.'
      );
    } finally {
      setDeletingRoll(false);
    }
  };

  const handleResetAllExamData = async () => {
    if (!user?.email || resettingAll) return;
    setResettingAll(true);
    setDataError(null);
    try {
      await resetAllExamDataAtomic(user.email);
      const token = await user.getIdToken();
      await fetch(getApiUrl('/api/admin/reset-all'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      setConfirmResetAll(false);
      setSelectedSubmission(null);
    } catch (err) {
      setDataError(
        err instanceof Error ? err.message : 'Could not reset examination data.'
      );
    } finally {
      setResettingAll(false);
    }
  };

  const filteredSubmissions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? submissions.filter((s) => s.rollNumber.toLowerCase().includes(q))
      : [...submissions];

    list.sort((a, b) => {
      if (sortBy === 'marks-desc') return b.totalScore - a.totalScore;
      if (sortBy === 'marks-asc') return a.totalScore - b.totalScore;
      const ta = getSubmissionMillis(a);
      const tb = getSubmissionMillis(b);
      return sortBy === 'time-asc' ? ta - tb : tb - ta;
    });
    return list;
  }, [submissions, searchQuery, sortBy]);

  const stats = useMemo(() => {
    const count = submissions.length;
    if (count === 0) {
      return { count: 0, avgScore: 0, topScore: 0, avgTimePerQ: 0 };
    }
    let sumScore = 0;
    let topScore = 0;
    let sumAvgTime = 0;
    for (const s of submissions) {
      sumScore += s.totalScore;
      if (s.totalScore > topScore) topScore = s.totalScore;
      sumAvgTime += s.averageTimePerQuestion;
    }
    return {
      count,
      avgScore: Math.round((sumScore / count) * 10) / 10,
      topScore,
      avgTimePerQ: Math.round((sumAvgTime / count) * 100) / 100,
    };
  }, [submissions]);

  const handleExportCsv = () => {
    const headers = [
      'Roll Number',
      'Submitted At',
      'Total Score (/200)',
      'Correct',
      'Incorrect',
      'Unanswered',
      'Total Time (s)',
      'Avg Time/Question (s)',
      'Leaderboard Status',
    ];
    for (let i = 1; i <= 10; i++) {
      headers.push(
        `Q${i} Selected`,
        `Q${i} Correct`,
        `Q${i} Time (s)`,
        `Q${i} Marks`
      );
    }

    const rows = filteredSubmissions.map((s) => {
      const isPublished = leaderboardByRoll.has(s.rollNumber);
      const cols: (string | number)[] = [
        s.rollNumber,
        new Date(getSubmissionMillis(s) || Date.now()).toISOString(),
        s.totalScore,
        s.correctCount,
        s.incorrectCount,
        s.unansweredCount,
        s.totalTimeTaken,
        s.averageTimePerQuestion,
        isPublished ? 'Approved' : 'Pending',
      ];
      for (let i = 0; i < 10; i++) {
        const ans = s.answers[i];
        const correctOpt = adminQuestions[i]?.correctOption || '';
        if (ans) {
          cols.push(ans.selectedOption, correctOpt, ans.timeTaken, ans.marks);
        } else {
          cols.push('', correctOpt, '', '');
        }
      }
      return cols.map(csvEscape).join(',');
    });

    const csvContent = [headers.map(csvEscape).join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `apexeval-results-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-[100dvh] bg-slate-50 flex flex-col">
      {/* Top Bar */}
      <header className="h-14 shrink-0 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToExam}
            className="min-h-[40px] min-w-[40px] -ml-2 flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
            aria-label="Back to exam"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <span className="font-display font-bold text-base sm:text-lg text-slate-900 truncate">
            ApexEval Admin
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onNavigateLeaderboard}
            className="min-h-[38px] px-2.5 text-xs sm:text-sm font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
          >
            Leaderboard
          </button>
          {user && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="min-h-[38px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto p-4 sm:p-6 space-y-5">
        {!authReady && !localAdminToken ? (
          <div className="py-16 text-center text-sm text-slate-500">
            Checking authentication...
          </div>
        ) : !user && !localAdminToken ? (
          <div className="max-w-md mx-auto mt-8 bg-white border border-slate-200 rounded-2xl p-6 sm:p-7 shadow-xs">
            <h1 className="font-display text-xl font-bold text-slate-900">
              Administrator Sign-In
            </h1>
            <p className="mt-1.5 text-sm text-slate-600">
              Sign in with your administrator email and password or authorized Google account.
            </p>
            {authError && (
              <div className="mt-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{authError}</span>
              </div>
            )}
            <form onSubmit={(e) => void handleEmailPasswordSignIn(e)} className="mt-5 space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Admin Email
                </label>
                <input
                  type="email"
                  required
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="patilsavita3319@gmail.com"
                  className="w-full h-11 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Password
                </label>
                <input
                  type="password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Enter admin password"
                  className="w-full h-11 px-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>
              <button
                type="submit"
                disabled={signingIn}
                className="w-full h-11 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                {signingIn ? 'Signing in...' : 'Sign in with Email'}
              </button>
            </form>
            <div className="my-4 flex items-center gap-3 text-xs text-slate-400">
              <div className="h-px flex-1 bg-slate-200" />
              <span>or</span>
              <div className="h-px flex-1 bg-slate-200" />
            </div>
            <button
              type="button"
              disabled={signingIn}
              onClick={() => void handleSignIn()}
              className="w-full h-11 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 disabled:bg-slate-100 text-slate-800 text-sm font-semibold transition-colors cursor-pointer"
            >
              {signingIn ? 'Signing in...' : 'Sign in with Google'}
            </button>
          </div>
        ) : !isAuthorizedAdmin ? (
          <div className="max-w-md mx-auto mt-8 bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <div>
                <h1 className="font-display text-lg font-bold text-slate-900">
                  Access Denied
                </h1>
                <p className="mt-1 text-sm text-slate-600">
                  {authError ||
                    'Your account does not have administrator permissions.'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="w-full h-11 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-sm font-semibold text-slate-900 cursor-pointer"
            >
              Switch Google Account
            </button>
          </div>
        ) : (
          <>
            {dataError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-800 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                <span>{dataError}</span>
              </div>
            )}

            {/* Approval Controls Bar */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">
                  Public Release Approvals
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Control when public leaderboard standings update and when correct answers appear to students.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={
                    approvingLeaderboard || pendingLeaderboardSubs.length === 0
                  }
                  onClick={() => void handleApproveAllLeaderboard()}
                  className={`h-10 px-4 rounded-lg text-xs sm:text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap ${
                    pendingLeaderboardSubs.length > 0
                      ? 'bg-blue-700 hover:bg-blue-800 text-white cursor-pointer'
                      : 'bg-slate-100 text-slate-500 border border-slate-200 cursor-default'
                  }`}
                >
                  <Award className="w-4 h-4" />
                  <span>
                    {approvingLeaderboard
                      ? 'Publishing...'
                      : pendingLeaderboardSubs.length > 0
                      ? `Approve Leaderboard (${pendingLeaderboardSubs.length} pending)`
                      : 'Leaderboard Up to Date'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={togglingReveal}
                  onClick={() => void handleToggleReveal()}
                  className={`h-10 px-4 rounded-lg border text-xs sm:text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
                    revealAnswers
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-800'
                      : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  {revealAnswers ? (
                    <Eye className="w-4 h-4" />
                  ) : (
                    <EyeOff className="w-4 h-4" />
                  )}
                  <span>
                    {revealAnswers
                      ? 'Correct Answers: Approved'
                      : 'Approve Correct Answers'}
                  </span>
                </button>
              </div>
            </div>

            {/* KPI Summary Row */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xs font-medium text-slate-500">
                  Total Submissions
                </p>
                <p className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                  {stats.count}
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xs font-medium text-slate-500">
                  Average Score
                </p>
                <p className="mt-1 font-mono text-2xl font-bold text-blue-700 tabular-nums">
                  {stats.avgScore}{' '}
                  <span className="text-xs font-normal text-slate-400">/ 200</span>
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xs font-medium text-slate-500">
                  Highest Score
                </p>
                <p className="mt-1 font-mono text-2xl font-bold text-emerald-700 tabular-nums">
                  {stats.topScore}{' '}
                  <span className="text-xs font-normal text-slate-400">/ 200</span>
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <p className="text-xs font-medium text-slate-500">
                  Avg Time / Question
                </p>
                <p className="mt-1 font-mono text-2xl font-bold text-slate-900 tabular-nums">
                  {stats.avgTimePerQ.toFixed(1)}s
                </p>
              </div>
            </div>

            {/* Search, Sort & CSV Toolbar */}
            <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
                <div className="relative flex-1 max-w-xs">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    inputMode="numeric"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search roll number..."
                    aria-label="Search by roll number"
                    className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-300 text-sm font-mono text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortOption)}
                  aria-label="Sort results"
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600 cursor-pointer"
                >
                  <option value="time-desc">Submission Time: Newest</option>
                  <option value="time-asc">Submission Time: Oldest</option>
                  <option value="marks-desc">Marks: Highest First</option>
                  <option value="marks-asc">Marks: Lowest First</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={filteredSubmissions.length === 0}
                  onClick={handleExportCsv}
                  className="h-10 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Export CSV</span>
                </button>

                <button
                  type="button"
                  onClick={() => setConfirmResetAll(true)}
                  className="h-10 px-3.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-700 text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset App Data</span>
                </button>
              </div>
            </div>

            {confirmResetAll && (
              <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-xs sm:text-sm text-red-900">
                  <p className="font-semibold">Reset all examination data?</p>
                  <p className="text-red-700 mt-0.5">
                    This permanently clears all student submissions, roll locks, public leaderboard standings, and hides correct answers.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={resettingAll}
                    onClick={() => setConfirmResetAll(false)}
                    className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={resettingAll}
                    onClick={() => void handleResetAllExamData()}
                    className="h-9 px-4 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-semibold cursor-pointer"
                  >
                    {resettingAll ? 'Resetting...' : 'Confirm Full Reset'}
                  </button>
                </div>
              </div>
            )}

            {/* Results List / Table */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              {filteredSubmissions.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  {submissions.length === 0
                    ? 'No student submissions recorded yet.'
                    : 'No submissions match your roll number search.'}
                </div>
              ) : (
                <>
                  {/* Desktop Table */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                          <th className="py-3 px-4">Roll Number</th>
                          <th className="py-3 px-4">Marks</th>
                          <th className="py-3 px-4">Breakdown</th>
                          <th className="py-3 px-4">Total Time</th>
                          <th className="py-3 px-4">Leaderboard</th>
                          <th className="py-3 px-4">Submitted</th>
                          <th className="py-3 px-4 text-right">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-sm">
                        {filteredSubmissions.map((sub) => {
                          const published = leaderboardByRoll.has(sub.rollNumber);
                          return (
                            <tr
                              key={sub.rollNumber}
                              onClick={() => setSelectedSubmission(sub)}
                              className="hover:bg-slate-50 transition-colors cursor-pointer"
                            >
                              <td className="py-3 px-4 font-mono font-semibold text-slate-900 tabular-nums">
                                {sub.rollNumber}
                              </td>
                              <td className="py-3 px-4 font-mono font-bold text-blue-700 tabular-nums">
                                {sub.totalScore} / 200
                              </td>
                              <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums">
                                {sub.correctCount}C · {sub.incorrectCount}W ·{' '}
                                {sub.unansweredCount}U
                              </td>
                              <td className="py-3 px-4 font-mono text-slate-700 tabular-nums">
                                {sub.totalTimeTaken.toFixed(1)}s
                              </td>
                              <td className="py-3 px-4 text-xs font-medium">
                                <span
                                  className={
                                    published
                                      ? 'text-emerald-700'
                                      : 'text-amber-700'
                                  }
                                >
                                  {published ? 'Approved' : 'Pending'}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                                {formatSubmissionTime(sub)}
                              </td>
                              <td className="py-3 px-4 text-right">
                                <span className="text-xs font-semibold text-blue-700 hover:underline">
                                  View Answers
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Card Rows */}
                  <div className="md:hidden divide-y divide-slate-100">
                    {filteredSubmissions.map((sub) => {
                      const published = leaderboardByRoll.has(sub.rollNumber);
                      return (
                        <button
                          key={sub.rollNumber}
                          type="button"
                          onClick={() => setSelectedSubmission(sub)}
                          className="w-full text-left p-4 hover:bg-slate-50 transition-colors flex items-center justify-between gap-3 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-base text-slate-900 tabular-nums">
                                {sub.rollNumber}
                              </span>
                              <span className="text-xs text-slate-300">·</span>
                              <span
                                className={`text-xs font-medium ${
                                  published ? 'text-emerald-700' : 'text-amber-700'
                                }`}
                              >
                                {published ? 'Published' : 'Pending'}
                              </span>
                            </div>
                            <p className="mt-1 font-mono text-xs text-slate-600 tabular-nums">
                              {sub.correctCount} correct · {sub.totalTimeTaken.toFixed(1)}s ·{' '}
                              {formatSubmissionTime(sub)}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <p className="font-mono text-lg font-bold text-blue-700 tabular-nums">
                              {sub.totalScore}
                            </p>
                            <p className="text-[11px] text-slate-400 font-mono">
                              / 200
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </main>

      {/* Submission Inspector Modal */}
      {selectedSubmission && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Submission details for Roll ${selectedSubmission.rollNumber}`}
        >
          <div className="w-full sm:max-w-3xl max-h-[90dvh] bg-white rounded-t-2xl sm:rounded-2xl border border-slate-200 flex flex-col overflow-hidden">
            <div className="shrink-0 px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-lg font-bold text-slate-900">
                  Roll {selectedSubmission.rollNumber} ·{' '}
                  <span className="font-mono text-blue-700 tabular-nums">
                    {selectedSubmission.totalScore} / 200
                  </span>
                </h2>
                <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                  {selectedSubmission.correctCount} Correct ·{' '}
                  {selectedSubmission.incorrectCount} Incorrect ·{' '}
                  {selectedSubmission.unansweredCount} Unanswered ·{' '}
                  {selectedSubmission.totalTimeTaken.toFixed(1)}s Total
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedSubmission(null);
                  setConfirmDeleteRoll(null);
                }}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
              {selectedSubmission.answers.map((ans, idx) => {
                const q = adminQuestions[idx];
                return (
                  <div
                    key={ans.questionId}
                    className="p-3.5 sm:p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono font-semibold text-slate-700 tabular-nums">
                        Question {idx + 1}
                      </span>
                      <div className="flex items-center gap-2 font-mono tabular-nums">
                        <span className="text-slate-600">
                          {ans.timeTaken.toFixed(2)}s
                        </span>
                        <span aria-hidden="true" className="text-slate-300">
                          ·
                        </span>
                        <span className="font-bold text-slate-900">
                          {ans.marks} / 20
                        </span>
                      </div>
                    </div>

                    {q && (
                      <p className="text-sm font-medium text-slate-900">
                        {q.prompt}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                      <span className="inline-flex items-center gap-1">
                        {ans.selectedOption === 'NONE' ? (
                          <MinusCircle className="w-3.5 h-3.5 text-slate-500" />
                        ) : ans.isCorrect ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-red-600" />
                        )}
                        <span>
                          Selected:{' '}
                          <strong className="font-mono">
                            {ans.selectedOption === 'NONE'
                              ? 'Unanswered'
                              : q
                              ? `${ans.selectedOption} (${
                                  q.options[ans.selectedOption]
                                })`
                              : ans.selectedOption}
                          </strong>
                        </span>
                      </span>

                      {q && (
                        <span className="text-slate-600">
                          Correct:{' '}
                          <strong className="font-mono text-emerald-700">
                            {q.correctOption} ({q.options[q.correctOption]})
                          </strong>
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="shrink-0 px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2.5">
              {confirmDeleteRoll === selectedSubmission.rollNumber ? (
                <div className="flex items-center gap-2 w-full justify-between">
                  <span className="text-xs font-medium text-red-800">
                    Delete submission for {selectedSubmission.rollNumber}?
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={deletingRoll}
                      onClick={() => setConfirmDeleteRoll(null)}
                      className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={deletingRoll}
                      onClick={() =>
                        void handleDeleteRoll(selectedSubmission.rollNumber)
                      }
                      className="h-9 px-3 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-semibold cursor-pointer"
                    >
                      {deletingRoll ? 'Deleting...' : 'Confirm Delete'}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmDeleteRoll(selectedSubmission.rollNumber)
                    }
                    className="h-9 px-3 rounded-lg text-xs font-semibold text-red-700 hover:bg-red-50 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Attempt</span>
                  </button>

                  <div className="flex items-center gap-2 ml-auto">
                    {leaderboardByRoll.has(selectedSubmission.rollNumber) ? (
                      <button
                        type="button"
                        disabled={approvingLeaderboard}
                        onClick={() =>
                          void handleRemoveSingleLeaderboard(
                            selectedSubmission.rollNumber
                          )
                        }
                        className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
                      >
                        Unpublish from Leaderboard
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={approvingLeaderboard}
                        onClick={() =>
                          void handleApproveSingleLeaderboard(selectedSubmission)
                        }
                        className="h-9 px-3 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold cursor-pointer"
                      >
                        Approve on Leaderboard
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setSelectedSubmission(null)}
                      className="h-9 px-4 rounded-lg bg-slate-900 text-white text-xs font-semibold cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
