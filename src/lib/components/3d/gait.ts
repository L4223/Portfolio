/**
 * Walking gait from keyframes of a real human gait cycle (joint angles in
 * degrees over one cycle, starting at the heel strike of that leg; stance
 * phase 0–0.6, swing phase 0.6–1). Values follow the usual clinical gait
 * curves, slightly exaggerated so the motion still reads through the blur.
 */

type Curve = Array<[number, number]>;

/** hip flexion: + = thigh forward */
const HIP: Curve = [
	[0, 28],
	[0.12, 24],
	[0.3, 6],
	[0.5, -12],
	[0.6, -6],
	[0.75, 18],
	[0.88, 31],
	[1, 28]
];

/** knee flexion: small bend when the weight lands, big bend in the swing */
const KNEE: Curve = [
	[0, 4],
	[0.14, 18],
	[0.4, 5],
	[0.55, 20],
	[0.65, 48],
	[0.73, 60],
	[0.86, 28],
	[0.96, 3],
	[1, 4]
];

/** ankle dorsiflexion: + = toes up (heel strike, then push off with the toes) */
const ANKLE: Curve = [
	[0, 2],
	[0.07, -6],
	[0.4, 10],
	[0.58, -16],
	[0.68, -8],
	[0.85, 3],
	[1, 2]
];

/** Catmull-Rom interpolation through looping keyframes */
const sample = (curve: Curve, t: number) => {
	t = ((t % 1) + 1) % 1;
	let i = 0;
	while (i < curve.length - 2 && curve[i + 1][0] <= t) i++;
	const [t1, p1] = curve[i];
	const [t2, p2] = curve[i + 1];
	const p0 = curve[i > 0 ? i - 1 : curve.length - 2][1];
	const p3 = curve[i + 2 < curve.length ? i + 2 : 1][1];
	const u = (t - t1) / (t2 - t1 || 1);
	const u2 = u * u;
	const u3 = u2 * u;
	return (
		0.5 *
		(2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3)
	);
};

const RAD = Math.PI / 180;

export type LegPose = { hip: number; knee: number; ankle: number };

/** joint angles (radians, physiological sign) of one leg at cycle position t */
export const legPose = (t: number): LegPose => ({
	hip: sample(HIP, t) * RAD,
	knee: sample(KNEE, t) * RAD,
	ankle: sample(ANKLE, t) * RAD
});

/**
 * Pelvis height offset over the cycle: lowest when both feet are on the
 * ground (t = 0 and 0.5), highest over the standing leg.
 */
export const bob = (t: number) => -Math.cos(t * Math.PI * 4);
