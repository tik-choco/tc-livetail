import { useT } from '../lib/i18n'
import { modelLabel, modelTitle } from './data'

export function ModelName({ model }: { model: string }) {
  return <span class="wb-model" title={modelTitle(model, useT())}>{modelLabel(model)}</span>
}
