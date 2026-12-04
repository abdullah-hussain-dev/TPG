import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DATA_DIR } from '../db/index.ts'

/** Runtime storage shared by the API routes and the batch import script. */
export const UPLOAD_DIR = join(DATA_DIR, 'uploads')
export const TEMP_DIR = join(DATA_DIR, 'tmp')

mkdirSync(UPLOAD_DIR, { recursive: true })
mkdirSync(TEMP_DIR, { recursive: true })
