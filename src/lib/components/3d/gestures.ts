/**
 * Gestures layered on top of the base pose (idle or walking). Each gesture is
 * a set of keyframed tracks (time in seconds -> angle) with anticipation,
 * overshoot and follow-through, so the motion feels alive instead of
 * snapping from pose to pose. One gesture at a time, blended in and out.
 *
 * Arm angles (per arm, `s` = side, +1 = his left arm):
 *   shoulder.x  − = arm forward        shoulder.z  s·+ = arm out to the side
 *   shoulder.y  s·+ = arm swings out    elbow.x     − = forearm bends forward
 *   elbow.z     s·+ = forearm folds up  wrist.y/z   twist / sideways flex
 * Body offsets are added to the pose: t* = torso, h* = head, fy = whole figure
 * up/down, kn = knee bend of both legs (squat, radians at the hip).
 */
import type { Avatar } from './avatar';

export type GestureKind = 'wave' | 'point' | 'present' | 'nod' | 'lean' | 'think' | 'hop';

type Key = [number, number];
type ArmTracks = Partial<Record<'sx' | 'sy' | 'sz' | 'ex' | 'ez' | 'wy' | 'wz', Key[]>>;
type BodyTracks = Partial<Record<'tx' | 'ty' | 'tz' | 'hx' | 'hy' | 'hz' | 'fy' | 'kn', Key[]>>;
type Spec = { duration: number; main?: ArmTracks; other?: ArmTracks; body?: BodyTracks };

export type BodyOffsets = Record<'tx' | 'ty' | 'tz' | 'hx' | 'hy' | 'hz' | 'fy' | 'kn', number>;

/** smooth (Catmull-Rom) interpolation through keys; holds the end values */
const sample = (keys: Key[], t: number) => {
	if (t <= keys[0][0]) return keys[0][1];
	const last = keys[keys.length - 1];
	if (t >= last[0]) return last[1];
	let i = 0;
	while (keys[i + 1][0] < t) i++;
	const [t1, p1] = keys[i];
	const [t2, p2] = keys[i + 1];
	const p0 = keys[Math.max(0, i - 1)][1];
	const p3 = keys[Math.min(keys.length - 1, i + 2)][1];
	const u = (t - t1) / (t2 - t1 || 1);
	const u2 = u * u;
	const u3 = u2 * u;
	return (
		0.5 *
		(2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
	);
};

/** a bell-shaped envelope between a and b with soft edges */
const window_ = (t: number, a: number, b: number, edge = 0.18) => {
	if (t <= a || t >= b) return 0;
	const rise = Math.min(1, (t - a) / edge, (b - t) / edge);
	return rise * rise * (3 - 2 * rise);
};

/** extra motion that is easier to write as a function than as keys */
type Extra = (t: number, out: { main: Record<string, number>; other: Record<string, number>; body: BodyOffsets }) => void;

const build = (kind: GestureKind, elevation: number): { spec: Spec; extra?: Extra } => {
	switch (kind) {
		case 'wave': {
			// hand comes up with a little swing, waves from the elbow with the
			// wrist lagging behind, then drops back and settles
			return {
				spec: {
					duration: 2.3,
					main: {
						sx: [[0, 0.03], [0.12, 0.12], [0.36, -0.38], [0.5, -0.24], [1.7, -0.26], [2.0, 0.02], [2.3, 0.03]],
						sz: [[0, 0.15], [0.12, 0.06], [0.38, 1.5], [0.52, 1.28], [1.7, 1.3], [1.98, 0.45], [2.15, 0.08], [2.3, 0.15]],
						ex: [[0, -0.16], [0.15, -0.3], [0.4, -0.05], [1.7, -0.08], [2.0, -0.25], [2.3, -0.16]],
						ez: [[0, 0.04], [0.15, 0.1], [0.42, 1.75], [0.55, 1.5], [1.7, 1.5], [2.0, 0.3], [2.3, 0.04]],
						wy: [[0, 0.15], [0.4, 0.45], [1.7, 0.45], [2.1, 0.15]]
					},
					body: {
						tz: [[0, 0], [0.4, -0.045], [1.7, -0.04], [2.2, 0]],
						hz: [[0, 0], [0.45, 0.09], [1.6, 0.07], [2.2, 0]],
						hx: [[0, 0], [0.3, 0.06], [0.55, -0.04], [0.9, 0], [2.3, 0]]
					}
				},
				extra: (t, o) => {
					const w = window_(t, 0.45, 1.75, 0.2);
					const phase = (t - 0.45) * Math.PI * 2 * 2.4;
					const decay = 1 - (t - 0.45) * 0.25;
					o.main.ez += Math.sin(phase) * 0.36 * w * decay;
					o.main.wz += Math.sin(phase - 0.9) * 0.28 * w * decay; // follow-through
					o.body.hy += Math.sin(phase) * 0.02 * w;
				}
			};
		}
		case 'point': {
			// cock the arm, shoot it out with an overshoot, two little "there!" jabs
			const raise = Math.min(2.2, Math.max(0.8, 1.35 + elevation));
			return {
				spec: {
					duration: 1.9,
					main: {
						sx: [[0, 0.03], [0.12, 0.16], [0.32, -0.72], [0.45, -0.55], [1.3, -0.55], [1.62, -0.08], [1.9, 0.03]],
						sz: [[0, 0.15], [0.12, 0.08], [0.32, raise + 0.16], [0.46, raise], [1.3, raise], [1.62, 0.35], [1.9, 0.15]],
						ex: [[0, -0.16], [0.12, -0.6], [0.32, -0.02], [0.45, -0.1], [1.3, -0.1], [1.6, -0.35], [1.9, -0.16]],
						ez: [[0, 0.04], [0.32, 0.04], [1.9, 0.04]]
					},
					body: {
						ty: [[0, 0], [0.35, 0.16], [1.3, 0.14], [1.8, 0]],
						tz: [[0, 0], [0.35, -0.03], [1.3, -0.03], [1.8, 0]]
					}
				},
				extra: (t, o) => {
					const jab = Math.max(0, Math.sin(((t - 0.55) / 0.22) * Math.PI)) * window_(t, 0.55, 1.0, 0.01);
					o.main.sx -= jab * 0.13;
					o.main.ex += jab * 0.12;
					o.body.hx += jab * 0.07;
				}
			};
		}
		case 'present': {
			// open-palm sweep from in front of the body out towards the target
			return {
				spec: {
					duration: 2.1,
					main: {
						sx: [[0, 0.03], [0.18, -0.25], [0.55, -0.72], [0.68, -0.66], [1.45, -0.66], [1.8, -0.1], [2.1, 0.03]],
						sy: [[0, 0], [0.18, -0.55], [0.55, 0.05], [0.68, -0.02], [1.45, -0.02], [1.8, 0], [2.1, 0]],
						sz: [[0, 0.15], [0.18, 0.12], [0.55, 0.95], [0.68, 0.86], [1.45, 0.86], [1.8, 0.25], [2.1, 0.15]],
						ex: [[0, -0.16], [0.18, -1.05], [0.55, -0.32], [0.68, -0.4], [1.45, -0.4], [1.8, -0.3], [2.1, -0.16]],
						wy: [[0, 0.15], [0.55, 1.1], [1.45, 1.1], [1.9, 0.15]]
					},
					body: {
						tx: [[0, 0], [0.55, 0.06], [1.45, 0.05], [2.0, 0]],
						ty: [[0, 0], [0.55, 0.14], [1.45, 0.12], [2.0, 0]],
						hz: [[0, 0], [0.6, 0.07], [1.4, 0.06], [2.0, 0]]
					}
				}
			};
		}
		case 'nod': {
			// friendly double nod, the upper body dips a little with it
			return {
				spec: {
					duration: 1.3,
					body: {
						hx: [[0, 0], [0.16, 0.2], [0.34, -0.04], [0.52, 0.15], [0.72, -0.02], [0.95, 0], [1.3, 0]],
						tx: [[0, 0], [0.2, 0.035], [0.55, 0.03], [0.95, 0], [1.3, 0]],
						kn: [[0, 0], [0.2, 0.07], [0.55, 0.05], [0.9, 0], [1.3, 0]]
					}
				}
			};
		}
		case 'lean': {
			// curious: leans towards it, head tilted, hands behind the back
			const back: ArmTracks = {
				sx: [[0, 0.03], [0.5, 0.22], [1.9, 0.2], [2.4, 0.03]],
				sz: [[0, 0.15], [0.5, 0.1], [1.9, 0.1], [2.4, 0.15]],
				ex: [[0, -0.16], [0.5, -0.4], [1.9, -0.4], [2.4, -0.16]]
			};
			return {
				spec: {
					duration: 2.4,
					main: back,
					other: back,
					body: {
						tx: [[0, 0], [0.5, 0.13], [1.9, 0.12], [2.4, 0]],
						tz: [[0, 0], [0.5, 0.05], [1.9, 0.05], [2.4, 0]],
						hz: [[0, 0], [0.55, 0.17], [1.1, 0.12], [1.5, 0.17], [2.0, 0.1], [2.4, 0]],
						hx: [[0, 0], [0.5, 0.05], [1.9, 0.05], [2.4, 0]],
						kn: [[0, 0], [0.5, 0.08], [1.9, 0.08], [2.4, 0]]
					}
				}
			};
		}
		case 'think': {
			// hand to the chin, a little tap, head tilted while considering
			return {
				spec: {
					duration: 2.7,
					main: {
						sx: [[0, 0.03], [0.15, 0.1], [0.5, -0.95], [0.62, -0.88], [2.1, -0.88], [2.5, -0.05], [2.7, 0.03]],
						sz: [[0, 0.15], [0.5, 0.32], [2.1, 0.32], [2.7, 0.15]],
						sy: [[0, 0], [0.5, -0.35], [2.1, -0.35], [2.7, 0]],
						ex: [[0, -0.16], [0.15, -0.3], [0.5, -2.3], [0.62, -2.2], [2.1, -2.2], [2.5, -0.4], [2.7, -0.16]]
					},
					other: {
						sx: [[0, 0.03], [0.5, -0.35], [2.1, -0.35], [2.7, 0.03]],
						sy: [[0, 0], [0.5, -0.5], [2.1, -0.5], [2.7, 0]],
						ex: [[0, -0.16], [0.5, -1.45], [2.1, -1.45], [2.7, -0.16]]
					},
					body: {
						hx: [[0, 0], [0.6, 0.1], [2.1, 0.08], [2.6, 0]],
						hz: [[0, 0], [0.6, -0.12], [2.1, -0.1], [2.6, 0]]
					}
				},
				extra: (t, o) => {
					const w = window_(t, 0.75, 1.85, 0.1);
					o.main.ex += Math.sin((t - 0.75) * 16) * 0.07 * w; // tapping the chin
				}
			};
		}
		case 'hop': {
			// small excited hop: squat, jump, land with the arms swinging up
			const arm: ArmTracks = {
				sx: [[0, 0.03], [0.18, 0.35], [0.4, -0.55], [0.6, -0.2], [0.78, 0.2], [0.95, -0.4], [1.2, 0.03]],
				sz: [[0, 0.15], [0.4, 0.4], [0.95, 0.35], [1.3, 0.15]],
				ex: [[0, -0.16], [0.18, -0.3], [0.4, -1.3], [0.7, -1.1], [0.95, -1.2], [1.3, -0.16]]
			};
			return {
				spec: {
					duration: 1.35,
					main: arm,
					other: arm,
					body: {
						kn: [[0, 0], [0.2, 0.36], [0.32, 0], [0.48, 0.04], [0.56, 0.24], [0.68, 0], [0.84, 0.05], [0.92, 0.12], [1.1, 0], [1.35, 0]],
						fy: [[0, 0], [0.3, 0], [0.4, 0.1], [0.5, 0.01], [0.54, 0], [0.68, 0], [0.76, 0.055], [0.86, 0], [1.35, 0]],
						tx: [[0, 0], [0.18, 0.1], [0.36, -0.04], [0.55, 0.05], [0.8, -0.02], [1.35, 0]],
						hx: [[0, 0], [0.18, -0.08], [0.36, 0.05], [0.6, -0.05], [1.0, 0], [1.35, 0]]
					}
				}
			};
		}
	}
};

/** which channels each arm group drives (others keep the base pose) */
const ARM_CHANNELS = ['sx', 'sy', 'sz', 'ex', 'ez', 'wy', 'wz'] as const;
const MIRRORED = new Set(['sy', 'sz', 'ez', 'wy', 'wz']);
const BODY_CHANNELS = ['tx', 'ty', 'tz', 'hx', 'hy', 'hz', 'fy', 'kn'] as const;
const MIRRORED_BODY = new Set(['ty', 'tz', 'hy', 'hz']);

type Active = { kind: GestureKind; side: number; time: number; end: number; rate: number; spec: Spec; extra?: Extra };

export const createGestures = () => {
	let current: Active | null = null;
	const body: BodyOffsets = { tx: 0, ty: 0, tz: 0, hx: 0, hy: 0, hz: 0, fy: 0, kn: 0 };

	const evalArm = (tracks: ArmTracks | undefined, t: number) => {
		const out: Record<string, number> = {};
		if (!tracks) return out;
		for (const c of ARM_CHANNELS) {
			const keys = tracks[c];
			if (keys) out[c] = sample(keys, t);
		}
		return out;
	};

	return {
		get busy() {
			return current !== null;
		},
		get kind() {
			return current?.kind ?? null;
		},
		/** additive offsets for torso / head / figure, valid after apply() */
		body,
		/**
		 * @param side arm to use: +1 his left (screen right when facing us), −1 his right
		 * @param elevation for point: target above (+) / below (−) shoulder height, radians
		 */
		play(kind: GestureKind, side: number, elevation = 0) {
			if (current) return false;
			const { spec, extra } = build(kind, elevation);
			// a little variation, so the same gesture never plays exactly alike
			current = { kind, side, time: 0, end: spec.duration, rate: 0.9 + Math.random() * 0.2, spec, extra };
			return true;
		},
		/** blend out early, e.g. when he starts walking */
		stop() {
			if (current) current.end = Math.min(current.end, current.time + 0.35);
		},
		/** call after the base pose has been set */
		apply(avatar: Avatar, delta: number) {
			for (const c of BODY_CHANNELS) body[c] = 0;
			if (!current) return;
			const g = current;
			g.time += delta * g.rate;
			if (g.time >= g.end) {
				current = null;
				return;
			}
			// blend weight: fast in, and out over the last part (also on early stop)
			const fadeOut = Math.min(1, (g.end - g.time) / 0.3);
			const weight = Math.min(1, g.time / 0.12) * (fadeOut * fadeOut * (3 - 2 * fadeOut));
			const t = g.time;
			const s = g.side;

			const out = { main: evalArm(g.spec.main, t), other: evalArm(g.spec.other, t), body };
			if (g.spec.body) {
				for (const c of BODY_CHANNELS) {
					const keys = g.spec.body[c];
					if (keys) body[c] = sample(keys, t);
				}
			}
			for (const key of ['main', 'other'] as const) {
				const o = out[key];
				for (const c of ['ez', 'wz', 'sx', 'ex']) if (c in o || g.extra) o[c] = o[c] ?? 0;
			}
			g.extra?.(t, out);

			for (const [group, armSide] of [
				['main', s],
				['other', -s]
			] as const) {
				const values = out[group];
				const arm = avatar.arms.find((a) => a.side === armSide);
				if (!arm || Object.keys(values).length === 0) continue;
				const spec = group === 'main' ? g.spec.main : g.spec.other;
				const mix = (current: number, channel: string) => {
					// channels without a track but changed by `extra` are added on top
					const v = values[channel];
					if (v === undefined) return current;
					const value = MIRRORED.has(channel) ? v * armSide : v;
					const tracked = spec?.[channel as keyof ArmTracks] !== undefined;
					return tracked ? current + (value - current) * weight : current + value * weight;
				};
				arm.shoulder.rotation.set(
					mix(arm.shoulder.rotation.x, 'sx'),
					mix(arm.shoulder.rotation.y, 'sy'),
					mix(arm.shoulder.rotation.z, 'sz')
				);
				arm.elbow.rotation.set(mix(arm.elbow.rotation.x, 'ex'), arm.elbow.rotation.y, mix(arm.elbow.rotation.z, 'ez'));
				arm.wrist.rotation.set(arm.wrist.rotation.x, mix(arm.wrist.rotation.y, 'wy'), mix(arm.wrist.rotation.z, 'wz'));
			}
			for (const c of BODY_CHANNELS) body[c] = (MIRRORED_BODY.has(c) ? body[c] * s : body[c]) * weight;
		}
	};
};
