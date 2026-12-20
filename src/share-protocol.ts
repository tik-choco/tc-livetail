import { ed25519 } from '@noble/curves/ed25519.js'
import { UiError } from './lib/i18n/errors'
import {
  binary, concat, decode, encode, integer, maxPlaintext, maxWire, object, string, unbinary, utf8, validId,
  type Event,
} from './protocol'

export interface ShareInvite { room: string; key: string; host: string }
export interface ShareAccess {
  room: string
  host: string
  decryptKey: CryptoKey
  requestKey: CryptoKey
}

export type ShareLink = ShareInvite | 'invalid' | undefined

export function consumeShareLink(location: Pick<Location, 'hash' | 'pathname' | 'search'>, history: Pick<History, 'state' | 'replaceState'>): ShareLink {
  if (!location.hash.startsWith('#share=')) return
  const fragment = location.hash.slice(7)
  history.replaceState(history.state, '', location.pathname + location.search)
  const parts = /^2\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(fragment)
  if (!parts) return 'invalid'
  const [, room, key, host] = parts
  try {
    for (const value of [room, key, host]) decode(value, 32)
    if (ed25519.Point.fromBytes(decode(host, 32)).isSmallOrder()) return 'invalid'
    return { room, key, host }
  } catch {
    return 'invalid'
  }
}

export async function shareAccess(invite: ShareInvite): Promise<ShareAccess> {
  if (!globalThis.crypto?.subtle) throw new UiError('status.secureContext')
  const raw = decode(invite.key, 32)
  try {
    const decryptKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt'])
    const master = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])
    const requestKey = await crypto.subtle.deriveKey({
      name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: utf8.encode('livetail/share/v2/request'),
    }, master, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign'])
    return { room: invite.room, host: invite.host, decryptKey, requestKey }
  } finally {
    raw.fill(0)
  }
}

function binding(kind: 'host' | 'request', room: string, from: string) {
  if (!validId(room) || !validId(from)) throw new Error('Invalid shared address')
  return utf8.encode(`livetail/share/v2/${kind}\0${room}\0${from}\0`)
}

export type ShareQuery = { t: 'snapshot' } | { t: 'history'; stream: string; after: number; through: number; cutoff?: number }

export async function shareRequest(access: ShareAccess, from: string, request: (ShareQuery | { t: 'join' }) & { session: string; seq: number; beacon: number }) {
  const body = JSON.stringify(request)
  const msg = concat(binding('request', access.room, from), utf8.encode(body))
  const mac = await crypto.subtle.sign('HMAC', access.requestKey, msg)
  return binary({ v: 2, t: 'share_request', body, mac: encode(new Uint8Array(mac)) })
}

export type ShareBatch = { stream: string; start: number; end: number; events: Event[] }
export type ShareHead = { t: 'head'; stream: string; head: number; oldest: number; beacon: number; revision: number; settings: unknown }
type Reply = { session: string; request: number }
export type ShareRecord = ShareHead | { t: 'closed' } | ({ t: 'live' } & ShareBatch) |
  ({ t: 'presence'; accepted: boolean } & Reply) |
  ({ t: 'snapshot'; stream: string; start: number; head: number; cutoff: number; gap: boolean } & Reply) |
  ({ t: 'history' } & ShareBatch & Reply)

export class InvalidShareSignature extends Error {}

function id(value: unknown) {
  const result = string(value)
  if (!validId(result)) throw new Error('Invalid shared ID')
  return result
}

function bool(value: unknown) {
  if (typeof value !== 'boolean') throw new Error('Invalid shared flag')
  return value
}

function batch(value: Record<string, unknown>, live: boolean): ShareBatch {
  const stream = id(value.stream)
  const start = integer(value.start)
  const end = integer(value.end)
  if (end <= start || end - start > 64 || !Array.isArray(value.events) || value.events.length > end - start ||
    (live && value.events.length !== end - start)) throw new Error('Invalid shared batch range')
  const events = value.events.map((item: unknown) => {
    const event = object(item)
    const at = integer(event.at)
    if (at > 8_640_000_000_000_000) throw new Error('Invalid event time')
    return { at, data: object(event.data) }
  })
  return { stream, start, end, events }
}

function parseRecord(value: unknown): ShareRecord {
  const record = object(value)
  switch (record.t) {
    case 'closed': return { t: record.t }
    case 'head': {
      const head = integer(record.head)
      const oldest = integer(record.oldest)
      if (oldest > head) throw new Error('Invalid shared head')
      return { t: record.t, stream: id(record.stream), head, oldest, beacon: integer(record.beacon), revision: integer(record.revision), settings: object(record.settings) }
    }
    case 'live': return { t: record.t, ...batch(record, true) }
    case 'presence': return { t: record.t, session: id(record.session), request: integer(record.request), accepted: bool(record.accepted) }
    case 'snapshot': {
      const start = integer(record.start)
      const head = integer(record.head)
      if (start > head || head - start > 256) throw new Error('Invalid shared snapshot range')
      return { t: record.t, session: id(record.session), request: integer(record.request), stream: id(record.stream), start, head, cutoff: integer(record.cutoff), gap: bool(record.gap) }
    }
    case 'history': return { t: record.t, session: id(record.session), request: integer(record.request), ...batch(record, false) }
    default: throw new Error('Unknown shared record')
  }
}

export async function openShareFrame(access: ShareAccess, from: string, bytes: Uint8Array): Promise<ShareRecord> {
  if (bytes.length > maxWire) throw new Error('Shared wire size exceeded')
  const wire = object(unbinary(bytes))
  if (wire.v !== 2 || wire.t !== 'share_host') throw new Error('Invalid shared wire type')
  const nonce = decode(wire.nonce, 12)
  const ciphertext = decode(wire.ciphertext)
  if (ciphertext.length < 16 || ciphertext.length > maxPlaintext + 16) throw new Error('Invalid shared ciphertext size')
  const aad = binding('host', access.room, from)
  let verified = false
  try {
    const sig = decode(wire.sig, 64)
    verified = !ed25519.Point.fromBytes(sig.subarray(0, 32)).isSmallOrder() &&
      ed25519.verify(sig, concat(aad, nonce, ciphertext), decode(access.host, 32), { zip215: false })
  } catch { /* Malformed signatures are also unverified. */ }
  if (!verified) {
    throw new InvalidShareSignature('Invalid shared host signature')
  }
  try {
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad }, access.decryptKey, ciphertext)
    return parseRecord(unbinary(new Uint8Array(plaintext)))
  } catch (cause) {
    // A matching signature establishes that the host sent the incompatible frame.
    throw new UiError('status.shareInvalid', { cause })
  }
}
