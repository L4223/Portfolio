<script lang="ts">
	import { T, useTask, useThrelte } from '@threlte/core';
	import { mode } from 'mode-watcher';
	import { onDestroy, onMount } from 'svelte';
	import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
	import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
	import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
	import { CircleGeometry,
		Euler,
		Mesh,
		MeshBasicMaterial,
		NoToneMapping,
		PerspectiveCamera,
		Quaternion,
		Vector3
	} from 'three';
	import { buildAvatar } from './avatar-skinned';
	import { createBlurPasses } from './blur-pass';
	import {
		footTarget,
		legGeometry,
		newFoot,
		pelvisHeight,
		smoothDamp,
		solveLeg,
		spring,
		strideLength,
		type Foot,
		type LegAngles
	} from './gait';
	import { createGestures, type GestureKind } from './gestures';
	import { chat, chatOpen, chatMood } from '$lib/stores/chat';

	type Props = {
		/**
		 * hero: big figure on the home page, walks after the pointer.
		 * companion: small figure at the edge of the other pages, stays put,
		 * watches and reacts. Its canvas is transparent.
		 */
		variant?: 'hero' | 'companion';
		/**
		 * Where the figure stands when it is not walking. When `walk` is on, the
		 * canvas covers a larger area (e.g. the whole hero) and this element marks
		 * the figure's home spot inside it.
		 */
		home?: HTMLElement;
		/** follow the mouse pointer by walking after it */
		walk?: boolean;
		/** area he never stands behind (e.g. the hero text) */
		avoid?: HTMLElement;
		/** changes on navigation: the companion waves */
		routeKey?: string;
	};

	let { variant = 'hero', home, walk = false, avoid, routeKey = '' }: Props = $props();
	const companion = variant === 'companion';

	/** blur strength (Gaussian sigma) in CSS pixels for the full-size figure */
	const BLUR = 6.7;

	// framing of the original 3D box: camera 5.35 away, 24° vertical fov, and
	// a box of min(560px, 52vh) height. The figure keeps that on-screen size,
	// however large the canvas is.
	const CAMERA_Z = 5.35;
	const REF_VIEW_HEIGHT = 2 * CAMERA_Z * Math.tan((24 / 2) * (Math.PI / 180));
	const REF_PX_PER_UNIT = 560 / REF_VIEW_HEIGHT;

	// walking, in world units (the figure is 1.86 tall). He walks on a floor
	// plane: x = left/right, z = towards the camera (+) or away from it (-).
	const START_DISTANCE = 1.15; // the target must be this far away before he sets off
	const STOP_DISTANCE = 0.7; // ...and he stops this far from it
	const DWELL = 0.45; // ...and only once it stayed there for this long (seconds)
	const EDGE_MARGIN = 0.5; // keep the (blurred) figure inside the canvas
	const BODY_HALF_WIDTH = 0.4; // used to keep him clear of the text
	const Z_NEAR = 0; // never closer to the camera than his home spot
	const Z_FAR = -2.6; // furthest away
	const DEPTH_PER_UNIT = 1.4; // pointer height above his centre -> distance back
	const MAX_SPEED = 1.25; // units per second
	const RUN_SPEED = 3.3;
	const TURN_SPEED = 3.2; // max. turning speed, rad/s
	const RETURN_AFTER = 8; // seconds without pointer movement -> walk back home

	/** what counts as "something to look at" when hovered */
	const INTERACTIVE =
		'a, button, [role="button"], input, textarea, select, summary, label, [data-avatar-attention]';

	let isLight = $derived($mode === 'light');

	// --- render with a Gaussian blur inside WebGL (no CSS filter, so it looks the
	// same in every browser). The hero canvas is opaque in the page background
	// colour; the companion canvas is transparent.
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
		if (companion) renderer.setClearColor('#000000', 0);
		else renderer.setClearColor(isLight ? '#ffffff' : '#000000', 1);
	});

	// the blur scales with the figure, so the small companion looks the same
	let pxPerUnit = $state(REF_PX_PER_UNIT);
	$effect(() => {
		const { width, height } = $size;
		const ratio = renderer.getPixelRatio();
		composer.setPixelRatio(ratio);
		composer.setSize(width, height);
		blur.update(width * ratio, height * ratio, BLUR * Math.min(1, pxPerUnit / REF_PX_PER_UNIT), ratio);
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
	const gestures = createGestures();

	const reducedMotion =
		typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

	// --- screen <-> world mapping, refreshed every frame from the layout
	const view = { pxPerUnit: 1, homeX: 0, homeY: 0, camX: 0, camY: 0, minX: -1, maxX: 1, right: 1, width: 0, ready: false };

	const updateView = () => {
		const canvasRect = renderer.domElement.getBoundingClientRect();
		if (canvasRect.width === 0 || canvasRect.height === 0) return;
		// the home element is where he stands and how big he is; the canvas may be
		// larger (room for walking and for the arms when gesturing)
		const homeRect = home ? home.getBoundingClientRect() : canvasRect;
		if (homeRect.height === 0) return;
		const boxHeight = homeRect.height;
		const ppu = boxHeight / REF_VIEW_HEIGHT;
		if (Math.abs(ppu - pxPerUnit) > 0.5) pxPerUnit = ppu;
		view.pxPerUnit = ppu;
		const homeX = homeRect.left + homeRect.width / 2;
		// the layout makes room for the chat and his spot moves along: he keeps
		// his place on the screen and walks there (not when the window is resized)
		if (view.ready && walk && canvasRect.width === view.width && homeX !== view.homeX) pos.x -= (homeX - view.homeX) / ppu;
		view.width = canvasRect.width;
		view.homeX = homeX;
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
			view.camX = (canvasRect.left + canvasRect.width / 2 - view.homeX) / ppu;
			view.camY = (view.homeY - (canvasRect.top + canvasRect.height / 2)) / ppu;
			cam.position.set(view.camX, view.camY, CAMERA_Z);
			cam.rotation.set(0, 0, 0);
		}

		view.minX = (canvasRect.left - view.homeX) / ppu + EDGE_MARGIN;
		view.maxX = (canvasRect.right - view.homeX) / ppu - EDGE_MARGIN;
		view.right = (canvasRect.right - view.homeX) / ppu;
		view.ready = true;
	};

	/** perspective: world x at depth z that appears where x0 appears at depth 0 */
	const atDepth = (x0: number, z: number) => view.camX + (x0 - view.camX) * ((CAMERA_Z - z) / CAMERA_Z);
	/** inverse: where world x at depth z appears, in depth-0 units */
	const toScreenPlane = (x: number, z: number) => view.camX + (x - view.camX) * (CAMERA_Z / (CAMERA_Z - z));
	const toWorld = (clientX: number) => (clientX - view.homeX) / view.pxPerUnit;

	// --- what is going on around him
	let pointerClientX: number | null = null;
	let pointerClientY = 0;
	let idleTime = 0;
	let hovered: Element | null = null;
	let hoveredTime = 0;
	let scrollPulse = 0; // >0 scrolling down, <0 up, decays

	// drag on the canvas to turn the figure around (mouse and touch)
	let dragging = false;
	let dragX = 0;
	let dragDistance = 0;
	let spin = 0;

	const onPointerMove = (event: PointerEvent) => {
		if (dragging) {
			spin += (event.clientX - dragX) * 0.012;
			dragDistance += Math.abs(event.clientX - dragX);
			dragX = event.clientX;
		}
		if (event.pointerType === 'touch') return;
		pointerClientX = event.clientX;
		pointerClientY = event.clientY;
		idleTime = 0;
	};
	const onPointerOver = (event: PointerEvent) => {
		const target = event.target instanceof Element ? event.target.closest(INTERACTIVE) : null;
		if (target !== hovered) {
			hovered = target;
			hoveredTime = 0;
		}
	};
	const onPointerLeaveWindow = () => {
		pointerClientX = null;
		hovered = null;
	};
	const onScroll = (event: Event) => {
		const target = event.target as Element | Document;
		const top = target instanceof Document ? window.scrollY : (target as Element).scrollTop;
		if (lastScrollTop !== null) scrollPulse = Math.max(-1, Math.min(1, scrollPulse + (top - lastScrollTop) / 150));
		lastScrollTop = top;
	};
	let lastScrollTop: number | null = null;

	const onPointerDown = (event: PointerEvent) => {
		dragging = true;
		dragX = event.clientX;
		dragDistance = 0;
	};
	const onPointerUp = (event: PointerEvent) => {
		// a click (not a drag) on him: he waves
		if (dragging && dragDistance < 6 && hitsFigure(event.clientX, event.clientY)) {
			// opens the chat (and waves, see below); once it is open: a happy little hop
			if (!$chatOpen) chat.open();
			else perform('hop', 1, true);
		}
		dragging = false;
	};

	onMount(() => {
		// pointer-down on the stage around the canvas (it may be click-through)
		const element = (renderer.domElement.closest('[data-avatar-stage]') as HTMLElement | null) ?? renderer.domElement;
		element.addEventListener('pointerdown', onPointerDown);
		document.addEventListener('pointerover', onPointerOver);
		document.documentElement.addEventListener('pointerleave', onPointerLeaveWindow);
		document.addEventListener('scroll', onScroll, { capture: true, passive: true });
		// say hello shortly after appearing
		const hello = companion ? undefined : setTimeout(() => wave(), 1300);
		if (companion) {
			if (reducedMotion) setTimeout(() => wave(), 900);
			else entering = true;
		}
		return () => {
			clearTimeout(hello);
			element.removeEventListener('pointerdown', onPointerDown);
			document.removeEventListener('pointerover', onPointerOver);
			document.documentElement.removeEventListener('pointerleave', onPointerLeaveWindow);
			document.removeEventListener('scroll', onScroll, { capture: true });
		};
	});

	// the chat is his: he waves when it opens, ponders while the answer is on
	// its way and gestures while he "talks"
	let talkGesture = 0; // time of the next gesture while talking
	let wasOpen = false;
	$effect(() => {
		const open = $chatOpen;
		if (open && !wasOpen) {
			// on the home page the layout makes room first: he follows, then waves
			if (walk && !reducedMotion)
				setTimeout(() => {
					if ($chatOpen && !script) script = { goal: { x: 0, z: 0 }, speed: 1.3, exit: false, done: () => wave(true) };
				}, 480);
			else wave(true);
		}
		wasOpen = open;
	});
	$effect(() => {
		const mood = $chatMood;
		if (mood === 'thinking') perform('think', -1, true);
		else if (mood === 'talking') {
			gestures.stop();
			talkGesture = time + 0.35;
		}
	});
	const talk = () => {
		if ($chatMood !== 'talking' || gestures.busy || time < talkGesture) return;
		const options = (['present', 'nod', 'lean'] as GestureKind[]).filter((kind) => kind !== lastKind);
		// towards the chat panel, which is right of him on the home page and left elsewhere
		perform(options[Math.floor(Math.random() * options.length)], companion ? -1 : 1);
		talkGesture = time + 3;
	};

	// companion: wave when the page changes
	let lastRoute: string | null = null;
	$effect(() => {
		const key = routeKey;
		if (lastRoute !== null && key !== lastRoute) wave();
		lastRoute = key;
	});

	// --- motion state
	let time = 0;
	const pos = { x: 0, z: 0 };
	let speed = 0;
	let walking = false;
	let goingHome = false;
	let farFor = 0; // how long the target has been far away
	let cycle = 0; // gait cycle position, 1 = two steps
	let yaw = companion ? -0.45 : 0; // 0 = facing the camera
	let turnRate = 0;
	let lastWave = -100;
	let lastReaction = -100;
	let lastKind: GestureKind | null = null;
	let lastIdleThought = 0;
	const reactedTo = new WeakMap<Element, number>();
	let queued: { kind: GestureKind; side: number; elevation: number } | null = null;
	// head / torso turn, smoothed separately so gestures can add on top: the
	// head leads, the torso follows later (critically damped, no overshoot)
	const headYaw = spring();
	const headPitch = spring();
	const torsoYaw = spring();

	// legs: foot paths + IK, the body is carried by the planted foot
	const geometry = legGeometry(avatar.legs[0], avatar.ankleY);
	// yaw outermost at the hip, then the lean to the side, then the bend
	avatar.legs.forEach((leg) => (leg.hip.rotation.order = 'YZX'));
	/** how far the ankles are out from under the hips: standing, walking */
	const STANCE_OUT = 0.018;
	const WALK_OUT = -0.036;
	const FOOT_OUT = 0.03; // toes turned out (on top of the model's own)
	const out = avatar.legs.map(() => STANCE_OUT); // changes only while the foot is lifted
	const feet: Foot[] = avatar.legs.map(newFoot);
	const lastAnchor: Array<number | null> = avatar.legs.map(() => null);
	// planted feet stay put on the floor while he turns: offsets in his frame
	const lock = avatar.legs.map(() => ({ x: 0, z: 0, yaw: 0 }));
	const legAngles: LegAngles = { hip: 0, knee: 0 };
	const footTurn = new Euler(0, 0, 0, 'YXZ');
	const legTurn = new Quaternion();
	const solved = newFoot();
	const gait = spring(); // how much he walks: 0 standing … ~1.15 brisk
	const run = spring(); // 0 = walking, 1 = running (page changes only)
	let march = 0; // stepping on the spot while turning
	let accel = 0; // smoothed change of speed, for leaning into it
	let lastSpeed = 0;
	// standing: weight on one leg or the other (+1 = on his left leg)
	const weight = spring();
	let weightTarget = 0.6;
	let nextWeightShift = 2 + Math.random() * 3;
	let breathPhase = 0;

	// scripted ways: the companion running in, the hero running out of the page
	type Script = { goal: { x: number; z: number }; speed: number; exit: boolean; run?: boolean; done: () => void };
	let script: Script | null = null;
	let entering = false;

	/** run out of the page to the right; resolves when gone (or after a while) */
	export function exit(): Promise<void> {
		if (reducedMotion || !view.ready) return Promise.resolve();
		return new Promise((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(finish, 1600);
			gestures.stop();
			script = { goal: { x: 0, z: 0 }, speed: RUN_SPEED, exit: true, run: true, done: finish };
		});
	}

	const rest = avatar.arms.map((arm) => ({
		shoulder: arm.shoulder.rotation.clone(),
		elbow: arm.elbow.rotation.clone(),
		wrist: arm.wrist.rotation.clone()
	}));

	// soft contact shadow under the feet, so moving in depth reads as such
	const shadowMaterial = new MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.16, depthWrite: false });
	const shadowGeometry = new CircleGeometry(0.34, 32);
	onDestroy(() => {
		shadowMaterial.dispose();
		shadowGeometry.dispose();
	});
	const shadow = new Mesh(shadowGeometry, shadowMaterial);
	shadow.rotation.x = -Math.PI / 2;
	shadow.scale.set(1, 0.75, 1);
	shadow.position.y = avatar.figure.position.y + 0.005;

	const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
	const damp = (current: number, target: number, rate: number, delta: number) =>
		current + (target - current) * (1 - Math.exp(-rate * delta));
	/** shortest signed angle from a to b */
	const angleTo = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

	/** his body on screen: centre x/y and scale (px per unit at his depth) */
	const figureOnScreen = () => {
		const scale = view.pxPerUnit * (CAMERA_Z / (CAMERA_Z - pos.z));
		const x = view.homeX + toScreenPlane(pos.x, pos.z) * view.pxPerUnit;
		const y = view.homeY - (view.camY + (0 - view.camY) * (CAMERA_Z / (CAMERA_Z - pos.z))) * view.pxPerUnit;
		return { x, y, scale };
	};
	const hitsFigure = (clientX: number, clientY: number) => {
		const f = figureOnScreen();
		return Math.abs(clientX - f.x) < 0.35 * f.scale && Math.abs(clientY - f.y) < 0.95 * f.scale;
	};

	/** wave (a click on him always works, other reasons have a cool-down) */
	function wave(clicked = false) {
		if (reducedMotion || (!clicked && time - lastWave < 4)) return;
		// wave with the arm on the side of the pointer (default: his right hand)
		const f = figureOnScreen();
		const side = pointerClientX !== null && pointerClientX > f.x + 40 ? 1 : -1;
		if (perform('wave', side, clicked)) lastWave = time;
	}

	/** play a gesture; a forced one (from a click) interrupts the current one */
	function perform(kind: GestureKind, side: number, force = false, elevation = 0) {
		if (reducedMotion) return false;
		if (gestures.play(kind, side, elevation)) {
			lastKind = kind;
			return true;
		}
		if (force) {
			gestures.stop();
			queued = { kind, side, elevation };
			return true;
		}
		return false;
	}

	/**
	 * What he does when something is hovered for a moment, depending on what it
	 * is. Not every time: there is a cool-down, the same element is ignored for
	 * a while, sometimes he only looks, and he does not repeat himself.
	 */
	// dev only: play a gesture from the console, e.g. __avatarPlay('think', 1)
	if (import.meta.env.DEV && typeof window !== 'undefined')
		(window as unknown as Record<string, unknown>)[companion ? '__companionPlay' : '__avatarPlay'] = (
			kind: GestureKind,
			side = 1
		) => perform(kind, side, true);
	// dev only: ankle and toe joints in the world, to measure the walk
	if (import.meta.env.DEV && typeof window !== 'undefined' && !companion)
		(window as unknown as Record<string, unknown>).__avatarFeet = () => ({
			speed,
			cycle,
			feet: avatar.legs.map((leg, i) => ({
				ankle: leg.ankle.getWorldPosition(new Vector3()).toArray(),
				toe: leg.toe.getWorldPosition(new Vector3()).toArray(),
				hip: -leg.hip.rotation.x,
				knee: leg.knee.rotation.x,
				pitch: feet[i].pitch,
				stance: feet[i].stance
			}))
		});

	const reactionsFor = (element: Element): GestureKind[] => {
		const rect = element.getBoundingClientRect();
		const text = (element.textContent ?? '').trim();
		if (element.closest('nav, header')) return ['nod'];
		if (element.matches('input, textarea, select')) return ['think', 'nod'];
		if (rect.width * rect.height > 30000) return ['lean', 'point', 'think', 'present']; // cards
		if (!text || rect.width < 56) return ['nod', 'point']; // icons
		return ['present', 'point', 'nod', 'lean']; // buttons and links
	};

	const react = (element: Element) => {
		if (reducedMotion || gestures.busy || time - lastReaction < 5) return;
		if (time - (reactedTo.get(element) ?? -100) < 25) return;
		reactedTo.set(element, time);
		lastReaction = time;
		if (Math.random() < 0.3) return; // just looking is a reaction too
		const options = reactionsFor(element).filter((kind) => kind !== lastKind);
		const kind = options[Math.floor(Math.random() * options.length)] ?? 'nod';
		const rect = element.getBoundingClientRect();
		const f = figureOnScreen();
		const dx = rect.left + rect.width / 2 - f.x;
		const shoulderY = f.y - 0.6 * f.scale;
		const dy = shoulderY - (rect.top + rect.height / 2);
		// arm on the target's side, as seen from his current facing
		const facing = Math.cos(yaw) >= 0 ? 1 : -1;
		const side = Math.sign(dx || 1) * facing;
		perform(kind, side, false, Math.atan2(dy, Math.abs(dx)));
	};

	/** is the pointer over the area he should keep clear of (or a control)? */
	const pointerOnContent = () => {
		if (hovered) return true;
		if (!avoid || pointerClientX === null) return false;
		const r = avoid.getBoundingClientRect();
		return (
			pointerClientX > r.left - 24 &&
			pointerClientX < r.right + 24 &&
			pointerClientY > r.top - 24 &&
			pointerClientY < r.bottom + 24
		);
	};

	/** move a goal out from behind the text, to the side he is on */
	const clearOfText = (goal: { x: number; z: number }) => {
		if (!avoid) return goal;
		const r = avoid.getBoundingClientRect();
		const left = atDepth(toWorld(r.left), goal.z) - BODY_HALF_WIDTH;
		const right = atDepth(toWorld(r.right), goal.z) + BODY_HALF_WIDTH;
		if (goal.x > left && goal.x < right) {
			const mid = (left + right) / 2;
			goal.x = pos.x >= mid ? right : left;
		}
		return goal;
	};

	useTask((delta) => {
		// the first frame can report a negative delta: that would poison the springs (NaN)
		delta = Math.min(Math.max(delta, 0), 0.05);
		if (delta === 0) return;
		time += delta;
		idleTime += delta;
		hoveredTime += delta;
		if (queued && !gestures.busy) {
			const q = queued;
			queued = null;
			perform(q.kind, q.side, false, q.elevation);
		}
		scrollPulse = damp(scrollPulse, 0, 2.5, delta);
		updateView();
		const motion = reducedMotion ? 0 : 1;
		const chatting = $chatOpen;
		if (chatting) talk();
		const attending = pointerOnContent();

		// pointer on the screen plane through his home spot (world units)
		const pointerX = pointerClientX === null ? null : toWorld(pointerClientX);
		const pointerY = (view.homeY - pointerClientY) / view.pxPerUnit;

		// --- where to go. The pointer height picks the depth (higher = further
		// back), its x is projected to that depth. He only sets off when the
		// pointer has rested away from him for a moment, never towards the text
		// or a button, and he never stops behind the text.
		let goal = { x: pos.x, z: pos.z };
		let distance = 0;
		if (entering && view.ready) {
			// come running from outside the right edge and slow down at the spot
			entering = false;
			pos.x = view.right + 1.5;
			speed = lastSpeed = RUN_SPEED;
			gait.x = 1.15;
			run.x = 1;
			yaw = -Math.PI / 2;
			script = {
				goal: { x: 0, z: 0 },
				speed: RUN_SPEED,
				exit: false,
				run: true,
				done: () => setTimeout(() => wave(), 250)
			};
		}
		if (script) {
			walking = true;
			if (script.exit) {
				// keep the depth, head for a point well past the right edge
				goal = { x: atDepth(view.right + 3, pos.z), z: pos.z };
			} else {
				goal = { ...script.goal };
			}
			distance = Math.hypot(goal.x - pos.x, goal.z - pos.z);
			const gone = script.exit && toScreenPlane(pos.x, pos.z) > view.right + 0.65;
			const arrived = !script.exit && distance < 0.06 && speed < 0.15;
			if (gone || arrived) {
				const finished = script;
				script = null;
				walking = false;
				finished.done();
			}
		} else if (walk && !reducedMotion) {
			let target: { x: number; z: number } | null = null;
			if (pointerX !== null && idleTime < RETURN_AFTER && !attending && !chatting) {
				const z = clamp(-pointerY * DEPTH_PER_UNIT, Z_FAR, Z_NEAR);
				target = { x: atDepth(pointerX, z), z };
				goingHome = false;
			} else if (!chatting && (pointerX === null || idleTime >= RETURN_AFTER)) {
				if (Math.hypot(pos.x, pos.z) > 0.05) {
					target = { x: 0, z: 0 }; // nobody around: stroll back home
					goingHome = true;
				}
			} else if (walking && !goingHome) {
				// the pointer went onto the text or a button: stop where he is
				walking = false;
			}

			if (target) {
				const dx = target.x - pos.x;
				const dz = target.z - pos.z;
				const away = Math.hypot(dx, dz);
				farFor = away > START_DISTANCE ? farFor + delta : 0;
				if (!walking && (goingHome || farFor > DWELL)) walking = true;
				if (walking) {
					const keep = goingHome ? 0 : Math.min(STOP_DISTANCE, away);
					goal = { x: target.x - (dx / (away || 1)) * keep, z: target.z - (dz / (away || 1)) * keep };
				}
			} else {
				farFor = 0;
			}
			// stay on the visible floor and out from behind the text
			goal.z = clamp(goal.z, Z_FAR, Z_NEAR);
			goal = clearOfText(goal);
			goal.x = clamp(goal.x, Math.min(0, atDepth(view.minX, goal.z)), Math.max(0, atDepth(view.maxX, goal.z)));
			distance = Math.hypot(goal.x - pos.x, goal.z - pos.z);
			if (walking && distance < 0.04 && speed < 0.15) {
				walking = false;
				goingHome = false;
			}
		} else {
			walking = false;
			pos.x = damp(pos.x, 0, 4, delta);
			pos.z = damp(pos.z, 0, 4, delta);
		}

		// --- attention: hovering a control for a moment -> he points at it
		if (!chatting && hovered && hoveredTime > (companion ? 0.7 : 0.5) && !walking && speed < 0.2) react(hovered);
		// pointer resting somewhere for a while: he gets thoughtful (rarely)
		if (
			!chatting && !hovered && pointerClientX !== null && idleTime > 7 && idleTime < 12 &&
			!walking && !gestures.busy && time - lastIdleThought > 30 && time - lastReaction > 8
		) {
			lastIdleThought = time;
			perform('think', pointerClientX > figureOnScreen().x ? 1 : -1);
		}

		// --- steering: turn towards the goal at a limited rate and walk along the
		// heading, slowing down in sharp turns, so he walks in curves
		if (walking) spin = damp(spin, 0, 3, delta);
		const f = figureOnScreen();
		const lookClientX = pointerClientX;
		let wantedYaw: number;
		if (walking && distance > 0.02) {
			wantedYaw = Math.atan2(goal.x - pos.x, goal.z - pos.z);
		} else {
			// standing: face the camera (the companion: the page), turned a little
			// towards what he is looking at
			const base = companion ? -0.45 : 0;
			const towards = lookClientX === null ? 0 : Math.atan2(lookClientX - f.x, CAMERA_Z * f.scale);
			wantedYaw = spin + base + clamp(towards * 0.4, companion ? -0.4 : -0.35, companion ? 0.5 : 0.35);
		}
		const off = angleTo(yaw, wantedYaw);
		const maxTurn = script?.run ? 10 : script ? 6 : TURN_SPEED;
		turnRate = damp(turnRate, clamp(off * (script?.run ? 8 : 5), -maxTurn, maxTurn), script?.run ? 14 : 9, delta);
		// turn about the planted foot (or between both), not about his centre,
		// and keep planted feet where they are on the floor (they are released
		// and step back under him in the next swing)
		{
			let px = 0;
			let pz = 0;
			let planted = 0;
			feet.forEach((foot, i) => {
				if (!foot.stance) return;
				px += avatar.legs[i].hip.position.x + lock[i].x;
				pz += foot.anchor + lock[i].z;
				planted++;
			});
			const turn = turnRate * delta;
			if (planted) {
				px /= planted;
				pz /= planted;
				const s0 = Math.sin(yaw);
				const c0 = Math.cos(yaw);
				const s1 = Math.sin(yaw + turn);
				const c1 = Math.cos(yaw + turn);
				pos.x += px * c0 + pz * s0 - (px * c1 + pz * s1);
				pos.z += -px * s0 + pz * c0 - (-px * s1 + pz * c1);
				const st = Math.sin(turn);
				const ct = Math.cos(turn);
				feet.forEach((foot, i) => {
					if (!foot.stance) return;
					const qx = avatar.legs[i].hip.position.x + lock[i].x - px;
					const qz = foot.anchor + lock[i].z - pz;
					lock[i].x += qx * ct - qz * st - qx;
					lock[i].z += qx * st + qz * ct - qz;
					lock[i].yaw -= turn;
				});
			}
			yaw += turn;
		}

		const top = script ? script.speed : goingHome ? MAX_SPEED * 0.7 : MAX_SPEED;
		const align = Math.max(0, Math.cos(off)) ** 2;
		const wantedSpeed = walking ? Math.min(top, distance * (script?.run ? 4.2 : 2)) * (script?.exit ? Math.max(align, 0.15) : align) : 0;
		speed = damp(speed, wantedSpeed, wantedSpeed > speed ? (script?.run ? 5 : 3) : script?.run ? 9 : 5, delta);
		accel = damp(accel, (speed - lastSpeed) / Math.max(delta, 1e-4), 6, delta);
		lastSpeed = speed;

		// --- gait. Slower walking = shorter steps and a slower cadence. Setting
		// off, the first step is taken with the leg on the side he turns to;
		// stopping, he finishes the step and brings the feet together.
		const wantedGait = Math.min(1.15, Math.pow(speed / MAX_SPEED, 0.7)) * motion;
		if (gait.x < 0.04 && wantedGait > 0.04) {
			// first step: that leg just lifts off, the other one carries him
			cycle = off >= 0 ? 0.64 : 0.14;
			lastAnchor.fill(null);
		}
		smoothDamp(gait, wantedGait, wantedGait > gait.x ? 0.32 : 0.26, delta);
		if (gait.x < 0.002 && wantedGait === 0) gait.x = gait.v = 0;
		const amount = Math.max(0, gait.x);
		smoothDamp(run, script?.run ? clamp((speed - 1.5) / 0.9, 0, 1) * motion : 0, 0.14, delta);
		if (run.x < 0.002 && run.v <= 0) run.x = run.v = 0;
		const running = clamp(run.x, 0, 1);
		const stride = strideLength(running) * amount;
		let rate = amount > 0.02 ? speed / Math.max(stride, 0.12) : 0;
		if (wantedGait < amount && amount > 0.03) rate = Math.max(rate, 0.85); // settling step
		// little steps on the spot when turning while standing
		let twisted = 0; // how far the planted feet are turned away from under him
		for (const l of lock) twisted = Math.max(twisted, Math.abs(l.yaw) * 0.25, Math.hypot(l.x, l.z));
		// ...or still on the narrow track of the walk
		if (wantedGait === 0) for (const o of out) twisted = Math.max(twisted, (STANCE_OUT - o) * 3);
		const stepping =
			Math.max(clamp(Math.abs(turnRate) * 0.1 - 0.05, 0, 0.3), twisted > 0.07 ? 0.14 : 0) *
			(1 - Math.min(1, amount * 2)) *
			motion;
		march = damp(march, stepping, 6, delta);
		if (march > 0.01) rate = Math.max(rate, 0.95 * Math.min(1, march / 0.08));
		rate = Math.min(rate, 2.2);
		cycle += rate * delta;

		// --- standing: weight on one leg, the other knee relaxed (contrapposto),
		// shifting every few seconds; breathing at an uneven pace
		const still = motion * clamp(1 - amount * 2 - march * 3, 0, 1);
		if (time > nextWeightShift) {
			nextWeightShift = time + 4 + Math.random() * 5;
			if (!gestures.busy && still > 0.9) {
				const side = Math.sign(weightTarget) || 1;
				weightTarget = Math.random() < 0.25 ? side * 0.25 : -side * (0.55 + Math.random() * 0.45);
			}
		}
		smoothDamp(weight, weightTarget * still, 0.75, delta);
		const w = weight.x;
		breathPhase += delta * Math.PI * 2 * (0.23 + 0.04 * Math.sin(time * 0.13) + 0.02 * Math.sin(time * 0.31));
		const breath = Math.sin(breathPhase) * still;

		// --- legs: foot paths, then IK; the body height follows the legs
		const body = gestures.body; // offsets from the previous frame's gesture
		avatar.legs.forEach((leg, i) => {
			const foot = footTarget(geometry, cycle + (leg.side > 0 ? 0 : 0.5), stride, amount, march, running, feet[i]);
			// the free leg: knee forward, heel a little up
			const free = Math.max(0, -w * leg.side);
			foot.z += 0.03 * free;
			foot.y += 0.02 * free;
			foot.pitch += 0.15 * free;
			foot.toe -= 0.15 * free;
			// in the air the feet hang, toes down
			foot.pitch += 0.55 * Math.min(1, body.fy * 7);
		});
		const pelvis =
			pelvisHeight(geometry, feet, cycle, stride, amount, running) -
			geometry.hipY * (1 - Math.cos(body.kn)) - // squat (gestures)
			0.006 * Math.abs(w); // sinking into the hip

		// root motion: the planted foot carries the body
		let progress = 0;
		let planted = 0;
		const carried = feet.map((foot, i) => {
			const last = lastAnchor[i];
			lastAnchor[i] = foot.stance ? foot.anchor : null;
			if (!foot.stance || last === null) return null;
			planted++;
			progress += last - foot.anchor;
			return last - foot.anchor;
		});
		if (planted) progress /= planted;
		else progress = rate * stride * delta; // both feet in the air: he flies on
		// both feet down while the steps get longer or shorter: each one still
		// stays exactly where it is
		carried.forEach((own, i) => {
			if (own !== null) lock[i].z = clamp(lock[i].z + own - progress, -0.2, 0.2);
		});
		pos.x += Math.sin(yaw) * progress;
		pos.z += Math.cos(yaw) * progress;
		avatar.root.position.set(pos.x, 0, pos.z);
		avatar.root.rotation.y = yaw;
		shadow.position.x = pos.x;
		shadow.position.z = pos.z;

		// pelvis: over the standing leg while walking, over the weight leg when
		// standing; the legs lean so the feet stay where they are
		const phase = cycle * Math.PI * 2;
		const pelvisTwist = -(0.09 + 0.06 * running) * amount * Math.cos(phase);
		const shiftX = 0.024 * amount * Math.sin(phase - 0.3) + 0.03 * w;
		const track = STANCE_OUT + (WALK_OUT - STANCE_OUT) * Math.min(1, amount * 1.5);
		avatar.figure.position.x = shiftX;
		avatar.figure.position.y = baseFigureY + pelvis + body.fy;
		avatar.legs.forEach((leg, i) => {
			const foot = feet[i];
			const l = lock[i];
			// a lifted foot lets go of the floor and swings back under him
			if (!foot.stance) {
				const k = 1 - Math.exp(-7 * delta);
				l.x -= l.x * k;
				l.z -= l.z * k;
				l.yaw -= l.yaw * k;
				out[i] += (track - out[i]) * k;
			}
			// where the ankle must be, in the leg's own frame: undo the pelvis
			// shift and twist, and the turn of the leg
			const hx = leg.hip.position.x;
			const fx = hx + leg.side * out[i] + l.x - shiftX;
			const fz = foot.z + l.z;
			const ct = Math.cos(pelvisTwist);
			const st = Math.sin(pelvisTwist);
			const dx = fx * ct - fz * st - hx; // figure space, relative to the hip
			const dz = fx * st + fz * ct;
			const legYaw = leg.side * FOOT_OUT - pelvisTwist + l.yaw;
			const cy = Math.cos(legYaw);
			const sy = Math.sin(legYaw);
			const lx = dx * cy - dz * sy;
			const lz = dx * sy + dz * cy;
			// the leg bends in a plane that leans sideways to the foot
			const drop = geometry.hipY + pelvis - foot.y;
			const side = Math.atan2(lx, drop);
			solved.z = lz;
			solved.y = geometry.hipY + pelvis - Math.hypot(lx, drop);
			solveLeg(geometry, solved, pelvis, legAngles);
			leg.hip.rotation.set(legAngles.hip, legYaw, side);
			leg.knee.rotation.x = legAngles.knee;
			// the foot keeps its own direction and pitch, whatever the leg does
			footTurn.set(foot.pitch, legYaw, 0);
			legTurn.copy(leg.hip.quaternion).multiply(leg.knee.quaternion).invert();
			leg.ankle.quaternion.setFromEuler(footTurn).premultiply(legTurn);
			leg.toe.rotation.x = foot.toe;
		});

		// --- body: the shoulders turn against the pelvis; leaning into the
		// walk, into speeding up and into curves
		const sway = (Math.sin(time * 0.37) * 0.6 + Math.sin(time * 0.61 + 1) * 0.4) * 0.006 * still;
		avatar.figure.rotation.y = pelvisTwist;
		avatar.figure.rotation.z = clamp(-turnRate * speed * 0.05, -0.12, 0.12) + sway;
		// the hip on the swinging side drops a little
		const list = 0.05 * amount * Math.sin(phase - 0.35);
		avatar.pelvis.rotation.z = list + 0.05 * w;
		avatar.torso.scale.set(1 + breath * 0.007, 1 + breath * 0.009, 1 + breath * 0.012);
		const walkPitch =
			// upright: only a hint of lean, so he does not walk bent at the hip
			0.01 * amount + 0.1 * running + clamp(accel * 0.02, -0.02 - 0.06 * running, 0.03) + 0.006 * amount * Math.cos(2 * phase - 0.6);
		const walkRoll = -0.018 * amount * Math.sin(phase - 0.3) - 0.035 * w;
		avatar.torso.rotation.x = walkPitch - breath * 0.006 + body.tx;
		avatar.torso.rotation.z = walkRoll - avatar.pelvis.rotation.z + body.tz;
		avatar.root.rotation.z = 0;

		// --- arms swing against the leg of the same side, a little behind it;
		// the elbow bends as the arm comes forward, later still (overlap)
		avatar.arms.forEach((arm, i) => {
			const r = rest[i];
			const legPhase = cycle + (arm.side > 0 ? 0 : 0.5);
			const swing = Math.cos(Math.PI * 2 * (legPhase - 0.06)); // +1 = arm back
			const fold = (1 + Math.cos(Math.PI * 2 * (legPhase - 0.64))) / 2;
			const idle = time + i * 2.1;
			const drift = (Math.sin(idle * 0.53) * 0.6 + Math.sin(idle * 0.29 + 1.3) * 0.4) * still;
			arm.shoulder.rotation.set(
				r.shoulder.x + amount * ((0.34 + 0.16 * running) * swing + 0.05 + 0.2 * running) + drift * 0.03,
				r.shoulder.y,
				r.shoulder.z + arm.side * ((0.05 + 0.05 * running) * amount + 0.012 * breath + 0.01 * drift + 0.02 * Math.max(0, w * arm.side))
			);
			arm.elbow.rotation.set(r.elbow.x - amount * (0.06 + 0.3 * fold + 1.35 * running) + drift * 0.04, r.elbow.y, r.elbow.z);
			arm.wrist.rotation.copy(r.wrist);
		});
		gestures.apply(avatar, delta);

		// --- look: at the hovered control or the pointer, from his head's position
		// on screen; while scrolling he glances along; with nothing to look at,
		// back at the visitor. Turning, the head leads, then the torso, then
		// the hips and feet.
		let lookYaw = 0;
		let lookPitch = scrollPulse * 0.25; // scrolling down: glance down
		const headX = f.x;
		const headY = f.y - 0.75 * f.scale;
		let lookAtX: number | null = pointerClientX;
		let lookAtY = pointerClientY;
		if (hovered && hoveredTime > 0.15) {
			const r = hovered.getBoundingClientRect();
			lookAtX = r.left + r.width / 2;
			lookAtY = r.top + r.height / 2;
		}
		if (lookAtX !== null && idleTime < 12) {
			const reach = CAMERA_Z * f.scale; // pixels to the viewer, as an angle reference
			const worldAngle = Math.atan2(lookAtX - headX, reach * 0.7);
			lookYaw = clamp(angleTo(yaw, worldAngle * 1.3), -0.75, 0.75) * (1 - amount * 0.5);
			lookPitch += clamp(Math.atan2(headY - lookAtY, reach * 0.8) * -1, -0.35, 0.35) * (1 - amount * 0.5);
		} else {
			// nobody around: look back at the visitor, with a slow glance now and then
			lookYaw = angleTo(yaw, 0) * 0.6 + (Math.sin(time * 0.23) * 0.7 + Math.sin(time * 0.11 + 2) * 0.3) * 0.25 * motion;
		}
		const lead = clamp(off, -0.7, 0.7) * motion;
		smoothDamp(headYaw, clamp(lookYaw + lead * 0.6, -0.9, 0.9), 0.15, delta);
		smoothDamp(headPitch, lookPitch, 0.2, delta);
		smoothDamp(torsoYaw, lookYaw * 0.25 + lead * 0.3, 0.45, delta);
		// shoulders against the pelvis; the head is kept steady against both
		const counter = -pelvisTwist * 1.6;
		avatar.torso.rotation.y = torsoYaw.x + counter + body.ty;
		avatar.head.rotation.set(
			headPitch.x - walkPitch * 0.7 + breath * 0.004 + body.hx,
			headYaw.x - torsoYaw.x - counter - pelvisTwist + body.hy,
			-walkRoll * 0.7 + body.hz
		);
	});
</script>

<svelte:window onpointermove={onPointerMove} onpointerup={onPointerUp} onpointercancel={() => (dragging = false)} />

<T.PerspectiveCamera makeDefault position={[0, 0, CAMERA_Z]} fov={24} />

<!-- dimmer light from the right, so the left side of the figure falls into shadow -->
<T.HemisphereLight args={['#ffffff', '#d9d6d2', isLight ? 0.8 : 0.9]} />
<T.DirectionalLight position={[3.5, 2.5, 2.5]} intensity={1.6} color="#fff6ee" />
<T.DirectionalLight position={[-3, 1.5, 2]} intensity={0.12} color="#f4f6ff" />
<T.DirectionalLight position={[1, 2.5, -4]} intensity={0.5} color="#ffffff" />

<T is={avatar.root} />
<T is={shadow} visible={isLight && !companion} />
