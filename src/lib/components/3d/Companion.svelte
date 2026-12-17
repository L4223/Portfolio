<script lang="ts">
	import { Canvas } from '@threlte/core';
	import { WebGLRenderer } from 'three';
	import { onMount } from 'svelte';
	import { page } from '$app/stores';
	import { translate, type LocalizedString } from '$lib/i18n';
	import { language } from '$lib/stores/language';
	import BlurredAvatar from './BlurredAvatar.svelte';
	import { avatarReady } from './avatar-gltf';
	import { COMPANION_QUERY, COMPANION_STORAGE_KEY as STORAGE_KEY } from './companion';

	/**
	 * Small version of the hero figure that keeps the visitor company on every
	 * other page: it stands at the right edge (in the free margin next to the
	 * content), watches the pointer and what is hovered, glances along when
	 * scrolling, points at things now and then and waves on page changes.
	 * Only on wide screens with a mouse; it can be put away.
	 */


	// transparent canvas, so the page shows through around him
	const createRenderer = (canvas: HTMLCanvasElement) =>
		new WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true, antialias: true });

	let fits = $state(false);
	let hidden = $state(false);
	let spot: HTMLElement | undefined = $state();

	onMount(() => {
		try {
			hidden = localStorage.getItem(STORAGE_KEY) === '1';
		} catch {
			// storage blocked: just show him
		}
		const query = window.matchMedia(COMPANION_QUERY);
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
			de: 'Lasse als kleine 3D-Figur. Anklicken zum Winken, ziehen zum Drehen. 3D-Modell „Dude“ von Egunoff, CC BY 4.0.',
			en: 'Lasse as a small 3D figure. Click to wave, drag to turn. 3D model "Dude" by Egunoff, CC BY 4.0.'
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
		<!-- the canvas is much larger than him (room to walk in and for the arms),
		     but lets clicks through; only his spot takes the pointer -->
		<div class="companion" data-avatar-stage>
			<div
				class="companion-spot"
				bind:this={spot}
				role="img"
				aria-label={translate(labels.figure, $language)}
				title={translate(labels.figure, $language)}
			></div>
			{#if spot}
				<Canvas {createRenderer}>
					{#await avatarReady then}
						<BlurredAvatar variant="companion" home={spot} routeKey={$page.url.pathname} />
					{/await}
				</Canvas>
			{/if}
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
		width: 300px;
		height: 330px;
		pointer-events: none;
	}

	/* where he stands: 116 x 270 at the right edge */
	.companion-spot {
		position: absolute;
		right: 8px;
		bottom: 0;
		width: 116px;
		height: 270px;
		pointer-events: auto;
		cursor: grab;
	}

	.companion-spot:active {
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
		right: 18px;
		bottom: 246px;
		width: 22px;
		height: 22px;
		font-size: 14px;
		line-height: 1;
		opacity: 0;
	}

	.companion:has(.companion-spot:hover) .companion-hide,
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
</style>
