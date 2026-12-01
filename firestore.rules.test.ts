/**
 * Security Rules Specification & Verification Matrix
 * Maps each adversarial payload from security_spec.md
 * to the exact Firestore rule invariant that denies it with PERMISSION_DENIED.
 */

export interface SecurityTestCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  expectedOutcome: 'PERMISSION_DENIED';
  enforcingGuard: string;
}

export const SECURITY_REGRESSION_CASES: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Shadow write with ghost field on submission',
    operation: 'create',
    path: '/submissions/10925',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'data.keys().hasOnly([...]) inside isValidSubmission',
  },
  {
    id: 2,
    name: 'Update or overwrite existing submission',
    operation: 'update',
    path: '/submissions/10925',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'allow update: if false on /submissions/{rollNumber}',
  },
  {
    id: 3,
    name: 'Create rollLock without atomic submission and receipt',
    operation: 'create',
    path: '/rollLocks/10925',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'existsAfter(submissions) && existsAfter(examReceipts)',
  },
  {
    id: 4,
    name: 'Create submission without atomic rollLock and receipt',
    operation: 'create',
    path: '/submissions/10925',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'existsAfter(rollLocks) && existsAfter(examReceipts)',
  },
  {
    id: 5,
    name: 'Submit score exceeding maximum 200',
    operation: 'create',
    path: '/submissions/10925',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'data.totalScore >= 0 && data.totalScore <= 200',
  },
  {
    id: 6,
    name: 'Submit mismatched question counts',
    operation: 'create',
    path: '/submissions/10925',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: '(data.correctCount + data.incorrectCount + data.unansweredCount) == 10',
  },
  {
    id: 7,
    name: 'Forge client timestamp on submission or session',
    operation: 'create',
    path: '/submissions/10925',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'data.submittedAt == request.time',
  },
  {
    id: 8,
    name: 'Path poisoning with invalid rollNumber ID',
    operation: 'create',
    path: '/submissions/admin_payload',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'isValidRollNumber(rollNumber)',
  },
  {
    id: 9,
    name: 'Submit answers array with length != 10',
    operation: 'create',
    path: '/submissions/10925',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'data.answers.size() == 10',
  },
  {
    id: 10,
    name: 'Submit invalid answer option value',
    operation: 'create',
    path: '/submissions/10925',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: "data.answers[0].selectedOption in ['A', 'B', 'C', 'D', 'NONE']",
  },
  {
    id: 11,
    name: 'Admin access with unverified email token',
    operation: 'list',
    path: '/submissions',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'request.auth.token.email_verified == true in isRootAdmin()',
  },
  {
    id: 12,
    name: 'Unauthenticated student scraping all submissions or sessions',
    operation: 'list',
    path: '/examSessions',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'allow list: if isRootAdmin()',
  },
  {
    id: 13,
    name: 'Create new examSession after rollLock already exists',
    operation: 'create',
    path: '/examSessions/10925',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: '!exists(/databases/$(database)/documents/rollLocks/$(rollNumber))',
  },
  {
    id: 14,
    name: 'Modify completed session or locked question answer',
    operation: 'update',
    path: '/examSessions/10925/answers/q1',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: "existing().locked == false && get(examSession).data.status == 'in_progress'",
  },
  {
    id: 15,
    name: 'Overwrite immutable idempotency record',
    operation: 'update',
    path: '/examSessions/10925/idempotency/key_1',
    expectedOutcome: 'PERMISSION_DENIED',
    enforcingGuard: 'allow update: if false on /idempotency/{idempotencyKey}',
  },
];
