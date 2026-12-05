import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
// base: './' keeps asset paths relative so the built dist/ works from any OBS bucket path.
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
})
