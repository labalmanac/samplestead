import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const here = path.dirname(fileURLToPath(import.meta.url));

// The MCP view app must be one self-contained HTML file: hosts load it into a sandboxed frame.
export default defineConfig({
  root: path.resolve(here, 'mcp-app'),
  plugins: [react(), viteSingleFile()],
  build: { outDir: path.resolve(here, '../dist/mcp-app'), emptyOutDir: true, chunkSizeWarningLimit: 4000 },
});
