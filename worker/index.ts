import { reminder, systemPrompt } from './prompt';

/**
 * The only server code of this site: POST /api/chat. Everything else is
 * served from static files without running this Worker.
 * The answer is streamed straight through from Workers AI.
 */
interface Env {
	AI: { run(model: string, input: unknown): Promise<ReadableStream> };
	CHAT_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
	CHAT_MODEL: string;
}

type Message = { role: 'user' | 'assistant'; content: string };

/** the copy of the site on Render has no server and uses this one */
const ORIGINS = ['https://portfolio-dbw3.onrender.com', 'http://localhost:5173'];
const MAX_QUESTION = 400;
const MAX_ANSWER = 1200;
const MAX_HISTORY = 6;

const readMessages = (body: unknown): Message[] | null => {
	const list = (body as { messages?: unknown } | null)?.messages;
	if (!Array.isArray(list)) return null;
	const messages: Message[] = [];
	for (const item of list.slice(-MAX_HISTORY)) {
		if ((item?.role !== 'user' && item?.role !== 'assistant') || typeof item.content !== 'string') return null;
		const content = item.content.trim().slice(0, item.role === 'user' ? MAX_QUESTION : MAX_ANSWER);
		if (content) messages.push({ role: item.role, content });
	}
	return messages.at(-1)?.role === 'user' ? messages : null;
};

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== '/api/chat') return new Response('Not found', { status: 404 });

		const origin = request.headers.get('Origin') ?? '';
		if (origin !== url.origin && !ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 });
		const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store' };
		const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

		if (request.method === 'OPTIONS')
			return new Response(null, {
				headers: { ...headers, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' }
			});
		if (request.method !== 'POST') return fail(405, 'method');
		if (Number(request.headers.get('Content-Length') ?? 0) > 20_000) return fail(413, 'size');

		const { success } = await env.CHAT_LIMIT.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' });
		if (!success) return fail(429, 'busy');

		const body = await request.json().catch(() => null);
		const messages = readMessages(body);
		if (!messages) return fail(400, 'input');
		const question = messages[messages.length - 1];
		question.content += reminder(question.content, (body as { lang?: string }).lang);

		try {
			const stream = await env.AI.run(env.CHAT_MODEL, {
				messages: [{ role: 'system', content: systemPrompt }, ...messages],
				stream: true,
				max_completion_tokens: 900,
				temperature: 0.3,
				reasoning_effort: 'low'
			});
			return new Response(stream, { headers: { ...headers, 'Content-Type': 'text/event-stream' } });
		} catch (error) {
			// also when the free daily allowance is used up; visitors get a hint to write an e-mail
			console.error('chat', error instanceof Error ? error.message : error);
			return fail(503, 'unavailable');
		}
	}
};
