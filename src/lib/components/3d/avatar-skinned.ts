/**
 * Skinned 3D avatar of Lasse: one continuous mesh (skin, tee, trousers and hair
 * share one surface) deformed by a real skeleton of bones, so elbows, knees,
 * shoulders and hips bend smoothly instead of showing separate parts.
 *
 * The surface is modelled as a signed distance field (smoothly blended round
 * cones, ellipsoids and lofted cross-sections) around the bones in a relaxed
 * A-pose and meshed once with surface nets. Skin weights blend across each
 * joint along the limb, ambient occlusion is baked into the vertex colours.
 * Eyes, brows, lips and shoes are small rigid meshes on the head / ankle bones.
 *
 * Same rig contract as the old procedural figure in `avatar.ts` (which stays as
 * the fallback): joint names, rest pose and rotation conventions are identical,
 * so gait.ts, gestures.ts and BlurredAvatar.svelte drive it unchanged.
 */
import * as THREE from 'three';
import { SimplifyModifier } from 'three/examples/jsm/modifiers/SimplifyModifier.js';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * A bone that can stand in wherever the old rig exposed groups. `isGroup` is
 * declared for the type checker only (no runtime field), so code typed against
 * the old `Avatar` from avatar.ts accepts these joints.
 */
export class Joint extends THREE.Bone {
	declare readonly isGroup: true;
}

export type Leg = { hip: Joint; knee: Joint; ankle: Joint; side: number };

export type Avatar = {
	root: THREE.Group;
	/** spine bone: lean, twist and breathing */
	torso: Joint;
	head: Joint;
	/** body above the legs: moves up and down while walking */
	figure: THREE.Group;
	arms: Array<{ shoulder: Joint; elbow: Joint; wrist: Joint; side: number }>;
	legs: Array<Leg>;
	height: number;
	/** rigs that drive another skeleton: copy the pose over (call once per frame) */
	update?: () => void;
};

const C = {
	skin: '#e8b89c',
	skinShade: '#d9a487',
	blush: '#e2a38c',
	hair: '#5a4231',
	brow: '#4a3527',
	eyeWhite: '#f7f4f0',
	iris: '#6a4a33',
	pupil: '#1c1c22',
	lips: '#c98b7c',
	tee: '#1d1d21',
	jeans: '#26262c',
	shoe: '#26262c',
	stripe: '#7a7a81', // sole: muted grey, not white
	sole: '#6e5342'
};

// ------------------------------------------------------------- proportions
// figure space: feet on y = 0, +x = his left, +z = forward

const HEIGHT = 1.86;
/** low-poly look: the smooth surface (this cell size) is simplified to about
 * this many vertices, flat shaded with one colour per facet */
const SURFACE_CELL = 0.016;
const LOW_POLY_VERTICES = 1400;
/** hands are drawn this much larger than anatomical (they vanish otherwise) */
const HAND_SCALE = 1.25;
const PELVIS_Y = 0.95;
const TORSO_Y = 0.98;
/** hip joint height; BlurredAvatar's squat compensation assumes 0.82 */
const HIP_Y = 0.82;
const HIP_X = 0.1;
const THIGH = 0.38;
/** ankle pivot on the ground, like the old rig (the walk IK relies on it) */
const ANKLE_Y = 0;
const SHIN = HIP_Y - THIGH - ANKLE_Y;
const SHOULDER: [number, number, number] = [0.172, 1.465, -0.008];
const UPPER = 0.31;
const FORE = 0.265;
const HEAD: [number, number, number] = [0, 1.655, -0.012];
/** arms are modelled spread out, so the armpits have surface to stretch */
const ARM_BIND = 0.7;
const LEG_REST_Z = 0.035;

// -------------------------------------------------------------- SDF helpers

type SDF = (x: number, y: number, z: number) => number;

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const smoothstep = (a: number, b: number, v: number) => {
	const t = clamp((v - a) / (b - a), 0, 1);
	return t * t * (3 - 2 * t);
};
/** polynomial smooth minimum */
const smin = (a: number, b: number, k: number) => {
	const h = Math.max(k - Math.abs(a - b), 0) / k;
	return Math.min(a, b) - h * h * k * 0.25;
};
/** smooth maximum: rounded intersections (hems, hairline) */
const smax = (a: number, b: number, k: number) => -smin(-a, -b, k);

/** round cone (capsule with different end radii) from a to b */
const roundCone = (a: number[], b: number[], r1: number, r2: number): SDF => {
	const bx = b[0] - a[0];
	const by = b[1] - a[1];
	const bz = b[2] - a[2];
	const l2 = bx * bx + by * by + bz * bz;
	const rr = r1 - r2;
	const a2 = l2 - rr * rr;
	const il2 = 1 / l2;
	return (x, y, z) => {
		const px = x - a[0];
		const py = y - a[1];
		const pz = z - a[2];
		const yy = px * bx + py * by + pz * bz;
		const zz = yy - l2;
		const qx = px * l2 - bx * yy;
		const qy = py * l2 - by * yy;
		const qz = pz * l2 - bz * yy;
		const x2 = qx * qx + qy * qy + qz * qz;
		const y2 = yy * yy * l2;
		const z2 = zz * zz * l2;
		const k = Math.sign(rr) * rr * rr * x2;
		if (Math.sign(zz) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
		if (Math.sign(yy) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
		return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - r1;
	};
};

/** ellipsoid (distance approximation), optionally rotated about x by `tilt` */
const ellipsoid = (c: number[], r: number[], tilt = 0): SDF => {
	const cs = Math.cos(tilt);
	const sn = Math.sin(tilt);
	return (x, y, z) => {
		const px = x - c[0];
		let py = y - c[1];
		let pz = z - c[2];
		if (tilt) {
			const ty = cs * py + sn * pz;
			pz = -sn * py + cs * pz;
			py = ty;
		}
		const ax = px / r[0];
		const ay = py / r[1];
		const az = pz / r[2];
		const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
		const bx = ax / r[0];
		const by = ay / r[1];
		const bz = az / r[2];
		const k1 = Math.sqrt(bx * bx + by * by + bz * bz);
		return k1 < 1e-9 ? -Math.min(r[0], r[1], r[2]) : (k0 * (k0 - 1)) / k1;
	};
};

/** rounded box, half extents b (without the rounding r) */
const roundBox = (c: number[], b: number[], r: number): SDF => {
	return (x, y, z) => {
		const qx = Math.abs(x - c[0]) - b[0];
		const qy = Math.abs(y - c[1]) - b[1];
		const qz = Math.abs(z - c[2]) - b[2];
		const ox = Math.max(qx, 0);
		const oy = Math.max(qy, 0);
		const oz = Math.max(qz, 0);
		return Math.sqrt(ox * ox + oy * oy + oz * oz) + Math.min(Math.max(qx, qy, qz), 0) - r;
	};
};

type Key = number[];
/** Catmull-Rom through keys [t, v0, v1, ...], clamped at the ends */
const profile = (keys: Key[]) => {
	const n = keys[0].length - 1;
	const out = new Array<number>(n).fill(0);
	return (t: number) => {
		if (t <= keys[0][0]) {
			for (let c = 0; c < n; c++) out[c] = keys[0][c + 1];
			return out;
		}
		const last = keys[keys.length - 1];
		if (t >= last[0]) {
			for (let c = 0; c < n; c++) out[c] = last[c + 1];
			return out;
		}
		let i = 0;
		while (keys[i + 1][0] < t) i++;
		const k0 = keys[Math.max(0, i - 1)];
		const k1 = keys[i];
		const k2 = keys[i + 1];
		const k3 = keys[Math.min(keys.length - 1, i + 2)];
		const u = (t - k1[0]) / (k2[0] - k1[0]);
		const u2 = u * u;
		const u3 = u2 * u;
		for (let c = 1; c <= n; c++) {
			const p0 = k0[c];
			const p1 = k1[c];
			const p2 = k2[c];
			const p3 = k3[c];
			out[c - 1] =
				0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
		}
		return out;
	};
};

/**
 * Lofted body section: super-elliptic cross-sections (half width a, half depth
 * b, centre offset cz) interpolated along y, capped by y0 and top(z).
 */
const loft = (keys: Key[], power: number, y0: number, top: (z: number) => number): SDF => {
	const at = profile(keys);
	// bounding cylinder, for a cheap early out far from the surface
	const y1 = keys[keys.length - 1][0];
	const reach = Math.max(...keys.map((k) => Math.max(k[1], k[2]) + Math.abs(k[3])));
	return (x, y, z) => {
		const bound = Math.max(y0 - y, y - y1, Math.hypot(x, z) - reach);
		if (bound > 0.05) return bound;
		const [a, b, cz] = at(y);
		const u = Math.abs(x) / a;
		const v = Math.abs(z - cz) / b;
		const rho = power === 2 ? Math.sqrt(u * u + v * v) : Math.pow(Math.pow(u, power) + Math.pow(v, power), 1 / power);
		const d = (rho - 1) * Math.min(a, b);
		return smax(smax(d, y0 - y, 0.012), y - top(z), 0.012);
	};
};

/** evaluate an SDF in a bone's local frame (rigid matrix, local -> figure) */
const inFrame = (m: THREE.Matrix4, sdf: SDF): SDF => {
	const e = m.clone().invert().elements;
	return (x, y, z) =>
		sdf(
			e[0] * x + e[4] * y + e[8] * z + e[12],
			e[1] * x + e[5] * y + e[9] * z + e[13],
			e[2] * x + e[6] * y + e[10] * z + e[14]
		);
};

// ------------------------------------------------------------- surface nets

type Field = { sdf: SDF; min: number[]; max: number[]; cell: number; band?: number };

/**
 * Meshes the zero level set of an SDF with naive surface nets: one vertex per
 * cell that the surface crosses, one quad per crossed grid edge. Only blocks
 * near the surface are sampled at full resolution.
 */
const surfaceNets = ({ sdf, min, max, cell, band = 1.2 }: Field) => {
	const B = 4; // fine cells per coarse block
	const nb = [0, 1, 2].map((a) => Math.ceil((max[a] - min[a]) / (cell * B)));
	const n = nb.map((v) => v * B + 1); // fine points per axis
	const [nx, ny, nz] = n;
	const values = new Float32Array(nx * ny * nz).fill(NaN);
	const idx = (i: number, j: number, k: number) => i + nx * (j + ny * k);
	const sample = (i: number, j: number, k: number) => {
		const id = idx(i, j, k);
		let v = values[id];
		if (v !== v) {
			v = sdf(min[0] + i * cell, min[1] + j * cell, min[2] + k * cell);
			values[id] = v;
		}
		return v;
	};

	// coarse pass: which blocks may contain surface
	const reach = band * cell * B * Math.sqrt(3);
	const active = new Uint8Array(nb[0] * nb[1] * nb[2]);
	for (let k = 0; k < nb[2]; k++)
		for (let j = 0; j < nb[1]; j++)
			for (let i = 0; i < nb[0]; i++) {
				const d = sample(i * B + B / 2, j * B + B / 2, k * B + B / 2);
				if (Math.abs(d) < reach) active[i + nb[0] * (j + nb[1] * k)] = 1;
			}

	// fine pass: vertices in crossed cells
	const cellVertex = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
	const cidx = (i: number, j: number, k: number) => i + (nx - 1) * (j + (ny - 1) * k);
	const positions: number[] = [];
	const corner = new Float32Array(8);
	const EDGES = [
		[0, 1], [2, 3], [4, 5], [6, 7],
		[0, 2], [1, 3], [4, 6], [5, 7],
		[0, 4], [1, 5], [2, 6], [3, 7]
	];
	for (let bk = 0; bk < nb[2]; bk++)
		for (let bj = 0; bj < nb[1]; bj++)
			for (let bi = 0; bi < nb[0]; bi++) {
				if (!active[bi + nb[0] * (bj + nb[1] * bk)]) continue;
				for (let k = bk * B; k < bk * B + B; k++)
					for (let j = bj * B; j < bj * B + B; j++)
						for (let i = bi * B; i < bi * B + B; i++) {
							let mask = 0;
							for (let c = 0; c < 8; c++) {
								const v = sample(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1));
								corner[c] = v;
								if (v < 0) mask |= 1 << c;
							}
							if (mask === 0 || mask === 255) continue;
							let sx = 0;
							let sy = 0;
							let sz = 0;
							let count = 0;
							for (const [a, b] of EDGES) {
								const va = corner[a];
								const vb = corner[b];
								if (va < 0 === vb < 0) continue;
								const t = va / (va - vb);
								sx += (a & 1) + ((b & 1) - (a & 1)) * t;
								sy += ((a >> 1) & 1) + (((b >> 1) & 1) - ((a >> 1) & 1)) * t;
								sz += ((a >> 2) & 1) + (((b >> 2) & 1) - ((a >> 2) & 1)) * t;
								count++;
							}
							cellVertex[cidx(i, j, k)] = positions.length / 3;
							positions.push(
								min[0] + (i + sx / count) * cell,
								min[1] + (j + sy / count) * cell,
								min[2] + (k + sz / count) * cell
							);
						}
			}

	// quads around every crossed grid edge
	const indices: number[] = [];
	let holes = 0;
	const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
		if (a < 0 || b < 0 || c < 0 || d < 0) {
			holes++;
			return;
		}
		if (flip) indices.push(a, c, b, a, d, c);
		else indices.push(a, b, c, a, c, d);
	};
	for (let k = 1; k < nz - 1; k++)
		for (let j = 1; j < ny - 1; j++)
			for (let i = 1; i < nx - 1; i++) {
				const v0 = values[idx(i, j, k)];
				if (v0 !== v0) continue;
				const inside = v0 < 0;
				const vx = values[idx(i + 1, j, k)];
				if (vx === vx && vx < 0 !== inside)
					quad(cidx(i, j - 1, k - 1), cidx(i, j, k - 1), cidx(i, j, k), cidx(i, j - 1, k), !inside);
				const vy = values[idx(i, j + 1, k)];
				if (vy === vy && vy < 0 !== inside)
					quad(cidx(i - 1, j, k - 1), cidx(i - 1, j, k), cidx(i, j, k), cidx(i, j, k - 1), !inside);
				const vz = values[idx(i, j, k + 1)];
				if (vz === vz && vz < 0 !== inside)
					quad(cidx(i - 1, j - 1, k), cidx(i, j - 1, k), cidx(i, j, k), cidx(i - 1, j, k), !inside);
			}
	for (let q = 0; q < indices.length; q++) indices[q] = cellVertex[indices[q]];

	// pull the vertices onto the surface and take normals from the gradient
	const count = positions.length / 3;
	const normals = new Float32Array(count * 3);
	const eps = cell * 0.25;
	for (let v = 0; v < count; v++) {
		let x = positions[v * 3];
		let y = positions[v * 3 + 1];
		let z = positions[v * 3 + 2];
		let gx = 0;
		let gy = 0;
		let gz = 0;
		for (let step = 0; step < 1; step++) {
			const d = sdf(x, y, z);
			gx = sdf(x + eps, y, z) - sdf(x - eps, y, z);
			gy = sdf(x, y + eps, z) - sdf(x, y - eps, z);
			gz = sdf(x, y, z + eps) - sdf(x, y, z - eps);
			const g2 = (gx * gx + gy * gy + gz * gz) / (4 * eps * eps);
			if (g2 < 1e-8) break;
			const s = d / g2 / (2 * eps);
			// never move a vertex further than half a cell (keeps creases tidy)
			const mx = clamp(-gx * s, -cell * 0.5, cell * 0.5);
			const my = clamp(-gy * s, -cell * 0.5, cell * 0.5);
			const mz = clamp(-gz * s, -cell * 0.5, cell * 0.5);
			x += mx;
			y += my;
			z += mz;
		}
		positions[v * 3] = x;
		positions[v * 3 + 1] = y;
		positions[v * 3 + 2] = z;
		const gl = Math.hypot(gx, gy, gz) || 1;
		normals[v * 3] = gx / gl;
		normals[v * 3 + 1] = gy / gl;
		normals[v * 3 + 2] = gz / gl;
	}

	// winding from the field gradient (robust against the quad orientation)
	for (let t = 0; t < indices.length; t += 3) {
		const a = indices[t] * 3;
		const b = indices[t + 1] * 3;
		const c = indices[t + 2] * 3;
		const ux = positions[b] - positions[a];
		const uy = positions[b + 1] - positions[a + 1];
		const uz = positions[b + 2] - positions[a + 2];
		const wx = positions[c] - positions[a];
		const wy = positions[c + 1] - positions[a + 1];
		const wz = positions[c + 2] - positions[a + 2];
		const fx = uy * wz - uz * wy;
		const fy = uz * wx - ux * wz;
		const fz = ux * wy - uy * wx;
		const nxs = normals[a] + normals[b] + normals[c];
		const nys = normals[a + 1] + normals[b + 1] + normals[c + 1];
		const nzs = normals[a + 2] + normals[b + 2] + normals[c + 2];
		if (fx * nxs + fy * nys + fz * nzs < 0) {
			const tmp = indices[t + 1];
			indices[t + 1] = indices[t + 2];
			indices[t + 2] = tmp;
		}
	}

	return { positions: new Float32Array(positions), normals, indices, holes };
};

/** soft ambient occlusion from the distance field, 0 (dark) .. 1 */
const occlusion = (sdf: SDF, p: Float32Array, n: Float32Array, v: number, step: number) => {
	let occ = 0;
	let w = 1;
	for (let i = 1; i <= 4; i++) {
		const h = step * i;
		const d = sdf(p[v * 3] + n[v * 3] * h, p[v * 3 + 1] + n[v * 3 + 1] * h, p[v * 3 + 2] + n[v * 3 + 2] * h);
		occ += (h - Math.max(d, 0)) * w;
		w *= 0.6;
	}
	return clamp(1 - (occ / step) * 0.22, 0.35, 1);
};

const linear = (hex: string) => new THREE.Color(hex);

// ------------------------------------------------------------ the skeleton

type Rig = {
	figure: THREE.Group;
	pelvis: Joint;
	torso: Joint;
	head: Joint;
	arms: Array<{ shoulder: Joint; elbow: Joint; wrist: Joint; side: number }>;
	legs: Array<Leg>;
	bones: Joint[];
};

const joint = (name: string, parent: THREE.Object3D, x: number, y: number, z: number) => {
	const j = new Joint();
	j.name = name;
	j.position.set(x, y, z);
	parent.add(j);
	return j;
};

const buildRig = (figure: THREE.Group): Rig => {
	const pelvis = joint('pelvis', figure, 0, PELVIS_Y, 0);
	const torso = joint('torso', pelvis, 0, TORSO_Y - PELVIS_Y, 0);
	const head = joint('head', torso, HEAD[0], HEAD[1] - TORSO_Y, HEAD[2]);
	const arms = [-1, 1].map((side) => {
		const name = side > 0 ? 'L' : 'R';
		const shoulder = joint(`shoulder${name}`, torso, side * SHOULDER[0], SHOULDER[1] - TORSO_Y, SHOULDER[2]);
		const elbow = joint(`elbow${name}`, shoulder, 0, -UPPER, 0);
		const wrist = joint(`wrist${name}`, elbow, 0, -FORE, 0);
		return { shoulder, elbow, wrist, side };
	});
	const legs = [-1, 1].map((side) => {
		const name = side > 0 ? 'L' : 'R';
		// hips hang directly off the figure, so hip.position.y is the hip height
		const hip = joint(`hip${name}`, figure, side * HIP_X, HIP_Y, 0);
		const knee = joint(`knee${name}`, hip, 0, -THIGH, 0);
		const ankle = joint(`ankle${name}`, knee, 0, -SHIN, 0);
		return { hip, knee, ankle, side };
	});
	const bones = [
		pelvis,
		torso,
		head,
		...arms.flatMap((a) => [a.shoulder, a.elbow, a.wrist]),
		...legs.flatMap((l) => [l.hip, l.knee, l.ankle])
	];
	return { figure, pelvis, torso, head, arms, legs, bones };
};

/** the pose the mesh is modelled (and bound) in */
const setBindPose = (rig: Rig) => {
	for (const b of rig.bones) b.rotation.set(0, 0, 0);
	for (const arm of rig.arms) arm.shoulder.rotation.z = arm.side * ARM_BIND;
	for (const leg of rig.legs) leg.hip.rotation.z = leg.side * LEG_REST_Z;
	rig.figure.updateMatrixWorld(true);
};

// ------------------------------------------------------------- body shape

type Body = {
	sdf: SDF;
	/** distance per region: skin, tee, trousers, hair */
	regions: (x: number, y: number, z: number, out: number[]) => void;
	/** blush weight on the cheeks, for vertex colour */
	blush: (x: number, y: number, z: number) => number;
};

const buildBodyField = (rig: Rig): Body => {
	const headM = rig.head.matrixWorld;

	// ---- head, face and neck (head-local, origin at the head pivot)
	const cranium = ellipsoid([0, 0.093, -0.004], [0.077, 0.1, 0.097]);
	const jaw = ellipsoid([0, 0.018, 0.027], [0.062, 0.07, 0.068]);
	const chin = ellipsoid([0, -0.032, 0.066], [0.027, 0.022, 0.024]);
	const jawAngles = [-1, 1].map((s) => ellipsoid([s * 0.05, 0.0, -0.004], [0.02, 0.032, 0.036]));
	const cheeks = [-1, 1].map((s) => ellipsoid([s * 0.043, 0.043, 0.056], [0.03, 0.022, 0.028]));
	const brow = ellipsoid([0, 0.086, 0.077], [0.058, 0.016, 0.018]);
	const nose = roundCone([0, 0.078, 0.09], [0, 0.04, 0.105], 0.008, 0.0125);
	const nostrils = ellipsoid([0, 0.038, 0.096], [0.02, 0.011, 0.011]);
	const ears = [-1, 1].map((s) => ellipsoid([s * 0.079, 0.052, -0.014], [0.013, 0.03, 0.02]));
	const neck = roundCone([0, -0.175, -0.003], [0, 0.02, -0.014], 0.057, 0.05);
	const sockets = [-1, 1].map((s) => ellipsoid([s * 0.032, 0.058, 0.088], [0.021, 0.019, 0.011]));
	const headLocal: SDF = (x, y, z) => {
		const cy = clamp(y, -0.18, 0.1);
		const bound = Math.hypot(x, y - cy, z) - 0.13;
		if (bound > 0.06) return bound;
		let d = smin(cranium(x, y, z), jaw(x, y, z), 0.04);
		d = smin(d, chin(x, y, z), 0.025);
		d = smin(d, smin(jawAngles[0](x, y, z), jawAngles[1](x, y, z), 0.01), 0.03);
		d = smin(d, Math.min(cheeks[0](x, y, z), cheeks[1](x, y, z)), 0.025);
		d = smin(d, brow(x, y, z), 0.025);
		d = smin(d, smin(nose(x, y, z), nostrils(x, y, z), 0.01), 0.012);
		d = smin(d, Math.min(ears[0](x, y, z), ears[1](x, y, z)), 0.008);
		d = smax(d, -Math.min(sockets[0](x, y, z), sockets[1](x, y, z)), 0.01);
		return smin(d, neck(x, y, z), 0.04);
	};
	const headSdf = inFrame(headM, headLocal);

	// ---- hair: a shell over the skull, cut along a hairline
	const hairShell = ellipsoid([0, 0.096, -0.006], [0.087, 0.113, 0.109]);
	// volume on top, swept from a side part on his left towards his right
	const quiff = ellipsoid([-0.012, 0.168, 0.02], [0.064, 0.036, 0.06], -0.25);
	const sweep = ellipsoid([-0.028, 0.16, -0.012], [0.062, 0.042, 0.08]);
	// hairline height (head-local y) over the angle around the head, 0 = front
	const hairline = profile([
		[0, 0.152],
		[0.55, 0.14],
		[1.05, 0.105],
		[1.25, 0.06],
		[1.42, 0.088],
		[1.8, 0.086],
		[2.3, 0.04],
		[Math.PI, 0.02]
	]);
	const hairLocal: SDF = (x, y, z) => {
		const vol = smin(hairShell(x, y, z), smin(quiff(x, y, z), sweep(x, y, z), 0.03), 0.035);
		if (vol > 0.05) return vol;
		const angle = Math.abs(Math.atan2(x, z + 0.006));
		const line = hairline(angle)[0];
		// thin at the hairline, full volume a little above it
		const taper = 0.009 * (1 - smoothstep(0, 0.035, y - line));
		return smax(vol + taper, line - y, 0.006);
	};
	const hairSdf = inFrame(headM, hairLocal);

	// ---- tee: lofted torso plus sleeves
	const torsoLoft = loft(
		[
			[0.86, 0.17, 0.114, 0.0],
			[0.95, 0.163, 0.109, 0.0],
			[1.05, 0.152, 0.106, 0.006],
			[1.15, 0.155, 0.11, 0.012],
			[1.25, 0.164, 0.118, 0.016],
			[1.35, 0.172, 0.123, 0.013],
			[1.43, 0.176, 0.117, 0.002],
			[1.5, 0.165, 0.098, -0.01],
			[1.535, 0.12, 0.078, -0.014],
			[1.565, 0.07, 0.062, -0.012]
		],
		2.5,
		0.86,
		(z) => 1.566 - 0.32 * Math.max(0, z)
	);
	const sleeves = rig.arms.map((arm) => {
		const cone = roundCone([0, 0, 0], [0, -0.17, 0], 0.064, 0.059);
		return inFrame(arm.shoulder.matrixWorld, (x, y, z) => {
			const bound = Math.hypot(x, y - clamp(y, -0.17, 0), z) - 0.065;
			if (bound > 0.06) return bound;
			return smax(cone(x, y, z), -(y + 0.15), 0.01);
		});
	});
	const tee: SDF = (x, y, z) => {
		let d = torsoLoft(x, y, z);
		for (const s of sleeves) d = smin(d, s(x, y, z), 0.05);
		return d;
	};

	// ---- bare arms and hands (shoulder-local: straight down -y in the bind pose)
	const armSdfs = rig.arms.map((arm) => {
		const s = arm.side;
		const inward = -s;
		const W = -(UPPER + FORE); // wrist height in shoulder space
		const upper = roundCone([0, 0, 0], [0, -UPPER, 0], 0.047, 0.039);
		const biceps = ellipsoid([0, -0.17, 0.008], [0.043, 0.09, 0.046]);
		const triceps = ellipsoid([0, -0.175, -0.008], [0.04, 0.095, 0.042]);
		const elbow = ellipsoid([0, -UPPER, -0.006], [0.036, 0.04, 0.036]);
		const fore = roundCone([0, -UPPER, 0], [0, W + 0.01, 0], 0.04, 0.026);
		const foreMuscle = ellipsoid([s * 0.004, -UPPER - 0.075, 0.002], [0.042, 0.085, 0.041]);
		const wristFlat = ellipsoid([0, W + 0.025, 0], [0.02, 0.045, 0.03]);
		// hand: palm faces the body, fingers point down, thumb in front
		// low-poly hand: a mitten (palm and closed fingers) with a thumb in front
		const palm = roundBox([inward * 0.002, W - 0.05, 0.002], [0.012, 0.042, 0.034], 0.012);
		const fingers = roundBox([inward * 0.008, W - 0.118, -0.002], [0.011, 0.036, 0.031], 0.011);
		const thumb = roundCone([inward * 0.006, W - 0.032, 0.032], [inward * 0.02, W - 0.084, 0.05], 0.014, 0.011);
		const handCentre = W - 0.1 * HAND_SCALE;
		const local: SDF = (x, y, z) => {
			const cy = clamp(y, W - 0.2 * HAND_SCALE, 0);
			const bound = Math.hypot(x, y - cy, z) - 0.07;
			if (bound > 0.06) return bound;
			let d = smin(upper(x, y, z), biceps(x, y, z), 0.03);
			d = smin(d, triceps(x, y, z), 0.03);
			d = smin(d, elbow(x, y, z), 0.03);
			d = smin(d, fore(x, y, z), 0.03);
			d = smin(d, foreMuscle(x, y, z), 0.035);
			d = smin(d, wristFlat(x, y, z), 0.02);
			// hand only where it can matter; drawn HAND_SCALE times larger around
			// the wrist, so it reads as a hand in the low-poly look
			const dh = Math.hypot(x, y - handCentre, z) - 0.14 * HAND_SCALE;
			if (dh > 0.03) return Math.min(d, dh);
			const hx = x / HAND_SCALE;
			const hy = W + (y - W) / HAND_SCALE;
			const hz = z / HAND_SCALE;
			let h = smin(palm(hx, hy, hz), fingers(hx, hy, hz), 0.02);
			h = smin(h, thumb(hx, hy, hz), 0.012);
			return smin(d, h * HAND_SCALE, 0.02);
		};
		return inFrame(arm.shoulder.matrixWorld, local);
	});

	// ---- trousers: pelvis with each leg blended in separately
	const pelvisLoft = loft(
		[
			[0.72, 0.06, 0.05, -0.004],
			[0.75, 0.125, 0.088, -0.008],
			[0.8, 0.163, 0.108, -0.012],
			[0.86, 0.17, 0.112, -0.01],
			[0.93, 0.164, 0.106, -0.003],
			[1.0, 0.156, 0.101, 0.0]
		],
		2,
		0.7,
		() => 1.0
	);
	const glutes = [-1, 1].map((s) => ellipsoid([s * 0.062, 0.835, -0.045], [0.078, 0.095, 0.072]));
	const pelvis: SDF = (x, y, z) =>
		smin(pelvisLoft(x, y, z), Math.min(glutes[0](x, y, z), glutes[1](x, y, z)), 0.04);
	const legSdfs = rig.legs.map((leg) => {
		const thigh = roundCone([0, 0.02, 0], [0, -THIGH, 0.002], 0.094, 0.07);
		const quads = ellipsoid([0, -0.16, 0.012], [0.086, 0.16, 0.088]);
		const shin = roundCone([0, -THIGH, 0.003], [0, -THIGH - SHIN, 0], 0.068, 0.066);
		const hem = -(HIP_Y - 0.05); // trouser hem at y = 0.05
		const local: SDF = (x, y, z) => {
			// cheap bound: a capsule around the whole leg
			const cy = clamp(y, -THIGH - SHIN, 0);
			const bound = Math.hypot(x, y - cy, z) - 0.1;
			if (bound > 0.06) return bound;
			let d = smin(thigh(x, y, z), quads(x, y, z), 0.04);
			d = smin(d, shin(x, y, z), 0.02);
			return smax(d, hem - y, 0.01);
		};
		return inFrame(leg.hip.matrixWorld, local);
	});
	const trousers: SDF = (x, y, z) => {
		const p = pelvis(x, y, z);
		return Math.min(smin(p, legSdfs[0](x, y, z), 0.05), smin(p, legSdfs[1](x, y, z), 0.05));
	};

	const skin: SDF = (x, y, z) => Math.min(headSdf(x, y, z), armSdfs[0](x, y, z), armSdfs[1](x, y, z));
	const headCentre = new THREE.Vector3(0, 0.07, 0).applyMatrix4(headM);
	const hair: SDF = (x, y, z) => {
		const far = Math.hypot(x - headCentre.x, y - headCentre.y, z - headCentre.z) - 0.2;
		return far > 0.03 ? far : hairSdf(x, y, z);
	};

	const sdf: SDF = (x, y, z) => {
		let d = tee(x, y, z);
		if (y < 1.05) d = Math.min(d, trousers(x, y, z));
		d = Math.min(d, skin(x, y, z));
		if (y > 1.6) d = Math.min(d, hair(x, y, z));
		return d;
	};

	const cheekCentres = [-1, 1].map((s) => new THREE.Vector3(s * 0.045, 0.04, 0.08).applyMatrix4(headM));
	const noseTip = new THREE.Vector3(0, 0.045, 0.11).applyMatrix4(headM);

	return {
		sdf,
		regions: (x, y, z, out) => {
			out[0] = skin(x, y, z);
			out[1] = tee(x, y, z);
			out[2] = trousers(x, y, z);
			out[3] = hair(x, y, z);
		},
		blush: (x, y, z) => {
			let b = 0;
			for (const c of cheekCentres) b += Math.exp(-((x - c.x) ** 2 + (y - c.y) ** 2 + (z - c.z) ** 2) / (2 * 0.02 ** 2));
			b += 0.5 * Math.exp(-((x - noseTip.x) ** 2 + (y - noseTip.y) ** 2 + (z - noseTip.z) ** 2) / (2 * 0.012 ** 2));
			return Math.min(1, b);
		}
	};
};

// ----------------------------------------------------------- skin weights

/**
 * Bone weights per vertex: each limb takes over along its axis with a soft
 * band around the joint (and only close to the limb, so the torso does not
 * follow the arm), the rest is split between pelvis, torso and head by height.
 */
const computeWeights = (rig: Rig, positions: Float32Array) => {
	const count = positions.length / 3;
	const skinIndex = new Uint16Array(count * 4);
	const skinWeight = new Float32Array(count * 4);
	const boneId = new Map(rig.bones.map((b, i) => [b, i]));
	const inv = (o: THREE.Object3D) => o.matrixWorld.clone().invert();
	const arms = rig.arms.map((a) => ({ ...a, inv: inv(a.shoulder) }));
	const legs = rig.legs.map((l) => ({ ...l, inv: inv(l.hip) }));
	const p = new THREE.Vector3();
	const q = new THREE.Vector3();
	const pairs: Array<[number, number]> = [];

	for (let v = 0; v < count; v++) {
		p.fromArray(positions, v * 3);
		pairs.length = 0;
		let limbs = 0;

		for (const arm of arms) {
			q.copy(p).applyMatrix4(arm.inv);
			const s = -q.y;
			const radial = Math.hypot(q.x, q.z);
			const w = smoothstep(-0.045, 0.06, s) * (1 - smoothstep(0.075, 0.105, radial));
			if (w <= 0) continue;
			const toFore = smoothstep(UPPER - 0.05, UPPER + 0.05, s);
			const toHand = smoothstep(UPPER + FORE - 0.06, UPPER + FORE + 0.025, s);
			pairs.push([boneId.get(arm.shoulder)!, w * (1 - toFore)]);
			pairs.push([boneId.get(arm.elbow)!, w * (toFore - toHand)]);
			pairs.push([boneId.get(arm.wrist)!, w * toHand]);
			limbs += w;
		}
		for (const leg of legs) {
			q.copy(p).applyMatrix4(leg.inv);
			const s = -q.y;
			const radial = Math.hypot(q.x, q.z);
			const w = smoothstep(-0.04, 0.09, s) * (1 - smoothstep(0.1, 0.15, radial));
			if (w <= 0) continue;
			const toShin = smoothstep(THIGH - 0.06, THIGH + 0.05, s);
			pairs.push([boneId.get(leg.hip)!, w * (1 - toShin)]);
			pairs.push([boneId.get(leg.knee)!, w * toShin]);
			limbs += w;
		}
		if (limbs > 1) {
			for (const pair of pairs) pair[1] /= limbs;
			limbs = 1;
		}
		const base = 1 - limbs;
		if (base > 0) {
			const toHead = smoothstep(1.565, 1.645, p.y) * (1 - smoothstep(0.1, 0.14, Math.abs(p.x)));
			const toTorso = smoothstep(0.9, 1.1, p.y);
			pairs.push([boneId.get(rig.head)!, base * toHead]);
			pairs.push([boneId.get(rig.torso)!, base * (1 - toHead) * toTorso]);
			pairs.push([boneId.get(rig.pelvis)!, base * (1 - toHead) * (1 - toTorso)]);
		}

		pairs.sort((a, b) => b[1] - a[1]);
		let sum = 0;
		for (let i = 0; i < 4 && i < pairs.length; i++) sum += pairs[i][1];
		for (let i = 0; i < 4; i++) {
			const pair = pairs[i];
			skinIndex[v * 4 + i] = pair ? pair[0] : 0;
			skinWeight[v * 4 + i] = pair && sum > 0 ? pair[1] / sum : i === 0 ? 1 : 0;
		}
	}
	return { skinIndex, skinWeight };
};

// --------------------------------------------------------------- geometry

/** clothing edges (bind pose, figure space) */
const HEM_Y = 0.875; // lower edge of the tee
const SLEEVE_END = -0.15; // along the upper arm, shoulder space
/** crew neck: lower at the front */
const collarY = (z: number) => 1.553 - 0.32 * Math.max(0, z);

/**
 * Cut a triangle soup (xyz per vertex, three vertices per triangle) along the
 * zero level of `side`: a triangle crossing it becomes three, each on one
 * side. Winding is kept.
 */
const splitTriangles = (soup: number[], side: (x: number, y: number, z: number) => number) => {
	const out: number[] = [];
	const v = [0, 0, 0].map(() => [0, 0, 0]);
	const d = [0, 0, 0];
	const lerp = (a: number[], b: number[], da: number, db: number) => {
		const t = da / (da - db);
		return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
	};
	for (let t = 0; t < soup.length; t += 9) {
		for (let k = 0; k < 3; k++) {
			v[k] = [soup[t + k * 3], soup[t + k * 3 + 1], soup[t + k * 3 + 2]];
			d[k] = side(v[k][0], v[k][1], v[k][2]);
		}
		const pos = d.filter((x) => x > 1e-6).length;
		const neg = d.filter((x) => x < -1e-6).length;
		if (pos === 0 || neg === 0) {
			for (let k = 0; k < 9; k++) out.push(soup[t + k]);
			continue;
		}
		// the vertex alone on its side goes first (cyclic order kept)
		let lone = 0;
		for (let k = 0; k < 3; k++) {
			const others = [d[(k + 1) % 3], d[(k + 2) % 3]];
			if (others.every((o) => Math.sign(o) !== Math.sign(d[k]) || o === 0)) lone = k;
		}
		const a = v[lone];
		const b = v[(lone + 1) % 3];
		const c = v[(lone + 2) % 3];
		const da = d[lone];
		const db = d[(lone + 1) % 3];
		const dc = d[(lone + 2) % 3];
		// the edges from the lone vertex cross the cut (unless a vertex sits on it)
		const ab = Math.sign(db) === Math.sign(da) || db === 0 ? b : lerp(a, b, da, db);
		const ac = Math.sign(dc) === Math.sign(da) || dc === 0 ? c : lerp(a, c, da, dc);
		out.push(...a, ...ab, ...ac, ...ab, ...b, ...c, ...ab, ...c, ...ac);
	}
	return out;
};

let bodyGeometry: THREE.BufferGeometry | null = null;
let shoeGeometry: THREE.BufferGeometry | null = null;

const buildBodyGeometry = (rig: Rig) => {
	if (bodyGeometry) return bodyGeometry;
	const body = buildBodyField(rig);
	// 1. the smooth body surface, at a moderate resolution
	const surface = surfaceNets({
		sdf: body.sdf,
		min: [-0.75, 0.03, -0.22],
		max: [0.75, 1.9, 0.24],
		cell: SURFACE_CELL
	});
	let geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.BufferAttribute(surface.positions, 3));
	geometry.setIndex(Array.from(surface.indices));
	// 2. low-poly: collapse it to a few big facets
	const vertexCount = surface.positions.length / 3;
	geometry = new SimplifyModifier().modify(geometry, Math.max(0, vertexCount - LOW_POLY_VERTICES));
	// 3. every triangle its own vertices; cut them along the clothing edges
	// (hem, sleeve ends, collar), so each facet lies on one side of an edge
	// and the edges come out straight
	geometry = geometry.toNonIndexed();
	const armInverse = rig.arms.map((arm) => arm.shoulder.matrixWorld.clone().invert());
	const local = new THREE.Vector3();
	const sleeveCut = (i: number) => (x: number, y: number, z: number) =>
		local.set(x, y, z).applyMatrix4(armInverse[i]).y - SLEEVE_END;
	let triangles = Array.from(geometry.getAttribute('position').array as Float32Array);
	triangles = splitTriangles(triangles, (_x, y) => y - HEM_Y);
	triangles = splitTriangles(triangles, sleeveCut(0));
	triangles = splitTriangles(triangles, sleeveCut(1));
	triangles = splitTriangles(triangles, (_x, y, z) => y - collarY(z));
	const positions = new Float32Array(triangles);
	geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
	const count = positions.length / 3;

	/** clothing by the same edges the mesh was cut along */
	const classify = (x: number, y: number, z: number, best: number) => {
		if (best === 3) return 3; // hair
		for (let i = 0; i < rig.arms.length; i++) {
			local.set(x, y, z).applyMatrix4(armInverse[i]);
			if (local.y < 0.03 && Math.hypot(local.x, local.z) < 0.11) return local.y > SLEEVE_END ? 1 : 0;
		}
		if (y > 1.42 && Math.abs(x) < 0.2) return y < collarY(z) ? 1 : 0; // neck / collar
		if (best === 1 || best === 2) return y >= HEM_Y ? 1 : 2; // tee / trousers
		return best;
	};

	const colors = new Float32Array(count * 3);
	const palette = [linear(C.skin), linear(C.tee), linear(C.jeans), linear(C.hair)];
	const shade = linear(C.skinShade);
	const regions = [0, 0, 0, 0];
	const color = new THREE.Color();
	for (let t = 0; t < count; t += 3) {
		let x = 0;
		let y = 0;
		let z = 0;
		for (let k = 0; k < 3; k++) {
			x += positions[(t + k) * 3] / 3;
			y += positions[(t + k) * 3 + 1] / 3;
			z += positions[(t + k) * 3 + 2] / 3;
		}
		body.regions(x, y, z, regions);
		let best = 0;
		for (let r = 1; r < 4; r++) if (regions[r] < regions[best]) best = r;
		best = classify(x, y, z, best);
		color.copy(palette[best]);
		if (best === 0 && y < 1.0) color.lerp(shade, 0.35); // hands a touch deeper
		for (let k = 0; k < 3; k++) colors.set([color.r, color.g, color.b], (t + k) * 3);
	}

	const { skinIndex, skinWeight } = computeWeights(rig, positions);
	geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
	geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
	geometry.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
	geometry.computeVertexNormals();
	geometry.computeBoundingSphere();
	bodyGeometry = geometry;
	return geometry;
};

/** sneaker in ankle space (ground at y = -ANKLE_Y), toe towards +z */
const buildShoeGeometry = () => {
	if (shoeGeometry) return shoeGeometry;
	const G = -ANKLE_Y; // ground
	const heel = ellipsoid([0, G + 0.058, -0.035], [0.064, 0.064, 0.066]);
	const toeBox = ellipsoid([0, G + 0.044, 0.115], [0.068, 0.045, 0.14]);
	const instep = roundCone([0, G + 0.08, -0.01], [0, G + 0.05, 0.17], 0.06, 0.044);
	const collar = roundCone([0, G + 0.068, -0.022], [0, G + 0.11, -0.024], 0.06, 0.057);
	const shape: SDF = (x, y, z) => {
		const d = smin(heel(x, y, z), toeBox(x, y, z), 0.05);
		return smin(smin(d, instep(x, y, z), 0.03), collar(x, y, z), 0.03);
	};
	const upper: SDF = (x, y, z) => Math.max(shape(x, y, z), G + 0.016 - y);
	// the sole follows the outline of the foot just above it (rounded toe and
	// heel), a touch inset, so it never sticks out past the upper
	const sole: SDF = (x, y, z) => Math.max(shape(x, G + 0.03, z) + 0.002, Math.abs(y - (G + 0.011)) - 0.011);
	// low-poly: convex hulls over a few points of each surface (upper, sole)
	const hull = (part: SDF, keep: (y: number) => boolean, every: number) => {
		const surface = surfaceNets({
			sdf: part,
			min: [-0.1, G - 0.01, -0.13],
			max: [0.1, G + 0.17, 0.28],
			cell: 0.008,
			band: 3
		});
		const points: THREE.Vector3[] = [];
		for (let v = 0; v < surface.positions.length / 3; v += every) {
			const y = surface.positions[v * 3 + 1];
			if (keep(y)) points.push(new THREE.Vector3(surface.positions[v * 3], y, surface.positions[v * 3 + 2]));
		}
		return new ConvexGeometry(points).toNonIndexed();
	};
	const upperHull = hull(upper, () => true, 23);
	const soleHull = hull(sole, () => true, 7);
	const colorize = (g: THREE.BufferGeometry, hex: string) => {
		const c = linear(hex);
		const colors = new Float32Array(g.getAttribute('position').count * 3);
		for (let k = 0; k < colors.length; k += 3) colors.set([c.r, c.g, c.b], k);
		g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
		g.deleteAttribute('normal');
		return g;
	};
	const geometry = mergeGeometries([colorize(upperHull, C.shoe), colorize(soleHull, C.stripe)])!;
	geometry.computeVertexNormals();
	geometry.computeBoundingSphere();
	shoeGeometry = geometry;
	return geometry;
};

// ---------------------------------------------------------------- materials

const materials = new Map<string, THREE.Material>();
const mat = (key: string, make: () => THREE.Material) => {
	if (!materials.has(key)) materials.set(key, make());
	return materials.get(key)!;
};
const vertexColored = (roughness: number) =>
	mat(
		`vc:${roughness}`,
		() => new THREE.MeshStandardMaterial({ vertexColors: true, roughness, metalness: 0, flatShading: true })
	);
const solid = (color: string, roughness = 0.6) =>
	mat(`${color}:${roughness}`, () => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, flatShading: true }));

const shared = {
	ball: null as THREE.IcosahedronGeometry | null,
	capsule: null as THREE.CapsuleGeometry | null
};
const ball = () => (shared.ball ??= new THREE.IcosahedronGeometry(1, 1));
const capsule = () => (shared.capsule ??= new THREE.CapsuleGeometry(1, 1, 1, 5));

const part = (
	geometry: THREE.BufferGeometry,
	material: THREE.Material,
	position: [number, number, number],
	scale: [number, number, number],
	rotation: [number, number, number] = [0, 0, 0]
) => {
	const m = new THREE.Mesh(geometry, material);
	m.position.set(...position);
	m.scale.set(...scale);
	m.rotation.set(...rotation);
	return m;
};

/** eyes, brows and lips, rigid on the head bone (head-local coordinates) */
const buildFace = (head: Joint) => {
	// low-poly: just small dark eyes and brows, like the rest built from facets
	for (const side of [-1, 1]) {
		head.add(part(ball(), solid(C.pupil, 0.5), [side * 0.034, 0.056, 0.086], [0.009, 0.011, 0.006]));
		head.add(part(ball(), solid(C.brow, 0.8), [side * 0.036, 0.082, 0.09], [0.019, 0.0055, 0.006], [0, 0, side * -0.1]));
	}
};

// ------------------------------------------------------------------ figure

export const buildAvatar = (): Avatar => {
	const root = new THREE.Group();
	const figure = new THREE.Group();
	root.add(figure);
	const rig = buildRig(figure);

	setBindPose(rig);
	const geometry = buildBodyGeometry(rig);
	const body = new THREE.SkinnedMesh(geometry, vertexColored(0.74));
	body.name = 'body';
	// bounds change with every pose; the figure is always on screen anyway
	body.frustumCulled = false;
	figure.add(body);
	figure.updateMatrixWorld(true);
	body.bind(new THREE.Skeleton(rig.bones));

	buildFace(rig.head);
	const shoeGeometry = buildShoeGeometry();
	for (const leg of rig.legs) {
		const shoe = new THREE.Mesh(shoeGeometry, vertexColored(0.68));
		shoe.rotation.y = leg.side * 0.18;
		leg.ankle.add(shoe);
	}

	// relaxed rest pose (same as avatar.ts): arms hang loosely, elbows barely
	// bent, palms towards the thighs, legs a touch apart
	for (const arm of rig.arms) {
		const s = arm.side;
		arm.shoulder.rotation.set(0.03, 0, s * 0.15);
		arm.elbow.rotation.set(-0.16, 0, s * 0.04);
		arm.wrist.rotation.set(0, s * 0.15, s * -0.04);
	}
	for (const leg of rig.legs) leg.hip.rotation.set(0, 0, leg.side * LEG_REST_Z);

	figure.position.y = -HEIGHT / 2;
	return { root, figure, torso: rig.torso, head: rig.head, arms: rig.arms, legs: rig.legs, height: HEIGHT };
};
