import { useFormats } from '../lib/i18n'

export function Bars({ values, names, height, max = Math.max(1, ...values) }: {
  values: number[]
  names: string[]
  height: string
  max?: number
}) {
  const { number } = useFormats()
  const titles = values.map((value, index) => `${names[index]} · ${number.format(value)}`)
  return <div class="bars" style={{ height }} role="img" aria-label={titles.join(' · ')}>
    {values.map((value, index) =>
      <span key={index} style={{ '--bar-scale': value / max }} title={titles[index]} />)}
  </div>
}
