import { themeModes, type ThemeMode } from '../hooks/useTheme'
import { LOCALES, LOCALE_LABELS, LOCALE_TAGS, useLocale, useT, type Locale } from '../lib/i18n'
import { Dialog } from './Dialog'
import { MistlPairing } from './MistlPairing'

export function SettingsPanel({ open, close, theme, setTheme }: {
  open: boolean
  close: () => void
  theme: ThemeMode
  setTheme: (theme: ThemeMode) => void
}) {
  const t = useT()
  const { locale, setLocale } = useLocale()
  return <Dialog id="settings-dialog" open={open} close={close} title={t('settings.title')}>
    <div class="preferences">
      <label for="language">{t('settings.language')}</label>
      <select id="language" value={locale} onChange={(event) => setLocale(event.currentTarget.value as Locale)}>
        {LOCALES.map((option) => <option key={option} value={option} lang={LOCALE_TAGS[option]}>{LOCALE_LABELS[option]}</option>)}
      </select>
      <label for="theme">{t('settings.theme')}</label>
      <select id="theme" value={theme} onChange={(event) => setTheme(event.currentTarget.value as ThemeMode)}>
        {themeModes.map((mode) => <option key={mode} value={mode}>{t(`settings.${mode}`)}</option>)}
      </select>
    </div>
    <MistlPairing active={open} />
  </Dialog>
}
