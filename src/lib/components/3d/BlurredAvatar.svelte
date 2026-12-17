<script lang="ts">
	import { T, useTask, useThrelte } from '@threlte/core';
	import { mode } from 'mode-watcher';
	import { onDestroy, onMount } from 'svelte';
	import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
	import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
	import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
	import { CircleGeometry, Mesh, MeshBasicMaterial, NoToneMapping, PerspectiveCamera } from 'three';
	import { buildAvatar } from './avatar';
	import { createBlurPasses } from './blur-pass';
	import { bob, legPose } from './gait';
	import { createGestures, type GestureKind } from './gestures';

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
	const STRIDE = 1.3; // distance covered by one full gait cycle (two steps)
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
	const view = { pxPerUnit: 1, homeX: 0, homeY: 0, camX: 0, camY: 0, minX: -1, maxX: 1, right: 1, ready: false };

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
			// first click: wave; clicking again right after: a happy little hop
			if (time - lastClick < 2.5) perform('hop', 1, true);
			else wave(true);
			lastClick = time;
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
	let amount = 0; // 0 = standing, 1 = full walk
	let cycle = 0; // gait cycle position, 1 = two steps
	let yaw = companion ? -0.45 : 0; // 0 = facing the camera
	let turnRate = 0;
	let lastWave = -100;
	let lastReaction = -100;
	let lastKind: GestureKind | null = null;
	let lastClick = -100;
	let lastIdleThought = 0;
	const reactedTo = new WeakMap<Element, number>();
	let queued: { kind: GestureKind; side: number; elevation: number } | null = null;
	// head / torso turn, smoothed separately so gestures can add on top
	let headYaw = 0;
	let headPitch = 0;
	let torsoYaw = 0;

	// scripted walks: the companion walking in, the hero walking out of the page
	type Script = { goal: { x: number; z: number }; speed: number; exit: boolean; done: () => void };
	let script: Script | null = null;
	let entering = false;

	/** walk out of the page to the right; resolves when gone (or after a while) */
	export function exit(): Promise<void> {
		if (reducedMotion || !view.ready) return Promise.resolve();
		return new Promise((resolve) => {
			const finish = () => {
				clearTimeout(timer);
				resolve();
			};
			const timer = setTimeout(finish, 1600);
			gestures.stop();
			script = { goal: { x: 0, z: 0 }, speed: 2.6, exit: true, done: finish };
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
		delta = Math.min(delta, 0.05);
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
			// start just outside the right edge, facing left, and walk to the spot
			entering = false;
			pos.x = view.right + 0.9;
			yaw = -Math.PI / 2;
			script = {
				goal: { x: 0, z: 0 },
				speed: 1.15,
				exit: false,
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
			const gone = script.exit && toScreenPlane(pos.x, pos.z) > view.right + 0.75;
			const arrived = !script.exit && distance < 0.04 && speed < 0.15;
			if (gone || arrived) {
				const finished = script;
				script = null;
				walking = false;
				finished.done();
			}
		} else if (walk && !reducedMotion) {
			let target: { x: number; z: number } | null = null;
			if (pointerX !== null && idleTime < RETURN_AFTER && !attending) {
				const z = clamp(-pointerY * DEPTH_PER_UNIT, Z_FAR, Z_NEAR);
				target = { x: atDepth(pointerX, z), z };
				goingHome = false;
			} else if (pointerX === null || idleTime >= RETURN_AFTER) {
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
		if (hovered && hoveredTime > (companion ? 0.7 : 0.5) && !walking && speed < 0.2) react(hovered);
		// pointer resting somewhere for a while: he gets thoughtful (rarely)
		if (
			!hovered && pointerClientX !== null && idleTime > 7 && idleTime < 12 &&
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
		const maxTurn = script ? 6 : TURN_SPEED;
		turnRate = damp(turnRate, clamp(off * 5, -maxTurn, maxTurn), 9, delta);
		yaw += turnRate * delta;

		const top = script ? script.speed : goingHome ? MAX_SPEED * 0.7 : MAX_SPEED;
		const align = Math.max(0, Math.cos(off)) ** 2;
		const wantedSpeed = walking ? Math.min(top, distance * 2) * (script?.exit ? Math.max(align, 0.15) : align) : 0;
		speed = damp(speed, wantedSpeed, wantedSpeed > speed ? 3 : 5, delta);
		pos.x += Math.sin(yaw) * speed * delta;
		pos.z += Math.cos(yaw) * speed * delta;
		avatar.root.position.set(pos.x, 0, pos.z);
		avatar.root.rotation.y = yaw;
		shadow.position.x = pos.x;
		shadow.position.z = pos.z;

		// gait: walking speed, plus little steps when turning on the spot
		const stepping = clamp(Math.abs(turnRate) * 0.12, 0, 0.3) * motion;
		amount = damp(amount, Math.max(clamp(speed / (MAX_SPEED * 0.55), 0, 1), stepping), 7, delta);
		const body = gestures.body; // offsets from the previous frame's gesture
		cycle += (speed / STRIDE + Math.abs(turnRate) * 0.12) * delta;

		// --- legs from the gait curves (right leg half a cycle ahead)
		const poses = avatar.legs.map((leg) => {
			const pose = legPose(cycle + (leg.side > 0 ? 0 : 0.5));
			leg.hip.rotation.x = -pose.hip * amount - body.kn;
			leg.knee.rotation.x = pose.knee * amount + body.kn * 2;
			leg.ankle.rotation.x = -pose.ankle * amount - body.kn;
			return pose;
		});

		// --- body: pelvis bobs and rotates with the legs, shoulders counter-rotate,
		// lean into the walk and into turns. Standing: breathing, weight shift.
		const still = motion * (1 - amount);
		const breath = Math.sin(time * 1.5) * still;
		const pelvisTwist = Math.sin(cycle * Math.PI * 2) * 0.07 * amount;
		avatar.figure.position.y =
			baseFigureY + bob(cycle) * 0.016 * amount - 0.012 * amount - 0.82 * (1 - Math.cos(body.kn)) + body.fy;
		avatar.figure.position.x =
			Math.sin(cycle * Math.PI * 2) * 0.012 * amount + Math.sin(time * 0.31) * 0.012 * still;
		avatar.figure.rotation.y = pelvisTwist;
		avatar.figure.rotation.z = clamp(-turnRate * speed * 0.05, -0.12, 0.12);
		avatar.torso.scale.set(1 + breath * 0.008, 1 + breath * 0.01, 1 + breath * 0.012);
		avatar.torso.rotation.x = 0.06 * amount + bob(cycle) * 0.01 * amount + body.tx;
		avatar.torso.rotation.z = Math.sin(cycle * Math.PI * 2) * 0.02 * amount + body.tz;
		avatar.root.rotation.z = Math.sin(time * 0.6) * 0.015 * still;

		// --- arms swing against the leg of the same side, elbows bend more in front
		avatar.arms.forEach((arm, i) => {
			const idle = time * 1.5 + i * 0.9;
			const sameLeg = poses[avatar.legs.findIndex((leg) => leg.side === arm.side)];
			const swing = (sameLeg.hip - 0.14) * 0.75 * amount; // leg forward -> arm back
			const forward = Math.max(0, -swing);
			const r = rest[i];
			arm.shoulder.rotation.set(
				r.shoulder.x + Math.sin(idle) * 0.04 * still + swing,
				r.shoulder.y,
				r.shoulder.z + Math.sin(idle * 0.7) * 0.03 * still + arm.side * 0.04 * amount
			);
			arm.elbow.rotation.set(
				r.elbow.x + Math.sin(idle + 0.5) * 0.05 * still - (0.2 + forward * 1.1) * amount,
				r.elbow.y,
				r.elbow.z
			);
			arm.wrist.rotation.copy(r.wrist);
		});
		gestures.apply(avatar, delta);

		// --- look: at the hovered control or the pointer, from his head's position
		// on screen; while scrolling he glances along; with nothing to look at,
		// back at the visitor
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
			lookYaw = clamp(angleTo(yaw, worldAngle * 1.3), -0.75, 0.75) * (1 - amount * 0.55);
			lookPitch += clamp(Math.atan2(headY - lookAtY, reach * 0.8) * -1, -0.35, 0.35) * (1 - amount * 0.5);
		} else {
			// nobody around: look back at the visitor, with a slow glance now and then
			lookYaw = angleTo(yaw, 0) * 0.6 + Math.sin(time * 0.23) * 0.25 * motion;
		}
		lookYaw -= pelvisTwist;
		headYaw = damp(headYaw, lookYaw, 3.5, delta);
		headPitch = damp(headPitch, lookPitch - bob(cycle) * 0.012 * amount, 3.5, delta);
		torsoYaw = damp(torsoYaw, lookYaw * 0.25 - pelvisTwist * 1.6, 3.5, delta);
		avatar.head.rotation.set(headPitch + body.hx, headYaw + body.hy, body.hz);
		avatar.torso.rotation.y = torsoYaw + body.ty;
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
