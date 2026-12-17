/**
 * Walking from foot paths instead of joint curves: every foot follows the
 * path a real foot takes over one gait cycle (in the body's frame), and the
 * leg joints are solved from it with a two-bone IK. That keeps the planted
 * foot exactly on the floor and lets the body be carried by it ("root
 * motion"), so the feet never slide, at any step length.
 *
 * One cycle per leg, starting at its heel strike:
 *   0    – 0.1   heel rocker: lands on the heel, toes come down
 *   0.1  – 0.36  foot flat, the body rolls over it
 *   0.36 – 0.6   heel rises, the foot rolls over the toes (push-off)
 *   0.6  – 1     swing: toes lift, the foot travels forward in an arc
 * The other leg runs half a cycle later, so 0–0.1 and 0.5–0.6 are the
 * double-support phases where the body is lowest.
 *
 * Coordinates are figure space: y up (0 = floor), z forward, the hip joint at
 * (0, hipY). Rig rotations follow avatar.ts: rotation.x of hip/knee/ankle,
 * with − = thigh forward at the hip, + = knee bend, foot pitch + = toes down.
 */

export type LegGeometry = { hipY: number; thigh: number; shin: number };

type Joint = { position: { y: number } };
/** read the leg lengths from the rig, so the IK matches whatever rig is used */
export const legGeometry = (leg: { hip: Joint; knee: Joint; ankle: Joint }): LegGeometry => ({
	hipY: leg.hip.position.y,
	thigh: Math.abs(leg.knee.position.y),
	shin: Math.abs(leg.ankle.position.y)
});

/** heel and toe pivot of the shoe, ahead (+) / behind (−) the ankle */
const HEEL = -0.09;
const TOE = 0.21;

const STANCE = 0.6;
const HEEL_ROCKER = 0.1;
const HEEL_RISE = 0.36;

/** distance the body covers per cycle (two steps) at walking amount 1 */
export const STRIDE = 1.05;

export type Foot = {
	/** ankle target in figure space */
	z: number;
	y: number;
	/** foot pitch, rig convention: + = toes down */
	pitch: number;
	/** on the ground and carrying weight */
	stance: boolean;
	/** where the flat foot's ankle would be (moves back at body speed in stance) */
	anchor: number;
};

const smooth = (u: number) => {
	u = Math.min(1, Math.max(0, u));
	return u * u * (3 - 2 * u);
};

/** ankle and pitch while the foot is on the floor (s in 0 … STANCE) */
const stancePose = (s: number, stride: number, heelPitch: number, toePitch: number, out: Foot) => {
	const anchor = stride * (0.28 - s);
	out.anchor = anchor;
	out.stance = true;
	if (s < HEEL_ROCKER) {
		// rolling over the heel: toes come down, fast at first, then softly
		const u = s / HEEL_ROCKER;
		const f = heelPitch * (1 - u) * (1 - u);
		out.pitch = f;
		out.z = anchor + HEEL - HEEL * Math.cos(f);
		out.y = HEEL * Math.sin(f);
	} else if (s < HEEL_RISE) {
		out.pitch = 0;
		out.z = anchor;
		out.y = 0;
	} else {
		// heel rises with growing speed, the foot pivots on the toes
		const u = (s - HEEL_RISE) / (STANCE - HEEL_RISE);
		const f = toePitch * u * u;
		out.pitch = f;
		out.z = anchor + TOE - TOE * Math.cos(f);
		out.y = TOE * Math.sin(f);
	}
	return out;
};

const start: Foot = { z: 0, y: 0, pitch: 0, stance: true, anchor: 0 };
const end: Foot = { z: 0, y: 0, pitch: 0, stance: true, anchor: 0 };

/**
 * Where one foot is at cycle position `s` (its own phase).
 * @param stride distance per cycle (0 = stepping on the spot)
 * @param amount 0 … ~1.2, how pronounced the walk is (roll-over, lift)
 * @param march extra lift for stepping on the spot (turning), 0 … ~0.4
 */
export const footTarget = (s: number, stride: number, amount: number, march: number, out: Foot): Foot => {
	s = ((s % 1) + 1) % 1;
	const a = Math.min(1.2, Math.max(0, amount));
	const heelPitch = -0.28 * Math.min(1, a);
	const toePitch = 0.5 * Math.min(1, a);
	if (s < STANCE) return stancePose(s, stride, heelPitch, toePitch, out);

	// swing: from toe-off to the next heel strike
	stancePose(STANCE, stride, heelPitch, toePitch, start);
	stancePose(0, stride, heelPitch, toePitch, end);
	const u = (s - STANCE) / (1 - STANCE);
	// fast through the middle, slowing into the heel strike
	const along = (1 - Math.cos(Math.PI * u)) / 2;
	out.z = start.z + (end.z - start.z) * along;
	// lift: highest early in the swing (knee folds), lowest toe clearance in
	// the middle, then the leg reaches out and lowers the heel
	const clearance = 0.05 * Math.min(1, a * 1.6) + march * 0.16;
	const bump = Math.sin(Math.PI * u) * (1 - 0.3 * u);
	out.y = start.y + (end.y - start.y) * u + clearance * bump;
	// toes come up right after toe-off, heel leads at the strike
	out.pitch = start.pitch + (end.pitch - start.pitch) * smooth(u / 0.8);
	out.anchor = out.z;
	out.stance = false;
	return out;
};

/**
 * Hip height (relative to rest) while walking: a smooth dip at the double
 * support, as deep as the leading heel needs, but never higher than the legs
 * on the ground can reach (so they always touch the floor).
 * @param feet the current targets of both feet
 */
export const pelvisHeight = (g: LegGeometry, feet: Foot[], cycle: number, stride: number, amount: number) => {
	let limit = 0;
	for (const foot of feet) limit = Math.min(limit, reachLimit(g, foot));
	if (amount <= 0) return limit;
	footTarget(0, stride, amount, 0, probe);
	const dip = Math.max(0, -reachLimit(g, probe));
	const wave = (1 + Math.cos(4 * Math.PI * (cycle - 0.04))) / 2;
	return Math.min(limit, -dip * wave * Math.sqrt(wave));
};
const probe: Foot = { z: 0, y: 0, pitch: 0, stance: true, anchor: 0 };

export type LegAngles = { a1: number; a2: number; a3: number };

/** the highest the hip can be (relative to the rest height) with the ankle still reached */
export const reachLimit = (g: LegGeometry, foot: Foot) => {
	const max = (g.thigh + g.shin) * 0.997;
	const z = Math.min(Math.abs(foot.z), max);
	return foot.y + Math.sqrt(max * max - z * z) - g.hipY;
};

/**
 * Two-bone IK in the leg's plane: rig rotations that put the ankle on the
 * target with the hip at `pelvis` above its rest height, knee forward.
 */
export const solveLeg = (g: LegGeometry, foot: Foot, pelvis: number, out: LegAngles): LegAngles => {
	const T = g.thigh;
	const S = g.shin;
	const dz = foot.z;
	const dy = g.hipY + pelvis - foot.y; // hip above the ankle
	const d = Math.min(Math.max(Math.hypot(dz, dy), Math.abs(T - S) + 1e-4), (T + S) * 0.9999);
	const line = Math.atan2(dz, dy); // hip-to-ankle line from straight down, + forward
	const atHip = Math.acos(Math.min(1, Math.max(-1, (T * T + d * d - S * S) / (2 * T * d))));
	const atKnee = Math.acos(Math.min(1, Math.max(-1, (T * T + S * S - d * d) / (2 * T * S))));
	const thigh = line + atHip; // thigh forward from vertical
	const knee = Math.PI - atKnee; // knee flexion
	out.a1 = -thigh;
	out.a2 = knee;
	out.a3 = foot.pitch - out.a1 - out.a2;
	return out;
};

export type LegPose = { hip: number; knee: number; ankle: number };

/**
 * Joint angles (radians, physiological sign: + = hip flexion, knee flexion,
 * ankle dorsiflexion) of one leg at its cycle position t, full walk, for the
 * default leg geometry. For previews; the figure itself uses the IK above.
 */
export const legPose = (t: number): LegPose => {
	const g: LegGeometry = { hipY: 0.82, thigh: 0.38, shin: 0.44 };
	const feet = [0, 0.5].map((o) => footTarget(t + o, STRIDE, 1, 0, { z: 0, y: 0, pitch: 0, stance: true, anchor: 0 }));
	const a = solveLeg(g, feet[0], pelvisHeight(g, feet, t, STRIDE, 1), { a1: 0, a2: 0, a3: 0 });
	return { hip: -a.a1, knee: a.a2, ankle: -a.a3 };
};

/**
 * Critically damped spring towards a target (no overshoot, eases in and out),
 * frame-rate independent. `smoothTime` is roughly the time to get there.
 */
export type Spring = { x: number; v: number };
export const spring = (x = 0): Spring => ({ x, v: 0 });
export const smoothDamp = (s: Spring, target: number, smoothTime: number, delta: number) => {
	const omega = 2 / Math.max(0.0001, smoothTime);
	const x = omega * delta;
	const e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
	const change = s.x - target;
	const temp = (s.v + omega * change) * delta;
	s.v = (s.v - omega * temp) * e;
	s.x = target + (change + temp) * e;
	return s.x;
};
