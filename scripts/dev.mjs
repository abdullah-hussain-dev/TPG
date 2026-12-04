/**
 * Dev orchestrator: runs the API server (Node native TS) and the Vite dev
 * server together, forwards signals, and exits cleanly.
 */
import { spawn } from 'node:child_process'

const procs = []

function run(name, command, args, color) {
  const p = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], env: process.env })
  p.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(`[${name}] exited with code ${code}`)
      shutdown()
      process.exit(code ?? 1)
    }
  })
  procs.push(p)
}

let shuttingDown = false
function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  for (const p of procs) {
    try { p.kill('SIGTERM') } catch { /* already gone */ }
  }
}

run('server', 'node', ['--watch', 'server/index.ts'])
run('web', 'node', ['node_modules/vite/bin/vite.js'])

process.on('SIGINT', () => { shutdown(); process.exit(0) })
process.on('SIGTERM', () => { shutdown(); process.exit(0) })
