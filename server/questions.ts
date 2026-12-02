import rawQuestions from '../questions.json';
import type { AdminQuestion, OptionKey } from '../src/types';

interface QuestionJsonItem {
  id?: string;
  prompt: string;
  options: Record<OptionKey, string>;
  correctOption: OptionKey;
  explanation?: string;
}

export const EXAM_QUESTIONS: AdminQuestion[] = (rawQuestions as QuestionJsonItem[]).map(
  (q, idx) => ({
    index: idx,
    id: q.id?.trim() || `q${idx + 1}`,
    prompt: q.prompt,
    options: q.options,
    correctOption: q.correctOption,
    explanation: q.explanation ?? '',
  })
);
