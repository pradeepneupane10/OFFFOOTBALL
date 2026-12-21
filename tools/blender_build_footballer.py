"""
Blender 4.3 Python Script: Build Sculpted, Multi-Joint Rigged 3D Footballer (.glb & .blend)
Run headless:
    blender --background --python tools/blender_build_footballer.py -- <output_glb> <output_blend>
"""

import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector, Matrix

# Parse CLI args after '--'
argv = sys.argv
if '--' in argv:
    extra = argv[argv.index('--') + 1:]
else:
    extra = []

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
OUT_GLB = extra[0] if len(extra) > 0 else os.path.join(ROOT, 'public', 'assets', 'models', 'footballer.glb')
OUT_BLEND = extra[1] if len(extra) > 1 else os.path.join(ROOT, 'tools', 'footballer.blend')

os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
os.makedirs(os.path.dirname(OUT_BLEND), exist_ok=True)

# === CLEAN SCENE ===
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def make_material(name, base_color, roughness=0.55, metallic=0.04):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Base Color'].default_value = (*base_color, 1.0)
        bsdf.inputs['Roughness'].default_value = roughness
        bsdf.inputs['Metallic'].default_value = metallic
    return mat


MAT_SKIN = make_material('Mat_Skin', (0.85, 0.65, 0.48), roughness=0.58, metallic=0.0)
MAT_HAIR = make_material('Mat_Hair', (0.12, 0.09, 0.07), roughness=0.72, metallic=0.02)
MAT_JERSEY = make_material('Mat_Jersey', (0.12, 0.42, 0.95), roughness=0.62, metallic=0.02)
MAT_TRIM = make_material('Mat_Trim', (0.98, 0.98, 0.98), roughness=0.52, metallic=0.05)
MAT_SHORTS = make_material('Mat_Shorts', (0.08, 0.14, 0.30), roughness=0.68, metallic=0.02)
MAT_SOCKS = make_material('Mat_Socks', (0.12, 0.42, 0.95), roughness=0.74, metallic=0.0)
MAT_BOOT = make_material('Mat_Boot', (0.08, 0.09, 0.12), roughness=0.34, metallic=0.18)
MAT_BOOT_ACCENT = make_material('Mat_BootAccent', (0.0, 0.94, 0.62), roughness=0.32, metallic=0.25)
MAT_GLOVE = make_material('Mat_Glove', (0.96, 0.97, 0.99), roughness=0.45, metallic=0.02)
MAT_EYE_WHITE = make_material('Mat_EyeWhite', (0.96, 0.96, 0.96), roughness=0.20, metallic=0.0)
MAT_EYE_IRIS = make_material('Mat_EyeIris', (0.07, 0.06, 0.05), roughness=0.15, metallic=0.05)
MAT_BACK_NUM = make_material('Mat_BackNumber', (1.0, 1.0, 1.0), roughness=0.55, metallic=0.0)


def create_empty(name, location, parent=None):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_type = 'PLAIN_AXES'
    obj.empty_display_size = 0.08
    obj.location = Vector(location)
    scene.collection.objects.link(obj)
    if parent:
        obj.parent = parent
    return obj


def set_smooth(obj, subsurf_levels=1):
    for poly in obj.data.polygons:
        poly.use_smooth = True
    if subsurf_levels > 0:
        mod = obj.modifiers.new(name='Subsurf', type='SUBSURF')
        mod.levels = subsurf_levels
        mod.render_levels = subsurf_levels
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        bpy.ops.object.modifier_apply(modifier=mod.name)
        obj.select_set(False)


def create_lofted_mesh(name, rings, segments=16, cap_bottom=True, cap_top=True, material=None, parent=None, subsurf=1):
    """
    Create an organic lofted 3D mesh from vertical rings.
    Each ring: (cx, cy, cz, rx, ry)
    """
    bm = bmesh.new()
    ring_verts = []
    for (cx, cy, cz, rx, ry) in rings:
        verts = []
        for s in range(segments):
            ang = (s / segments) * math.pi * 2.0
            vx = cx + math.cos(ang) * rx
            vy = cy + math.sin(ang) * ry
            verts.append(bm.verts.new((vx, vy, cz)))
        ring_verts.append(verts)

    for r in range(len(ring_verts) - 1):
        r0 = ring_verts[r]
        r1 = ring_verts[r + 1]
        for s in range(segments):
            sn = (s + 1) % segments
            bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))

    if cap_bottom and len(ring_verts) > 0:
        bm.faces.new(list(reversed(ring_verts[0])))
    if cap_top and len(ring_verts) > 0:
        bm.faces.new(ring_verts[-1])

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    # Add clean cylindrical UV projection
    uv_layer = bm.loops.layers.uv.new('UVMap')
    zs = [r[2] for r in rings]
    z_min, z_max = min(zs), max(zs)
    z_span = max(0.001, z_max - z_min)
    for face in bm.faces:
        for loop in face.loops:
            co = loop.vert.co
            u = (math.atan2(co.y, co.x) / (2.0 * math.pi)) + 0.5
            v = (co.z - z_min) / z_span
            loop[uv_layer].uv = (u, v)

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(obj)
    if material:
        obj.data.materials.append(material)
    if parent:
        obj.parent = parent
    set_smooth(obj, subsurf_levels=subsurf)
    return obj


def create_ellipsoid(name, center, radii, segs=16, rings=10, material=None, parent=None, rot=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    for v in bm.verts:
        v.co.x *= radii[0]
        v.co.y *= radii[1]
        v.co.z *= radii[2]
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.location = Vector(center)
    obj.rotation_euler = rot
    scene.collection.objects.link(obj)
    if material:
        obj.data.materials.append(material)
    if parent:
        obj.parent = parent
    for p in obj.data.polygons:
        p.use_smooth = True
    return obj


# =============================================================================
# 1. HIERARCHICAL ANATOMICAL JOINT RIG (1.82m tall athlete, facing -Y in Blender -> +Z in Three.js)
# =============================================================================
ROOT_NODE = create_empty('FootballerRoot', (0, 0, 0))
PELVIS = create_empty('Pelvis', (0, 0, 0.95), ROOT_NODE)
SPINE = create_empty('Spine', (0, 0, 0.11), PELVIS)         # world Z = 1.06
CHEST = create_empty('Chest', (0, 0, 0.22), SPINE)          # world Z = 1.28
NECK = create_empty('Neck', (0, 0, 0.22), CHEST)            # world Z = 1.50
HEAD = create_empty('Head', (0, 0, 0.07), NECK)             # world Z = 1.57

# Left (+X) & Right (-X) Arms
SHOULDER_L = create_empty('Shoulder_L', (0.225, 0.0, 0.165), CHEST)   # world Z = 1.445
ELBOW_L = create_empty('Elbow_L', (0.035, 0.0, -0.285), SHOULDER_L)   # world Z = 1.16
HAND_L = create_empty('Hand_L', (0.01, -0.01, -0.265), ELBOW_L)       # world Z = 0.895

SHOULDER_R = create_empty('Shoulder_R', (-0.225, 0.0, 0.165), CHEST)
ELBOW_R = create_empty('Elbow_R', (-0.035, 0.0, -0.285), SHOULDER_R)
HAND_R = create_empty('Hand_R', (-0.01, -0.01, -0.265), ELBOW_R)

# Left (+X) & Right (-X) Legs
HIP_L = create_empty('Hip_L', (0.105, 0.0, -0.03), PELVIS)            # world Z = 0.92
KNEE_L = create_empty('Knee_L', (0.0, 0.0, -0.43), HIP_L)             # world Z = 0.49
ANKLE_L = create_empty('Ankle_L', (0.0, 0.01, -0.39), KNEE_L)         # world Z = 0.10

HIP_R = create_empty('Hip_R', (-0.105, 0.0, -0.03), PELVIS)
KNEE_R = create_empty('Knee_R', (0.0, 0.0, -0.43), HIP_R)
ANKLE_R = create_empty('Ankle_R', (0.0, 0.01, -0.39), KNEE_R)

# =============================================================================
# 2. SCULPTED ATHLETIC TORSO, JERSEY, COLLAR, SHORTS & BACK NUMBER PLATE
# =============================================================================
# Lower Waist / Abs attached to Spine (smooth bridge between shorts & chest!)
create_lofted_mesh(
    'LowerTorso_Jersey',
    rings=[
        (0, 0.00, -0.10, 0.160, 0.115),
        (0, 0.00, -0.02, 0.165, 0.118),
        (0, -0.005, 0.08, 0.174, 0.122),
        (0, -0.008, 0.18, 0.186, 0.128),
    ],
    segments=16, material=MAT_JERSEY, parent=SPINE, subsurf=1
)

# Athletic V-taper Upper Chest & Broad Shoulders (attached to Chest)
create_lofted_mesh(
    'UpperTorso_Jersey',
    rings=[
        (0, -0.005, -0.10, 0.176, 0.124),
        (0, -0.010,  0.00, 0.205, 0.136),
        (0, -0.012,  0.10, 0.232, 0.142),
        (0, -0.008,  0.175, 0.224, 0.126),
        (0,  0.000,  0.220, 0.145, 0.095),
    ],
    segments=18, material=MAT_JERSEY, parent=CHEST, subsurf=1
)

# Sculpted Jersey V-Collar Trim
create_lofted_mesh(
    'Jersey_Collar',
    rings=[
        (0, -0.015, 0.188, 0.094, 0.090),
        (0, -0.010, 0.220, 0.088, 0.082),
        (0, -0.005, 0.236, 0.078, 0.075),
    ],
    segments=16, cap_bottom=False, cap_top=False, material=MAT_TRIM, parent=CHEST, subsurf=1
)

# Athletic Shoulder Trim Stripes (Left & Right)
for side, sx in [('L', 1), ('R', -1)]:
    create_ellipsoid(
        f'Jersey_Stripe_{side}',
        (sx * 0.175, 0.0, 0.195),
        (0.068, 0.028, 0.020),
        segs=10, rings=6, material=MAT_TRIM, parent=CHEST,
        rot=(0, sx * 0.22, 0)
    )

# Crisp Curved Back Jersey Number & Name Plate (+Y is back of jersey in Blender -> -Z in Three.js!)
bm_plate = bmesh.new()
cols, rows = 6, 4
pw, ph = 0.25, 0.26
plate_verts = []
for r in range(rows + 1):
    rv = []
    v_frac = r / rows
    z = -0.03 + v_frac * ph
    for c in range(cols + 1):
        u_frac = c / cols
        x = (u_frac - 0.5) * pw
        # Gentle horizontal curve hugging the athletic back
        y = 0.144 - ((u_frac - 0.5) ** 2) * 0.052
        rv.append(bm_plate.verts.new((x, y, z)))
    plate_verts.append(rv)

uv_p = bm_plate.loops.layers.uv.new('UVMap')
for r in range(rows):
    for c in range(cols):
        f = bm_plate.faces.new((
            plate_verts[r][c],
            plate_verts[r][c + 1],
            plate_verts[r + 1][c + 1],
            plate_verts[r + 1][c],
        ))
        coords = [
            (1.0 - c / cols, r / rows),
            (1.0 - (c + 1) / cols, r / rows),
            (1.0 - (c + 1) / cols, (r + 1) / rows),
            (1.0 - c / cols, (r + 1) / rows),
        ]
        for loop, uv in zip(f.loops, coords):
            loop[uv_p].uv = uv

bmesh.ops.recalc_face_normals(bm_plate, faces=bm_plate.faces)
mesh_plate = bpy.data.meshes.new('BackNumberPlate')
bm_plate.to_mesh(mesh_plate)
bm_plate.free()
obj_plate = bpy.data.objects.new('BackNumberPlate', mesh_plate)
obj_plate.data.materials.append(MAT_BACK_NUM)
obj_plate.parent = CHEST
scene.collection.objects.link(obj_plate)
for p in obj_plate.data.polygons:
    p.use_smooth = True

# Sculpted Pelvis & Athletic Shorts Waist
create_lofted_mesh(
    'Shorts_Pelvis',
    rings=[
        (0, 0.005, -0.10, 0.184, 0.130),
        (0, 0.005, -0.02, 0.188, 0.134),
        (0, 0.000,  0.07, 0.174, 0.124),
        (0, 0.000,  0.12, 0.166, 0.118),
    ],
    segments=16, material=MAT_SHORTS, parent=PELVIS, subsurf=1
)

# =============================================================================
# 3. SCULPTED HEAD, NECK, FACE DETAILS, 5 HAIRSTYLES & BEARD
# =============================================================================
# Athletic Neck
create_lofted_mesh(
    'Neck_Skin',
    rings=[
        (0, 0.0, -0.03, 0.068, 0.066),
        (0, 0.0,  0.03, 0.058, 0.058),
        (0, 0.0,  0.10, 0.056, 0.058),
    ],
    segments=14, material=MAT_SKIN, parent=NECK, subsurf=1
)

# Anatomically Sculpted Head (chin -> jaw -> cheekbones -> brow -> crown)
create_lofted_mesh(
    'Head_Skin',
    rings=[
        (0, -0.020, 0.015, 0.048, 0.055),  # Chin
        (0, -0.012, 0.055, 0.078, 0.088),  # Jawline
        (0, -0.005, 0.105, 0.095, 0.108),  # Cheekbones
        (0,  0.000, 0.155, 0.098, 0.112),  # Forehead/brow
        (0,  0.008, 0.205, 0.088, 0.102),  # Upper cranium
        (0,  0.012, 0.238, 0.055, 0.064),  # Crown
    ],
    segments=18, material=MAT_SKIN, parent=HEAD, subsurf=1
)

# Subtle Sculpted Nose & Ears (adds huge silhouette realism in close-ups/penalties!)
create_ellipsoid('Nose_Skin', (0, -0.108, 0.108), (0.018, 0.024, 0.028), segs=10, rings=8, material=MAT_SKIN, parent=HEAD, rot=(0.25, 0, 0))
create_ellipsoid('Ear_L', (0.096, 0.008, 0.115), (0.016, 0.022, 0.034), segs=10, rings=8, material=MAT_SKIN, parent=HEAD)
create_ellipsoid('Ear_R', (-0.096, 0.008, 0.115), (0.016, 0.022, 0.034), segs=10, rings=8, material=MAT_SKIN, parent=HEAD)

# Expressive Eyes (facing -Y front!)
for side, sx in [('L', 1), ('R', -1)]:
    create_ellipsoid(f'EyeWhite_{side}', (sx * 0.036, -0.094, 0.132), (0.016, 0.010, 0.012), segs=10, rings=8, material=MAT_EYE_WHITE, parent=HEAD)
    create_ellipsoid(f'EyeIris_{side}', (sx * 0.036, -0.101, 0.132), (0.009, 0.006, 0.009), segs=8, rings=6, material=MAT_EYE_IRIS, parent=HEAD)

# --- 5 Sculpted Hairstyles (toggleable per Legend in Three.js!) ---
# 1) Hair_Short (Classic athletic fade: Ramos, Van Dijk, Mbappe, Rooney)
create_lofted_mesh(
    'Hair_Short',
    rings=[
        (0, 0.016, 0.135, 0.099, 0.106),
        (0, 0.010, 0.175, 0.104, 0.116),
        (0, 0.008, 0.218, 0.094, 0.108),
        (0, 0.010, 0.248, 0.058, 0.068),
    ],
    segments=16, material=MAT_HAIR, parent=HEAD, subsurf=1
)

# 2) Hair_Wavy (Swept medium athletic hair: Messi, Buffon, Maldini, Kaka, Modric)
create_lofted_mesh(
    'Hair_Wavy',
    rings=[
        (0, 0.026, 0.115, 0.108, 0.112),
        (0, 0.014, 0.165, 0.112, 0.124),
        (0, 0.006, 0.215, 0.104, 0.118),
        (0, 0.010, 0.256, 0.068, 0.076),
    ],
    segments=16, material=MAT_HAIR, parent=HEAD, subsurf=1
)

# 3) Hair_Spiky (Sculpted modern crest: C. Ronaldo, Neymar Jr, Bellingham)
hair_spiky_group = create_empty('Hair_Spiky', (0, 0, 0), HEAD)
create_lofted_mesh(
    'Hair_Spiky_Base',
    rings=[
        (0, 0.018, 0.145, 0.098, 0.108),
        (0, 0.008, 0.190, 0.104, 0.118),
        (0, -0.006, 0.238, 0.088, 0.106),
        (0, -0.018, 0.272, 0.052, 0.074),
    ],
    segments=16, material=MAT_HAIR, parent=hair_spiky_group, subsurf=1
)
create_ellipsoid('Hair_Spiky_Crest', (0, -0.032, 0.242), (0.048, 0.072, 0.042), segs=12, rings=8, material=MAT_HAIR, parent=hair_spiky_group, rot=(-0.28, 0, 0))

# 4) Hair_Long (Flowing legends hair: Ronaldinho, Puyol, Pirlo, Ibrahimovic, Haaland)
hair_long_group = create_empty('Hair_Long', (0, 0, 0), HEAD)
create_lofted_mesh(
    'Hair_Long_Top',
    rings=[
        (0, 0.025, 0.130, 0.108, 0.115),
        (0, 0.014, 0.180, 0.112, 0.124),
        (0, 0.010, 0.228, 0.102, 0.115),
        (0, 0.012, 0.256, 0.064, 0.072),
    ],
    segments=16, material=MAT_HAIR, parent=hair_long_group, subsurf=1
)
create_lofted_mesh(
    'Hair_Long_BackFlow',
    rings=[
        (0, 0.095, -0.015, 0.098, 0.058),
        (0, 0.082,  0.065, 0.108, 0.068),
        (0, 0.062,  0.145, 0.112, 0.078),
        (0, 0.040,  0.195, 0.102, 0.075),
    ],
    segments=14, material=MAT_HAIR, parent=hair_long_group, subsurf=1
)

# 5) Hair_Afro (Full curly volume: Marcelo, Salah, Gullit-style)
create_ellipsoid('Hair_Afro', (0, 0.016, 0.195), (0.142, 0.142, 0.122), segs=16, rings=12, material=MAT_HAIR, parent=HEAD)

# Optional Sculpted Beard (Messi, Sergio Ramos, Van Dijk, Pirlo, Salah)
create_lofted_mesh(
    'FacialHair_Beard',
    rings=[
        (0, -0.025, 0.008, 0.050, 0.058),
        (0, -0.022, 0.048, 0.082, 0.092),
        (0, -0.020, 0.082, 0.088, 0.092),
    ],
    segments=14, material=MAT_HAIR, parent=HEAD, subsurf=1
)

# =============================================================================
# 4. SCULPTED ARMS, JERSEY SLEEVES, HANDS & GOALKEEPER GLOVES
# =============================================================================
for side, sx, sh_node, el_node, ha_node in [
    ('L', 1, SHOULDER_L, ELBOW_L, HAND_L),
    ('R', -1, SHOULDER_R, ELBOW_R, HAND_R),
]:
    # Rounded shoulder cap + jersey sleeve
    create_lofted_mesh(
        f'Sleeve_{side}',
        rings=[
            (sx * 0.020, 0, -0.155, 0.064, 0.064),
            (sx * 0.012, 0, -0.075, 0.068, 0.068),
            (sx * 0.002, 0,  0.005, 0.074, 0.074),
            (-sx * 0.01, 0,  0.048, 0.062, 0.062),
        ],
        segments=14, material=MAT_JERSEY, parent=sh_node, subsurf=1
    )
    # Muscular upper arm skin below sleeve to elbow
    create_lofted_mesh(
        f'UpperArm_{side}',
        rings=[
            (sx * 0.032, 0, -0.295, 0.048, 0.048),
            (sx * 0.026, 0, -0.215, 0.054, 0.056),
            (sx * 0.020, 0, -0.135, 0.056, 0.056),
        ],
        segments=12, material=MAT_SKIN, parent=sh_node, subsurf=1
    )
    # Smooth elbow sphere joint + tapered forearm
    create_lofted_mesh(
        f'Forearm_{side}',
        rings=[
            (sx * 0.010, -0.010, -0.265, 0.036, 0.036),
            (sx * 0.006, -0.005, -0.135, 0.045, 0.046),
            (0.0,         0.000,  0.018, 0.048, 0.048),
        ],
        segments=12, material=MAT_SKIN, parent=el_node, subsurf=1
    )
    # Sculpted Hand (for outfielders)
    create_ellipsoid(f'HandMesh_{side}', (0, -0.005, -0.050), (0.034, 0.026, 0.058), segs=10, rings=8, material=MAT_SKIN, parent=ha_node)
    # Padded Goalkeeper Glove (shown ONLY for GKs!)
    create_ellipsoid(f'GKGlove_{side}', (0, -0.006, -0.058), (0.048, 0.036, 0.072), segs=12, rings=8, material=MAT_GLOVE, parent=ha_node)

# =============================================================================
# 5. SCULPTED MUSCULAR LEGS, SHORTS CUFFS, HIGH SOCKS & MODERN FOOTBALL BOOTS
# =============================================================================
for side, sx, hip_node, knee_node, ankle_node in [
    ('L', 1, HIP_L, KNEE_L, ANKLE_L),
    ('R', -1, HIP_R, KNEE_R, ANKLE_R),
]:
    # Shorts Leg Cuff (moves naturally with each thigh!)
    create_lofted_mesh(
        f'ShortsLeg_{side}',
        rings=[
            (0, 0.00, -0.215, 0.094, 0.096),
            (0, 0.00, -0.110, 0.098, 0.102),
            (0, 0.00,  0.025, 0.102, 0.106),
        ],
        segments=14, material=MAT_SHORTS, parent=hip_node, subsurf=1
    )
    # Athletic Quad / Thigh Skin to Knee
    create_lofted_mesh(
        f'Thigh_{side}',
        rings=[
            (0,  0.000, -0.440, 0.062, 0.064),
            (0, -0.006, -0.320, 0.072, 0.078),
            (0, -0.005, -0.195, 0.084, 0.088),
        ],
        segments=14, material=MAT_SKIN, parent=hip_node, subsurf=1
    )
    # Knee cap & upper shin skin
    create_lofted_mesh(
        f'KneeSkin_{side}',
        rings=[
            (0, 0.005, -0.085, 0.056, 0.058),
            (0, 0.000,  0.018, 0.062, 0.064),
        ],
        segments=12, material=MAT_SKIN, parent=knee_node, subsurf=1
    )
    # Top Sock Fold Trim Stripe
    create_lofted_mesh(
        f'SockTrim_{side}',
        rings=[
            (0, 0.006, -0.115, 0.062, 0.064),
            (0, 0.005, -0.075, 0.061, 0.063),
        ],
        segments=14, material=MAT_TRIM, parent=knee_node, subsurf=1
    )
    # Sculpted Calf + High Football Sock + Shin-Guard Contour
    create_lofted_mesh(
        f'ShinSock_{side}',
        rings=[
            (0,  0.008, -0.395, 0.044, 0.048),  # Ankle
            (0,  0.012, -0.270, 0.052, 0.058),  # Lower calf
            (0,  0.016, -0.165, 0.064, 0.072),  # Muscular calf bulge
            (0,  0.008, -0.105, 0.061, 0.064),  # Below sock trim
        ],
        segments=14, material=MAT_SOCKS, parent=knee_node, subsurf=1
    )
    # Modern Sculpted Football Boot (oriented forward toward -Y!)
    boot_rings = [
        (0,  0.055, -0.058, 0.048, 0.042),  # Heel counter
        (0,  0.000, -0.062, 0.050, 0.044),  # Midfoot
        (0, -0.070, -0.068, 0.052, 0.036),  # Forefoot
        (0, -0.145, -0.074, 0.046, 0.026),  # Toe box
        (0, -0.175, -0.080, 0.030, 0.016),  # Boot tip
    ]
    # Build boot oriented along Y by rotating loft!
    bm_boot = bmesh.new()
    segs = 14
    rverts = []
    for (bx, by, bz, rx, rz) in boot_rings:
        ring = []
        for s in range(segs):
            a = (s / segs) * math.pi * 2.0
            vx = bx + math.cos(a) * rx
            vz = bz + math.sin(a) * rz
            # Flatten bottom soleplate at z = -0.095
            if vz < -0.094:
                vz = -0.094
            ring.append(bm_boot.verts.new((vx, by, vz)))
        rverts.append(ring)
    for r in range(len(rverts) - 1):
        for s in range(segs):
            sn = (s + 1) % segs
            bm_boot.faces.new((rverts[r][s], rverts[r][sn], rverts[r + 1][sn], rverts[r + 1][s]))
    bm_boot.faces.new(list(reversed(rverts[0])))
    bm_boot.faces.new(rverts[-1])
    bmesh.ops.recalc_face_normals(bm_boot, faces=bm_boot.faces)
    m_boot = bpy.data.meshes.new(f'Boot_{side}')
    bm_boot.to_mesh(m_boot)
    bm_boot.free()
    obj_boot = bpy.data.objects.new(f'Boot_{side}', m_boot)
    obj_boot.data.materials.append(MAT_BOOT)
    obj_boot.parent = ankle_node
    scene.collection.objects.link(obj_boot)
    set_smooth(obj_boot, subsurf_levels=1)

    # Contrasting Soleplate & Cleat Accent Stripe
    create_ellipsoid(
        f'BootAccent_{side}',
        (0, -0.055, -0.094),
        (0.046, 0.112, 0.010),
        segs=10, rings=6, material=MAT_BOOT_ACCENT, parent=ankle_node
    )

# =============================================================================
# 6. SAVE .BLEND FILE & EXPORT OPTIMIZED .GLB FOR THREE.JS
# =============================================================================
bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)

bpy.ops.export_scene.gltf(
    filepath=OUT_GLB,
    export_format='GLB',
    export_yup=True,
    export_materials='EXPORT',
    export_normals=True,
    export_texcoords=True,
    export_apply=True,
)

print(f'SUCCESS: Exported {OUT_GLB} and {OUT_BLEND}')
