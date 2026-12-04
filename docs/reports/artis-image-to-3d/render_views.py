# Blender headless: import a GLB, report mesh statistics, render front / three-quarter / side.
# usage: Blender -b --factory-startup -P render_views.py -- <in.glb> <out_prefix> [engine]
import bpy, bmesh, sys, math, json
from mathutils import Vector
argv = sys.argv[sys.argv.index("--") + 1:]
src, prefix = argv[0], argv[1]
engine = argv[2] if len(argv) > 2 else "BLENDER_EEVEE"
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
dg = bpy.context.evaluated_depsgraph_get()
stats = {"objects": len(meshes), "faces": 0, "tris": 0, "verts": 0, "non_manifold_edges": 0, "boundary_edges": 0, "textures": []}
lo = Vector((1e9,) * 3); hi = Vector((-1e9,) * 3)
for o in meshes:
    bm = bmesh.new(); bm.from_object(o, dg); bm.transform(o.matrix_world)
    # glTF import splits vertices along UV/normal seams; weld coincident vertices so edge counts reflect topology
    stats["split_verts"] = stats.get("split_verts", 0) + len(bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    stats["faces"] += len(bm.faces); stats["verts"] += len(bm.verts)
    stats["tris"] += sum(len(f.verts) - 2 for f in bm.faces)
    for e in bm.edges:
        n = len(e.link_faces)
        if n == 1: stats["boundary_edges"] += 1
        elif n != 2: stats["non_manifold_edges"] += 1
    for v in bm.verts:
        for i in range(3):
            lo[i] = min(lo[i], v.co[i]); hi[i] = max(hi[i], v.co[i])
    bm.free()
for img in bpy.data.images:
    if img.size[0]: stats["textures"].append({"name": img.name, "size": list(img.size)})
stats["bbox_m"] = [round(hi[i] - lo[i], 4) for i in range(3)]
print("STATS " + json.dumps(stats))
scene = bpy.context.scene
scene.render.engine = engine
scene.render.resolution_x = scene.render.resolution_y = 768
scene.render.film_transparent = False
world = bpy.data.worlds.new("w"); scene.world = world
world.use_nodes = True; world.node_tree.nodes["Background"].inputs[0].default_value = (0.05, 0.05, 0.055, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 1.0
center = (lo + hi) / 2; size = max(hi - lo)
for name, rot, energy in (("key", (math.radians(50), 0, math.radians(30)), 3.5), ("fill", (math.radians(60), 0, math.radians(-120)), 1.2), ("top", (0, 0, 0), 1.0)):
    l = bpy.data.lights.new(name, "SUN"); l.energy = energy
    ob = bpy.data.objects.new(name, l); ob.rotation_euler = rot; scene.collection.objects.link(ob)
cam_d = bpy.data.cameras.new("cam"); cam_d.type = "ORTHO"; cam_d.ortho_scale = size * 1.15
cam = bpy.data.objects.new("cam", cam_d); scene.collection.objects.link(cam); scene.camera = cam
# glTF +Y up becomes Blender +Z up, glTF front (+Z) becomes Blender -Y.
for view, az in (("front", 0), ("threequarter", 45), ("side", 90)):
    a = math.radians(az)
    cam.location = center + Vector((math.sin(a), -math.cos(a), 0.15)) * size * 3
    direction = center - cam.location
    cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = f"{prefix}_{view}.png"
    bpy.ops.render.render(write_still=True)
print("RENDERED " + prefix)
