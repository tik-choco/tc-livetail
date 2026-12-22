import { useEffect, useState } from 'preact/hooks'

export const themeModes = ['auto', 'dark', 'light'] as const
export type ThemeMode = typeof themeModes[number]
export type Theme = Exclude<ThemeMode, 'auto'>
const THEME_KEY = 'tc-livetail:workbench-theme'

function initialMode(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    if (saved === 'dark' || saved === 'light') return saved
  } catch { /* Storage may be unavailable. */ }
  return 'auto'
}

export function useTheme() {
  const [mode, setMode] = useState(initialMode)
  const [media] = useState(() => matchMedia('(prefers-color-scheme: dark)'))
  const [dark, setDark] = useState(media.matches)
  const theme: Theme = mode === 'auto' ? dark ? 'dark' : 'light' : mode
  useEffect(() => {
    const update = () => setDark(media.matches)
    media.addEventListener('change', update)
    update()
    return () => media.removeEventListener('change', update)
  }, [media])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])
  useEffect(() => {
    try {
      localStorage.setItem(THEME_KEY, mode)
    } catch {
      // Keep the in-memory theme.
    }
  }, [mode])
  const cycle = () => setMode((value) => themeModes[(themeModes.indexOf(value) + 1) % themeModes.length])
  return { theme, mode, setMode, cycle }
}
