/**
 * Walking from foot paths instead of joint curves: every foot follows the
 * path a real foot takes over one gait cycle (in the body's frame), and the
 * leg joints are solved from it with a two-bone IK. That keeps the planted
 * foot exactly on the floor and lets the body be carried by it ("root
 * motion"), so the feet never slide, at any step length.
 *
 * One cycle per leg, starting at its heel strike (timing of human walking):
 *   0    – 0.09  lands on the heel, the toes come down
 *   0.09 – 0.31  foot flat, the body rolls over the ankle
 *   0.31 – 0.62  the heel rises over the ball of the foot, the toes stay on
 *                the floor and bend, then roll off over the tip (push-off)
 *   0.62 – 1     swing: the heel comes up behind, the foot passes low over
 *                the floor and reaches out, toes up
 * The other leg runs half a cycle later, so there are two short phases with
 * both feet down, where the body is lowest.
 *
 * Coordinates are figure space: y up (0 = floor), z forward, the hip joint at
 * (0, hipY). Rotations about x: − = thigh forward at the hip, + = knee bend,
 * foot pitch + = toes down.
 */

/** leg measures of the rig, all with the foot flat on the floor */
export type LegGeometry = {
	hipY: number;
	thigh: number;
	shin: number;
	/** height of the ankle joint */
	ankleY: number;
	/** the ball of the foot (toe joint): ahead of the ankle, above the floor */
	ballZ: number;
	ballY: number;
};

type Joint = { position: { y: number; z: number } };
/** read the measures from the rig, so the IK matches whatever rig is used */
export const legGeometry = (leg: { hip: Joint; knee: Joint; ankle: Joint; toe: Joint }, ankleY: number): LegGeometry => ({
	hipY: leg.hip.position.y,
	thigh: Math.abs(leg.knee.position.y),
	shin: Math.abs(leg.ankle.position.y),
	ankleY,
	ballZ: leg.toe.position.z,
	ballY: ankleY + leg.toe.position.y
});

/** where the heel touches down, behind the ankle */
const HEEL_Z = -0.074;
/** the tip of the toes ahead of the ball */
const TIP_Z = 0.075;

const STANCE = 0.62;
const HEEL_ROCKER = 0.09;
const HEEL_RISE = 0.31;
const TOE_ROLL = 0.5;
/** the foot passes lowest at this share of the swing */
const LOW = 0.6;
/** how far ahead of the hip the foot lands, as a share of the stride */
const REACH = 0.24;

/** distance the body covers per cycle (two steps) at walking amount 1 */
export const STRIDE = 1.36;

export type Foot = {
	/** ankle target in figure space */
	z: number;
	y: number;
	/** foot pitch: + = toes down */
	pitch: number;
	/** bend of the toes against the foot: − = up */
	toe: number;
	/** on the ground and carrying weight */
	stance: boolean;
	/** where the flat foot's ankle would be (moves back at body speed in stance) */
	anchor: number;
};
export const newFoot = (): Foot => ({ z: 0, y: 0, pitch: 0, toe: 0, stance: true, anchor: 0 });

const smooth = (u: number) => {
	u = Math.min(1, Math.max(0, u));
	return u * u * (3 - 2 * u);
};

/** ankle, pitch and toes while the foot is on the floor (s in 0 … STANCE) */
const stancePose = (g: LegGeometry, s: number, stride: number, a: number, out: Foot) => {
	const anchor = stride * (REACH - s);
	out.anchor = anchor;
	out.stance = true;
	out.toe = 0;
	if (s < HEEL_ROCKER) {
		// rolling over the round heel: the toes come down, softly at the end
		const u = s / HEEL_ROCKER;
		const f = -0.36 * a * (1 - u) * (1 - u);
		out.pitch = f;
		out.z = anchor + HEEL_Z - HEEL_Z * Math.cos(f) + g.ankleY * Math.sin(f);
		out.y = g.ankleY * Math.cos(f) + HEEL_Z * Math.sin(f);
	} else if (s < HEEL_RISE) {
		out.pitch = 0;
		out.z = anchor;
		out.y = g.ankleY;
	} else {
		// the heel rises with growing speed, the foot turns about its ball
		const u = (s - HEEL_RISE) / (STANCE - HEEL_RISE);
		const f = 1.08 * a * u * u;
		// at last the toes roll off the floor too, over their tip
		const v = Math.max(0, (s - TOE_ROLL) / (STANCE - TOE_ROLL));
		const t = 0.42 * a * v * v;
		const ballZ = anchor + g.ballZ + TIP_Z * (1 - Math.cos(t));
		const ballY = g.ballY + TIP_Z * Math.sin(t);
		const up = g.ankleY - g.ballY;
		out.pitch = f;
		out.toe = t - f;
		out.z = ballZ - g.ballZ * Math.cos(f) + up * Math.sin(f);
		out.y = ballY + up * Math.cos(f) + g.ballZ * Math.sin(f);
	}
	return out;
};

/** cubic from p0 to p1 with the given slopes: joins stance and swing smoothly */
const hermite = (u: number, p0: number, m0: number, p1: number, m1: number) => {
	const u2 = u * u;
	const u3 = u2 * u;
	return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * m1;
};

const off = newFoot();
const off0 = newFoot();
const strike = newFoot();
const strike1 = newFoot();

/**
 * Where one foot is at cycle position `s` (its own phase).
 * @param stride distance per cycle (0 = stepping on the spot)
 * @param amount 0 … ~1.2, how pronounced the walk is (roll-over, lift)
 * @param march extra lift for stepping on the spot (turning), 0 … ~0.4
 */
export const footTarget = (g: LegGeometry, s: number, stride: number, amount: number, march: number, out: Foot): Foot => {
	s = ((s % 1) + 1) % 1;
	const a = Math.min(1, Math.max(0, amount));
	if (s < STANCE) return stancePose(g, s, stride, a, out);

	// swing: leaves the floor and lands with the speed the stance phase has
	const E = 0.004;
	const span = 1 - STANCE;
	stancePose(g, STANCE, stride, a, off);
	stancePose(g, STANCE - E, stride, a, off0);
	stancePose(g, 0, stride, a, strike);
	stancePose(g, E, stride, a, strike1);
	const slope = (p1: number, p0: number) => ((p1 - p0) / E) * span;
	const u = (s - STANCE) / span;
	out.z = hermite(u, off.z, slope(off.z, off0.z), strike.z, slope(strike1.z, strike.z));
	// the ankle keeps rising a moment after toe-off, then comes down for the
	// low pass of the foot (a finger's width above the floor) and settles
	// onto the heel
	const low = g.ankleY + 0.036 * a;
	if (u < LOW) out.y = hermite(u / LOW, off.y, slope(off.y, off0.y) * LOW * 0.95, low, -0.05 * a);
	else out.y = hermite((u - LOW) / (1 - LOW), low, -0.034 * a, strike.y, slope(strike1.y, strike.y) * 0.4 * (1 - LOW));
	out.y += march * 0.2 * Math.sin(Math.PI * u) ** 2;
	// the foot swings through from toes down to toes up
	const p = smooth(u / 0.58);
	out.pitch = off.pitch * (1 - p) + (strike.pitch - 0.05 * a) * smooth((u - 0.42) / 0.5);
	out.pitch += 0.05 * a * smooth((u - 0.85) / 0.15);
	out.pitch += march * 0.8 * Math.sin(Math.PI * u) ** 2 * (1 - u);
	out.toe = off.toe * (1 - smooth(u / 0.35)) - 0.12 * a * Math.sin(Math.PI * u);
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
	footTarget(g, 0, stride, amount, 0, probe);
	const dip = Math.max(0, -reachLimit(g, probe));
	const wave = (1 + Math.cos(4 * Math.PI * (cycle - 0.055))) / 2;
	// never quite straight knees while walking
	return Math.min(limit, -dip * wave - 0.003 * Math.min(1, amount));
};
const probe = newFoot();

/** hip pitch, knee bend */
export type LegAngles = { hip: number; knee: number };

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
	out.hip = -thigh;
	out.knee = knee;
	return out;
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
