import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import UnoCSS from 'unocss/vite';

export default defineConfig({
	plugins: [sveltekit(), UnoCSS()],
	// the chat's server code: `npm run dev:chat` next to `npm run dev`
	server: { proxy: { '/api': 'http://localhost:8788' } }
});
