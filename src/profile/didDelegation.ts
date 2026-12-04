import { normalizePairingCode, pairWithMistl as pair } from '@tik-choco/mistseed/identity'
import { APP, ensureMistNode } from '../lib/mistNode'
import { UiError } from '../lib/i18n/errors'

export {
  clearDelegation, formatPairingCode, loadDelegation, loadDelegationFor, normalizePairingCode,
  pairingError, subscribeDelegation, type DelegationV1,
} from '@tik-choco/mistseed/identity'

export async function pairWithMistl(code: string, leaf: string) {
  const normalized = normalizePairingCode(code)
  if (!normalized) throw new UiError('mistl.code')
  await ensureMistNode()
  return pair({ code: normalized, leaf, app: APP })
}
