/**
 * The figure from a rigged glTF model (Mixamo skeleton), driven by the same
 * motion code as before.
 *
 * Gait, gestures and look-at set rotations on a small invisible "proxy" rig
 * with the joint conventions of avatar.ts (limbs point down −y in their rest
 * frame, identity bind orientation). Every frame, `update()` copies each proxy
 * joint's rotation onto the matching Mixamo bone (retargeting): the bone gets
 * the proxy's rotation relative to the pose in which the proxy matches the
 * model's bind pose (T-pose).
 *
 * Model: "Dude - LOD Man character" by Egunoff (https://skfb.ly/6TYpB),
 * CC BY 4.0, recoloured (black tee and trousers, dark shoes).
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { base } from '$app/paths';
import { Joint, buildAvatar as buildSkinnedAvatar, type Avatar } from './avatar-skinned';

const HEIGHT = 1.86;
const MODEL_URL = `${base}/models/avatar.glb`;

let model: THREE.Group | null = null;

/** resolves once the model is loaded (or failed: then the built-in figure is used) */
export const avatarReady: Promise<void> =
	typeof window === 'undefined'
		? Promise.resolve()
		: new GLTFLoader()
				.loadAsync(MODEL_URL)
				.then((gltf) => {
					model = gltf.scene;
				})
				.catch((error) => {
					console.warn('avatar model could not be loaded, using the built-in figure', error);
				});

type Pair = {
	proxy: THREE.Object3D;
	bone: THREE.Bone;
	/** proxy world rotation (figure space) in the pose that matches the bind pose */
	proxyBind: THREE.Quaternion;
	/** bone world rotation (figure space) in the bind pose */
	boneBind: THREE.Quaternion;
};

const boneName = (name: string) => name.replace(/^mixamorig[:_]?/, '').replace(/_\d+$/, '');

const findBones = (root: THREE.Object3D) => {
	const bones = new Map<string, THREE.Bone>();
	root.traverse((object) => {
		if ((object as THREE.Bone).isBone) bones.set(boneName(object.name), object as THREE.Bone);
	});
	return bones;
};

const worldPos = (object: THREE.Object3D, into: THREE.Object3D) =>
	into.worldToLocal(object.getWorldPosition(new THREE.Vector3()));

/** rotation that turns `from` into `to` (both unit vectors), shortest arc */
const arc = (from: THREE.Vector3, to: THREE.Vector3) => new THREE.Quaternion().setFromUnitVectors(from, to);

const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const FORWARD = new THREE.Vector3(0, 0, 1);

export const buildAvatar = (): Avatar => {
	if (!model) return buildSkinnedAvatar();

	const root = new THREE.Group();
	const figure = new THREE.Group();
	root.add(figure);

	// the model, scaled to HEIGHT, feet on the floor, centred on the hips,
	// facing +z
	const scene = model.clone(true);
	const holder = new THREE.Group();
	holder.add(scene);
	figure.add(holder);
	// clone() shares the skeletons with the original: rebind to the cloned bones
	const bones = findBones(scene);
	scene.traverse((object) => {
		const mesh = object as THREE.SkinnedMesh;
		if (!mesh.isSkinnedMesh) return;
		mesh.frustumCulled = false;
		mesh.castShadow = false;
		const cloned = mesh.skeleton.bones.map((b) => bones.get(boneName(b.name)) ?? b);
		mesh.bind(new THREE.Skeleton(cloned, mesh.skeleton.boneInverses), mesh.bindMatrix);
		const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
		for (const material of materials) {
			const m = material as THREE.MeshStandardMaterial;
			m.envMapIntensity = 0;
			if (m.map) m.map.anisotropy = 4;
		}
	});

	const bone = (name: string) => {
		const found = bones.get(name);
		if (!found) throw new Error(`avatar model: bone ${name} missing`);
		return found;
	};

	figure.updateMatrixWorld(true);
	const box = new THREE.Box3().setFromObject(scene, true);
	const scale = HEIGHT / (box.max.y - box.min.y);
	holder.scale.setScalar(scale);
	holder.updateMatrixWorld(true);
	// face +z: the toes must be in front of the ankles
	if (worldPos(bone('LeftToeBase'), figure).z < worldPos(bone('LeftFoot'), figure).z) holder.rotation.y = Math.PI;
	holder.updateMatrixWorld(true);
	const box2 = new THREE.Box3().setFromObject(scene, true);
	const hips = worldPos(bone('Hips'), figure);
	holder.position.set(-hips.x, -box2.min.y, -hips.z);
	figure.updateMatrixWorld(true);

	// which Mixamo side is +x (the figure's left, side +1)?
	const leftIsPlusX = worldPos(bone('LeftUpLeg'), figure).x > 0;
	const sideName = (side: number) => ((side > 0) === leftIsPlusX ? 'Left' : 'Right');

	const at = (name: string) => worldPos(bone(name), figure);
	const dir = (from: string, to: string) => at(to).sub(at(from)).normalize();
	const bindWorld = (name: string) => bone(name).getWorldQuaternion(new THREE.Quaternion());
	const figureWorld = figure.getWorldQuaternion(new THREE.Quaternion()).invert();
	const boneBind = (name: string) => figureWorld.clone().multiply(bindWorld(name));

	const pairs: Pair[] = [];
	const map = (proxy: THREE.Object3D, name: string, proxyDir: THREE.Vector3, boneDir: THREE.Vector3) =>
		pairs.push({ proxy, bone: bone(name), proxyBind: arc(proxyDir, boneDir), boneBind: boneBind(name) });

	const joint = (parent: THREE.Object3D, position: THREE.Vector3) => {
		const j = new Joint();
		j.position.copy(position);
		parent.add(j);
		return j;
	};

	// proxy rig, from the model's joint positions (figure space at bind)
	const torsoPos = at('Spine');
	const torso = joint(figure, torsoPos);
	const headPos = at('Head');
	const head = joint(torso, headPos.clone().sub(torsoPos));
	map(torso, 'Spine', UP, dir('Spine', 'Neck'));
	map(head, 'Head', UP, dir('Head', 'HeadTop_End'));

	const arms = [1, -1].map((side) => {
		const n = sideName(side);
		const shoulderPos = at(`${n}Arm`);
		const upper = shoulderPos.distanceTo(at(`${n}ForeArm`));
		const lower = at(`${n}ForeArm`).distanceTo(at(`${n}Hand`));
		const shoulder = joint(torso, shoulderPos.clone().sub(torsoPos));
		const elbow = joint(shoulder, new THREE.Vector3(0, -upper, 0));
		const wrist = joint(elbow, new THREE.Vector3(0, -lower, 0));
		map(shoulder, `${n}Arm`, DOWN, dir(`${n}Arm`, `${n}ForeArm`));
		map(elbow, `${n}ForeArm`, DOWN, dir(`${n}ForeArm`, `${n}Hand`));
		map(wrist, `${n}Hand`, DOWN, dir(`${n}Hand`, `${n}HandMiddle1`));
		return { shoulder, elbow, wrist, side };
	});

	const legs = [1, -1].map((side) => {
		const n = sideName(side);
		const hipPos = at(`${n}UpLeg`);
		const kneePos = at(`${n}Leg`);
		const hip = joint(figure, new THREE.Vector3(hipPos.x, hipPos.y, 0));
		const knee = joint(hip, new THREE.Vector3(0, -(hipPos.y - kneePos.y), 0));
		// the gait expects the ankle pivot on the floor
		const ankle = joint(knee, new THREE.Vector3(0, -kneePos.y, 0));
		map(hip, `${n}UpLeg`, DOWN, dir(`${n}UpLeg`, `${n}Leg`));
		map(knee, `${n}Leg`, DOWN, dir(`${n}Leg`, `${n}Foot`));
		const toe = at(`${n}ToeBase`).sub(at(`${n}Foot`));
		map(ankle, `${n}Foot`, FORWARD, toe.normalize());
		return { hip, knee, ankle, side };
	});

	// bind-pose matching: at this point the proxy is at identity, so the proxy
	// world rotation of the bind-equivalent pose is exactly `proxyBind`

	// relaxed rest pose (same as avatar.ts)
	for (const arm of arms) {
		const s = arm.side;
		arm.shoulder.rotation.set(0.03, 0, s * 0.15);
		arm.elbow.rotation.set(-0.16, 0, s * 0.04);
		arm.wrist.rotation.set(0, s * 0.15, s * -0.04);
	}
	for (const leg of legs) leg.hip.rotation.set(0, 0, leg.side * 0.03);

	const proxyWorld = new THREE.Quaternion();
	const parentWorld = new THREE.Quaternion();
	const target = new THREE.Quaternion();
	const inverseBind = pairs.map((p) => p.proxyBind.clone().invert());
	// world rotation of the figure at bind: identity; at runtime the bone's
	// world target is proxyWorld · proxyBind⁻¹ · boneBind (all in world space,
	// since figure-space bind values were measured with an identity figure)
	const update = () => {
		root.updateMatrixWorld(true);
		pairs.forEach((p, i) => {
			p.proxy.getWorldQuaternion(proxyWorld);
			target.copy(proxyWorld).multiply(inverseBind[i]).multiply(p.boneBind);
			p.bone.parent!.getWorldQuaternion(parentWorld);
			p.bone.quaternion.copy(parentWorld.invert().multiply(target));
			p.bone.updateMatrixWorld(true);
		});
	};
	update();

	figure.position.y = -HEIGHT / 2;
	return { root, figure, torso, head, arms, legs, height: HEIGHT, update };
};
