<script lang="ts">
	import { T, useTask, useThrelte } from '@threlte/core';
	import { mode } from 'mode-watcher';
	import { onDestroy } from 'svelte';
	import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
	import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
	import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
	import { NoToneMapping, PerspectiveCamera } from 'three';
	import { buildAvatar } from './avatar';
	import { createBlurPasses } from './blur-pass';

	type Props = {
		/**
		 * Where the figure stands when it is not walking. When `walk` is on, the
		 * canvas covers a larger area (e.g. the whole hero) and this element marks
		 * the figure's home spot inside it.
		 */
		home?: HTMLElement;
		/** follow the mouse pointer by walking after it */
		walk?: boolean;
	};

	let { home, walk = false }: Props = $props();

	/** blur strength (Gaussian sigma) in CSS pixels */
	const BLUR = 6.7;

	// framing of the original 3D box: camera 5.35 away, 24° vertical fov, and
	// a box of min(560px, 52vh) height. The figure keeps that on-screen size,
	// however large the canvas is.
	const CAMERA_Z = 5.35;
	const REF_VIEW_HEIGHT = 2 * CAMERA_Z * Math.tan((24 / 2) * (Math.PI / 180));

	// walking, in world units (the figure is 1.86 tall)
	const START_DISTANCE = 1.2; // the pointer must be this far away before he sets off
	const STOP_DISTANCE = 0.75; // ...and he stops this far from it
	const EDGE_MARGIN = 0.5; // keep the (blurred) figure inside the canvas
	const MAX_SPEED = 1.3; // units per second
	const STRIDE = 1.05; // distance covered by one full step cycle (two steps)
	const RETURN_AFTER = 8; // seconds without pointer movement -> walk back home

	let isLight = $derived($mode === 'light');

	// --- render with a Gaussian blur inside WebGL (no CSS filter, so it looks the
	// same in every browser). The canvas is opaque in the page background colour.
	const { renderer, scene, camera, size, autoRender, renderStage } = useThrelte();
	const composer = new EffectComposer(renderer);
	const renderPass = new RenderPass(scene, camera.current);
	const blur = createBlurPasses();
	composer.addPass(renderPass);
	blur.passes.forEach((pass) => composer.addPass(pass));
	composer.addPass(new OutputPass());

	// no tone mapping: the backdrop must come out exactly as the page colour
	renderer.toneMapping = NoToneMapping;

	$effect(() => {
		renderer.setClearColor(isLight ? '#ffffff' : '#000000', 1);
	});

	$effect(() => {
		const { width, height } = $size;
		const ratio = renderer.getPixelRatio();
		composer.setPixelRatio(ratio);
		composer.setSize(width, height);
		blur.update(width * ratio, height * ratio, BLUR, ratio);
	});

	const previousAutoRender = autoRender.current;
	autoRender.set(false);
	onDestroy(() => {
		autoRender.set(previousAutoRender);
		composer.dispose();
	});

	useTask(
		() => {
			renderPass.camera = camera.current;
			composer.render();
		},
		{ stage: renderStage, autoInvalidate: false }
	);

	const avatar = buildAvatar();
	const baseFigureY = avatar.figure.position.y;

	const reducedMotion =
		typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

	// --- screen <-> world mapping, refreshed every frame from the layout
	const view = { pxPerUnit: 1, homeX: 0, homeY: 0, minX: -1, maxX: 1 };

	const updateView = () => {
		const canvasRect = renderer.domElement.getBoundingClientRect();
		if (canvasRect.width === 0 || canvasRect.height === 0) return;
		const homeRect = walk && home ? home.getBoundingClientRect() : canvasRect;

		const boxHeight = Math.min(560, window.innerHeight * 0.52);
		const ppu = boxHeight / REF_VIEW_HEIGHT;
		view.pxPerUnit = ppu;
		view.homeX = homeRect.left + homeRect.width / 2;
		view.homeY = homeRect.top + homeRect.height / 2;

		// the world origin is the home spot; the camera looks straight ahead from
		// wherever the canvas centre is
		const cam = camera.current;
		if (cam instanceof PerspectiveCamera) {
			const fov = 2 * Math.atan(canvasRect.height / ppu / 2 / CAMERA_Z) * (180 / Math.PI);
			if (Math.abs(cam.fov - fov) > 0.001) {
				cam.fov = fov;
				cam.updateProjectionMatrix();
			}
			cam.position.set(
				(canvasRect.left + canvasRect.width / 2 - view.homeX) / ppu,
				(view.homeY - (canvasRect.top + canvasRect.height / 2)) / ppu,
				CAMERA_Z
			);
			cam.rotation.set(0, 0, 0);
		}

		view.minX = (canvasRect.left - view.homeX) / ppu + EDGE_MARGIN;
		view.maxX = (canvasRect.right - view.homeX) / ppu - EDGE_MARGIN;
	};

	// --- pointer: followed with a mouse, never with touch
	let pointerClientX: number | null = null;
	let pointerClientY = 0;
	let idleTime = 0;

	// drag on the canvas to turn the figure around (mouse and touch)
	let dragging = false;
	let dragX = 0;
	let spin = 0;

	const onPointerMove = (event: PointerEvent) => {
		if (dragging) {
			spin += (event.clientX - dragX) * 0.012;
			dragX = event.clientX;
		}
		if (event.pointerType === 'touch') return;
		pointerClientX = event.clientX;
		pointerClientY = event.clientY;
		idleTime = 0;
	};
	const onPointerDown = (event: PointerEvent) => {
		dragging = true;
		dragX = event.clientX;
	};
	const onPointerUp = () => (dragging = false);

	$effect(() => {
		const element = renderer.domElement;
		element.addEventListener('pointerdown', onPointerDown);
		return () => element.removeEventListener('pointerdown', onPointerDown);
	});

	// --- motion state
	let time = 0;
	let x = 0; // figure position (world x)
	let velocity = 0;
	let walking = false;
	let goingHome = false;
	let amount = 0; // 0 = standing, 1 = full walk
	let phase = 0;
	let direction = 1;
	let yaw = 0;

	const rest = avatar.arms.map((arm) => ({
		shoulderX: arm.shoulder.rotation.x,
		shoulderZ: arm.shoulder.rotation.z,
		elbowX: arm.elbow.rotation.x
	}));

	const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
	const damp = (current: number, target: number, rate: number, delta: number) =>
		current + (target - current) * (1 - Math.exp(-rate * delta));

	useTask((delta) => {
		delta = Math.min(delta, 0.05);
		time += delta;
		idleTime += delta;
		updateView();
		const motion = reducedMotion ? 0 : 1;

		const pointerX =
			pointerClientX === null ? null : (pointerClientX - view.homeX) / view.pxPerUnit;
		const pointerY = (view.homeY - pointerClientY) / view.pxPerUnit;

		// --- decide where to go
		let goal = x;
		if (walk && !reducedMotion) {
			if (pointerX !== null && idleTime < RETURN_AFTER) {
				goingHome = false;
				const away = pointerX - x;
				if (!walking && Math.abs(away) > START_DISTANCE) walking = true;
				if (walking) goal = pointerX - Math.sign(away) * STOP_DISTANCE;
			} else if (Math.abs(x) > 0.05) {
				// nobody around: stroll back to the home spot
				goingHome = true;
				walking = true;
				goal = 0;
			}
			goal = clamp(goal, Math.min(0, view.minX), Math.max(0, view.maxX));
			if (walking && Math.abs(goal - x) < 0.03) {
				walking = false;
				goingHome = false;
			}
		} else {
			walking = false;
			x = damp(x, 0, 4, delta);
		}

		// --- move: ease in, ease out on arrival
		const top = goingHome ? MAX_SPEED * 0.7 : MAX_SPEED;
		const wanted = walking ? Math.sign(goal - x) * Math.min(top, Math.abs(goal - x) * 2.2) : 0;
		velocity = damp(velocity, wanted, 5, delta);
		x += velocity * delta;
		avatar.root.position.x = x;

		const speed = Math.abs(velocity);
		if (speed > 0.05) direction = Math.sign(velocity);
		amount = damp(amount, clamp(speed / (MAX_SPEED * 0.6), 0, 1), 8, delta);
		phase += (speed / STRIDE) * Math.PI * 2 * delta;

		// --- face the walking direction, otherwise the front (plus drag spin)
		if (walking) spin = damp(spin, 0, 3, delta);
		const turn = clamp(amount * 1.6, 0, 1);
		const targetYaw = (1 - turn) * spin + turn * direction * (Math.PI / 2) * 0.92;
		yaw = damp(yaw, targetYaw, 7, delta);
		avatar.root.rotation.y = yaw;

		// --- legs: the hip swings, the knee bends during the swing, the foot stays flat
		for (const leg of avatar.legs) {
			const p = phase + (leg.side > 0 ? 0 : Math.PI);
			const hip = -Math.sin(p) * 0.42 * amount;
			const knee = (Math.max(0, Math.cos(p)) * 0.75 + 0.05) * amount;
			leg.hip.rotation.x = hip;
			leg.knee.rotation.x = knee;
			leg.ankle.rotation.x = -(hip + knee) * 0.55;
		}

		// --- body: bob twice per cycle, lean a little into the walk
		const breath = Math.sin(time * 1.5) * motion * (1 - amount);
		avatar.figure.position.y = baseFigureY - Math.abs(Math.cos(phase)) * 0.022 * amount;
		avatar.torso.scale.set(1 + breath * 0.008, 1 + breath * 0.01, 1 + breath * 0.012);
		avatar.torso.rotation.x = 0.05 * amount;
		avatar.torso.rotation.z = Math.sin(phase) * 0.025 * amount;
		avatar.root.rotation.z = Math.sin(time * 0.6) * 0.015 * motion * (1 - amount);

		// --- arms swing against the legs; idle drift when standing
		avatar.arms.forEach((arm, i) => {
			const idle = time * 1.5 + i * 0.9;
			const still = motion * (1 - amount);
			const swing = Math.sin(phase + (arm.side > 0 ? 0 : Math.PI)) * 0.38 * amount;
			arm.shoulder.rotation.x = rest[i].shoulderX + Math.sin(idle) * 0.04 * still + swing;
			arm.shoulder.rotation.z = rest[i].shoulderZ + Math.sin(idle * 0.7) * 0.03 * still;
			arm.elbow.rotation.x = rest[i].elbowX + Math.sin(idle + 0.5) * 0.05 * still - 0.25 * amount;
		});

		// --- look at the pointer: the head turns most, the upper body follows a bit
		let lookYaw = 0;
		let lookPitch = 0;
		if (pointerX !== null) {
			const worldAngle = Math.atan2(pointerX - x, 3);
			lookYaw = clamp(worldAngle * 1.4 - yaw, -0.65, 0.65) * (1 - amount * 0.6);
			lookPitch = clamp(-(pointerY - 0.55) * 0.18, -0.3, 0.3);
		}
		avatar.head.rotation.y = damp(avatar.head.rotation.y, lookYaw, 3.5, delta);
		avatar.head.rotation.x = damp(avatar.head.rotation.x, lookPitch, 3.5, delta);
		avatar.torso.rotation.y = damp(avatar.torso.rotation.y, lookYaw * 0.25, 3.5, delta);
	});
</script>

<svelte:window onpointermove={onPointerMove} onpointerup={onPointerUp} onpointercancel={onPointerUp} />

<T.PerspectiveCamera makeDefault position={[0, 0, CAMERA_Z]} fov={24} />

<!-- dimmer light from the right, so the left side of the figure falls into shadow -->
<T.HemisphereLight args={['#ffffff', '#d9d6d2', isLight ? 0.8 : 0.9]} />
<T.DirectionalLight position={[3.5, 2.5, 2.5]} intensity={1.6} color="#fff6ee" />
<T.DirectionalLight position={[-3, 1.5, 2]} intensity={0.12} color="#f4f6ff" />
<T.DirectionalLight position={[1, 2.5, -4]} intensity={0.5} color="#ffffff" />

<T is={avatar.root} />
