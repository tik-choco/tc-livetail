import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { binary, encode, maxPlaintext, utf8 } from './protocol'

export interface AttachmentLimits { max_bytes: number; max_files: number }
export interface Attachment { sha256: string; name: string; type: string; size: number }
export interface AttachmentPreview { name: string; size: number; image?: Blob }
export type SendRequest = (text: string, files?: readonly File[], progress?: (percent: number) => void) => Promise<void>

export function attachmentLimits(value: unknown): AttachmentLimits | undefined {
  if (!value || typeof value !== 'object') return
  const { max_bytes, max_files } = value as Partial<AttachmentLimits>
  if (max_bytes && Number.isSafeInteger(max_bytes) && max_bytes > 0
    && max_files && Number.isSafeInteger(max_files) && max_files > 0) {
    return { max_bytes, max_files: Math.min(max_files, 10) }
  }
}

export function fileName(file: File) {
  const base = file.name.split(/[/\\]/).pop()!.replace(/\p{Cc}/gu, '')
  const { read } = utf8.encodeInto(base, new Uint8Array(255))
  const name = base.slice(0, read).trim()
  return !name || name === '.' || name === '..' ? 'file' : name
}

export function fileInfo(file: File, sha256: string): Attachment {
  return { sha256, name: fileName(file), type: file.type.length <= 128 ? file.type : '', size: file.size }
}

// Check the encoded record before reading or sending any file contents.
export function requestFits(text: string, files: readonly File[]) {
  return binary({
    t: 'request', id: '0'.repeat(36), text,
    files: files.length ? files.map((file) => fileInfo(file, '0'.repeat(64))) : undefined,
  }).length <= maxPlaintext
}

const hashes = new WeakMap<Blob, string>()
const hashBlock = 1024 * 1024

export async function fileHash(file: Blob, active: () => boolean) {
  const cached = hashes.get(file)
  if (cached) return cached
  const hash = sha256.create()
  for (let offset = 0; offset < file.size; offset += hashBlock) {
    if (!active()) throw new Error('Host disconnected')
    hash.update(new Uint8Array(await file.slice(offset, offset + hashBlock).arrayBuffer()))
  }
  const digest = bytesToHex(hash.digest())
  hashes.set(file, digest)
  return digest
}

const chunkBytes = 11_264
const windowSize = 8

// Blob reads run outside the ordered channel queue. Only ready-to-seal records
// enter it, so incoming events and heartbeats never wait for file I/O or acks.
export function createUpload(file: Blob, send: (record: unknown) => void,
  progress: (offset: number) => void, timeoutMs: number) {
  const id = crypto.randomUUID()
  let finish!: (error?: Error) => void
  let timer: ReturnType<typeof setTimeout>
  let stopped = false
  let reading = false
  let next: number | undefined
  const outstanding: number[] = []
  const done = new Promise<void>((resolve, reject) => {
    finish = (error) => {
      stopped = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve()
    }
  })

  function deadline() {
    clearTimeout(timer)
    timer = setTimeout(() => finish(new Error('Upload timed out')), timeoutMs)
  }

  async function fill() {
    if (reading) return
    reading = true
    try {
      while (next !== undefined && next < file.size && outstanding.length < windowSize) {
        const offset: number = next
        const end = Math.min(file.size, offset + chunkBytes)
        const data = new Uint8Array(await file.slice(offset, end).arrayBuffer())
        if (stopped) return
        if (data.length !== end - offset) throw new Error('Short read')
        next = end
        outstanding.push(end)
        send({ t: 'chunk', id, offset, data: encode(data) })
      }
    } catch {
      finish(new Error('Could not read file'))
    } finally {
      reading = false
    }
  }

  function receive(record: Record<string, unknown>) {
    if (stopped || record.id !== id) return
    const { offset } = record
    const state = record.t === 'upload_state'
    if (state && record.ok !== true) return finish(new Error('Host rejected upload'))
    const expected = next === undefined ? state : offset === outstanding.shift() && state === (offset === file.size)
    if (!expected || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > file.size) {
      return finish(new Error('Invalid upload acknowledgment'))
    }
    next ??= offset
    progress(offset)
    if (offset === file.size) return finish()
    deadline()
    void fill()
  }

  deadline()
  return { id, done, receive, finish }
}

export function preview(file: File): AttachmentPreview {
  return { name: fileName(file), size: file.size, image: file.type.startsWith('image/') ? file : undefined }
}
