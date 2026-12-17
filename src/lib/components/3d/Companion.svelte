<script lang="ts">
	import { Canvas } from '@threlte/core';
	import { WebGLRenderer } from 'three';
	import { onMount } from 'svelte';
	import { page } from '$app/stores';
	import { translate, type LocalizedString } from '$lib/i18n';
	import { language } from '$lib/stores/language';
	import BlurredAvatar from './BlurredAvatar.svelte';

	/**
	 * Small version of the hero figure that keeps the visitor company on every
	 * other page: it stands at the right edge (in the free margin next to the
	 * content), watches the pointer and what is hovered, glances along when
	 * scrolling, points at things now and then and waves on page changes.
	 * Only on wide screens with a mouse; it can be put away.
	 */

	const STORAGE_KEY = 'avatar-companion-hidden';

	// transparent canvas, so the page shows through around him
	const createRenderer = (canvas: HTMLCanvasElement) =>
		new WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true, antialias: true });

	let fits = $state(false);
	let hidden = $state(false);

	onMount(() => {
		try {
			hidden = localStorage.getItem(STORAGE_KEY) === '1';
		} catch {
			// storage blocked: just show him
		}
		const query = window.matchMedia('(min-width: 1280px) and (hover: hover) and (pointer: fine)');
		const update = () => (fits = query.matches);
		update();
		query.addEventListener('change', update);
		return () => query.removeEventListener('change', update);
	});

	const setHidden = (value: boolean) => {
		hidden = value;
		try {
			localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
		} catch {
			// not remembered, fine
		}
	};

	const labels: Record<string, LocalizedString> = {
		figure: {
			de: 'Lasse als kleine 3D-Figur. Anklicken zum Winken, ziehen zum Drehen.',
			en: 'Lasse as a small 3D figure. Click to wave, drag to turn.'
		},
		hide: { de: 'Figur ausblenden', en: 'Hide figure' },
		show: { de: 'Figur einblenden', en: 'Show figure' }
	};

	let onHome = $derived($page.route.id === '/');
</script>

{#if fits && !onHome}
	{#if hidden}
		<button
			class="companion-restore"
			onclick={() => setHidden(false)}
			aria-label={translate(labels.show, $language)}
			title={translate(labels.show, $language)}
		>
			<span aria-hidden="true">👋</span>
		</button>
	{:else}
		<div class="companion">
			<!-- the canvas is wider than him (room for gestures) but lets clicks
			     through; only the hit box over his body takes the pointer -->
			<div class="companion-stage" data-avatar-stage role="img" aria-label={translate(labels.figure, $language)}>
				<Canvas {createRenderer}>
					<BlurredAvatar variant="companion" routeKey={$page.url.pathname} />
				</Canvas>
				<div class="companion-hit"></div>
			</div>
			<button
				class="companion-hide"
				onclick={() => setHidden(true)}
				aria-label={translate(labels.hide, $language)}
				title={translate(labels.hide, $language)}
			>
				×
			</button>
		</div>
	{/if}
{/if}

<style>
	.companion {
		position: fixed;
		right: 0;
		bottom: 0;
		z-index: 30;
		/* the stage is 22px wider and runs off the right edge (clipped), so he
		   stands close to the edge without the page getting wider */
		width: 154px;
		height: 270px;
		overflow: hidden;
		pointer-events: none;
		animation: companion-in 0.8s ease-out both;
	}

	.companion-stage {
		position: relative;
		width: 176px;
		height: 100%;
	}

	.companion-hit {
		position: absolute;
		left: 50%;
		top: 22%;
		bottom: 0;
		width: 60px;
		transform: translateX(-50%);
		pointer-events: auto;
		cursor: grab;
	}

	.companion-hit:active {
		cursor: grabbing;
	}

	.companion-hide,
	.companion-restore {
		position: fixed;
		display: grid;
		place-items: center;
		border-radius: 9999px;
		border: 1px solid hsl(var(--border));
		background: hsl(var(--background));
		color: hsl(var(--foreground));
		transition: opacity 0.2s ease;
	}

	.companion-hide {
		pointer-events: auto;
		right: 30px;
		bottom: 246px;
		width: 22px;
		height: 22px;
		font-size: 14px;
		line-height: 1;
		opacity: 0;
	}

	.companion:has(.companion-hit:hover) .companion-hide,
	.companion-hide:hover,
	.companion-hide:focus-visible {
		opacity: 1;
	}

	.companion-restore {
		right: 16px;
		bottom: 16px;
		z-index: 30;
		width: 36px;
		height: 36px;
		font-size: 16px;
		opacity: 0.6;
	}

	.companion-restore:hover,
	.companion-restore:focus-visible {
		opacity: 1;
	}

	@keyframes companion-in {
		from {
			opacity: 0;
			transform: translateY(12px);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.companion {
			animation: none;
		}
	}
</style>
