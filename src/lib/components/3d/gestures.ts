/**
 * Arm gestures layered on top of the base pose (idle or walking): a wave and
 * pointing at something. One gesture at a time, blended in and out smoothly.
 */
import type { Avatar } from './avatar';

export type GestureKind = 'wave' | 'point';

type Gesture = {
	kind: GestureKind;
	/** which arm: +1 = the arm on his left (screen right when he faces us) */
	side: number;
	duration: number;
	/** for point: angle above (+) or below (-) shoulder height, radians */
	elevation: number;
	time: number;
};

const DURATION: Record<GestureKind, number> = { wave: 1.9, point: 1.6 };

const smooth = (t: number) => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export const createGestures = () => {
	let current: Gesture | null = null;

	return {
		get busy() {
			return current !== null;
		},
		play(kind: GestureKind, side: number, elevation = 0) {
			if (current) return false;
			current = { kind, side, elevation, duration: DURATION[kind], time: 0 };
			return true;
		},
		/** call after the base pose has been set */
		apply(avatar: Avatar, delta: number) {
			if (!current) return;
			const g = current;
			g.time += delta;
			if (g.time >= g.duration) {
				current = null;
				return;
			}
			const weight = smooth(Math.min(1, g.time / 0.35, (g.duration - g.time) / 0.4));
			const arm = avatar.arms.find((a) => a.side === g.side);
			if (!arm) return;
			const s = g.side;

			let shoulder: [number, number, number];
			let elbow: [number, number, number];
			let wrist: [number, number, number];
			if (g.kind === 'wave') {
				// upper arm out to the side, forearm up, hand waving from the elbow
				const swing = Math.sin(g.time * 10);
				shoulder = [-0.25, 0, s * 1.3];
				elbow = [0, 0, s * (1.5 + swing * 0.32)];
				wrist = [0, s * 0.3, s * swing * 0.18];
			} else {
				// arm stretched out sideways and a bit forward towards the target
				const raise = Math.min(2.3, Math.max(0.75, 1.45 + g.elevation));
				shoulder = [-0.5, 0, s * raise];
				elbow = [-0.08, 0, s * 0.06];
				wrist = [0, 0, 0];
			}

			arm.shoulder.rotation.set(
				lerp(arm.shoulder.rotation.x, shoulder[0], weight),
				lerp(arm.shoulder.rotation.y, shoulder[1], weight),
				lerp(arm.shoulder.rotation.z, shoulder[2], weight)
			);
			arm.elbow.rotation.set(
				lerp(arm.elbow.rotation.x, elbow[0], weight),
				lerp(arm.elbow.rotation.y, elbow[1], weight),
				lerp(arm.elbow.rotation.z, elbow[2], weight)
			);
			arm.wrist.rotation.set(
				lerp(arm.wrist.rotation.x, wrist[0], weight),
				lerp(arm.wrist.rotation.y, wrist[1], weight),
				lerp(arm.wrist.rotation.z, wrist[2], weight)
			);
		}
	};
};
