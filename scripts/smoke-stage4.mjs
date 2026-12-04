/**
 * Stage 4 smoke test: AI provider config, secret storage, grounded generation,
 * rule-based fallback, and output validation — using a local mock
 * OpenAI-compatible server (no external API calls, no real keys).
 */
import http from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

const BASE = 'http://127.0.0.1:8787'
const MOCK_PORT = 9099
let cookie = ''
let failures = 0
const FAKE_KEY = 'fake-secret-key-do-not-store-plaintext'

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
    body: body !== undefined && !(body instanceof FormData) ? JSON.stringify(body) : body,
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

// ---------- mock OpenAI-compatible server ----------
const MOCK_QUESTIONS = [
  {
    type: 'mcq', text: 'Which of the following is a vector quantity?',
    options: ['Speed', 'Velocity', 'Distance', 'Time'], answer: 'Velocity',
    explanation: 'Velocity includes direction.', difficulty: 'easy', marks: 1, sourceRef: 'Ch 1',
  },
  {
    type: 'short', text: 'Define acceleration.',
    answer: 'The rate of change of velocity.', explanation: 'From the excerpt.',
    difficulty: 'medium', marks: 2, sourceRef: 'Ch 99, p. 999', // fabricated → must be nulled
  },
  {
    type: 'essay', text: 'Write an essay about physics.', answer: 'N/A',
    difficulty: 'easy', marks: 5, sourceRef: null, // invalid type → skipped
  },
  {
    type: 'fill_blank', text: 'Force equals mass times __________.',
    answer: 'acceleration', explanation: 'Newton’s second law.', difficulty: 'medium', marks: 1, sourceRef: null,
  },
]

const mock = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    if (req.url?.endsWith('/models')) {
      res.end(JSON.stringify({ data: [{ id: 'mock-model' }] }))
      return
    }
    let all = ''
    try {
      all = JSON.stringify(JSON.parse(body).messages ?? [])
    } catch { /* ignore */ }
    const content = all.includes('Return ONLY valid JSON')
      ? all.includes('RETURN_GARBAGE')
        ? 'Sorry, here is some prose instead of JSON.'
        : JSON.stringify(MOCK_QUESTIONS)
      : 'OK'
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
})
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

// ---------- setup ----------
const stamp = Date.now()
const email = `smoke4-${stamp}@example.com`
const reg = await call('POST', '/api/auth/register', {
  email, password: 'correct-horse-battery', name: 'AI Tester', institution: 'Test Academy',
})
check('register teacher', reg.status === 201 && reg.json?.user?.role === 'teacher')

const txt = `Chapter 1: Motion and Force
Motion is the change in position of an object with respect to time. Velocity is the rate of change of displacement with direction. Acceleration describes the rate at which velocity changes over time. Force is an interaction that changes the motion of an object.

Chapter 2: Work and Energy
Work is done when a force moves an object through a distance. Energy is the capacity of a body to perform work. Kinetic energy depends on the mass and the velocity of the moving object. Potential energy is stored energy due to position in a field.
`
const form = new FormData()
form.append('file', new Blob([Buffer.from(txt)]), 'physics.txt')
form.append('title', 'Physics for AI Tests')
form.append('subject', 'Physics')
form.append('class_level', 'Class 9')
const up = await call('POST', '/api/books/upload', form)
const book = up.json?.book
check('book uploaded', up.status === 201 && book?.status === 'ready', JSON.stringify(up.json))

// ---------- providers & config ----------
const provs = await call('GET', '/api/ai/providers')
check('providers listed', provs.status === 200 && provs.json?.providers?.length >= 7)
// The list may name key-related metadata fields (keyRequired/hasKey) but must
// never carry a secret value or a secret-bearing field (docsUrl may legitimately
// contain "/apikey" in a provider's help URL, so don't regex the whole payload).
const keyShapedFields = (provs.json?.providers ?? []).flatMap((p) =>
  Object.keys(p).filter((k) => ['apiKey', 'api_key', 'encryptedBlob', 'encrypted_blob', 'secret', 'token'].includes(k)),
)
check(
  'no key material in provider list',
  !provs.text.includes(FAKE_KEY) && keyShapedFields.length === 0,
  `leaked fields: ${keyShapedFields.join(', ')}`,
)

const cfg0 = await call('GET', '/api/ai/config')
check('initially unconfigured', cfg0.status === 200 && cfg0.json?.config?.configured === false)

// ---------- rule-based generation (no AI at all) ----------
const rulesGen = await call('POST', '/api/ai/generate', {
  bookId: book.id, types: ['fill_blank', 'short'], count: 4, difficulty: 'easy', mode: 'rules',
})
check('rule generation works offline', rulesGen.status === 200 && rulesGen.json?.mode === 'rules' && rulesGen.json?.created >= 2, JSON.stringify(rulesGen.json))
check('rule questions are source-cited', rulesGen.json?.created >= 1)

const ruleList = await call('GET', '/api/questions?status=draft')
const ruleItems = (ruleList.json?.items ?? []).filter((q) => q.generationMethod === 'rule')
check('rule questions stored as drafts with method=rule', ruleItems.length >= 2)
check('rule questions carry source refs', ruleItems.every((q) => typeof q.sourceRef === 'string' && q.sourceRef.length > 0))
check('rule questions unverified', ruleItems.every((q) => q.verified === false))

// ---------- encrypted key vault ----------
const saveKey = await call('PUT', '/api/ai/config', {
  providerId: 'groq', modelId: 'llama-3.3-70b-versatile', apiKey: FAKE_KEY,
})
check('key saved without echo', saveKey.status === 200 && !saveKey.text.includes(FAKE_KEY), saveKey.text)
check('config reports stored key', saveKey.json?.config?.hasKey === true && saveKey.json?.config?.keySource === 'vault')

const cfgAfter = await call('GET', '/api/ai/config')
check('key never returned by API', !cfgAfter.text.includes(FAKE_KEY))

const disk = new DatabaseSync(join(process.cwd(), 'data', 'tpg.db'), { readOnly: true })
const blobs = disk.prepare('SELECT encrypted_blob FROM key_store').all()
disk.close()
check('key encrypted at rest', blobs.length === 1 && !String(blobs[0].encrypted_blob).includes(FAKE_KEY))

const delKey = await call('DELETE', '/api/ai/key/groq')
check('key removal works', delKey.status === 200 && delKey.json?.config?.hasKey === false)

// ---------- mocked AI provider ----------
const mockCfg = await call('PUT', '/api/ai/config', {
  providerId: 'llamacpp', modelId: 'mock-model', baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
})
check('local provider base URL saved', mockCfg.status === 200 && mockCfg.json?.config?.baseUrl?.includes(String(MOCK_PORT)))

const testConn = await call('POST', '/api/ai/test', {})
check('connection test succeeds against mock', testConn.status === 200 && testConn.json?.ok === true, JSON.stringify(testConn.json))

const models = await call('GET', '/api/ai/models')
check('model listing works against mock', models.status === 200 && models.json?.models?.includes('mock-model'))

const aiGen = await call('POST', '/api/ai/generate', {
  bookId: book.id, types: ['mcq', 'short', 'fill_blank'], count: 3, difficulty: 'medium', mode: 'ai',
})
check('AI generation succeeds', aiGen.status === 200 && aiGen.json?.mode === 'ai' && aiGen.json?.created === 3, JSON.stringify(aiGen.json))
check('invalid AI item discarded', aiGen.json?.skipped >= 1)

const aiList = await call('GET', '/api/questions?status=draft')
const aiItems = (aiList.json?.items ?? []).filter((q) => q.generationMethod === 'ai')
check('AI questions saved as drafts', aiItems.length === 3)
check('AI questions labeled unverified', aiItems.every((q) => q.verified === false && q.status === 'draft'))
check('fabricated citation removed', aiItems.some((q) => q.sourceRef === null))
check('valid citation preserved', aiItems.some((q) => typeof q.sourceRef === 'string' && q.sourceRef.length > 0))
check('MCQ options preserved from AI', aiItems.some((q) => q.type === 'mcq' && Array.isArray(q.options) && q.options.length === 4))

// ---------- fallback behavior ----------
const garbage = await call('POST', '/api/ai/generate', {
  bookId: book.id, types: ['fill_blank', 'short'], count: 2, mode: 'auto', instructions: 'RETURN_GARBAGE',
})
check('auto mode falls back to rules on bad AI output',
  garbage.status === 200 && garbage.json?.mode === 'rules' && Boolean(garbage.json?.fallbackReason), JSON.stringify(garbage.json))

const aiOnlyBad = await call('POST', '/api/ai/generate', {
  bookId: book.id, types: ['fill_blank'], count: 2, mode: 'ai', instructions: 'RETURN_GARBAGE',
})
check('AI-only mode reports failure instead of faking success', aiOnlyBad.status === 502)

// unreachable local provider → auto falls back, ai errors
await call('PUT', '/api/ai/config', { providerId: 'llamacpp', modelId: 'x', baseUrl: 'http://127.0.0.1:9/v1' })
const unreachableAuto = await call('POST', '/api/ai/generate', {
  bookId: book.id, types: ['fill_blank'], count: 1, mode: 'auto',
})
check('unreachable provider falls back cleanly',
  unreachableAuto.status === 200 && unreachableAuto.json?.mode === 'rules' && Boolean(unreachableAuto.json?.fallbackReason))
const unreachableAI = await call('POST', '/api/ai/generate', {
  bookId: book.id, types: ['fill_blank'], count: 1, mode: 'ai',
})
check('unreachable provider errors in AI-only mode', unreachableAI.status === 502)

// ---------- validation ----------
const badCount = await call('POST', '/api/ai/generate', { bookId: book.id, types: ['mcq'], count: 0 })
check('count validation', badCount.status === 400)
const badBook = await call('POST', '/api/ai/generate', { bookId: 99999, types: ['mcq'], count: 1 })
check('book ownership validation', badBook.status === 400)

// ---------- role enforcement ----------
const studentReg = await fetch(BASE + '/api/auth/register', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: `student4-${stamp}@example.com`, password: 'correct-horse-battery', name: 'Student User' }),
})
const studentCookie = studentReg.headers.getSetCookie()[0].split(';')[0]
const teacherCookie = cookie
cookie = studentCookie
const sAI = await call('GET', '/api/ai/config')
const sBooks = await call('GET', '/api/books')
const sGen = await call('POST', '/api/ai/generate', { bookId: book.id, types: ['mcq'], count: 1 })
check('student blocked from AI config', sAI.status === 403)
check('student blocked from textbooks', sBooks.status === 403)
check('student blocked from generation', sGen.status === 403)
cookie = teacherCookie

// ---------- rate limiting ----------
let saw429 = false
for (let i = 0; i < 14; i++) {
  const r = await call('POST', '/api/ai/generate', { bookId: book.id, types: ['fill_blank'], count: 1, mode: 'rules' })
  if (r.status === 429) { saw429 = true; break }
}
check('generation is rate-limited', saw429)

mock.close()
console.log(failures === 0 ? '\nAll Stage 4 smoke tests passed.' : `\n${failures} test(s) FAILED.`)
process.exit(failures === 0 ? 0 : 1)
