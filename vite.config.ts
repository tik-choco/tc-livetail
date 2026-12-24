import preact from '@preact/preset-vite'
import { defineConfig, loadEnv } from 'vite'
import { contentSecurityPolicy } from './vite-csp.ts'

export default defineConfig(({ mode }) => ({
  base: process.env.VITE_BASE_PATH || loadEnv(mode, process.cwd()).VITE_BASE_PATH || '/tc-livetail/',
  plugins: [preact(), contentSecurityPolicy()],
  optimizeDeps: { exclude: ['@tik-choco/mistlib', '@tik-choco/mistlib-web'] },
}))
