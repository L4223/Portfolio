<script lang="ts">
	import { href } from '$lib/utils';

	/**
	 * Shows an answer: paragraphs, "- " lists, **bold** and links. The text comes
	 * from a language model, so it is never inserted as HTML, and only pages of
	 * this site and Lasse's own profiles become links.
	 */
	let { text, onlink }: { text: string; onlink?: () => void } = $props();

	type Part = { text: string; bold?: boolean; to?: string; external?: boolean };
	type Block = { list: boolean; lines: Part[][] };

	const PAGE = /^\/(projects|experience|education|skills|lebenslauf|search)(\/[a-z0-9-]+)?$/;
	const PROFILES = ['https://github.com/L4223', 'https://www.linkedin.com/in/lasse-knodt-63a4092ba'];
	const TOKEN = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|(?<![\w*])\*([^*\s][^*]*)\*(?![\w*])|([\w.+-]+@[\w-]+\.[a-z]{2,})|\[(\/[a-z0-9/-]+)\]/g;

	const link = (label: string, url: string): Part => {
		const clean = label.replace(/\*\*/g, '');
		if (PAGE.test(url)) return { text: clean, to: href(url) };
		if (url === 'mailto:lasse.knodt@online.de') return { text: clean, to: url, external: true };
		if (PROFILES.some((p) => url === p || url.startsWith(p + '/'))) return { text: clean, to: url, external: true };
		return { text: clean };
	};

	const inline = (line: string): Part[] => {
		const parts: Part[] = [];
		let last = 0;
		for (const m of line.matchAll(TOKEN)) {
			if (m.index > last) parts.push({ text: line.slice(last, m.index) });
			if (m[1]) parts.push(link(m[1], m[2]));
			else if (m[3]) parts.push({ text: m[3], bold: true });
			else if (m[4]) parts.push({ text: m[4] });
			else if (m[5]) parts.push(link(m[5], `mailto:${m[5]}`));
			else parts.push(link(m[6], m[6])); // a page without a label
			last = m.index + m[0].length;
		}
		// a link still being written: show its label only
		const rest = line.slice(last).replace(/\[([^\]]*)(\]\([^)]*)?$/, '$1').replace(/\*\*/g, '');
		if (rest) parts.push({ text: rest });
		return parts;
	};

	let blocks = $derived.by(() => {
		const result: Block[] = [];
		for (const raw of text.split('\n')) {
			const line = raw.trim();
			if (!line) continue;
			const item = /^[-*•]\s+(.*)/.exec(line);
			const previous = result.at(-1);
			if (item && previous?.list) previous.lines.push(inline(item[1]));
			else result.push({ list: !!item, lines: [inline(item ? item[1] : line)] });
		}
		return result;
	});
</script>

{#snippet content(parts: Part[])}
	{#each parts as part}
		{#if part.to}
			<a
				href={part.to}
				class="font-medium underline underline-offset-4 hover:opacity-70"
				target={part.external ? '_blank' : undefined}
				rel={part.external ? 'noopener' : undefined}
				onclick={part.external ? undefined : onlink}>{part.text}</a
			>
		{:else if part.bold}<strong class="font-semibold">{part.text}</strong>{:else}{part.text}{/if}
	{/each}
{/snippet}

<div class="flex flex-col gap-2">
	{#each blocks as block}
		{#if block.list}
			<ul class="list-disc space-y-1 pl-4">
				{#each block.lines as line}<li>{@render content(line)}</li>{/each}
			</ul>
		{:else}
			<p>{@render content(block.lines[0])}</p>
		{/if}
	{/each}
</div>
