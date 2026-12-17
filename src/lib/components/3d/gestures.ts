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
type Spec = {
	duration: number;
	/** keyed hold [from, to] that may be stretched at random */
	hold?: [number, number];
	main?: ArmTracks;
	other?: ArmTracks;
	body?: BodyTracks;
};

export type BodyOffsets = Record<'tx' | 'ty' | 'tz' | 'hx' | 'hy' | 'hz' | 'fy' | 'kn', number>;

/**
 * Smooth interpolation through keys with monotone (Fritsch–Carlson) tangents:
 * no overshoot between keys and flat at every turning point, so each move
 * eases out of one pose and into the next. Overshoot only where it is keyed.
 * Holds the end values.
 */
const sample = (keys: Key[], t: number) => {
	if (t <= keys[0][0]) return keys[0][1];
	const last = keys[keys.length - 1];
	if (t >= last[0]) return last[1];
	let i = 0;
	while (keys[i + 1][0] < t) i++;
	const [t1, p1] = keys[i];
	const [t2, p2] = keys[i + 1];
	const h = t2 - t1 || 1;
	const slope = (p2 - p1) / h;
	const tangent = (j: number) => {
		if (j <= 0 || j >= keys.length - 1) return 0;
		const s0 = (keys[j][1] - keys[j - 1][1]) / (keys[j][0] - keys[j - 1][0] || 1);
		const s1 = (keys[j + 1][1] - keys[j][1]) / (keys[j + 1][0] - keys[j][0] || 1);
		if (s0 * s1 <= 0) return 0;
		return (3 * s0 * s1) / (Math.max(s0, s1, -s0, -s1) + 2 * Math.min(Math.abs(s0), Math.abs(s1))) * Math.sign(s0);
	};
	let m1 = tangent(i);
	let m2 = tangent(i + 1);
	if (slope === 0) m1 = m2 = 0;
	const u = (t - t1) / h;
	const u2 = u * u;
	const u3 = u2 * u;
	return (
		(2 * u3 - 3 * u2 + 1) * p1 + (u3 - 2 * u2 + u) * h * m1 + (-2 * u3 + 3 * u2) * p2 + (u3 - u2) * h * m2
	);
};

/** a bell-shaped envelope between a and b with soft edges */
const window_ = (t: number, a: number, b: number, edge = 0.18) => {
	if (t <= a || t >= b) return 0;
	const rise = Math.min(1, (t - a) / edge, (b - t) / edge);
	return rise * rise * (3 - 2 * rise);
};

/** extra motion that is easier to write as a function than as keys; `hold` = seconds the hold was stretched by */
type Extra = (
	t: number,
	out: { main: Record<string, number>; other: Record<string, number>; body: BodyOffsets },
	hold: number
) => void;

/**
 * The gestures. Principles used throughout: a small anticipation against the
 * main move, the shoulder leads and elbow and wrist follow a few frames later
 * (so the hand travels in an arc and whips into place), a keyed overshoot that
 * settles, head and torso overlapping the arm, and a heavy, slightly
 * accelerating drop back to rest with a little pendulum swing at the end.
 * `hold` marks the stretch that may be lengthened, so holds vary.
 */
const build = (kind: GestureKind, elevation: number): { spec: Spec; extra?: Extra } => {
	switch (kind) {
		case 'wave': {
			return {
				spec: {
					duration: 2.4,
					hold: [0.62, 1.7],
					main: {
						// anticipation: shoulder dips and pulls back, then swings up
						// and out, overshoots and settles
						sx: [[0, 0.03], [0.14, 0.14], [0.34, -0.34], [0.46, -0.27], [0.62, -0.25], [1.7, -0.24], [1.95, -0.05], [2.18, 0.08], [2.4, 0.03]],
						sz: [[0, 0.15], [0.14, 0.07], [0.36, 1.48], [0.5, 1.27], [0.62, 1.31], [1.7, 1.29], [1.98, 0.5], [2.14, 0.06], [2.28, 0.18], [2.4, 0.15]],
						// the forearm unfolds after the upper arm (overlap)
						ex: [[0, -0.16], [0.16, -0.42], [0.44, -0.04], [0.62, -0.08], [1.7, -0.08], [1.92, -0.45], [2.2, -0.2], [2.4, -0.16]],
						ez: [[0, 0.04], [0.2, 0.12], [0.44, 1.78], [0.56, 1.48], [0.62, 1.52], [1.7, 1.5], [1.96, 0.55], [2.22, 0.02], [2.4, 0.04]],
						wy: [[0, 0.15], [0.48, 0.5], [1.7, 0.45], [2.15, 0.15]],
						wz: [[0, 0], [0.3, 0.25], [0.5, -0.12], [0.62, 0], [1.75, 0], [1.95, 0.22], [2.25, -0.05], [2.4, 0]]
					},
					body: {
						tz: [[0, 0], [0.14, 0.015], [0.42, -0.05], [1.7, -0.04], [2.25, 0]],
						// head tilts after the hand is up, a friendly little bob
						hz: [[0, 0], [0.3, -0.02], [0.55, 0.1], [0.8, 0.07], [1.6, 0.07], [2.25, 0]],
						hx: [[0, 0], [0.16, 0.05], [0.42, -0.05], [0.7, 0.02], [0.95, 0], [2.4, 0]],
						kn: [[0, 0], [0.16, 0.035], [0.4, 0], [2.4, 0]]
					}
				},
				extra: (t, o, hold) => {
					const w = window_(t, 0.5, 1.72 + hold, 0.22);
					const phase = (t - 0.5) * Math.PI * 2 * 2.3;
					const decay = 1 - Math.min(0.5, (t - 0.5) * 0.2);
					o.main.ez += Math.sin(phase) * 0.36 * w * decay;
					o.main.wz += Math.sin(phase - 1.1) * 0.3 * w * decay; // the hand trails the forearm
					o.main.sz += Math.sin(phase - 0.4) * 0.04 * w; // the whole arm rocks a little
					o.body.hy += Math.sin(phase - 0.6) * 0.025 * w;
				}
			};
		}
		case 'point': {
			// cock the arm back, then the shoulder swings forward first and out
			// later (an arc, not a straight line), the elbow whips straight last
			const raise = Math.min(2.2, Math.max(0.8, 1.35 + elevation));
			return {
				spec: {
					duration: 1.95,
					hold: [0.62, 1.3],
					main: {
						sx: [[0, 0.03], [0.14, 0.18], [0.3, -0.82], [0.42, -0.6], [0.52, -0.64], [1.3, -0.6], [1.56, -0.2], [1.78, 0.09], [1.95, 0.03]],
						sz: [[0, 0.15], [0.14, 0.08], [0.24, 0.35], [0.38, raise + 0.18], [0.5, raise - 0.04], [0.62, raise], [1.3, raise], [1.52, raise * 0.6], [1.74, 0.1], [1.95, 0.15]],
						ex: [[0, -0.16], [0.16, -0.75], [0.3, -0.55], [0.42, 0.04], [0.52, -0.1], [1.3, -0.1], [1.55, -0.45], [1.8, -0.2], [1.95, -0.16]],
						ez: [[0, 0.04], [1.95, 0.04]],
						wz: [[0, 0], [0.32, 0.18], [0.46, -0.12], [0.6, 0], [1.95, 0]]
					},
					body: {
						// the torso turns after the arm, the head first (looks)
						ty: [[0, 0], [0.14, -0.04], [0.46, 0.17], [0.6, 0.14], [1.3, 0.14], [1.85, 0]],
						tz: [[0, 0], [0.4, -0.035], [1.3, -0.03], [1.85, 0]],
						hy: [[0, 0], [0.18, 0.08], [0.4, 0.04], [1.3, 0.04], [1.7, 0]],
						kn: [[0, 0], [0.14, 0.03], [0.34, 0], [1.95, 0]]
					}
				},
				extra: (t, o) => {
					// two short "there!" jabs, the head nods along a moment later
					const jab = Math.max(0, Math.sin(((t - 0.62) / 0.22) * Math.PI)) * window_(t, 0.62, 1.06, 0.01);
					const nod = Math.max(0, Math.sin(((t - 0.68) / 0.22) * Math.PI)) * window_(t, 0.68, 1.12, 0.01);
					o.main.sx -= jab * 0.12;
					o.main.ex += jab * 0.1;
					o.body.hx += nod * 0.07;
				}
			};
		}
		case 'present': {
			// open palm: the hand gathers in front of the chest, then sweeps out
			// in an arc towards the target, palm turning up as it goes
			return {
				spec: {
					duration: 2.25,
					hold: [0.78, 1.5],
					main: {
						sx: [[0, 0.03], [0.12, 0.1], [0.34, -0.5], [0.58, -0.78], [0.7, -0.66], [0.78, -0.68], [1.5, -0.66], [1.8, -0.2], [2.05, 0.08], [2.25, 0.03]],
						sy: [[0, 0], [0.12, 0.05], [0.34, -0.55], [0.58, 0.1], [0.7, -0.03], [0.78, 0], [1.5, 0], [1.9, 0], [2.25, 0]],
						sz: [[0, 0.15], [0.12, 0.1], [0.34, 0.18], [0.6, 1.0], [0.72, 0.84], [0.78, 0.88], [1.5, 0.86], [1.82, 0.3], [2.05, 0.08], [2.25, 0.15]],
						ex: [[0, -0.16], [0.14, -0.4], [0.36, -1.15], [0.62, -0.28], [0.74, -0.42], [1.5, -0.4], [1.85, -0.45], [2.25, -0.16]],
						wy: [[0, 0.15], [0.36, 0.5], [0.66, 1.15], [1.5, 1.1], [1.95, 0.15]],
						wz: [[0, 0], [0.4, 0.15], [0.66, -0.15], [0.8, 0], [2.25, 0]]
					},
					body: {
						tx: [[0, 0], [0.14, -0.02], [0.62, 0.07], [1.5, 0.05], [2.1, 0]],
						ty: [[0, 0], [0.14, -0.05], [0.66, 0.15], [1.5, 0.12], [2.1, 0]],
						hz: [[0, 0], [0.4, -0.02], [0.75, 0.08], [1.4, 0.06], [2.1, 0]],
						kn: [[0, 0], [0.14, 0.03], [0.45, 0], [2.25, 0]]
					}
				}
			};
		}
		case 'nod': {
			// eyebrows-up anticipation, then a double nod, the second smaller;
			// chest and knees follow a beat later
			return {
				spec: {
					duration: 1.35,
					body: {
						hx: [[0, 0], [0.12, -0.05], [0.28, 0.21], [0.44, -0.03], [0.6, 0.13], [0.78, -0.015], [0.98, 0], [1.35, 0]],
						tx: [[0, 0], [0.14, -0.01], [0.34, 0.04], [0.66, 0.03], [1.0, 0], [1.35, 0]],
						kn: [[0, 0], [0.34, 0.06], [0.68, 0.045], [1.0, 0], [1.35, 0]]
					}
				}
			};
		}
		case 'lean': {
			// curious: a small step back in thought, then leaning in, hands
			// behind the back, head tilting this way and that
			const back: ArmTracks = {
				sx: [[0, 0.03], [0.3, 0.15], [0.6, 0.24], [1.9, 0.22], [2.3, 0.0], [2.5, 0.03]],
				sz: [[0, 0.15], [0.6, 0.1], [1.9, 0.1], [2.5, 0.15]],
				ex: [[0, -0.16], [0.6, -0.42], [1.9, -0.4], [2.5, -0.16]]
			};
			return {
				spec: {
					duration: 2.5,
					hold: [0.7, 1.9],
					main: back,
					other: back,
					body: {
						tx: [[0, 0], [0.18, -0.03], [0.62, 0.15], [0.75, 0.125], [1.9, 0.12], [2.45, 0]],
						tz: [[0, 0], [0.62, 0.05], [1.9, 0.05], [2.45, 0]],
						hz: [[0, 0], [0.7, 0.17], [1.15, 0.11], [1.55, 0.17], [2.0, 0.1], [2.5, 0]],
						hx: [[0, 0], [0.2, -0.04], [0.7, 0.06], [1.9, 0.05], [2.5, 0]],
						kn: [[0, 0], [0.62, 0.09], [1.9, 0.08], [2.45, 0]]
					}
				}
			};
		}
		case 'think': {
			// hand to the chin: it rises in front of the body (shoulder first,
			// the elbow folds on the way), the head comes down to meet it
			return {
				spec: {
					duration: 2.8,
					hold: [0.7, 2.1],
					main: {
						sx: [[0, 0.03], [0.14, 0.12], [0.4, -0.62], [0.55, -0.86], [0.66, -0.74], [0.72, -0.76], [2.1, -0.76], [2.45, -0.15], [2.65, 0.07], [2.8, 0.03]],
						sz: [[0, 0.15], [0.55, 0.16], [2.1, 0.15], [2.8, 0.15]],
						sy: [[0, 0], [0.55, -0.66], [2.1, -0.64], [2.8, 0]],
						ex: [[0, -0.16], [0.16, -0.35], [0.42, -1.3], [0.6, -2.12], [0.7, -2.0], [2.1, -2.0], [2.45, -0.5], [2.8, -0.16]],
						wz: [[0, 0], [0.5, 0.2], [0.75, 0], [2.8, 0]]
					},
					other: {
						sx: [[0, 0.03], [0.6, -0.35], [2.1, -0.35], [2.8, 0.03]],
						sy: [[0, 0], [0.6, -0.5], [2.1, -0.5], [2.8, 0]],
						ex: [[0, -0.16], [0.65, -1.45], [2.1, -1.45], [2.8, -0.16]]
					},
					body: {
						hx: [[0, 0], [0.4, -0.03], [0.75, 0.11], [2.1, 0.08], [2.7, 0]],
						hz: [[0, 0], [0.8, -0.13], [2.1, -0.1], [2.7, 0]],
						hy: [[0, 0], [0.9, 0.06], [1.5, -0.04], [2.1, 0.03], [2.7, 0]]
					}
				},
				extra: (t, o, hold) => {
					const w = window_(t, 0.85, 1.9 + hold * 0.5, 0.1);
					o.main.ex += Math.sin((t - 0.85) * 16) * 0.07 * w; // tapping the chin
				}
			};
		}
		case 'hop': {
			// excited jump: a deep squat with the arms swinging back, an
			// explosive push-off with the arms flung up, a real ballistic flight
			// (fast up, floating at the top, fast down) with a little tuck of
			// the legs, a soft landing that absorbs into the knees, and a
			// smaller rebound bounce
			const arm: ArmTracks = {
				// swing back while squatting, fling forward-up on take-off,
				// drift down in the air, follow through past rest on landing
				sx: [[0, 0.03], [0.26, 0.62], [0.38, -1.25], [0.5, -1.45], [0.7, -0.7], [0.86, 0.3], [1.0, -0.25], [1.14, 0.18], [1.32, -0.05], [1.55, 0.03]],
				sz: [[0, 0.15], [0.26, 0.1], [0.4, 0.3], [0.58, 0.34], [0.86, 0.2], [1.14, 0.24], [1.55, 0.15]],
				ex: [[0, -0.16], [0.26, -0.12], [0.4, -0.75], [0.56, -0.45], [0.78, -0.9], [0.9, -0.35], [1.16, -0.55], [1.55, -0.16]],
				wz: [[0, 0], [0.3, 0.25], [0.46, -0.2], [0.82, 0.25], [1.0, -0.1], [1.55, 0]]
			};
			return {
				spec: {
					duration: 1.55,
					main: arm,
					other: arm,
					body: {
						// squat, extend on push-off, tuck a bit in the air, extend
						// for the landing, absorb, rebound, settle
						kn: [[0, 0], [0.27, 0.5], [0.37, 0], [0.5, 0.2], [0.66, 0.02], [0.72, 0], [0.84, 0.42], [0.98, 0.04], [1.03, 0], [1.13, 0.16], [1.3, 0], [1.55, 0]],
						// chest folds over the knees in the squat and the landing
						tx: [[0, 0], [0.27, 0.2], [0.38, -0.08], [0.56, -0.03], [0.72, 0.02], [0.86, 0.16], [1.02, -0.04], [1.15, 0.05], [1.55, 0]],
						// head counters the body (looks up on the way up)
						hx: [[0, 0], [0.27, -0.1], [0.42, -0.12], [0.6, 0.04], [0.88, 0.1], [1.05, -0.04], [1.55, 0]],
						tz: [[0, 0], [0.5, 0.03], [0.9, -0.02], [1.55, 0]]
					}
				},
				extra: (t, o) => {
					// ballistic flights: height = 4h·u(1−u), so the speed is
					// highest at take-off and landing and zero at the top
					const flight = (from: number, to: number, height: number) => {
						if (t <= from || t >= to) return 0;
						const u = (t - from) / (to - from);
						return 4 * height * u * (1 - u);
					};
					o.body.fy += flight(0.36, 0.73, 0.26) + flight(1.02, 1.15, 0.045);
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

type Active = {
	kind: GestureKind;
	side: number;
	time: number;
	end: number;
	rate: number;
	spec: Spec;
	extra?: Extra;
	/** seconds added to the hold */
	hold: number;
};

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
			// ...and holds a little shorter or longer
			const hold = spec.hold ? (Math.random() - 0.3) * 0.5 * (spec.hold[1] - spec.hold[0]) : 0;
			current = { kind, side, time: 0, end: spec.duration + hold, rate: 0.92 + Math.random() * 0.16, spec, extra, hold };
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
			const fadeIn = Math.min(1, g.time / 0.12);
			const weight = fadeIn * fadeIn * (3 - 2 * fadeIn) * (fadeOut * fadeOut * (3 - 2 * fadeOut));
			// key time: the hold is stretched (or shortened) by g.hold
			let t = g.time;
			if (g.spec.hold && g.hold !== 0) {
				const [a, b] = g.spec.hold;
				const span = b - a;
				if (t > b + g.hold) t -= g.hold;
				else if (t > a) t = a + ((t - a) * span) / (span + g.hold);
			}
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
			// extras run on real time during the (stretched) hold, on key time after it
			const holdEnd = (g.spec.hold?.[1] ?? Infinity) + g.hold;
			g.extra?.(g.time > holdEnd ? g.time - g.hold : g.time, out, g.hold);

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
