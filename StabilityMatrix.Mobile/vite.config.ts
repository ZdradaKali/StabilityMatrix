import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Built files are embedded into Stability Matrix and served by the remote API at "/".
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: '../StabilityMatrix.Avalonia/RemoteApi/wwwroot', emptyOutDir: true },
})
