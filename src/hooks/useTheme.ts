import { useEffect, useState } from 'preact/hooks'

export type Theme = 'light' | 'dark'
const THEME_KEY = 'tc-livetail:theme'

function initialTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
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
