/**
 * The low-poly figure of Lasse: a skinned mesh made in Blender (see
 * tools/avatar) on a small skeleton. The geometry comes as compact data in
 * avatar-mesh.json, so it is there at once, without loading a model file.
 *
 * Rest pose and rotation conventions (used by gait.ts, gestures.ts and
 * BlurredAvatar.svelte): x = his left, y up, z forward; all joints have no
 * rotation when he stands straight with the arms hanging down.
 */
import * as THREE from 'three';
import mesh from './avatar-mesh.json';

type Joint = THREE.Bone;
export type Leg = { hip: Joint; knee: Joint; ankle: Joint; toe: Joint; side: number };
export type Arm = { shoulder: Joint; elbow: Joint; wrist: Joint; side: number };

export type Avatar = {
	root: THREE.Group;
	/** everything above the legs: moves up and down while walking */
	figure: THREE.Group;
	/** the hips turn and tilt here without moving the legs */
	pelvis: Joint;
	/** spine: lean, twist and breathing */
	torso: Joint;
	head: Joint;
	arms: Arm[];
	legs: Leg[];
	/** height of the ankle joint above the floor */
	ankleY: number;
	height: number;
};

const HEIGHT = 1.86;

const bytes = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** one colour per facet: every triangle gets its own three vertices */
const buildGeometry = () => {
	const position = new Int16Array(bytes(mesh.position).buffer);
	const skinIndex = bytes(mesh.skinIndex);
	const skinWeight = bytes(mesh.skinWeight);
	const triangles = new Uint16Array(bytes(mesh.triangles).buffer);
	const kinds = bytes(mesh.triangleKind);
	const palette = mesh.colors.map((c) => new THREE.Color(c));

	const n = triangles.length;
	const out = {
		position: new Float32Array(n * 3),
		color: new Float32Array(n * 3),
		skinIndex: new Uint16Array(n * 4),
		skinWeight: new Float32Array(n * 4)
	};
	for (let i = 0; i < n; i++) {
		const v = triangles[i];
		for (let k = 0; k < 3; k++) out.position[i * 3 + k] = position[v * 3 + k] / mesh.scale;
		palette[kinds[Math.floor(i / 3)]].toArray(out.color, i * 3);
		let sum = 0;
		for (let k = 0; k < 4; k++) sum += skinWeight[v * 4 + k];
		for (let k = 0; k < 4; k++) {
			out.skinIndex[i * 4 + k] = skinIndex[v * 4 + k];
			out.skinWeight[i * 4 + k] = skinWeight[v * 4 + k] / sum;
		}
	}
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute('position', new THREE.BufferAttribute(out.position, 3));
	geometry.setAttribute('color', new THREE.BufferAttribute(out.color, 3));
	geometry.setAttribute('skinIndex', new THREE.BufferAttribute(out.skinIndex, 4));
	geometry.setAttribute('skinWeight', new THREE.BufferAttribute(out.skinWeight, 4));
	geometry.computeVertexNormals();
	return geometry;
};

type BoneName = keyof typeof mesh.joints;

const buildRig = (figure: THREE.Group) => {
	const at = (name: BoneName) => new THREE.Vector3().fromArray(mesh.joints[name]);
	const bones = new Map<string, Joint>();
	const add = (name: string, parent: THREE.Object3D, position: THREE.Vector3) => {
		const bone = new THREE.Bone();
		bone.name = name;
		bone.position.copy(position);
		parent.add(bone);
		bones.set(name, bone);
		return bone;
	};
	const between = (a: BoneName, b: BoneName) => at(b).sub(at(a));
	/** limbs hang straight down in their own frame */
	const down = (a: BoneName, b: BoneName) => new THREE.Vector3(0, -between(a, b).length(), 0);

	const pelvis = add('pelvis', figure, at('pelvis'));
	const torso = add('torso', pelvis, between('pelvis', 'torso'));
	const head = add('head', torso, between('torso', 'head'));
	const sides = [
		['R', -1],
		['L', 1]
	] as const;
	const arms: Arm[] = sides.map(([s, side]) => {
		const shoulder = add(`shoulder${s}`, torso, between('torso', `shoulder${s}`));
		const elbow = add(`elbow${s}`, shoulder, down(`shoulder${s}`, `elbow${s}`));
		const wrist = add(`wrist${s}`, elbow, down(`elbow${s}`, `wrist${s}`));
		return { shoulder, elbow, wrist, side };
	});
	const legs: Leg[] = sides.map(([s, side]) => {
		// the hips hang off the figure, so hip.position.y is the hip height
		const hip = add(`hip${s}`, figure, at(`hip${s}`));
		const knee = add(`knee${s}`, hip, down(`hip${s}`, `knee${s}`));
		const ankle = add(`ankle${s}`, knee, down(`knee${s}`, `ankle${s}`));
		const toe = add(`toe${s}`, ankle, between(`ankle${s}`, `toe${s}`));
		return { hip, knee, ankle, toe, side };
	});
	return { pelvis, torso, head, arms, legs, bones: mesh.bones.map((name) => bones.get(name)!) };
};

let geometry: THREE.BufferGeometry | null = null;
let material: THREE.Material | null = null;

export const buildAvatar = (): Avatar => {
	const root = new THREE.Group();
	const figure = new THREE.Group();
	root.add(figure);
	const { bones, ...rig } = buildRig(figure);

	// the pose the mesh was made in: arms spread, legs a touch apart, feet flat
	for (const arm of rig.arms) arm.shoulder.rotation.z = arm.side * mesh.armBind;
	for (const leg of rig.legs) {
		leg.hip.rotation.z = leg.side * mesh.legBind;
		leg.ankle.rotation.z = -leg.side * mesh.legBind;
	}

	geometry ??= buildGeometry();
	// both sides: the clothes are open shells (sleeves, hems)
	material ??= new THREE.MeshStandardMaterial({
		vertexColors: true,
		roughness: 0.74,
		metalness: 0,
		flatShading: true,
		side: THREE.DoubleSide
	});
	const body = new THREE.SkinnedMesh(geometry, material);
	body.name = 'body';
	// bounds change with every pose; the figure is always on screen anyway
	body.frustumCulled = false;
	figure.add(body);
	figure.updateMatrixWorld(true);
	body.bind(new THREE.Skeleton(bones));

	// relaxed rest pose: arms hang loosely, elbows barely bent, palms towards
	// the thighs
	for (const { shoulder, elbow, wrist, side: s } of rig.arms) {
		shoulder.rotation.set(0.03, 0, s * 0.15);
		elbow.rotation.set(-0.16, 0, s * 0.04);
		wrist.rotation.set(0, s * 0.15, s * -0.04);
	}
	for (const leg of rig.legs) {
		leg.hip.rotation.set(0, 0, 0);
		leg.ankle.rotation.set(0, 0, 0);
	}

	figure.position.y = -HEIGHT / 2;
	return { root, figure, ...rig, ankleY: mesh.joints.ankleL[1], height: HEIGHT };
};
