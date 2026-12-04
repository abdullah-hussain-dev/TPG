/**
 * Stage 5 smoke test: paper generation, blueprint validation, approved-only
 * selection, marks overrides, manual editing, finalize locks, deletion, and
 * student share reads. Uses only local API + a direct share insert (the share
 * UI itself arrives with the export/sharing stage).
 */
import { DatabaseSync } from 'node:sqlite'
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
      ...(body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  })
  const sc = res.headers.getSetCookie?.()[0]
  if (sc) cookie = sc.split(';')[0]
  let json = null
  try { json = await res.json() } catch { /* ok */ }
  return { status: res.status, json, text: JSON.stringify(json) }
}

async function call(method, path, body) {
  let lastErr
  for (let i = 0; i < 3; i++) {
    try { return await rawCall(method, path, body) } catch (err) {
      lastErr = err
      const code = err?.cause?.code ?? err?.code ?? ''
      if (!['EPIPE', 'ECONNRESET', 'UND_ERR_SOCKET'].includes(code)) throw err
    }
  }
  throw lastErr
}

const stamp = Date.now()

// ---------- setup ----------
const reg = await call('POST', '/api/auth/register', {
  email: `teacher5-${stamp}@example.com`, password: 'correct-horse-battery', name: 'Paper Teacher', institution: 'Test School',
})
check('register teacher', reg.status === 201 && reg.json?.user?.role === 'teacher')
const teacherId = reg.json.user.id

const txt = `Chapter 1: Motion
Motion is the change in position of an object with respect to time. Velocity is speed in a given direction.
`
const form = new FormData()
form.append('file', new Blob([Buffer.from(txt)]), 'motion.txt')
form.append('title', 'Motion Notes')
form.append('subject', 'Physics')
form.append('class_level', 'Class 9')
const upload = await call('POST', '/api/books/upload', form)
const bookId = upload.json?.book?.id
check('book uploaded for scoped paper', upload.status === 201 && Boolean(bookId), JSON.stringify(upload.json))

async function createQuestion(payload) {
  const res = await call('POST', '/api/questions', payload)
  if (res.status !== 201) throw new Error(`question create failed: ${res.status} ${res.text}`)
  return res.json.question
}

const q1 = await createQuestion({
  type: 'mcq', text: 'What is displacement?', options: ['Vector', 'Scalar', 'Speed', 'Time'],
  answer: 'Vector', marks: 1, difficulty: 'easy', subject: 'Physics', book_id: bookId,
  source_ref: 'Ch 1, p. 2',
})
const q2 = await createQuestion({
  type: 'mcq', text: 'Which quantity has direction?', options: ['Distance', 'Velocity', 'Mass', 'Time'],
  answer: 'Velocity', marks: 1, difficulty: 'easy', subject: 'Physics', book_id: bookId,
})
const q3 = await createQuestion({
  type: 'short', text: 'Define acceleration.', answer: 'Rate of change of velocity.',
  marks: 3, difficulty: 'medium', subject: 'Physics', source_ref: 'Ch 1, p. 3',
})
const q4 = await createQuestion({
  type: 'short', text: 'State Newton’s first law.', answer: 'A body remains at rest or in uniform motion unless acted on by a force.',
  marks: 3, difficulty: 'medium', subject: 'Physics',
})
const q5 = await createQuestion({
  type: 'short', text: 'Explain momentum conservation.', answer: 'Total momentum of an isolated system is conserved.',
  marks: 5, difficulty: 'hard', subject: 'Physics',
})
const q6 = await createQuestion({
  type: 'mcq', text: 'Draft question that must not be selected.', options: ['A', 'B'],
  answer: 'A', marks: 1, difficulty: 'easy', subject: 'Physics',
})
const q7 = await createQuestion({
  type: 'long', text: 'Derive the equations of motion.', answer: 'Using v = u + at...',
  marks: 8, difficulty: 'easy', subject: 'Physics',
})
const q8 = await createQuestion({
  type: 'short', text: 'What is speed?', answer: 'Distance travelled per unit time.',
  marks: 2, difficulty: 'easy', subject: 'Physics',
})

for (const q of [q1, q2, q3, q4, q5, q7, q8]) {
  const r = await call('PATCH', `/api/questions/${q.id}`, { status: 'approved' })
  if (r.status !== 200) throw new Error(`approve failed for ${q.id}: ${r.status}`)
}
check('seven approved, one draft', true)

const unauth = await fetch(BASE + '/api/papers')
check('papers require auth', unauth.status === 401)

// ---------- scoped generation ----------
const scoped = await call('POST', '/api/papers', {
  title: 'Scoped Motion Quiz', subject: 'Physics', classLevel: 'Class 9',
  bookId, durationMinutes: 30,
  sections: [{ title: 'Section A', types: ['mcq'], count: 2, marks: 1, difficulty: 'easy' }],
})
const scopedPaper = scoped.json?.paper
check('book-scoped paper created', scoped.status === 201 && Boolean(scopedPaper), scoped.text)
check('scope selected only book questions',
  scopedPaper?.sections?.[0]?.questions?.every((item) => [q1.id, q2.id].includes(item.question?.id)))
check('scoped paper marks correct', scopedPaper?.totalMarks === 2 && scopedPaper?.questionCount === 2)

// ---------- main paper ----------
const main = await call('POST', '/api/papers', {
  title: 'Physics Midterm', subject: 'Physics', classLevel: 'Class 9', board: 'CBSE',
  durationMinutes: 90, instructions: 'Attempt all questions.',
  sections: [
    { title: 'Section A — MCQ', types: ['mcq'], count: 2, marks: 2, difficulty: 'easy' },
    { title: 'Section B — Short', types: ['short'], count: 2, marks: null, difficulty: 'mixed' },
  ],
})
const paper = main.json?.paper
check('paper created', main.status === 201 && Boolean(paper), main.text)
check('paper starts as draft', paper?.status === 'draft')
check('paper selected requested count', paper?.questionCount === 4 && paper?.totalMarks === 10,
  `count=${paper?.questionCount} marks=${paper?.totalMarks}`)
check('no selection warnings', Array.isArray(main.json?.warnings) && main.json.warnings.length === 0)
check('draft question never auto-selected',
  !paper?.sections.some((s) => s.questions.some((item) => item.question?.id === q6.id)))
check('all selected questions approved',
  paper?.sections.every((s) => s.questions.every((item) => item.question?.status === 'approved')))
check('no duplicate questions across sections', (() => {
  const ids = paper.sections.flatMap((s) => s.questions.map((i) => i.question.id))
  return new Set(ids).size === ids.length
})())
const secA = paper.sections[0]
const secB = paper.sections[1]
check('section marks override applied', secA.questions.every((i) => i.marks === 2 && i.marksOverride === 2))
check('blank section marks keep original marks', secB.questions.every((i) => i.marksOverride === null && i.marks === 3))
check('MCQ options preserved', secA.questions.every((i) => Array.isArray(i.question.options) && i.question.options.length > 1))
check('teacher sees answers', secA.questions.every((i) => typeof i.question.answer === 'string'))

const list = await call('GET', '/api/papers')
check('paper list has counts', list.status === 200 && list.json?.papers?.length === 2)
const listed = list.json.papers.find((p) => p.id === paper.id)
check('list totals match', listed?.questionCount === 4 && listed?.totalMarks === 10 && listed?.status === 'draft')

const detail = await call('GET', `/api/papers/${paper.id}`)
check('paper detail loads', detail.status === 200 && detail.json?.paper?.sections?.length === 2)
check('detail total matches', detail.json?.paper?.totalMarks === 10)

const retitled = await call('PATCH', `/api/papers/${paper.id}`, { title: 'Physics Midterm Examination' })
check('paper title editable', retitled.status === 200 && retitled.json?.paper?.title === 'Physics Midterm Examination')

// ---------- shortages ----------
const none = await call('POST', '/api/papers', {
  title: 'Impossible Paper', sections: [{ title: 'Hard MCQs', types: ['mcq'], count: 5, difficulty: 'hard' }],
})
check('zero-match blueprint rejected honestly', none.status === 400 && /No approved questions matched/.test(none.json?.error ?? ''))

const partial = await call('POST', '/api/papers', {
  title: 'Partial Paper', subject: 'Physics',
  sections: [{ title: 'MCQs', types: ['mcq'], count: 4, difficulty: 'easy', marks: 1 }],
})
const partialPaper = partial.json?.paper
check('partial selection allowed', partial.status === 201 && partialPaper?.questionCount === 2, partial.text)
check('shortage reported', partial.json?.warnings?.length === 1, JSON.stringify(partial.json?.warnings))
check('shortage stored on paper', partialPaper?.config?.warnings?.length === 1)

// ---------- manual editing ----------
const draftAdd = await call('POST', `/api/papers/${partialPaper.id}/questions`, {
  sectionId: partialPaper.sections[0].id, questionId: q6.id,
})
check('draft question cannot be added manually', draftAdd.status === 400 && /approved/i.test(draftAdd.json?.error ?? ''))

const add = await call('POST', `/api/papers/${partialPaper.id}/questions`, {
  sectionId: partialPaper.sections[0].id, questionId: q8.id,
})
check('approved question added manually', add.status === 201 && add.json?.paper?.questionCount === 3, add.text)
check('manual add recalculates marks', add.json?.paper?.totalMarks === 4)
check('remaining shortage stays visible', add.json?.paper?.config?.warnings?.length === 1 &&
  /3 of 4/.test(add.json?.paper?.config?.warnings?.[0] ?? ''), JSON.stringify(add.json?.paper?.config?.warnings))

const fill = await call('POST', `/api/papers/${partialPaper.id}/questions`, {
  sectionId: partialPaper.sections[0].id, questionId: q7.id,
})
check('manual add can fill the blueprint', fill.status === 201 && fill.json?.paper?.questionCount === 4 &&
  fill.json?.paper?.totalMarks === 12, fill.text)
check('warning clears when the section is full', fill.json?.paper?.config?.warnings?.length === 0)

const dup = await call('POST', `/api/papers/${partialPaper.id}/questions`, {
  sectionId: partialPaper.sections[0].id, questionId: q8.id,
})
check('duplicate question rejected', dup.status === 409)

const badSection = await call('POST', `/api/papers/${partialPaper.id}/questions`, {
  sectionId: 999999, questionId: q7.id,
})
check('unknown section rejected', badSection.status === 400)

const item = add.json.paper.sections[0].questions.find((i) => i.question?.id === q8.id)
const marksUp = await call('PATCH', `/api/papers/${partialPaper.id}/questions/${item.id}`, { marksOverride: 4 })
check('marks override recalculates total', marksUp.status === 200 && marksUp.json?.paper?.totalMarks === 14)
const marksReset = await call('PATCH', `/api/papers/${partialPaper.id}/questions/${item.id}`, { marksOverride: null })
check('marks override can be cleared', marksReset.status === 200 && marksReset.json?.paper?.totalMarks === 12)

const final = await call('PATCH', `/api/papers/${partialPaper.id}`, { status: 'final' })
check('paper finalizes', final.status === 200 && final.json?.paper?.status === 'final')
const addAfterFinal = await call('POST', `/api/papers/${partialPaper.id}/questions`, {
  sectionId: partialPaper.sections[0].id, questionId: q3.id,
})
check('final paper blocks adding', addAfterFinal.status === 409)
const removeAfterFinal = await call('DELETE', `/api/papers/${partialPaper.id}/questions/${item.id}`)
check('final paper blocks removal', removeAfterFinal.status === 409)
const marksAfterFinal = await call('PATCH', `/api/papers/${partialPaper.id}/questions/${item.id}`, { marksOverride: 2 })
check('final paper blocks marks edits', marksAfterFinal.status === 409)
const editUsedQuestion = await call('PATCH', `/api/questions/${q1.id}`, { marks: 2 })
check('question used in final paper cannot be edited', editUsedQuestion.status === 409)
const deleteUsedQuestion = await call('DELETE', `/api/questions/${q1.id}`)
check('question used in final paper cannot be deleted', deleteUsedQuestion.status === 409)

const reopen = await call('PATCH', `/api/papers/${partialPaper.id}`, { status: 'draft' })
check('final paper can be reopened', reopen.status === 200 && reopen.json?.paper?.status === 'draft')
const removal = await call('DELETE', `/api/papers/${partialPaper.id}/questions/${item.id}`)
check('question removed after reopen', removal.status === 200 && removal.json?.paper?.questionCount === 3,
  removal.text)
check('removal recalculates total', removal.json?.paper?.totalMarks === 10)
check('shortage visible again after removal', removal.json?.paper?.config?.warnings?.length === 1)
check('positions stay contiguous',
  removal.json.paper.sections[0].questions.every((it, idx) => it.position === idx + 1))

// ---------- validation ----------
const noSections = await call('POST', '/api/papers', { title: 'No sections', sections: [] })
check('sections required', noSections.status === 400)
const badType = await call('POST', '/api/papers', {
  title: 'Bad type', sections: [{ title: 'S', types: ['essay'], count: 1 }],
})
check('invalid question type rejected', badType.status === 400)
const badCount = await call('POST', '/api/papers', {
  title: 'Bad count', sections: [{ title: 'S', types: ['mcq'], count: 0 }],
})
check('invalid count rejected', badCount.status === 400)
const badMarks = await call('POST', '/api/papers', {
  title: 'Bad marks', sections: [{ title: 'S', types: ['mcq'], count: 1, marks: 0 }],
})
check('invalid marks rejected', badMarks.status === 400)
const badDuration = await call('POST', '/api/papers', {
  title: 'Bad duration', durationMinutes: 5,
  sections: [{ title: 'S', types: ['mcq'], count: 1 }],
})
check('invalid duration rejected', badDuration.status === 400)
const badBook = await call('POST', '/api/papers', {
  title: 'Bad book', bookId: 999999,
  sections: [{ title: 'S', types: ['mcq'], count: 1 }],
})
check('unknown book rejected', badBook.status === 400)
const tooMany = await call('POST', '/api/papers', {
  title: 'Too many',
  sections: [
    { title: 'A', types: ['mcq'], count: 40 },
    { title: 'B', types: ['short'], count: 40 },
    { title: 'C', types: ['long'], count: 40 },
  ],
})
check('request cap enforced', tooMany.status === 400)
const badStatus = await call('PATCH', `/api/papers/${partialPaper.id}`, { status: 'published' })
check('invalid status rejected', badStatus.status === 400)

// ---------- student access ----------
const studentReg = await fetch(BASE + '/api/auth/register', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: `student5-${stamp}@example.com`, password: 'correct-horse-battery', name: 'Paper Student' }),
})
const studentCookie = studentReg.headers.getSetCookie()[0].split(';')[0]
const studentId = (await studentReg.json()).user.id
const teacherCookie = cookie
cookie = studentCookie

const studentList0 = await call('GET', '/api/papers')
check('student starts with no papers', studentList0.status === 200 && studentList0.json?.papers?.length === 0)
const notShared = await call('GET', `/api/papers/${paper.id}`)
check('unshared paper hidden from student', notShared.status === 404)
const studentCreate = await call('POST', '/api/papers', { title: 'Student paper', sections: [{ title: 'S', types: ['mcq'], count: 1 }] })
check('student cannot create papers', studentCreate.status === 403)
const studentView = await call('GET', `/api/papers/${scopedPaper.id}`)
check('student cannot view another unshared paper', studentView.status === 403 || studentView.status === 404)

// Share the main paper directly (share UI is a later stage).
const disk = new DatabaseSync(join(process.cwd(), 'data', 'tpg.db'))
disk.prepare('INSERT INTO shares (paper_id, student_id, shared_by) VALUES (?, ?, ?)').run(paper.id, studentId, teacherId)
disk.close()

const sharedView = await call('GET', `/api/papers/${paper.id}`)
check('shared paper visible to student', sharedView.status === 200, sharedView.text)
check('shared paper omits answers', sharedView.json?.paper?.sections?.every((s) =>
  s.questions.every((i) => i.question?.answer === null && i.question?.explanation === null)))
check('shared paper keeps question text', sharedView.json?.paper?.sections?.every((s) =>
  s.questions.every((i) => typeof i.question?.text === 'string' && i.question.text.length > 0)))
const studentList1 = await call('GET', '/api/papers')
check('shared paper appears in student list', studentList1.json?.papers?.length === 1 &&
  studentList1.json.papers[0].ownerName === 'Paper Teacher' &&
  studentList1.json.papers[0].totalMarks === 10)
const studentStats = await call('GET', '/api/stats')
check('student stats count shared papers', studentStats.status === 200 &&
  studentStats.json?.counts?.papers === 1 &&
  studentStats.json?.recentPapers?.length === 1 &&
  studentStats.json.recentPapers[0].title === 'Physics Midterm Examination',
  JSON.stringify(studentStats.json))
const studentEdit = await call('PATCH', `/api/papers/${paper.id}`, { status: 'final' })
check('student cannot edit shared paper', studentEdit.status === 403)
const studentAdd = await call('POST', `/api/papers/${paper.id}/questions`, {
  sectionId: paper.sections[0].id, questionId: q7.id,
})
check('student cannot add questions', studentAdd.status === 403)
const studentDelete = await call('DELETE', `/api/papers/${paper.id}`)
check('student cannot delete papers', studentDelete.status === 403)
cookie = teacherCookie

// ---------- deletion + stats ----------
const stats = await call('GET', '/api/stats')
check('stats count real papers', stats.status === 200 && stats.json?.counts?.papers === 3, JSON.stringify(stats.json?.counts))
const del = await call('DELETE', `/api/papers/${scopedPaper.id}`)
check('paper delete works', del.status === 200)
const gone = await call('GET', `/api/papers/${scopedPaper.id}`)
check('deleted paper is gone', gone.status === 404)
const listAfter = await call('GET', '/api/papers')
check('list reflects deletion', listAfter.json?.papers?.length === 2)

console.log(failures === 0 ? '\nAll Stage 5 smoke tests passed.' : `\n${failures} test(s) FAILED.`)
process.exit(failures === 0 ? 0 : 1)
