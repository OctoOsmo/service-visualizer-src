import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The model comes from the main viewer's server (npm start in the parent folder), which builds it from models/*.c4.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/models': 'http://127.0.0.1:8080' } },
});
