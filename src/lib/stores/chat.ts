import { get, writable } from 'svelte/store';
import { language } from './language';

export type ChatMessage = { role: 'user' | 'assistant'; content: string; failed?: boolean };

export const chatOpen = writable(false);
export const chatMessages = writable<ChatMessage[]>([]);
/** what the 3D figure acts out: pondering until the answer starts, then talking */
export const chatMood = writable<'idle' | 'thinking' | 'talking'>('idle');

/** the copy of the site on Render is static and asks the server on Cloudflare */
const API = 'https://portfolio.laskno2.workers.dev/api/chat';
const endpoint = () =>
	location.hostname.endsWith('.workers.dev') || location.hostname === 'localhost' ? '/api/chat' : API;

let request: AbortController | undefined;

/** text of one line of the event stream (reasoning is skipped) */
const textOf = (line: string): string => {
	if (!line.startsWith('data:') || line.includes('[DONE]')) return '';
	try {
		return JSON.parse(line.slice(5)).choices?.[0]?.delta?.content ?? '';
	} catch {
		return '';
	}
};

async function ask(question: string) {
	const content = question.trim();
	if (!content || get(chatMood) !== 'idle') return;
	const history: ChatMessage[] = [...get(chatMessages), { role: 'user', content }];
	chatMessages.set(history);
	chatMood.set('thinking');

	const abort = (request = new AbortController());
	const timeout = setTimeout(() => abort.abort(), 30_000);
	let answer = '';
	let error = '';
	try {
		const response = await fetch(endpoint(), {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				lang: get(language),
				messages: history.filter((m) => !m.failed).slice(-6).map(({ role, content }) => ({ role, content }))
			}),
			signal: abort.signal
		});
		if (!response.ok || !response.body) throw new Error(response.status === 429 ? 'busy' : 'unavailable');
		const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
		let rest = '';
		for (;;) {
			const { done, value } = await reader.read();
			const lines = (rest + (value ?? '')).split('\n');
			rest = done ? '' : (lines.pop() ?? '');
			const text = lines.map(textOf).join('');
			if (text) {
				// the model likes non-breaking hyphens and thin spaces, which look odd here
				answer += text.replace(/\u2011/g, '-').replace(/[\u202f\u00a0\u2009]/g, ' ');
				chatMood.set('talking');
				chatMessages.set([...history, { role: 'assistant', content: answer }]);
			}
			if (done) break;
		}
		if (!answer.trim()) throw new Error('unavailable');
	} catch (e) {
		if (request !== abort) return; // a new conversation was started
		error = e instanceof Error && e.message === 'busy' ? 'busy' : 'unavailable';
	} finally {
		clearTimeout(timeout);
	}
	if (request !== abort) return;
	if (error && !answer) chatMessages.set([...history, { role: 'assistant', content: error, failed: true }]);
	chatMood.set('idle');
}

export const chat = {
	open: () => chatOpen.set(true),
	close: () => chatOpen.set(false),
	ask,
	reset: () => {
		request?.abort();
		request = undefined;
		chatMessages.set([]);
		chatMood.set('idle');
	}
};
