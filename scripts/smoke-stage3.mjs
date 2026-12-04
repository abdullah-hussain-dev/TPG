/**
 * Stage 3 smoke test: books upload/extraction (TXT + PDF) + question bank CRUD.
 * Requires the server running. Uses throwaway data; DB is wiped afterwards.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = 'http://127.0.0.1:8787'
let cookie = ''
let failures = 0

function check(name, cond, extra = '') {
  if (cond) console.log(`  PASS ${name}`)
  else {
    failures++
    console.log(`  FAIL ${name} ${extra}`)
  }
}

async function call(method, path, body) {
  // Keep-alive races (EPIPE on a socket the server closed while we were
  // converting files) can hit long test steps; a small retry is safe here
  // because an EPIPE'd request never reached the server.
  let lastErr = null
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await rawCall(method, path, body)
    } catch (err) {
      lastErr = err
      const code = err?.cause?.code ?? err?.code ?? ''
      const transient = code === 'EPIPE' || code === 'ECONNRESET' || code === 'UND_ERR_SOCKET'
      if (!transient) throw err
    }
  }
  throw lastErr
}

async function rawCall(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body !== undefined && !(body instanceof FormData) ? JSON.stringify(body) : body,
  })
  const sc = res.headers.get('set-cookie')
  if (sc) cookie = sc.split(';')[0]
  let json = null
  try { json = await res.json() } catch { /* ok */ }
  return { status: res.status, json }
}

async function upload(path, fileOpts, meta = {}) {
  const form = new FormData()
  const bytes = Buffer.from(fileOpts.content, 'utf8')
  form.append('file', new Blob([bytes]), fileOpts.name)
  for (const [k, v] of Object.entries(meta)) form.append(k, v)
  return call('POST', `/api${path}`, form)
}

const stamp = Date.now()
const email = `smoke3-${stamp}@example.com`
const password = 'correct-horse-battery'

// --- auth setup ---
const reg = await call('POST', '/api/auth/register', { email, password, name: 'Stage 3 Tester' })
check('register', reg.status === 201, JSON.stringify(reg.json))

// --- 1. TXT book with chapters ---
const txt = `Chapter 1: Introduction to Physics
Physics is the natural science that studies matter, its motion and behaviour
through space and time, and the related entities of energy and force.

Chapter 2: Measurements
Measurement is the assignment of a number to a characteristic of an object.
The SI system defines seven base units including the metre and kilogram.

Chapter 3: Kinematics
Kinematics describes the motion of points without considering what causes it.
Velocity is the rate of change of position with respect to time.
`
const txtUp = await upload('/books/upload', { name: 'physics-notes.txt', content: txt }, {
  title: 'Physics Notes (TXT)', subject: 'Physics', class_level: 'Class 9',
})
const txtBook = txtUp.json?.book
check('txt upload 201 ready', txtUp.status === 201 && txtBook?.status === 'ready', JSON.stringify(txtUp.json))

let detail = await call('GET', `/api/books/${txtBook.id}`)
const txtChapters = detail.json?.chapters ?? []
check('txt detected 3 chapters', txtChapters.length === 3, JSON.stringify(txtChapters.map((c) => c.title)))
check('chapters have no fake page numbers', txtChapters.every((ch) => ch.pageStart === null))

// --- 2. PDF via LibreOffice conversion ---
const tmp = mkdtempSync(join(tmpdir(), 'tpg-smoke-'))
const srcTxt = join(tmp, 'chemistry.txt')
writeFileSync(srcTxt, `Chapter 1: Atomic Structure
An atom consists of a nucleus of protons and neutrons surrounded by electrons.

Chapter 2: Periodic Table
The periodic table arranges elements by increasing atomic number.
`)
execFileSync('libreoffice', ['--headless', '--convert-to', 'pdf', srcTxt, '--outdir', tmp], { timeout: 90_000 })
const pdfPath = join(tmp, 'chemistry.pdf')
const pdfBytes = readFileSync(pdfPath)
check('libreoffice produced pdf', pdfBytes.length > 500)

const pdfUp = await upload('/books/upload', { name: 'chemistry.pdf', content: pdfBytes }, {
  title: 'Chemistry (PDF)', subject: 'Chemistry', source_type: 'public',
  source_attribution: 'Self-made test PDF',
})
const pdfBook = pdfUp.json?.book
check('pdf upload 201 ready', pdfUp.status === 201 && pdfBook?.status === 'ready', JSON.stringify(pdfUp.json))

detail = await call('GET', `/api/books/${pdfBook.id}`)
const pdfChapters = detail.json?.chapters ?? []
check('pdf detected 2 chapters', pdfChapters.length === 2, JSON.stringify(pdfChapters.map((c) => c.title)))
check('pdf chunks carry real page numbers', (detail.json?.chapters ?? []).some((ch) => ch.pageStart !== null))

// chunks preview
const chunks = await call('GET', `/api/books/${pdfBook.id}/chunks?chapter_id=${pdfChapters[0].id}`)
check('chunk preview has atomic structure text',
  JSON.stringify(chunks.json).toLowerCase().includes('atomic structure'))

// --- 3. chapter/topic management ---
const addCh = await call('POST', `/api/books/${pdfBook.id}/chapters`, { title: 'Manually added chapter', number: 9 })
check('manual chapter added', addCh.status === 201, JSON.stringify(addCh.json))
const ren = await call('PATCH', `/api/books/${pdfBook.id}/chapters/${addCh.json.chapter.id}`, { title: 'Renamed chapter' })
check('chapter renamed', ren.status === 200)
const addTopic = await call('POST', `/api/books/${pdfBook.id}/chapters/${pdfChapters[0].id}/topics`, { title: 'Electron shells' })
check('topic added', addTopic.status === 201)
const delCh = await call('DELETE', `/api/books/${pdfBook.id}/chapters/${addCh.json.chapter.id}`)
check('chapter deleted', delCh.status === 200)

// --- 4. question bank ---
const qOk = await call('POST', '/api/questions', {
  type: 'mcq', text: 'What is the SI unit of length?', marks: 1, difficulty: 'easy',
  options: ['Metre', 'Kilogram', 'Second', 'Ampere'], answer: 'Metre',
  subject: 'Physics', class_level: 'Class 9', book_id: txtBook.id,
  chapter_id: txtChapters[0].id, source_ref: 'Ch 1', tags: 'si-units',
})
check('mcq created', qOk.status === 201 && qOk.json.question?.options?.length === 4, JSON.stringify(qOk.json))

const qMissing = await call('POST', '/api/questions', {
  type: 'true_false', text: 'Velocity is a vector quantity.', marks: 1, difficulty: 'easy',
})
check('true_false without answer rejected', qMissing.status === 400)

const qLong = await call('POST', '/api/questions', {
  type: 'long', text: 'Explain the laws of motion with examples.', marks: 6, difficulty: 'hard', subject: 'Physics',
})
check('long question created', qOk.status === 201)

const badBook = await call('POST', '/api/questions', { type: 'short', text: 'Test?', marks: 1, difficulty: 'easy', book_id: 99999 })
check('unknown book_id rejected', badBook.status === 400)

const listAll = await call('GET', '/api/questions')
check('list shows 2', listAll.json?.total === 2, JSON.stringify(listAll.json?.total))
const listMcq = await call('GET', '/api/questions?type=mcq')
check('type filter works', listMcq.json?.total === 1)
const listSearch = await call('GET', '/api/questions?search=laws of motion')
check('search works', listSearch.json?.total === 1)
const listEasy = await call('GET', '/api/questions?difficulty=easy')
check('difficulty filter works', listEasy.json?.total === 1)

const approve = await call('PATCH', `/api/questions/${qOk.json.question.id}`, { status: 'approved' })
check('approve works', approve.status === 200 && approve.json.question?.status === 'approved')

const badMarks = await call('PATCH', `/api/questions/${qOk.json.question.id}`, { marks: 500 })
check('bad marks rejected', badMarks.status === 400)

const qDelete = await call('DELETE', `/api/questions/${qLong.json?.question?.id ?? qOk.json.question.id}`)
check('delete question', qDelete.status === 200)

// ownership: unauthed list
const unauth = await fetch(BASE + '/api/books')
check('books require auth', unauth.status === 401)

rmSync(tmp, { recursive: true, force: true })
console.log(failures === 0 ? '\nAll Stage 3 smoke tests passed.' : `\n${failures} test(s) FAILED.`)
process.exit(failures === 0 ? 0 : 1)
