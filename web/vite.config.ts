import { defineConfig } from 'vite'

export default defineConfig({
  base: '/tc-livetail/',
  optimizeDeps: { exclude: ['@tik-choco/mistlib', '@tik-choco/mistlib-web'] },
})
