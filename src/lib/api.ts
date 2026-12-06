/** Small typed API client. Cookies ride along automatically (same-origin). */

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

type RequestOptions = Omit<RequestInit, 'body'> & { body?: unknown }

async function apiError(res: Response): Promise<never> {
  let message = `Request failed (${res.status})`
  try {
    const data = (await res.json()) as { error?: string }
    if (data?.error) message = data.error
  } catch {
    /* non-JSON error body */
  }
  throw new ApiError(res.status, message)
}

async function request<T>(path: string, init: RequestOptions = {}): Promise<T> {
  const { body: rawBody, ...rest } = init
  const body = rawBody !== undefined ? JSON.stringify(rawBody) : undefined
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...rest,
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body,
    })
  } catch {
    throw new ApiError(0, 'Cannot reach the TPG server. Is it running?')
  }
  if (!res.ok) await apiError(res)
  return (await res.json()) as T
}

/** Fetch a binary export and save it with the server-provided filename. */
async function download(path: string, fallbackName: string): Promise<void> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, { credentials: 'same-origin' })
  } catch {
    throw new ApiError(0, 'Cannot reach the TPG server. Is it running?')
  }
  if (!res.ok) await apiError(res)

  const blob = await res.blob()
  const disposition = res.headers.get('content-disposition') ?? ''
  let filename = fallbackName
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition)
  const ascii = /filename="([^"]+)"/i.exec(disposition)
  if (utf8?.[1]) {
    try {
      filename = decodeURIComponent(utf8[1])
    } catch {
      /* keep fallback */
    }
  } else if (ascii?.[1]) {
    filename = ascii[1]
  }

  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body: unknown) => request<T>(path, { method: 'POST', body }),
  put: <T>(path: string, body: unknown) => request<T>(path, { method: 'PUT', body }),
  patch: <T>(path: string, body: unknown) => request<T>(path, { method: 'PATCH', body }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
  upload: <T>(path: string, form: FormData) =>
    request<T>(path, { method: 'POST', body: form }),
  download,
}

// ---------- shared API types ----------

export interface User {
  id: number
  email: string
  name: string
  role: 'teacher' | 'student'
  institution: string | null
}

export interface Stats {
  counts: {
    papers: number
    questions: number
    books: number
    approvedQuestions: number
  }
  recentPapers: {
    id: number
    title: string
    status: string
    createdAt: string
    totalMarks: number | null
  }[]
}

// ---------- content types ----------

export interface Book {
  id: number
  title: string
  board: string | null
  classLevel: string | null
  subject: string | null
  sourceType: string
  sourceAttribution: string | null
  sourceUrl: string | null
  status: 'processing' | 'ready' | 'error'
  statusDetail: string | null
  extractionMethod: 'text' | 'ocr' | 'mixed' | 'docx' | 'txt' | null
  pageCount: number | null
  textPageCount: number | null
  ocrPageCount: number | null
  ocrFailedPages: number | null
  createdAt: string
  chapterCount?: number
  chunkCount?: number
}

export interface Chapter {
  id: number
  number: number | null
  title: string
  pageStart: number | null
  pageEnd: number | null
  chunkCount: number
}

export interface Topic {
  id: number
  title: string
  chapterId: number
}

export type QuestionType =
  | 'mcq' | 'short' | 'long' | 'fill_blank'
  | 'true_false' | 'definition' | 'numerical' | 'structured'

export interface Question {
  id: number
  type: QuestionType
  text: string
  options: string[] | null
  answer: string | null
  explanation: string | null
  marks: number
  difficulty: 'easy' | 'medium' | 'hard'
  board: string | null
  classLevel: string | null
  subject: string | null
  chapterId: number | null
  topicId: number | null
  bookId: number | null
  sourceRef: string | null
  origin: 'manual' | 'ai' | 'rule' | 'import'
  generationMethod: 'ai' | 'rule' | null
  verified: boolean
  status: 'draft' | 'approved' | 'rejected'
  tags: string[]
  createdAt: string
  updatedAt: string
}

// ---------- AI types ----------

export interface AIProviderPreset {
  id: string
  name: string
  kind: 'openai' | 'anthropic'
  baseUrl: string
  defaultModel: string
  keyRequired: boolean
  local: boolean
  freeTier: boolean
  docsUrl: string
  envVarName: string
  configured: boolean
  hasKey: boolean
}

export interface AIConfigInfo {
  configured: boolean
  providerId: string | null
  modelId: string | null
  baseUrl: string | null
  hasKey: boolean
  keySource: 'env' | 'vault' | 'none'
  envVarName: string | null
}

export interface GenerationResult {
  mode: 'ai' | 'rules'
  provider: string | null
  model: string | null
  created: number
  skipped: number
  fallbackReason: string | null
  questionIds: number[]
}

// ---------- paper types ----------

export interface PaperConfig {
  subject: string | null
  classLevel: string | null
  board: string | null
  durationMinutes: number | null
  instructions: string | null
  bookId: number | null
  totalMarks: number
  warnings: string[]
}

export interface PaperQuestion {
  id: number
  type: QuestionType
  text: string
  options: string[] | null
  answer: string | null
  explanation: string | null
  marks: number
  difficulty: 'easy' | 'medium' | 'hard' | null
  sourceRef: string | null
  status: 'draft' | 'approved' | 'rejected' | null
  verified: boolean
  origin: string
  generationMethod: 'ai' | 'rule' | null
}

export interface PaperItem {
  id: number
  position: number
  marks: number
  marksOverride: number | null
  question: PaperQuestion | null
  missing: boolean
}

export interface PaperSection {
  id: number
  position: number
  title: string
  instructions: string | null
  questions: PaperItem[]
}

export interface PaperSummary {
  id: number
  title: string
  status: 'draft' | 'final'
  subject: string | null
  classLevel: string | null
  board: string | null
  durationMinutes: number | null
  questionCount: number
  totalMarks: number
  shareCount?: number | null
  ownerName: string
  createdAt: string
  updatedAt: string
}

export interface PaperDetail {
  id: number
  title: string
  status: 'draft' | 'final'
  config: PaperConfig
  totalMarks: number
  questionCount: number
  unapproved: number
  sharedCount?: number | null
  sections: PaperSection[]
  createdAt: string
  updatedAt: string
}

// ---------- sharing ----------

export interface StudentOption {
  id: number
  name: string
  email: string
  institution: string | null
  sharedCount: number
}

export interface PaperShare {
  studentId: number
  name: string
  email: string
  institution: string | null
  sharedAt: string
}
