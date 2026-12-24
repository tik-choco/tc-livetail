import type { Plugin } from 'vite'

const policy = [
  // mistlib compiles WebAssembly.
  "script-src 'self' 'wasm-unsafe-eval'",
  "object-src 'none'",
  "base-uri 'none'",
  // mistlib hashes storage blocks in a blob worker.
  'worker-src blob:',
].join('; ')

// GitHub Pages cannot send headers. The dev server needs inline scripts, so only builds get the policy.
export function contentSecurityPolicy(): Plugin {
  return {
    name: 'tc-livetail:csp',
    apply: 'build',
    transformIndexHtml: () => [{
      tag: 'meta',
      attrs: { 'http-equiv': 'Content-Security-Policy', content: policy },
      injectTo: 'head-prepend',
    }],
  }
}
