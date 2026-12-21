import { useEffect, useState } from 'preact/hooks'

export type Theme = 'light' | 'dark'
const THEME_KEY = 'tc-livetail:workbench-theme'

function initialTheme(): Theme {
  const preferred = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  try {
    const saved = localStorage.getItem(THEME_KEY)
    return saved === 'dark' || saved === 'light' ? saved : preferred
  } catch {
    return preferred
  }
}

export function useTheme() {
  const [theme, setTheme] = useState(initialTheme)
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem(THEME_KEY, theme)
    } catch {
      // Keep the in-memory theme.
    }
  }, [theme])
  return { theme, setTheme }
}
