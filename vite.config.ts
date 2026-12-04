import preact from '@preact/preset-vite'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => ({
  base: process.env.VITE_BASE_PATH || loadEnv(mode, process.cwd()).VITE_BASE_PATH || '/tc-livetail/',
  plugins: [preact()],
  optimizeDeps: { exclude: ['@tik-choco/mistlib', '@tik-choco/mistlib-web'] },
}))
