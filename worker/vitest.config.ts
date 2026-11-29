import { defineConfig } from 'vitest/config';
import { readFileSync } from 'node:fs';

// Mirror wrangler's Text rule: `import x from './page.html'` → string.
export default defineConfig({
  plugins: [
    {
      name: 'html-as-text',
      enforce: 'pre',
      load(id) {
        if (id.endsWith('.html')) return `export default ${JSON.stringify(readFileSync(id, 'utf8'))};`;
      },
    },
  ],
});
