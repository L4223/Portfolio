<script lang="ts">
	import { tick } from 'svelte';
	import { base } from '$app/paths';
	import Button from '$lib/components/ui/button/button.svelte';
	import Icon from '$lib/components/ui/icon/icon.svelte';
	import { companionVisible } from '$lib/components/3d/companion';
	import { translate, type LocalizedString } from '$lib/i18n';
	import { chat, chatMessages, chatMood, chatOpen } from '$lib/stores/chat';
	import { language } from '$lib/stores/language';
	import { flyAndScale } from '$lib/utils';
	import ChatText from './chat-text.svelte';

	/**
	 * Chat with the 3D figure about Lasse. The figure is the way in (click on
	 * him); a small button does the same for everyone who does not try that,
	 * and for the keyboard. On pages with the companion the panel opens next to
	 * him like a speech bubble.
	 */
	const t = (value: LocalizedString) => translate(value, $language);
	const copy = {
		ask: { de: 'Frag mich was!', en: 'Ask me something!' },
		title: { de: 'Frag mich über Lasse', en: 'Ask me about Lasse' },
		subtitle: { de: 'KI-Assistent', en: 'AI assistant' },
		greeting: {
			de: 'Moin! Ich bin die kleine 3D-Version von Lasse und beantworte dir Fragen zu seinen Projekten, seiner Erfahrung und seinen Skills. Was möchtest du wissen?',
			en: "Hi! I'm the little 3D version of Lasse and can answer questions about his projects, experience and skills. What would you like to know?"
		},
		placeholder: { de: 'Deine Frage …', en: 'Your question …' },
		send: { de: 'Frage senden', en: 'Send question' },
		close: { de: 'Chat schließen', en: 'Close chat' },
		reset: { de: 'Neues Gespräch', en: 'New conversation' },
		thinking: { de: 'Denkt nach', en: 'Thinking' },
		note: {
			de: 'KI-Antworten können Fehler enthalten. Deine Frage wird dafür an Cloudflare gesendet.',
			en: 'AI answers can contain mistakes. Your question is sent to Cloudflare to answer it.'
		},
		busy: {
			de: 'Puh, das waren viele Fragen auf einmal. Versuch es in einer Minute noch mal.',
			en: 'Phew, that was a lot of questions at once. Please try again in a minute.'
		},
		unavailable: {
			de: 'Ich kann gerade leider nicht antworten. Schreib Lasse gern direkt: lasse.knodt@online.de',
			en: "Sorry, I can't answer right now. Feel free to write to Lasse directly: lasse.knodt@online.de"
		}
	} satisfies Record<string, LocalizedString>;

	const suggestions: LocalizedString[] = [
		{ de: 'Was macht Lasse beruflich?', en: 'What does Lasse do?' },
		{ de: 'Welche Erfahrung hat er mit React?', en: 'What experience does he have with React?' },
		{ de: 'Worum ging es in seiner Bachelorarbeit?', en: 'What was his bachelor thesis about?' }
	];

	let question = $state('');
	let input: HTMLInputElement | undefined = $state();
	let log: HTMLElement | undefined = $state();
	let opener: Element | null = null;

	$effect(() => {
		if (!$chatOpen) return;
		opener = document.activeElement;
		// no focus on touch screens: the keyboard would cover the greeting
		if (window.matchMedia('(hover: hover)').matches) tick().then(() => input?.focus());
		else tick().then(() => log?.focus());
	});

	$effect(() => {
		void $chatMessages;
		void $chatMood;
		tick().then(() => log?.scrollTo({ top: log.scrollHeight }));
	});

	// he walks in first, then the speech bubble appears
	let arrived = $state(false);
	$effect(() => {
		if (!$companionVisible) return;
		const timer = setTimeout(() => (arrived = true), 1700);
		return () => {
			clearTimeout(timer);
			arrived = false;
		};
	});

	const close = () => {
		chat.close();
		tick().then(() => {
			const launcher = document.querySelector<HTMLElement>('[data-chat-launcher]');
			if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus();
			else launcher?.focus({ preventScroll: true });
		});
	};

	const send = (text: string) => {
		if ($chatMood !== 'idle' || !text.trim()) return;
		question = '';
		chat.ask(text);
		input?.focus({ preventScroll: true });
	};

	/** on a phone the panel covers the page: make way for the page behind a link */
	const onlink = () => {
		if (window.matchMedia('(max-width: 639px)').matches) chat.close();
	};
</script>

<svelte:window
	onkeydown={(event) => {
		if (event.key === 'Escape' && $chatOpen) close();
	}}
/>

{#if $chatOpen}
	<div
		class="chat-panel flex flex-col overflow-hidden border bg-background text-sm shadow-lg"
		class:beside={$companionVisible}
		role="dialog"
		aria-labelledby="chat-title"
		transition:flyAndScale={{ y: 12, start: 0.97, duration: 180 }}
	>
		<div class="flex items-center gap-3 border-b px-3 py-2">
			<img src="{base}/avatar/head.png" alt="" width="40" height="40" class="h-10 w-10 rounded-full bg-muted object-cover" />
			<div class="min-w-0 flex-1">
				<h2 id="chat-title" class="truncate font-semibold">{t(copy.title)}</h2>
				<p class="text-xs text-muted-foreground">{t(copy.subtitle)}</p>
			</div>
			{#if $chatMessages.length}
				<Button variant="ghost" size="icon" aria-label={t(copy.reset)} title={t(copy.reset)} on:click={chat.reset}>
					<Icon icon="i-carbon-renew" className="text-lg" />
				</Button>
			{/if}
			<Button variant="ghost" size="icon" aria-label={t(copy.close)} title={t(copy.close)} on:click={close}>
				<Icon icon="i-carbon-close" className="text-xl" />
			</Button>
		</div>

		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div
			bind:this={log}
			class="flex flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-3 focus-visible:outline-none"
			role="log"
			aria-live="polite"
			aria-busy={$chatMood !== 'idle'}
			tabindex="0"
		>
			<div class="bubble bg-muted">{t(copy.greeting)}</div>
			{#each $chatMessages as message}
				{#if message.role === 'user'}
					<div class="bubble mine bg-primary text-primary-foreground">{message.content}</div>
				{:else}
					<div class="bubble bg-muted">
						<ChatText
							text={message.failed ? t(message.content === 'busy' ? copy.busy : copy.unavailable) : message.content}
							{onlink}
						/>
					</div>
				{/if}
			{/each}
			{#if $chatMood === 'thinking'}
				<div class="bubble dots bg-muted" role="status" aria-label={t(copy.thinking)}><i></i><i></i><i></i></div>
			{/if}
			{#if !$chatMessages.length}
				<div class="flex flex-col items-start gap-2 pt-1">
					{#each suggestions as suggestion}
						<Button variant="outline" size="sm" class="h-auto min-h-9 whitespace-normal py-2 text-left font-normal" on:click={() => send(t(suggestion))}>
							{t(suggestion)}
						</Button>
					{/each}
				</div>
			{/if}
		</div>

		<form
			class="flex items-center gap-2 border-t p-3 pb-2"
			onsubmit={(event) => {
				event.preventDefault();
				send(question);
			}}
		>
			<!-- 16px on phones: iOS zooms into smaller fields -->
			<input
				bind:this={input}
				bind:value={question}
				class="h-10 min-w-0 flex-1 rounded-md border bg-background px-3 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:text-sm"
				placeholder={t(copy.placeholder)}
				aria-label={t(copy.placeholder)}
				maxlength="400"
				autocomplete="off"
				enterkeyhint="send"
			/>
			<Button type="submit" size="icon" aria-label={t(copy.send)} disabled={!question.trim() || $chatMood !== 'idle'}>
				<Icon icon="i-carbon-arrow-up" className="text-xl" />
			</Button>
		</form>
		<p class="chat-note px-3 text-xs text-muted-foreground">{t(copy.note)}</p>
	</div>
{:else}
	<div class="chat-launcher" class:speech={$companionVisible} class:waiting={$companionVisible && !arrived}>
		<Button
			variant="outline"
			class={$companionVisible ? 'relative' : 'h-11 gap-2 pl-1.5'}
			on:click={chat.open}
			data-chat-launcher
		>
			{#if $companionVisible}
				<span class="tail" aria-hidden="true"></span>
			{:else}
				<img src="{base}/avatar/head.png" alt="" width="32" height="32" class="h-8 w-8 rounded bg-muted object-cover" />
			{/if}
			{t(copy.ask)}
		</Button>
	</div>
{/if}

<style>
	.chat-panel {
		position: fixed;
		z-index: 40;
		inset: auto 0 0 0;
		height: min(85vh, 640px);
		height: min(85dvh, 640px);
		border-radius: 0.75rem 0.75rem 0 0;
	}

	.chat-note {
		padding-bottom: max(0.625rem, env(safe-area-inset-bottom));
	}

	@media (min-width: 640px) {
		.chat-panel {
			inset: auto 16px 16px auto;
			width: 384px;
			height: min(540px, calc(100vh - 82px));
			border-radius: 0.75rem;
		}

		/* next to the companion, who stands in the corner */
		.chat-panel.beside {
			right: 132px;
			border-bottom-right-radius: 0.125rem;
		}
	}

	.bubble {
		align-self: flex-start;
		max-width: 88%;
		border-radius: 0.75rem 0.75rem 0.75rem 0.125rem;
		padding: 0.5rem 0.75rem;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}

	.bubble.mine {
		align-self: flex-end;
		border-radius: 0.75rem 0.75rem 0.125rem 0.75rem;
	}

	.dots {
		display: flex;
		gap: 4px;
		padding-block: 0.875rem;
	}

	.dots i {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: hsl(var(--muted-foreground));
		animation: dot 1.2s ease-in-out infinite;
	}

	.dots i:nth-child(2) {
		animation-delay: 0.15s;
	}

	.dots i:nth-child(3) {
		animation-delay: 0.3s;
	}

	@keyframes dot {
		0%,
		60%,
		100% {
			opacity: 0.35;
		}
		30% {
			opacity: 1;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.dots i {
			animation: none;
		}
	}

	.chat-launcher {
		position: fixed;
		z-index: 31;
		right: 16px;
		bottom: 16px;
	}

	/* what the companion says: above his head (66px from the edge), the tail
	   points at it */
	.chat-launcher.speech {
		right: 34px;
		bottom: 262px;
		transition:
			opacity 0.2s ease,
			transform 0.2s ease;
	}

	/* he is still on his way */
	.chat-launcher.waiting {
		opacity: 0;
		transform: translateY(6px);
		transition: none;
	}

	/* same surface and border as the button, also while hovered */
	.tail {
		position: absolute;
		right: 26px;
		bottom: -6px;
		width: 11px;
		height: 11px;
		transform: rotate(45deg);
		border: solid;
		border-width: 0 1px 1px 0;
		border-color: inherit;
		border-bottom-right-radius: 2px;
		background: inherit;
	}

	/* narrow margin: keep off the content, the tail stays above his head */
	@media (max-width: 1399px) {
		.chat-launcher.speech {
			right: 8px;
		}

		.tail {
			right: 52px;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.chat-launcher.speech {
			transition: none;
		}
	}
</style>
