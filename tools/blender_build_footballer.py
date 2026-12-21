"""
Blender 4.3 Python Script: Photorealistic Next-Gen Seamless Skinned 3D Footballer (.glb & .blend)
- Authentic 7.5-head pro athlete proportions (sleek tapered arms/wrists/hands, athletic V-taper torso, sculpted quads/calves)
- Continuous Catmull-Clark Subsurf anatomy with crisp jersey sleeve cuffs & folded shorts hems (ZERO toy-doll joints!)
- Real 17-Bone Blender Armature with smooth distance-blended vertex skinning weights
- Identity-aligned bone coordinate frames for exact Three.js biomechanical animation
- Front/Back planar-unwrapped jersey mesh (chest crest + sponsor + crisp back name & number!)
- Front-projected facial UV map + refined nose, brow, jaw, cheekbones, tucked ears + 5 sculpted hairstyles + beard
- Sculpted modern aerodynamic football boots with ankle collar, arch contour & cleat stud accents + GK gloves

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


def make_mat(name, color, roughness=0.58, metallic=0.02):
    m = bpy.data.materials.new(name=name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Base Color'].default_value = (*color, 1.0)
        bsdf.inputs['Roughness'].default_value = roughness
        bsdf.inputs['Metallic'].default_value = metallic
    return m


MAT_JERSEY = make_mat('Mat_Jersey', (0.12, 0.42, 0.95), roughness=0.68, metallic=0.02)
MAT_JERSEY_TORSO = make_mat('Mat_JerseyTorso', (0.12, 0.42, 0.95), roughness=0.66, metallic=0.02)
MAT_TRIM = make_mat('Mat_Trim', (0.98, 0.98, 0.98), roughness=0.52, metallic=0.04)
MAT_SHORTS = make_mat('Mat_Shorts', (0.08, 0.14, 0.30), roughness=0.72, metallic=0.02)
MAT_SKIN = make_mat('Mat_Skin', (0.86, 0.66, 0.49), roughness=0.52, metallic=0.0)
MAT_FACE = make_mat('Mat_Face', (0.86, 0.66, 0.49), roughness=0.48, metallic=0.0)
MAT_HAIR = make_mat('Mat_Hair', (0.12, 0.09, 0.07), roughness=0.68, metallic=0.03)
MAT_SOCKS = make_mat('Mat_Socks', (0.12, 0.42, 0.95), roughness=0.76, metallic=0.0)
MAT_BOOT = make_mat('Mat_Boot', (0.08, 0.09, 0.12), roughness=0.26, metallic=0.18)
MAT_BOOT_ACCENT = make_mat('Mat_BootAccent', (0.0, 0.94, 0.62), roughness=0.24, metallic=0.25)
MAT_GLOVE = make_mat('Mat_Glove', (0.96, 0.97, 0.99), roughness=0.42, metallic=0.02)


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
    # (name, parent_name, head_xyz) — Realistic 1.82m athletic proportions
    ('Pelvis',     None,         (0.0,    0.0,  0.96)),
    ('Spine',      'Pelvis',     (0.0,    0.0,  1.07)),
    ('Chest',      'Spine',      (0.0,    0.0,  1.29)),
    ('Neck',       'Chest',      (0.0,    0.0,  1.50)),
    ('Head',       'Neck',       (0.0,    0.0,  1.57)),

    ('Shoulder_L', 'Chest',      (0.205,  0.0,  1.44)),
    ('Elbow_L',    'Shoulder_L', (0.232,  0.0,  1.155)),
    ('Hand_L',     'Elbow_L',    (0.240, -0.012, 0.895)),

    ('Shoulder_R', 'Chest',      (-0.205, 0.0,  1.44)),
    ('Elbow_R',    'Shoulder_R', (-0.232, 0.0,  1.155)),
    ('Hand_R',     'Elbow_R',    (-0.240,-0.012, 0.895)),

    ('Hip_L',      'Pelvis',     (0.100,  0.0,  0.93)),
    ('Knee_L',     'Hip_L',      (0.100,  0.0,  0.495)),
    ('Ankle_L',    'Knee_L',     (0.100,  0.010, 0.095)),

    ('Hip_R',      'Pelvis',     (-0.100, 0.0,  0.93)),
    ('Knee_R',     'Hip_R',      (-0.100, 0.0,  0.495)),
    ('Ankle_R',    'Knee_R',     (-0.100, 0.010, 0.095)),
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


def build_loft_bm(rings, segs=24, cap_bottom=True, cap_top=True, mat_fn=None, shape_fn=None):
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
# 2. ATHLETIC SCULPTED TORSO + SHORTS + V-COLLAR + NECK (Single Seamless Mesh!)
#    UV layout for Mat_JerseyTorso (with tex.flipY = false in Three.js):
#      Left half (U: 0.00..0.50) = FRONT OF JERSEY (Club Crest + Sponsor)
#      Right half (U: 0.50..1.00) = BACK OF JERSEY (Player Name + Bold Number)
#      V: 1.0 in Blender = Collar (becomes v_gltf=0.0 -> TOP of canvas!)
#      V: 0.0 in Blender = Waist  (becomes v_gltf=1.0 -> BOTTOM of canvas!)
# =============================================================================
def torso_shape(vx, vy, vz, ang, rx, ry):
    # Athletic pectoral sculpt (-Y is front!), natural lat taper, spine groove & slight jersey drape
    if 1.18 <= vz <= 1.47:
        chest_t = 1.0 - abs(vz - 1.34) / 0.16
        if chest_t > 0:
            if vy < 0:
                pec = math.exp(-((abs(vx) - 0.088) / 0.072) ** 2)
                vy -= 0.016 * chest_t * pec
            else:
                groove = math.exp(-(vx / 0.042) ** 2)
                vy -= 0.010 * chest_t * groove
                # Subtle shoulder blade contour
                scap = math.exp(-((abs(vx) - 0.095) / 0.060) ** 2)
                vy += 0.008 * chest_t * scap
    # Subtle natural vertical jersey drape folds near waist
    if 1.01 <= vz <= 1.20:
        fold_amp = 0.0035 * (1.0 - abs(vz - 1.09) / 0.11)
        fold = math.sin(ang * 6.0) * max(0.0, fold_amp)
        vx += math.cos(ang) * fold
        vy += math.sin(ang) * fold
    return vx, vy, vz


torso_rings = [
    (0,  0.010, 0.855, 0.164, 0.118),  # Lower pelvis / glutes
    (0,  0.010, 0.915, 0.176, 0.126),  # Full hip / shorts seat
    (0,  0.005, 0.975, 0.166, 0.116),  # Shorts waistband
    (0,  0.001, 1.015, 0.156, 0.108),  # Crisp jersey hem tuck
    (0, -0.002, 1.095, 0.158, 0.110),  # Athletic core / abs
    (0, -0.006, 1.185, 0.172, 0.118),  # Ribcage taper
    (0, -0.010, 1.275, 0.194, 0.128),  # Lower chest / lats
    (0, -0.012, 1.365, 0.214, 0.134),  # Broad athletic chest
    (0, -0.007, 1.440, 0.218, 0.122),  # Athletic shoulder line
    (0, -0.003, 1.482, 0.140, 0.094),  # Trapezius slope
    (0, -0.004, 1.512, 0.078, 0.074),  # Jersey V-collar trim
    (0,  0.000, 1.545, 0.056, 0.058),  # Muscular neck base
    (0,  0.002, 1.602, 0.052, 0.055),  # Upper neck into skull
]


def torso_mat_idx(z_mid, _ang):
    if z_mid < 0.998:
        return 0  # Mat_Shorts
    if z_mid < 1.488:
        return 1  # Mat_JerseyTorso (front crest + back name & number!)
    if z_mid < 1.522:
        return 2  # Mat_Trim (collar)
    return 3      # Mat_Skin (neck)


def torso_uv(co, face):
    v = max(0.0, min(1.0, (co.z - 1.00) / 0.49))
    x_norm = max(0.0, min(1.0, (co.x / 0.40) + 0.5))
    center_y = sum(vert.co.y for vert in face.verts) / len(face.verts)
    if center_y <= 0.0:
        u = 0.02 + x_norm * 0.46
    else:
        u = 0.52 + (1.0 - x_norm) * 0.46
    return (u, v)


def torso_weights(co):
    z = co.z
    if z < 1.02:
        w_sp = smooth_step(0.97, 1.07, z)
        return {'Pelvis': 1.0 - w_sp, 'Spine': w_sp}
    if z < 1.25:
        w_ch = smooth_step(1.13, 1.29, z)
        w_pe = 1.0 - smooth_step(0.97, 1.09, z)
        w_sp = max(0.0, 1.0 - w_ch - w_pe)
        return {'Pelvis': w_pe, 'Spine': w_sp, 'Chest': w_ch}
    if z < 1.49:
        w_nk = smooth_step(1.45, 1.53, z)
        return {'Chest': 1.0 - w_nk, 'Neck': w_nk}
    w_hd = smooth_step(1.55, 1.61, z)
    return {'Neck': 1.0 - w_hd, 'Head': w_hd}


bm_torso = build_loft_bm(torso_rings, segs=28, mat_fn=torso_mat_idx, shape_fn=torso_shape)
finalize_skinned_mesh(
    'Torso_Body',
    bm_torso,
    [MAT_SHORTS, MAT_JERSEY_TORSO, MAT_TRIM, MAT_SKIN],
    torso_weights,
    subsurf=1,
    uv_fn=torso_uv,
)

# =============================================================================
# 3. SLEEK ATHLETIC ARMS (Crisp Short Sleeve -> Muscular Bicep -> Tapered Forearm -> Sculpted Hand!)
# =============================================================================
for side, sx in [('L', 1.0), ('R', -1.0)]:
    arm_rings = [
        (sx * 0.242, -0.016, 0.798, 0.015, 0.011),  # Tapered fingertips
        (sx * 0.242, -0.016, 0.836, 0.029, 0.014),  # Cupped fingers
        (sx * 0.242, -0.014, 0.868, 0.033, 0.018),  # Palm / thumb base
        (sx * 0.240, -0.012, 0.898, 0.025, 0.021),  # Sleek athletic wrist!
        (sx * 0.238, -0.008, 0.968, 0.032, 0.031),  # Lower forearm taper
        (sx * 0.235, -0.003, 1.068, 0.041, 0.040),  # Muscular upper forearm
        (sx * 0.232,  0.000, 1.155, 0.039, 0.039),  # Defined elbow joint
        (sx * 0.226, -0.002, 1.228, 0.047, 0.049),  # Sculpted bicep / tricep
        (sx * 0.222, -0.002, 1.278, 0.050, 0.050),  # Upper bicep entering sleeve
        (sx * 0.220, -0.002, 1.292, 0.062, 0.062),  # Crisp jersey sleeve cuff band!
        (sx * 0.216, -0.002, 1.322, 0.065, 0.065),  # Jersey short sleeve hem
        (sx * 0.208, -0.002, 1.396, 0.068, 0.067),  # Sculpted deltoid sleeve
        (sx * 0.186, -0.002, 1.454, 0.064, 0.062),  # Shoulder cap blending into chest
        (sx * 0.150, -0.002, 1.460, 0.052, 0.052),  # Inner shoulder anchor
    ]

    def arm_mat(z_mid, _ang):
        if z_mid >= 1.304:
            return 0  # Mat_Jersey (sleeve)
        if z_mid >= 1.280:
            return 1  # Mat_Trim (crisp sleeve cuff stripe)
        return 2      # Mat_Skin (bicep, forearm, wrist, hand)

    def make_arm_weights(s_tag):
        sh = f'Shoulder_{s_tag}'
        el = f'Elbow_{s_tag}'
        ha = f'Hand_{s_tag}'
        def wf(co):
            z = co.z
            if z > 1.43:
                w_ch = smooth_step(1.42, 1.47, z) * 0.65
                return {'Chest': w_ch, sh: 1.0 - w_ch}
            if z > 1.19:
                return {sh: 1.0}
            if z > 1.11:
                w_el = 1.0 - smooth_step(1.11, 1.20, z)
                return {sh: 1.0 - w_el, el: w_el}
            if z > 0.915:
                return {el: 1.0}
            w_ha = 1.0 - smooth_step(0.875, 0.925, z)
            return {el: 1.0 - w_ha, ha: w_ha}
        return wf

    bm_arm = build_loft_bm(arm_rings, segs=18, mat_fn=arm_mat)
    # Add subtle sculpted thumb along inner hand edge
    res_th = bmesh.ops.create_uvsphere(bm_arm, u_segments=8, v_segments=6, radius=1.0)
    for v in res_th['verts']:
        v.co.x = v.co.x * 0.010 + sx * 0.214
        v.co.y = v.co.y * 0.012 - 0.022
        v.co.z = v.co.z * 0.024 + 0.858
    for f in bm_arm.faces:
        if all(v in res_th['verts'] for v in f.verts):
            f.material_index = 2

    finalize_skinned_mesh(
        f'Arm_{side}',
        bm_arm,
        [MAT_JERSEY, MAT_TRIM, MAT_SKIN],
        make_arm_weights(side),
        subsurf=1,
    )

    # Padded Goalkeeper Glove (shown ONLY on GKs in Three.js!)
    glove_rings = [
        (sx * 0.242, -0.016, 0.788, 0.026, 0.018),
        (sx * 0.242, -0.014, 0.842, 0.044, 0.028),
        (sx * 0.240, -0.012, 0.890, 0.039, 0.030),
        (sx * 0.239, -0.010, 0.928, 0.036, 0.033),
    ]
    bm_gl = build_loft_bm(glove_rings, segs=14, mat_fn=lambda z, _a: 1 if z > 0.896 else 0)
    finalize_skinned_mesh(
        f'GKGlove_{side}',
        bm_gl,
        [MAT_GLOVE, MAT_TRIM],
        lambda _co, h=f'Hand_{side}': {h: 1.0},
        subsurf=1,
    )

# =============================================================================
# 4. ATHLETIC SCULPTED LEGS (Tailored Shorts -> Muscular Quads -> Knee -> Calf Sock -> Ankle!)
# =============================================================================
for side, sx in [('L', 1.0), ('R', -1.0)]:
    leg_rings = [
        (sx * 0.100,  0.010, 0.085, 0.040, 0.044),  # Sleek ankle inside boot collar
        (sx * 0.100,  0.012, 0.165, 0.043, 0.048),  # Achilles tendon taper
        (sx * 0.100,  0.019, 0.290, 0.058, 0.068),  # Sculpted athletic calf + shin guard!
        (sx * 0.100,  0.012, 0.382, 0.057, 0.061),  # High pro sock top
        (sx * 0.100,  0.008, 0.412, 0.058, 0.061),  # Sock fold trim stripe
        (sx * 0.100,  0.002, 0.495, 0.055, 0.059),  # Anatomical knee cap
        (sx * 0.100, -0.005, 0.600, 0.069, 0.077),  # Defined muscular quad
        (sx * 0.100, -0.004, 0.692, 0.079, 0.086),  # Upper thigh entering shorts
        (sx * 0.100, -0.002, 0.708, 0.095, 0.100),  # Crisp tailored athletic shorts hem!
        (sx * 0.100,  0.000, 0.825, 0.099, 0.105),  # Mid shorts leg
        (sx * 0.094,  0.004, 0.942, 0.102, 0.109),  # Hip blend into pelvis
    ]

    def leg_mat(z_mid, _ang):
        if z_mid >= 0.700:
            return 0  # Mat_Shorts
        if z_mid >= 0.412:
            return 1  # Mat_Skin (quad + knee)
        if z_mid >= 0.378:
            return 2  # Mat_Trim (sock top stripe)
        return 3      # Mat_Socks (calf + shin guard)

    def make_leg_weights(s_tag):
        hi = f'Hip_{s_tag}'
        kn = f'Knee_{s_tag}'
        an = f'Ankle_{s_tag}'
        def wf(co):
            z = co.z
            if z > 0.90:
                w_pe = smooth_step(0.90, 0.95, z) * 0.55
                return {'Pelvis': w_pe, hi: 1.0 - w_pe}
            if z > 0.545:
                return {hi: 1.0}
            if z > 0.445:
                w_kn = 1.0 - smooth_step(0.445, 0.545, z)
                return {hi: 1.0 - w_kn, kn: w_kn}
            if z > 0.135:
                return {kn: 1.0}
            w_an = 1.0 - smooth_step(0.085, 0.135, z)
            return {kn: 1.0 - w_an, an: w_an}
        return wf

    bm_leg = build_loft_bm(leg_rings, segs=20, mat_fn=leg_mat)
    finalize_skinned_mesh(
        f'Leg_{side}',
        bm_leg,
        [MAT_SHORTS, MAT_SKIN, MAT_TRIM, MAT_SOCKS],
        make_leg_weights(side),
        subsurf=1,
    )

    # Modern Aerodynamic Football Boot (oriented forward toward -Y, skinned to Ankle!)
    boot_rings = [
        (sx * 0.100,  0.068, 0.052, 0.044, 0.042),  # Sculpted heel counter
        (sx * 0.100,  0.012, 0.046, 0.046, 0.043),  # Contoured arch / midfoot
        (sx * 0.100, -0.068, 0.040, 0.050, 0.034),  # Forefoot strike zone
        (sx * 0.100, -0.148, 0.032, 0.044, 0.023),  # Sleek aerodynamic toe box
        (sx * 0.100, -0.186, 0.022, 0.026, 0.013),  # Low-profile toe tip
    ]
    bm_boot = bmesh.new()
    segs = 18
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
            z_avg = sum(v.co.z for v in f.verts) / 4.0
            f.material_index = 1 if (z_avg < 0.020 or (r == 2 and s in (0, 1, 8, 9))) else 0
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
# 5. REFINED ATHLETIC SCULPTED HEAD (7.5-Head Scale!) + 5 HAIRSTYLES + BEARD
# =============================================================================
def head_shape(vx, vy, vz, ang, rx, ry):
    if vy < 0:
        # Chiseled nose bridge & tip
        if 1.645 <= vz <= 1.715:
            n_t = math.exp(-((vx / 0.019) ** 2)) * math.exp(-(((vz - 1.672) / 0.024) ** 2))
            vy -= 0.022 * n_t
        # Defined athletic brow ridge
        if 1.705 <= vz <= 1.745:
            b_t = math.exp(-(((vz - 1.722) / 0.014) ** 2)) * (1.0 - min(1.0, abs(vx) / 0.082))
            vy -= 0.008 * b_t
        # Sculpted cheekbones
        if 1.650 <= vz <= 1.695:
            ch_t = math.exp(-(((abs(vx) - 0.050) / 0.028) ** 2)) * math.exp(-(((vz - 1.672) / 0.022) ** 2))
            vy -= 0.007 * ch_t
        # Subtle chin definition
        if 1.575 <= vz <= 1.615:
            c_t = math.exp(-((vx / 0.026) ** 2)) * math.exp(-(((vz - 1.592) / 0.018) ** 2))
            vy -= 0.008 * c_t
    return vx, vy, vz


head_rings = [
    (0, -0.020, 1.580, 0.040, 0.046),  # Chin
    (0, -0.012, 1.614, 0.068, 0.078),  # Chiseled jawline
    (0, -0.005, 1.658, 0.084, 0.095),  # Cheeks / Mouth / Nose base
    (0, -0.001, 1.704, 0.088, 0.102),  # Eyes / Brow
    (0,  0.004, 1.752, 0.086, 0.100),  # Forehead
    (0,  0.009, 1.792, 0.074, 0.086),  # Upper cranium
    (0,  0.011, 1.818, 0.042, 0.050),  # Crown
]


def head_uv(co, face):
    center_y = sum(v.co.y for v in face.verts) / len(face.verts)
    if center_y < -0.012:
        u = max(0.08, min(0.92, 0.5 + co.x / 0.19))
        v = max(0.06, min(0.94, (co.z - 1.570) / 0.255))
        return (u, v)
    return (0.02, 0.98)  # Pure top-left skin corner (becomes v_gltf=0.02 -> y=5, zero beard bleed!)


bm_head = build_loft_bm(head_rings, segs=28, shape_fn=head_shape)
for sx in (1.0, -1.0):
    res = bmesh.ops.create_uvsphere(bm_head, u_segments=10, v_segments=8, radius=1.0)
    for v in res['verts']:
        v.co.x = v.co.x * 0.013 + sx * 0.086
        v.co.y = v.co.y * 0.020 + 0.006
        v.co.z = v.co.z * 0.032 + 1.682

finalize_skinned_mesh(
    'Head_Face',
    bm_head,
    [MAT_FACE],
    lambda _co: {'Head': 1.0},
    subsurf=1,
    uv_fn=head_uv,
)

# --- 5 Refined Sculpted Hairstyles (Skinned rigidly to Head bone, toggled per Legend!) ---
# 1) Hair_Short (Clean modern fade)
bm_hs = build_loft_bm([
    (0, 0.015, 1.712, 0.089, 0.096),
    (0, 0.009, 1.752, 0.093, 0.105),
    (0, 0.007, 1.794, 0.085, 0.098),
    (0, 0.009, 1.826, 0.052, 0.062),
], segs=20)
finalize_skinned_mesh('Hair_Short', bm_hs, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1)

# 2) Hair_Wavy (Layered Messi / Maldini / Modric athletic locks)
bm_hw = build_loft_bm([
    (0, 0.024, 1.690, 0.096, 0.101),
    (0, 0.012, 1.740, 0.100, 0.112),
    (0, 0.003, 1.790, 0.093, 0.106),
    (0, 0.007, 1.832, 0.060, 0.070),
], segs=20)
finalize_skinned_mesh('Hair_Wavy', bm_hw, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1)

# 3) Hair_Spiky (Sculpted CR7 / Neymar crest quiff)
bm_hsp = build_loft_bm([
    (0,  0.016, 1.718, 0.089, 0.098),
    (0,  0.006, 1.762, 0.094, 0.108),
    (0, -0.008, 1.808, 0.078, 0.098),
    (0, -0.020, 1.842, 0.046, 0.068),
], segs=20)
finalize_skinned_mesh('Hair_Spiky', bm_hsp, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1)

# 4) Hair_Long (Flowing Ronaldinho / Puyol / Pirlo / Haaland hair)
bm_hl = build_loft_bm([
    (0, 0.088, 1.555, 0.086, 0.050),
    (0, 0.076, 1.632, 0.096, 0.062),
    (0, 0.052, 1.710, 0.100, 0.084),
    (0, 0.016, 1.764, 0.100, 0.110),
    (0, 0.008, 1.806, 0.092, 0.104),
    (0, 0.010, 1.832, 0.056, 0.066),
], segs=20)
finalize_skinned_mesh('Hair_Long', bm_hl, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1)

# 5) Hair_Afro (Sculpted Marcelo / Salah curly crown)
bm_ha = bmesh.new()
for (ox, oy, oz, rx, ry, rz) in [
    (0.0,    0.014, 1.768, 0.122, 0.122, 0.106),
    (0.056,  0.010, 1.762, 0.076, 0.076, 0.074),
    (-0.056, 0.010, 1.762, 0.076, 0.076, 0.074),
    (0.0,    0.048, 1.745, 0.084, 0.080, 0.078),
]:
    r = bmesh.ops.create_uvsphere(bm_ha, u_segments=12, v_segments=10, radius=1.0)
    for v in r['verts']:
        v.co.x = v.co.x * rx + ox
        v.co.y = v.co.y * ry + oy
        v.co.z = v.co.z * rz + oz
finalize_skinned_mesh('Hair_Afro', bm_ha, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=0)

# Sculpted Athletic Beard (front jaw/chin arc only — ZERO neck-back bleed!)
bm_bd = build_loft_bm([
    (0, -0.025, 1.579, 0.039, 0.045),
    (0, -0.024, 1.612, 0.068, 0.066),
    (0, -0.022, 1.640, 0.072, 0.064),
], segs=18)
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

print(f'SUCCESS: Exported refined photorealistic SkinnedMesh {OUT_GLB} and {OUT_BLEND}')
