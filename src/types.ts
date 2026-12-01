export type OptionKey = 'A' | 'B' | 'C' | 'D';
export type StoredOption = OptionKey | 'NONE';

export type SyncStatus = 'synced' | 'syncing' | 'retrying' | 'offline' | 'error';

export interface PublicQuestion {
  index: number;
  id: string;
  prompt: string;
  options: Record<OptionKey, string>;
}

export interface AdminQuestion extends PublicQuestion {
  correctOption: OptionKey;
  explanation: string;
}

export interface QuestionProgress {
  index: number;
  selectedOption: StoredOption;
  remainingMs: number;
  locked: boolean;
}

export interface AnswerRecord {
  questionIndex: number;
  questionId: string;
  selectedOption: StoredOption;
  timeTaken: number;
  isCorrect: boolean;
  marks: number;
}

export interface ExamResultPayload {
  rollNumber: string;
  totalScore: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  totalTimeTaken: number;
  averageTimePerQuestion: number;
  answers: AnswerRecord[];
  integrityToken: string;
  submittedAtIso?: string;
}

export interface SubmissionDocument extends ExamResultPayload {
  submittedAt?: unknown;
}

export interface ExamReceiptDoc extends SubmissionDocument {
  completionToken: string;
}

export interface ExamSessionDoc {
  rollNumber: string;
  sessionId: string;
  status: 'in_progress' | 'completed';
  activeIndex: number;
  startedAt?: unknown;
  activeEnteredAt?: unknown;
  updatedAt?: unknown;
  selections: StoredOption[];
  timeSpentMs: number[];
  locked: boolean[];
  sessionToken: string;
  lastIdempotencyKey: string;
}

export interface SessionAnswerDoc {
  rollNumber: string;
  questionIndex: number;
  questionId: string;
  selectedOption: StoredOption;
  timeSpentMs: number;
  locked: boolean;
  idempotencyKey: string;
  updatedAt?: unknown;
}

export interface LastTransitionRecord {
  questionIndex: number;
  questionId: string;
  selectedOption: StoredOption;
  timeSpentMs: number;
  locked: boolean;
  wasAlreadyLocked: boolean;
}

export interface ServerQuestionPayload {
  completed?: boolean;
  idempotentReplay?: boolean;
  result?: ExamResultPayload;
  completionToken?: string;
  sessionId?: string;
  sessionToken?: string;
  rollNumber?: string;
  questionIndex?: number;
  totalQuestions?: number;
  question?: PublicQuestion;
  remainingMs?: number;
  locked?: boolean;
  progress?: QuestionProgress[];
  selections?: StoredOption[];
  timeSpentMs?: number[];
  lockedList?: boolean[];
  lastTransition?: LastTransitionRecord;
  error?: string;
}

export type RecoveredRollState =
  | { status: 'none' }
  | { status: 'completed'; receipt: ExamReceiptDoc | null }
  | {
      status: 'in_progress';
      session: ExamSessionDoc;
      answersByQuestionId: Record<string, SessionAnswerDoc>;
    };

export interface LeaderboardEntry {
  rollNumber: string;
  totalScore: number;
  correctCount: number;
  totalTimeTaken: number;
  averageTimePerQuestion: number;
  approvedAt?: unknown;
  approvedBy?: string;
}

export interface ExamConfigDoc {
  revealCorrectAnswers: boolean;
  updatedAt?: unknown;
  updatedBy?: string;
}

export interface RollValidationResult {
  valid: boolean;
  normalizedRoll: string | null;
  error: string | null;
}

export function normalizeRollNumberInput(rawInput: string): RollValidationResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      normalizedRoll: null,
      error: 'Please enter your roll number.',
    };
  }
  if (!/^[0-9]+$/.test(trimmed)) {
    return {
      valid: false,
      normalizedRoll: null,
      error: 'Roll number must contain digits only (no spaces or letters).',
    };
  }
  if (trimmed.length === 2) {
    return {
      valid: true,
      normalizedRoll: `109${trimmed}`,
      error: null,
    };
  }
  if (trimmed.length === 5) {
    return {
      valid: true,
      normalizedRoll: trimmed,
      error: null,
    };
  }
  return {
    valid: false,
    normalizedRoll: null,
    error: 'Enter your complete 5-digit roll number (e.g., 10925) or the last 2 digits (e.g., 25).',
  };
}
