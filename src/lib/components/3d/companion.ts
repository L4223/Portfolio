import { writable } from 'svelte/store';

/** is the companion on the page right now? The chat opens next to him. */
export const companionVisible = writable(false);

/** shared between the home page (exit walk) and the companion figure */
export const COMPANION_STORAGE_KEY = 'avatar-companion-hidden';
export const COMPANION_QUERY = '(min-width: 1280px) and (hover: hover) and (pointer: fine)';

/** will the small companion figure show up on the other pages? */
export const companionWillShow = () => {
	if (typeof window === 'undefined' || !window.matchMedia(COMPANION_QUERY).matches) return false;
	try {
		return localStorage.getItem(COMPANION_STORAGE_KEY) !== '1';
	} catch {
		return true;
	}
};
