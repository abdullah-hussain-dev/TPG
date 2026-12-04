/**
 * Local OCR fallback for scanned textbook pages.
 *
 * Tesseract is installed under tools/tesseract by `pnpm ocr:install`, so no
 * root access is required. We never pretend OCR text is perfect: callers store
 * which pages were OCR'd and the UI warns that recognition can be wrong.
 */
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { accessSync, constants, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..', '..')
const LOCAL_DIR = join(ROOT, 'tools', 'tesseract')

export interface OcrInfo {
  available: boolean
  source: 'local' | 'system' | null
  binary: string | null
  tessdata: string | null
  version: string | null
}

export interface OcrPageResult {
  page: number
  text: string
  error: string | null
}

let cached: OcrInfo | null = null

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function findOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (!dir) continue
    const candidate = join(dir, name)
    if (isExecutable(candidate)) return candidate
  }
  return null
}

function hasEnglishData(dir: string | null): boolean {
  return Boolean(dir && existsSync(join(dir, 'eng.traineddata')))
}

function findTessdata(candidates: (string | null)[]): string | null {
  for (const base of candidates) {
    if (!base) continue
    if (hasEnglishData(base)) return base
    if (hasEnglishData(join(base, 'tessdata'))) return join(base, 'tessdata')
  }
  return null
}

function localTessdata(): string | null {
  return findTessdata([
    join(LOCAL_DIR, 'share', 'tesseract-ocr', '5', 'tessdata'),
    join(LOCAL_DIR, 'share', 'tesseract-ocr', '4.00', 'tessdata'),
    join(LOCAL_DIR, 'share', 'tessdata'),
  ])
}

function systemTessdata(): string | null {
  return findTessdata([
    process.env.TESSDATA_PREFIX ?? null,
    '/usr/share/tesseract-ocr/5/tessdata',
    '/usr/share/tesseract-ocr/4.00/tessdata',
    '/usr/share/tessdata',
    '/usr/local/share/tessdata',
  ])
}

export function ocrInfo(force = false): OcrInfo {
  if (cached && !force) return cached

  const localBinary = join(LOCAL_DIR, 'bin', 'tesseract')
  const localData = localTessdata()
  if (isExecutable(localBinary) && localData) {
    cached = {
      available: true,
      source: 'local',
      binary: localBinary,
      tessdata: localData,
      version: readVersion(localBinary, localData),
    }
    return cached
  }

  const systemBinary = findOnPath('tesseract')
  const systemData = systemTessdata()
  if (systemBinary && systemData) {
    cached = {
      available: true,
      source: 'system',
      binary: systemBinary,
      tessdata: systemData,
      version: readVersion(systemBinary, systemData),
    }
    return cached
  }

  cached = {
    available: false,
    source: null,
    binary: localBinary && existsSync(localBinary) ? localBinary : systemBinary,
    tessdata: localData ?? systemData,
    version: null,
  }
  return cached
}

function readVersion(binary: string, tessdata: string): string | null {
  try {
    const out = execFileSync(binary, ['--version'], {
      encoding: 'utf8',
      timeout: 5_000,
      env: tesseractEnv(binary, tessdata),
    })
    return out.split('\n')[0]?.trim() ?? null
  } catch {
    return null
  }
}

function tesseractEnv(binary: string, tessdata: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TESSDATA_PREFIX: tessdata, OMP_THREAD_LIMIT: '1' }
  if (binary.startsWith(LOCAL_DIR)) {
    const lib = join(LOCAL_DIR, 'lib')
    env.LD_LIBRARY_PATH = process.env.LD_LIBRARY_PATH ? `${lib}:${process.env.LD_LIBRARY_PATH}` : lib
  }
  return env
}

/** OCR one page of a PDF by rendering it with poppler, then running Tesseract. */
async function ocrPdfPage(
  filePath: string,
  page: number,
  info: OcrInfo,
  dpi: number,
): Promise<string> {
  const work = mkdtempSync(join(tmpdir(), 'tpg-ocr-'))
  const stem = join(work, 'page')
  try {
    await execFileAsync(
      'pdftoppm',
      ['-f', String(page), '-l', String(page), '-r', String(dpi), '-gray', '-png', '-singlefile', filePath, stem],
      { maxBuffer: 8 * 1024 * 1024, timeout: 120_000 },
    )
    const image = `${stem}.png`
    if (!existsSync(image)) throw new Error(`pdftoppm produced no image for page ${page}`)
    const { stdout } = await execFileAsync(
      info.binary as string,
      [image, 'stdout', '-l', 'eng', '--psm', '3'],
      {
        maxBuffer: 32 * 1024 * 1024,
        timeout: 120_000,
        env: tesseractEnv(info.binary as string, info.tessdata as string),
      },
    )
    return stdout.trim()
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

export interface OcrOptions {
  concurrency?: number
  dpi?: number
  onProgress?: (done: number, total: number) => void
}

/** OCR the given 1-based PDF pages with a small worker pool. */
export async function ocrPdfPages(
  filePath: string,
  pages: number[],
  opts: OcrOptions = {},
): Promise<OcrPageResult[]> {
  const info = ocrInfo()
  if (!info.available || !info.binary || !info.tessdata) {
    throw new Error('Tesseract OCR is not installed. Run `pnpm ocr:install` and try again.')
  }
  if (pages.length === 0) return []

  const dpi = opts.dpi ?? Number(process.env.TPG_OCR_DPI ?? 200)
  const concurrency = Math.max(
    1,
    Math.min(
      4,
      opts.concurrency ?? Number(process.env.TPG_OCR_CONCURRENCY ?? 3),
    ),
  )
  const results = new Map<number, OcrPageResult>()
  let next = 0

  async function worker(): Promise<void> {
    while (true) {
      const index = next++
      if (index >= pages.length) return
      const page = pages[index]
      try {
        const text = await ocrPdfPage(filePath, page, info, dpi)
        results.set(page, { page, text, error: null })
      } catch (err) {
        results.set(page, {
          page,
          text: '',
          error: err instanceof Error ? err.message : String(err),
        })
      }
      opts.onProgress?.(results.size, pages.length)
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, pages.length) }, () => worker()))
  return pages.map((page) => results.get(page) ?? { page, text: '', error: 'OCR worker did not run' })
}
