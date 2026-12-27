import type { DelegationV1 } from '@tik-choco/mistseed/identity/core'
import { UiError } from './lib/i18n/errors'
import { ed25519, x25519 } from '@noble/curves/ed25519.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'

export type Bytes = Uint8Array<ArrayBuffer>
export const utf8 = new TextEncoder()
const text = new TextDecoder('utf-8', { fatal: true })
const context = 'livetail/v1/'
export const maxWire = 24_576
export const maxPlaintext = 16_384
const version = 1
/** Identifies the X25519 and ML-KEM-768 key exchange. A channel without a suite is X25519 only. */
export const hybrid = 'x25519-mlkem768'
const kemKeyLength = 1184
const kemCiphertextLength = 1088
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export type Role = 'client' | 'server'
export interface Signer {
  publicKey: Bytes
  sign: (input: Bytes) => Promise<Bytes>
  delegation?: () => Promise<DelegationV1 | undefined>
}
/** `suites` lists what the signer supports, so that the peer can detect a removed offer. */
export interface Proof { key: string; sig: string; mac: string; suites?: string[]; delegation?: DelegationV1 }
export interface Frame { seq: number; ciphertext: string }
export interface Event { at: number; data: Record<string, unknown>; position?: number }
export interface Cursor { stream: string; cursor: number }
export const deferredTypes = ['log', 'step'] as const
export type DeferredType = typeof deferredTypes[number]
export const replayWindow = 8
export const historyPending = 4
export type Wire =
  | { t: 'hello'; key: string; kem?: { suite: string; key: string } }
  | { t: 'response'; key: string; kem?: { suite: string; ciphertext: string }; frame: Frame }
  | { t: 'finish' | 'sealed'; frame: Frame }

export const binary = (object: unknown): Bytes => utf8.encode(JSON.stringify(object))
export const unbinary = (input: Uint8Array): unknown => JSON.parse(text.decode(input)) as unknown
export const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object')
  return value as Record<string, unknown>
}
export const string = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Expected a string')
  return value
}
export const integer = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Expected a nonnegative integer')
  return value
}
export const validId = (value: string) => /^[A-Za-z0-9_-]{1,128}$/.test(value)

export function streamView(record: Record<string, unknown>, current?: Cursor) {
  if (record.t === 'view_update') {
    if (!current) throw new Error('View update before stream initialization')
    return { settings: record.settings, cursor: current, gap: false, initial: false }
  }
  if (record.t !== 'view') return
  const stream = string(record.stream)
  if (!validId(stream) || typeof record.gap !== 'boolean') throw new Error('Invalid stream metadata')
  const cursor = integer(record.cursor)
  const replayUntil = record.replay_until === undefined ? undefined : integer(record.replay_until)
  if (replayUntil !== undefined && replayUntil < cursor) throw new Error('Invalid replay cursor')
  const deferredFrom = record.deferred_from === undefined ? undefined : integer(record.deferred_from)
  if (deferredFrom !== undefined && (replayUntil === undefined || deferredFrom > cursor)) throw new Error('Invalid history bounds')
  if (record.replay_window !== undefined) {
    const window = integer(record.replay_window)
    if (!window || window > replayWindow) throw new Error('Invalid replay window')
  }
  return { settings: record.settings, cursor: { stream, cursor }, gap: record.gap, initial: true, replayUntil, deferredFrom }
}

export function readStreamEvent(input: unknown): Event {
  const event = object(input)
  const at = integer(event.at)
  if (at > 8_640_000_000_000_000) throw new Error('Invalid event time')
  return { at, data: object(event.data) }
}

export function streamBatch(record: Record<string, unknown>, after: number, through?: number, deferred = false) {
  if (record.t !== 'events' || !Array.isArray(record.events) || record.events.length > 64) {
    throw new Error('Unexpected stream record')
  }
  const cursor = integer(record.cursor)
  const advance = cursor - after
  const sparse = deferred && through !== undefined
  if (advance <= 0 || (through !== undefined && cursor > through)
    || (!sparse && advance > 64) || record.events.length > advance
    || (deferred && !sparse && record.events.length !== advance)) {
    throw new Error('Invalid stream cursor')
  }
  const events = record.events.map((input: unknown, i: number) => {
    const event = readStreamEvent(input)
    if (sparse && deferredTypes.some(type => event.data.type === type)) throw new Error('Unexpected deferred event')
    if (deferred && !sparse) event.position = after + i + 1
    return event
  })
  return { cursor, events }
}

export function historyPage(record: Record<string, unknown>, from: number, before: number, task: string, kind: DeferredType) {
  if (typeof record.gap !== 'boolean' || !Array.isArray(record.events) || record.events.length > 64) {
    throw new Error('Invalid history page')
  }
  let upper = before
  const events = record.events.map((pair: unknown) => {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Invalid history entry')
    const position = integer(pair[0])
    if (position <= from || position > upper) throw new Error('Invalid history position')
    upper = position - 1
    const event = readStreamEvent(pair[1])
    if (event.data.task !== task || event.data.type !== kind) throw new Error('Invalid history match')
    return { ...event, position }
  })
  const next = record.next === null ? undefined : integer(record.next)
  if (next !== undefined && (!events.length || next <= from || next > upper)) throw new Error('Invalid history continuation')
  return { events, next, gap: record.gap }
}
export const unsupported = (error: unknown) => error instanceof DOMException && error.name === 'NotSupportedError'

export function encode(bytes: Uint8Array): string {
  let raw = ''
  for (const b of bytes) raw += String.fromCharCode(b)
  return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function decode(value: unknown, length?: number): Bytes {
  const encoded = string(value)
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('Invalid base64url')
  const bytes = Uint8Array.from(atob(encoded.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
  if ((length !== undefined && bytes.length !== length) || encode(bytes) !== encoded) throw new Error('Invalid binary field')
  return bytes
}

export function concat(...parts: Uint8Array[]): Bytes {
  const bytes = new Uint8Array(parts.reduce((n, part) => n + part.length, 0))
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}

async function hash(data: Bytes): Promise<Bytes> {
  try {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', data))
  } catch (error) {
    if (!unsupported(error)) throw error
    return new Uint8Array(sha256(data))
  }
}

async function expand(ikm: Bytes, label: string, extra: Bytes = new Uint8Array(), salt: Bytes = new Uint8Array()): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({
    name: 'HKDF', hash: 'SHA-256', salt, info: concat(utf8.encode(context + label + '\0'), extra),
  }, key, 256))
}

export function parsePairingCode(input: string): string {
  const code = input.replace(/[\t\n\f\r -]/g, '')
  if (!/^[0-9A-HJKMNP-TV-Z]{16}$/i.test(code)) throw new UiError('status.pairingCodeError')
  return code.toUpperCase()
}

export function pairPsk(input: string): Promise<Bytes> {
  return expand(utf8.encode(parsePairingCode(input)), 'pair psk')
}

export async function roomFor(psk: Bytes, pairing: boolean): Promise<string> {
  return encode(await expand(psk, pairing ? 'pair room' : 'private room'))
}

export function did(key: Bytes): string {
  let value = 0n
  for (const b of [0xed, 1, ...key]) value = (value << 8n) | BigInt(b)
  let encoded = ''
  while (value) {
    encoded = alphabet[Number(value % 58n)] + encoded
    value /= 58n
  }
  return 'did:key:z' + encoded
}

export async function fingerprint(key: Bytes): Promise<string> {
  return Array.from(await hash(key), (b) => b.toString(16).padStart(2, '0')).join('')
}

export function transcript(room: string, clientId: string, serverId: string, client: Bytes, server: Bytes,
  kem?: { key: Bytes; ciphertext: Bytes }): Promise<Bytes> {
  if (![room, clientId, serverId].every(validId) || clientId === serverId || client.length !== 32 || server.length !== 32) {
    throw new Error('Invalid channel identifiers')
  }
  if (kem && (kem.key.length !== kemKeyLength || kem.ciphertext.length !== kemCiphertextLength)) {
    throw new Error('Invalid ML-KEM field')
  }
  const fields = [...(kem ? [hybrid] : []), room, clientId, serverId].map((value) => concat(Uint8Array.of(0, value.length), utf8.encode(value)))
  const label = kem ? 'transcript/hybrid\0' : 'transcript\0'
  return hash(concat(utf8.encode(context + label), ...fields, client, server, ...(kem ? [kem.key, kem.ciphertext] : [])))
}

export async function ephemeral(): Promise<{ publicKey: Bytes; agree: (remote: Bytes) => Promise<Bytes> }> {
  try {
    const keys = await crypto.subtle.generateKey('X25519', false, ['deriveBits']) as CryptoKeyPair
    return {
      publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey)),
      async agree(remote) {
        const publicKey = await crypto.subtle.importKey('raw', remote, 'X25519', false, [])
        return new Uint8Array(await crypto.subtle.deriveBits({ name: 'X25519', public: publicKey }, keys.privateKey, 256))
      },
    }
  } catch (error) {
    if (!unsupported(error)) throw error
    const secret = crypto.getRandomValues(new Uint8Array(32))
    return {
      publicKey: new Uint8Array(x25519.getPublicKey(secret)),
      async agree(remote) {
        try { return new Uint8Array(x25519.getSharedSecret(secret, remote)) } finally { secret.fill(0) }
      },
    }
  }
}

export function parseWire(data: Uint8Array): Wire {
  if (data.length > maxWire) throw new Error('Wire size exceeded')
  const wire = object(unbinary(data))
  if (wire.v !== version) throw new Error('Unsupported Livetail protocol version')
  switch (wire.t) {
    case 'hello': return { t: wire.t, key: string(wire.key), ...kemField(wire.kem, 'key') }
    case 'response': return { t: wire.t, key: string(wire.key), ...kemField(wire.kem, 'ciphertext'), frame: frame(wire.frame) }
    case 'finish':
    case 'sealed': return { t: wire.t, frame: frame(wire.frame) }
    default: throw new Error('Unknown message')
  }
}

function kemField<T extends 'key' | 'ciphertext'>(value: unknown, field: T) {
  if (value === undefined) return
  const data = object(value)
  return { kem: { suite: string(data.suite), [field]: string(data[field]) } as { suite: string } & Record<T, string> }
}

function frame(value: unknown): Frame {
  const data = object(value)
  return { seq: integer(data.seq), ciphertext: string(data.ciphertext) }
}

export function wireBytes(wire: Wire): Bytes {
  const data = binary({ v: version, ...wire })
  if (data.length > maxWire) throw new Error('Wire size exceeded')
  return data
}

const peerRole = (role: Role): Role => role === 'client' ? 'server' : 'client'
const aesKey = (bytes: Bytes, action: 'encrypt' | 'decrypt') => crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [action])

export class Channel {
  #tx = 0
  #rx = 0

  private readonly role: Role
  private readonly hash: Bytes
  private readonly sendKey: CryptoKey
  private readonly receiveKey: CryptoKey
  private readonly proofKey: CryptoKey
  readonly pairSecret: Bytes
  readonly sas: string
  readonly suite?: string

  private constructor(
    role: Role, hash: Bytes, sendKey: CryptoKey, receiveKey: CryptoKey,
    proofKey: CryptoKey, pairSecret: Bytes, sas: string, suite?: string,
  ) {
    this.role = role
    this.hash = hash
    this.sendKey = sendKey
    this.receiveKey = receiveKey
    this.proofKey = proofKey
    this.pairSecret = pairSecret
    this.sas = sas
    this.suite = suite
  }

  /** `kem` is the ML-KEM shared secret. Without it the channel uses X25519 only. */
  static async derive(dh: Bytes, psk: Bytes, hash: Bytes, role: Role, kem?: Bytes): Promise<Channel> {
    if (!dh.some(Boolean)) throw new Error('Invalid X25519 agreement')
    if (kem && kem.length !== 32) throw new Error('Invalid ML-KEM shared secret')
    const ikm = kem ? concat(kem, dh) : dh
    const master = await expand(ikm, kem ? 'hybrid session' : 'session', hash, psk)
    if (kem) ikm.fill(0)
    const key = (label: string) => expand(master, label, hash)
    const [send, receive, mac, secret, sas] = await Promise.all([
      key(role).then((bytes) => aesKey(bytes, 'encrypt')),
      key(peerRole(role)).then((bytes) => aesKey(bytes, 'decrypt')),
      key('proof').then((bytes) => crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])),
      key('pair secret'), key('sas'),
    ])
    master.fill(0)
    const check = (new DataView(sas.buffer).getUint32(0) % 1_000_000).toString().padStart(6, '0')
    return new Channel(role, hash, send, receive, mac, secret, check, kem && hybrid)
  }

  private binding(role: Role, key: Bytes): Promise<Bytes> {
    return hash(concat(utf8.encode(context + 'binding\0' + role + '\0'), this.hash, key))
  }

  async proof(signer: Signer): Promise<Proof> {
    const binding = await this.binding(this.role, signer.publicKey)
    const sig = await signer.sign(binding)
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', this.proofKey, concat(binding, sig)))
    const delegation = await signer.delegation?.()
    return { key: encode(signer.publicKey), sig: encode(sig), mac: encode(mac), suites: [hybrid], ...(delegation && { delegation }) }
  }

  async verify(value: unknown): Promise<Bytes> {
    const proof = object(value)
    const key = decode(proof.key, 32)
    const sig = decode(proof.sig, 64)
    const binding = await this.binding(peerRole(this.role), key)
    if (!await crypto.subtle.verify('HMAC', this.proofKey, decode(proof.mac, 32), concat(binding, sig))) {
      throw new Error('Invalid proof MAC')
    }
    // The peer's proof frame is authenticated, so an intermediary cannot remove its suites.
    if (proof.suites !== undefined && !Array.isArray(proof.suites)) throw new Error('Invalid proof suites')
    if (!this.suite && proof.suites?.includes(hybrid)) throw new Error('Key exchange downgrade')
    // Apply strict point checks before verification to match the Rust endpoint.
    if (ed25519.Point.fromBytes(key).isSmallOrder() || ed25519.Point.fromBytes(sig.subarray(0, 32)).isSmallOrder()) {
      throw new Error('Invalid Ed25519 point')
    }
    let valid: boolean
    try {
      const publicKey = await crypto.subtle.importKey('raw', key, 'Ed25519', false, ['verify'])
      valid = await crypto.subtle.verify('Ed25519', publicKey, sig, binding)
    } catch (error) {
      if (!unsupported(error)) throw error
      valid = ed25519.verify(sig, binding, key, { zip215: false })
    }
    if (!valid) throw new Error('Invalid Ed25519 signature')
    return key
  }

  private params(role: Role, seq: number): AesGcmParams {
    const iv = new Uint8Array(12)
    new DataView(iv.buffer).setUint32(8, seq)
    const aad = concat(this.hash, Uint8Array.of(version, Number(role === 'server')), iv.subarray(8))
    return { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }
  }

  async seal(value: unknown): Promise<Frame> {
    const plaintext = binary(value)
    if (plaintext.length > maxPlaintext || this.#tx >= 0xffffffff) throw new Error('Send limit exceeded')
    const seq = this.#tx++
    const ciphertext = await crypto.subtle.encrypt(this.params(this.role, seq), this.sendKey, plaintext)
    return { seq, ciphertext: encode(new Uint8Array(ciphertext)) }
  }

  async open(frame: Frame): Promise<unknown> {
    if (frame.seq !== this.#rx || this.#rx >= 0xffffffff) throw new Error('Unexpected frame counter')
    const ciphertext = decode(frame.ciphertext)
    if (ciphertext.length < 16 || ciphertext.length > maxPlaintext + 16) throw new Error('Invalid ciphertext length')
    const plaintext = await crypto.subtle.decrypt(this.params(peerRole(this.role), frame.seq), this.receiveKey, ciphertext)
    const record = unbinary(new Uint8Array(plaintext))
    this.#rx++
    return record
  }
}

export class ClientHello {
  readonly wire: Extract<Wire, { t: 'hello' }>
  private readonly key: Bytes
  private readonly agree: (remote: Bytes) => Promise<Bytes>
  private readonly kem: { publicKey: Bytes; secretKey: Bytes }

  private constructor(key: Bytes, agree: (remote: Bytes) => Promise<Bytes>, kem: { publicKey: Bytes; secretKey: Bytes }) {
    this.key = key
    this.agree = agree
    this.kem = kem
    this.wire = { t: 'hello', key: encode(key), kem: { suite: hybrid, key: encode(kem.publicKey) } }
  }

  static async create(): Promise<ClientHello> {
    const { publicKey, agree } = await ephemeral()
    return new ClientHello(publicKey, agree, ml_kem768.keygen())
  }

  /** Verifies the host's response. `required` is the suite saved with the pair. A hello can finish once. */
  async finish(room: string, self: string, remote: string, psk: Bytes, response: Extract<Wire, {t: 'response'}>, signer: Signer,
    expected?: string, required?: string) {
    const { publicKey, secretKey } = this.kem
    let kem: Bytes | undefined
    let fields: { key: Bytes; ciphertext: Bytes } | undefined
    try {
      if (required !== undefined && response.kem?.suite !== required) throw new Error('Key exchange downgrade')
      if (response.kem) {
        if (response.kem.suite !== hybrid) throw new Error('Unsupported key exchange suite')
        fields = { key: publicKey, ciphertext: decode(response.kem.ciphertext, kemCiphertextLength) }
        kem = ml_kem768.decapsulate(fields.ciphertext, secretKey)
      }
    } finally {
      secretKey.fill(0)
    }
    const server = decode(response.key, 32)
    const dh = await this.agree(server)
    const channel = await Channel.derive(dh, psk, await transcript(room, self, remote, this.key, server, fields), 'client', kem)
    dh.fill(0)
    kem?.fill(0)
    const remoteKey = await channel.verify(await channel.open(response.frame))
    const remoteDid = did(remoteKey)
    if (expected !== undefined && remoteDid !== expected) throw new Error('Host DID changed')
    const proof = await channel.proof(signer)
    return { channel, remoteDid, remoteKey, finish: await channel.seal(proof) }
  }
}
