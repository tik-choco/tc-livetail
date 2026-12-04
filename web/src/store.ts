import { ed25519 } from '@noble/curves/ed25519.js'
import { type Bytes, type Signer, did, unsupported } from './protocol'

type Leaf = { publicKey: Bytes; privateKey: CryptoKey } |
  { publicKey: Bytes; wrappingKey: CryptoKey; iv: Bytes; sealed: ArrayBuffer }

export interface Pair {
  did: string
  secret: string
  expires: number
  relays: string[]
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('livetail-v1', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('identity')
      request.result.createObjectStore('pairs', { keyPath: 'did' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Close other Livetail tabs to open local storage'))
  })
}

async function query<T>(store: string, mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode)
      const request = action(tx.objectStore(store))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error ?? new Error('Local storage transaction aborted'))
    })
  } finally {
    db.close()
  }
}

async function generate(): Promise<Leaf> {
  try {
    const keys = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']) as CryptoKeyPair
    const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))
    return { privateKey: keys.privateKey, publicKey }
  } catch (error) {
    if (!unsupported(error)) throw error
    // Without native Ed25519, protect the signing seed at rest with a non-extractable AES key.
    const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const seed = crypto.getRandomValues(new Uint8Array(32))
    try {
      const publicKey = new Uint8Array(ed25519.getPublicKey(seed))
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: publicKey }, wrappingKey, seed)
      return { publicKey, wrappingKey, iv, sealed }
    } finally {
      seed.fill(0)
    }
  }
}

export async function identity(): Promise<Signer> {
  if (!crypto.subtle) throw new Error('Live connections require a secure browser context')
  const saved = await query<Leaf | undefined>('identity', 'readonly', (store) => store.get('leaf'))
  let leaf = saved
  if (!leaf) {
    const candidate = await generate()
    const db = await database()
    try {
      leaf = await new Promise<Leaf>((resolve, reject) => {
        const tx = db.transaction('identity', 'readwrite')
        const store = tx.objectStore('identity')
        const request = store.get('leaf')
        let selected: Leaf
        request.onsuccess = () => {
          selected = (request.result as Leaf | undefined) ?? candidate
          if (!request.result) store.add(selected, 'leaf')
        }
        tx.oncomplete = () => resolve(selected)
        tx.onabort = () => reject(tx.error ?? new Error('Identity could not be saved'))
      })
    } finally {
      db.close()
    }
  }
  const { publicKey } = leaf
  if (publicKey.length !== 32) throw new Error('Invalid stored identity')
  if ('privateKey' in leaf) {
    const { privateKey } = leaf
    if (privateKey.extractable || privateKey.type !== 'private' || privateKey.algorithm.name !== 'Ed25519') throw new Error('Invalid stored identity')
    return { publicKey, sign: async (input) => new Uint8Array(await crypto.subtle.sign('Ed25519', privateKey, input)) }
  }
  const { wrappingKey, iv, sealed } = leaf
  if (wrappingKey.extractable || wrappingKey.algorithm.name !== 'AES-GCM') throw new Error('Invalid stored identity')
  return {
    publicKey,
    async sign(input) {
      const seed = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: publicKey }, wrappingKey, sealed))
      try {
        if (did(new Uint8Array(ed25519.getPublicKey(seed))) !== did(publicKey)) throw new Error('Stored identity mismatch')
        return new Uint8Array(ed25519.sign(input, seed))
      } finally {
        seed.fill(0)
      }
    },
  }
}

export const listPairs = () => query<Pair[]>('pairs', 'readonly', (store) => store.getAll())
export const savePair = (pair: Pair) => query('pairs', 'readwrite', (store) => store.put(pair))
export const removePair = (did: string) => query('pairs', 'readwrite', (store) => store.delete(did))
