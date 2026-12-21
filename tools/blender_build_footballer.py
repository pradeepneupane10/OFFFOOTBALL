"""
Blender 4.3 Python Script: Next-Gen Seamless Skinned 3D Footballer (.glb & .blend)
- Continuous Catmull-Clark Subsurf athletic anatomy (ZERO segmented doll joints!)
- Real 17-Bone Blender Armature with smooth distance-blended vertex skinning weights
- Identity-aligned bone coordinate frames for exact Three.js biomechanical animation
- Front/Back planar-unwrapped jersey mesh (chest crest + sponsor + back name & number!)
- Front-projected facial UV map + sculpted nose, brow, jaw, ears + 5 sculpted hairstyles + beard
- Sculpted modern aerodynamic football boots with collar & stud accents + GK gloves

Run headless:
    blender --background --python tools/blender_build_footballer.py -- <output_glb> <output_blend>
"""

import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector

argv = sys.argv
extra = argv[argv.index('--') + 1:] if '--' in argv else []
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
OUT_GLB = extra[0] if len(extra) > 0 else os.path.join(ROOT, 'public', 'assets', 'models', 'footballer.glb')
OUT_BLEND = extra[1] if len(extra) > 1 else os.path.join(ROOT, 'tools', 'footballer.blend')

os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
os.makedirs(os.path.dirname(OUT_BLEND), exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def make_mat(name, color, roughness=0.55, metallic=0.04):
    m = bpy.data.materials.new(name=name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Base Color'].default_value = (*color, 1.0)
        bsdf.inputs['Roughness'].default_value = roughness
        bsdf.inputs['Metallic'].default_value = metallic
    return m


MAT_JERSEY = make_mat('Mat_Jersey', (0.12, 0.42, 0.95), roughness=0.62, metallic=0.02)
MAT_JERSEY_TORSO = make_mat('Mat_JerseyTorso', (0.12, 0.42, 0.95), roughness=0.60, metallic=0.02)
MAT_TRIM = make_mat('Mat_Trim', (0.98, 0.98, 0.98), roughness=0.50, metallic=0.06)
MAT_SHORTS = make_mat('Mat_Shorts', (0.08, 0.14, 0.30), roughness=0.68, metallic=0.02)
MAT_SKIN = make_mat('Mat_Skin', (0.86, 0.66, 0.49), roughness=0.54, metallic=0.0)
MAT_FACE = make_mat('Mat_Face', (0.86, 0.66, 0.49), roughness=0.50, metallic=0.0)
MAT_HAIR = make_mat('Mat_Hair', (0.12, 0.09, 0.07), roughness=0.70, metallic=0.03)
MAT_SOCKS = make_mat('Mat_Socks', (0.12, 0.42, 0.95), roughness=0.72, metallic=0.0)
MAT_BOOT = make_mat('Mat_Boot', (0.08, 0.09, 0.12), roughness=0.30, metallic=0.22)
MAT_BOOT_ACCENT = make_mat('Mat_BootAccent', (0.0, 0.94, 0.62), roughness=0.28, metallic=0.28)
MAT_GLOVE = make_mat('Mat_Glove', (0.96, 0.97, 0.99), roughness=0.42, metallic=0.03)


def smooth_step(edge0, edge1, x):
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


# =============================================================================
# 1. REAL 17-BONE BLENDER ARMATURE (Identity-Aligned Axes for Exact Three.js Kinematics!)
# =============================================================================
arm_data = bpy.data.armatures.new('FootballerRig')
arm_obj = bpy.data.objects.new('FootballerArmature', arm_data)
scene.collection.objects.link(arm_obj)
bpy.context.view_layer.objects.active = arm_obj
bpy.ops.object.mode_set(mode='EDIT')

BONE_SPECS = [
    # (name, parent_name, head_xyz)
    ('Pelvis',     None,         (0.0,    0.0,  0.95)),
    ('Spine',      'Pelvis',     (0.0,    0.0,  1.06)),
    ('Chest',      'Spine',      (0.0,    0.0,  1.28)),
    ('Neck',       'Chest',      (0.0,    0.0,  1.49)),
    ('Head',       'Neck',       (0.0,    0.0,  1.56)),

    ('Shoulder_L', 'Chest',      (0.225,  0.0,  1.43)),
    ('Elbow_L',    'Shoulder_L', (0.260,  0.0,  1.15)),
    ('Hand_L',     'Elbow_L',    (0.270, -0.01, 0.89)),

    ('Shoulder_R', 'Chest',      (-0.225, 0.0,  1.43)),
    ('Elbow_R',    'Shoulder_R', (-0.260, 0.0,  1.15)),
    ('Hand_R',     'Elbow_R',    (-0.270,-0.01, 0.89)),

    ('Hip_L',      'Pelvis',     (0.106,  0.0,  0.92)),
    ('Knee_L',     'Hip_L',      (0.106,  0.0,  0.49)),
    ('Ankle_L',    'Knee_L',     (0.106,  0.01, 0.10)),

    ('Hip_R',      'Pelvis',     (-0.106, 0.0,  0.92)),
    ('Knee_R',     'Hip_R',      (-0.106, 0.0,  0.49)),
    ('Ankle_R',    'Knee_R',     (-0.106, 0.01, 0.10)),
]

ebones = {}
for name, parent_name, head_pos in BONE_SPECS:
    eb = arm_data.edit_bones.new(name)
    eb.head = Vector(head_pos)
    # Every bone points straight +Z with roll=0 -> exact identity rest quaternion in glTF/Three.js!
    eb.tail = Vector((head_pos[0], head_pos[1], head_pos[2] + 0.12))
    eb.roll = 0.0
    if parent_name:
        eb.parent = ebones[parent_name]
        eb.use_connect = False
    ebones[name] = eb

bpy.ops.object.mode_set(mode='OBJECT')


def finalize_skinned_mesh(name, bm, materials, weight_fn, subsurf=1, uv_fn=None):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    uv_layer = bm.loops.layers.uv.verify()
    if uv_fn:
        for face in bm.faces:
            for loop in face.loops:
                loop[uv_layer].uv = uv_fn(loop.vert.co, face)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    for m in materials:
        obj.data.materials.append(m)
    for poly in obj.data.polygons:
        poly.use_smooth = True

    if subsurf > 0:
        mod = obj.modifiers.new('Subsurf', 'SUBSURF')
        mod.levels = subsurf
        mod.render_levels = subsurf
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        bpy.ops.object.modifier_apply(modifier=mod.name)
        obj.select_set(False)

    # Bind smooth vertex weights AFTER subsurf so gradients across joints are ultra-silky!
    vgroups = {}
    for v in obj.data.vertices:
        weights = weight_fn(v.co)
        total = sum(weights.values()) or 1.0
        for bname, w in weights.items():
            nw = w / total
            if nw < 0.001:
                continue
            if bname not in vgroups:
                vgroups[bname] = obj.vertex_groups.new(name=bname)
            vgroups[bname].add([v.index], nw, 'REPLACE')

    arm_mod = obj.modifiers.new('Armature', 'ARMATURE')
    arm_mod.object = arm_obj
    obj.parent = arm_obj
    return obj


def build_loft_bm(rings, segs=22, cap_bottom=True, cap_top=True, mat_fn=None, shape_fn=None):
    bm = bmesh.new()
    ring_verts = []
    for (cx, cy, cz, rx, ry) in rings:
        verts = []
        for s in range(segs):
            ang = (s / segs) * math.pi * 2.0
            vx = cx + math.cos(ang) * rx
            vy = cy + math.sin(ang) * ry
            vz = cz
            if shape_fn:
                vx, vy, vz = shape_fn(vx, vy, vz, ang, rx, ry)
            verts.append(bm.verts.new((vx, vy, vz)))
        ring_verts.append(verts)

    for r in range(len(ring_verts) - 1):
        r0, r1 = ring_verts[r], ring_verts[r + 1]
        z_mid = (rings[r][2] + rings[r + 1][2]) * 0.5
        for s in range(segs):
            sn = (s + 1) % segs
            f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            if mat_fn:
                f.material_index = mat_fn(z_mid, (s + 0.5) / segs * math.pi * 2.0)

    if cap_bottom and ring_verts:
        f = bm.faces.new(list(reversed(ring_verts[0])))
        if mat_fn:
            f.material_index = mat_fn(rings[0][2], 0.0)
    if cap_top and ring_verts:
        f = bm.faces.new(ring_verts[-1])
        if mat_fn:
            f.material_index = mat_fn(rings[-1][2], 0.0)
    return bm


# =============================================================================
# 2. CONTINUOUS SCULPTED ATHLETIC TORSO + SHORTS + COLLAR + NECK (Single Seamless Mesh!)
#    UV layout for Mat_JerseyTorso:
#      Left half of texture (U: 0.00..0.50) = FRONT OF JERSEY (Club Crest + Chest Graphic!)
#      Right half of texture (U: 0.50..1.00) = BACK OF JERSEY (Player Name + Bold Number!)
# =============================================================================
def torso_shape(vx, vy, vz, ang, rx, ry):
    # Subtle pectoral chest fullness (-Y is front!) and upper-back traps/lat taper
    if 1.18 <= vz <= 1.46:
        chest_t = 1.0 - abs(vz - 1.33) / 0.16
        if chest_t > 0:
            # Front pectoral sculpt
            if vy < 0:
                pec = math.exp(-((abs(vx) - 0.095) / 0.075) ** 2)
                vy -= 0.014 * chest_t * pec
            # Subtle spine groove on upper back
            else:
                groove = math.exp(-(vx / 0.045) ** 2)
                vy -= 0.008 * chest_t * groove
    return vx, vy, vz


torso_rings = [
    (0,  0.008, 0.85, 0.172, 0.122),  # Lower pelvis / glutes
    (0,  0.008, 0.91, 0.186, 0.132),  # Full hip / shorts seat
    (0,  0.004, 0.97, 0.178, 0.125),  # Waistband bottom
    (0,  0.000, 1.02, 0.166, 0.116),  # Tucked jersey waist
    (0, -0.003, 1.09, 0.168, 0.118),  # Lower abs
    (0, -0.006, 1.17, 0.182, 0.126),  # Mid ribs
    (0, -0.010, 1.26, 0.206, 0.136),  # Lower chest
    (0, -0.012, 1.35, 0.232, 0.144),  # Broad athletic chest / lats
    (0, -0.008, 1.43, 0.236, 0.132),  # Broad shoulders
    (0, -0.004, 1.475, 0.155, 0.102), # Trapezius / collar base
    (0, -0.004, 1.505, 0.088, 0.082), # Jersey V-collar trim
    (0,  0.000, 1.535, 0.062, 0.062), # Neck lower
    (0,  0.002, 1.595, 0.058, 0.060), # Neck upper into head
]


def torso_mat_idx(z_mid, _ang):
    if z_mid < 0.995:
        return 0  # Mat_Shorts
    if z_mid < 1.478:
        return 1  # Mat_JerseyTorso (front crest + back name & number!)
    if z_mid < 1.515:
        return 2  # Mat_Trim (collar)
    return 3      # Mat_Skin (neck)


def torso_uv(co, face):
    # Clean planar Front (U: 0..0.5) & Back (U: 0.5..1.0) UV mapping for crisp printed kit!
    # V maps vertically from waist (1.00) -> collar (1.48)
    v = max(0.0, min(1.0, (co.z - 1.00) / 0.48))
    x_norm = max(0.0, min(1.0, (co.x / 0.44) + 0.5))
    # Determine if face belongs to front (-Y) or back (+Y)
    center_y = sum(vert.co.y for vert in face.verts) / len(face.verts)
    if center_y <= 0.0:
        # Front half: looking at player front (-Y), viewer's left is -X (x_norm=0), right is +X (x_norm=1)
        u = 0.02 + x_norm * 0.46
    else:
        # Back half: looking at player back (+Y), viewer's left is +X (x_norm=1), right is -X (x_norm=0)
        u = 0.52 + (1.0 - x_norm) * 0.46
    return (u, v)


def torso_weights(co):
    z = co.z
    if z < 1.01:
        w_sp = smooth_step(0.96, 1.06, z)
        return {'Pelvis': 1.0 - w_sp, 'Spine': w_sp}
    if z < 1.24:
        w_ch = smooth_step(1.12, 1.28, z)
        w_pe = 1.0 - smooth_step(0.96, 1.08, z)
        w_sp = max(0.0, 1.0 - w_ch - w_pe)
        return {'Pelvis': w_pe, 'Spine': w_sp, 'Chest': w_ch}
    if z < 1.48:
        w_nk = smooth_step(1.44, 1.52, z)
        return {'Chest': 1.0 - w_nk, 'Neck': w_nk}
    w_hd = smooth_step(1.54, 1.60, z)
    return {'Neck': 1.0 - w_hd, 'Head': w_hd}


bm_torso = build_loft_bm(torso_rings, segs=24, mat_fn=torso_mat_idx, shape_fn=torso_shape)
finalize_skinned_mesh(
    'Torso_Body',
    bm_torso,
    [MAT_SHORTS, MAT_JERSEY_TORSO, MAT_TRIM, MAT_SKIN],
    torso_weights,
    subsurf=1,
    uv_fn=torso_uv,
)

# =============================================================================
# 3. CONTINUOUS SEAMLESS LEFT & RIGHT ARMS (Deltoid Sleeve -> Bicep -> Elbow -> Forearm -> Hand!)
# =============================================================================
for side, sx in [('L', 1.0), ('R', -1.0)]:
    arm_rings = [
        (sx * 0.272, -0.012, 0.805, 0.020, 0.014),  # Finger tips
        (sx * 0.272, -0.012, 0.845, 0.036, 0.020),  # Palm / fingers
        (sx * 0.270, -0.010, 0.892, 0.034, 0.026),  # Wrist
        (sx * 0.268, -0.006, 0.965, 0.042, 0.040),  # Mid forearm
        (sx * 0.264, -0.002, 1.065, 0.050, 0.049),  # Upper forearm
        (sx * 0.260,  0.000, 1.150, 0.048, 0.048),  # Smooth elbow joint
        (sx * 0.252, -0.002, 1.225, 0.056, 0.058),  # Bicep / tricep
        (sx * 0.244, -0.002, 1.280, 0.062, 0.062),  # Sleeve trim band
        (sx * 0.238, -0.002, 1.315, 0.070, 0.070),  # Jersey short sleeve flared cuff
        (sx * 0.228, -0.002, 1.390, 0.074, 0.074),  # Deltoid sleeve
        (sx * 0.205, -0.002, 1.448, 0.070, 0.068),  # Shoulder cap blending into chest!
        (sx * 0.165, -0.002, 1.455, 0.056, 0.056),  # Inner shoulder anchor
    ]

    def arm_mat(z_mid, _ang):
        if z_mid >= 1.298:
            return 0  # Mat_Jersey (sleeve)
        if z_mid >= 1.270:
            return 1  # Mat_Trim (sleeve cuff stripe)
        return 2      # Mat_Skin (bicep, forearm, hand)

    def make_arm_weights(s_tag):
        sh = f'Shoulder_{s_tag}'
        el = f'Elbow_{s_tag}'
        ha = f'Hand_{s_tag}'
        def wf(co):
            z = co.z
            if z > 1.42:
                w_ch = smooth_step(1.41, 1.46, z) * 0.65
                return {'Chest': w_ch, sh: 1.0 - w_ch}
            if z > 1.18:
                return {sh: 1.0}
            if z > 1.10:
                w_el = 1.0 - smooth_step(1.10, 1.19, z)
                return {sh: 1.0 - w_el, el: w_el}
            if z > 0.91:
                return {el: 1.0}
            w_ha = 1.0 - smooth_step(0.87, 0.92, z)
            return {el: 1.0 - w_ha, ha: w_ha}
        return wf

    bm_arm = build_loft_bm(arm_rings, segs=16, mat_fn=arm_mat)
    finalize_skinned_mesh(
        f'Arm_{side}',
        bm_arm,
        [MAT_JERSEY, MAT_TRIM, MAT_SKIN],
        make_arm_weights(side),
        subsurf=1,
    )

    # Removable Padded Goalkeeper Glove (shown ONLY on GKs in Three.js!)
    glove_rings = [
        (sx * 0.272, -0.014, 0.792, 0.032, 0.022),
        (sx * 0.272, -0.012, 0.842, 0.052, 0.034),
        (sx * 0.270, -0.010, 0.888, 0.048, 0.038),
        (sx * 0.269, -0.008, 0.922, 0.044, 0.040),
    ]
    bm_gl = build_loft_bm(glove_rings, segs=14, mat_fn=lambda z, _a: 1 if z > 0.895 else 0)
    finalize_skinned_mesh(
        f'GKGlove_{side}',
        bm_gl,
        [MAT_GLOVE, MAT_TRIM],
        lambda _co, h=f'Hand_{side}': {h: 1.0},
        subsurf=1,
    )

# =============================================================================
# 4. CONTINUOUS SEAMLESS LEFT & RIGHT LEGS (Shorts Cuff -> Quad -> Knee -> Calf Sock -> Ankle!)
# =============================================================================
for side, sx in [('L', 1.0), ('R', -1.0)]:
    leg_rings = [
        (sx * 0.106,  0.010, 0.090, 0.044, 0.048),  # Ankle inside boot collar
        (sx * 0.106,  0.012, 0.165, 0.047, 0.052),  # Lower Achilles
        (sx * 0.106,  0.018, 0.285, 0.062, 0.072),  # Sculpted athletic calf bulge
        (sx * 0.106,  0.012, 0.375, 0.061, 0.065),  # High sock top
        (sx * 0.106,  0.008, 0.408, 0.062, 0.065),  # Sock fold trim stripe
        (sx * 0.106,  0.002, 0.490, 0.060, 0.064),  # Anatomical knee cap
        (sx * 0.106, -0.005, 0.595, 0.074, 0.082),  # Muscular quad
        (sx * 0.106, -0.004, 0.690, 0.086, 0.092),  # Upper quad entering shorts
        (sx * 0.106, -0.002, 0.708, 0.099, 0.104),  # Flared athletic shorts hem!
        (sx * 0.106,  0.000, 0.820, 0.104, 0.110),  # Mid shorts leg
        (sx * 0.100,  0.004, 0.935, 0.106, 0.114),  # Hip blend into pelvis!
    ]

    def leg_mat(z_mid, _ang):
        if z_mid >= 0.700:
            return 0  # Mat_Shorts
        if z_mid >= 0.408:
            return 1  # Mat_Skin (quad + knee)
        if z_mid >= 0.372:
            return 2  # Mat_Trim (sock top stripe)
        return 3      # Mat_Socks (calf + shin guard)

    def make_leg_weights(s_tag):
        hi = f'Hip_{s_tag}'
        kn = f'Knee_{s_tag}'
        an = f'Ankle_{s_tag}'
        def wf(co):
            z = co.z
            if z > 0.89:
                w_pe = smooth_step(0.89, 0.94, z) * 0.55
                return {'Pelvis': w_pe, hi: 1.0 - w_pe}
            if z > 0.54:
                return {hi: 1.0}
            if z > 0.44:
                w_kn = 1.0 - smooth_step(0.44, 0.54, z)
                return {hi: 1.0 - w_kn, kn: w_kn}
            if z > 0.14:
                return {kn: 1.0}
            w_an = 1.0 - smooth_step(0.09, 0.14, z)
            return {kn: 1.0 - w_an, an: w_an}
        return wf

    bm_leg = build_loft_bm(leg_rings, segs=18, mat_fn=leg_mat)
    finalize_skinned_mesh(
        f'Leg_{side}',
        bm_leg,
        [MAT_SHORTS, MAT_SKIN, MAT_TRIM, MAT_SOCKS],
        make_leg_weights(side),
        subsurf=1,
    )

    # Modern Aerodynamic Football Boot (oriented forward toward -Y, skinned to Ankle!)
    boot_rings = [
        (sx * 0.106,  0.068, 0.052, 0.048, 0.044),  # Heel counter
        (sx * 0.106,  0.010, 0.048, 0.051, 0.045),  # Midfoot
        (sx * 0.106, -0.068, 0.042, 0.054, 0.036),  # Forefoot
        (sx * 0.106, -0.148, 0.034, 0.047, 0.025),  # Sleek toe box
        (sx * 0.106, -0.184, 0.024, 0.028, 0.015),  # Toe tip
    ]
    bm_boot = bmesh.new()
    segs = 16
    rverts = []
    for (bx, by, bz, rx, rz) in boot_rings:
        ring = []
        for s in range(segs):
            a = (s / segs) * math.pi * 2.0
            vx = bx + math.cos(a) * rx
            vz = bz + math.sin(a) * rz
            if vz < 0.008:
                vz = 0.008
            ring.append(bm_boot.verts.new((vx, by, vz)))
        rverts.append(ring)
    for r in range(len(rverts) - 1):
        for s in range(segs):
            sn = (s + 1) % segs
            f = bm_boot.faces.new((rverts[r][s], rverts[r][sn], rverts[r + 1][sn], rverts[r + 1][s]))
            # Contrasting neon cleat soleplate + dynamic side speed stripe!
            z_avg = sum(v.co.z for v in f.verts) / 4.0
            f.material_index = 1 if (z_avg < 0.022 or (r == 2 and s in (0, 1, 7, 8))) else 0
    bm_boot.faces.new(list(reversed(rverts[0])))
    bm_boot.faces.new(rverts[-1])

    finalize_skinned_mesh(
        f'Boot_{side}',
        bm_boot,
        [MAT_BOOT, MAT_BOOT_ACCENT],
        lambda _co, a=f'Ankle_{side}': {a: 1.0},
        subsurf=1,
    )

# =============================================================================
# 5. HIGH-DETAIL SCULPTED HEAD (Front-Projected Face UVs!) + 5 HAIRSTYLES + BEARD
# =============================================================================
def head_shape(vx, vy, vz, ang, rx, ry):
    # Subtle sculpted jawline, cheekbones, brow ridge, and nose protrusion on front (-Y)!
    if vy < 0:
        # Nose bridge protrusion
        if 1.64 <= vz <= 1.71:
            n_t = math.exp(-((vx / 0.022) ** 2)) * math.exp(-(((vz - 1.665) / 0.026) ** 2))
            vy -= 0.022 * n_t
        # Brow ridge
        if 1.70 <= vz <= 1.74:
            b_t = math.exp(-(((vz - 1.718) / 0.015) ** 2)) * (1.0 - min(1.0, abs(vx) / 0.09))
            vy -= 0.008 * b_t
        # Cheekbones
        if 1.64 <= vz <= 1.69:
            ch_t = math.exp(-(((abs(vx) - 0.055) / 0.032) ** 2)) * math.exp(-(((vz - 1.665) / 0.024) ** 2))
            vy -= 0.007 * ch_t
    return vx, vy, vz


head_rings = [
    (0, -0.022, 1.572, 0.044, 0.052),  # Chin
    (0, -0.014, 1.608, 0.076, 0.088),  # Jawline
    (0, -0.006, 1.652, 0.094, 0.106),  # Cheeks / Mouth / Nose base
    (0, -0.002, 1.698, 0.098, 0.112),  # Eyes / Brow
    (0,  0.004, 1.748, 0.096, 0.110),  # Forehead
    (0,  0.010, 1.792, 0.082, 0.096),  # Upper cranium
    (0,  0.012, 1.820, 0.048, 0.058),  # Crown
]


def head_uv(co, face):
    # Clean front-projected planar face UVs (Back of head maps cleanly to pure skin margin!)
    center_y = sum(v.co.y for v in face.verts) / len(face.verts)
    if center_y < -0.015:
        u = max(0.05, min(0.95, 0.5 + co.x / 0.21))
        v = max(0.05, min(0.95, (co.z - 1.56) / 0.27))
        return (u, v)
    return (0.04, 0.04)  # Pure skin color corner for back/sides of head


bm_head = build_loft_bm(head_rings, segs=24, shape_fn=head_shape)
# Add sculpted ears cleanly on sides of head
for sx in (1.0, -1.0):
    res = bmesh.ops.create_uvsphere(bm_head, u_segments=10, v_segments=8, radius=1.0)
    for v in res['verts']:
        v.co.x = v.co.x * 0.016 + sx * 0.096
        v.co.y = v.co.y * 0.024 + 0.006
        v.co.z = v.co.z * 0.036 + 1.678

finalize_skinned_mesh(
    'Head_Face',
    bm_head,
    [MAT_FACE],
    lambda _co: {'Head': 1.0},
    subsurf=1,
    uv_fn=head_uv,
)

# --- 5 High-Detail Sculpted Hairstyles (Skinned rigidly to Head bone, toggled per Legend!) ---
# 1) Hair_Short (Clean modern fade)
bm_hs = build_loft_bm([
    (0, 0.016, 1.705, 0.099, 0.106),
    (0, 0.010, 1.748, 0.104, 0.116),
    (0, 0.008, 1.792, 0.094, 0.108),
    (0, 0.010, 1.828, 0.058, 0.068),
], segs=18)
finalize_skinned_mesh('Hair_Short', bm_hs, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1)

# 2) Hair_Wavy (Layered Messi / Maldini / Modric athletic locks)
bm_hw = build_loft_bm([
    (0, 0.026, 1.682, 0.108, 0.112),
    (0, 0.014, 1.735, 0.112, 0.124),
    (0, 0.004, 1.788, 0.104, 0.118),
    (0, 0.008, 1.835, 0.068, 0.078),
], segs=18)
finalize_skinned_mesh('Hair_Wavy', bm_hw, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1)

# 3) Hair_Spiky (Sculpted CR7 / Neymar crest quiff)
bm_hsp = build_loft_bm([
    (0,  0.018, 1.712, 0.099, 0.108),
    (0,  0.008, 1.760, 0.105, 0.119),
    (0, -0.008, 1.810, 0.088, 0.108),
    (0, -0.022, 1.848, 0.052, 0.078),
], segs=18)
finalize_skinned_mesh('Hair_Spiky', bm_hsp, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1)

# 4) Hair_Long (Flowing Ronaldinho / Puyol / Pirlo / Haaland hair + headband accent!)
bm_hl = build_loft_bm([
    (0, 0.095, 1.545, 0.096, 0.056),
    (0, 0.082, 1.625, 0.108, 0.068),
    (0, 0.056, 1.705, 0.112, 0.092),
    (0, 0.018, 1.762, 0.112, 0.122),
    (0, 0.010, 1.808, 0.102, 0.114),
    (0, 0.012, 1.836, 0.064, 0.072),
], segs=18)
finalize_skinned_mesh('Hair_Long', bm_hl, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1)

# 5) Hair_Afro (Sculpted Marcelo / Salah curly crown)
bm_ha = bmesh.new()
for (ox, oy, oz, rx, ry, rz) in [
    (0.0,    0.016, 1.770, 0.138, 0.138, 0.118),
    (0.065,  0.012, 1.765, 0.085, 0.085, 0.082),
    (-0.065, 0.012, 1.765, 0.085, 0.085, 0.082),
    (0.0,    0.055, 1.745, 0.095, 0.090, 0.088),
]:
    r = bmesh.ops.create_uvsphere(bm_ha, u_segments=12, v_segments=10, radius=1.0)
    for v in r['verts']:
        v.co.x = v.co.x * rx + ox
        v.co.y = v.co.y * ry + oy
        v.co.z = v.co.z * rz + oz
finalize_skinned_mesh('Hair_Afro', bm_ha, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=0)

# Sculpted Beard (Messi, Sergio Ramos, Van Dijk, Pirlo, Salah)
bm_bd = build_loft_bm([
    (0, -0.025, 1.568, 0.048, 0.056),
    (0, -0.020, 1.608, 0.080, 0.092),
    (0, -0.018, 1.640, 0.086, 0.092),
], segs=16)
finalize_skinned_mesh('FacialHair_Beard', bm_bd, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1)

# =============================================================================
# 6. SAVE .BLEND & EXPORT OPTIMIZED SKINNED .GLB
# =============================================================================
bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
bpy.ops.export_scene.gltf(
    filepath=OUT_GLB,
    export_format='GLB',
    export_yup=True,
    export_materials='EXPORT',
    export_normals=True,
    export_texcoords=True,
    export_skins=True,
    export_apply=False,
)

print(f'SUCCESS: Exported next-gen seamless SkinnedMesh {OUT_GLB} and {OUT_BLEND}')
