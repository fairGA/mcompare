import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: '/mcompare/',
  plugins: [tailwindcss(), svelte()],
  optimizeDeps: {
    include: ['leaflet', 'shpjs'],
  },
});
