# TPG — Test Paper Generator

AI-powered examination paper creation for teachers, schools, and institutions.
Local-first: your data lives in a SQLite database on your machine.

## Requirements

- Node.js 26+ (uses built-in TypeScript stripping and `node:sqlite` — no native builds)
- pnpm
- poppler-utils (`pdftotext`, `pdfinfo`, `pdftoppm`, `pdftohtml`) — optional, needed
  for PDF imports. `pdftohtml` improves watermark cleanup but is not required.
- Tesseract OCR — optional, only needed for scanned PDFs. Install it without
  root into `tools/tesseract`:

  ```bash
  pnpm ocr:install
  ```

  The app also detects a system Tesseract if one is already installed.

## Commands

```bash
pnpm install          # first time only
pnpm dev              # API server (127.0.0.1:8787) + Vite dev UI (http://localhost:5173)
pnpm typecheck        # strict TypeScript check
pnpm build            # production frontend build → dist/
pnpm start            # serve API + built UI on http://127.0.0.1:8787
pnpm backup           # snapshot the database to data/backups/
```

## Structure

```
server/          Hono API (single Node process)
  db/            node:sqlite database + versioned migrations
  lib/           password hashing, sessions, validation, rate limiting, logging,
                 secret vault, PDF/DOCX paper renderers
  ai/            provider adapters + grounded generation + rule-based fallback
  routes/        auth, settings, stats, books, questions, ai, papers, shares, exports
  assets/fonts/  bundled DejaVu Sans fonts (export-safe Latin/Greek/Cyrillic)
src/             React 19 + Vite + Tailwind v4 frontend
  components/    UI primitives + app shell + share dialog
  pages/         Login, Onboarding, Dashboard, Textbooks, Question Bank,
                 AI Settings, Paper builder, Paper preview
  lib/, stores/  API client, hash router, Zustand stores
data/            SQLite DB, logs, backups, key file (gitignored — your data)
```

## Textbook import

Teachers can upload a PDF/DOCX/TXT file or paste a public `http(s)` URL. Uploaded
files live in `data/uploads/`; URL imports are downloaded there in the background.

- PDF text is taken from the embedded text layer first. Pages with no usable
  text layer are rendered and OCR'd locally, one page at a time.
- OCR is a fallback, not a source of truth. Imported books record how many pages
  came from text and how many from OCR, and the UI shows a warning that OCR text
  can contain recognition errors. Always check an OCR-derived passage against the
  original book before using it in a paper.
- Official PCTB watermarks ("Not for Sale", "Web version of PCTB textbook") are
  removed when they can be identified from the PDF's own text/font metadata.
- Chapter detection combines headings with the book's table of contents when one
  is readable. Detected chapters stay editable; nothing is invented when a
  heading cannot be found.
- URL imports accept direct file links, including Google Drive file links. They
  reject private/loopback addresses, non-standard ports, HTML pages, files over
  150 MB, and links that redirect somewhere unsafe.
- Background jobs report progress in the Textbooks page. A server restart marks
  interrupted jobs as errors instead of leaving them stuck forever.

### Official Class 9 science books

The five PECTAA/PCTB 2025-26 English-medium science books can be imported in one
batch. The script writes directly to the local database, so a long OCR run is not
tied to a browser tab.

```bash
node scripts/import-syllabus.mjs --check          # verify PDF/OCR tools
node scripts/import-syllabus.mjs --list           # show book keys
node scripts/import-syllabus.mjs                  # import missing books
node scripts/import-syllabus.mjs --only=chemistry # import one book
node scripts/import-syllabus.mjs --force          # delete and re-import
node scripts/import-syllabus.mjs --concurrency=3  # OCR workers (1–8)
```

Books are owned by the first teacher account, or pass `--owner=you@example.com`.
The source URLs point at the official PCTB e-books page; attribution is stored on
each book. Re-running the importer reuses an existing downloaded file after an
extraction failure, so it does not download the same book again.

## AI providers

AI is optional — the question bank and offline rule-based generation work
without it. To enable AI-authored questions, open **AI Settings** in the app,
pick a provider, and paste an API key.

| Provider | Wire format | Notes |
| --- | --- | --- |
| Groq | OpenAI-compatible | Free tier; recommended default |
| OpenRouter | OpenAI-compatible | Free models available |
| Google Gemini | OpenAI-compatible | Free tier |
| OpenAI | OpenAI-compatible | Paid |
| Anthropic | Messages API | Paid |
| Ollama / llama.cpp | OpenAI-compatible | Local, no key, custom server URL |

Keys are write-only from the browser's perspective: the API never returns them.
They are encrypted at rest with AES-256-GCM using `data/ai-key.bin` (created
with mode 0600 on first use). Alternatively, set an environment variable and
skip storing a key in the database:

```bash
TPG_GROQ_API_KEY=...          # provider id uppercased: TPG_<PROVIDER>_API_KEY
TPG_OPENROUTER_API_KEY=...
TPG_GEMINI_API_KEY=...
TPG_OPENAI_API_KEY=...
TPG_ANTHROPIC_API_KEY=...
pnpm start
```

Local providers need no key. Point them at any OpenAI-compatible endpoint
(e.g. LM Studio or vLLM) via the **Server URL** field in AI Settings.

### Generation guarantees

- Only retrieved textbook excerpts are sent to the model; prompts forbid
  inventing facts or citations.
- Every returned item is validated. Fabricated source references are removed;
  invalid items are discarded and counted.
- Generated questions are saved as **drafts**, labeled `AI` or `rule-based`,
  and stay unverified until a teacher approves them with a source reference.
- If the provider fails or returns unusable output, auto mode falls back to the
  offline rule engine and says so. AI-only mode reports the error instead of
  pretending success.

## Paper generation

**Generate Paper** builds a blueprint — any number of sections, each with
question types, count, optional marks-per-question, and difficulty. TPG fills
each section from the teacher's **approved** question bank:

- Draft, rejected, and unverified questions are never auto-selected.
- Questions are not duplicated across sections.
- If the bank cannot meet a request, the paper is still created with the
  questions that do match, and the exact shortage is reported. TPG does not
  fabricate questions or silently pad sections.
- Section marks can override each question's original marks; totals are always
  recalculated from the actual paper contents.
- A scope option limits selection to one imported textbook.

After creation, **My Papers** opens a preview/editor where teachers can add
specific approved questions, remove items, adjust marks, and toggle the answer
key. **Finalize** locks the paper until reopened. Questions used in a final
paper cannot be edited or deleted from the bank, so a finalized paper cannot
change underneath the teacher.

Students only see papers explicitly shared with them. Their view is read-only
and omits answers and explanations.

## Sharing, export, and print

Teachers manage access from a paper's **Share** dialog: search student accounts,
grant or revoke access, and see the current share count on the paper page and in
**My Papers**. Sharing is idempotent and only the paper's owner can change it.
Students sign up from the login screen; their accounts then appear in the list.

- **PDF** — server-rendered with PDFKit and a bundled DejaVu Sans font, so
  Latin, Greek, and Cyrillic text works without relying on system fonts. CJK and
  Devanagari are not covered by the bundled font.
- **DOCX** — real Office Open XML via the `docx` package, with right-aligned
  marks and page numbers in the footer.
- **Print** — browser print view with an ink-friendly light stylesheet; app
  chrome, controls, badges, and selection notes are hidden, and questions avoid
  page breaks.
- The answer key is included only when the owner enables **Show answer key**
  before exporting or printing. Students never receive answers or explanations,
  even if they request `?answers=1`. Every export is recorded in the audit log.

## Security notes

- API keys are never stored in frontend code; AI provider keys live server-side.
- Passwords are hashed with scrypt; sessions are httpOnly cookies.
- `data/` contains your database, logs, and encryption key — keep it private.
  `pnpm backup` snapshots the database and, when present, copies the encryption
  key alongside it (`tpg-<timestamp>.key`). Restore both files together;
  restoring the DB alone leaves stored AI keys unreadable.
- Teacher-only routes (textbooks, questions, AI, paper management) are enforced
  server-side; student accounts can only read papers explicitly shared with
  them, without answers.

## Status

Stages 1–6 complete:

- **Foundation** — auth, onboarding, dashboard, design system, backups.
- **Educational content** — PDF/DOCX/TXT upload and URL import, per-page OCR for
  scanned books, watermark cleanup, TOC-assisted chapter detection, chunking,
  question bank with review workflow, and a batch importer for the official
  PECTAA/PCTB Class 9 science books.
- **AI integration** — provider abstraction, encrypted key vault, grounded
  generation, offline rule fallback, role-aware UI.
- **Paper generation** — blueprints, approved-only selection with honest
  shortages, manual editing, marks overrides, finalize lock, student read view.
- **Sharing & export** — student share management with revocation, server-side
  PDF/DOCX export, answer-key gating, and an ink-friendly print layout.

Next: awaiting the next stage from the project roadmap.
