# Blender-only baseline (route d): model "Brighella on a pedestal" from the reference image with bpy only.
# Technique: lathe (screw modifier, 4 steps = square plan) for the pedestal, skin-modifier skeletons + subdivision
# for the figure, a flared cylinder for the coat, primitive head/mask/hat. Units: metres, total height 0.25 m.
# usage: Blender -b --factory-startup -P baseline_brighella.py -- <out.glb> <out.blend>
import bpy, bmesh, sys, math
from mathutils import Vector
out_glb, out_blend = sys.argv[sys.argv.index("--") + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)
S = 0.25  # metres per unit (reference height 1.0)

def mat(name, rgb, rough=0.55, metal=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*rgb, 1); b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    return m
M = {k: mat(k, *v) for k, v in {
    "wood": ((0.20, 0.07, 0.035), 0.35), "grass": ((0.12, 0.30, 0.12), 0.8), "coat": ((0.33, 0.12, 0.05), 0.6),
    "vest": ((0.45, 0.20, 0.07), 0.5), "linen": ((0.80, 0.80, 0.76), 0.7), "stocking": ((0.10, 0.30, 0.14), 0.6),
    "shoe": ((0.45, 0.20, 0.08), 0.5), "skin": ((0.80, 0.56, 0.45), 0.5), "black": ((0.02, 0.02, 0.02), 0.4),
    "hat": ((0.75, 0.25, 0.10), 0.6), "sash": ((0.15, 0.45, 0.60), 0.5)}.items()}

def link(obj, m):
    bpy.context.scene.collection.objects.link(obj); obj.data.materials.append(M[m]); return obj

def mesh_obj(name, verts, edges=(), faces=()):
    me = bpy.data.meshes.new(name); me.from_pydata([Vector(v) * S for v in verts], edges, faces); me.update()
    return bpy.data.objects.new(name, me)

def lathe(name, profile, m, steps=4, rot=45):
    # profile: (r, z) pairs bottom->top; screw with 4 steps makes a square plan, rotated 45 deg to face the camera
    o = mesh_obj(name, [(r * math.sqrt(2), 0, z) for r, z in profile], [(i, i + 1) for i in range(len(profile) - 1)])
    link(o, m)
    sc = o.modifiers.new("lathe", "SCREW"); sc.steps = sc.render_steps = steps; sc.use_merge_vertices = True
    sc.use_normal_calculate = True
    o.rotation_euler.z = math.radians(rot)
    return o

# --- pedestal: ogee-profiled square block in walnut, green grass slab on top
prof = [(0.0, 0.0), (0.235, 0.0), (0.235, 0.05), (0.215, 0.06), (0.215, 0.075)]
for i in range(9):  # ogee: bulge out then in, z 0.075 -> 0.24
    t = i / 8; prof.append((0.195 + 0.03 * math.sin(math.pi * t) - 0.04 * t, 0.075 + 0.165 * t))
prof += [(0.17, 0.25), (0.175, 0.27), (0.175, 0.29), (0.15, 0.30), (0.0, 0.30)]
lathe("pedestal", prof, "wood")
lathe("grass", [(0.0, 0.30), (0.155, 0.30), (0.155, 0.325), (0.0, 0.325)], "grass")

def skin(name, pts, radii, edges, m, subsurf=2):
    o = mesh_obj(name, pts, edges); link(o, m)
    o.modifiers.new("skin", "SKIN")
    for v, r in zip(o.data.skin_vertices[0].data, radii):
        v.radius = (r * S, r * S)
    o.data.skin_vertices[0].data[0].use_root = True
    sub = o.modifiers.new("sub", "SUBSURF"); sub.levels = sub.render_levels = subsurf
    bpy.context.view_layer.objects.active = o
    return o

# --- legs (green stockings) and shoes; figure's weight on its left leg (image right)
for side, x, knee in (("L", 0.045, (0.04, 0.0, 0.47)), ("R", -0.035, (-0.03, -0.01, 0.47))):
    skin("stocking" + side, [(x, 0.0, 0.335), knee, (x * 0.9, 0.0, 0.53)], [0.020, 0.024, 0.03], [(0, 1), (1, 2)], "stocking")
    skin("shoe" + side, [(x - 0.005, 0.03, 0.335), (x, -0.045, 0.335)], [0.022, 0.018], [(0, 1)], "shoe", 1)

# --- white breeches (puffed), sash and vest
skin("breeches", [(0.0, 0.0, 0.65), (0.0, 0.0, 0.58), (-0.035, 0.0, 0.50), (0.045, 0.0, 0.50)],
     [0.065, 0.07, 0.045, 0.045], [(0, 1), (1, 2), (1, 3)], "linen")
skin("sash", [(-0.06, 0.0, 0.645), (0.06, 0.0, 0.645)], [0.03, 0.03], [(0, 1)], "sash", 1)
skin("vest", [(0.0, 0.0, 0.66), (0.0, 0.0, 0.80)], [0.06, 0.065], [(0, 1)], "vest")

# --- coat: open flared shell from the shoulders to mid-thigh, plus arms
coat = bpy.data.meshes.new("coat"); bm = bmesh.new()
rings = [(0.885, 0.03), (0.865, 0.065), (0.83, 0.08), (0.74, 0.085), (0.64, 0.10), (0.56, 0.12), (0.50, 0.13)]
seg = 24; open_front = 3  # leave the front segments open so the vest shows
for z, r in rings:
    for i in range(seg):
        a = 2 * math.pi * i / seg - math.pi / 2
        bm.verts.new(Vector((math.cos(a) * r, math.sin(a) * r * 0.8 + (0.02 if z < 0.7 else 0), z)) * S)
bm.verts.ensure_lookup_table()
for j in range(len(rings) - 1):
    for i in range(seg):
        if i in range(-open_front % seg, seg) or i < open_front:
            if i < open_front or i >= seg - open_front: continue
        a, b = j * seg + i, j * seg + (i + 1) % seg
        bm.faces.new((bm.verts[a], bm.verts[b], bm.verts[b + seg], bm.verts[a + seg]))
bm.to_mesh(coat); bm.free()
co = link(bpy.data.objects.new("coat", coat), "coat")
co.modifiers.new("solid", "SOLIDIFY").thickness = 0.006
cs = co.modifiers.new("sub", "SUBSURF"); cs.levels = cs.render_levels = 2

# arms: figure's right arm hangs out holding the mask/hat, left arm bent with hand on the hip
skin("armR", [(-0.07, 0.0, 0.85), (-0.12, -0.02, 0.73), (-0.16, -0.06, 0.63)], [0.03, 0.027, 0.026], [(0, 1), (1, 2)], "coat")
skin("armL", [(0.07, 0.0, 0.85), (0.115, 0.02, 0.75), (0.075, -0.01, 0.685)], [0.03, 0.027, 0.025], [(0, 1), (1, 2)], "coat")
skin("handR", [(-0.17, -0.06, 0.61), (-0.18, -0.07, 0.585)], [0.015, 0.013], [(0, 1)], "skin", 1)
skin("handL", [(0.065, -0.005, 0.67), (0.05, -0.01, 0.665)], [0.014, 0.012], [(0, 1)], "skin", 1)

# held mask (black) and floppy red hat
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.035 * S, location=Vector((-0.19, -0.07, 0.57)) * S)
mk = bpy.context.object; mk.scale = (1, 0.45, 1.25); mk.data.materials.append(M["black"])
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.03 * S, location=Vector((-0.15, -0.09, 0.55)) * S)
ht = bpy.context.object; ht.scale = (1, 0.7, 1.3); ht.rotation_euler = (0.2, 0.5, 0.3); ht.data.materials.append(M["hat"])

# --- neck, bald head, black half-mask and beard
skin("neck", [(0.0, 0.0, 0.86), (0.0, -0.005, 0.90)], [0.022, 0.02], [(0, 1)], "skin", 1)
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.042 * S, location=Vector((0.0, -0.005, 0.95)) * S, segments=32, ring_count=16)
hd = bpy.context.object; hd.scale = (0.9, 1.0, 1.15); hd.data.materials.append(M["skin"])
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.043 * S, location=Vector((0.0, -0.014, 0.957)) * S, segments=32, ring_count=16)
fm = bpy.context.object; fm.scale = (0.85, 0.8, 0.6); fm.data.materials.append(M["black"])
skin("beard", [(0.0, -0.03, 0.93), (0.0, -0.04, 0.88), (0.0, -0.035, 0.84)], [0.022, 0.018, 0.008], [(0, 1), (1, 2)], "black", 1)

# --- finish: apply modifiers, smooth shade, origin at the base centre, export
for o in list(bpy.context.scene.objects):
    bpy.context.view_layer.objects.active = o; o.select_set(True)
bpy.ops.object.convert(target="MESH")
bpy.ops.object.shade_smooth()
bpy.ops.object.join()
j = bpy.context.object; j.name = "brighella_blender_only"
bpy.context.scene.cursor.location = (0, 0, 0); bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
bpy.ops.wm.save_as_mainfile(filepath=out_blend)
bpy.ops.export_scene.gltf(filepath=out_glb, export_format="GLB", use_selection=False)
print("EXPORTED", out_glb, len(j.data.polygons), "faces")
