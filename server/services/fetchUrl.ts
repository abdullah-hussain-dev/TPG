/**
 * Safe URL downloader for textbook imports.
 *
 * Local-first does not mean "trust every URL": the importer blocks private /
 * loopback / link-local addresses (including redirects and DNS results), limits
 * file size and time, and reports HTML pages instead of pretending they are
 * books.
 */
import { createWriteStream, existsSync, unlinkSync } from 'node:fs'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { lookup as dnsLookup } from 'node:dns'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { BookKind } from './extract.ts'

export const MAX_DOWNLOAD_BYTES = 150 * 1024 * 1024
const MAX_REDIRECTS = 5
const IDLE_TIMEOUT_MS = 60_000
const TOTAL_TIMEOUT_MS = 15 * 60_000

export interface ImportUrlInfo {
  url: URL
  normalized: string
}

export interface DownloadedBook {
  tempPath: string
  kind: BookKind
  filename: string
  contentType: string | null
  bytes: number
  finalUrl: string
}

/** Turn common Google Drive share links into a direct download URL. */
export function normalizeGoogleDriveUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error('Enter a valid http(s) URL.')
  }

  const host = url.hostname.toLowerCase()
  if (host === 'drive.google.com' && url.pathname.startsWith('/drive/folders/')) {
    throw new Error('Google Drive folder links are not supported. Open the file and copy its link instead.')
  }
  if (!['drive.google.com', 'docs.google.com', 'drive.usercontent.google.com'].includes(host)) {
    return url.toString()
  }

  let id: string | null = null
  const fileMatch = /^\/file\/d\/([A-Za-z0-9_-]{10,})/.exec(url.pathname)
  if (fileMatch) id = fileMatch[1]
  if (!id) id = url.searchParams.get('id')
  if (!id || !/^[A-Za-z0-9_-]{10,}$/.test(id)) {
    throw new Error('Could not find a file id in this Google Drive link.')
  }
  return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`
}

/** True for addresses that must never be fetched by a local import job. */
export function isPrivateIp(ip: string): boolean {
  const family = isIP(ip)
  if (family === 4) {
    const [a, b, c] = ip.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 192 && b === 0 && c === 0) return true
    if (a === 198 && (b === 18 || b === 19)) return true
    return false
  }
  if (family === 6) {
    const lower = ip.toLowerCase()
    if (lower === '::' || lower === '::1') return true
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true
    if (/^fe[89ab]/.test(lower)) return true
    if (lower.startsWith('::ffff:')) {
      const rest = lower.slice('::ffff:'.length)
      if (isIP(rest) === 4) return isPrivateIp(rest)
      const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest)
      if (hex) {
        const high = parseInt(hex[1], 16)
        const low = parseInt(hex[2], 16)
        return isPrivateIp(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`)
      }
    }
    return false
  }
  return true
}

/** Validate a URL and all DNS answers before any connection is opened. */
export async function validateImportUrl(raw: string): Promise<ImportUrlInfo> {
  const normalized = normalizeGoogleDriveUrl(raw)
  let url: URL
  try {
    url = new URL(normalized)
  } catch {
    throw new Error('Enter a valid http(s) URL.')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported.')
  }
  if (url.username || url.password) {
    throw new Error('URLs with embedded credentials are not allowed.')
  }
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
  if (port !== 80 && port !== 443) {
    throw new Error('Only standard HTTP/HTTPS ports (80 and 443) are allowed.')
  }

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host) throw new Error('The URL has no host name.')
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    throw new Error('Local and private host names are blocked.')
  }

  if (isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private, loopback and link-local addresses are blocked.')
  } else {
    const addresses = await new Promise<{ address: string; family: number }[]>((resolve, reject) => {
      dnsLookup(host, { all: true, verbatim: true }, (err, rows) => {
        if (err) reject(new Error(`Could not resolve ${host}: ${err.message}`))
        else resolve(rows)
      })
    })
    if (addresses.length === 0) throw new Error(`Could not resolve ${host}.`)
    if (addresses.some((row) => isPrivateIp(row.address))) {
      throw new Error('This URL resolves to a private or local address, which is blocked.')
    }
  }

  return { url, normalized: url.toString() }
}

/**
 * DNS lookup that refuses private answers even if the URL check was bypassed.
 * Node's HTTP agent may request `all: true` (Happy Eyeballs); in that mode the
 * callback must receive the whole address list, not one address.
 */
const safeLookup = (
  hostname: string,
  options: { all?: boolean } | number,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | { address: string; family: number }[],
    family?: number,
  ) => void,
): void => {
  const wantAll = typeof options === 'object' && options !== null && options.all === true
  dnsLookup(hostname, { all: true, verbatim: true }, (err, rows) => {
    if (err) {
      callback(err, wantAll ? [] : '', wantAll ? undefined : 0)
      return
    }
    if (rows.length === 0 || rows.some((row) => isPrivateIp(row.address))) {
      const blocked = new Error('Blocked a private or unresolved download address.')
      callback(blocked, wantAll ? [] : '', wantAll ? undefined : 0)
      return
    }
    if (wantAll) callback(null, rows)
    else callback(null, rows[0].address, rows[0].family)
  })
}

function openRequest(url: URL, timeoutMs: number): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const options = {
      method: 'GET',
      headers: {
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) TPG/0.1 textbook importer',
        accept:
          'application/pdf,application/octet-stream,' +
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain;q=0.9,*/*;q=0.5',
        'accept-encoding': 'identity',
      },
      lookup: safeLookup as never,
      timeout: timeoutMs,
    }
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, options, resolve)
    req.on('error', reject)
    req.on('timeout', () => req.destroy(new Error('The download connection timed out.')))
    req.end()
  })
}

function filenameFromResponse(res: IncomingMessage, url: URL): string {
  const cd = res.headers['content-disposition']
  if (typeof cd === 'string') {
    const star = /filename\*=UTF-8''([^;]+)/i.exec(cd)
    if (star) {
      try {
        return decodeURIComponent(star[1].replace(/^"|"$/g, ''))
      } catch {
        /* fall through */
      }
    }
    const plain = /filename="?([^";]+)"?/i.exec(cd)
    if (plain?.[1]) return plain[1]
  }
  const base = decodeURIComponent(url.pathname.split('/').pop() ?? '')
  return base || `book-${Date.now()}`
}

function safeFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'book'
  const cleaned = base
    .replace(/[^\p{L}\p{N}._\- ]+/gu, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return cleaned || 'book'
}

function kindFromContentType(contentType: string | null): BookKind | null {
  if (!contentType) return null
  if (contentType.includes('application/pdf')) return 'pdf'
  if (contentType.includes('wordprocessingml.document')) return 'docx'
  if (contentType.startsWith('text/plain')) return 'txt'
  return null
}

function kindFromMagic(head: Buffer): BookKind | null {
  if (head.includes(Buffer.from('%PDF-'))) return 'pdf'
  if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
    return 'docx'
  }
  return null
}

/**
 * Download a book to a temporary file in `destDir`. The caller is responsible
 * for renaming it into place (or deleting it after a failure).
 */
export async function downloadBook(
  rawUrl: string,
  destDir: string,
  tag: string | number,
): Promise<DownloadedBook> {
  const deadline = Date.now() + TOTAL_TIMEOUT_MS
  let current = (await validateImportUrl(rawUrl)).url
  let response: IncomingMessage | null = null

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (Date.now() > deadline) throw new Error('Download timed out after 15 minutes.')
    const res = await openRequest(current, IDLE_TIMEOUT_MS)
    const status = res.statusCode ?? 0

    if (status >= 300 && status < 400) {
      const location = res.headers.location
      res.resume()
      if (!location) throw new Error(`Download failed: HTTP ${status} with no redirect location.`)
      if (redirects === MAX_REDIRECTS) throw new Error('Download failed: too many redirects.')
      const next = new URL(location, current).toString()
      current = (await validateImportUrl(next)).url
      continue
    }
    if (status !== 200) {
      res.resume()
      throw new Error(`Download failed: HTTP ${status} ${res.statusMessage ?? ''}`.trim())
    }
    response = res
    break
  }
  if (!response) throw new Error('Download failed: too many redirects.')

  const contentLength = Number(response.headers['content-length'] ?? 0)
  if (Number.isFinite(contentLength) && contentLength > MAX_DOWNLOAD_BYTES) {
    response.destroy()
    throw new Error('File too large (max 150 MB).')
  }
  const contentTypeHeader = response.headers['content-type']
  const contentType = typeof contentTypeHeader === 'string'
    ? contentTypeHeader.split(';')[0].trim().toLowerCase()
    : null
  const encoding = String(response.headers['content-encoding'] ?? '').toLowerCase()
  if (encoding && encoding !== 'identity') {
    response.destroy()
    throw new Error('The server returned compressed content, which is not supported for book files.')
  }

  const tempPath = join(destDir, `.import-${tag}-${Date.now()}.part`)
  const out = createWriteStream(tempPath)
  let bytes = 0
  let head = Buffer.alloc(0)

  // A size-checking pass-through keeps backpressure and error handling in
  // pipeline() instead of attaching listeners per chunk.
  const limiter = new Transform({
    transform(chunk, _encoding, done) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      bytes += buf.length
      if (bytes > MAX_DOWNLOAD_BYTES) {
        done(new Error('File too large (max 150 MB).'))
        return
      }
      if (head.length < 1024) head = Buffer.concat([head, buf.subarray(0, 1024 - head.length)])
      done(null, buf)
    },
  })

  try {
    await pipeline(response, limiter, out)
  } catch (err) {
    out.destroy()
    response.destroy()
    if (existsSync(tempPath)) {
      try {
        unlinkSync(tempPath)
      } catch {
        /* best effort */
      }
    }
    throw err
  }

  if (bytes === 0) {
    try {
      unlinkSync(tempPath)
    } catch {
      /* best effort */
    }
    throw new Error('The URL returned an empty file.')
  }

  const html =
    contentType === 'text/html' ||
    head.subarray(0, 64).toString('utf8').toLowerCase().includes('<!doctype html') ||
    head.subarray(0, 64).toString('utf8').toLowerCase().includes('<html')
  if (html) {
    try {
      unlinkSync(tempPath)
    } catch {
      /* best effort */
    }
    throw new Error(
      'The URL returned a web page, not a PDF/DOCX/TXT file. Use the file’s direct download link.',
    )
  }

  let filename = safeFilename(filenameFromResponse(response, current))
  let kind = kindFromFilename(filename) ?? kindFromContentType(contentType) ?? kindFromMagic(head)
  if (!kind) {
    try {
      unlinkSync(tempPath)
    } catch {
      /* best effort */
    }
    throw new Error('Could not identify the file type. Use a PDF, DOCX or TXT link.')
  }

  const magic = kindFromMagic(head)
  if (kind === 'pdf' && magic !== 'pdf') {
    try {
      unlinkSync(tempPath)
    } catch {
      /* best effort */
    }
    throw new Error('The URL did not return a valid PDF file.')
  }
  if (kind === 'docx' && magic !== 'docx') {
    try {
      unlinkSync(tempPath)
    } catch {
      /* best effort */
    }
    throw new Error('The URL did not return a valid DOCX file.')
  }

  // Keep the real extension consistent with the detected type.
  const base = filename.replace(/\.[^.]+$/, '') || 'book'
  filename = `${base}.${kind}`

  return {
    tempPath,
    kind,
    filename,
    contentType,
    bytes,
    finalUrl: current.toString(),
  }
}

function kindFromFilename(name: string): BookKind | null {
  const lower = name.toLowerCase()
  if (lower.endsWith('.pdf')) return 'pdf'
  if (lower.endsWith('.docx')) return 'docx'
  if (lower.endsWith('.txt')) return 'txt'
  return null
}
