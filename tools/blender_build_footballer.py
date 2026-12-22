"""
Blender 4.3 Python Script: AAA Seamless Layered CC0 MakeHuman Pro Footballer (.glb & .blend)
- 100% CC0 Public Domain MakeHuman anatomical base mesh + official young masculine athletic morphs
- Smoothly re-posed into upright athletic neutral rest pose (NonIdentityRot: 0)
- TRUE 3D LAYERED GARMENTS over seamless real human anatomy (ZERO shoulder/hip tears!):
  * Head_Face: Real MakeHuman male head (brow, eyelids, 3D eyeballs, nose, lips, jaw, ears) + full neck
  * Torso_Body: Real 3D tailored athletic match jersey + 3D ribbed V-collar + 3D flared short sleeves
  * Arms: Seamless MakeHuman muscular biceps, forearms & REAL 5-fingered hands emerging from 3D sleeves!
  * Match_Shorts: Real 3D relaxed knee-length match shorts with flared hems & cloth folds!
  * Legs: Seamless MakeHuman kneecaps, muscular calves, shin-guards & ribbed socks emerging from 3D shorts!
  * Boots & GKGloves: Aerodynamic speed boots with molded cleat studs + padded GK gloves
  * Hairstyles (5) & Beard: Scalp-fitted & jaw-fitted DIRECTLY from MakeHuman skull & jaw topology!
- Raytraced 3D Ambient Occlusion baked to COLOR_0 + smooth studio 512x512 jersey cloth AO map (kit_ao.png)
- 18 real multi-keyframe Blender NLA Animation Clips embedded directly inside footballer.glb!

Run headless:
    blender --background --python tools/blender_build_footballer.py -- <output_glb> <output_blend>
"""

import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector, Euler
from mathutils.bvhtree import BVHTree

argv = sys.argv
extra = argv[argv.index('--') + 1:] if '--' in argv else []
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
OUT_GLB = extra[0] if len(extra) > 0 else os.path.join(ROOT, 'public', 'assets', 'models', 'footballer.glb')
OUT_BLEND = extra[1] if len(extra) > 1 else os.path.join(ROOT, 'tools', 'footballer.blend')
OUT_KIT_AO = os.path.join(ROOT, 'public', 'assets', 'textures', 'kit_ao.png')

MH_CANDIDATES = [
    os.environ.get('MH_CC0_DIR', ''),
    os.path.join(ROOT, 'tools', 'mh_cc0'),
    r'C:\Users\om prakash\.gemini\antigravity\brain\af4c37b3-b74d-470c-9c7d-c031042218d6\scratch\mh',
]
MH_DIR = next((d for d in MH_CANDIDATES if d and os.path.isfile(os.path.join(d, 'base.obj'))), None)
if not MH_DIR:
    raise FileNotFoundError(f'Could not locate CC0 MakeHuman base.obj in {MH_CANDIDATES}')

os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
os.makedirs(os.path.dirname(OUT_BLEND), exist_ok=True)
os.makedirs(os.path.dirname(OUT_KIT_AO), exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = 30


def clamp(v, lo=0.0, hi=1.0):
    return lo if v < lo else hi if v > hi else v


def smooth_step(edge0, edge1, x):
    t = clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def make_mat(name, color, roughness=0.58, metallic=0.02):
    m = bpy.data.materials.new(name=name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get('Principled BSDF')
    if bsdf:
        vc = nt.nodes.new('ShaderNodeVertexColor')
        vc.layer_name = 'Color'
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        mix.blend_type = 'MULTIPLY'
        mix.inputs['Factor'].default_value = 1.0
        mix.inputs[6].default_value = (*color, 1.0)
        nt.links.new(vc.outputs['Color'], mix.inputs[7])
        nt.links.new(mix.outputs[2], bsdf.inputs['Base Color'])
        bsdf.inputs['Roughness'].default_value = roughness
        bsdf.inputs['Metallic'].default_value = metallic
    return m


MAT_JERSEY = make_mat('Mat_Jersey', (0.12, 0.42, 0.95), roughness=0.68, metallic=0.02)
MAT_JERSEY_TORSO = make_mat('Mat_JerseyTorso', (0.12, 0.42, 0.95), roughness=0.65, metallic=0.02)
MAT_ARM_UV = make_mat('Mat_ArmUV', (0.86, 0.66, 0.49), roughness=0.54, metallic=0.02)
MAT_LEG_UV = make_mat('Mat_LegUV', (0.12, 0.42, 0.95), roughness=0.62, metallic=0.02)
MAT_TRIM = make_mat('Mat_Trim', (0.98, 0.98, 0.98), roughness=0.50, metallic=0.04)
MAT_SHORTS = make_mat('Mat_Shorts', (0.08, 0.14, 0.30), roughness=0.72, metallic=0.02)
MAT_SKIN = make_mat('Mat_Skin', (0.86, 0.66, 0.49), roughness=0.48, metallic=0.0)
MAT_FACE = make_mat('Mat_Face', (0.86, 0.66, 0.49), roughness=0.45, metallic=0.0)
MAT_EYES = make_mat('Mat_Eyes', (0.95, 0.96, 0.98), roughness=0.10, metallic=0.04)
MAT_HAIR = make_mat('Mat_Hair', (0.12, 0.09, 0.07), roughness=0.62, metallic=0.04)
MAT_BOOT_UV = make_mat('Mat_BootUV', (0.08, 0.09, 0.12), roughness=0.26, metallic=0.22)
MAT_BOOT_ACCENT = make_mat('Mat_BootAccent', (0.0, 0.94, 0.62), roughness=0.22, metallic=0.34)
MAT_GLOVE = make_mat('Mat_Glove', (0.96, 0.97, 0.99), roughness=0.40, metallic=0.02)


# =============================================================================
# 1. LOAD CC0 MAKEHUMAN BASE MESH + FULL MASCULINE YOUNG ATHLETIC MORPHS
# =============================================================================
raw_verts = []
groups_faces = {}
groups_verts = {}
cur_g = None

with open(os.path.join(MH_DIR, 'base.obj'), 'r', encoding='utf-8') as f:
    for line in f:
        if line.startswith('v '):
            sp = line.split()
            raw_verts.append([float(sp[1]), float(sp[2]), float(sp[3])])
        elif line.startswith('g '):
            cur_g = line.strip()[2:]
            groups_faces.setdefault(cur_g, [])
            groups_verts.setdefault(cur_g, set())
        elif line.startswith('f ') and cur_g:
            fvs = [int(tok.split('/')[0]) - 1 for tok in line.split()[1:]]
            groups_faces[cur_g].append(fvs)
            for vi in fvs:
                groups_verts[cur_g].add(vi)

# Apply official CC0 MakeHuman male gender + young muscular athletic morphs!
MORPHS = [
    ('caucasian-male-young.target', 0.42),
    ('african-male-young.target', 0.36),
    ('asian-male-young.target', 0.22),
    ('macrodetails_universal-male-young-maxmuscle-averageweight.target', 0.72),
    ('macrodetails_universal-male-young-maxmuscle-minweight.target', 0.28),
    ('head-square.target', 0.28),
    ('chin-prominent-incr.target', 0.25),
]
for tname, w in MORPHS:
    tpath = os.path.join(MH_DIR, tname)
    if os.path.isfile(tpath):
        with open(tpath, 'r', encoding='utf-8') as f:
            for line in f:
                if not line.strip() or line.startswith('#'):
                    continue
                sp = line.split()
                idx = int(sp[0])
                if 0 <= idx < len(raw_verts):
                    raw_verts[idx][0] += float(sp[1]) * w
                    raw_verts[idx][1] += float(sp[2]) * w
                    raw_verts[idx][2] += float(sp[3]) * w

body_vids = groups_verts['body']
miny = min(raw_verts[i][1] for i in body_vids)
maxy = max(raw_verts[i][1] for i in body_vids)
TARGET_HEIGHT = 1.82
mh_scale = TARGET_HEIGHT / (maxy - miny)


def mh_joint_raw(gname):
    vs = groups_verts.get(gname, set())
    if not vs:
        return [0.0, 0.0, 0.0]
    n = len(vs)
    return [
        sum(raw_verts[i][0] for i in vs) / n,
        sum(raw_verts[i][1] for i in vs) / n,
        sum(raw_verts[i][2] for i in vs) / n,
    ]


pelvis_raw = mh_joint_raw('joint-pelvis')
z_fwd_center = pelvis_raw[2]


def to_blender(v):
    """Map MakeHuman (X=left, Y=up, Z=fwd) -> Blender (X=left, Y=-fwd, Z=up, soles at Z=0)."""
    return Vector((
        v[0] * mh_scale,
        -(v[2] - z_fwd_center) * mh_scale,
        (v[1] - miny) * mh_scale,
    ))


J_MH = {
    'pelvis': to_blender(mh_joint_raw('joint-pelvis')),
    'spine': to_blender(mh_joint_raw('joint-spine-3')),
    'chest': to_blender(mh_joint_raw('joint-spine-1')),
    'neck': to_blender(mh_joint_raw('joint-neck')),
    'head': to_blender(mh_joint_raw('joint-head')),
    'head_top': to_blender(mh_joint_raw('joint-head-2')),
    'jaw': to_blender(mh_joint_raw('joint-jaw')),
    'eye_L': to_blender(mh_joint_raw('joint-l-eye')),
    'eye_R': to_blender(mh_joint_raw('joint-r-eye')),
    'sh_L': to_blender(mh_joint_raw('joint-l-shoulder')),
    'el_L': to_blender(mh_joint_raw('joint-l-elbow')),
    'ha_L': to_blender(mh_joint_raw('joint-l-hand')),
    'sh_R': to_blender(mh_joint_raw('joint-r-shoulder')),
    'el_R': to_blender(mh_joint_raw('joint-r-elbow')),
    'ha_R': to_blender(mh_joint_raw('joint-r-hand')),
    'hi_L': to_blender(mh_joint_raw('joint-l-upper-leg')),
    'kn_L': to_blender(mh_joint_raw('joint-l-knee')),
    'an_L': to_blender(mh_joint_raw('joint-l-ankle')),
    'hi_R': to_blender(mh_joint_raw('joint-r-upper-leg')),
    'kn_R': to_blender(mh_joint_raw('joint-r-knee')),
    'an_R': to_blender(mh_joint_raw('joint-r-ankle')),
}


def build_mh_object(name, group_names):
    used = sorted(set(vi for g in group_names for fv in groups_faces.get(g, []) for vi in fv))
    remap = {old: idx for idx, old in enumerate(used)}
    bverts = [to_blender(raw_verts[i]) for i in used]
    bfaces = []
    for g in group_names:
        for fv in groups_faces.get(g, []):
            bfaces.append([remap[i] for i in fv])
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(bverts, [], bfaces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    return obj


# =============================================================================
# 2. RE-POSE MAKEHUMAN A-POSE -> CLEAN UPRIGHT ATHLETIC NEUTRAL STANDING POSE!
# =============================================================================
# Build clean A-pose vertex index sets BEFORE re-posing so arms & legs NEVER steal hip/torso faces!
body_used_sorted = sorted(set(vi for fv in groups_faces.get('body', []) for vi in fv))
ARM_VIDS_APOSE = set()
for idx, raw_vi in enumerate(body_used_sorted):
    bp = to_blender(raw_verts[raw_vi])
    # In MakeHuman's wide A-pose, arms extend out laterally well clear of torso & hips!
    if bp.z > 0.96 and abs(bp.x) > J_MH['sh_L'].x + 0.045:
        ARM_VIDS_APOSE.add(idx)

mh_body_obj = build_mh_object('_MH_BodyRaw', ['body'])
mh_eyes_obj = build_mh_object('_MH_EyesRaw', ['helper-l-eye', 'helper-r-eye'])

tmp_arm_data = bpy.data.armatures.new('_TmpReposeRig')
tmp_arm = bpy.data.objects.new('_TmpReposeArmature', tmp_arm_data)
scene.collection.objects.link(tmp_arm)
bpy.context.view_layer.objects.active = tmp_arm
bpy.ops.object.mode_set(mode='EDIT')

TMP_BONES = [
    ('Root', None, J_MH['pelvis'], J_MH['pelvis'] + Vector((0, 0, 0.15))),
    ('HeadR', 'Root', J_MH['neck'], J_MH['head_top']),
    ('Sh_L', 'Root', J_MH['sh_L'], J_MH['el_L']),
    ('El_L', 'Sh_L', J_MH['el_L'], J_MH['ha_L']),
    ('Sh_R', 'Root', J_MH['sh_R'], J_MH['el_R']),
    ('El_R', 'Sh_R', J_MH['el_R'], J_MH['ha_R']),
    ('Hi_L', 'Root', J_MH['hi_L'], J_MH['kn_L']),
    ('Kn_L', 'Hi_L', J_MH['kn_L'], J_MH['an_L']),
    ('An_L', 'Kn_L', J_MH['an_L'], J_MH['an_L'] + Vector((0, -0.15, -0.04))),
    ('Hi_R', 'Root', J_MH['hi_R'], J_MH['kn_R']),
    ('Kn_R', 'Hi_R', J_MH['kn_R'], J_MH['an_R']),
    ('An_R', 'Kn_R', J_MH['an_R'], J_MH['an_R'] + Vector((0, -0.15, -0.04))),
]
teb = {}
for bname, parent, hpos, tpos in TMP_BONES:
    eb = tmp_arm_data.edit_bones.new(bname)
    eb.head = hpos
    eb.tail = tpos
    if parent:
        eb.parent = teb[parent]
        eb.use_connect = False
    teb[bname] = eb
bpy.ops.object.mode_set(mode='OBJECT')


def dist_point_seg(p, a, b):
    ab = b - a
    l2 = ab.length_squared
    if l2 < 1e-8:
        return (p - a).length, 0.0
    t = clamp((p - a).dot(ab) / l2, 0.0, 1.0)
    return (p - (a + ab * t)).length, t


def assign_repose_weights(obj, is_eyes=False):
    vgs = {b[0]: obj.vertex_groups.new(name=b[0]) for b in TMP_BONES}
    if is_eyes:
        for v in obj.data.vertices:
            vgs['HeadR'].add([v.index], 1.0, 'REPLACE')
        return
    sh_lx = J_MH['sh_L'].x
    el_L, sh_L, ha_L = J_MH['el_L'], J_MH['sh_L'], J_MH['ha_L']
    el_R, sh_R, ha_R = J_MH['el_R'], J_MH['sh_R'], J_MH['ha_R']
    hi_L, kn_L, an_L = J_MH['hi_L'], J_MH['kn_L'], J_MH['an_L']
    hi_R, kn_R, an_R = J_MH['hi_R'], J_MH['kn_R'], J_MH['an_R']

    for v in obj.data.vertices:
        p = v.co
        w = {}
        if p.z > J_MH['neck'].z - 0.02:
            w_h = smooth_step(J_MH['neck'].z - 0.02, J_MH['neck'].z + 0.04, p.z)
            w['HeadR'] = w_h
            w['Root'] = 1.0 - w_h
        elif p.z > 0.96 and abs(p.x) > sh_lx - 0.03:
            side = 'L' if p.x >= 0 else 'R'
            sh, el, ha = (sh_L, el_L, ha_L) if side == 'L' else (sh_R, el_R, ha_R)
            d_u, _ = dist_point_seg(p, sh, el)
            d_f, _ = dist_point_seg(p, el, ha + (ha - el) * 0.90)
            arm_mask = smooth_step(sh_lx - 0.02, sh_lx + 0.055, abs(p.x))
            if p.z < 1.30 and abs(p.x) < sh_lx + 0.05:
                arm_mask *= smooth_step(1.22, 1.36, p.z)
            if arm_mask > 0.01 and min(d_u, d_f) < 0.14:
                el_proj = (p - sh).dot((el - sh).normalized()) / max(0.01, (el - sh).length)
                if d_f < d_u + 0.015 and el_proj > 0.78:
                    w_el = smooth_step(0.84, 1.08, el_proj)
                    w[f'El_{side}'] = arm_mask * w_el
                    w[f'Sh_{side}'] = arm_mask * (1.0 - w_el)
                else:
                    w[f'Sh_{side}'] = arm_mask
                if 1.0 - arm_mask > 0.01:
                    w['Root'] = 1.0 - arm_mask
            else:
                w['Root'] = 1.0
        elif p.z < 0.94:
            side = 'L' if p.x >= 0 else 'R'
            if p.z > 0.84:
                w_leg = 1.0 - smooth_step(0.84, 0.94, p.z)
                w[f'Hi_{side}'] = w_leg
                w['Root'] = 1.0 - w_leg
            elif p.z > 0.54:
                w[f'Hi_{side}'] = 1.0
            elif p.z > 0.44:
                w_kn = 1.0 - smooth_step(0.44, 0.54, p.z)
                w[f'Hi_{side}'] = 1.0 - w_kn
                w[f'Kn_{side}'] = w_kn
            elif p.z > 0.12:
                w[f'Kn_{side}'] = 1.0
            else:
                w_an = 1.0 - smooth_step(0.06, 0.12, p.z)
                w[f'Kn_{side}'] = 1.0 - w_an
                w[f'An_{side}'] = w_an
        else:
            w['Root'] = 1.0

        tot = sum(w.values()) or 1.0
        for bn, bv in w.items():
            if bv / tot > 0.001:
                vgs[bn].add([v.index], bv / tot, 'REPLACE')


assign_repose_weights(mh_body_obj, False)
assign_repose_weights(mh_eyes_obj, True)

bpy.context.view_layer.objects.active = tmp_arm
bpy.ops.object.mode_set(mode='POSE')


def align_pose_bone_to_world_dir(pbone, desired_world_dir):
    cur_mat = (tmp_arm.matrix_world @ pbone.matrix).to_3x3()
    cur_dir = cur_mat @ Vector((0, 1, 0))
    q_world = cur_dir.rotation_difference(desired_world_dir.normalized())
    inv_m = cur_mat.inverted()
    q_local = (inv_m @ q_world.to_matrix() @ cur_mat).to_quaternion()
    pbone.rotation_mode = 'QUATERNION'
    pbone.rotation_quaternion = q_local @ pbone.rotation_quaternion
    bpy.context.view_layer.update()


# Confident level athletic gaze (-11 deg lifts chin so eyes look straight forward!)
pb_head = tmp_arm.pose.bones['HeadR']
pb_head.rotation_mode = 'XYZ'
pb_head.rotation_euler = Euler((math.radians(-11.5), 0.0, 0.0), 'XYZ')
bpy.context.view_layer.update()

# Natural relaxed athletic arms hanging cleanly at sides (natural athletic pro stance!)
align_pose_bone_to_world_dir(tmp_arm.pose.bones['Sh_L'], Vector((0.15, 0.01, -0.988)))
align_pose_bone_to_world_dir(tmp_arm.pose.bones['El_L'], Vector((0.06, -0.06, -0.996)))
align_pose_bone_to_world_dir(tmp_arm.pose.bones['Sh_R'], Vector((-0.15, 0.01, -0.988)))
align_pose_bone_to_world_dir(tmp_arm.pose.bones['El_R'], Vector((-0.06, -0.06, -0.996)))

# Natural vertical athletic stance (ankles at X = +-0.105!)
align_pose_bone_to_world_dir(tmp_arm.pose.bones['Hi_L'], Vector((-0.015, -0.015, -1.0)))
align_pose_bone_to_world_dir(tmp_arm.pose.bones['Kn_L'], Vector((0.0, 0.015, -1.0)))
align_pose_bone_to_world_dir(tmp_arm.pose.bones['An_L'], Vector((0.0, -0.98, -0.18)))

align_pose_bone_to_world_dir(tmp_arm.pose.bones['Hi_R'], Vector((0.015, -0.015, -1.0)))
align_pose_bone_to_world_dir(tmp_arm.pose.bones['Kn_R'], Vector((0.0, 0.015, -1.0)))
align_pose_bone_to_world_dir(tmp_arm.pose.bones['An_R'], Vector((0.0, -0.98, -0.18)))

bpy.context.view_layer.update()
J_POSED = {
    'pelvis': (tmp_arm.matrix_world @ tmp_arm.pose.bones['Root'].head).copy(),
    'sh_L': (tmp_arm.matrix_world @ tmp_arm.pose.bones['Sh_L'].head).copy(),
    'el_L': (tmp_arm.matrix_world @ tmp_arm.pose.bones['El_L'].head).copy(),
    'ha_L': (tmp_arm.matrix_world @ tmp_arm.pose.bones['El_L'].tail).copy(),
    'sh_R': (tmp_arm.matrix_world @ tmp_arm.pose.bones['Sh_R'].head).copy(),
    'el_R': (tmp_arm.matrix_world @ tmp_arm.pose.bones['El_R'].head).copy(),
    'ha_R': (tmp_arm.matrix_world @ tmp_arm.pose.bones['El_R'].tail).copy(),
    'hi_L': (tmp_arm.matrix_world @ tmp_arm.pose.bones['Hi_L'].head).copy(),
    'kn_L': (tmp_arm.matrix_world @ tmp_arm.pose.bones['Kn_L'].head).copy(),
    'an_L': (tmp_arm.matrix_world @ tmp_arm.pose.bones['An_L'].head).copy(),
    'hi_R': (tmp_arm.matrix_world @ tmp_arm.pose.bones['Hi_R'].head).copy(),
    'kn_R': (tmp_arm.matrix_world @ tmp_arm.pose.bones['Kn_R'].head).copy(),
    'an_R': (tmp_arm.matrix_world @ tmp_arm.pose.bones['An_R'].head).copy(),
}
bpy.ops.object.mode_set(mode='OBJECT')

# Bake both re-posed MakeHuman body & eyes via evaluated depsgraph!
for o in (mh_body_obj, mh_eyes_obj):
    m = o.modifiers.new('TmpArm', 'ARMATURE')
    m.object = tmp_arm
depsgraph = bpy.context.evaluated_depsgraph_get()
baked_body = bpy.data.meshes.new_from_object(mh_body_obj.evaluated_get(depsgraph))
baked_eyes = bpy.data.meshes.new_from_object(mh_eyes_obj.evaluated_get(depsgraph))

bpy.data.objects.remove(tmp_arm, do_unlink=True)
bpy.data.armatures.remove(tmp_arm_data)
bpy.data.objects.remove(mh_body_obj, do_unlink=True)
bpy.data.objects.remove(mh_eyes_obj, do_unlink=True)

# Ground-align soles cleanly
min_z_baked = min(v.co.z for v in baked_body.vertices)
z_shift = 0.008 - min_z_baked
for v in baked_body.vertices:
    v.co.z += z_shift
for v in baked_eyes.vertices:
    v.co.z += z_shift
for k in J_POSED:
    J_POSED[k].z += z_shift
for k in ('spine', 'chest', 'neck', 'head', 'head_top', 'jaw', 'eye_L', 'eye_R'):
    J_MH[k].z += z_shift

# Measure exact posed eye centers from baked_eyes!
eyes_l_vs = [v.co for v in baked_eyes.vertices if v.co.x > 0]
eyes_r_vs = [v.co for v in baked_eyes.vertices if v.co.x < 0]
EYE_L_C = sum(eyes_l_vs, Vector()) / max(1, len(eyes_l_vs))
EYE_R_C = sum(eyes_r_vs, Vector()) / max(1, len(eyes_r_vs))


# =============================================================================
# 3. CREATE FINAL 17-BONE IDENTITY-REST ARMATURE (NonIdentityRot: 0!)
# =============================================================================
arm_data = bpy.data.armatures.new('FootballerRig')
arm_obj = bpy.data.objects.new('FootballerArmature', arm_data)
scene.collection.objects.link(arm_obj)
bpy.context.view_layer.objects.active = arm_obj
bpy.ops.object.mode_set(mode='EDIT')

BONE_SPECS = [
    ('Pelvis',     None,         (0.0,               0.0,               J_POSED['pelvis'].z)),
    ('Spine',      'Pelvis',     (0.0,               0.0,               J_MH['spine'].z)),
    ('Chest',      'Spine',      (0.0,               0.0,               J_MH['chest'].z)),
    ('Neck',       'Chest',      (0.0,               0.0,               J_MH['neck'].z)),
    ('Head',       'Neck',       (0.0,               J_MH['head'].y,    J_MH['neck'].z + 0.055)),

    ('Shoulder_L', 'Chest',      (J_POSED['sh_L'].x, J_POSED['sh_L'].y, J_POSED['sh_L'].z)),
    ('Elbow_L',    'Shoulder_L', (J_POSED['el_L'].x, J_POSED['el_L'].y, J_POSED['el_L'].z)),
    ('Hand_L',     'Elbow_L',    (J_POSED['ha_L'].x, J_POSED['ha_L'].y, J_POSED['ha_L'].z)),

    ('Shoulder_R', 'Chest',      (J_POSED['sh_R'].x, J_POSED['sh_R'].y, J_POSED['sh_R'].z)),
    ('Elbow_R',    'Shoulder_R', (J_POSED['el_R'].x, J_POSED['el_R'].y, J_POSED['el_R'].z)),
    ('Hand_R',     'Elbow_R',    (J_POSED['ha_R'].x, J_POSED['ha_R'].y, J_POSED['ha_R'].z)),

    ('Hip_L',      'Pelvis',     (J_POSED['hi_L'].x, J_POSED['hi_L'].y, J_POSED['hi_L'].z)),
    ('Knee_L',     'Hip_L',      (J_POSED['kn_L'].x, J_POSED['kn_L'].y, J_POSED['kn_L'].z)),
    ('Ankle_L',    'Knee_L',     (J_POSED['an_L'].x, J_POSED['an_L'].y, J_POSED['an_L'].z)),

    ('Hip_R',      'Pelvis',     (J_POSED['hi_R'].x, J_POSED['hi_R'].y, J_POSED['hi_R'].z)),
    ('Knee_R',     'Hip_R',      (J_POSED['kn_R'].x, J_POSED['kn_R'].y, J_POSED['kn_R'].z)),
    ('Ankle_R',    'Knee_R',     (J_POSED['an_R'].x, J_POSED['an_R'].y, J_POSED['an_R'].z)),
]

BONE_POS = {}
ebones = {}
for name, parent_name, head_pos in BONE_SPECS:
    eb = arm_data.edit_bones.new(name)
    eb.head = Vector(head_pos)
    eb.tail = Vector((head_pos[0], head_pos[1], head_pos[2] + 0.12))
    eb.roll = 0.0
    if parent_name:
        eb.parent = ebones[parent_name]
        eb.use_connect = False
    ebones[name] = eb
    BONE_POS[name] = Vector(head_pos)

bpy.ops.object.mode_set(mode='OBJECT')

NECK_Z = BONE_POS['Neck'].z
PELVIS_Z = BONE_POS['Pelvis'].z
KNEE_Z = BONE_POS['Knee_L'].z
ANKLE_Z = BONE_POS['Ankle_L'].z
SLEEVE_HEM_Z = BONE_POS['Elbow_L'].z + 0.088   # Crisp mid-bicep short jersey sleeve hem (~1.32m)
SHORTS_HEM_Z = KNEE_Z + 0.075                  # Authentic knee-length match shorts hem (~0.58m, just above kneecap!)
SOCK_TOP_Z = KNEE_Z - 0.070                    # High pro ribbed football sock top (~0.43m)


# =============================================================================
# 4. EXTRACT CLEAN SEAMLESS ANATOMICAL MAKEHUMAN PARTS (ZERO SHOULDER/HIP RIPS!)
#    Each exposed skin limb overlaps smoothly INSIDE the 3D garment cuffs!
# =============================================================================
bm_mh = bmesh.new()
bm_mh.from_mesh(baked_body)
bm_mh.verts.ensure_lookup_table()
bm_mh.faces.ensure_lookup_table()
bmesh.ops.recalc_face_normals(bm_mh, faces=bm_mh.faces)


def extract_filtered_mh(name, face_pred, decimate_ratio=0.35):
    bm_z = bmesh.new()
    vmap = {}
    for f in bm_mh.faces:
        if not face_pred(f):
            continue
        new_vs = []
        for v in f.verts:
            if v.index not in vmap:
                vmap[v.index] = bm_z.verts.new(v.co.copy())
            new_vs.append(vmap[v.index])
        try:
            bm_z.faces.new(new_vs)
        except ValueError:
            pass
    bmesh.ops.recalc_face_normals(bm_z, faces=bm_z.faces)
    mesh = bpy.data.meshes.new(name)
    bm_z.to_mesh(mesh)
    bm_z.free()
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    if decimate_ratio < 0.99:
        dec = obj.modifiers.new('Decimate', 'DECIMATE')
        dec.decimate_type = 'COLLAPSE'
        dec.ratio = decimate_ratio
        dec.use_collapse_triangulate = False
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier='Decimate')
    return obj


# 4A. Head_Face + Strong Athletic Cylindrical Neck extending cleanly inside 3D collar (ZERO rear pinch!)
obj_head = extract_filtered_mh(
    'Head_Face',
    lambda f: (f.calc_center_median().z >= 1.585) or (f.calc_center_median().z >= 1.492 and math.hypot(f.calc_center_median().x, f.calc_center_median().y - J_MH['neck'].y) < 0.070),
    decimate_ratio=0.22,
)

# 4B. Arms: 100% PURE MakeHuman biceps, forearms & 5-fingered hands (tagged in A-pose -> ZERO hip slivers!)
def is_arm_face(f):
    c = f.calc_center_median()
    if c.z > 1.370 or c.z < 0.65:
        return False
    return all(v.index in ARM_VIDS_APOSE for v in f.verts)


obj_arms = extract_filtered_mh('Arms', is_arm_face, decimate_ratio=0.17)

# 4C. Legs: ONLY real MakeHuman lower thighs, kneecaps, muscular calves & ribbed socks!
#     Starts cleanly at z = 0.695 INSIDE the 3D knee-length match shorts -> ZERO hip/crotch tears!
obj_legs = extract_filtered_mh(
    'Legs',
    lambda f: 0.060 <= f.calc_center_median().z <= 0.695,
    decimate_ratio=0.34,
)


# Measure real MakeHuman torso/pelvis/arm/leg cross-sections BEFORE freeing bm_mh so 3D clothes fit like a pro tailor!
def measure_band(z_lo, z_hi, x_filter=None):
    pts = [v.co for v in bm_mh.verts if z_lo <= v.co.z <= z_hi and (x_filter is None or x_filter(v.co))]
    if not pts:
        return (0.0, 0.0, 0.18, 0.12)
    xs = [p.x for p in pts]
    ys = [p.y for p in pts]
    cx = (min(xs) + max(xs)) * 0.5
    cy = (min(ys) + max(ys)) * 0.5
    rx = max(0.04, (max(xs) - min(xs)) * 0.5)
    ry = max(0.04, (max(ys) - min(ys)) * 0.5)
    return (cx, cy, rx, ry)


# Keep the HIGH-RES PRE-DECIMATED quad head copy for razor-smooth barber hairlines (ZERO jagged zig-zag bangs!)
head_raw_bm = bmesh.new()
vmap_hr = {}
for f in bm_mh.faces:
    if f.calc_center_median().z >= 1.545:
        nvs = []
        for v in f.verts:
            if v.index not in vmap_hr:
                vmap_hr[v.index] = head_raw_bm.verts.new(v.co.copy())
            nvs.append(vmap_hr[v.index])
        try:
            head_raw_bm.faces.new(nvs)
        except ValueError:
            pass
head_raw_bm.verts.index_update()
head_raw_bm.faces.index_update()
head_raw_bm.verts.ensure_lookup_table()
head_raw_bm.faces.ensure_lookup_table()

# Measure exact MakeHuman ribcage/waist/hip/neck dimensions (excluding outer deltoids!)
torso_chest = measure_band(1.28, 1.38, lambda p: abs(p.x) < 0.185)
torso_ribs = measure_band(1.18, 1.28, lambda p: abs(p.x) < 0.185)
torso_waist = measure_band(1.04, 1.14, lambda p: abs(p.x) < 0.185)
pelvis_hip = measure_band(0.90, 0.99, lambda p: abs(p.x) < 0.21)
neck_base = measure_band(1.50, 1.55, lambda p: abs(p.x) < 0.09)
thigh_mid = measure_band(0.60, 0.72, lambda p: p.x > 0.01)

print(f'Measured MakeHuman Male Build: chest rx={torso_chest[2]:.3f} ry={torso_chest[3]:.3f}, waist rx={torso_waist[2]:.3f}, hip rx={pelvis_hip[2]:.3f}, thigh rx={thigh_mid[2]:.3f}')

bm_mh.free()
bpy.data.meshes.remove(baked_body)


# =============================================================================
# 5. UV-MAP HEAD + MERGE REAL 3D EYEBALLS, ARMS (SKIN+WRIST TAPE) & LEGS (KNEE+SOCKS)
# =============================================================================
def finalize_head_and_eyes(head_obj, eyes_mesh):
    bm = bmesh.new()
    bm.from_mesh(head_obj.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    uv_layer = bm.loops.layers.uv.verify()

    h_top = max(v.co.z for v in bm.verts)
    eye_z = EYE_L_C.z
    head_y_mid = (min(v.co.y for v in bm.verts if v.co.z > 1.62) + max(v.co.y for v in bm.verts if v.co.z > 1.62)) * 0.5
    v_scale = (0.95 - 0.521) / max(0.05, (h_top + 0.008) - eye_z)
    u_x_scale = 0.0742 / max(0.015, abs(EYE_L_C.x))

    for f in bm.faces:
        c = f.calc_center_median()
        # Upper neck below jawline uses Mat_Skin (slot 2) so neck never shows beard/hairline!
        if c.z < 1.545:
            f.material_index = 2
            for loop in f.loops:
                loop[uv_layer].uv = (0.25, 0.15)
            continue
        f.material_index = 0
        is_front = c.y < head_y_mid + 0.008
        for loop in f.loops:
            co = loop.vert.co
            vv = clamp(0.521 + (co.z - eye_z) * v_scale, 0.03, 0.97)
            if is_front:
                uu = clamp(0.25 + co.x * u_x_scale, 0.02, 0.48)
            else:
                uu = clamp(0.75 - co.x * (u_x_scale * 0.92), 0.52, 0.98)
            loop[uv_layer].uv = (uu, vv)

    # Merge REAL 3D MakeHuman eyeballs (material_index = 1 -> Mat_Eyes)
    bm_e = bmesh.new()
    bm_e.from_mesh(eyes_mesh)
    bmesh.ops.recalc_face_normals(bm_e, faces=bm_e.faces)
    e_uv = bm_e.loops.layers.uv.verify()
    for f in bm_e.faces:
        f.material_index = 1
        c = f.calc_center_median()
        ec = EYE_L_C if c.x >= 0 else EYE_R_C
        for loop in f.loops:
            co = loop.vert.co
            du = clamp((co.x - ec.x) / 0.013, -1.0, 1.0)
            dv = clamp((co.z - ec.z) / 0.013, -1.0, 1.0)
            loop[e_uv].uv = (0.5 + du * 0.45, 0.5 + dv * 0.45)

    me_e = bpy.data.meshes.new('_tmp_eyes')
    bm_e.to_mesh(me_e)
    bm_e.free()
    bm.from_mesh(me_e)
    bpy.data.meshes.remove(me_e)
    bpy.data.meshes.remove(eyes_mesh)

    head_obj.data.materials.clear()
    for m in (MAT_FACE, MAT_EYES, MAT_SKIN):
        head_obj.data.materials.append(m)
    bm.to_mesh(head_obj.data)
    bm.free()


def finalize_arms_uv(arms_obj):
    """Map exposed MakeHuman arms + 5-fingered hands cleanly to skin + white wrist tape zone of Mat_ArmUV!"""
    bm = bmesh.new()
    bm.from_mesh(arms_obj.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    uv_layer = bm.loops.layers.uv.verify()
    z_min_a = min(v.co.z for v in bm.verts)
    z_max_a = max(v.co.z for v in bm.verts)
    WRIST_Z = BONE_POS['Hand_L'].z + 0.032

    def arm_axis(side, z):
        sh, el, ha = BONE_POS[f'Shoulder_{side}'], BONE_POS[f'Elbow_{side}'], BONE_POS[f'Hand_{side}']
        if z >= el.z:
            return el.lerp(sh, clamp((z - el.z) / max(0.01, sh.z - el.z)))
        return ha.lerp(el, clamp((z - ha.z) / max(0.01, el.z - ha.z)))

    for f in bm.faces:
        c = f.calc_center_median()
        sx = 1.0 if c.x >= 0 else -1.0
        side = 'L' if sx > 0 else 'R'
        f.material_index = 0
        for loop in f.loops:
            co = loop.vert.co
            ax_pt = arm_axis(side, co.z)
            dx = (co.x - ax_pt.x) * sx
            dy = co.y - ax_pt.y
            uu = (math.atan2(dy, -dx) / (math.pi * 2.0)) % 1.0
            # Map strictly into skin + wrist tape region of Mat_ArmUV (v_bl = 0.01..0.665 -> below sleeve cuff y=82!)
            if co.z >= WRIST_Z:
                t = clamp((co.z - WRIST_Z) / max(0.01, SLEEVE_HEM_Z - WRIST_Z))
                vv = 0.21 + t * 0.455
            else:
                t = clamp((co.z - z_min_a) / max(0.01, WRIST_Z - z_min_a))
                vv = 0.01 + t * 0.20
            loop[uv_layer].uv = (uu, vv)

    arms_obj.data.materials.clear()
    arms_obj.data.materials.append(MAT_ARM_UV)
    bm.to_mesh(arms_obj.data)
    bm.free()


def finalize_legs_uv(legs_obj):
    """Add subtle shin-guard & ribbed sock volume to lower MakeHuman legs + crisp knee/sock UVs!"""
    bm = bmesh.new()
    bm.from_mesh(legs_obj.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    z_min_l = min(v.co.z for v in bm.verts)

    def leg_axis(side, z):
        hi, kn, an = BONE_POS[f'Hip_{side}'], BONE_POS[f'Knee_{side}'], BONE_POS[f'Ankle_{side}']
        if z >= kn.z:
            return kn.lerp(hi, clamp((z - kn.z) / max(0.01, hi.z - kn.z)))
        return an.lerp(kn, clamp((z - an.z) / max(0.01, kn.z - an.z)))

    for v in bm.verts:
        side = 'L' if v.co.x >= 0 else 'R'
        ax_pt = leg_axis(side, v.co.z)
        rv = Vector((v.co.x - ax_pt.x, v.co.y - ax_pt.y, 0.0))
        if rv.length > 0.005 and v.co.z <= SOCK_TOP_Z:
            rd = rv.normalized()
            sock_step = 1.0 - smooth_step(SOCK_TOP_Z - 0.015, SOCK_TOP_Z, v.co.z)
            shin = 0.0055 * max(0.0, -rd.y) * smooth_step(0.16, 0.25, v.co.z) * (1.0 - smooth_step(0.35, 0.42, v.co.z))
            exp = (0.0042 + shin) * sock_step
            v.co.x += rd.x * exp
            v.co.y += rd.y * exp

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    uv_layer = bm.loops.layers.uv.verify()

    for f in bm.faces:
        c = f.calc_center_median()
        sx = 1.0 if c.x >= 0 else -1.0
        side = 'L' if sx > 0 else 'R'
        f.material_index = 0
        for loop in f.loops:
            co = loop.vert.co
            ax_pt = leg_axis(side, co.z)
            dx = (co.x - ax_pt.x) * sx
            dy = co.y - ax_pt.y
            uu = (math.atan2(-dy, -dx) / (math.pi * 2.0)) % 1.0
            # Map strictly into knee skin (v_bl = 0.383..0.555) + ribbed socks & white ankle tape (v_bl = 0.01..0.383)
            if co.z >= SOCK_TOP_Z:
                t = clamp((co.z - SOCK_TOP_Z) / max(0.01, SHORTS_HEM_Z - SOCK_TOP_Z))
                vv = 0.383 + t * 0.172
            else:
                t = clamp((co.z - z_min_l) / max(0.01, SOCK_TOP_Z - z_min_l))
                vv = 0.01 + t * 0.373
            loop[uv_layer].uv = (uu, vv)

    legs_obj.data.materials.clear()
    legs_obj.data.materials.append(MAT_LEG_UV)
    bm.to_mesh(legs_obj.data)
    bm.free()


finalize_head_and_eyes(obj_head, baked_eyes)
finalize_arms_uv(obj_arms)
finalize_legs_uv(obj_legs)


# =============================================================================
# 6. BUILD TRUE 3D LAYERED PRO MATCH UNIFORM (DRAPED OVER MAKEHUMAN MALE BUILD!)
#    A) Torso_Body   : Draped Athletic Jersey + Ribbed V-Collar + 3D Flared Short Sleeves
#    B) Match_Shorts : Relaxed Knee-Length Athletic Match Shorts with Open Hem Lips
#    C) Boots        : Aerodynamic Speed Boots + 6 Molded Cleat Studs
#    D) GKGloves     : Padded Goalkeeper Gloves
# =============================================================================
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
                vx, vy, vz = shape_fn(vx, vy, vz, ang, rx, ry, cx, cy)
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


def create_obj_from_bm(name, bm, materials, uv_fn=None):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    uv_layer = bm.loops.layers.uv.verify()
    if uv_fn:
        for f in bm.faces:
            for loop in f.loops:
                loop[uv_layer].uv = uv_fn(loop.vert.co, f)
    mesh = bpy.data.meshes.new(name)
    for m in materials:
        mesh.materials.append(m)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    return obj


# 6A. TRUE 3D ATHLETIC MATCH JERSEY + V-COLLAR + 3D FLARED SHORT SLEEVES ('Torso_Body')
# Authentic tailored pro football jersey silhouette (clean athletic V-taper, NOT exaggerated!)
ch_rx = 0.202
ch_ry = max(0.130, torso_chest[3] + 0.015)
ch_cy = torso_chest[1]
ws_rx = 0.172
ws_ry = max(0.118, torso_waist[3] + 0.014)
ws_cy = torso_waist[1]
hp_rx = 0.184
hp_ry = max(0.125, pelvis_hip[3] + 0.014)
hp_cy = pelvis_hip[1]
nk_rx = max(0.064, neck_base[2] + 0.008)
nk_ry = max(0.064, neck_base[3] + 0.008)
nk_cy = neck_base[1]


def jersey_shape(vx, vy, vz, ang, rx, ry, cx, cy):
    if 1.18 <= vz <= 1.45:
        ct = 1.0 - abs(vz - 1.34) / 0.16
        if ct > 0:
            if vy < cy:
                pec = math.exp(-((abs(vx) - 0.088) / 0.068) ** 2)
                vy -= 0.013 * ct * pec
            else:
                groove = math.exp(-(vx / 0.042) ** 2)
                vy -= 0.009 * ct * groove
                scap = math.exp(-((abs(vx) - 0.092) / 0.055) ** 2)
                vy += 0.008 * ct * scap
    if 0.96 <= vz <= 1.24:
        fa = 0.0038 * (1.0 - abs(vz - 1.08) / 0.16)
        fold = math.sin(ang * 7.0 + vz * 6.0) * max(0.0, fa)
        vx += math.cos(ang) * fold
        vy += math.sin(ang) * fold
    if 1.475 <= vz <= 1.535 and vy < cy:
        v_dip = math.exp(-(vx / 0.046) ** 2)
        vz -= 0.020 * v_dip
    return vx, vy, vz


jersey_rings = [
    (0, hp_cy, 0.955, hp_rx * 0.93, hp_ry * 0.93),  # Tucked hem inner return
    (0, hp_cy, 0.975, hp_rx * 1.02, hp_ry * 1.02),  # Relaxed jersey bottom hem
    (0, ws_cy, 1.050, ws_rx * 1.02, ws_ry * 1.01),  # Lower torso drape
    (0, ws_cy, 1.135, ws_rx * 1.01, ws_ry * 1.01),  # Athletic waist
    (0, ch_cy, 1.235, 0.184,        (ws_ry + ch_ry) * 0.50),  # Ribcage V-taper
    (0, ch_cy, 1.335, ch_rx * 0.98, ch_ry * 1.00),  # Mid chest / lats
    (0, ch_cy, 1.415, ch_rx * 1.05, ch_ry * 0.96),  # Natural athletic shoulders
    (0, ch_cy, 1.472, ch_rx * 1.00, ch_ry * 0.82),  # Seamless closed shoulder yoke!
    (0, nk_cy, 1.500, nk_rx * 1.65, nk_ry * 1.28),  # Trapezius collar base
    (0, nk_cy, 1.515, nk_rx * 1.15, nk_ry * 1.14),  # 3D Ribbed V-Collar outer rim
    (0, nk_cy, 1.532, nk_rx * 1.04, nk_ry * 1.04),  # Ribbed V-Collar top edge
    (0, nk_cy, 1.518, nk_rx * 0.94, nk_ry * 0.94),  # Inner collar return around real MakeHuman neck!
]

bm_torso = build_loft_bm(
    jersey_rings,
    segs=26,
    cap_bottom=False,
    cap_top=False,
    mat_fn=lambda z, _a: 2 if z > 1.502 else 0,
    shape_fn=jersey_shape,
)
torso_uv_l = bm_torso.loops.layers.uv.verify()
for f in bm_torso.faces:
    c = f.calc_center_median()
    is_front = c.y <= ch_cy
    for loop in f.loops:
        co = loop.vert.co
        vv = clamp((co.z - 0.970) / 0.525, 0.0, 1.0)
        x_norm = clamp((co.x / (ch_rx * 2.02)) + 0.5, 0.0, 1.0)
        uu = (0.02 + x_norm * 0.46) if is_front else (0.52 + (1.0 - x_norm) * 0.46)
        loop[torso_uv_l].uv = (uu, vv)

# Add TRUE 3D TAILORED SHORT JERSEY SLEEVES seamlessly onto Torso_Body (material_index = 1 -> Mat_ArmUV top sleeve!)
segs_sl = 16
for side, sx in [('L', 1.0), ('R', -1.0)]:
    sh = BONE_POS[f'Shoulder_{side}']
    el = BONE_POS[f'Elbow_{side}']
    sleeve_dir = (el - sh).normalized()
    # Sleek modern athletic pro fit short sleeves (tucked smoothly INSIDE shoulder yoke -> ZERO shoulder pads!)
    sl_specs = [
        (-0.028, 0.048, 0.056, 0.99),  # Tucked cleanly inside torso shoulder!
        ( 0.012, 0.060, 0.064, 0.95),  # Smooth rounded deltoid cap
        ( 0.065, 0.060, 0.062, 0.86),  # Upper sleeve (League Patch zone!)
        ( 0.125, 0.057, 0.058, 0.77),  # Mid short sleeve
        ( 0.176, 0.056, 0.056, 0.69),  # Crisp contrast cuff opening!
        ( 0.166, 0.044, 0.044, 0.70),  # Tucked 3D inner hem lip hugging bicep!
    ]
    s_rings = []
    fwd = Vector((0, -1, 0))
    out = sleeve_dir.cross(fwd).normalized() * (-sx)
    fwd_o = out.cross(sleeve_dir).normalized() * (-sx)

    for (dist_a, r_out, r_fwd, vv) in sl_specs:
        ctr = sh + sleeve_dir * dist_a
        if dist_a < 0.01:
            ctr.x -= sx * 0.022
            ctr.z -= 0.032
        ring = []
        for s in range(segs_sl):
            ang = (s / segs_sl) * math.pi * 2.0
            pt = ctr + out * (-math.cos(ang) * r_out) + fwd_o * (math.sin(ang) * r_fwd)
            if 0.08 <= dist_a <= 0.18:
                pt += (out * (-math.cos(ang)) + fwd_o * math.sin(ang)) * (math.sin(ang * 5.0) * 0.0020)
            ring.append((bm_torso.verts.new(pt), vv))
        s_rings.append(ring)

    # Cap inner shoulder top cleanly so NO hole can ever appear from above!
    top_cap_vs = [p[0] for p in (s_rings[0] if sx < 0 else list(reversed(s_rings[0])))]
    fc_sl = bm_torso.faces.new(top_cap_vs)
    fc_sl.material_index = 1
    for loop in fc_sl.loops:
        loop[torso_uv_l].uv = (0.5, 0.98)

    for r in range(len(s_rings) - 1):
        r0, r1 = s_rings[r], s_rings[r + 1]
        for s in range(segs_sl):
            sn = (s + 1) % segs_sl
            u0 = s / segs_sl
            u1 = (s + 1) / segs_sl
            if sx > 0:
                vs = (r0[s][0], r0[sn][0], r1[sn][0], r1[s][0])
                uvs = ((u0, r0[s][1]), (u1, r0[sn][1]), (u1, r1[sn][1]), (u0, r1[s][1]))
            else:
                vs = (r0[sn][0], r0[s][0], r1[s][0], r1[sn][0])
                uvs = ((u1, r0[sn][1]), (u0, r0[s][1]), (u0, r1[s][1]), (u1, r1[sn][1]))
            f = bm_torso.faces.new(vs)
            f.material_index = 1
            for loop, uv in zip(f.loops, uvs):
                loop[torso_uv_l].uv = uv

obj_torso = create_obj_from_bm('Torso_Body', bm_torso, [MAT_JERSEY_TORSO, MAT_ARM_UV, MAT_TRIM])


# 6B. TRUE 3D RELAXED KNEE-LENGTH MATCH SHORTS ('Match_Shorts')
#     Smoothly unified athletic waistband + twin knee-length shorts legs (ZERO protruding pelvis box!)
bm_shorts = bmesh.new()
sh_uv = bm_shorts.loops.layers.uv.verify()

# Smooth continuous pelvis waistband sitting cleanly beneath jersey hem (ZERO front flap!)
pelvis_rings = [
    (0, hp_cy + 0.008, 0.830, 0.145, 0.086),  # Tucks smoothly inside crotch between legs!
    (0, hp_cy + 0.004, 0.910, 0.176, 0.114),  # Smooth hip transition
    (0, hp_cy + 0.001, 0.962, 0.182, 0.120),  # Elasticated shorts waistband
    (0, hp_cy,         0.996, 0.176, 0.118),  # Tucked cleanly inside jersey hem!
]
bm_pelv = build_loft_bm(pelvis_rings, segs=24, cap_bottom=False, cap_top=True)
me_p = bpy.data.meshes.new('_tmp_p')
bm_pelv.to_mesh(me_p)
bm_pelv.free()
bm_shorts.from_mesh(me_p)
bpy.data.meshes.remove(me_p)
for f in bm_shorts.faces:
    f.material_index = 0
    for loop in f.loops:
        co = loop.vert.co
        loop[sh_uv].uv = (0.12, clamp(0.84 + (co.z - 0.835) / 0.18 * 0.14, 0.82, 0.99))

# Left & Right Relaxed Knee-Length Shorts Legs blending 100% seamlessly from waistband -> knee hem!
segs_sh = 18
for side, sx in [('L', 1.0), ('R', -1.0)]:
    hi = BONE_POS[f'Hip_{side}']
    kn = BONE_POS[f'Knee_{side}']
    leg_sh_specs = [
        (0.955, sx * 0.084, hp_cy + 0.001, 0.096, 0.118, 0.985),
        (0.875, sx * 0.094, hp_cy + 0.001, 0.103, 0.121, 0.895),
        (0.745, sx * 0.106, hi.y,          0.106, 0.114, 0.745),
        (0.582, sx * 0.112, kn.y,          0.103, 0.107, 0.592),
        (0.564, sx * 0.112, kn.y,          0.102, 0.105, 0.570),
        (0.578, sx * 0.112, kn.y,          0.072, 0.074, 0.585),
    ]
    sr = []
    for (cz, cx, cy, rx, ry, vv) in leg_sh_specs:
        ring = []
        for s in range(segs_sh):
            frac = s / segs_sh
            ang = (math.pi + frac * math.pi * 2.0) if sx > 0 else (-frac * math.pi * 2.0)
            fold = math.sin(ang * 5.0 + cz * 8.0) * 0.0028 if 0.57 <= cz <= 0.84 else 0.0
            vx = cx + math.cos(ang) * (rx + fold)
            vy = cy + math.sin(ang) * (ry + fold)
            if sx > 0:
                vx = max(-0.004, vx)
            else:
                vx = min(0.004, vx)
            ring.append((bm_shorts.verts.new((vx, vy, cz)), vv))
        sr.append(ring)

    for r in range(len(sr) - 1):
        r0, r1 = sr[r], sr[r + 1]
        for s in range(segs_sh):
            sn = (s + 1) % segs_sh
            u0 = s / segs_sh
            u1 = (s + 1) / segs_sh
            if sx > 0:
                vs = (r0[s][0], r0[sn][0], r1[sn][0], r1[s][0])
                uvs = ((u0, r0[s][1]), (u1, r0[sn][1]), (u1, r1[sn][1]), (u0, r1[s][1]))
            else:
                vs = (r0[sn][0], r0[s][0], r1[s][0], r1[sn][0])
                uvs = ((u1, r0[sn][1]), (u0, r0[s][1]), (u0, r1[s][1]), (u1, r1[sn][1]))
            f = bm_shorts.faces.new(vs)
            f.material_index = 0
            for loop, uv in zip(f.loops, uvs):
                loop[sh_uv].uv = uv

obj_shorts = create_obj_from_bm('Match_Shorts', bm_shorts, [MAT_LEG_UV])


# 6C. Aerodynamic Pro Speed Boots + Molded Cleat Studs ('Boots')
bm_boots = bmesh.new()
boot_uv = bm_boots.loops.layers.uv.verify()
segs_b = 12
for side in ('L', 'R'):
    an = BONE_POS[f'Ankle_{side}']
    bx0, by0 = an.x, an.y
    boot_rings = [
        (bx0, by0 + 0.068, 0.058, 0.047, 0.046),
        (bx0, by0 + 0.026, 0.065, 0.051, 0.054),
        (bx0, by0 - 0.025, 0.052, 0.052, 0.046),
        (bx0, by0 - 0.098, 0.042, 0.057, 0.036),
        (bx0, by0 - 0.175, 0.032, 0.049, 0.025),
        (bx0, by0 - 0.215, 0.022, 0.028, 0.014),
    ]
    rverts = []
    for (bx, by, bz, rx, rz) in boot_rings:
        ring = []
        for s in range(segs_b):
            a = (s / segs_b) * math.pi * 2.0
            vx = bx + math.cos(a) * rx
            vz = max(0.012, bz + math.sin(a) * rz)
            ring.append(bm_boots.verts.new((vx, by, vz)))
        rverts.append(ring)
    for r in range(len(rverts) - 1):
        for s in range(segs_b):
            sn = (s + 1) % segs_b
            f = bm_boots.faces.new((rverts[r][s], rverts[r][sn], rverts[r + 1][sn], rverts[r + 1][s]))
            z_avg = sum(v.co.z for v in f.verts) / 4.0
            f.material_index = 1 if z_avg < 0.020 else 0
            for loop in f.loops:
                uu = clamp(((by0 + 0.072) - loop.vert.co.y) / 0.290)
                vv = clamp((loop.vert.co.z - 0.012) / 0.100)
                loop[boot_uv].uv = (uu, vv)
    for cap in (list(reversed(rverts[0])), rverts[-1]):
        fc = bm_boots.faces.new(cap)
        fc.material_index = 0
        for loop in fc.loops:
            loop[boot_uv].uv = (0.05 if loop.vert.co.y > by0 else 0.95, 0.4)

    for (stx, sty) in [
        (bx0 - 0.026, by0 + 0.040), (bx0 + 0.026, by0 + 0.040),
        (bx0 - 0.032, by0 - 0.090), (bx0 + 0.032, by0 - 0.090),
        (bx0 - 0.022, by0 - 0.160), (bx0 + 0.022, by0 - 0.160),
    ]:
        res_st = bmesh.ops.create_cone(
            bm_boots, cap_ends=True, cap_tris=False, segments=5, radius1=0.006, radius2=0.010, depth=0.013
        )
        for v in res_st['verts']:
            v.co.x += stx
            v.co.y += sty
            v.co.z += 0.0065
        for f in bm_boots.faces:
            if all(v in res_st['verts'] for v in f.verts):
                f.material_index = 1
                for loop in f.loops:
                    loop[boot_uv].uv = (0.5, 0.02)

obj_boots = create_obj_from_bm('Boots', bm_boots, [MAT_BOOT_UV, MAT_BOOT_ACCENT])

# 6D. Padded Goalkeeper Gloves ('GKGloves')
bm_gloves = bmesh.new()
for side in ('L', 'R'):
    ha = BONE_POS[f'Hand_{side}']
    glove_rings = [
        (ha.x, ha.y - 0.012, ha.z - 0.150, 0.034, 0.024),
        (ha.x, ha.y - 0.008, ha.z - 0.075, 0.054, 0.036),
        (ha.x, ha.y - 0.004, ha.z - 0.012, 0.048, 0.036),
        (ha.x, ha.y,         ha.z + 0.040, 0.044, 0.038),
    ]
    bm_g = build_loft_bm(glove_rings, segs=12, mat_fn=lambda z, _a, hz=ha.z: 1 if z > hz else 0)
    me_tmp = bpy.data.meshes.new('_tmp_g')
    bm_g.to_mesh(me_tmp)
    bm_g.free()
    bm_gloves.from_mesh(me_tmp)
    bpy.data.meshes.remove(me_tmp)

obj_gloves = create_obj_from_bm(
    'GKGloves',
    bm_gloves,
    [MAT_GLOVE, MAT_TRIM],
    uv_fn=lambda co, _f: (0.5, clamp((co.z - (BONE_POS['Hand_L'].z - 0.15)) / 0.20)),
)


# =============================================================================
# 7. TRUE SCALP-FITTED 3D HAIRSTYLES & JAW-FITTED BEARD (ZERO MUSHROOM CAP!)
#    Extracted DIRECTLY from MakeHuman's actual upper skull & jaw topology!
# =============================================================================
h_vs = [v.co for v in head_raw_bm.verts if v.co.z > 1.62]
hy_mid = (min(v.y for v in h_vs) + max(v.y for v in h_vs)) * 0.5
hz_top = max(v.z for v in h_vs)
eye_z_ref = EYE_L_C.z


def hair_uv(co, _face):
    ang = math.atan2(co.y - hy_mid, co.x)
    return ((ang / (math.pi * 2.0)) % 1.0, clamp((co.z - 1.54) / 0.34))


def build_scalp_hair(name, z_front_cut, z_back_cut, thickness_fn):
    """Duplicate MakeHuman's exact scalp polygons & extrude into a natural skull-hugging haircut!"""
    bm_s = bmesh.new()
    vmap = {}
    for f in head_raw_bm.faces:
        c = f.calc_center_median()
        # Exclude face/forehead below hairline & ears!
        is_back = c.y > hy_mid - 0.005
        # Smooth arched hairline: high across forehead, dipping neatly around temples/nape!
        forehead_arch = z_front_cut - 0.028 * clamp((abs(c.x) - 0.035) / 0.055)
        cut_z = z_back_cut if is_back else forehead_arch
        # Keep ears 100% uncovered!
        if abs(c.x) > 0.078 and c.z < eye_z_ref + 0.025 and abs(c.y - hy_mid) < 0.035:
            continue
        if c.z < cut_z:
            continue
        nvs = []
        for v in f.verts:
            if v.index not in vmap:
                vmap[v.index] = bm_s.verts.new(v.co.copy())
            nvs.append(vmap[v.index])
        try:
            bm_s.faces.new(nvs)
        except ValueError:
            pass

    bmesh.ops.recalc_face_normals(bm_s, faces=bm_s.faces)
    # Smooth hairline boundary loop cleanly onto a razor-crisp barber curve (ZERO jagged zig-zag bangs!)
    border_vs = [v for v in bm_s.verts if any(e.is_boundary for e in v.link_edges)]
    for _ in range(3):
        bmesh.ops.smooth_vert(bm_s, verts=border_vs, factor=0.60, use_axis_x=False, use_axis_y=False, use_axis_z=True)

    # Extrude scalp shell outward cleanly into volumetric hair!
    orig_faces = list(bm_s.faces)
    res = bmesh.ops.extrude_face_region(bm_s, geom=orig_faces)
    ext_verts = [g for g in res['geom'] if isinstance(g, bmesh.types.BMVert)]
    for v in ext_verts:
        n = v.normal.normalized() if v.normal.length > 0.01 else Vector((0, 0, 1))
        dx, dy, dz = thickness_fn(v.co, n)
        v.co.x += dx
        v.co.y += dy
        v.co.z += dz
    bmesh.ops.smooth_vert(bm_s, verts=ext_verts, factor=0.40, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    obj_h = create_obj_from_bm(name, bm_s, [MAT_HAIR], uv_fn=hair_uv)
    # Light clean decimate so each hairstyle is silky-smooth & ultra-compact (~260 polys)
    dec = obj_h.modifiers.new('Decimate', 'DECIMATE')
    dec.decimate_type = 'COLLAPSE'
    dec.ratio = 0.25
    dec.use_collapse_triangulate = False
    bpy.context.view_layer.objects.active = obj_h
    bpy.ops.object.modifier_apply(modifier='Decimate')
    return obj_h


hair_objs = []

# 1) Hair_Short: Crisp modern footballer fade (tight 3mm sides -> sculpted 13mm textured crown!)
def thick_short(co, n):
    crown = smooth_step(eye_z_ref + 0.045, hz_top - 0.01, co.z)
    ang = math.atan2(co.y - hy_mid, co.x)
    strand = math.sin(ang * 16.0 + co.z * 28.0) * 0.0022
    t = 0.0035 + 0.0105 * crown + strand * crown
    return n.x * t, n.y * t, n.z * t + 0.004 * crown


hair_objs.append(build_scalp_hair('Hair_Short', eye_z_ref + 0.050, eye_z_ref - 0.045, thick_short))

# 2) Hair_Wavy: Layered athletic waves (Messi / Modric / Maldini)
def thick_wavy(co, n):
    crown = smooth_step(eye_z_ref + 0.02, hz_top - 0.01, co.z)
    ang = math.atan2(co.y - hy_mid, co.x)
    wave = (math.sin(ang * 11.0 + co.z * 22.0) * 0.6 + math.cos(ang * 6.0 - co.z * 16.0) * 0.4) * 0.0055
    t = 0.0075 + 0.0145 * crown + wave
    return n.x * t, n.y * t, n.z * t + 0.006 * crown


hair_objs.append(build_scalp_hair('Hair_Wavy', eye_z_ref + 0.042, eye_z_ref - 0.068, thick_wavy))

# 3) Hair_Spiky: Sleek faded sides rising into CR7 / Neymar textured front quiff!
def thick_spiky(co, n):
    crown = smooth_step(eye_z_ref + 0.045, hz_top - 0.005, co.z)
    front_crest = smooth_step(hy_mid + 0.02, hy_mid - 0.06, co.y) * crown
    ang = math.atan2(co.y - hy_mid, co.x)
    spike = max(0.0, math.sin(ang * 12.0 + co.x * 40.0)) * 0.009 * front_crest
    t = 0.0030 + 0.012 * crown + 0.012 * front_crest
    return n.x * t, n.y * t - 0.008 * front_crest, n.z * t + 0.014 * front_crest + spike


hair_objs.append(build_scalp_hair('Hair_Spiky', eye_z_ref + 0.048, eye_z_ref - 0.048, thick_spiky))

# 4) Hair_Long: Scalp hair + flowing layered back locks (Ronaldinho / Haaland / Pirlo!)
obj_hlong = build_scalp_hair('Hair_Long', eye_z_ref + 0.042, eye_z_ref - 0.075, thick_wavy)
bm_hl_extra = build_loft_bm([
    (0, hy_mid + 0.095, 1.545, 0.092, 0.045),
    (0, hy_mid + 0.088, 1.615, 0.104, 0.056),
    (0, hy_mid + 0.074, 1.685, 0.105, 0.064),
    (0, hy_mid + 0.055, 1.745, 0.092, 0.062),
], segs=16, shape_fn=lambda vx, vy, vz, ang, rx, ry, cx, cy: (
    vx + math.cos(ang) * math.sin(ang * 12.0 + vz * 18.0) * 0.006,
    vy + math.sin(ang) * math.sin(ang * 12.0 + vz * 18.0) * 0.006,
    vz,
))
bm_hl_comb = bmesh.new()
bm_hl_comb.from_mesh(obj_hlong.data)
me_ex = bpy.data.meshes.new('_tmp_hl')
bm_hl_extra.to_mesh(me_ex)
bm_hl_extra.free()
bm_hl_comb.from_mesh(me_ex)
bpy.data.meshes.remove(me_ex)
uv_hl = bm_hl_comb.loops.layers.uv.verify()
for f in bm_hl_comb.faces:
    f.material_index = 0
    for loop in f.loops:
        loop[uv_hl].uv = hair_uv(loop.vert.co, f)
bmesh.ops.recalc_face_normals(bm_hl_comb, faces=bm_hl_comb.faces)
bm_hl_comb.to_mesh(obj_hlong.data)
bm_hl_comb.free()
obj_hlong.data.validate(clean_customdata=False)
hair_objs.append(obj_hlong)

# 5) Hair_Afro: Iconic volumetric curly Marcelo / Salah afro crown!
bm_ha = bmesh.new()
for (ox, oy, oz, rx, ry, rz) in [
    (0.0,    hy_mid + 0.016, hz_top - 0.025, 0.140, 0.136, 0.118),
    (0.074,  hy_mid + 0.014, hz_top - 0.048, 0.090, 0.090, 0.086),
    (-0.074, hy_mid + 0.014, hz_top - 0.048, 0.090, 0.090, 0.086),
    (0.0,    hy_mid + 0.070, hz_top - 0.062, 0.100, 0.092, 0.092),
    (0.048,  hy_mid + 0.052, hz_top + 0.002, 0.076, 0.076, 0.072),
    (-0.048, hy_mid + 0.052, hz_top + 0.002, 0.076, 0.076, 0.072),
    (0.0,    hy_mid - 0.018, hz_top + 0.010, 0.086, 0.076, 0.070),
]:
    r = bmesh.ops.create_uvsphere(bm_ha, u_segments=10, v_segments=8, radius=1.0)
    for v in r['verts']:
        curl = 1.0 + 0.08 * math.sin(v.co.x * 16.0 + v.co.y * 14.0) * math.cos(v.co.z * 16.0)
        v.co.x = v.co.x * rx * curl + ox
        v.co.y = v.co.y * ry * curl + oy
        v.co.z = v.co.z * rz * curl + oz
hair_objs.append(create_obj_from_bm('Hair_Afro', bm_ha, [MAT_HAIR], uv_fn=hair_uv))

# 6) Jaw-Fitted Athletic Beard (extracted DIRECTLY from MakeHuman lower jaw/chin faces!)
bm_bd = bmesh.new()
vmap_b = {}
for f in head_raw_bm.faces:
    c = f.calc_center_median()
    if c.y < hy_mid - 0.015 and 1.560 <= c.z <= eye_z_ref - 0.055 and abs(c.x) < 0.068:
        nvs = []
        for v in f.verts:
            if v.index not in vmap_b:
                vmap_b[v.index] = bm_bd.verts.new(v.co.copy())
            nvs.append(vmap_b[v.index])
        try:
            bm_bd.faces.new(nvs)
        except ValueError:
            pass
bmesh.ops.recalc_face_normals(bm_bd, faces=bm_bd.faces)
if len(bm_bd.faces) > 0:
    res_b = bmesh.ops.extrude_face_region(bm_bd, geom=list(bm_bd.faces))
    for g in res_b['geom']:
        if isinstance(g, bmesh.types.BMVert):
            n = g.normal.normalized() if g.normal.length > 0.01 else Vector((0, -1, 0))
            g.co += n * 0.0038
obj_beard = create_obj_from_bm('FacialHair_Beard', bm_bd, [MAT_HAIR], uv_fn=hair_uv)
if len(obj_beard.data.polygons) > 150:
    dec_b = obj_beard.modifiers.new('Decimate', 'DECIMATE')
    dec_b.decimate_type = 'COLLAPSE'
    dec_b.ratio = 0.22
    bpy.context.view_layer.objects.active = obj_beard
    bpy.ops.object.modifier_apply(modifier='Decimate')
head_raw_bm.free()


# =============================================================================
# 8. BAKE RAYTRACED 3D AMBIENT OCCLUSION (COLOR_0 + SMOOTH 512x512 KIT AO MAP!)
# =============================================================================
ALL_BODY_OBJS = [obj_torso, obj_shorts, obj_arms, obj_legs, obj_head, obj_boots]
ALL_MESH_OBJS = ALL_BODY_OBJS + [obj_gloves, obj_beard] + hair_objs

bm_occ = bmesh.new()
for o in ALL_BODY_OBJS:
    bm_occ.from_mesh(o.data)
bvh = BVHTree.FromBMesh(bm_occ)
bm_occ.free()

HEM_DIRS = []
N_RAYS = 18
golden = math.pi * (3.0 - math.sqrt(5.0))
for i in range(N_RAYS):
    y = 0.14 + 0.84 * (i + 0.5) / N_RAYS
    r = math.sqrt(max(0.0, 1.0 - y * y))
    th = golden * i
    HEM_DIRS.append(Vector((math.cos(th) * r, math.sin(th) * r, y)))


def bake_vertex_ao(obj, min_ao=0.66, ray_dist=0.18):
    mesh = obj.data
    mesh.update()
    for p in mesh.polygons:
        p.use_smooth = True
    col_attr = mesh.color_attributes.new(name='Color', type='BYTE_COLOR', domain='CORNER')
    vert_ao = []
    for v in mesh.vertices:
        n = v.normal.normalized()
        if n.length_squared < 0.01:
            vert_ao.append(1.0)
            continue
        up = Vector((0, 0, 1)) if abs(n.z) < 0.92 else Vector((1, 0, 0))
        t1 = n.cross(up).normalized()
        t2 = n.cross(t1).normalized()
        orig = v.co + n * 0.0025
        occ = 0.0
        for d in HEM_DIRS:
            wdir = t1 * d.x + t2 * d.y + n * d.z
            hit = bvh.ray_cast(orig, wdir, ray_dist)
            if hit[0] is not None:
                occ += (1.0 - hit[3] / ray_dist)
        ao = 1.0 - (occ / N_RAYS) * (1.0 - min_ao)
        vert_ao.append(clamp(ao, min_ao, 1.0))

    for poly in mesh.polygons:
        for li in poly.loop_indices:
            a = vert_ao[mesh.loops[li].vertex_index]
            col_attr.data[li].color = (a, a, a, 1.0)


for o in ALL_BODY_OBJS:
    bake_vertex_ao(o, min_ao=0.64 if o in (obj_torso, obj_shorts, obj_legs, obj_arms) else 0.72, ray_dist=0.18)
for o in [obj_gloves, obj_beard] + hair_objs:
    bake_vertex_ao(o, min_ao=0.80, ray_dist=0.12)


# Generate ultra-smooth studio-quality 512x512 Jersey Cloth AO + Drape Crease Map (ZERO blocky squares!)
def write_smooth_kit_ao_png(filepath):
    W, H = 512, 512
    img = bpy.data.images.new('KitAO', width=W, height=H, alpha=False)
    px = [1.0] * (W * H * 4)
    for y in range(H):
        v = y / (H - 1)  # 0 = hem, 1 = collar
        hem_ao = 0.80 + 0.20 * smooth_step(0.0, 0.16, v)
        collar_ao = 0.84 + 0.16 * (1.0 - smooth_step(0.88, 1.0, v))
        waist_pinch = 1.0 - 0.05 * math.exp(-(((v - 0.22) / 0.14) ** 2))
        for x in range(W):
            u = x / (W - 1)
            # Side seams & armpit AO (around u = 0.02, 0.50, 0.98, strongest near armpits v ~ 0.65..0.85!)
            side_d = min(abs(u - 0.02), abs(u - 0.50), abs(u - 0.98))
            armpit_boost = 0.72 + 0.28 * (1.0 - math.exp(-(((v - 0.74) / 0.18) ** 2)))
            side_ao = (0.76 * armpit_boost) + (1.0 - 0.76 * armpit_boost) * smooth_step(0.0, 0.13, side_d)
            # Subtle organic athletic jersey cloth folds near lower torso
            fold1 = math.sin(u * math.pi * 22.0 + v * 5.5) * 0.026 * (1.0 - smooth_step(0.18, 0.68, v))
            fold2 = math.cos(u * math.pi * 14.0 - v * 7.0) * 0.018 * (1.0 - smooth_step(0.10, 0.52, v))
            # Soft pectoral & shoulder blade relief
            relief = 1.0
            if u < 0.5:
                pec = math.exp(-(((abs(u - 0.25) - 0.095) / 0.06) ** 2)) * math.exp(-(((v - 0.66) / 0.14) ** 2))
                relief -= 0.045 * pec * (1.0 if v < 0.62 else -0.45)
            else:
                spine_g = math.exp(-(((u - 0.75) / 0.045) ** 2)) * math.exp(-(((v - 0.64) / 0.22) ** 2))
                relief -= 0.055 * spine_g
            val = clamp(hem_ao * collar_ao * waist_pinch * side_ao * relief + fold1 + fold2, 0.66, 1.0)
            idx = (y * W + x) * 4
            px[idx] = val
            px[idx + 1] = val
            px[idx + 2] = val
            px[idx + 3] = 1.0
    img.pixels.foreach_set(px)
    img.filepath_raw = filepath
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)


write_smooth_kit_ao_png(OUT_KIT_AO)


# =============================================================================
# 9. ASSIGN SMOOTH ANATOMICAL 17-BONE SKIN WEIGHTS & BIND ALL MESHES
# =============================================================================
def bind_skinned(obj, weight_fn):
    obj.vertex_groups.clear()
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


def torso_weights(co):
    z = co.z
    p_z = BONE_POS['Pelvis'].z
    s_z = BONE_POS['Spine'].z
    c_z = BONE_POS['Chest'].z
    n_z = BONE_POS['Neck'].z
    sh_x = BONE_POS['Shoulder_L'].x
    # Smoothly weight the 3D short sleeves to Shoulder_L / Shoulder_R!
    if z > 1.18 and abs(co.x) > sh_x - 0.015:
        s_tag = 'L' if co.x >= 0 else 'R'
        w_sh = smooth_step(sh_x - 0.015, sh_x + 0.055, abs(co.x))
        return {'Chest': 1.0 - w_sh, f'Shoulder_{s_tag}': w_sh}
    if z < s_z - 0.04:
        w_sp = smooth_step(p_z - 0.02, s_z + 0.02, z)
        return {'Pelvis': 1.0 - w_sp, 'Spine': w_sp}
    if z < c_z - 0.04:
        w_ch = smooth_step(s_z + 0.02, c_z + 0.02, z)
        w_pe = 1.0 - smooth_step(p_z, s_z + 0.02, z)
        w_sp = max(0.0, 1.0 - w_ch - w_pe)
        return {'Pelvis': w_pe, 'Spine': w_sp, 'Chest': w_ch}
    if z < n_z - 0.02:
        w_nk = smooth_step(n_z - 0.07, n_z + 0.01, z)
        return {'Chest': 1.0 - w_nk, 'Neck': w_nk}
    return {'Neck': 1.0}


def shorts_weights(co):
    s_tag = 'L' if co.x >= 0 else 'R'
    hi_b = f'Hip_{s_tag}'
    z = co.z
    if z > 0.90:
        w_pe = smooth_step(0.84, 0.94, z)
        return {'Pelvis': w_pe, hi_b: 1.0 - w_pe}
    if z > 0.78:
        w_pe = smooth_step(0.78, 0.92, z) * 0.45
        return {'Pelvis': w_pe, hi_b: 1.0 - w_pe}
    return {hi_b: 1.0}


def arms_weights(co):
    s_tag = 'L' if co.x >= 0 else 'R'
    sh_b, el_b, ha_b = f'Shoulder_{s_tag}', f'Elbow_{s_tag}', f'Hand_{s_tag}'
    el_z = BONE_POS[el_b].z
    ha_z = BONE_POS[ha_b].z
    z = co.z
    if z > el_z + 0.045:
        return {sh_b: 1.0}
    if z > el_z - 0.045:
        w_el = 1.0 - smooth_step(el_z - 0.045, el_z + 0.045, z)
        return {sh_b: 1.0 - w_el, el_b: w_el}
    if z > ha_z + 0.035:
        return {el_b: 1.0}
    w_ha = 1.0 - smooth_step(ha_z - 0.025, ha_z + 0.035, z)
    return {el_b: 1.0 - w_ha, ha_b: w_ha}


def legs_weights(co):
    s_tag = 'L' if co.x >= 0 else 'R'
    hi_b, kn_b, an_b = f'Hip_{s_tag}', f'Knee_{s_tag}', f'Ankle_{s_tag}'
    kn_z = BONE_POS[kn_b].z
    an_z = BONE_POS[an_b].z
    z = co.z
    if z > kn_z + 0.05:
        return {hi_b: 1.0}
    if z > kn_z - 0.05:
        w_kn = 1.0 - smooth_step(kn_z - 0.05, kn_z + 0.05, z)
        return {hi_b: 1.0 - w_kn, kn_b: w_kn}
    if z > an_z + 0.05:
        return {kn_b: 1.0}
    w_an = 1.0 - smooth_step(an_z - 0.01, an_z + 0.05, z)
    return {kn_b: 1.0 - w_an, an_b: w_an}


bind_skinned(obj_torso, torso_weights)
bind_skinned(obj_shorts, shorts_weights)
bind_skinned(obj_arms, arms_weights)
bind_skinned(obj_legs, legs_weights)
bind_skinned(obj_boots, lambda co: {f"Ankle_{'L' if co.x >= 0 else 'R'}": 1.0})
bind_skinned(obj_gloves, lambda co: {f"Hand_{'L' if co.x >= 0 else 'R'}": 1.0})
bind_skinned(obj_head, lambda co: {
    'Head': smooth_step(NECK_Z - 0.01, NECK_Z + 0.05, co.z),
    'Neck': (1.0 - smooth_step(NECK_Z - 0.01, NECK_Z + 0.05, co.z)) * smooth_step(NECK_Z - 0.08, NECK_Z - 0.01, co.z),
    'Chest': 1.0 - smooth_step(NECK_Z - 0.08, NECK_Z - 0.01, co.z),
})
for ho in hair_objs + [obj_beard]:
    bind_skinned(ho, lambda _co: {'Head': 1.0})


# =============================================================================
# 10. AUTHOR 18 REAL MULTI-KEYFRAME BLENDER NLA ANIMATION CLIPS!
# =============================================================================
bpy.context.view_layer.objects.active = arm_obj
bpy.ops.object.mode_set(mode='POSE')
for pb in arm_obj.pose.bones:
    pb.rotation_mode = 'XYZ'

ALL_POSE_BONES = [
    'Pelvis', 'Spine', 'Chest', 'Neck', 'Head',
    'Shoulder_L', 'Elbow_L', 'Hand_L',
    'Shoulder_R', 'Elbow_R', 'Hand_R',
    'Hip_L', 'Knee_L', 'Ankle_L',
    'Hip_R', 'Knee_R', 'Ankle_R',
]


def reset_pose():
    for bn in ALL_POSE_BONES:
        pb = arm_obj.pose.bones[bn]
        pb.location = Vector((0, 0, 0))
        pb.rotation_euler = Euler((0, 0, 0), 'XYZ')


def apply_pose_dict(pose_dict):
    reset_pose()
    dy = pose_dict.get('pelvisDY', 0.0)
    arm_obj.pose.bones['Pelvis'].location = Vector((0.0, dy, 0.0))
    for bn, rot in pose_dict.items():
        if bn == 'pelvisDY':
            continue
        pb = arm_obj.pose.bones.get(bn)
        if pb:
            pb.rotation_euler = Euler(rot, 'XYZ')


def build_action(name, frame_poses):
    act = bpy.data.actions.new(name=name)
    if not arm_obj.animation_data:
        arm_obj.animation_data_create()
    arm_obj.animation_data.action = act

    for frame, pdict in frame_poses:
        apply_pose_dict(pdict)
        arm_obj.pose.bones['Pelvis'].keyframe_insert(data_path='location', frame=frame)
        for bn in ALL_POSE_BONES:
            arm_obj.pose.bones[bn].keyframe_insert(data_path='rotation_euler', frame=frame)

    for fc in act.fcurves:
        for kp in fc.keyframe_points:
            kp.interpolation = 'BEZIER'
            kp.handle_left_type = 'AUTO_CLAMPED'
            kp.handle_right_type = 'AUTO_CLAMPED'

    track = arm_obj.animation_data.nla_tracks.new()
    track.name = name
    strip = track.strips.new(name, int(frame_poses[0][0]), act)
    strip.name = name
    arm_obj.animation_data.action = None
    return act


def cycle_run_frames(total_frames, leg_amp, knee_peak, arm_swing, elbow_base, lean, bob, spread=0.14):
    frames = []
    steps = 8
    for i in range(steps + 1):
        fr = round(i * total_frames / steps)
        ph = (i / steps) * math.pi * 2.0
        s = math.sin(ph)
        c = math.cos(ph)
        kl = max(0.10, math.sin(ph - 1.15) * knee_peak + knee_peak * 0.28)
        kr = max(0.10, math.sin(ph + math.pi - 1.15) * knee_peak + knee_peak * 0.28)
        frames.append((fr, {
            'pelvisDY': abs(c) * bob - 0.02,
            'Pelvis': (0.0, s * 0.14, s * 0.055),
            'Spine': (lean * 0.55, -s * 0.18, 0.0),
            'Chest': (lean * 0.45, -s * 0.15, 0.0),
            'Head': (-lean * 0.65, 0.0, 0.0),
            'Hip_L': (s * leg_amp, 0.0, 0.02),
            'Knee_L': (kl, 0.0, 0.0),
            'Ankle_L': (-kl * 0.30, 0.0, 0.0),
            'Hip_R': (-s * leg_amp, 0.0, -0.02),
            'Knee_R': (kr, 0.0, 0.0),
            'Ankle_R': (-kr * 0.30, 0.0, 0.0),
            'Shoulder_L': (-s * arm_swing, 0.0, spread),
            'Elbow_L': (-elbow_base - max(0.0, -s) * 0.34, 0.0, 0.0),
            'Shoulder_R': (s * arm_swing, 0.0, -spread),
            'Elbow_R': (-elbow_base - max(0.0, s) * 0.34, 0.0, 0.0),
        }))
    return frames


build_action('Idle', [
    (0,  {'pelvisDY': -0.025, 'Spine': (0.05, 0, 0), 'Hip_L': (-0.08, 0, 0.04), 'Knee_L': (0.14, 0, 0), 'Hip_R': (-0.08, 0, -0.04), 'Knee_R': (0.14, 0, 0), 'Shoulder_L': (0.04, 0, 0.08), 'Elbow_L': (-0.22, 0, 0), 'Shoulder_R': (0.04, 0, -0.08), 'Elbow_R': (-0.22, 0, 0)}),
    (27, {'pelvisDY': -0.010, 'Spine': (0.03, 0.02, 0), 'Hip_L': (-0.06, 0, 0.04), 'Knee_L': (0.11, 0, 0), 'Hip_R': (-0.06, 0, -0.04), 'Knee_R': (0.11, 0, 0), 'Shoulder_L': (0.02, 0, 0.11), 'Elbow_L': (-0.26, 0, 0), 'Shoulder_R': (0.02, 0, -0.11), 'Elbow_R': (-0.26, 0, 0)}),
    (54, {'pelvisDY': -0.025, 'Spine': (0.05, 0, 0), 'Hip_L': (-0.08, 0, 0.04), 'Knee_L': (0.14, 0, 0), 'Hip_R': (-0.08, 0, -0.04), 'Knee_R': (0.14, 0, 0), 'Shoulder_L': (0.04, 0, 0.08), 'Elbow_L': (-0.22, 0, 0), 'Shoulder_R': (0.04, 0, -0.08), 'Elbow_R': (-0.22, 0, 0)}),
])

build_action('Idle_GK', [
    (0,  {'pelvisDY': -0.09, 'Spine': (0.20, 0, 0), 'Hip_L': (-0.26, 0, 0.16), 'Knee_L': (0.44, 0, 0), 'Hip_R': (-0.26, 0, -0.16), 'Knee_R': (0.44, 0, 0), 'Shoulder_L': (-0.56, 0, 0.34), 'Elbow_L': (-0.88, 0, 0), 'Shoulder_R': (-0.56, 0, -0.34), 'Elbow_R': (-0.88, 0, 0)}),
    (24, {'pelvisDY': -0.06, 'Spine': (0.17, 0, 0), 'Hip_L': (-0.22, 0, 0.16), 'Knee_L': (0.38, 0, 0), 'Hip_R': (-0.22, 0, -0.16), 'Knee_R': (0.38, 0, 0), 'Shoulder_L': (-0.62, 0, 0.38), 'Elbow_L': (-0.82, 0, 0), 'Shoulder_R': (-0.62, 0, -0.38), 'Elbow_R': (-0.82, 0, 0)}),
    (48, {'pelvisDY': -0.09, 'Spine': (0.20, 0, 0), 'Hip_L': (-0.26, 0, 0.16), 'Knee_L': (0.44, 0, 0), 'Hip_R': (-0.26, 0, -0.16), 'Knee_R': (0.44, 0, 0), 'Shoulder_L': (-0.56, 0, 0.34), 'Elbow_L': (-0.88, 0, 0), 'Shoulder_R': (-0.56, 0, -0.34), 'Elbow_R': (-0.88, 0, 0)}),
])

build_action('Jog', cycle_run_frames(24, leg_amp=0.54, knee_peak=0.74, arm_swing=0.50, elbow_base=0.80, lean=0.14, bob=0.048, spread=0.12))
build_action('Sprint', cycle_run_frames(16, leg_amp=0.84, knee_peak=1.12, arm_swing=0.80, elbow_base=1.20, lean=0.26, bob=0.082, spread=0.15))

build_action('Kick', [
    (0,  {'pelvisDY': -0.05, 'Pelvis': (0, -0.22, 0), 'Spine': (0.12, 0.24, -0.08), 'Hip_L': (-0.28, 0, 0), 'Knee_L': (0.32, 0, 0), 'Hip_R': (0.78, 0, 0), 'Knee_R': (1.15, 0, 0), 'Shoulder_L': (-0.42, 0, 0.65), 'Elbow_L': (-0.65, 0, 0), 'Shoulder_R': (0.55, 0, -0.24), 'Elbow_R': (-0.85, 0, 0)}),
    (6,  {'pelvisDY': -0.03, 'Pelvis': (0, 0.14, 0),  'Spine': (-0.08, -0.18, 0.12), 'Hip_L': (0.12, 0, 0), 'Knee_L': (0.24, 0, 0), 'Hip_R': (-0.65, 0, 0), 'Knee_R': (0.22, 0, 0), 'Ankle_R': (0.48, 0, 0), 'Shoulder_L': (-0.60, 0, 0.74), 'Elbow_L': (-0.60, 0, 0), 'Shoulder_R': (0.68, 0, -0.30), 'Elbow_R': (-0.82, 0, 0)}),
    (11, {'pelvisDY': -0.02, 'Pelvis': (0, 0.34, 0),  'Spine': (-0.16, -0.38, 0.18), 'Hip_L': (0.28, 0, 0), 'Knee_L': (0.26, 0, 0), 'Hip_R': (-1.34, 0, 0), 'Knee_R': (0.18, 0, 0), 'Ankle_R': (0.45, 0, 0), 'Shoulder_L': (-0.72, 0, 0.78), 'Elbow_L': (-0.58, 0, 0), 'Shoulder_R': (0.82, 0, -0.34), 'Elbow_R': (-0.88, 0, 0)}),
    (18, {'pelvisDY': -0.04, 'Pelvis': (0, 0.12, 0),  'Spine': (0.04, -0.12, 0.06), 'Hip_L': (0.05, 0, 0), 'Knee_L': (0.22, 0, 0), 'Hip_R': (-0.42, 0, 0), 'Knee_R': (0.45, 0, 0), 'Shoulder_L': (-0.25, 0, 0.30), 'Elbow_L': (-0.50, 0, 0), 'Shoulder_R': (0.32, 0, -0.18), 'Elbow_R': (-0.55, 0, 0)}),
])

build_action('Slide', [
    (0,  {'pelvisDY': -0.25, 'Pelvis': (-0.55, 0, 0.10), 'Spine': (0.25, 0, 0), 'Hip_R': (-0.55, 0, 0), 'Knee_R': (0.22, 0, 0), 'Hip_L': (0.35, 0, 0), 'Knee_L': (0.95, 0, 0), 'Shoulder_L': (0.2, 0, 0.65), 'Shoulder_R': (-0.3, 0, -0.60)}),
    (6,  {'pelvisDY': -0.60, 'Pelvis': (-1.18, 0, 0.22), 'Spine': (0.36, 0, 0), 'Head': (0.55, 0, 0), 'Hip_R': (-0.35, 0, 0), 'Knee_R': (0.08, 0, 0), 'Hip_L': (0.42, 0, 0), 'Knee_L': (1.45, 0, 0), 'Shoulder_L': (0.30, 0, 0.78), 'Elbow_L': (-0.50, 0, 0), 'Shoulder_R': (-0.40, 0, -0.70), 'Elbow_R': (-0.50, 0, 0)}),
    (20, {'pelvisDY': -0.60, 'Pelvis': (-1.15, 0, 0.22), 'Spine': (0.34, 0, 0), 'Head': (0.52, 0, 0), 'Hip_R': (-0.32, 0, 0), 'Knee_R': (0.10, 0, 0), 'Hip_L': (0.40, 0, 0), 'Knee_L': (1.40, 0, 0), 'Shoulder_L': (0.28, 0, 0.74), 'Elbow_L': (-0.52, 0, 0), 'Shoulder_R': (-0.38, 0, -0.68), 'Elbow_R': (-0.52, 0, 0)}),
])

build_action('Tackle', [
    (0,  {'pelvisDY': -0.10, 'Spine': (0.25, 0, 0), 'Hip_R': (-0.55, 0, 0), 'Knee_R': (0.35, 0, 0), 'Hip_L': (0.30, 0, 0), 'Knee_L': (0.40, 0, 0), 'Shoulder_L': (-0.30, 0, 0.40), 'Shoulder_R': (0.35, 0, -0.40)}),
    (6,  {'pelvisDY': -0.18, 'Spine': (0.38, 0, 0), 'Hip_R': (-0.98, 0, 0), 'Knee_R': (0.16, 0, 0), 'Hip_L': (0.54, 0, 0), 'Knee_L': (0.58, 0, 0), 'Shoulder_L': (-0.42, 0, 0.50), 'Elbow_L': (-0.70, 0, 0), 'Shoulder_R': (0.50, 0, -0.50), 'Elbow_R': (-0.70, 0, 0)}),
    (14, {'pelvisDY': -0.08, 'Spine': (0.18, 0, 0), 'Hip_R': (-0.38, 0, 0), 'Knee_R': (0.30, 0, 0), 'Hip_L': (0.20, 0, 0), 'Knee_L': (0.32, 0, 0), 'Shoulder_L': (-0.15, 0, 0.25), 'Shoulder_R': (0.20, 0, -0.25)}),
])

for dname, tilt in [('Dive_L', 1.0), ('Dive_R', -1.0)]:
    build_action(dname, [
        (0,  {'pelvisDY': -0.14, 'Pelvis': (0, 0, tilt * 0.40), 'Spine': (0.12, 0, tilt * 0.12), 'Shoulder_L': (-1.4, 0, 0.25), 'Shoulder_R': (-1.4, 0, -0.25), 'Knee_L': (0.55, 0, 0), 'Knee_R': (0.55, 0, 0)}),
        (8,  {'pelvisDY': -0.30, 'Pelvis': (0, 0, tilt * 1.38), 'Spine': (0, 0, tilt * 0.16), 'Chest': (-0.14, 0, 0), 'Shoulder_L': (-2.95, 0, 0.14), 'Shoulder_R': (-2.95, 0, -0.14), 'Elbow_L': (-0.10, 0, 0), 'Elbow_R': (-0.10, 0, 0), 'Hip_L': (0.20, 0, 0), 'Knee_L': (0.85 if tilt > 0 else 0.16, 0, 0), 'Hip_R': (-0.14, 0, 0), 'Knee_R': (0.85 if tilt < 0 else 0.16, 0, 0)}),
        (22, {'pelvisDY': -0.45, 'Pelvis': (0, 0, tilt * 1.44), 'Spine': (0, 0, tilt * 0.12), 'Chest': (-0.10, 0, 0), 'Shoulder_L': (-2.85, 0, 0.16), 'Shoulder_R': (-2.85, 0, -0.16), 'Elbow_L': (-0.15, 0, 0), 'Elbow_R': (-0.15, 0, 0), 'Hip_L': (0.18, 0, 0), 'Knee_L': (0.78 if tilt > 0 else 0.22, 0, 0), 'Hip_R': (-0.12, 0, 0), 'Knee_R': (0.78 if tilt < 0 else 0.22, 0, 0)}),
    ])

build_action('Celebrate_Siuuu', [
    (0,  {'pelvisDY': 0.04,  'Hip_L': (0.78, 0, 0), 'Knee_L': (0.45, 0, 0), 'Hip_R': (-0.78, 0, 0), 'Knee_R': (0.95, 0, 0), 'Shoulder_L': (-0.72, 0, 0.20), 'Elbow_L': (-1.1, 0, 0), 'Shoulder_R': (0.72, 0, -0.20), 'Elbow_R': (-1.1, 0, 0)}),
    (12, {'pelvisDY': 0.06,  'Hip_L': (-0.78, 0, 0), 'Knee_L': (0.95, 0, 0), 'Hip_R': (0.78, 0, 0), 'Knee_R': (0.45, 0, 0), 'Shoulder_L': (0.72, 0, 0.20), 'Elbow_L': (-1.1, 0, 0), 'Shoulder_R': (-0.72, 0, -0.20), 'Elbow_R': (-1.1, 0, 0)}),
    (20, {'pelvisDY': -0.10, 'Pelvis': (0, 0.25, 0), 'Hip_L': (-0.25, 0, 0.10), 'Knee_L': (0.55, 0, 0), 'Hip_R': (-0.25, 0, -0.10), 'Knee_R': (0.55, 0, 0), 'Shoulder_L': (-1.4, 0, 0.45), 'Elbow_L': (-0.85, 0, 0), 'Shoulder_R': (-1.4, 0, -0.45), 'Elbow_R': (-0.85, 0, 0)}),
    (30, {'pelvisDY': 0.88,  'Pelvis': (0, math.pi * 0.55, 0), 'Spine': (-0.10, 0, 0), 'Knee_L': (0.62, 0, 0), 'Knee_R': (0.62, 0, 0), 'Shoulder_L': (-1.85, 0, 0.55), 'Elbow_L': (-0.80, 0, 0), 'Shoulder_R': (-1.85, 0, -0.55), 'Elbow_R': (-0.80, 0, 0)}),
    (40, {'pelvisDY': -0.10, 'Pelvis': (0, math.pi, 0), 'Spine': (-0.18, 0, 0), 'Head': (-0.25, 0, 0), 'Hip_L': (-0.18, 0, 0.34), 'Knee_L': (0.34, 0, 0), 'Hip_R': (-0.18, 0, -0.34), 'Knee_R': (0.34, 0, 0), 'Shoulder_L': (0.45, 0, 0.66), 'Elbow_L': (-0.16, 0, 0), 'Shoulder_R': (0.45, 0, -0.66), 'Elbow_R': (-0.16, 0, 0)}),
    (66, {'pelvisDY': -0.10, 'Pelvis': (0, math.pi, 0), 'Spine': (-0.18, 0, 0), 'Head': (-0.25, 0, 0), 'Hip_L': (-0.18, 0, 0.34), 'Knee_L': (0.34, 0, 0), 'Hip_R': (-0.18, 0, -0.34), 'Knee_R': (0.34, 0, 0), 'Shoulder_L': (0.45, 0, 0.66), 'Elbow_L': (-0.16, 0, 0), 'Shoulder_R': (0.45, 0, -0.66), 'Elbow_R': (-0.16, 0, 0)}),
])

sky_frames = []
for i in range(9):
    fr = i * 4
    ph = (i / 8) * math.pi * 2.0
    s = math.sin(ph)
    sky_frames.append((fr, {
        'pelvisDY': abs(math.cos(ph)) * 0.05,
        'Spine': (-0.10, 0, 0),
        'Head': (-0.42, 0, 0),
        'Hip_L': (s * 0.48, 0, 0), 'Knee_L': (max(0.12, math.sin(ph - 1.0) * 0.65 + 0.2), 0, 0),
        'Hip_R': (-s * 0.48, 0, 0), 'Knee_R': (max(0.12, math.sin(ph + 2.1) * 0.65 + 0.2), 0, 0),
        'Shoulder_L': (-2.75, 0, 0.22), 'Elbow_L': (-0.14, 0, 0),
        'Shoulder_R': (-2.75, 0, -0.22), 'Elbow_R': (-0.14, 0, 0),
    }))
build_action('Celebrate_SkyPoint', sky_frames)

build_action('Celebrate_ArmsCrossed', [
    (0,  {'pelvisDY': 0.04, 'Hip_L': (0.62, 0, 0), 'Knee_L': (0.45, 0, 0), 'Hip_R': (-0.62, 0, 0), 'Knee_R': (0.45, 0, 0), 'Shoulder_L': (-0.4, 0, 0.25), 'Shoulder_R': (0.4, 0, -0.25)}),
    (14, {'pelvisDY': -0.04, 'Spine': (-0.10, 0, 0), 'Head': (-0.06, -0.14, 0.05), 'Hip_L': (-0.10, 0, 0.16), 'Knee_L': (0.18, 0, 0), 'Hip_R': (-0.10, 0, -0.16), 'Knee_R': (0.18, 0, 0), 'Shoulder_L': (-0.36, -1.20, 0.24), 'Elbow_L': (-1.70, 0, 0), 'Shoulder_R': (-0.42, 1.20, -0.24), 'Elbow_R': (-1.70, 0, 0)}),
    (32, {'pelvisDY': -0.04, 'Spine': (-0.10, 0, 0), 'Head': (-0.06, 0.14, -0.05), 'Hip_L': (-0.10, 0, 0.16), 'Knee_L': (0.18, 0, 0), 'Hip_R': (-0.10, 0, -0.16), 'Knee_R': (0.18, 0, 0), 'Shoulder_L': (-0.36, -1.20, 0.24), 'Elbow_L': (-1.70, 0, 0), 'Shoulder_R': (-0.42, 1.20, -0.24), 'Elbow_R': (-1.70, 0, 0)}),
    (50, {'pelvisDY': -0.04, 'Spine': (-0.10, 0, 0), 'Head': (-0.06, -0.14, 0.05), 'Hip_L': (-0.10, 0, 0.16), 'Knee_L': (0.18, 0, 0), 'Hip_R': (-0.10, 0, -0.16), 'Knee_R': (0.18, 0, 0), 'Shoulder_L': (-0.36, -1.20, 0.24), 'Elbow_L': (-1.70, 0, 0), 'Shoulder_R': (-0.42, 1.20, -0.24), 'Elbow_R': (-1.70, 0, 0)}),
])

samba_frames = []
for i in range(9):
    fr = i * 4
    ph = (i / 8) * math.pi * 2.0
    sw = math.sin(ph)
    samba_frames.append((fr, {
        'pelvisDY': abs(math.cos(ph)) * 0.09 - 0.04,
        'Pelvis': (0, sw * 0.25, sw * 0.18),
        'Spine': (0, 0, -sw * 0.16),
        'Chest': (0, -sw * 0.22, 0),
        'Hip_L': (max(0, sw) * -0.45, 0, 0), 'Knee_L': (0.24 + max(0, sw) * 0.65, 0, 0),
        'Hip_R': (max(0, -sw) * -0.45, 0, 0), 'Knee_R': (0.24 + max(0, -sw) * 0.65, 0, 0),
        'Shoulder_L': (-1.2 + sw * 0.45, 0, 0.95 + sw * 0.35), 'Elbow_L': (-0.95 + math.cos(ph) * 0.45, 0, 0),
        'Shoulder_R': (-1.2 - sw * 0.45, 0, -0.95 + sw * 0.35), 'Elbow_R': (-0.95 - math.cos(ph) * 0.45, 0, 0),
    }))
build_action('Celebrate_Samba', samba_frames)

build_action('Celebrate_KneeSlide', [
    (0,  {'pelvisDY': 0.04, 'Hip_L': (0.75, 0, 0), 'Knee_L': (0.50, 0, 0), 'Hip_R': (-0.75, 0, 0), 'Knee_R': (0.50, 0, 0), 'Shoulder_L': (-0.5, 0, 0.4), 'Shoulder_R': (0.5, 0, -0.4)}),
    (12, {'pelvisDY': -0.48, 'Pelvis': (-0.22, 0, 0), 'Spine': (-0.18, 0, 0), 'Head': (-0.28, 0, 0), 'Hip_L': (-0.35, 0, 0.14), 'Knee_L': (1.92, 0, 0), 'Hip_R': (-0.35, 0, -0.14), 'Knee_R': (1.92, 0, 0), 'Shoulder_L': (-0.35, 0, 1.38), 'Elbow_L': (-0.42, 0, 0), 'Shoulder_R': (-0.35, 0, -1.38), 'Elbow_R': (-0.42, 0, 0)}),
    (52, {'pelvisDY': -0.48, 'Pelvis': (-0.22, 0, 0), 'Spine': (-0.18, 0, 0), 'Head': (-0.28, 0, 0), 'Hip_L': (-0.35, 0, 0.14), 'Knee_L': (1.92, 0, 0), 'Hip_R': (-0.35, 0, -0.14), 'Knee_R': (1.92, 0, 0), 'Shoulder_L': (-0.35, 0, 1.38), 'Elbow_L': (-0.42, 0, 0), 'Shoulder_R': (-0.35, 0, -1.38), 'Elbow_R': (-0.42, 0, 0)}),
])

air_frames = []
for i in range(9):
    fr = i * 3
    ph = (i / 8) * math.pi * 2.0
    s = math.sin(ph)
    air_frames.append((fr, {
        'pelvisDY': abs(math.cos(ph)) * 0.08,
        'Pelvis': (0, 0, math.sin(ph * 0.5) * 0.22),
        'Spine': (0.20, 0, 0),
        'Hip_L': (s * 0.72, 0, 0), 'Knee_L': (max(0.15, math.sin(ph - 1.0) * 0.9 + 0.25), 0, 0),
        'Hip_R': (-s * 0.72, 0, 0), 'Knee_R': (max(0.15, math.sin(ph + 2.1) * 0.9 + 0.25), 0, 0),
        'Shoulder_L': (0, 0, 1.48), 'Shoulder_R': (0, 0, -1.48),
    }))
build_action('Celebrate_Airplane', air_frames)

build_action('Celebrate_FistPump', [
    (0,  {'pelvisDY': -0.04, 'Spine': (-0.08, 0, 0), 'Head': (-0.18, 0, 0), 'Knee_L': (0.25, 0, 0), 'Knee_R': (0.25, 0, 0), 'Shoulder_L': (-1.55, 0, 0.35), 'Elbow_L': (-1.25, 0, 0), 'Shoulder_R': (-1.55, 0, -0.35), 'Elbow_R': (-1.25, 0, 0)}),
    (12, {'pelvisDY': 0.24,  'Spine': (-0.14, 0, 0), 'Head': (-0.28, 0, 0), 'Knee_L': (0.12, 0, 0), 'Knee_R': (0.12, 0, 0), 'Shoulder_L': (-2.65, 0, 0.35), 'Elbow_L': (-0.75, 0, 0), 'Shoulder_R': (-2.65, 0, -0.35), 'Elbow_R': (-0.75, 0, 0)}),
    (24, {'pelvisDY': -0.04, 'Spine': (-0.08, 0, 0), 'Head': (-0.18, 0, 0), 'Knee_L': (0.25, 0, 0), 'Knee_R': (0.25, 0, 0), 'Shoulder_L': (-1.55, 0, 0.35), 'Elbow_L': (-1.25, 0, 0), 'Shoulder_R': (-1.55, 0, -0.35), 'Elbow_R': (-1.25, 0, 0)}),
])

mate_frames = []
for i in range(9):
    fr = i * 3
    ph = (i / 8) * math.pi * 2.0
    s = math.sin(ph)
    mate_frames.append((fr, {
        'pelvisDY': abs(math.cos(ph)) * 0.055,
        'Spine': (-0.06, s * 0.12, 0),
        'Hip_L': (s * 0.55, 0, 0.04), 'Knee_L': (max(0.18, math.sin(ph - 1.0) * 0.72 + 0.22), 0, 0),
        'Hip_R': (-s * 0.55, 0, -0.04), 'Knee_R': (max(0.18, math.sin(ph + 2.1) * 0.72 + 0.22), 0, 0),
        'Shoulder_R': (-2.25 + s * 0.32, 0, -0.28), 'Elbow_R': (-0.55, 0, 0),
        'Shoulder_L': (0.25 - s * 0.35, 0, 0.22), 'Elbow_L': (-0.95, 0, 0),
    }))
build_action('Celebrate_Mate', mate_frames)

build_action('Dejected', [
    (0,  {'pelvisDY': -0.05, 'Spine': (0.24, 0, 0), 'Head': (0.42, 0, 0), 'Hip_L': (-0.12, 0, 0.08), 'Knee_L': (0.22, 0, 0), 'Hip_R': (-0.12, 0, -0.08), 'Knee_R': (0.22, 0, 0), 'Shoulder_L': (0.15, 0, 0.52), 'Elbow_L': (-1.15, 0, -0.65), 'Shoulder_R': (0.15, 0, -0.52), 'Elbow_R': (-1.15, 0, 0.65)}),
    (30, {'pelvisDY': -0.04, 'Spine': (0.21, 0, 0), 'Head': (0.38, 0.06, 0), 'Hip_L': (-0.12, 0, 0.08), 'Knee_L': (0.20, 0, 0), 'Hip_R': (-0.12, 0, -0.08), 'Knee_R': (0.20, 0, 0), 'Shoulder_L': (0.15, 0, 0.52), 'Elbow_L': (-1.15, 0, -0.65), 'Shoulder_R': (0.15, 0, -0.52), 'Elbow_R': (-1.15, 0, 0.65)}),
    (60, {'pelvisDY': -0.05, 'Spine': (0.24, 0, 0), 'Head': (0.42, 0, 0), 'Hip_L': (-0.12, 0, 0.08), 'Knee_L': (0.22, 0, 0), 'Hip_R': (-0.12, 0, -0.08), 'Knee_R': (0.22, 0, 0), 'Shoulder_L': (0.15, 0, 0.52), 'Elbow_L': (-1.15, 0, -0.65), 'Shoulder_R': (0.15, 0, -0.52), 'Elbow_R': (-1.15, 0, 0.65)}),
])

reset_pose()
bpy.ops.object.mode_set(mode='OBJECT')

tot_polys = 0
for o in ALL_MESH_OBJS:
    np = len(o.data.polygons)
    nv = len(o.data.vertices)
    tot_polys += np
    print(f'  Mesh {o.name:18s}: {nv:4d} verts, {np:4d} polys, mats={[m.name for m in o.data.materials]}')
print(f'TOTAL POLYS (incl. all 5 hidden hairstyles + gloves): {tot_polys}')

bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
bpy.ops.export_scene.gltf(
    filepath=OUT_GLB,
    export_format='GLB',
    export_yup=True,
    export_materials='EXPORT',
    export_normals=True,
    export_texcoords=True,
    export_vertex_color='MATERIAL',
    export_skins=True,
    export_animations=True,
    export_animation_mode='NLA_TRACKS',
    export_bake_animation=True,
    export_anim_single_armature=True,
    export_optimize_animation_size=True,
    export_apply=False,
)

print(f'SUCCESS: Exported AAA Layered CC0 MakeHuman Footballer + 18 NLA Animations -> {OUT_GLB}')
print(f'SUCCESS: Baked smooth 512x512 Jersey Cloth AO -> {OUT_KIT_AO}')
