// Build for GitHub Pages: the game and the 3D exploration page.
// "npm run pack" keeps the default build, which must produce one script file.
import { defineConfig } from 'vite';

export default defineConfig({
  build: { rollupOptions: { input: ['index.html', 'explore.html'] } },
});
