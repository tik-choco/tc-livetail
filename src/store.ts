import { ed25519 } from '@noble/curves/ed25519.js'
import {
  didKeyFromEd25519PublicKey, didSignerFromCryptoKey, didSignerFromIdentity, ed25519PublicKeyFromDidKey,
  ensureSharedDidIdentity, getStoredDidIdentity, loadDelegationFor, parseStoredDidIdentity, signStringWithDidIdentity,
  verifyStringWithDid, type DidSigner, type PublicDidIdentity,
} from '@tik-choco/mistseed/identity'
import { UiError } from './lib/i18n/errors'
import { type Bytes, type Signer } from './protocol'
import type { ShareAccess } from './share-protocol'

type Leaf = { publicKey: Bytes; privateKey: CryptoKey } |
  { publicKey: Bytes; wrappingKey: CryptoKey; iv: Bytes; sealed: ArrayBuffer }

export interface Pair {
  did: string
  leaf?: string
  secret: string
  expires: number
  /** The key exchange suite this pair has used. Responses without it are refused. */
  suite?: string
}

const databaseName = 'tc-livetail'
const legacyDatabaseName = 'livetail-v1'
// mistseed's key store for this origin (its docs/identity-key-store.md).
const keyStoreName = 'tc-shared-did-keys'
const migrationKey = 'migrated-v1'

function openDatabase(name: string): Promise<IDBDatabase | undefined> {
  return new Promise((resolve, reject) => {
    const own = name === databaseName
    const request = own ? indexedDB.open(name, 1) : indexedDB.open(name)
    let absent = false
    let blocked = false
    request.onupgradeneeded = () => {
      if (!own) {
        // Reading an absent database must not create it.
        absent = true
        request.transaction?.abort()
      } else {
        request.result.createObjectStore('identity')
        request.result.createObjectStore('pairs', { keyPath: 'did' })
      }
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => db.close()
      if (blocked) db.close()
      else resolve(db)
    }
    request.onerror = () => {
      if (absent) resolve(undefined)
      else reject(new UiError('status.storageFailed', { cause: request.error }))
    }
    request.onblocked = () => {
      blocked = true
      reject(new UiError('status.storageBlocked'))
    }
  })
}

function transaction<T>(db: IDBDatabase, stores: string | string[], mode: IDBTransactionMode, action: (tx: IDBTransaction) => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode)
    tx.onabort = () => reject(new UiError('status.storageFailed', { cause: tx.error }))
    const result = action(tx)
    tx.oncomplete = () => resolve(result)
  })
}

async function migrateDatabase(db: IDBDatabase) {
  const marker = await transaction(db, 'identity', 'readonly', (tx) => tx.objectStore('identity').get(migrationKey))
  if (marker.result) return

  const legacy = await openDatabase(legacyDatabaseName)
  const saved = legacy && await (async () => {
    try {
      return await transaction(legacy, ['identity', 'pairs'], 'readonly', (tx) => ({
        leaf: tx.objectStore('identity').get('leaf'),
        pairs: tx.objectStore('pairs').getAll(),
      }))
    } finally {
      legacy.close()
    }
  })()

  await transaction(db, ['identity', 'pairs'], 'readwrite', (tx) => {
    const keys = tx.objectStore('identity')
    const pairs = tx.objectStore('pairs')
    const checked = keys.get(migrationKey)
    checked.onsuccess = () => {
      if (checked.result) return
      if (saved?.leaf.result) keys.put(saved.leaf.result, 'leaf')
      for (const { did, leaf, secret, expires } of (saved?.pairs.result ?? []) as Pair[]) {
        const pair: Pair = { did, secret, expires }
        if (leaf !== undefined) pair.leaf = leaf
        pairs.put(pair)
      }
      keys.put(true, migrationKey)
    }
  })

  // The copy is committed before the old pair secrets are removed.
  if (legacy) indexedDB.deleteDatabase(legacyDatabaseName)
}

let migration: Promise<void> | undefined

async function query<T>(store: string, mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase(databaseName)
  if (!db) throw new UiError('status.storageFailed')
  try {
    migration ??= migrateDatabase(db).catch((error: unknown) => {
      migration = undefined
      throw error
    })
    await migration
    const request = await transaction(db, store, mode, (tx) => action(tx.objectStore(store)))
    return request.result
  } finally {
    db.close()
  }
}

const app = 'tc-livetail'
const identityKey = 'tc-livetail:did-identity-v1'
const legacyIdentityKey = 'tc-livetail-did-identity-v1'
const publicIdentityKey = 'tc-livetail-did-public-v1'
const identityStorage = {
  getItem(key: string) {
    if (key !== legacyIdentityKey) return localStorage.getItem(key)
    const value = localStorage.getItem(identityKey)
    return parseStoredDidIdentity(value) ? value : localStorage.getItem(legacyIdentityKey)
  },
  setItem(key: string, value: string) {
    if (key === legacyIdentityKey) {
      localStorage.setItem(identityKey, value)
      localStorage.removeItem(legacyIdentityKey)
    } else {
      localStorage.setItem(key, value)
    }
  },
}

function proofSigner(signer: DidSigner, publicKey: Bytes): Signer & { did: string } {
  return {
    did: signer.did,
    publicKey,
    sign: async (input) => new Uint8Array(await signer.sign(input)),
    delegation: () => loadDelegationFor(signer.did),
  }
}

interface KeyRecord { v: 1; identity: PublicDidIdentity; privateKey: CryptoKey }

/** The key that replaced `did` for this origin, or the key of `did` itself with `required`. A failed read throws. */
async function storedKey(did: string, required: boolean): Promise<KeyRecord | undefined> {
  const db = globalThis.indexedDB && await openDatabase(keyStoreName)
  try {
    let current = did
    const seen = new Set<string>()
    while (db && !seen.has(current)) {
      seen.add(current)
      const next = await transaction(db, 'bindings', 'readonly', (tx) => tx.objectStore('bindings').get('replaced:' + current))
      if (typeof next.result !== 'string') break
      current = next.result
    }
    if (current === did && !required) return
    const saved = db && await transaction(db, 'keys', 'readonly', (tx) => tx.objectStore('keys').get(current))
    const record = saved?.result as KeyRecord | undefined
    if (record?.v !== 1 || record.identity.did !== current || record.privateKey.extractable) throw new UiError('status.identityFailed')
    const probe = 'tc-livetail-key-check-v1\n' + current
    const signature = await signStringWithDidIdentity(didSignerFromCryptoKey(current, record.privateKey), probe)
    if (!await verifyStringWithDid(current, probe, signature)) throw new UiError('status.identityFailed')
    return record
  } finally {
    db?.close()
  }
}

/** Drops the plaintext copies of a replaced key once the key store is known to hold that key. */
async function removeReplacedCopies(did: string) {
  const db = await openDatabase(keyStoreName)
  if (!db) return
  try {
    const kept = await transaction(db, 'keys', 'readonly', (tx) => tx.objectStore('keys').count(did))
    if (!kept.result) return
    for (const key of [identityKey, legacyIdentityKey]) {
      if (parseStoredDidIdentity(localStorage.getItem(key))?.did === did) localStorage.removeItem(key)
    }
  } finally {
    db.close()
  }
}

function signerFor(did: string, signer: DidSigner) {
  const publicKey = ed25519PublicKeyFromDidKey(did)
  if (!publicKey) throw new UiError('status.identityFailed')
  return proofSigner(signer, new Uint8Array(publicKey))
}

let sharedSigner: Promise<Signer & { did: string }> | undefined

async function sharedIdentity() {
  const load = async () => {
    const storage = { app, storage: identityStorage }
    const adopt = (record: KeyRecord) => {
      const value = JSON.stringify(record.identity)
      localStorage.setItem(publicIdentityKey, value)
      if (localStorage.getItem(publicIdentityKey) !== value) throw new UiError('status.storageFailed')
      return signerFor(record.identity.did, didSignerFromCryptoKey(record.identity.did, record.privateKey))
    }
    const mirror = localStorage.getItem(identityKey) ?? localStorage.getItem(legacyIdentityKey)
    // Set once this app has followed a replacement. From then on its key is only in the key store.
    const followed = localStorage.getItem(publicIdentityKey)
    if (followed) {
      const { did } = JSON.parse(followed) as PublicDidIdentity
      const signer = adopt((await storedKey(did, true))!)
      const old = parseStoredDidIdentity(mirror)?.did
      if (old && old !== signer.did) await removeReplacedCopies(old)
      return signer
    }
    // An unreadable record may still hold the only copy of a key, so do not write a new one over it.
    if (mirror && !parseStoredDidIdentity(mirror)) throw new UiError('status.identityFailed')
    const identity = await ensureSharedDidIdentity(storage)
    if (getStoredDidIdentity(storage)?.did !== identity.did) throw new UiError('status.storageFailed')
    const replacement = await storedKey(identity.did, false)
    if (replacement) {
      const signer = adopt(replacement)
      await removeReplacedCopies(identity.did)
      return signer
    }
    return signerFor(identity.did, await didSignerFromIdentity(identity))
  }
  // Serialize first-time identity creation across tabs where Web Locks is available.
  return navigator.locks ? navigator.locks.request(app + '-identity', load) : load()
}

async function legacyIdentity() {
  const leaf = await query<Leaf | undefined>('identity', 'readonly', (store) => store.get('leaf'))
  if (!leaf || leaf.publicKey.length !== 32) throw new UiError('status.pairAgain')
  const { publicKey } = leaf
  const did = didKeyFromEd25519PublicKey(publicKey)
  if ('privateKey' in leaf) {
    const { privateKey } = leaf
    if (privateKey.extractable || privateKey.type !== 'private' || privateKey.algorithm.name !== 'Ed25519') {
      throw new UiError('status.pairAgain')
    }
    return proofSigner(didSignerFromCryptoKey(did, privateKey), publicKey)
  }
  // Pairs from browsers without native Ed25519 may have an AES-wrapped seed.
  const { wrappingKey, iv, sealed } = leaf
  if (wrappingKey.extractable || wrappingKey.algorithm.name !== 'AES-GCM') throw new UiError('status.pairAgain')
  return proofSigner({
    did,
    async sign(input) {
      const seed = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: publicKey }, wrappingKey, sealed))
      try {
        if (didKeyFromEd25519PublicKey(ed25519.getPublicKey(seed)) !== did) throw new UiError('status.pairAgain')
        return ed25519.sign(input, seed)
      } finally {
        seed.fill(0)
      }
    },
  }, publicKey)
}

export async function identity(pair?: Pair): Promise<Signer & { did: string }> {
  if (!globalThis.crypto?.subtle) throw new UiError('status.secureContext')
  if (pair && !pair.leaf) return legacyIdentity()
  sharedSigner ??= sharedIdentity().catch((error: unknown) => {
    sharedSigner = undefined
    if (error instanceof UiError) throw error
    throw new UiError('status.identityFailed', { cause: error })
  })
  const signer = await sharedSigner
  if (pair && pair.leaf !== signer.did) throw new UiError('status.pairAgain')
  return signer
}

export const listPairs = () => query<Pair[]>('pairs', 'readonly', (store) => store.getAll())
export const savePair = (pair: Pair) => query('pairs', 'readwrite', (store) => store.put(pair))

/** Records the suite of an authenticated connection, unless the pair was removed or replaced meanwhile. */
export async function pinSuite({ did, secret }: Pair, suite: string) {
  const db = await openDatabase(databaseName)
  if (!db) throw new UiError('status.storageFailed')
  try {
    await transaction(db, 'pairs', 'readwrite', (tx) => {
      const store = tx.objectStore('pairs')
      const saved = store.get(did)
      saved.onsuccess = () => {
        const pair = saved.result as Pair | undefined
        if (pair?.secret === secret && pair.suite === undefined) store.put({ ...pair, suite })
      }
    })
  } finally {
    db.close()
  }
}

export const removePair = (did: string) => query('pairs', 'readwrite', (store) => store.delete(did))

const shareKey = (room: string) => 'share:' + room
export const loadShare = (room: string) => query<ShareAccess | undefined>('identity', 'readonly', (store) => store.get(shareKey(room)))
export const saveShare = (access: ShareAccess) => query('identity', 'readwrite', (store) => store.put(access, shareKey(access.room)))
export const removeShare = (room: string) => query('identity', 'readwrite', (store) => store.delete(shareKey(room)))
