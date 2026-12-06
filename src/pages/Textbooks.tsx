import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  Upload,
  LibraryBig,
  FileText,
  AlertTriangle,
  ChevronRight,
  Trash2,
  Plus,
  Pencil,
  Check,
  X,
  BookOpen,
  Link2,
  ExternalLink,
  Loader2,
} from 'lucide-react'
import { api, type Book, type Chapter, type Topic } from '../lib/api.ts'
import { PageHeader } from '../components/layout/AppShell.tsx'
import { Badge, Button, EmptyState, ErrorText, Field, GlassPanel, Input, Select } from '../components/ui.tsx'

const BOARDS = [
  'PCTB (Punjab Curriculum & Textbook Board)',
  'Federal Board (FDE/FBISE)',
  'Sindh Board (STBB)',
  'KPK Board (KPTBB)',
  'Balochistan Board (BTBB)',
  'Cambridge / O-A Levels',
  'Other',
]

function StatusBadge({ book }: { book: Book }) {
  if (book.status === 'ready') return <Badge tone="success">ready</Badge>
  if (book.status === 'processing') {
    return (
      <Badge tone="accent">
        <Loader2 size={11} className="animate-spin" /> processing
      </Badge>
    )
  }
  return <Badge tone="danger"><AlertTriangle size={11} /> error</Badge>
}

const METHOD_LABEL: Record<NonNullable<Book['extractionMethod']>, string> = {
  text: 'text layer',
  ocr: 'OCR',
  mixed: 'text + OCR',
  docx: 'DOCX',
  txt: 'TXT',
}

function ExtractionBadges({ book }: { book: Book }) {
  if (!book.extractionMethod) return null
  const tone = book.extractionMethod === 'ocr' ? 'warning' : book.extractionMethod === 'mixed' ? 'accent' : 'neutral'
  return (
    <>
      <Badge tone={tone}>{METHOD_LABEL[book.extractionMethod]}</Badge>
      {book.pageCount !== null && <Badge>{book.pageCount} pages</Badge>}
      {book.ocrPageCount ? <Badge tone="warning">{book.ocrPageCount} OCR pages</Badge> : null}
    </>
  )
}

// ---------------- Upload / URL import panel ----------------

interface OcrStatus {
  available: boolean
  source: 'local' | 'system' | null
  version: string | null
  installCommand: string
}

function UploadPanel({ onDone, onCancel }: { onDone: (book: Book) => void; onCancel: () => void }) {
  const [mode, setMode] = useState<'file' | 'url'>('file')
  const [file, setFile] = useState<File | null>(null)
  const [url, setUrl] = useState('')
  const [title, setTitle] = useState('')
  const [subject, setSubject] = useState('')
  const [classLevel, setClassLevel] = useState('')
  const [board, setBoard] = useState('')
  const [sourceType, setSourceType] = useState('upload')
  const [attribution, setAttribution] = useState('')
  const [ocr, setOcr] = useState<OcrStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    api
      .get<OcrStatus>('/books/ocr-status')
      .then((status) => {
        if (!cancelled) setOcr(status)
      })
      .catch(() => {
        /* the importer still works for text PDFs */
      })
    return () => {
      cancelled = true
    }
  }, [])

  function switchMode(next: 'file' | 'url') {
    setMode(next)
    setError(null)
    if (next === 'url' && sourceType === 'upload') setSourceType('public')
    if (next === 'file' && sourceType === 'public') setSourceType('upload')
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)

    if (mode === 'file' && !file) {
      setError('Choose a PDF, DOCX or TXT file first.')
      return
    }
    if (mode === 'url' && !url.trim()) {
      setError('Paste a public PDF, DOCX or TXT link first.')
      return
    }

    setBusy(true)
    try {
      if (mode === 'file') {
        const form = new FormData()
        form.append('file', file as File)
        if (title.trim()) form.append('title', title.trim())
        if (subject.trim()) form.append('subject', subject.trim())
        if (classLevel.trim()) form.append('class_level', classLevel.trim())
        if (board) form.append('board', board)
        form.append('source_type', sourceType)
        if (attribution.trim()) form.append('source_attribution', attribution.trim())
        const res = await api.upload<{ book: Book }>('/books/upload', form)
        onDone(res.book)
      } else {
        const res = await api.post<{ book: Book }>('/books/import-url', {
          url: url.trim(),
          title: title.trim() || undefined,
          subject: subject.trim() || undefined,
          class_level: classLevel.trim() || undefined,
          board: board || undefined,
          source_type: sourceType,
          source_attribution: attribution.trim() || undefined,
        })
        onDone(res.book)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <GlassPanel strong className="p-6">
      <h2 className="mb-4 flex items-center gap-2 font-display text-lg font-semibold">
        {mode === 'file' ? (
          <Upload size={18} className="text-[--color-accent]" />
        ) : (
          <Link2 size={18} className="text-[--color-accent]" />
        )}
        Import textbook
      </h2>

      <div className="mb-5 inline-flex rounded-xl border border-[--color-border] bg-black/20 p-1">
        <button
          type="button"
          className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
            mode === 'file' ? 'bg-[--color-accent]/15 text-[--color-accent]' : 'text-[--color-text-dim] hover:text-[--color-text]'
          }`}
          onClick={() => switchMode('file')}
        >
          <Upload size={14} className="mr-1.5 inline" /> Upload file
        </button>
        <button
          type="button"
          className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
            mode === 'url' ? 'bg-[--color-accent]/15 text-[--color-accent]' : 'text-[--color-text-dim] hover:text-[--color-text]'
          }`}
          onClick={() => switchMode('url')}
        >
          <Link2 size={14} className="mr-1.5 inline" /> Import from URL
        </button>
      </div>

      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {mode === 'file' ? (
          <div className="sm:col-span-2">
            <Field
              label="File"
              hint="PDF, DOCX or TXT up to 150 MB. Scanned PDF pages are OCR'd automatically when local Tesseract is installed."
            >
              <input
                type="file"
                accept=".pdf,.docx,.txt"
                className="input file:mr-3 file:rounded-md file:border-0 file:bg-[--color-accent]/15 file:px-3 file:py-1 file:text-[--color-accent]"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null
                  setFile(f)
                  if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ''))
                }}
              />
            </Field>
          </div>
        ) : (
          <div className="sm:col-span-2">
            <Field
              label="Public file URL"
              hint="Direct PDF/DOCX/TXT link or a Google Drive file link. Local and private addresses are blocked."
            >
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.edu/books/physics-9.pdf"
                inputMode="url"
              />
            </Field>
          </div>
        )}

        <Field label="Title" hint="Leave blank to use the file name.">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Physics 9 — PCTB" />
        </Field>
        <Field label="Subject">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. Physics" />
        </Field>
        <Field label="Class">
          <Input value={classLevel} onChange={(e) => setClassLevel(e.target.value)} placeholder="e.g. Class 9" />
        </Field>
        <Field label="Board">
          <select className="input" value={board} onChange={(e) => setBoard(e.target.value)}>
            <option value="">— none —</option>
            {BOARDS.map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
        </Field>
        <Field label="Source type">
          <Select value={sourceType} onChange={(e) => setSourceType(e.target.value)}>
            <option value="upload">User-uploaded</option>
            <option value="public">Official public PDF</option>
            <option value="oer">Open educational resource</option>
            <option value="question_bank">Institution question bank</option>
          </Select>
        </Field>
        <Field label="Attribution / source (optional)" hint="Preserved with the book and used in paper footers.">
          <Input
            value={attribution}
            onChange={(e) => setAttribution(e.target.value)}
            placeholder="e.g. PCTB official textbook, 2025-26"
          />
        </Field>

        {ocr && !ocr.available && (
          <div className="sm:col-span-2 rounded-lg border border-[--color-warning]/25 bg-[--color-warning]/10 px-3 py-2 text-xs text-[--color-warning]">
            Local OCR is not installed. Scanned books will import with no text. Run{' '}
            <code className="rounded bg-black/30 px-1 py-0.5">{ocr.installCommand}</code> to enable it.
          </div>
        )}
        {ocr?.available && (
          <p className="sm:col-span-2 text-xs text-[--color-text-faint]">
            Local OCR ready{ocr.version ? ` — ${ocr.version}` : ''}. OCR text can contain recognition errors.
          </p>
        )}

        <div className="sm:col-span-2">
          <ErrorText>{error}</ErrorText>
        </div>
        <div className="sm:col-span-2 flex gap-2">
          <Button type="submit" loading={busy}>
            {mode === 'file' ? <Upload size={15} /> : <Link2 size={15} />}
            {mode === 'file' ? 'Import & extract' : 'Start import'}
          </Button>
          <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        </div>
      </form>
    </GlassPanel>
  )
}

// ---------------- Book detail ----------------

function BookDetail({ bookId, onBack }: { bookId: number; onBack: () => void }) {
  const [book, setBook] = useState<Book | null>(null)
  const [chapters, setChapters] = useState<Chapter[]>([])
  const [topics, setTopics] = useState<Topic[]>([])
  const [error, setError] = useState<string | null>(null)
  const [renamingId, setRenamingId] = useState<number | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [newChapter, setNewChapter] = useState('')
  const [topicFor, setTopicFor] = useState<number | null>(null)
  const [topicValue, setTopicValue] = useState('')
  const [preview, setPreview] = useState<{ chapterId: number; texts: string[] } | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ book: Book; chapters: Chapter[]; topics: Topic[] }>(`/books/${bookId}`)
      setBook(res.book)
      setChapters(res.chapters)
      setTopics(res.topics)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load book')
    }
  }, [bookId])

  useEffect(() => {
    void load()
  }, [load])

  // Poll while a URL import or OCR job is running.
  useEffect(() => {
    if (book?.status !== 'processing') return
    const timer = window.setInterval(() => void load(), 2500)
    return () => window.clearInterval(timer)
  }, [book?.status, load])

  async function delChapter(id: number) {
    if (!window.confirm('Delete this chapter? Extracted text for its pages is removed too.')) return
    await api.del(`/books/${bookId}/chapters/${id}`)
    void load()
  }

  async function addChapter() {
    const title = newChapter.trim()
    if (!title) return
    await api.post(`/books/${bookId}/chapters`, { title })
    setNewChapter('')
    void load()
  }

  async function addTopic(chapterId: number) {
    const title = topicValue.trim()
    if (!title) return
    await api.post(`/books/${bookId}/chapters/${chapterId}/topics`, { title })
    setTopicValue('')
    setTopicFor(null)
    void load()
  }

  async function showPreview(chapterId: number) {
    if (preview?.chapterId === chapterId) {
      setPreview(null)
      return
    }
    try {
      const res = await api.get<{ chunks: { text: string }[] }>(`/books/${bookId}/chunks?chapter_id=${chapterId}`)
      setPreview({ chapterId, texts: res.chunks.map((ck) => ck.text) })
    } catch {
      setPreview({ chapterId, texts: [] })
    }
  }

  if (error) return <ErrorText>{error}</ErrorText>
  if (!book) return <p className="text-sm text-[--color-text-dim]">Loading…</p>

  return (
    <>
      <button onClick={onBack} className="mb-4 text-sm text-[--color-text-dim] hover:text-[--color-text]">
        ← All textbooks
      </button>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">{book.title}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-[--color-text-dim]">
            <StatusBadge book={book} />
            {book.subject && <Badge>{book.subject}</Badge>}
            {book.classLevel && <Badge>{book.classLevel}</Badge>}
            <ExtractionBadges book={book} />
            {book.sourceAttribution && <span className="text-xs">{book.sourceAttribution}</span>}
            {book.sourceUrl && (
              <a
                href={book.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-[--color-accent] hover:underline"
              >
                source <ExternalLink size={11} />
              </a>
            )}
          </div>
          {book.status === 'error' && book.statusDetail && <ErrorText>{book.statusDetail}</ErrorText>}
          {book.status === 'processing' && (
            <p className="mt-2 flex items-center gap-2 text-sm text-[--color-accent]">
              <Loader2 size={14} className="animate-spin" />
              {book.statusDetail ?? 'Processing…'}
            </p>
          )}
          {book.status === 'ready' && book.statusDetail && (
            <p className="mt-2 flex items-start gap-2 rounded-lg border border-[--color-warning]/25 bg-[--color-warning]/10 px-3 py-2 text-xs text-[--color-warning]">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{book.statusDetail}</span>
            </p>
          )}
        </div>
        <Button
          variant="danger"
          onClick={async () => {
            if (!window.confirm(`Delete "${book.title}" permanently, including extracted text?`)) return
            await api.del(`/books/${bookId}`)
            onBack()
          }}
        >
          <Trash2 size={15} /> Delete book
        </Button>
      </div>

      <GlassPanel className="p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
            <BookOpen size={18} className="text-[--color-accent]" /> Chapters ({chapters.length})
          </h2>
          {book.status !== 'processing' && (
            <div className="flex gap-2">
              <Input
                className="w-52"
                value={newChapter}
                onChange={(e) => setNewChapter(e.target.value)}
                placeholder="Add chapter…"
                onKeyDown={(e) => e.key === 'Enter' && void addChapter()}
              />
              <Button variant="outline" onClick={() => void addChapter()}>
                <Plus size={15} /> Add
              </Button>
            </div>
          )}
        </div>

        {chapters.length === 0 && book.status === 'processing' && (
          <div className="flex items-center gap-3 rounded-xl border border-[--color-border] bg-black/20 px-4 py-5 text-sm text-[--color-text-dim]">
            <Loader2 size={18} className="animate-spin text-[--color-accent]" />
            <span>
              Extracting text and detecting chapters… Scanned books can take several minutes.
            </span>
          </div>
        )}

        {chapters.length === 0 && book.status !== 'processing' && (
          <EmptyState
            icon={<FileText size={24} />}
            title="No chapters detected"
            description="Either the book has no extractable text, or headings weren't recognized. You can add chapters manually — they're fully editable."
          />
        )}

        <div className="flex flex-col divide-y divide-white/5">
          {chapters.map((ch) => {
            const chTopics = topics.filter((t) => t.chapterId === ch.id)
            return (
              <div key={ch.id} className="py-3">
                <div className="flex items-center gap-3">
                  {renamingId === ch.id ? (
                    <>
                      <Input
                        className="flex-1"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={async (e) => {
                          if (e.key === 'Enter' && renameValue.trim()) {
                            await api.patch(`/books/${bookId}/chapters/${ch.id}`, { title: renameValue.trim() })
                            setRenamingId(null)
                            void load()
                          }
                          if (e.key === 'Escape') setRenamingId(null)
                        }}
                      />
                      <Button
                        variant="ghost"
                        onClick={async () => {
                          if (!renameValue.trim()) return
                          await api.patch(`/books/${bookId}/chapters/${ch.id}`, { title: renameValue.trim() })
                          setRenamingId(null)
                          void load()
                        }}
                      >
                        <Check size={15} />
                      </Button>
                      <Button variant="ghost" onClick={() => setRenamingId(null)}><X size={15} /></Button>
                    </>
                  ) : (
                    <>
                      <span className="w-16 shrink-0 text-xs tabular-nums text-[--color-text-faint]">
                        {ch.number !== null ? `Ch ${ch.number}` : '—'}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{ch.title}</span>
                      <span className="shrink-0 text-xs tabular-nums text-[--color-text-faint]">
                        {ch.pageStart !== null ? `p. ${ch.pageStart}${ch.pageEnd !== ch.pageStart ? `–${ch.pageEnd}` : ''}` : 'no pages'}
                        {` · ${ch.chunkCount} chunks`}
                      </span>
                      <Button variant="ghost" onClick={() => void showPreview(ch.id)} title="Preview extracted text">
                        <ChevronRight size={15} className={preview?.chapterId === ch.id ? 'rotate-90 transition' : 'transition'} />
                      </Button>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setRenamingId(ch.id)
                          setRenameValue(ch.title)
                        }}
                      >
                        <Pencil size={14} />
                      </Button>
                      <Button variant="ghost" onClick={() => void delChapter(ch.id)}><Trash2 size={14} /></Button>
                    </>
                  )}
                </div>

                {preview?.chapterId === ch.id && (
                  <div className="mx-1 mt-2 flex flex-col gap-2 rounded-xl border border-[--color-border] bg-black/20 p-3">
                    {preview.texts.length === 0 && <p className="text-xs text-[--color-text-faint]">No text extracted for this chapter.</p>}
                    {preview.texts.slice(0, 3).map((t, i) => (
                      <p key={i} className="max-h-32 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[--color-text-dim]">
                        {t.slice(0, 800)}
                        {t.length > 800 ? '…' : ''}
                      </p>
                    ))}
                  </div>
                )}

                {chTopics.length > 0 && (
                  <div className="mt-2 ml-16 flex flex-wrap gap-1.5">
                    {chTopics.map((t) => (
                      <span key={t.id} className="group inline-flex items-center gap-1 rounded-full border border-[--color-border] bg-white/[0.03] px-2.5 py-0.5 text-xs">
                        {t.title}
                        <button
                          className="text-[--color-text-faint] opacity-0 transition group-hover:opacity-100 hover:text-[--color-danger]"
                          onClick={async () => {
                            await api.del(`/books/${bookId}/chapters/${ch.id}/topics/${t.id}`)
                            void load()
                          }}
                          aria-label={`Delete topic ${t.title}`}
                        >
                          <X size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {topicFor === ch.id ? (
                  <div className="mt-2 ml-16 flex gap-2">
                    <Input
                      className="w-52"
                      value={topicValue}
                      onChange={(e) => setTopicValue(e.target.value)}
                      placeholder="Topic name…"
                      onKeyDown={(e) => e.key === 'Enter' && void addTopic(ch.id)}
                    />
                    <Button variant="outline" onClick={() => void addTopic(ch.id)}>Add topic</Button>
                    <Button variant="ghost" onClick={() => setTopicFor(null)}>Cancel</Button>
                  </div>
                ) : (
                  <button
                    className="mt-2 ml-16 text-xs text-[--color-text-faint] hover:text-[--color-accent]"
                    onClick={() => {
                      setTopicFor(ch.id)
                      setTopicValue('')
                    }}
                  >
                    + add topics
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </GlassPanel>
    </>
  )
}

// ---------------- Page ----------------

export function Textbooks() {
  const [books, setBooks] = useState<Book[] | null>(null)
  const [showUpload, setShowUpload] = useState(false)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ books: Book[] }>('/books')
      setBooks(res.books)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load textbooks')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Keep list progress fresh while any book is downloading or OCRing.
  useEffect(() => {
    if (!books?.some((b) => b.status === 'processing')) return
    const timer = window.setInterval(() => void load(), 3000)
    return () => window.clearInterval(timer)
  }, [books, load])

  if (selectedId !== null) {
    return (
      <div className="animate-fade-in">
        <BookDetail bookId={selectedId} onBack={() => setSelectedId(null)} />
      </div>
    )
  }

  return (
    <>
      <PageHeader
        title="Textbooks"
        subtitle="Import from a file or public URL, then organize by chapter, topic and page"
        actions={
          <Button onClick={() => setShowUpload((s) => !s)}>
            <Upload size={15} /> Import textbook
          </Button>
        }
      />

      {showUpload && (
        <div className="mb-6">
          <UploadPanel
            onDone={(book) => {
              setShowUpload(false)
              void load()
              setSelectedId(book.id)
            }}
            onCancel={() => setShowUpload(false)}
          />
        </div>
      )}

      <ErrorText>{error}</ErrorText>

      {books && books.length === 0 && !showUpload && (
        <EmptyState
          icon={<LibraryBig size={28} />}
          title="No textbooks yet"
          description="Import a PDF, DOCX or TXT file, or paste a public/Google Drive link. TPG extracts text, OCRs scanned pages when needed, and keeps page numbers for source citations."
          action={<Button onClick={() => setShowUpload(true)}>Import your first book</Button>}
        />
      )}

      {books && books.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {books.map((b) => (
            <GlassPanel key={b.id} className="animate-fade-up p-5 transition hover:border-white/15">
              <button className="w-full text-left" onClick={() => setSelectedId(b.id)}>
                <div className="flex items-start justify-between gap-3">
                  <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-[--color-accent]/10 text-[--color-accent]">
                    <LibraryBig size={18} />
                  </div>
                  <StatusBadge book={b} />
                </div>
                <p className="mt-3 line-clamp-2 font-semibold">{b.title}</p>
                <p className="mt-1 text-sm text-[--color-text-dim]">
                  {[b.subject, b.classLevel].filter(Boolean).join(' · ') || 'No subject set'}
                </p>
                <p className="mt-2 text-xs tabular-nums text-[--color-text-faint]">
                  {b.chapterCount ?? 0} chapters · {b.chunkCount ?? 0} text chunks
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <ExtractionBadges book={b} />
                </div>
              </button>
            </GlassPanel>
          ))}
        </div>
      )}
    </>
  )
}
