# Security Specification & Payload-First TDD

## 1. Data Invariants
1. **Normalized Roll Number Uniqueness**: Every student submission and persistent session is keyed strictly by its 5-digit numeric roll number (`^[0-9]{5}$`). Creating a submission requires atomically creating matching `rollLocks/{rollNumber}` and `examReceipts/{rollNumber}` documents in the same transaction (`existsAfter`), and updates to completed attempts are forbidden (`allow update: if false`).
2. **No Score or Answer Enumeration by Students**: Students cannot `list` `examSessions`, `answers`, `idempotency`, `submissions`, or `examReceipts`. `submissions` (and admin question keys) are readable only by verified administrators. `examReceipts/{rollNumber}` stores student-recoverable completion metrics without exposing `correctOption` or `explanation`.
3. **Zero Data Loss Session & Idempotency Guards**:
   - `examSessions/{rollNumber}` cannot be created if `rollLocks/{rollNumber}` already exists.
   - `examSessions/{rollNumber}` becomes immutable once `status == 'completed'`.
   - `answers/{questionId}` and `idempotency/{idempotencyKey}` require parent `examSessions/{rollNumber}.status == 'in_progress'` (Master Gate).
   - Once `answers/{questionId}.locked == true`, it cannot be updated again; `idempotency/{idempotencyKey}` is write-once (`allow update: if false`).
4. **Strict Boundary & Shape Validation**: All string fields have explicit `.size()` caps, `totalScore` is bounded `[0, 200]`, counts sum to `10`, `answers` has exact length `10` with valid option codes, `timeSpentMs` is bounded `[0, 30000]`, and server timestamps must equal `request.time`.
5. **Verified Admin Control**: Only a verified Google-authenticated administrator (`email_verified == true` and authorized email) can read `submissions`, modify `examConfig`, publish `leaderboard` entries, or reset/delete records.

## 2. Adversarial Attack Payloads
1. **Ghost Field Shadow Write (`submissions/10925`)**: Payload includes extra `isAdminOverride: true` field -> rejected by `keys().hasOnly(...)`.
2. **Duplicate Attempt Overwrite (`submissions/10925`)**: Attempting `create` or `update` on an already-submitted `10925` -> rejected (`allow update: if false`, `create` fails on existing doc).
3. **Orphaned Lock Without Submission & Receipt (`rollLocks/10925`)**: Creating `rollLocks/10925` without atomically creating `submissions/10925` and `examReceipts/10925` -> rejected by `existsAfter(...)`.
4. **Orphaned Submission Without Lock & Receipt (`submissions/10925`)**: Creating `submissions/10925` without `rollLocks/10925` and `examReceipts/10925` -> rejected by `existsAfter(...)`.
5. **Score Overflow (`totalScore: 999`)**: Attempting to submit a score above 200 -> rejected by `totalScore <= 200`.
6. **Count Mismatch (`correctCount: 8, incorrectCount: 5, unansweredCount: 0`)**: Counts not summing to 10 -> rejected by `(correctCount + incorrectCount + unansweredCount) == 10`.
7. **Client Timestamp Forgery (`submittedAt: "2020-01-01T00:00:00Z"`)**: Passing forged timestamp instead of `request.time` -> rejected by `submittedAt == request.time`.
8. **Invalid Roll Number ID (`submissions/admin_hack` or 1.5KB ID)**: Non-5-digit document ID -> rejected by `isValidRollNumber(rollNumber)`.
9. **Wrong Answer Array Length (`answers: [...]` of length 2)**: Incomplete or oversized array -> rejected by `answers.size() == 10`.
10. **Answer Option Injection (`selectedOption: "Z"`)**: Invalid option value -> rejected by `selectedOption in ['A', 'B', 'C', 'D', 'NONE']`.
11. **Unverified Admin Email Spoof (`email_verified: false`)**: Admin request where `email_verified` is false -> rejected by `request.auth.token.email_verified == true`.
12. **Student Listing All Submissions (`list /submissions` or `list /examSessions`)**: Unauthenticated or non-admin user running a collection query -> rejected by `allow list: if isRootAdmin()`.
13. **Session Creation After Completion (`create /examSessions/10925`)**: Creating a new session when `rollLocks/10925` exists -> rejected by `!exists(/databases/.../rollLocks/$(rollNumber))`.
14. **Mutating Completed Session or Locked Answer (`update /examSessions/10925` or `/answers/q1`)**: Modifying session when `status == 'completed'` or updating answer when `locked == true` -> rejected by `existing().status == 'in_progress'` and `existing().locked == false`.
15. **Orphaned Receipt (`create /examReceipts/10925`)**: Creating receipt without `rollLocks` and `submissions` -> rejected by `existsAfter(...)`.
