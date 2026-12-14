import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

// The model comes from the main viewer's server (npm start in the parent folder), which builds it from models/*.c4.
// Two pages: the service map (index.html) and the Flow Trace tab of the IntelliJ plugin (trace.html).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/models': 'http://127.0.0.1:8080' } },
  build: { rollupOptions: { input: { main: resolve(import.meta.dirname, 'index.html'), trace: resolve(import.meta.dirname, 'trace.html') } } },
});
