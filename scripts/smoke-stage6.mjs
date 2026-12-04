/**
 * Stage 6 smoke test: share management and PDF/DOCX export.
 *
 * DOCX is a ZIP; the test reads word/document.xml directly to verify that
 * answer text is present only when the owner asks for it and never for
 * students.
 */
import { DatabaseSync } from 'node:sqlite'
import { inflateRawSync } from 'node:zlib'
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

async function rawCall(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const sc = res.headers.getSetCookie?.()[0]
  if (sc) cookie = sc.split(';')[0]
  let json = null
  try {
    json = await res.json()
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text: JSON.stringify(json) }
}

async function call(method, path, body) {
  let lastErr
  for (let i = 0; i < 3; i++) {
    try {
      return await rawCall(method, path, body)
    } catch (err) {
      lastErr = err
      const code = err?.cause?.code ?? err?.code ?? ''
      if (!['EPIPE', 'ECONNRESET', 'UND_ERR_SOCKET'].includes(code)) throw err
    }
  }
  throw lastErr
}

async function binary(path) {
  const res = await fetch(BASE + path, { headers: cookie ? { cookie } : {} })
  const buffer = Buffer.from(await res.arrayBuffer())
  return {
    status: res.status,
    contentType: res.headers.get('content-type') ?? '',
    disposition: res.headers.get('content-disposition') ?? '',
    buffer,
  }
}

/** Minimal ZIP reader for DOCX: locate a file via the central directory. */
function zipEntry(buffer, entryName) {
  let eocd = -1
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65558); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('ZIP end-of-central-directory not found')

  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)

  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Bad ZIP central directory')
    const method = buffer.readUInt16LE(offset + 10)
    const compSize = buffer.readUInt32LE(offset + 20)
    const nameLen = buffer.readUInt16LE(offset + 28)
    const extraLen = buffer.readUInt16LE(offset + 30)
    const commentLen = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')

    if (name === entryName) {
      const localNameLen = buffer.readUInt16LE(localOffset + 26)
      const localExtraLen = buffer.readUInt16LE(localOffset + 28)
      const start = localOffset + 30 + localNameLen + localExtraLen
      const data = buffer.subarray(start, start + compSize)
      return method === 0 ? data : inflateRawSync(data)
    }

    offset += 46 + nameLen + extraLen + commentLen
  }
  throw new Error(`ZIP entry ${entryName} not found`)
}

function docxText(buffer) {
  return zipEntry(buffer, 'word/document.xml').toString('utf8')
}

const stamp = Date.now()

// ---------- setup ----------
const reg = await call('POST', '/api/auth/register', {
  email: `teacher6-${stamp}@example.com`,
  password: 'correct-horse-battery',
  name: 'Export Teacher',
  institution: 'Stage 6 School',
})
check('register teacher', reg.status === 201 && reg.json?.user?.role === 'teacher')
const teacherId = reg.json.user.id

async function question(payload) {
  const res = await call('POST', '/api/questions', payload)
  if (res.status !== 201) throw new Error(`question create failed: ${res.status} ${res.text}`)
  const approve = await call('PATCH', `/api/questions/${res.json.question.id}`, { status: 'approved' })
  if (approve.status !== 200) throw new Error(`approve failed: ${approve.status}`)
  return res.json.question
}

const q1 = await question({
  type: 'mcq', text: 'Which quantity is a vector?', options: ['Speed', 'Velocity', 'Mass', 'Time'],
  answer: 'ANSWER_TOKEN_MCQ_ONE', explanation: 'EXPLANATION_TOKEN_ONE',
  marks: 2, difficulty: 'easy', subject: 'Physics', source_ref: 'Ch 1, p. 4',
})
const q2 = await question({
  type: 'mcq', text: 'What is the SI unit of force?', options: ['Joule', 'Newton', 'Watt', 'Pascal'],
  answer: 'ANSWER_TOKEN_MCQ_TWO', marks: 2, difficulty: 'easy', subject: 'Physics',
})
const q3 = await question({
  type: 'short', text: 'Define acceleration.', answer: 'ANSWER_TOKEN_SHORT_ONE',
  explanation: 'EXPLANATION_TOKEN_THREE', marks: 3, difficulty: 'medium', subject: 'Physics',
})
const q4 = await question({
  type: 'short', text: 'State Newton’s first law.', answer: 'ANSWER_TOKEN_SHORT_TWO',
  marks: 3, difficulty: 'medium', subject: 'Physics',
})

const created = await call('POST', '/api/papers', {
  title: 'Physics Midterm — Stage 6',
  subject: 'Physics',
  classLevel: 'Class 9',
  board: 'CBSE',
  durationMinutes: 90,
  instructions: 'Attempt all questions. Show your working.',
  sections: [
    { title: 'Section A — MCQ', types: ['mcq'], count: 2, marks: 2, difficulty: 'easy' },
    { title: 'Section B — Short', types: ['short'], count: 2, marks: null, difficulty: 'medium' },
  ],
})
const paper = created.json?.paper
check('paper created for export', created.status === 201 && paper?.questionCount === 4 && paper?.totalMarks === 10,
  created.text)
check('new paper has no shares', paper?.sharedCount === 0)

// ---------- accounts ----------
const studentReg = await call('POST', '/api/auth/register', {
  email: `student6-${stamp}@example.com`,
  password: 'correct-horse-battery',
  name: 'Shared Student',
  institution: 'Stage 6 School',
})
check('register student', studentReg.status === 201 && studentReg.json?.user?.role === 'student')
const studentId = studentReg.json.user.id
const studentCookie = cookie

const otherReg = await call('POST', '/api/auth/register', {
  email: `teacher6b-${stamp}@example.com`,
  password: 'correct-horse-battery',
  name: 'Other Teacher',
})
const otherId = otherReg.json.user.id
const disk = new DatabaseSync(join(process.cwd(), 'data', 'tpg.db'))
disk.prepare("UPDATE users SET role = 'teacher' WHERE id = ?").run(otherId)
disk.close()
const otherCookie = cookie
cookie = studentCookie
const studentIdCheck = (await call('GET', '/api/auth/me')).json?.user
check('student session role is student', studentIdCheck?.role === 'student')

// ---------- student list ----------
const unauthStudents = await fetch(BASE + '/api/students')
check('student list requires auth', unauthStudents.status === 401)

cookie = studentCookie
const studentStudents = await call('GET', '/api/students')
check('students cannot list accounts', studentStudents.status === 403)

cookie = ''
const teacherReg = await call('POST', '/api/auth/login', {
  email: `teacher6-${stamp}@example.com`,
  password: 'correct-horse-battery',
})
check('teacher can sign back in', teacherReg.status === 200)
const teacherCookie = cookie

const list = await call('GET', '/api/students')
const listedStudent = list.json?.students?.find((s) => s.id === studentId)
check('teacher lists student accounts', list.status === 200 && Boolean(listedStudent), list.text)
check('student list excludes teacher accounts', list.json?.students?.every((s) => s.id !== teacherId && s.id !== otherId))
check('student list starts with zero shares', listedStudent?.sharedCount === 0)

const otherList = await call('GET', '/api/students')
check('other teacher can also list students', otherList.status === 200)

// ---------- sharing ----------
const initialShares = await call('GET', `/api/papers/${paper.id}/shares`)
check('paper starts unshared', initialShares.status === 200 && initialShares.json?.shares?.length === 0)

cookie = studentCookie
const studentShares = await call('GET', `/api/papers/${paper.id}/shares`)
check('students cannot inspect share list', studentShares.status === 403)

cookie = otherCookie
const otherShares = await call('GET', `/api/papers/${paper.id}/shares`)
check('other teacher cannot inspect shares', otherShares.status === 403)

const otherExport = await binary(`/api/papers/${paper.id}/export.pdf`)
check('other teacher cannot export the paper', otherExport.status === 404)

cookie = teacherCookie
const share = await call('POST', `/api/papers/${paper.id}/shares`, { studentId })
check('share with student', share.status === 201 && share.json?.created === true, share.text)
check('share list has the student', share.json?.shares?.length === 1 &&
  share.json.shares[0].studentId === studentId && share.json.shares[0].name === 'Shared Student')

const duplicate = await call('POST', `/api/papers/${paper.id}/shares`, { studentId })
check('re-sharing is idempotent', duplicate.status === 200 && duplicate.json?.created === false &&
  duplicate.json?.shares?.length === 1)

const shareTeacher = await call('POST', `/api/papers/${paper.id}/shares`, { studentId: otherId })
check('cannot share with a teacher account', shareTeacher.status === 400)
const shareMissing = await call('POST', `/api/papers/${paper.id}/shares`, { studentId: 999999 })
check('cannot share with an unknown account', shareMissing.status === 400)
const shareNoBody = await call('POST', `/api/papers/${paper.id}/shares`, {})
check('studentId is required', shareNoBody.status === 400)
const shareOtherPaper = await call('POST', `/api/papers/${paper.id}/shares`, { studentId: 999999 })
check('invalid share is rejected', shareOtherPaper.status === 400)

const detail = await call('GET', `/api/papers/${paper.id}`)
check('paper detail reports share count', detail.json?.paper?.sharedCount === 1)
const listWithShare = await call('GET', '/api/papers')
const listed = listWithShare.json?.papers?.find((p) => p.id === paper.id)
check('paper list reports share count', listed?.shareCount === 1)

const studentAfterShare = await call('GET', `/api/papers/${paper.id}`)
check('student can read the shared paper', studentAfterShare.status === 200)
const studentStats = await call('GET', '/api/stats')
check('student stats count shared paper', studentStats.json?.counts?.papers === 1)

// ---------- export access ----------
cookie = ''
const unauthPdf = await binary(`/api/papers/${paper.id}/export.pdf`)
check('export requires auth', unauthPdf.status === 401)

cookie = studentCookie
const unsharedPdf = await binary('/api/papers/999999/export.pdf')
check('unknown paper export is 404', unsharedPdf.status === 404)

// ---------- teacher exports ----------
cookie = teacherCookie
const pdf = await binary(`/api/papers/${paper.id}/export.pdf`)
check('teacher PDF export succeeds', pdf.status === 200 && pdf.contentType.startsWith('application/pdf'), pdf.contentType)
check('PDF has a PDF signature', pdf.buffer.subarray(0, 5).toString() === '%PDF-')
check('PDF is non-trivial', pdf.buffer.length > 1500, String(pdf.buffer.length))
check('PDF filename is attached', pdf.disposition.includes('.pdf') && pdf.disposition.includes('filename*='))

const docx = await binary(`/api/papers/${paper.id}/export.docx`)
check('teacher DOCX export succeeds', docx.status === 200 &&
  docx.contentType.includes('wordprocessingml.document'), docx.contentType)
check('DOCX has a ZIP signature', docx.buffer.subarray(0, 2).toString() === 'PK')
check('DOCX filename is attached', docx.disposition.includes('.docx'))

const plainXml = docxText(docx.buffer)
check('DOCX contains the paper title', plainXml.includes('Physics Midterm'))
check('DOCX contains question text', plainXml.includes('Which quantity is a vector?'))
check('DOCX contains section headings', plainXml.includes('Section A — MCQ') && plainXml.includes('Section B — Short'))
check('DOCX contains marks', plainXml.includes('[2]') && plainXml.includes('[3]'))
check('DOCX without answers omits answer text', !plainXml.includes('ANSWER_TOKEN_MCQ_ONE'))
check('DOCX without answers omits explanations', !plainXml.includes('EXPLANATION_TOKEN_ONE'))

const docxAnswers = await binary(`/api/papers/${paper.id}/export.docx?answers=1`)
check('teacher DOCX with answers succeeds', docxAnswers.status === 200)
const answersXml = docxText(docxAnswers.buffer)
check('answer key is included on request', answersXml.includes('Answer Key'))
check('answer text is included on request', answersXml.includes('ANSWER_TOKEN_MCQ_ONE') &&
  answersXml.includes('ANSWER_TOKEN_SHORT_TWO'))
check('explanations are included on request', answersXml.includes('EXPLANATION_TOKEN_ONE') &&
  answersXml.includes('EXPLANATION_TOKEN_THREE'))
check('source references are included in the answer key', answersXml.includes('Ch 1, p. 4'))

const pdfAnswers = await binary(`/api/papers/${paper.id}/export.pdf?answers=1`)
check('teacher PDF with answers succeeds', pdfAnswers.status === 200)
check('PDF with answers is larger than without', pdfAnswers.buffer.length > pdf.buffer.length,
  `${pdfAnswers.buffer.length} vs ${pdf.buffer.length}`)

// ---------- student exports ----------
cookie = studentCookie
const studentPdf = await binary(`/api/papers/${paper.id}/export.pdf`)
check('student can export a shared paper', studentPdf.status === 200 &&
  studentPdf.buffer.subarray(0, 5).toString() === '%PDF-')
const studentDocx = await binary(`/api/papers/${paper.id}/export.docx?answers=1`)
check('student DOCX export succeeds', studentDocx.status === 200)
const studentXml = docxText(studentDocx.buffer)
check('student DOCX never includes answers', !studentXml.includes('ANSWER_TOKEN_'))
check('student DOCX never includes explanations', !studentXml.includes('EXPLANATION_TOKEN_'))
check('student DOCX still contains questions', studentXml.includes('Which quantity is a vector?'))
const studentForcedPdf = await binary(`/api/papers/${paper.id}/export.pdf?answers=1`)
check('student cannot force an answer key', studentForcedPdf.status === 200 &&
  studentForcedPdf.buffer.length <= pdfAnswers.buffer.length)

// ---------- revoke ----------
cookie = teacherCookie
const revoke = await call('DELETE', `/api/papers/${paper.id}/shares/${studentId}`)
check('unshare succeeds', revoke.status === 200 && revoke.json?.shares?.length === 0)
const revokeAgain = await call('DELETE', `/api/papers/${paper.id}/shares/${studentId}`)
check('unsharing twice is a clear 404', revokeAgain.status === 404)

cookie = studentCookie
const afterRevoke = await call('GET', `/api/papers/${paper.id}`)
check('revoked student loses read access', afterRevoke.status === 404)
const afterRevokeExport = await binary(`/api/papers/${paper.id}/export.pdf`)
check('revoked student loses export access', afterRevokeExport.status === 404)
const afterRevokeList = await call('GET', '/api/papers')
check('revoked paper disappears from student list', afterRevokeList.json?.papers?.length === 0)

// ---------- cascade ----------
cookie = teacherCookie
await call('POST', `/api/papers/${paper.id}/shares`, { studentId })
const deletePaper = await call('DELETE', `/api/papers/${paper.id}`)
check('paper deletes with shares attached', deletePaper.status === 200)
const disk2 = new DatabaseSync(join(process.cwd(), 'data', 'tpg.db'))
const remaining = disk2.prepare('SELECT COUNT(*) AS n FROM shares WHERE paper_id = ?').get(paper.id).n
disk2.close()
check('shares cascade on paper delete', remaining === 0)

console.log(failures === 0 ? '\nAll Stage 6 smoke tests passed.' : `\n${failures} test(s) FAILED.`)
process.exit(failures === 0 ? 0 : 1)
