<script lang="ts">
	import { T, useTask, useThrelte } from '@threlte/core';
	import { mode } from 'mode-watcher';
	import { onDestroy } from 'svelte';
	import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
	import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
	import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
	import { CircleGeometry, Mesh, MeshBasicMaterial, NoToneMapping, PerspectiveCamera } from 'three';
	import { buildAvatar } from './avatar';
	import { createBlurPasses } from './blur-pass';
	import { bob, legPose } from './gait';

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

	// walking, in world units (the figure is 1.86 tall). He walks on a floor
	// plane: x = left/right, z = towards the camera (+) or away from it (-).
	const START_DISTANCE = 1.15; // the target must be this far away before he sets off
	const STOP_DISTANCE = 0.7; // ...and he stops this far from it
	const EDGE_MARGIN = 0.5; // keep the (blurred) figure inside the canvas
	const Z_NEAR = 1.0; // closest to the camera
	const Z_FAR = -2.6; // furthest away
	const DEPTH_PER_UNIT = 1.4; // pointer height above his centre -> distance back
	const MAX_SPEED = 1.25; // units per second
	const STRIDE = 1.3; // distance covered by one full gait cycle (two steps)
	const TURN_SPEED = 3.2; // max. turning speed, rad/s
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
	const view = { pxPerUnit: 1, homeX: 0, homeY: 0, camX: 0, minX: -1, maxX: 1 };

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
			view.camX = (canvasRect.left + canvasRect.width / 2 - view.homeX) / ppu;
			cam.position.set(
				view.camX,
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
	const pos = { x: 0, z: 0 };
	let speed = 0;
	let walking = false;
	let goingHome = false;
	let amount = 0; // 0 = standing, 1 = full walk
	let cycle = 0; // gait cycle position, 1 = two steps
	let yaw = 0; // 0 = facing the camera
	let turnRate = 0;

	const rest = avatar.arms.map((arm) => ({
		shoulderX: arm.shoulder.rotation.x,
		shoulderZ: arm.shoulder.rotation.z,
		elbowX: arm.elbow.rotation.x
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
	/** perspective: world x at depth z that appears where x0 appears at depth 0 */
	const atDepth = (x0: number, z: number) => view.camX + (x0 - view.camX) * ((CAMERA_Z - z) / CAMERA_Z);

	useTask((delta) => {
		delta = Math.min(delta, 0.05);
		time += delta;
		idleTime += delta;
		updateView();
		const motion = reducedMotion ? 0 : 1;

		// pointer on the screen plane through his home spot (world units)
		const pointerX = pointerClientX === null ? null : (pointerClientX - view.homeX) / view.pxPerUnit;
		const pointerY = (view.homeY - pointerClientY) / view.pxPerUnit;

		// --- where to go: pointer height chooses the depth (higher = further back),
		// pointer x is projected to that depth
		let goal = { x: pos.x, z: pos.z };
		let distance = 0;
		if (walk && !reducedMotion) {
			let target: { x: number; z: number } | null = null;
			if (pointerX !== null && idleTime < RETURN_AFTER) {
				const z = clamp(-pointerY * DEPTH_PER_UNIT, Z_FAR, Z_NEAR);
				target = { x: atDepth(pointerX, z), z };
				goingHome = false;
			} else if (Math.hypot(pos.x, pos.z) > 0.05) {
				target = { x: 0, z: 0 }; // nobody around: stroll back home
				goingHome = true;
			}
			if (target) {
				const dx = target.x - pos.x;
				const dz = target.z - pos.z;
				const away = Math.hypot(dx, dz);
				if (!walking && (goingHome || away > START_DISTANCE)) walking = true;
				if (walking) {
					const keep = goingHome ? 0 : Math.min(STOP_DISTANCE, away);
					goal = { x: target.x - (dx / (away || 1)) * keep, z: target.z - (dz / (away || 1)) * keep };
				}
			}
			// stay inside the visible floor
			goal.z = clamp(goal.z, Z_FAR, Z_NEAR);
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

		// --- steering: turn towards the goal at a limited rate and walk along the
		// heading, slowing down in sharp turns, so he walks in curves
		if (walking) spin = damp(spin, 0, 3, delta);
		let wantedYaw: number;
		if (walking && distance > 0.02) {
			wantedYaw = Math.atan2(goal.x - pos.x, goal.z - pos.z);
		} else {
			// standing: face the camera, turned a little towards the pointer
			const towards = pointerX === null ? 0 : Math.atan2(atDepth(pointerX, pos.z) - pos.x, CAMERA_Z - pos.z);
			wantedYaw = spin + clamp(towards * 0.35, -0.35, 0.35);
		}
		const off = angleTo(yaw, wantedYaw);
		turnRate = damp(turnRate, clamp(off * 5, -TURN_SPEED, TURN_SPEED), 9, delta);
		yaw += turnRate * delta;

		const top = goingHome ? MAX_SPEED * 0.7 : MAX_SPEED;
		const align = Math.max(0, Math.cos(off)) ** 2;
		const wantedSpeed = walking ? Math.min(top, distance * 2) * align : 0;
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
		cycle += (speed / STRIDE + Math.abs(turnRate) * 0.12) * delta;

		// --- legs from the gait curves (right leg half a cycle ahead)
		const poses = avatar.legs.map((leg) => {
			const pose = legPose(cycle + (leg.side > 0 ? 0 : 0.5));
			leg.hip.rotation.x = -pose.hip * amount;
			leg.knee.rotation.x = pose.knee * amount;
			leg.ankle.rotation.x = -pose.ankle * amount;
			return pose;
		});

		// --- body: pelvis bobs and rotates with the legs, shoulders counter-rotate,
		// lean into the walk and into turns
		const breath = Math.sin(time * 1.5) * motion * (1 - amount);
		const pelvisTwist = Math.sin(cycle * Math.PI * 2) * 0.07 * amount;
		avatar.figure.position.y = baseFigureY + bob(cycle) * 0.016 * amount - 0.012 * amount;
		avatar.figure.position.x = Math.sin(cycle * Math.PI * 2) * 0.012 * amount;
		avatar.figure.rotation.y = pelvisTwist;
		avatar.figure.rotation.z = clamp(-turnRate * speed * 0.05, -0.12, 0.12);
		avatar.torso.scale.set(1 + breath * 0.008, 1 + breath * 0.01, 1 + breath * 0.012);
		avatar.torso.rotation.x = 0.06 * amount + bob(cycle) * 0.01 * amount;
		avatar.torso.rotation.z = Math.sin(cycle * Math.PI * 2) * 0.02 * amount;
		avatar.root.rotation.z = Math.sin(time * 0.6) * 0.015 * motion * (1 - amount);

		// --- arms swing against the leg of the same side, elbows bend more in front
		avatar.arms.forEach((arm, i) => {
			const idle = time * 1.5 + i * 0.9;
			const still = motion * (1 - amount);
			const sameLeg = poses[avatar.legs.findIndex((leg) => leg.side === arm.side)];
			const swing = (sameLeg.hip - 0.14) * 0.75 * amount; // leg forward -> arm back
			const forward = Math.max(0, -swing);
			arm.shoulder.rotation.x = rest[i].shoulderX + Math.sin(idle) * 0.04 * still + swing;
			arm.shoulder.rotation.z = rest[i].shoulderZ + Math.sin(idle * 0.7) * 0.03 * still + arm.side * 0.04 * amount;
			arm.elbow.rotation.x =
				rest[i].elbowX + Math.sin(idle + 0.5) * 0.05 * still - (0.2 + forward * 1.1) * amount;
		});

		// --- look at the pointer: the head turns most, the upper body follows a bit
		let lookYaw = -pelvisTwist;
		let lookPitch = 0;
		if (pointerX !== null) {
			const worldAngle = Math.atan2(atDepth(pointerX, pos.z) - pos.x, CAMERA_Z - pos.z);
			const towards = angleTo(yaw, worldAngle * 1.4);
			lookYaw = clamp(towards, -0.7, 0.7) * (1 - amount * 0.55) - pelvisTwist;
			lookPitch = clamp(-(pointerY - 0.55) * 0.18, -0.3, 0.3) * (1 - amount * 0.5);
		}
		avatar.head.rotation.y = damp(avatar.head.rotation.y, lookYaw, 3.5, delta);
		avatar.head.rotation.x = damp(avatar.head.rotation.x, lookPitch - bob(cycle) * 0.012 * amount, 3.5, delta);
		avatar.torso.rotation.y = damp(avatar.torso.rotation.y, lookYaw * 0.25 - pelvisTwist * 1.6, 3.5, delta);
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

<T is={shadow} visible={isLight} />
