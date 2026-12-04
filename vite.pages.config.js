// Build for GitHub Pages: the game and the 3D exploration page.
import { defineConfig } from 'vite';

export default defineConfig({
  build: { rollupOptions: { input: ['index.html', 'explore.html'] } },
});
