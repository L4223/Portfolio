"""
Builds the low-poly figure of the website in Blender and exports it as JSON.

    blender -b --factory-startup -P build_avatar.py -- <makehuman dir> <out.json> <out.blend> [<preview.png>]

The anatomy comes from the MakeHuman base mesh (CC0, see README.md). It is
moved into a simple bind pose (straight legs, arms out by ARM_BIND), dressed
(tee, trousers, sneakers, hair are separate shells), reduced to a few big
facets and weighted to the bones the website animates.

Space: x = his left, y = up (0 = floor), z = forward, metres.
"""
import base64
import gzip
import json
import math
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

argv = sys.argv[sys.argv.index("--") + 1 :]
MH, OUT_JSON, OUT_BLEND = argv[:3]
PREVIEW = argv[3] if len(argv) > 3 else None

HEIGHT = 1.84  # without hair
ARM_BIND = 0.7
LEG_BIND = 0.045
HIP_X = 0.1

COLORS = {
    "skin": "#e8b89c",
    "tee": "#1d1d21",
    "collar": "#2a2a30",
    "trousers": "#30333c",
    "hair": "#5a4231",
    "shoe": "#25262b",
    "sole": "#7a7a81",
    "eye": "#1c1c22",
    "brow": "#4a3527",
}

# ------------------------------------------------------------- base mesh

groups, verts, name = {}, [], None
for line in open(f"{MH}/base.obj"):
    p = line.split()
    if not p:
        continue
    if p[0] == "v":
        verts.append([float(c) for c in p[1:4]])
    elif p[0] == "g":
        name = p[1]
        groups.setdefault(name, [])
    elif p[0] == "f":
        groups[name].append([int(c.split("/")[0]) - 1 for c in p[1:]])
V = np.array(verts)


def target(file, weight):
    for line in gzip.open(f"{MH}/{file}.target.gz", "rt"):
        p = line.split()
        if len(p) == 4 and p[0][0] != "#":
            V[int(p[0])] += weight * np.array([float(c) for c in p[1:]])


target("caucasian-male-young", 1)
target("universal-male-young-averagemuscle-minweight", 0.25)
target("male-young-averagemuscle-averageweight-idealproportions", 0.35)

used = sorted({i for f in groups["body"] for i in f})
V[:, 1] -= V[used][:, 1].min()
V *= HEIGHT / V[used][:, 1].max()


def cube(n):
    return V[sorted({i for f in groups[n] for i in f})].mean(0)


J = {n[6:]: cube(n) for n in groups if n.startswith("joint-")}

# ---------------------------------------------------- weights -> our bones

BONES = ["pelvis", "torso", "head"]
for s in "RL":
    BONES += [f"shoulder{s}", f"elbow{s}", f"wrist{s}"]
for s in "RL":
    BONES += [f"hip{s}", f"knee{s}", f"ankle{s}", f"toe{s}"]
B = {b: i for i, b in enumerate(BONES)}


def split(bone):
    """which of our bones a MakeHuman bone belongs to, with shares"""
    base, _, s = bone.partition(".")
    if base in ("root", "pelvis", "spine05"):
        return {"pelvis": 1}
    if base == "spine04":
        return {"pelvis": 0.45, "torso": 0.55}
    if base.startswith(("spine", "breast", "clavicle")) or base == "neck01":
        return {"torso": 1}
    if base == "shoulder01":
        return {"torso": 0.6, f"shoulder{s}": 0.4}
    if base == "neck02":
        return {"torso": 0.5, "head": 0.5}
    if base.startswith("upperarm"):
        return {f"shoulder{s}": 1}
    if base.startswith("lowerarm"):
        return {f"elbow{s}": 1}
    if base.startswith(("wrist", "metacarpal", "finger")):
        return {f"wrist{s}": 1}
    if base.startswith("upperleg"):
        return {f"hip{s}": 1}
    if base.startswith("lowerleg"):
        return {f"knee{s}": 1}
    if base.startswith("foot"):
        return {f"ankle{s}": 1}
    if base.startswith("toe"):
        return {f"toe{s}": 1}
    return {"head": 1}


W = np.zeros((len(V), len(BONES)))
half_twist = np.zeros(len(V))  # share of the lower forearm, turns half with the hand
raw = json.load(open(f"{MH}/weights.default.json"))["weights"]
for bone, pairs in raw.items():
    for share_bone, share in split(bone).items():
        for i, w in pairs:
            W[i, B[share_bone]] += w * share
    if bone.startswith("lowerarm02"):
        for i, w in pairs:
            half_twist[i] += w
total = W.sum(1)
W[total == 0, B["pelvis"]] = 1
W /= W.sum(1)[:, None]

# --------------------------------------------------------- bind pose

DOWN = Vector((0, -1, 0))


def align(a, b):
    return Vector(a).rotation_difference(Vector(b)).to_matrix()


def about(new, rot, old):
    """rotate about the old joint and put it on the new one"""
    return Matrix.Translation(Vector(new)) @ rot.to_4x4() @ Matrix.Translation(-Vector(old))


REST = {"pelvis": (0, 0.95, 0), "torso": (0, 1.04, -0.005), "head": (0, 1.625, 0.012)}
pose = {"pelvis": Matrix(), "torso": Matrix(), "head": Matrix()}
half_pose = {}
for s, side in (("R", -1), ("L", 1)):
    k = s.lower()
    j = lambda n: Vector(J[f"{k}-{n}"])
    # leg: straight, tilted out by LEG_BIND; the foot stays flat
    thigh = (j("knee") - j("upper-leg")).length
    shin = (j("ankle") - j("knee")).length
    out = Vector((side * math.sin(LEG_BIND), -math.cos(LEG_BIND), 0))
    ankle_y = j("ankle").y
    hip = Vector((side * HIP_X, ankle_y + (thigh + shin) * math.cos(LEG_BIND), 0))
    knee = hip + out * thigh
    ankle = knee + out * shin
    toe = ankle + Vector((0, 0.024 - ankle_y, 0.137))
    REST[f"hip{s}"], REST[f"knee{s}"], REST[f"ankle{s}"], REST[f"toe{s}"] = hip, knee, ankle, toe
    pose[f"hip{s}"] = about(hip, align(j("knee") - j("upper-leg"), out), j("upper-leg"))
    pose[f"knee{s}"] = about(knee, align(j("ankle") - j("knee"), out), j("knee"))
    pose[f"ankle{s}"] = pose[f"toe{s}"] = Matrix.Translation(ankle - j("ankle"))
    # arm: straight, out by ARM_BIND, thumb forward
    axis = Vector((side * math.sin(ARM_BIND), -math.cos(ARM_BIND), 0))
    shoulder = j("shoulder") + Vector((-side * 0.012, 0, -0.012))
    elbow = shoulder + axis * (j("elbow") - j("shoulder")).length * 1.06
    wrist = elbow + axis * (j("hand") - j("elbow")).length * 0.97
    REST[f"shoulder{s}"], REST[f"elbow{s}"], REST[f"wrist{s}"] = shoulder, elbow, wrist
    pose[f"shoulder{s}"] = about(shoulder, align(j("elbow") - j("shoulder"), axis), j("shoulder"))
    fore = align(j("hand") - j("elbow"), axis)
    hand = align(j("finger-3-2") - j("hand"), axis)
    thumb = hand @ (j("finger-1-3") - j("hand"))
    thumb -= axis * thumb.dot(axis)
    ahead = Vector((-side * 0.25 * math.cos(ARM_BIND), -0.25 * math.sin(ARM_BIND), 1)).normalized()
    turn = math.atan2(axis.dot(thumb.cross(ahead)), thumb.dot(ahead))
    pose[f"elbow{s}"] = about(elbow, fore, j("elbow"))
    half_pose[f"elbow{s}"] = about(elbow, Matrix.Rotation(turn * 0.5, 3, axis) @ fore, j("elbow"))
    pose[f"wrist{s}"] = about(wrist, Matrix.Rotation(turn, 3, axis) @ hand, j("hand"))
    print("BIND", s, "twist", round(turn, 2), "thigh", round(thigh, 3), "shin", round(shin, 3), "hip", round(hip.y, 3))

hom = np.c_[V, np.ones(len(V))]
P = np.zeros((len(V), 3))
for b, i in B.items():
    moved = (hom @ np.array(pose[b]).T)[:, :3]
    if b in half_pose:
        h = np.clip(half_twist, 0, 1)[:, None]
        moved = moved * (1 - h) + (hom @ np.array(half_pose[b]).T)[:, :3] * h
    P += W[:, i : i + 1] * moved

# relaxed hands: fingers together (they are spread in the base mesh) and
# curled towards the palm, a little more from finger to finger
for s, side in (("R", -1), ("L", 1)):
    k = s.lower()
    axis = Vector((side * math.sin(ARM_BIND), -math.cos(ARM_BIND), 0))
    inward = Vector((-side * math.cos(ARM_BIND), -math.sin(ARM_BIND), 0))
    hand = pose[f"wrist{s}"]
    joints = {f: [hand @ Vector(J[f"{k}-finger-{f}-{n}"]) for n in "1234"] for f in "12345"}

    def turn_part(f, n, rot):
        """turn a finger from its n-th joint on (skin and joints)"""
        global P
        w = np.zeros(len(V))
        for m in range(n, 4):
            for i, x in raw[f"finger{f}-{m}.{s}"]:
                w[i] += x
        c = joints[f][n - 1].copy()
        q = (P - np.array(c)) @ np.array(rot).T + np.array(c)
        P = P * (1 - w[:, None]) + q * w[:, None]
        for m in range(n - 1, 4):
            joints[f][m] = rot @ (joints[f][m] - c) + c

    for f, curl in (("2", 0.3), ("3", 0.38), ("4", 0.44), ("5", 0.5)):
        now = (joints[f][3] - joints[f][0]).normalized()
        flat = (now - inward * now.dot(inward)).normalized()
        turn_part(f, 1, Matrix.Identity(3).lerp(align(flat, axis), 0.85).to_quaternion().to_matrix())
        for n, share in ((1, 0.8), (2, 1.2), (3, 0.8)):
            bend = Matrix.Rotation(curl * share, 3, axis.cross(inward))
            turn_part(f, n, bend)
    # the thumb lies along the hand
    now = (joints["1"][3] - joints["1"][1]).normalized()
    want = (axis + inward * 0.25 + Vector((0, 0, 0.35))).normalized()
    turn_part("1", 2, Matrix.Identity(3).lerp(align(now, want), 0.7).to_quaternion().to_matrix())

# ------------------------------------------------------------- helpers


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def to_blender(p):
    return (p[0], -p[2], p[1])


def from_blender(c):
    return np.array((c[0], c[2], -c[1]))


bpy.ops.wm.read_factory_settings(use_empty=True)
collection = bpy.context.collection


def make(name, points, faces):
    ids = sorted({i for f in faces for i in f})
    lookup = {o: n for n, o in enumerate(ids)}
    me = bpy.data.meshes.new(name)
    me.from_pydata([to_blender(points[i]) for i in ids], [], [[lookup[i] for i in f] for f in faces])
    me.update()
    o = bpy.data.objects.new(name, me)
    collection.objects.link(o)
    return o


def smooth(points, faces, rounds, amount=0.5, mask=None):
    """Laplacian smoothing on the mesh, open borders stay"""
    n = len(points)
    edges, seen = set(), {}
    for f in faces:
        for a, b in zip(f, f[1:] + f[:1]):
            e = (min(a, b), max(a, b))
            edges.add(e)
            seen[e] = seen.get(e, 0) + 1
    e = np.array(sorted(edges))
    border = {i for k, c in seen.items() if c == 1 for i in k}
    k = np.full(n, amount) if mask is None else amount * mask
    k[list(border)] = 0
    points = points.copy()
    for _ in range(rounds):
        acc, cnt = np.zeros((n, 3)), np.zeros(n)
        np.add.at(acc, e[:, 0], points[e[:, 1]])
        np.add.at(acc, e[:, 1], points[e[:, 0]])
        np.add.at(cnt, e[:, 0], 1)
        np.add.at(cnt, e[:, 1], 1)
        ok = cnt > 0
        points[ok] += (acc[ok] / cnt[ok][:, None] - points[ok]) * k[ok][:, None]
    return points


def normals(points, faces):
    n = np.zeros_like(points)
    for f in faces:
        a, b, c = points[f[0]], points[f[1]], points[f[2]]
        m = np.cross(b - a, c - a)
        for i in f:
            n[i] += m
    length = np.linalg.norm(n, axis=1)
    return n / np.where(length > 0, length, 1)[:, None]


def decimate(o, triangles, symmetry=False):
    o.data.calc_loop_triangles()
    now = len(o.data.loop_triangles)
    m = o.modifiers.new("d", "TRIANGULATE")
    m = o.modifiers.new("d", "DECIMATE")
    m.ratio = min(1, triangles / now)
    m.use_symmetry = symmetry
    m.symmetry_axis = "X"
    apply(o)


def apply(o):
    dep = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dep))
    o.modifiers.clear()
    o.data = me


def cut(o, point, normal, fill=False):
    """remove everything on the side the normal points to (figure space)"""
    bm = bmesh.new()
    bm.from_mesh(o.data)
    geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    r = bmesh.ops.bisect_plane(bm, geom=geom, plane_co=to_blender(point), plane_no=to_blender(normal), clear_outer=True)
    if fill:
        bmesh.ops.contextual_create(bm, geom=[e for e in r["geom_cut"] if isinstance(e, bmesh.types.BMEdge)])
    bm.to_mesh(o.data)
    bm.free()


# ------------------------------------------------------------------ skin

# crew neck: the edge runs around the base of the neck, lower at the front
NECK = Vector((0, 0, 0.025))


def neckline(a):
    """height of the edge over the direction from the neck, 0 = front"""
    return float(np.interp(abs(a), [0, 0.5, 1.1, 1.6, 2.3, math.pi], [1.512, 1.52, 1.55, 1.567, 1.572, 1.572]))



body = groups["body"]
bodyP = P.copy()
# keep only what can be seen from outside (no mouth cavity, eye sockets' inside)
tree = BVHTree.FromPolygons([Vector(p) for p in bodyP], body)
dirs = []
for i in range(48):
    y = 1 - 2 * (i + 0.5) / 48
    a = i * 2.399963
    r = math.sqrt(1 - y * y)
    dirs.append(Vector((math.cos(a) * r, y, math.sin(a) * r)))
bn = normals(bodyP, body)


def visible(f):
    c = Vector(np.mean([bodyP[i] for i in f], 0))
    n = Vector(np.mean([bn[i] for i in f], 0))
    if c.y < 1.5:
        return True
    n.normalize()
    free = sum(1 for d in dirs if d.dot(n) > 0.15 and tree.ray_cast(c + n * 0.0015, d, 0.4)[0] is None)
    return free > 4


shoulders = {s: (Vector(REST[f"shoulder{s}"]), (Vector(REST[f"elbow{s}"]) - Vector(REST[f"shoulder{s}"])).normalized()) for s in "RL"}


def along_arm(p):
    s = "L" if p[0] > 0 else "R"
    o, a = shoulders[s]
    return (Vector(p) - o).dot(a)


SLEEVE = 0.215  # length of the sleeve along the arm
armW = W[:, [B[f"{n}{s}"] for n in ("shoulder", "elbow", "wrist") for s in "RL"]].sum(1)
centre_of = lambda f: np.mean([bodyP[i] for i in f], 0)
arm_faces, head_faces = [], []
for f in body:
    c = centre_of(f)
    if armW[f].mean() > 0.6 and along_arm(c) > SLEEVE - 0.035:
        arm_faces.append(f)
    elif c[1] + 0.5 * (c[2] - 0.06) > 1.545 - 0.045 and abs(c[0]) < 0.118 and visible(f):  # down to just below the collar
        head_faces.append(f)

headP = smooth(bodyP, head_faces, 2, 0.4)
# the skin under the tee lies a little deeper, so it never pokes through
for i in {i for f in head_faces for i in f}:
    under = neckline(math.atan2(headP[i][0], headP[i][2] - NECK.z)) - headP[i][1]
    headP[i] -= bn[i] * 0.022 * float(smoothstep(-0.002, 0.014, under))
# a friendly face: the corners of the mouth a little up
for sx in (-1, 1):
    d = headP - np.array((sx * 0.028, 1.652, 0.125))
    headP[:, 1] += 0.007 * np.exp(-(d[:, 0] ** 2 + d[:, 1] ** 2) / (2 * 0.009**2)) * (d[:, 2] > -0.05)
head = make("head", headP, head_faces)
bm = bmesh.new()
bm.from_mesh(head.data)
# drop loose bits (eyelid insides), close eye and mouth openings
islands, todo = [], set(bm.verts)
while todo:
    stack, isle = [todo.pop()], []
    while stack:
        v = stack.pop()
        isle.append(v)
        for e in v.link_edges:
            o = e.other_vert(v)
            if o in todo:
                todo.remove(o)
                stack.append(o)
    islands.append(isle)
islands.sort(key=len)
for isle in islands[:-1]:
    bmesh.ops.delete(bm, geom=isle, context="VERTS")
holes = [e for e in bm.edges if e.is_boundary and min(v.co.z for v in e.verts) > 1.6]
bmesh.ops.holes_fill(bm, edges=holes, sides=200)
bm.to_mesh(head.data)
bm.free()
decimate(head, 620, True)

hands = make("arms", bodyP, arm_faces)
decimate(hands, 760, False)

# ------------------------------------------------------------------- tee

class Drape:
    """
    Cloth stretched over the body: on every height the outline is the convex
    hull of the body there, so it spans hollows (between the chest muscles,
    the buttocks, along the spine) in one smooth curve. Below `fall` it hangs
    straight down from the widest point above.
    """

    STEP = 0.02
    BINS = 72

    def __init__(self, points, ids, low, high, fall=None, blur=3):
        self.levels = np.arange(low, high + 1e-6, self.STEP)
        phi = np.arange(self.BINS) / self.BINS * math.tau
        around = np.c_[np.sin(phi), np.cos(phi)]
        q = points[ids]
        grid = []
        for h in self.levels:
            near = q[np.abs(q[:, 1] - h) < 0.016]
            support = (near[:, [0, 2]] @ around.T).max(0)
            turn = np.cos(phi[:, None] - phi[None, :])
            grid.append(np.where(turn > 0.05, support[None, :] / np.maximum(turn, 0.05), 9).min(1))
        grid = np.array(grid)
        for _ in range(blur):  # no edges from one height to the next
            grid = (np.vstack([grid[:1], grid[:-1]]) + 2 * grid + np.vstack([grid[1:], grid[-1:]])) / 4
        if fall:
            for l in range(len(grid) - 2, -1, -1):
                if self.levels[l] < fall:
                    grid[l] = np.maximum(grid[l], grid[l + 1] * 0.998)
        self.grid = grid

    def __call__(self, a, h):
        u = (a % math.tau) / math.tau * self.BINS
        b, f = int(u), u - int(u)
        v = float(np.clip((h - self.levels[0]) / self.STEP, 0, len(self.levels) - 1.001))
        l, g = int(v), v - int(v)
        row = self.grid[l] * (1 - g) + self.grid[l + 1] * g
        return row[b % self.BINS] * (1 - f) + row[(b + 1) % self.BINS] * f


# The tee is not the body's skin moved outwards (muscles would show), but three
# plain shapes melted into one: a tube for the trunk, the smoothed shoulders
# and two sleeves.
y = P[:, 1]
AXIS_Z = 0.0
body_ids = np.array(sorted({i for f in body for i in f}))
soft = smooth(P, body, 14, 0.6)
trunk_ids = [i for i in body_ids if armW[i] < 0.5 and abs(P[i][0]) < 0.19 and 0.8 < y[i] < 1.5]
hang = Drape(soft, trunk_ids, 0.82, 1.46, fall=1.33, blur=8)

SIDES = 40
rings = []
for h in np.arange(0.82, 1.4601, 0.02):
    low = float(smoothstep(1.25, 0.9, h))
    ease = (0.016 + 0.008 * low) * float(smoothstep(1.5, 1.38, h))
    ring = []
    for q in range(SIDES):
        a = q / SIDES * math.tau
        rr = hang(a, h) + ease + 0.004 * low * math.sin(5 * a + 0.6)
        rr *= 1 - 0.3 * float(smoothstep(1.36, 1.47, h))  # closes like a dome under the shoulders
        ring.append([math.sin(a) * rr, h, AXIS_Z + math.cos(a) * rr])
    rings.append(ring)


def tube(rings):
    m = len(rings[0])
    faces = [[q * m + e, q * m + (e + 1) % m, (q + 1) * m + (e + 1) % m, (q + 1) * m + e] for q in range(len(rings) - 1) for e in range(m)]
    return np.array([p for ring in rings for p in ring]), faces + [list(range(m))[::-1], [(len(rings) - 1) * m + e for e in range(m)]]


def melt(name, pieces, rounds):
    """closed shapes -> one smooth skin"""
    bm = bmesh.new()
    for o in pieces:
        bm.from_mesh(o.data)
        bpy.data.objects.remove(o)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    collection.objects.link(o)
    mod = o.modifiers.new("melt", "REMESH")
    mod.mode = "VOXEL"
    mod.voxel_size = 0.009
    mod = o.modifiers.new("soft", "SMOOTH")
    mod.factor = 0.5
    mod.iterations = rounds
    apply(o)
    return o


pieces = [make("trunk", *tube(rings))]
for s in "RL":
    o, a = shoulders[s]
    u = a.cross(Vector((0, 0, 1))).normalized()
    v = Vector((0, 0, 1))
    rings = []
    for t, rr in ((0.0, 0.042), (0.05, 0.06), (0.1, 0.07), (0.16, 0.076), (SLEEVE + 0.04, 0.08)):
        rings.append([list(o + a * t + (u * math.cos(q / 16 * math.tau) + v * math.sin(q / 16 * math.tau)) * rr) for q in range(16)])
    pieces.append(make(f"sleeve{s}", *tube(rings)))
upper = soft + normals(soft, body) * 0.011
yoke = make("yoke", upper, body)
cut(yoke, (0, 1.4, 0), (0, -1, 0), True)
cut(yoke, (0, 1.61, 0), (0, 1, 0), True)
bm = bmesh.new()
bm.from_mesh(yoke.data)
for s in "RL":
    o, a = shoulders[s]
    r_ = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=to_blender(o + a * 0.1), plane_no=to_blender(a), clear_outer=True)
    bmesh.ops.contextual_create(bm, geom=[e for e in r_["geom_cut"] if isinstance(e, bmesh.types.BMEdge)])
bm.to_mesh(yoke.data)
bm.free()
pieces.append(yoke)

tee = melt("tee", pieces, 34)
# the smooth cloth, for the collar
melted = np.array([from_blender(v.co) for v in tee.data.vertices])
tee_tree = BVHTree.FromPolygons([Vector(p) for p in melted], [list(p.vertices) for p in tee.data.polygons])

# neck opening, hem and sleeve ends
bm = bmesh.new()
bm.from_mesh(tee.data)
gone = []
for f in bm.faces:
    c = from_blender(f.calc_center_median())
    if math.hypot(c[0], c[2] - NECK.z) < 0.16 and c[1] > neckline(math.atan2(c[0], c[2] - NECK.z)):
        gone.append(f)
bmesh.ops.delete(bm, geom=gone, context="FACES")
bm.to_mesh(tee.data)
bm.free()
decimate(tee, 640, True)
cut(tee, (0, 0.875, 0), (0, -1, 0))
for s in "RL":
    # only this arm: the plane of one sleeve would also cut the other side
    o, a = shoulders[s]
    bm = bmesh.new()
    bm.from_mesh(tee.data)
    side = 1 if s == "L" else -1
    faces = [f for f in bm.faces if f.calc_center_median().x * side > 0.2]
    geom = list({v for f in faces for v in f.verts}) + list({e for f in faces for e in f.edges}) + faces
    p = o + a * SLEEVE
    bmesh.ops.bisect_plane(bm, geom=geom, plane_co=to_blender(p), plane_no=to_blender(a), clear_outer=True)
    bm.to_mesh(tee.data)
    bm.free()

# the ribbed collar: a band along that edge, hugging the neck
rows = [(-0.016, 0.0035), (-0.006, 0.0065), (0.009, 0.0055), (0.011, -0.004)]  # height from the edge, off the cloth
RING = 20
pts, faces = np.zeros((len(rows), RING, 3)), []
for k in range(RING):
    t = k / RING * math.tau
    t = t - math.tau if t > math.pi else t
    d = Vector((math.sin(t), 0, math.cos(t)))
    edge = neckline(t)
    reach = lambda h: tee_tree.ray_cast(Vector((0, h, NECK.z)), d)[3]
    r0 = reach(edge)
    for q, (up, over) in enumerate(rows):
        # on the shoulders the cloth runs flat: do not follow it too far out
        rr = min(reach(edge + up), r0 + 0.02) + over
        pts[q, k] = NECK + d * rr + Vector((0, edge + up + (0.004 if q < 2 else 0), 0))
for q in range(len(rows)):
    h = pts[q]
    pts[q] = (np.roll(h, 1, 0) + 2 * h + np.roll(h, -1, 0)) / 4
print("COLLAR front", pts[2, 0].round(3), "side", pts[2, RING // 4].round(3), "back", pts[2, RING // 2].round(3))
for q in range(len(rows) - 1):
    for k in range(RING):
        a, b = q * RING + k, q * RING + (k + 1) % RING
        faces.append([a, b, b + RING, a + RING])
collar = make("collar", pts.reshape(-1, 3), faces)

# -------------------------------------------------------------- trousers

# Built like the tee: a seat (the hull of the hips, so no buttocks show) and two
# straight legs, melted together.
tights = groups["helper-tights"]
hip_ids = [i for i in {i for f in tights for i in f} if armW[i] < 0.1 and 0.78 < y[i] < 1.04]
seat = Drape(smooth(P, tights, 8, 0.5), hip_ids, 0.82, 1.02, blur=3)
rings = []
for h in np.arange(0.83, 1.0001, 0.02):
    pull = 1 - 0.22 * float(smoothstep(0.89, 0.83, h))  # rounded towards the crotch
    ring = []
    for q in range(SIDES):
        a = q / SIDES * math.tau
        rr = (seat(a, h) + 0.003) * pull
        ring.append([math.sin(a) * rr, h, math.cos(a) * rr])
    rings.append(ring)
pieces = [make("seat", *tube(rings))]
for s in "RL":
    a, b = Vector(REST[f"hip{s}"]), Vector(REST[f"ankle{s}"])
    rings = []
    for h in np.arange(0.0, 0.9001, 0.03):
        c = a.lerp(b, (a.y - h) / (a.y - b.y))
        rx = float(np.interp(h, [0.05, 0.12, 0.3, 0.48, 0.62, 0.78, 0.86], [0.079, 0.074, 0.075, 0.078, 0.083, 0.086, 0.084]))
        cz = float(np.interp(h, [0.05, 0.12, 0.3, 0.5, 0.7, 0.86], [-0.004, -0.004, -0.008, 0.002, 0.006, 0.01]))
        rz = rx * float(np.interp(h, [0.5, 0.8], [1, 1.04]))
        c.x *= 1 - 0.2 * float(smoothstep(0.4, 0.86, h))  # thighs closer together, inside the hem
        rings.append([[c.x + math.sin(q / 24 * math.tau) * rx, h, cz + math.cos(q / 24 * math.tau) * rz] for q in range(24)])
    pieces.append(make(f"leg{s}", *tube(rings)))
trousers = melt("trousers", pieces, 14)
print("LEGS hip", [round(v, 3) for v in REST["hipL"]], "ankle", [round(v, 3) for v in REST["ankleL"]])
decimate(trousers, 760, True)
cut(trousers, (0, 0.96, 0), (0, 1, 0))
cut(trousers, (0, 0.062, 0), (0, -1, 0.32))

# ------------------------------------------------------------------ hair


def hairline(angle):
    """height of the hairline over the angle around the head, 0 = front"""
    return np.interp(angle, [0, 0.5, 0.95, 1.2, 1.38, 1.8, 2.4, math.pi], [1.782, 1.775, 1.748, 1.70, 1.728, 1.722, 1.66, 1.642])


headC = np.array((0, 1.735, 0.035))
hair_faces = []
for f in head_faces:
    c = centre_of(f)
    d = c - headC
    ear = abs(c[0]) > 0.082 and c[1] < 1.745
    if c[1] > hairline(abs(math.atan2(d[0], d[2]))) - 0.004 and not ear:
        hair_faces.append(f)
H = smooth(bodyP, body, 4, 0.5)
hn = normals(H, body)
for i in {i for f in hair_faces for i in f}:
    d = H[i] - headC
    line = hairline(abs(math.atan2(d[0], d[2])))
    up = float(smoothstep(0.0, 0.05, H[i][1] - line))
    top = float(smoothstep(1.76, 1.83, H[i][1]))
    front = float(smoothstep(0.0, 0.09, d[2]))
    # short sides, volume on top that is swept from his left to his right
    thick = 0.004 + 0.008 * up + 0.016 * top + 0.016 * top * front
    side = 0.006 * top * -np.sign(d[0] - 0.03)
    H[i] += hn[i] * (thick + side * 0.6) + np.array((-0.008 * top, 0, 0.008 * top * front))
hair = make("hair", H, hair_faces)
decimate(hair, 210, False)

# ----------------------------------------------------------------- shoes


def loft(name, rings, faces_per_ring):
    """closed body from rings of points along z"""
    pts, faces = [], []
    for ring in rings:
        pts += ring
    m = faces_per_ring
    for r in range(len(rings) - 1):
        for i in range(m):
            a, b = r * m + i, r * m + (i + 1) % m
            faces.append([a, b, b + m, a + m])
    faces.append(list(range(m))[::-1])
    faces.append([(len(rings) - 1) * m + i for i in range(m)])
    return np.array(pts), faces


# z from the ankle joint, half width outside / inside, height of the upper
SHOE = [
    (-0.083, 0.018, 0.018, 0.074, 0.026),
    (-0.068, 0.033, 0.031, 0.104, 0.022),
    (-0.03, 0.039, 0.036, 0.112, 0.02),
    (0.02, 0.040, 0.036, 0.112, 0.02),
    (0.062, 0.043, 0.037, 0.094, 0.02),
    (0.105, 0.049, 0.042, 0.074, 0.02),
    (0.145, 0.051, 0.045, 0.06, 0.02),
    (0.18, 0.046, 0.043, 0.052, 0.022),
    (0.208, 0.034, 0.034, 0.043, 0.026),
    (0.223, 0.016, 0.018, 0.034, 0.03),
]
parts = []
for s, side in (("R", -1), ("L", 1)):
    a = REST[f"ankle{s}"]
    toe_out = Matrix.Rotation(side * 0.1, 3, "Y")

    def place(x, yy, z):
        q = toe_out @ Vector((side * x, 0, z))
        return [a.x + q.x, yy, a.z + q.z]

    upper, sole = [], []
    for z, wo, wi, h, lift in SHOE:
        curve = 0.006 * smoothstep(0.05, 0.2, z)  # the toes point slightly inwards
        base = 0.022
        ring = [(wo * 0.97, base), (wo, base + (h - base) * 0.42), (wo * 0.62, base + (h - base) * 0.88), (0, h), (-wi * 0.62, base + (h - base) * 0.9), (-wi, base + (h - base) * 0.42), (-wi * 0.97, base)]
        upper.append([place(x - curve, yy, z) for x, yy in ring])
        spring = max(0, z - 0.165) * 0.22 + max(0, -0.06 - z) * 0.25  # sole curves up at toe and heel
        under = [(wo * 0.98, 0.025), (wo * 0.94, spring), (-wi * 0.94, spring), (-wi * 0.98, 0.025)]
        sole.append([place(x - curve, yy, z) for x, yy in under])
    for n_, rings in (("shoe", upper), ("sole", sole)):
        pts, faces = loft(n_, rings, len(rings[0]))
        o = make(f"{n_}{s}", pts, faces)
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bmesh.ops.triangulate(bm, faces=bm.faces)
        bm.to_mesh(o.data)
        bm.free()
        parts.append(o)

# ------------------------------------------------------------ eyes, brows

for s, side in (("r", -1), ("l", 1)):
    ids = sorted({i for f in groups[f"helper-{s}-eye"] for i in f})
    c = P[ids].mean(0)
    front = P[ids][:, 2].max()
    for n_, off, size, tilt in (("eye", (0, 0, 0.004), (0.0115, 0.0072, 0.004), 0), ("brow", (0.002, 0.023, 0.009), (0.021, 0.0045, 0.005), 0.08)):
        pts, faces = [], []
        for k in range(6):
            t = k / 6 * math.tau
            x, yy = math.cos(t) * size[0], math.sin(t) * size[1]
            pts.append([c[0] + side * off[0] + x * math.cos(side * tilt) - yy * math.sin(side * tilt), c[1] + off[1] + x * math.sin(side * tilt) + yy * math.cos(tilt), front + off[2] - abs(x) * 0.35 * (1 if x * side > 0 else 0.1)])
        pts.append([c[0] + side * off[0], c[1] + off[1], front + off[2] + size[2] * 0.6])
        pts.append([c[0] + side * off[0], c[1] + off[1], front + off[2] - 0.012])
        for k in range(6):
            faces += [[k, (k + 1) % 6, 6], [(k + 1) % 6, k, 7]]
        parts.append(make(f"{n_}{s}", np.array(pts), faces))

# --------------------------------------------------------------- weights

skin_tree = BVHTree.FromPolygons([Vector(p) for p in P], body)


def body_weights(p, mask=None):
    """weights of the closest point on the body"""
    loc, _, f, _ = skin_tree.find_nearest(Vector(p))
    ids = body[f]
    d = np.array([1 / (1e-5 + (Vector(P[i]) - loc).length) for i in ids])
    w = (W[ids] * d[:, None]).sum(0) / d.sum()
    if mask is not None:
        w = w * mask
    return w


def only(*names):
    m = np.zeros(len(BONES))
    for q in names:
        m[B[q]] = 1
    return m


def weights_for(kind, p):
    s = "L" if p[0] > 0 else "R"
    if kind in ("hair", "eye", "brow"):
        return only("head")
    if kind in ("shoe", "sole"):
        a = REST[f"ankle{s}"]
        t = float(smoothstep(0.118, 0.156, p[2] - a.z))
        return only(f"ankle{s}") * (1 - t) + only(f"toe{s}") * t
    if kind == "trousers":
        # feet do not pull the cloth; below the knee it follows the shin
        w = body_weights(p, only("pelvis", "torso", "hipL", "hipR", "kneeL", "kneeR", f"ankle{s}"))
        w[B[f"knee{s}"]] += w[B[f"ankle{s}"]]
        w[B[f"ankle{s}"]] = 0
        # never the other leg
        o = "R" if s == "L" else "L"
        w[B[f"hip{s}"]] += w[B[f"hip{o}"]]
        w[B[f"hip{o}"]] = w[B[f"knee{o}"]] = 0
        return w
    if kind in ("tee", "collar"):
        w = body_weights(p, only("pelvis", "torso", "head", "shoulderL", "shoulderR", "hipL", "hipR"))
        # the hem hangs from the waist and hardly follows the thighs
        w[B["pelvis"]] += 0.8 * (w[B["hipL"]] + w[B["hipR"]])
        w[B["hipL"]] *= 0.2
        w[B["hipR"]] *= 0.2
        w[B["torso"]] += w[B["head"]]
        w[B["head"]] = 0
        return w
    return body_weights(p)


KINDS = ["skin", "tee", "collar", "trousers", "hair", "shoe", "sole", "eye", "brow"]
kind_of = lambda o: {"head": "skin", "arms": "skin"}.get(o.name, o.name.rstrip("RLrl") if o.name[:-1] in ("shoe", "sole", "eye", "brow") else o.name)

out_pos, out_idx, out_w, out_kind, out_tri = [], [], [], [], []
report = []
for o in [head, hands, tee, collar, trousers, hair, *parts]:
    kind = kind_of(o)
    me = o.data
    me.calc_loop_triangles()
    base = len(out_pos)
    for k, b in enumerate(BONES):
        o.vertex_groups.new(name=b)
    for v in me.vertices:
        p = from_blender(v.co)
        w = weights_for(kind, p)
        best = np.argsort(-w)[:4]
        ww = w[best]
        ww[ww < 0.02] = 0
        ww = ww / ww.sum()
        out_pos.append(p)
        out_idx.append(best)
        out_w.append(ww)
        for b, x in zip(best, ww):
            if x > 0:
                o.vertex_groups[BONES[b]].add([v.index], float(x), "REPLACE")
    for t in me.loop_triangles:
        out_tri.append([base + i for i in t.vertices])
        out_kind.append(KINDS.index(kind))
    report.append(f"{o.name}:{len(me.loop_triangles)}")
    m = bpy.data.materials.get(kind) or bpy.data.materials.new(kind)
    h = COLORS[kind]
    rgb = [int(h[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    m.diffuse_color = (*[c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb], 1)
    me.materials.clear()
    me.materials.append(m)
print("PARTS", " ".join(report), "total", len(out_tri), "vertices", len(out_pos))

b64 = lambda a: base64.b64encode(a.tobytes()).decode()
SCALE = 16000
weights8 = np.round(np.array(out_w) * 255).astype(np.uint8)
data = {
    "about": "generated by tools/avatar/build_avatar.py, do not edit",
    "bones": BONES,
    "joints": {k: [round(float(c), 4) for c in v] for k, v in REST.items()},
    "armBind": ARM_BIND,
    "legBind": LEG_BIND,
    "kinds": KINDS,
    "colors": [COLORS[k] for k in KINDS],
    "scale": SCALE,
    "position": b64(np.round(np.array(out_pos) * SCALE).astype("<i2")),
    "skinIndex": b64(np.array(out_idx).astype(np.uint8)),
    "skinWeight": b64(weights8),
    "triangles": b64(np.array(out_tri).astype("<u2")),
    "triangleKind": b64(np.array(out_kind).astype(np.uint8)),
}
json.dump(data, open(OUT_JSON, "w"), indent="\t")

# ------------------------------------------- armature, file and preview

arm_data = bpy.data.armatures.new("rig")
rig = bpy.data.objects.new("rig", arm_data)
collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
parent = {"torso": "pelvis", "head": "torso"}
for s in "RL":
    parent |= {f"shoulder{s}": "torso", f"elbow{s}": f"shoulder{s}", f"wrist{s}": f"elbow{s}", f"hip{s}": "pelvis", f"knee{s}": f"hip{s}", f"ankle{s}": f"knee{s}", f"toe{s}": f"ankle{s}"}
end = {"pelvis": "torso", "torso": "head"}
for s in "RL":
    end |= {f"shoulder{s}": f"elbow{s}", f"elbow{s}": f"wrist{s}", f"hip{s}": f"knee{s}", f"knee{s}": f"ankle{s}", f"ankle{s}": f"toe{s}"}
for b in BONES:
    e = arm_data.edit_bones.new(b)
    e.head = to_blender(REST[b])
    if b in end:
        e.tail = to_blender(REST[end[b]])
    else:
        d = {"head": (0, 0.2, 0)}.get(b) or ((0, 0, 0.07) if b.startswith("toe") else tuple(shoulders[b[-1]][1] * 0.15))
        e.tail = Vector(e.head) + Vector(to_blender(d))
    if b in parent:
        e.parent = arm_data.edit_bones[parent[b]]
bpy.ops.object.mode_set(mode="OBJECT")
objects = [head, hands, tee, collar, trousers, hair, *parts]
for o in objects:
    o.parent = rig
    o.modifiers.new("rig", "ARMATURE").object = rig
bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND, compress=True)

if PREVIEW:
    sc = bpy.context.scene
    cam = bpy.data.cameras.new("c")
    cam.type = "ORTHO"
    cam.ortho_scale = 4.4
    co = bpy.data.objects.new("c", cam)
    co.location = (0, -10, 0.95)
    co.rotation_euler = (math.pi / 2, 0, 0)
    collection.objects.link(co)
    sc.camera = co
    rig.location.x = -1.45
    for x, turn in ((-0.1, 0.7), (0.85, math.pi / 2), (1.65, math.pi)):
        r2 = rig.copy()
        r2.location.x = x
        r2.rotation_euler[2] = turn
        collection.objects.link(r2)
        for o in objects:
            c = o.copy()
            c.parent = r2
            c.modifiers["rig"].object = r2
            collection.objects.link(c)
    for o in collection.objects:
        o.hide_render = o.type == "ARMATURE"
    sc.render.engine = "BLENDER_WORKBENCH"
    sh = sc.display.shading
    sh.light, sh.color_type = "STUDIO", "MATERIAL"
    sc.world = bpy.data.worlds.new("w")
    sc.world.color = (0.8, 0.8, 0.8)
    sh.background_type = "WORLD"
    sc.view_settings.view_transform = "Standard"
    sc.render.resolution_x, sc.render.resolution_y = 1900, 860
    sc.render.filepath = PREVIEW
    bpy.ops.render.render(write_still=True)
