# Blender-only baseline (route d), second subject: the DM-1193 concept "stylised brass servo-skull desk lantern".
# bpy only: lathe (screw) for the base and lantern cage, bmesh skull from a deformed sphere + boolean eye sockets,
# torus/cylinder details, a bent tube handle, emissive glass. Units: metres, total height ~0.30 m.
# usage: Blender -b --factory-startup -P baseline_lantern.py -- <out.glb> <out.blend>
import bpy, bmesh, sys, math
from mathutils import Vector
out_glb, out_blend = sys.argv[sys.argv.index("--") + 1:][:2]
bpy.ops.wm.read_factory_settings(use_empty=True)

def mat(name, rgb, rough, metal, emit=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*rgb, 1); b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit:
        b.inputs["Emission Color"].default_value = (*rgb, 1); b.inputs["Emission Strength"].default_value = emit
    return m
M = {"brass": mat("brass", (0.80, 0.58, 0.25), 0.3, 1.0), "iron": mat("iron", (0.12, 0.11, 0.10), 0.45, 1.0),
     "glass": mat("glass", (1.0, 0.62, 0.18), 0.2, 0.0, 6.0), "bone": mat("skullbrass", (0.72, 0.52, 0.24), 0.35, 1.0),
     "wood": mat("grip", (0.15, 0.07, 0.03), 0.5, 0.0), "eye": mat("eye", (1.0, 0.55, 0.1), 0.2, 0.0, 12.0)}

def put(o, m):
    if o.name not in bpy.context.scene.collection.objects: bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(M[m]); return o

def lathe(name, prof, m, steps=48):
    me = bpy.data.meshes.new(name); me.from_pydata([(r, 0, z) for r, z in prof], [(i, i + 1) for i in range(len(prof) - 1)], [])
    o = put(bpy.data.objects.new(name, me), m)
    s = o.modifiers.new("lathe", "SCREW"); s.steps = s.render_steps = steps; s.use_merge_vertices = True; s.use_normal_calculate = True
    return o

def cyl(r, d, z, m, verts=32, x=0.0, y=0.0, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=d, location=(x, y, z), rotation=rot)
    return put(bpy.context.object, m)

def torus(R, r, z, m, rot=(0, 0, 0), loc=None):
    bpy.ops.mesh.primitive_torus_add(major_radius=R, minor_radius=r, location=loc or (0, 0, z), rotation=rot, major_segments=48, minor_segments=12)
    return put(bpy.context.object, m)

# base: stepped iron plinth with a brass rim and rivets
lathe("base", [(0, 0), (0.075, 0), (0.078, 0.004), (0.078, 0.014), (0.072, 0.018), (0.066, 0.02), (0.066, 0.034),
               (0.058, 0.04), (0.05, 0.046), (0, 0.046)], "iron")
torus(0.074, 0.004, 0.016, "brass"); torus(0.062, 0.003, 0.038, "brass")
for i in range(10):
    a = 2 * math.pi * i / 10
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.004, location=(math.cos(a) * 0.068, math.sin(a) * 0.068, 0.027), segments=12, ring_count=6)
    put(bpy.context.object, "brass")
# lantern: brass collars, emissive glass barrel, vertical iron cage bars
lathe("collar_lo", [(0, 0.046), (0.05, 0.046), (0.05, 0.056), (0.046, 0.06), (0, 0.06)], "brass")
lathe("glass", [(0, 0.06), (0.04, 0.06), (0.042, 0.09), (0.04, 0.12), (0, 0.12)], "glass")
lathe("collar_hi", [(0, 0.12), (0.048, 0.12), (0.048, 0.13), (0.04, 0.136), (0, 0.136)], "brass")
for i in range(8):
    a = 2 * math.pi * i / 8 + math.pi / 8
    cyl(0.0035, 0.062, 0.09, "iron", 8, math.cos(a) * 0.0435, math.sin(a) * 0.0435)
torus(0.044, 0.003, 0.09, "iron")
# skull: cranium sphere squashed, jaw block, brow plate, eye sockets cut by boolean, glowing eyes
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.06, location=(0, 0, 0.19), segments=48, ring_count=24)
sk = put(bpy.context.object, "bone"); sk.scale = (0.9, 1.0, 0.92)
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, -0.022, 0.148)); jaw = put(bpy.context.object, "bone")
jaw.scale = (0.07, 0.05, 0.03); bv = jaw.modifiers.new("bev", "BEVEL"); bv.width = 0.008; bv.segments = 3
cutters = []
for x in (-0.022, 0.022):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.016, location=(x, -0.05, 0.185)); cutters.append(bpy.context.object)
bpy.ops.mesh.primitive_cone_add(radius1=0.008, radius2=0, depth=0.02, location=(0, -0.056, 0.162), rotation=(math.radians(-90), 0, 0)); cutters.append(bpy.context.object)
for c in cutters:
    b = sk.modifiers.new("cut", "BOOLEAN"); b.object = c; b.operation = "DIFFERENCE"; b.solver = "EXACT"
for x in (-0.022, 0.022):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.011, location=(x, -0.042, 0.185), segments=24, ring_count=12)
    put(bpy.context.object, "eye")
# teeth row
for i in range(8):
    bpy.ops.mesh.primitive_cube_add(size=1, location=(-0.0175 + i * 0.005, -0.046, 0.158)); t = put(bpy.context.object, "bone"); t.scale = (0.0042, 0.004, 0.009)
# augmetics: brass cranial plate band, ear gear rings, ocular lens on the right eye, side pipe
torus(0.055, 0.004, 0.2, "brass", rot=(math.radians(90), 0, math.radians(90)), loc=(0, 0, 0.2))
torus(0.052, 0.0035, 0.215, "brass")
for x in (-0.055, 0.055):
    torus(0.018, 0.005, 0, "iron", rot=(0, math.radians(90), 0), loc=(x, 0, 0.19))
    cyl(0.012, 0.01, 0.19, "brass", 24, x, 0, (0, math.radians(90), 0))
cyl(0.014, 0.03, 0.19, "brass", 24, 0.036, -0.055, (math.radians(90), 0, 0)); torus(0.013, 0.003, 0, "iron", rot=(math.radians(90), 0, 0), loc=(0.036, -0.07, 0.19))
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.009, location=(0.036, -0.071, 0.19)); put(bpy.context.object, "eye")
curve = bpy.data.curves.new("pipe", "CURVE"); curve.dimensions = "3D"; curve.bevel_depth = 0.005; curve.bevel_resolution = 3
sp = curve.splines.new("BEZIER"); sp.bezier_points.add(2)
for p, co in zip(sp.bezier_points, [(-0.058, -0.01, 0.17), (-0.07, -0.03, 0.13), (-0.045, -0.03, 0.1)]):
    p.co = co; p.handle_left_type = p.handle_right_type = "AUTO"
pipe = bpy.data.objects.new("pipe", curve); bpy.context.scene.collection.objects.link(pipe); pipe.data.materials.append(M["iron"])
# handle: brass U-bracket with a dark grip
for x in (-0.03, 0.03):
    cyl(0.004, 0.05, 0.265, "brass", 12, x, 0)
cyl(0.009, 0.064, 0.29, "wood", 24, 0, 0, (0, math.radians(90), 0))
for x in (-0.033, 0.033):
    cyl(0.011, 0.006, 0.29, "brass", 24, x, 0, (0, math.radians(90), 0))
# finish
for c in cutters: c.hide_render = True
bpy.context.view_layer.update()
keep = [o for o in bpy.context.scene.objects if o not in cutters]
bpy.ops.object.select_all(action="DESELECT")
for o in keep: o.select_set(True)
bpy.context.view_layer.objects.active = sk
bpy.ops.object.convert(target="MESH")
for c in cutters: bpy.data.objects.remove(c)
bpy.ops.object.shade_auto_smooth(angle=math.radians(35))
for o in list(bpy.context.scene.objects): o.select_set(True)
bpy.context.view_layer.objects.active = sk
bpy.ops.object.join(); j = bpy.context.object; j.name = "servo_skull_lantern_blender_only"
bpy.context.scene.cursor.location = (0, 0, 0); bpy.ops.object.origin_set(type="ORIGIN_CURSOR")
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
bpy.ops.wm.save_as_mainfile(filepath=out_blend)
bpy.ops.export_scene.gltf(filepath=out_glb, export_format="GLB")
print("EXPORTED", out_glb, len(j.data.polygons), "faces")
