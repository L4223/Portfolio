<script lang="ts">
	import Title from '$lib/components/common/title/title.svelte';
	import Button from '$lib/components/ui/button/button.svelte';
        import Icon from '$lib/components/ui/icon/icon.svelte';
        import { Tooltip, TooltipContent, TooltipTrigger } from '$lib/components/ui/tooltip';
        import H1 from '$lib/components/ui/typography/h1.svelte';
        import Muted from '$lib/components/ui/typography/muted.svelte';
        import HomeData from '$lib/data/home';
        import { translate, type LocalizedString } from '$lib/i18n';
        import { language } from '$lib/stores/language';
        import { href } from '$lib/utils';
        import { mode } from 'mode-watcher';
        import { Canvas } from '@threlte/core';
        import { onNavigate } from '$app/navigation';
        import { companionWillShow } from '$lib/components/3d/companion';
        import { avatarReady } from '$lib/components/3d/avatar-gltf';
        import { WebGLRenderer } from 'three';

        // opaque canvas: the backdrop is drawn in WebGL in the page colour, so
        // the browser never has to blend a semi-transparent canvas
        const createRenderer = (canvas: HTMLCanvasElement) =>
                new WebGLRenderer({ canvas, alpha: false, antialias: true });
        import BlurredAvatar from '$lib/components/3d/BlurredAvatar.svelte';
        import { onMount } from 'svelte';

        // On large screens with a mouse the figure walks after the pointer: the
        // canvas then spans the whole hero (behind the text) and `home` marks the
        // spot where he stands when he is not walking.
        let home: HTMLElement | undefined = $state();
        let walk = $state(false);
        let text: HTMLElement | undefined = $state();
        let figure: { exit: () => Promise<void> } | undefined = $state();

        // leaving for another page: he walks out to the right, and the small
        // companion there walks in from the right
        onNavigate((navigation) => {
                if (!walk || !figure || !navigation.to || navigation.to.route.id === '/') return;
                if (!companionWillShow()) return;
                return figure.exit();
        });
        onMount(() => {
                const query = window.matchMedia(
                        '(min-width: 1024px) and (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)'
                );
                const update = () => (walk = query.matches);
                update();
                query.addEventListener('change', update);
                return () => query.removeEventListener('change', update);
        });

        const greeting: LocalizedString = { de: 'Moin, ich bin Lasse!', en: "Hi, I'm Lasse!" };
        const role: LocalizedString = {
                de: 'Frontend- & Fullstack-Entwickler · WebXR · KI-Integration',
                en: 'Frontend & full-stack developer · WebXR · AI integration'
        };
        const ctaProjects: LocalizedString = { de: 'Projekte ansehen', en: 'View projects' };
        const ctaResume: LocalizedString = { de: 'Lebenslauf', en: 'Resume' };

        const avatarLabel: LocalizedString = {
                de: '3D-Figur von Lasse, weichgezeichnet. Läuft dem Mauszeiger hinterher, zum Drehen ziehen.',
                en: '3D figure of Lasse, blurred. Walks after the mouse pointer, drag to turn.'
        };
</script>

<Title title={$HomeData.title} />
<div class="flex w-full max-w-[1280px] flex-1 flex-col justify-center self-center">
        <div
                class="hero relative flex flex-1 flex-col items-center justify-center gap-6 px-4 sm:px-8 lg:flex-row lg:justify-center lg:gap-0 lg:pl-6 xl:pl-10"
	>
                <div
                        bind:this={text}
                        class="content-container flex min-w-0 flex-col items-center justify-center gap-4 text-center lg:items-start lg:text-left"
                >
                        <H1 className="lg:whitespace-nowrap">{translate(greeting, $language)}</H1>
                        <p class="text-lg font-medium lg:whitespace-nowrap">{translate(role, $language)}</p>
                        <Muted className="max-w-[560px]">{$HomeData.hero.description}</Muted>
                        <div class="flex flex-row flex-wrap justify-center gap-2 lg:justify-start">
                                <a href={href('/projects')}><Button>{translate(ctaProjects, $language)}</Button></a>
                                <a href={href('/lebenslauf')}><Button variant="outline">{translate(ctaResume, $language)}</Button></a>
                        </div>
                        <div class="flex flex-row gap-1">
                                {#each $HomeData.hero.links as item}
                                        <a href={item.href} target="_blank" rel="noopener" aria-label={item.label}>
                                                <Tooltip>
                                                        <TooltipTrigger>
								<Button variant="outline" size="icon">
									<Icon icon={item.icon} className="text-lg" />
								</Button>
							</TooltipTrigger>
							<TooltipContent side="bottom">{item.label}</TooltipContent>
						</Tooltip>
					</a>
				{/each}
			</div>
		</div>
		<!-- the 3D box has an empty margin for the blur; pull it towards the text -->
		<div class="lg:-ml-11">
			<!-- <Carousel bind:api class="w-[200px] md:ml-14" opts={{ loop: true }}>
				<CarouselContent>
					{#each HomeData.carousel as item}
						<CarouselItem class="flex flex-col items-center justify-center gap-4">
							<img
								src={$mode === 'dark' ? item.logo.dark : item.logo.light}
								class="h-[150px] w-[150px]"
								alt={item.name}
							/>
							<a href={href(`/skills/${item.slug}`)}>
								<Button variant="ghost">{item.name}</Button>
							</a>
						</CarouselItem>
					{/each}
				</CarouselContent>
				<CarouselNext />
				<CarouselPrevious />
			</Carousel> -->

			<!-- the canvas reaches beyond this box (room for raised arms); pointer
			     input is taken by the box itself -->
			<div class="avatar" class:walk bind:this={home} data-avatar-stage>
				<div
					class="avatar-stage"
					class:walk
					role="img"
					aria-label={translate(avatarLabel, $language)}
				>
					<Canvas {createRenderer}>
						{#await avatarReady then}
							<BlurredAvatar bind:this={figure} {home} {walk} avoid={text} />
						{/await}
					</Canvas>
				</div>
			</div>
			<!-- licence credit for the 3D model (CC BY 4.0) -->
			<a
				class="model-credit"
				href="https://sketchfab.com/3d-models/dude-lod-man-character-4ab926f1e07b487dae52eab0e167941e"
				target="_blank"
				rel="noopener noreferrer"
			>
				3D-Modell „Dude“ von Egunoff, CC BY 4.0
			</a>
		</div>
	</div>
</div>

<style>
	.model-credit {
		position: absolute;
		right: 12px;
		bottom: 8px;
		z-index: 1;
		font-size: 11px;
		color: hsl(var(--muted-foreground));
		opacity: 0.7;
	}

	.model-credit:hover,
	.model-credit:focus-visible {
		opacity: 1;
		text-decoration: underline;
	}

	/* Real-time 3D figure, blurred in WebGL like an out-of-focus photo (see
	   BlurredAvatar.svelte). The camera leaves a wide margin around the figure
	   so the blur fades out completely instead of being cut at the edges. */
	.avatar {
		width: min(252px, 70vw);
		height: min(560px, 52vh);
	}

	.avatar:not(.walk) {
		position: relative;
		cursor: grab;
		touch-action: pan-y;
	}

	.avatar:not(.walk):active {
		cursor: grabbing;
	}

	/* standing figure: the canvas is wider and a bit taller than the box, so a
	   waving hand is not cut off; it lets clicks through to the page */
	.avatar-stage:not(.walk) {
		position: absolute;
		left: -55%;
		right: -55%;
		top: -10%;
		bottom: 0;
		pointer-events: none;
	}

	.avatar-stage {
		width: auto;
		height: auto;
		touch-action: pan-y;
		animation: avatar-in 1.2s ease-out both;
	}

	/* walking: the canvas covers the whole hero behind the text, the .avatar
	   box only keeps its place in the layout as the figure's home spot */
	.avatar-stage.walk {
		position: absolute;
		inset: 0;
		/* the hero is centred with side margins: reach out to the screen edges,
		   so he can walk all the way out of the picture */
		left: calc(50% - 50vw);
		right: calc(50% - 50vw);
		width: auto;
		height: auto;
		z-index: 0;
		cursor: default;
	}

	@media (min-width: 1280px) {
		.avatar {
			width: 294px;
		}
	}

	.avatar-stage:active {
		cursor: grabbing;
	}

	@keyframes avatar-in {
		from {
			opacity: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.avatar-stage {
			animation: none;
		}
	}

	/* Ensures content remains in front of the canvas */
	.content-container {
		position: relative;
		z-index: 1;
		padding: 20px 0;
	}
</style>
