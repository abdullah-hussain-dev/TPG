import type { QuestionType } from './api.ts'

export const QUESTION_TYPE_OPTIONS: { value: QuestionType; label: string }[] = [
  { value: 'mcq', label: 'MCQ' },
  { value: 'short', label: 'Short' },
  { value: 'long', label: 'Long' },
  { value: 'fill_blank', label: 'Fill blank' },
  { value: 'true_false', label: 'True/False' },
  { value: 'definition', label: 'Definition' },
  { value: 'numerical', label: 'Numerical' },
  { value: 'structured', label: 'Structured' },
]

export const QUESTION_TYPE_LABEL: Record<string, string> = Object.fromEntries(
  QUESTION_TYPE_OPTIONS.map((t) => [t.value, t.label]),
)

export const DIFFICULTY_LABEL: Record<string, string> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
  mixed: 'Mixed',
}
