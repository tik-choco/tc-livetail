import { useT } from '../lib/i18n'
import { modelLabel } from './data'
import { modelTitle } from './presentation'

export function ModelName({ model }: { model: string }) {
  return <span class="wb-model" title={modelTitle(model, useT())}>{modelLabel(model)}</span>
}
