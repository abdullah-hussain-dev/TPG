/**
 * API smoke test. Run while the server is up. Exercises the full auth flow
 * with a throwaway account and reports pass/fail per step.
 */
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
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const setCookie = res.headers.get('set-cookie')
  if (setCookie) cookie = setCookie.split(';')[0]
  let json = null
  try { json = await res.json() } catch { /* empty body ok */ }
  return { status: res.status, json }
}

const stamp = Date.now()
const email = `smoke-${stamp}@example.com`
const password = 'correct-horse-battery'

const boot = await call('GET', '/api/auth/bootstrap')
check('bootstrap reachable', boot.status === 200 && typeof boot.json.needsSetup === 'boolean')

const reg = await call('POST', '/api/auth/register', { email, password, name: 'Smoke Tester', institution: 'Test Academy' })
check('register 201 + teacher role', reg.status === 201 && reg.json?.user?.role === 'teacher', JSON.stringify(reg.json))

const me = await call('GET', '/api/auth/me')
check('me returns session user', me.status === 200 && me.json?.user?.email === email)

const st = await call('GET', '/api/stats')
check('stats has zeroed counts', st.status === 200 && st.json?.counts?.papers === 0 && st.json?.counts?.questions === 0)

const set = await call('POST', '/api/settings', { default_board: 'PCTB (Punjab Curriculum & Textbook Board)', onboarding_complete: '1' })
check('settings upsert ok', set.status === 200 && set.json?.written?.length === 2)

const setGet = await call('GET', '/api/settings')
check('settings roundtrip', setGet.status === 200 && setGet.json?.settings?.default_board?.includes('PCTB'))

const badSettings = await call('POST', '/api/settings', { evil_key: 'x' })
check('unknown setting rejected 400', badSettings.status === 400)

const out = await call('POST', '/api/auth/logout', {})
check('logout ok', out.status === 200)

const meAfter = await call('GET', '/api/auth/me')
check('me 401 after logout', meAfter.status === 401)

const badLogin = await call('POST', '/api/auth/login', { email, password: 'wrong-password' })
check('wrong password 401', badLogin.status === 401)

const login = await call('POST', '/api/auth/login', { email, password })
check('login ok', login.status === 200 && login.json?.user?.name === 'Smoke Tester')

const dup = await call('POST', '/api/auth/register', { email, password, name: 'Dup' })
check('duplicate email 409', dup.status === 409)

const noAuth = await fetch(BASE + '/api/stats')
check('stats requires auth', noAuth.status === 401)

console.log(failures === 0 ? '\nAll smoke tests passed.' : `\n${failures} smoke test(s) FAILED.`)
process.exit(failures === 0 ? 0 : 1)
