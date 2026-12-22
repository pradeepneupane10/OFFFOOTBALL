"""
Blender 4.3 Python Script: High-Detail Next-Gen Seamless Skinned 3D Footballer (.glb & .blend)
- True 7.5-head pro athlete anatomy (sculpted pectorals, lats, deltoids, biceps, triceps, forearms,
  quads, hamstrings, kneecaps, gastrocnemius calves, shin-guard contour, ribbed V-collar, folded hems)
- Clean dedicated UV maps on EVERY body part (Torso Front/Back, Head Front + Back/Nape Fade,
  Arms Sleeve+Skin+WristTape, Legs Shorts+Stripe+Number+Skin+RibbedSocks+AnkleTape, Boots, Hair!)
- Real 3D sculpted speed-boot cleat studs (6 blades per boot) + knitted ankle collar + GK gloves
- Sculpted layered hair-strand geometry on all 5 hairstyles + anatomical nose, brow, lips, ears, jaw
- Real 17-Bone Blender Armature with identity rest quaternions (NonIdentityRot: 0) for Three.js HyperMotion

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
MAT_JERSEY_TORSO = make_mat('Mat_JerseyTorso', (0.12, 0.42, 0.95), roughness=0.65, metallic=0.02)
MAT_ARM_UV = make_mat('Mat_ArmUV', (0.86, 0.66, 0.49), roughness=0.55, metallic=0.02)
MAT_LEG_UV = make_mat('Mat_LegUV', (0.12, 0.42, 0.95), roughness=0.64, metallic=0.02)
MAT_TRIM = make_mat('Mat_Trim', (0.98, 0.98, 0.98), roughness=0.50, metallic=0.04)
MAT_SHORTS = make_mat('Mat_Shorts', (0.08, 0.14, 0.30), roughness=0.72, metallic=0.02)
MAT_SKIN = make_mat('Mat_Skin', (0.86, 0.66, 0.49), roughness=0.50, metallic=0.0)
MAT_FACE = make_mat('Mat_Face', (0.86, 0.66, 0.49), roughness=0.46, metallic=0.0)
MAT_HAIR = make_mat('Mat_Hair', (0.12, 0.09, 0.07), roughness=0.62, metallic=0.04)
MAT_SOCKS = make_mat('Mat_Socks', (0.12, 0.42, 0.95), roughness=0.76, metallic=0.0)
MAT_BOOT_UV = make_mat('Mat_BootUV', (0.08, 0.09, 0.12), roughness=0.25, metallic=0.20)
MAT_BOOT_ACCENT = make_mat('Mat_BootAccent', (0.0, 0.94, 0.62), roughness=0.22, metallic=0.35)
MAT_GLOVE = make_mat('Mat_Glove', (0.96, 0.97, 0.99), roughness=0.40, metallic=0.02)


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


def build_loft_bm(rings, segs=24, cap_bottom=True, cap_top=True, mat_fn=None, shape_fn=None, cyl_uv_fn=None):
    """Build a sculpted lofted BMesh with optional seamless cylindrical UVs (no seam wrap artifacts!)."""
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.verify() if cyl_uv_fn else None
    ring_verts = []
    ring_angs = []
    for r_idx, (cx, cy, cz, rx, ry) in enumerate(rings):
        verts = []
        angs = []
        for s in range(segs):
            ang = (s / segs) * math.pi * 2.0
            vx = cx + math.cos(ang) * rx
            vy = cy + math.sin(ang) * ry
            vz = cz
            if shape_fn:
                vx, vy, vz = shape_fn(vx, vy, vz, ang, rx, ry, cx, cy)
            verts.append(bm.verts.new((vx, vy, vz)))
            angs.append(s / segs)
        ring_verts.append(verts)
        ring_angs.append(angs)

    for r in range(len(ring_verts) - 1):
        r0, r1 = ring_verts[r], ring_verts[r + 1]
        z_mid = (rings[r][2] + rings[r + 1][2]) * 0.5
        for s in range(segs):
            sn = (s + 1) % segs
            f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            if mat_fn:
                f.material_index = mat_fn(z_mid, (s + 0.5) / segs * math.pi * 2.0)
            if cyl_uv_fn and uv_layer:
                u0 = s / segs
                u1 = (s + 1) / segs  # exact wrap to 1.0 instead of snapping back to 0.0!
                uvs = [
                    cyl_uv_fn(r0[s].co, u0),
                    cyl_uv_fn(r0[sn].co, u1),
                    cyl_uv_fn(r1[sn].co, u1),
                    cyl_uv_fn(r1[s].co, u0),
                ]
                for loop, uv in zip(f.loops, uvs):
                    loop[uv_layer].uv = uv

    if cap_bottom and ring_verts:
        f = bm.faces.new(list(reversed(ring_verts[0])))
        if mat_fn:
            f.material_index = mat_fn(rings[0][2], 0.0)
        if cyl_uv_fn and uv_layer:
            for loop in f.loops:
                loop[uv_layer].uv = cyl_uv_fn(loop.vert.co, 0.5)
    if cap_top and ring_verts:
        f = bm.faces.new(ring_verts[-1])
        if mat_fn:
            f.material_index = mat_fn(rings[-1][2], 0.0)
        if cyl_uv_fn and uv_layer:
            for loop in f.loops:
                loop[uv_layer].uv = cyl_uv_fn(loop.vert.co, 0.5)
    return bm


# =============================================================================
# 2. ATHLETIC SCULPTED TORSO + SHORTS WAIST + RIBBED V-COLLAR + NECK
# =============================================================================
def torso_shape(vx, vy, vz, ang, rx, ry, cx, cy):
    # Athletic pectoral & sternum sculpt (-Y is front!), lats, scapula & spine groove
    if 1.16 <= vz <= 1.48:
        chest_t = 1.0 - abs(vz - 1.34) / 0.17
        if chest_t > 0:
            if vy < 0:
                pec = math.exp(-((abs(vx) - 0.090) / 0.068) ** 2)
                sternum = math.exp(-(vx / 0.025) ** 2)
                vy -= 0.020 * chest_t * pec
                vy += 0.006 * chest_t * sternum
            else:
                groove = math.exp(-(vx / 0.040) ** 2)
                vy -= 0.013 * chest_t * groove
                scap = math.exp(-((abs(vx) - 0.095) / 0.056) ** 2)
                vy += 0.011 * chest_t * scap
    # Natural jersey waist drape & subtle ribcage fabric folds
    if 1.00 <= vz <= 1.24:
        fold_amp = 0.0045 * (1.0 - abs(vz - 1.09) / 0.14)
        fold = (math.sin(ang * 7.0) * 0.65 + math.cos(ang * 3.0 + vz * 12.0) * 0.35) * max(0.0, fold_amp)
        vx += math.cos(ang) * fold
        vy += math.sin(ang) * fold
    # Sculpted V-neck dip at front collar
    if 1.480 <= vz <= 1.525 and vy < 0:
        v_dip = math.exp(-(vx / 0.042) ** 2)
        vz -= 0.020 * v_dip
    # Subtle athletic glute contour on lower pelvis
    if 0.86 <= vz <= 0.96 and vy > 0:
        glute = math.exp(-((abs(vx) - 0.075) / 0.055) ** 2) * (1.0 - abs(vz - 0.905) / 0.06)
        vy += 0.012 * max(0.0, glute)
    return vx, vy, vz


torso_rings = [
    (0,  0.012, 0.855, 0.164, 0.118),  # Lower pelvis / glutes
    (0,  0.011, 0.912, 0.178, 0.128),  # Full hip / shorts seat
    (0,  0.006, 0.965, 0.169, 0.118),  # Elasticated shorts waistband ridge
    (0,  0.003, 0.992, 0.162, 0.112),  # Shorts top tuck groove
    (0,  0.000, 1.022, 0.160, 0.111),  # Crisp jersey lower drape
    (0, -0.003, 1.095, 0.159, 0.110),  # Athletic core / obliques
    (0, -0.006, 1.185, 0.174, 0.119),  # Ribcage V-taper
    (0, -0.010, 1.275, 0.197, 0.130),  # Lower chest / lats
    (0, -0.012, 1.365, 0.216, 0.136),  # Broad athletic chest
    (0, -0.007, 1.442, 0.220, 0.123),  # Athletic shoulder line
    (0, -0.004, 1.482, 0.140, 0.094),  # Trapezius slope
    (0, -0.005, 1.500, 0.084, 0.080),  # Sculpted collar rim outer lip
    (0, -0.004, 1.522, 0.076, 0.072),  # Ribbed V-collar inner trim
    (0,  0.000, 1.548, 0.056, 0.058),  # Muscular neck base + sternocleidomastoid
    (0,  0.002, 1.604, 0.052, 0.055),  # Upper neck into skull
]


def torso_mat_idx(z_mid, _ang):
    if z_mid < 0.996:
        return 0  # Mat_Shorts
    if z_mid < 1.488:
        return 1  # Mat_JerseyTorso (1024x1024 front crest + sponsor + back name & number!)
    if z_mid < 1.524:
        return 2  # Mat_Trim (sculpted ribbed collar)
    return 3      # Mat_Skin (neck)


def torso_uv(co, face):
    v = max(0.0, min(1.0, (co.z - 1.00) / 0.49))
    x_norm = max(0.0, min(1.0, (co.x / 0.41) + 0.5))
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


bm_torso = build_loft_bm(torso_rings, segs=32, mat_fn=torso_mat_idx, shape_fn=torso_shape)
finalize_skinned_mesh(
    'Torso_Body',
    bm_torso,
    [MAT_SHORTS, MAT_JERSEY_TORSO, MAT_TRIM, MAT_SKIN],
    torso_weights,
    subsurf=1,
    uv_fn=torso_uv,
)

# =============================================================================
# 3. HIGH-DETAIL SCULPTED ARMS (Mat_ArmUV: Sleeve Badge + Cuff + Muscles + Wrist Tape!)
#    UV layout (with tex.flipY = false in Three.js):
#      u = 0.50 centered on OUTER arm (deltoid sleeve badge + side trim!)
#      v_blender = (z - 0.79) / 0.68 -> top of canvas = shoulder, bottom = fingertips!
# =============================================================================
for side, sx in [('L', 1.0), ('R', -1.0)]:
    def make_arm_shape(s_x):
        def arm_shape(vx, vy, vz, ang, rx, ry, cx, cy):
            # Sculpted deltoid cap fullness
            if 1.33 <= vz <= 1.45:
                outer = max(0.0, math.cos(ang) * s_x)
                delt = math.exp(-((vz - 1.39) / 0.048) ** 2) * outer
                vx += s_x * 0.008 * delt
            # Sculpted bicep (front -Y) & tricep (back +Y) peaks
            if 1.18 <= vz <= 1.28:
                bt = math.exp(-((vz - 1.23) / 0.040) ** 2)
                if vy < cy:
                    vy -= 0.006 * bt * abs(math.sin(ang))
                else:
                    vy += 0.005 * bt * abs(math.sin(ang))
            # Brachioradialis forearm swell
            if 1.01 <= vz <= 1.13:
                ft = math.exp(-((vz - 1.075) / 0.045) ** 2)
                vx += math.cos(ang) * 0.004 * ft
                vy += math.sin(ang) * 0.004 * ft
            return vx, vy, vz
        return arm_shape

    arm_rings = [
        (sx * 0.242, -0.017, 0.794, 0.014, 0.010),  # Tapered fingertips
        (sx * 0.242, -0.016, 0.834, 0.029, 0.014),  # Curled athletic fingers
        (sx * 0.242, -0.014, 0.868, 0.034, 0.019),  # Palm / knuckles
        (sx * 0.240, -0.012, 0.896, 0.024, 0.021),  # Sleek wrist
        (sx * 0.240, -0.011, 0.930, 0.028, 0.026),  # Wrist-tape zone
        (sx * 0.238, -0.007, 0.992, 0.035, 0.034),  # Lower forearm taper
        (sx * 0.235, -0.003, 1.072, 0.043, 0.041),  # Muscular upper forearm
        (sx * 0.232,  0.001, 1.155, 0.039, 0.039),  # Defined elbow joint
        (sx * 0.226, -0.002, 1.230, 0.049, 0.051),  # Sculpted bicep / tricep
        (sx * 0.222, -0.002, 1.276, 0.051, 0.051),  # Upper bicep entering sleeve
        (sx * 0.221, -0.002, 1.286, 0.063, 0.063),  # Crisp jersey sleeve cuff overhang!
        (sx * 0.219, -0.002, 1.308, 0.066, 0.066),  # Cuff trim band
        (sx * 0.214, -0.002, 1.356, 0.068, 0.068),  # Mid short sleeve (league badge zone!)
        (sx * 0.206, -0.002, 1.408, 0.070, 0.068),  # Sculpted deltoid sleeve
        (sx * 0.184, -0.002, 1.456, 0.064, 0.062),  # Shoulder cap blending into chest
        (sx * 0.148, -0.002, 1.462, 0.052, 0.052),  # Inner shoulder anchor
    ]

    def make_arm_cyl_uv(s_x):
        def uv_fn(co, u_raw):
            # Rotate u so u=0.5 is dead-center on the OUTER side of the arm (seam tucked under armpit!)
            # For Left (+X, ang=0 is outer): shift by +0.5 -> ang=0 -> u=0.5!
            # For Right (-X, ang=pi is outer): u_raw=0.5 is already outer!
            u = (u_raw + 0.5) % 1.0 if s_x > 0 else u_raw
            if u == 0.0 and u_raw > 0.5:
                u = 1.0
            v = max(0.0, min(1.0, (co.z - 0.79) / 0.68))
            return (u, v)
        return uv_fn

    # Shift ring starting angle so seam is ALWAYS on the inner arm facing torso!
    # Left arm (+X): inner is ang=pi; Right arm (-X): inner is ang=0.
    bm_arm = bmesh.new()
    arm_uv = bm_arm.loops.layers.uv.verify()
    segs_a = 20
    shape_a = make_arm_shape(sx)
    ring_verts_a = []
    for (cx, cy, cz, rx, ry) in arm_rings:
        verts = []
        for s in range(segs_a):
            # Start seam at inner side facing torso!
            base_ang = math.pi if sx > 0 else 0.0
            ang = base_ang + (s / segs_a) * math.pi * 2.0
            vx = cx + math.cos(ang) * rx
            vy = cy + math.sin(ang) * ry
            vz = cz
            vx, vy, vz = shape_a(vx, vy, vz, ang, rx, ry, cx, cy)
            verts.append(bm_arm.verts.new((vx, vy, vz)))
        ring_verts_a.append(verts)

    for r in range(len(ring_verts_a) - 1):
        r0, r1 = ring_verts_a[r], ring_verts_a[r + 1]
        for s in range(segs_a):
            sn = (s + 1) % segs_a
            f = bm_arm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            f.material_index = 0
            u0 = s / segs_a
            u1 = (s + 1) / segs_a
            for loop, uu in zip(f.loops, (u0, u1, u1, u0)):
                vv = max(0.0, min(1.0, (loop.vert.co.z - 0.79) / 0.68))
                loop[arm_uv].uv = (uu, vv)
    f_bot = bm_arm.faces.new(list(reversed(ring_verts_a[0])))
    for loop in f_bot.loops:
        loop[arm_uv].uv = (0.5, 0.01)
    f_top = bm_arm.faces.new(ring_verts_a[-1])
    for loop in f_top.loops:
        loop[arm_uv].uv = (0.5, 0.99)

    # Sculpted thumb along inner hand edge (UV mapped to skin area!)
    res_th = bmesh.ops.create_uvsphere(bm_arm, u_segments=8, v_segments=6, radius=1.0)
    for v in res_th['verts']:
        v.co.x = v.co.x * 0.010 + sx * 0.214
        v.co.y = v.co.y * 0.012 - 0.023
        v.co.z = v.co.z * 0.025 + 0.858
    for f in bm_arm.faces:
        if all(v in res_th['verts'] for v in f.verts):
            f.material_index = 0
            for loop in f.loops:
                loop[arm_uv].uv = (0.5, 0.08)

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

    finalize_skinned_mesh(
        f'Arm_{side}',
        bm_arm,
        [MAT_ARM_UV],
        make_arm_weights(side),
        subsurf=1,
    )

    # Padded Goalkeeper Glove (shown ONLY on GKs in Three.js!)
    glove_rings = [
        (sx * 0.242, -0.017, 0.785, 0.026, 0.018),
        (sx * 0.242, -0.015, 0.842, 0.045, 0.029),
        (sx * 0.240, -0.012, 0.890, 0.040, 0.031),
        (sx * 0.239, -0.010, 0.932, 0.037, 0.034),
    ]
    bm_gl = build_loft_bm(glove_rings, segs=16, mat_fn=lambda z, _a: 1 if z > 0.896 else 0)
    finalize_skinned_mesh(
        f'GKGlove_{side}',
        bm_gl,
        [MAT_GLOVE, MAT_TRIM],
        lambda _co, h=f'Hand_{side}': {h: 1.0},
        subsurf=1,
    )

# =============================================================================
# 4. HIGH-DETAIL SCULPTED LEGS (Mat_LegUV: Shorts Stripes + Number + Quads + Ribbed Socks + White Ankle Tape!)
#    UV layout (with tex.flipY = false in Three.js):
#      Seam tucked on INNER thigh; u = 0.50 centered on OUTER thigh stripe!
#      u = 0.25 (or 0.75) = FRONT thigh/shin (shorts number + kneecap + shin guard!)
#      v_blender = (z - 0.08) / 0.87 -> top of canvas = hip/shorts, bottom = ankle!
# =============================================================================
for side, sx in [('L', 1.0), ('R', -1.0)]:
    def make_leg_shape(s_x):
        def leg_shape(vx, vy, vz, ang, rx, ry, cx, cy):
            # Sculpted quadriceps bulge (front -Y) & vastus lateralis (outer)
            if 0.53 <= vz <= 0.69:
                qt = math.exp(-((vz - 0.61) / 0.065) ** 2)
                if vy < cy:
                    vy -= 0.009 * qt * abs(math.sin(ang))
                outer = max(0.0, math.cos(ang) * s_x)
                vx += s_x * 0.006 * qt * outer
            # Anatomical kneecap (patella) contour at front (-Y)
            if 0.465 <= vz <= 0.525 and vy < cy:
                kt = math.exp(-((vz - 0.495) / 0.022) ** 2) * max(0.0, -math.sin(ang))
                vy -= 0.007 * kt
            # Sculpted calf gastrocnemius (+Y back) & shin-guard ridge (-Y front!)
            if 0.19 <= vz <= 0.37:
                if vy > cy:
                    ct = math.exp(-((vz - 0.305) / 0.065) ** 2) * max(0.0, math.sin(ang))
                    vy += 0.012 * ct
                else:
                    # Subtle flat pro shin-guard bulge tucked beneath socks
                    sg = math.exp(-((vz - 0.265) / 0.060) ** 2) * (max(0.0, -math.sin(ang)) ** 2)
                    vy -= 0.008 * sg
            return vx, vy, vz
        return leg_shape

    leg_rings = [
        (sx * 0.100,  0.010, 0.082, 0.041, 0.045),  # Sleek ankle inside boot collar
        (sx * 0.100,  0.011, 0.125, 0.044, 0.049),  # Athletic white ankle-tape ridge!
        (sx * 0.100,  0.012, 0.168, 0.044, 0.049),  # Achilles tendon taper
        (sx * 0.100,  0.018, 0.275, 0.059, 0.068),  # Sculpted calf + shin guard!
        (sx * 0.100,  0.016, 0.345, 0.059, 0.065),  # Upper calf sock
        (sx * 0.100,  0.011, 0.390, 0.058, 0.062),  # High pro sock fold-over top!
        (sx * 0.100,  0.008, 0.415, 0.059, 0.062),  # Sock top rim
        (sx * 0.100,  0.005, 0.432, 0.053, 0.057),  # Below-knee indent
        (sx * 0.100,  0.001, 0.495, 0.056, 0.060),  # Anatomical kneecap
        (sx * 0.100, -0.005, 0.595, 0.071, 0.079),  # Sculpted athletic quadriceps
        (sx * 0.100, -0.004, 0.688, 0.080, 0.087),  # Upper thigh entering shorts
        (sx * 0.100, -0.002, 0.706, 0.097, 0.102),  # Crisp tailored athletic shorts hem flare!
        (sx * 0.100,  0.000, 0.822, 0.101, 0.106),  # Mid shorts leg
        (sx * 0.094,  0.004, 0.946, 0.103, 0.110),  # Hip blend into pelvis
    ]

    bm_leg = bmesh.new()
    leg_uv = bm_leg.loops.layers.uv.verify()
    segs_l = 22
    shape_l = make_leg_shape(sx)
    ring_verts_l = []
    # Orient angular sweep so:
    #   u = 0.0 / 1.0 -> INNER thigh seam
    #   u = 0.25      -> FRONT thigh (-Y: kneecap, shin guard, shorts number!)
    #   u = 0.50      -> OUTER thigh (contrast shorts side stripe!)
    #   u = 0.75      -> BACK leg (+Y: hamstring & calf!)
    for (cx, cy, cz, rx, ry) in leg_rings:
        verts = []
        for s in range(segs_l):
            frac = s / segs_l
            # Left leg (+X): inner = pi, front = 1.5pi, outer = 0(2pi), back = 0.5pi -> ang = pi + frac*2pi!
            # Right leg (-X): inner = 0, front = -0.5pi, outer = -pi, back = -1.5pi -> ang = -frac*2pi!
            ang = (math.pi + frac * math.pi * 2.0) if sx > 0 else (-frac * math.pi * 2.0)
            vx = cx + math.cos(ang) * rx
            vy = cy + math.sin(ang) * ry
            vz = cz
            vx, vy, vz = shape_l(vx, vy, vz, ang, rx, ry, cx, cy)
            verts.append(bm_leg.verts.new((vx, vy, vz)))
        ring_verts_l.append(verts)

    for r in range(len(ring_verts_l) - 1):
        r0, r1 = ring_verts_l[r], ring_verts_l[r + 1]
        for s in range(segs_l):
            sn = (s + 1) % segs_l
            verts_quad = (r0[s], r0[sn], r1[sn], r1[s]) if sx > 0 else (r0[sn], r0[s], r1[s], r1[sn])
            f = bm_leg.faces.new(verts_quad)
            f.material_index = 0
            u0 = s / segs_l
            u1 = (s + 1) / segs_l
            u_order = (u0, u1, u1, u0) if sx > 0 else (u1, u0, u0, u1)
            for loop, uu in zip(f.loops, u_order):
                vv = max(0.0, min(1.0, (loop.vert.co.z - 0.08) / 0.87))
                loop[leg_uv].uv = (uu, vv)
    f_lbot = bm_leg.faces.new(list(reversed(ring_verts_l[0])) if sx > 0 else ring_verts_l[0])
    for loop in f_lbot.loops:
        loop[leg_uv].uv = (0.5, 0.01)
    f_ltop = bm_leg.faces.new(ring_verts_l[-1] if sx > 0 else list(reversed(ring_verts_l[-1])))
    for loop in f_ltop.loops:
        loop[leg_uv].uv = (0.5, 0.99)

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

    finalize_skinned_mesh(
        f'Leg_{side}',
        bm_leg,
        [MAT_LEG_UV],
        make_leg_weights(side),
        subsurf=1,
    )

    # Modern Aerodynamic Speed Boot + Knitted Ankle Collar + 6 Sculpted 3D Cleat Studs!
    boot_rings = [
        (sx * 0.100,  0.072, 0.056, 0.043, 0.046),  # Sculpted heel counter
        (sx * 0.100,  0.036, 0.058, 0.045, 0.050),  # Ankle collar cuff
        (sx * 0.100, -0.012, 0.048, 0.046, 0.044),  # Contoured arch / laced tongue
        (sx * 0.100, -0.078, 0.041, 0.051, 0.034),  # Forefoot strike zone
        (sx * 0.100, -0.152, 0.031, 0.044, 0.023),  # Sleek aerodynamic toe box
        (sx * 0.100, -0.190, 0.022, 0.025, 0.013),  # Low-profile toe tip
    ]
    bm_boot = bmesh.new()
    boot_uv = bm_boot.loops.layers.uv.verify()
    segs_b = 18
    rverts = []
    for (bx, by, bz, rx, rz) in boot_rings:
        ring = []
        for s in range(segs_b):
            a = (s / segs_b) * math.pi * 2.0
            vx = bx + math.cos(a) * rx
            vz = bz + math.sin(a) * rz
            if vz < 0.012:
                vz = 0.012
            ring.append(bm_boot.verts.new((vx, by, vz)))
        rverts.append(ring)
    for r in range(len(rverts) - 1):
        for s in range(segs_b):
            sn = (s + 1) % segs_b
            f = bm_boot.faces.new((rverts[r][s], rverts[r][sn], rverts[r + 1][sn], rverts[r + 1][s]))
            z_avg = sum(v.co.z for v in f.verts) / 4.0
            f.material_index = 1 if z_avg < 0.019 else 0
            for loop in f.loops:
                # U = heel (0.0) -> toe (1.0), V = sole (0.0) -> upper collar (1.0)
                uu = max(0.0, min(1.0, (0.075 - loop.vert.co.y) / 0.270))
                vv = max(0.0, min(1.0, (loop.vert.co.z - 0.012) / 0.095))
                loop[boot_uv].uv = (uu, vv)
    for cap in (list(reversed(rverts[0])), rverts[-1]):
        fc = bm_boot.faces.new(cap)
        fc.material_index = 0
        for loop in fc.loops:
            loop[boot_uv].uv = (0.05 if loop.vert.co.y > 0 else 0.95, 0.4)

    # 6 Real Sculpted 3D Molded Cleat Studs underneath soleplate!
    stud_coords = [
        (sx * 0.100 - 0.025,  0.044), (sx * 0.100 + 0.025,  0.044),  # 2 Heel studs
        (sx * 0.100 - 0.030, -0.072), (sx * 0.100 + 0.030, -0.072),  # 2 Mid-forefoot studs
        (sx * 0.100 - 0.022, -0.140), (sx * 0.100 + 0.022, -0.140),  # 2 Toe-off sprint studs
    ]
    for (stx, sty) in stud_coords:
        res_st = bmesh.ops.create_cone(
            bm_boot,
            cap_ends=True,
            cap_tris=False,
            segments=6,
            radius1=0.0055,
            radius2=0.0095,
            depth=0.013,
        )
        for v in res_st['verts']:
            v.co.x += stx
            v.co.y += sty
            v.co.z += 0.0065
        for f in bm_boot.faces:
            if all(v in res_st['verts'] for v in f.verts):
                f.material_index = 1
                for loop in f.loops:
                    loop[boot_uv].uv = (0.5, 0.02)

    finalize_skinned_mesh(
        f'Boot_{side}',
        bm_boot,
        [MAT_BOOT_UV, MAT_BOOT_ACCENT],
        lambda _co, a=f'Ankle_{side}': {a: 1.0},
        subsurf=1,
    )

# =============================================================================
# 5. HIGH-DETAIL SCULPTED HEAD (Front Face + Back/Sides Nape-Fade 2-Zone UV!)
#    UV layout (with tex.flipY = false in Three.js):
#      Left half  (U: 0.02..0.48) = FRONT FACE (eyes, brows, nose, lips, cheeks, beard!)
#      Right half (U: 0.52..0.98) = BACK & SIDES OF HEAD (tapered fade hairline, nape, ears!)
# =============================================================================
def head_shape(vx, vy, vz, ang, rx, ry, cx, cy):
    if vy < 0:
        # Subtle eye-socket orbital recesses
        if 1.685 <= vz <= 1.724:
            orb = math.exp(-(((abs(vx) - 0.032) / 0.020) ** 2)) * math.exp(-(((vz - 1.703) / 0.015) ** 2))
            vy += 0.008 * orb
        # Chiseled nose bridge, tip & subtle nostril wings
        if 1.644 <= vz <= 1.716:
            n_t = math.exp(-((vx / 0.017) ** 2)) * math.exp(-(((vz - 1.672) / 0.024) ** 2))
            vy -= 0.025 * n_t
            wing = math.exp(-(((abs(vx) - 0.018) / 0.010) ** 2)) * math.exp(-(((vz - 1.660) / 0.009) ** 2))
            vy -= 0.008 * wing
        # Defined athletic brow ridge
        if 1.708 <= vz <= 1.748:
            b_t = math.exp(-(((vz - 1.724) / 0.013) ** 2)) * (1.0 - min(1.0, abs(vx) / 0.082))
            vy -= 0.009 * b_t
        # Sculpted cheekbones
        if 1.652 <= vz <= 1.698:
            ch_t = math.exp(-(((abs(vx) - 0.052) / 0.026) ** 2)) * math.exp(-(((vz - 1.674) / 0.021) ** 2))
            vy -= 0.009 * ch_t
        # Sculpted athletic upper & lower lip ridge
        if 1.618 <= vz <= 1.645:
            lip = math.exp(-((vx / 0.029) ** 2)) * math.exp(-(((vz - 1.632) / 0.009) ** 2))
            vy -= 0.008 * lip
        # Defined jaw & chin
        if 1.576 <= vz <= 1.616:
            c_t = math.exp(-((vx / 0.026) ** 2)) * math.exp(-(((vz - 1.592) / 0.018) ** 2))
            vy -= 0.009 * c_t
    else:
        # Subtle occipital cranium curve at back of head
        if 1.65 <= vz <= 1.74:
            occ = math.exp(-((vx / 0.068) ** 2)) * math.exp(-(((vz - 1.695) / 0.045) ** 2))
            vy += 0.008 * occ
    return vx, vy, vz


head_rings = [
    (0, -0.020, 1.580, 0.040, 0.046),  # Chin
    (0, -0.012, 1.612, 0.069, 0.079),  # Chiseled jawline
    (0, -0.007, 1.634, 0.080, 0.091),  # Lips / Lower cheeks
    (0, -0.004, 1.662, 0.085, 0.096),  # Nose / Cheekbones
    (0, -0.001, 1.704, 0.089, 0.103),  # Eyes / Brow
    (0,  0.004, 1.752, 0.087, 0.101),  # Forehead
    (0,  0.009, 1.792, 0.074, 0.087),  # Upper cranium
    (0,  0.011, 1.819, 0.042, 0.050),  # Crown
]


def head_uv(co, face):
    v = max(0.04, min(0.96, (co.z - 1.570) / 0.255))
    center_y = sum(vert.co.y for vert in face.verts) / len(face.verts)
    if center_y < -0.008:
        # Front face atlas (left half: U 0.03..0.47)
        x_norm = max(0.0, min(1.0, 0.5 + co.x / 0.19))
        u = 0.03 + x_norm * 0.44
    else:
        # Back & sides of skull + ears atlas (right half: U 0.53..0.97)
        x_norm = max(0.0, min(1.0, 0.5 - co.x / 0.20))
        u = 0.53 + x_norm * 0.44
    return (u, v)


bm_head = build_loft_bm(head_rings, segs=32, shape_fn=head_shape)
for sx in (1.0, -1.0):
    res = bmesh.ops.create_uvsphere(bm_head, u_segments=12, v_segments=8, radius=1.0)
    for v in res['verts']:
        # Sculpted athletic ear angled slightly back
        ex = v.co.x * 0.012
        ey = v.co.y * 0.022
        ez = v.co.z * 0.033
        v.co.x = ex + sx * 0.087 + (0.004 * sx if v.co.y > 0 else 0.0)
        v.co.y = ey + 0.008
        v.co.z = ez + 1.682

finalize_skinned_mesh(
    'Head_Face',
    bm_head,
    [MAT_FACE],
    lambda _co: {'Head': 1.0},
    subsurf=1,
    uv_fn=head_uv,
)

# =============================================================================
# 6. SCULPTED STRAND-TEXTURED HAIRSTYLES (Real 3D Lock Ridges + Clean Hair UVs!)
# =============================================================================
def hair_uv(co, _face):
    ang = math.atan2(co.y, co.x)
    u = (ang / (math.pi * 2.0)) % 1.0
    v = max(0.0, min(1.0, (co.z - 1.54) / 0.32))
    return (u, v)


def make_hair_strand_shape(freq=14.0, amp=0.0045, wave=8.0, spike_front=0.0):
    def hshape(vx, vy, vz, ang, rx, ry, cx, cy):
        ridge = (math.sin(ang * freq + vz * wave) * 0.6 + math.cos(ang * (freq * 0.5) - vz * wave * 0.7) * 0.4)
        # Keep lower hairline smoothly tucked, emphasize sculpted strands on crown & flow
        crown_w = smooth_step(1.68, 1.75, vz)
        dr = amp * ridge * (0.45 + 0.55 * crown_w)
        vx += math.cos(ang) * dr
        vy += math.sin(ang) * dr
        if spike_front > 0.0 and vy < -0.02 and vz > 1.76:
            sp = max(0.0, math.sin(ang * 9.0)) * smooth_step(1.76, 1.83, vz)
            vz += spike_front * sp
            vy -= spike_front * 0.45 * sp
        return vx, vy, vz
    return hshape


# 1) Hair_Short (Clean modern fade crop with textured top!)
bm_hs = build_loft_bm([
    (0, 0.015, 1.716, 0.089, 0.096),
    (0, 0.009, 1.754, 0.094, 0.106),
    (0, 0.007, 1.795, 0.086, 0.099),
    (0, 0.009, 1.828, 0.053, 0.063),
], segs=24, shape_fn=make_hair_strand_shape(freq=16.0, amp=0.0032, wave=10.0))
finalize_skinned_mesh('Hair_Short', bm_hs, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1, uv_fn=hair_uv)

# 2) Hair_Wavy (Layered Messi / Maldini / Modric athletic locks!)
bm_hw = build_loft_bm([
    (0, 0.024, 1.688, 0.096, 0.101),
    (0, 0.012, 1.740, 0.101, 0.113),
    (0, 0.003, 1.790, 0.094, 0.107),
    (0, 0.007, 1.834, 0.061, 0.071),
], segs=24, shape_fn=make_hair_strand_shape(freq=12.0, amp=0.0060, wave=14.0))
finalize_skinned_mesh('Hair_Wavy', bm_hw, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1, uv_fn=hair_uv)

# 3) Hair_Spiky (Sculpted CR7 / Neymar textured quiff!)
bm_hsp = build_loft_bm([
    (0,  0.016, 1.718, 0.089, 0.098),
    (0,  0.006, 1.762, 0.095, 0.109),
    (0, -0.009, 1.808, 0.079, 0.099),
    (0, -0.022, 1.844, 0.047, 0.069),
], segs=24, shape_fn=make_hair_strand_shape(freq=14.0, amp=0.0055, wave=9.0, spike_front=0.016))
finalize_skinned_mesh('Hair_Spiky', bm_hsp, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1, uv_fn=hair_uv)

# 4) Hair_Long (Flowing Ronaldinho / Puyol / Pirlo / Haaland layered strands!)
bm_hl = build_loft_bm([
    (0, 0.090, 1.552, 0.088, 0.052),
    (0, 0.078, 1.630, 0.098, 0.064),
    (0, 0.052, 1.710, 0.101, 0.085),
    (0, 0.016, 1.764, 0.101, 0.111),
    (0, 0.008, 1.806, 0.093, 0.105),
    (0, 0.010, 1.834, 0.057, 0.067),
], segs=24, shape_fn=make_hair_strand_shape(freq=13.0, amp=0.0075, wave=18.0))
finalize_skinned_mesh('Hair_Long', bm_hl, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1, uv_fn=hair_uv)

# 5) Hair_Afro (Sculpted Marcelo / Salah organic curls!)
bm_ha = bmesh.new()
for (ox, oy, oz, rx, ry, rz) in [
    (0.0,    0.014, 1.768, 0.122, 0.122, 0.106),
    (0.058,  0.010, 1.762, 0.078, 0.078, 0.075),
    (-0.058, 0.010, 1.762, 0.078, 0.078, 0.075),
    (0.0,    0.050, 1.745, 0.086, 0.082, 0.079),
    (0.036,  0.045, 1.792, 0.062, 0.062, 0.060),
    (-0.036, 0.045, 1.792, 0.062, 0.062, 0.060),
]:
    r = bmesh.ops.create_uvsphere(bm_ha, u_segments=14, v_segments=10, radius=1.0)
    for v in r['verts']:
        curl = 1.0 + 0.06 * math.sin(v.co.x * 16.0 + v.co.y * 14.0) * math.cos(v.co.z * 16.0)
        v.co.x = v.co.x * rx * curl + ox
        v.co.y = v.co.y * ry * curl + oy
        v.co.z = v.co.z * rz * curl + oz
finalize_skinned_mesh('Hair_Afro', bm_ha, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=0, uv_fn=hair_uv)

# Sculpted Athletic Beard (front jaw/chin arc only — ZERO neck-back bleed!)
bm_bd = build_loft_bm([
    (0, -0.025, 1.579, 0.040, 0.046),
    (0, -0.024, 1.612, 0.069, 0.067),
    (0, -0.022, 1.640, 0.073, 0.065),
], segs=20, shape_fn=make_hair_strand_shape(freq=18.0, amp=0.0022, wave=12.0))
finalize_skinned_mesh('FacialHair_Beard', bm_bd, [MAT_HAIR], lambda _co: {'Head': 1.0}, subsurf=1, uv_fn=hair_uv)

# =============================================================================
# 7. SAVE .BLEND & EXPORT OPTIMIZED SKINNED .GLB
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

print(f'SUCCESS: Exported high-detail SkinnedMesh {OUT_GLB} and {OUT_BLEND}')
