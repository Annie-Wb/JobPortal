// @ts-check
import node from '@astrojs/node';
import { defineConfig } from 'astro/config';

// https://astro.build/config
export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  // CSRF protection for on-demand pages; JSON APIs also check Origin explicitly.
  security: {
    checkOrigin: true,
    csp: {
      directives: [
        "default-src 'self'",
        "base-uri 'self'",
        "form-action 'self'",
        "object-src 'none'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "font-src 'self'",
        "manifest-src 'self'",
        "worker-src 'self'",
      ],
    },
  },
  // node:sqlite is a built-in runtime module and must not be bundled.
  vite: {
    ssr: {
      external: ['node:sqlite'],
    },
  },
});
