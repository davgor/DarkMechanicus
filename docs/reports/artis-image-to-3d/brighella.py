"""DM-1194: original Blender-only interpretation of the CC0 Brighella reference.
Build: Blender -b --factory-startup -t 4 -P brighella.py -- build <glb>
Check: Blender -b --factory-startup -t 4 -P brighella.py -- inspect <glb> <view-dir>
"""
import bmesh
import bpy
from array import array
from datetime import datetime, timezone
from math import cos, sin, pi, copysign
from mathutils import Vector
import json
from pathlib import Path
import sys
from time import perf_counter

PALETTE = {
    'walnut glaze': ((.27, .117, .067), .30), 'turf': ((.29, .37, .24), .68),
    'russet coat': ((.51, .259, .139), .49), 'waistcoat': ((.66, .341, .147), .44),
    'gilt trim': ((.73, .487, .214), .34), 'linen': ((.83, .79, .699), .61),
    'stockings': ((.271, .363, .228), .58), 'shoes': ((.54, .27, .117), .48),
    'porcelain skin': ((.773, .534, .385), .45), 'charcoal mask': ((.137, .129, .119), .47),
    'terracotta cap': ((.62, .219, .113), .49), 'teal sash': ((.229, .436, .444), .53),
}
ATLAS_SIZE = 1024
CELL = ATLAS_SIZE // 4
UV_NAME = 'Paint atlas'
S = .29


def surface_atlas():
    # Paint swatches in linear RGB. The PNG conversion encodes these as sRGB;
    # the source photograph supplies proportions and palette cues, not pixels.
    image = bpy.data.images.new('Brighella painted ceramic and wood', ATLAS_SIZE, ATLAS_SIZE, alpha=False)
    rgb = [(tuple(c ** 2.2 for c in tint), rough) for tint, rough in PALETTE.values()]
    pixels = array('f')
    for y in range(ATLAS_SIZE):
        for x in range(ATLAS_SIZE):
            cell = 4 * (y // CELL) + x // CELL
            tint = rgb[cell % len(rgb)][0]
            u, v = (x % CELL) / CELL, (y % CELL) / CELL
            grain = sin(71 * u + 12 * sin(10 * v)) * sin(48 * v - 19 * u)
            if cell == 0:
                grain = sin(138 * v + 4 * sin(9 * u) + 2 * sin(17 * u + 8 * v))
            elif cell in (2, 3, 5, 6):
                grain = .55 * sin(176 * u) * sin(166 * v) + .45 * grain
            mottling = .96 + .12 * sin(18 * u + 3 * sin(11 * v)) * sin(21 * v + u) + .10 * grain
            pixels.extend((tint[0] * mottling, tint[1] * mottling, tint[2] * mottling, 1))
    image.pixels.foreach_set(pixels)
    image.pack()
    materials = {}
    for name, (_, rough) in PALETTE.items():
        material = bpy.data.materials.new(name)
        material.use_nodes = True
        nodes = material.node_tree.nodes
        shader = nodes.get('Principled BSDF')
        shader.inputs['Roughness'].default_value = rough
        painted = nodes.new('ShaderNodeTexImage')
        painted.image = image
        material.node_tree.links.new(painted.outputs['Color'], shader.inputs['Base Color'])
        materials[name] = material
    return materials


def build(output):
    materials = surface_atlas()
    slots = {name: i for i, name in enumerate(materials)}

    def finish(obj, name, key):
        obj.name = name
        obj.data.materials.append(materials[key])
        cell = slots[key]
        layer = obj.data.uv_layers.active
        # Blender joins by UV layer name, not by layer index.
        layer.name = UV_NAME
        for uv in layer.uv:
            u, v = uv.vector
            uv.vector = ((cell % 4 + .035 + .93 * u) / 4, (cell // 4 + .035 + .93 * v) / 4)
        for poly in obj.data.polygons:
            poly.use_smooth = len(poly.vertices) == 4
        return obj

    def sweep(name, key, sections, steps=32, square=1., fixed_z=False, wrinkles=0.):
        """Closed elliptical ring sweep with loop UVs and separate cap islands."""
        vertices, faces, uvs = [], [], []
        points = [Vector((x, y, z)) for x, y, z, _, _ in sections]
        for j, (_, _, _, rx, ry) in enumerate(sections):
            axis = (points[min(j + 1, len(points) - 1)] - points[max(j - 1, 0)]).normalized()
            # A consistent frame, including for the horizontal shoes and brims.
            cross = axis.cross(Vector((0, 1, 0))).normalized()
            normal = axis.cross(cross).normalized()
            if fixed_z:
                cross, normal = Vector((1, 0, 0)), Vector((0, 1, 0))
            for i in range(steps):
                phi = i * 2 * pi / steps
                a, b = cos(phi), sin(phi)
                wave = 1 + wrinkles * (.6 * cos(7 * phi + j * .19) + .4 * sin(11 * phi - j * .41))
                vertices.append(tuple(S * (points[j] + wave * (
                    rx * copysign(abs(a) ** square, a) * cross + ry * copysign(abs(b) ** square, b) * normal))))
        for j in range(len(sections) - 1):
            t0 = .025 + .72 * j / (len(sections) - 1)
            t1 = .025 + .72 * (j + 1) / (len(sections) - 1)
            for i in range(steps):
                a, b = j * steps + i, j * steps + (i + 1) % steps
                faces.append((a, b, b + steps, a + steps))
                u0, u1 = .02 + .96 * i / steps, .02 + .96 * (i + 1) / steps
                uvs.append(((u0, t0), (u1, t0), (u1, t1), (u0, t1)))
        for end, center in ((False, .32), (True, .68)):
            order = list(range(steps)) if end else list(reversed(range(steps)))
            offset = (len(sections) - 1) * steps if end else 0
            faces.append(tuple(offset + i for i in order))
            uvs.append(tuple((center + .105 * cos(i * 2 * pi / steps), .865 + .105 * sin(i * 2 * pi / steps)) for i in order))
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices, [], faces)
        mesh.update()
        uv = mesh.uv_layers.new(name=UV_NAME)
        for poly, coords in zip(mesh.polygons, uvs):
            for li, coord in zip(poly.loop_indices, coords):
                uv.uv[li].vector = coord
        # Sweep frames are oriented; recalculate after caps for independent normals.
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        return finish(obj, name, key)

    def levels(name, key, profile, **kwargs):
        return sweep(name, key, [(0, 0, z, r, r * .82) for z, r in profile], fixed_z=True, **kwargs)

    def ellipsoid(name, key, center, scale, rotation=(0, 0, 0), steps=20):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=steps, ring_count=max(8, steps // 2),
                                             location=Vector(center) * S, rotation=rotation)
        obj = bpy.context.object
        obj.scale = Vector(scale) * S
        return finish(obj, name, key)

    levels('Ogival walnut display plinth', 'walnut glaze', [
        (0, .23), (.009, .236), (.025, .232), (.031, .214), (.04, .213),
        (.053, .189), (.063, .18), (.073, .179), (.085, .195), (.103, .207),
        (.125, .208), (.150, .200), (.173, .186), (.188, .169), (.197, .160),
        (.204, .161), (.213, .179), (.222, .186), (.230, .181),
        (.237, .166), (.250, .162), (.257, .167), (.264, .170), (.27, .162),
    ], steps=64, square=.24)
    levels('Irregular turf display slab', 'turf', [(.267, .160), (.276, .163), (.288, .158)],
           steps=48, square=.26, wrinkles=.015)

    for side, x, shift in [('right', -.051, -.03), ('left', .043, .024)]:
        sweep(side + ' stocking', 'stockings', [
            (x + shift * .4, -.004, .312, .019, .018), (x, .008, .337, .022, .019),
            (x - shift * .15, .009, .374, .029, .025), (x - shift * .15, .002, .402, .034, .030),
            (x, -.004, .435, .031, .029), (x, -.006, .472, .032, .03),
        ], wrinkles=.055)
        sweep(side + ' pointed shoe', 'shoes', [
            (x + shift, -.066, .297, .009, .007), (x + shift * .7, -.045, .301, .022, .012),
            (x + shift * .25, -.017, .309, .026, .017), (x, .007, .314, .023, .022),
            (x, .028, .305, .020, .013), (x, .036, .302, .013, .007),
        ], steps=24, wrinkles=.045)
        sweep(side + ' gathered breeches', 'linen', [
            (x, -.004, .416, .023, .024), (x, -.004, .427, .037, .034),
            (x, -.003, .441, .046, .039), (x, .000, .473, .047, .047),
            (x, .001, .529, .046, .052), (x * .84, .005, .589, .048, .043),
            (x * .65, .003, .615, .039, .038),
        ], steps=44, wrinkles=.11)
        for i in range(2):
            ellipsoid(side + ' breeches tie ' + str(i), 'gilt trim',
                      (x + (i - .5) * .026, -.051, .556 - i * .012), (.007, .006, .020), steps=12)

    sweep('Fitted waistcoat', 'waistcoat', [
        (0, -.014, .578, .077, .052), (0, -.012, .629, .082, .062),
        (-.005, -.009, .695, .081, .058), (-.009, -.005, .753, .077, .052),
        (-.009, .001, .806, .070, .043), (-.008, .008, .853, .035, .033),
    ], fixed_z=True, wrinkles=.06)
    sweep('Teal sash', 'teal sash', [
        (0, -.013, .577, .082, .061), (0, -.013, .583, .087, .068),
        (0, -.013, .602, .087, .065), (0, -.013, .607, .082, .063),
    ], fixed_z=True, wrinkles=.03)
    sweep('Coat back and curling tails', 'russet coat', [
        (-.046, .046, .305, .012, .009), (-.042, .047, .329, .039, .022),
        (-.004, .060, .363, .055, .026), (.008, .064, .434, .076, .033),
        (.005, .032, .577, .092, .047), (-.001, .027, .683, .085, .045),
        (-.001, .017, .796, .092, .050), (-.006, .005, .844, .062, .030),
    ], fixed_z=True, wrinkles=.14)
    sweep('Draped outstretched sleeve', 'russet coat', [
        (-.073, .005, .803, .032, .034), (-.096, -.005, .767, .039, .044),
        (-.121, -.019, .724, .044, .047), (-.144, -.038, .688, .045, .042),
        (-.161, -.072, .646, .038, .037), (-.172, -.086, .631, .035, .030),
    ], steps=40, wrinkles=.14)
    sweep('Draped low sleeve', 'russet coat', [
        (.061, .008, .811, .030, .028), (.091, .009, .787, .038, .035),
        (.109, .005, .726, .038, .038), (.124, -.008, .665, .038, .039),
        (.129, -.013, .613, .043, .036), (.121, -.016, .583, .039, .030),
    ], steps=40, wrinkles=.13)
    sweep('Extended wrist and hand', 'porcelain skin', [
        (-.165, -.064, .662, .016, .018), (-.174, -.090, .624, .017, .019),
        (-.188, -.115, .601, .020, .014), (-.200, -.125, .593, .018, .011),
        (-.203, -.132, .585, .012, .009),
    ], steps=20)
    ellipsoid('Resting hand', 'porcelain skin', (.114, -.021, .568), (.018, .016, .029), steps=16)
    ellipsoid('Black ruffled prop brim', 'charcoal mask', (-.199, -.106, .558), (.042, .014, .045), (.25, -.55, -.24))
    ellipsoid('Red cloth under the brim', 'terracotta cap', (-.170, -.081, .530), (.027, .016, .040), (.2, -.55, -.2))
    for x in (-.069, .051):
        sweep('Gilt embroidered coat edge', 'gilt trim', [
            (x * .55, -.034, .834, .005, .004), (x * .95, -.055, .797, .004, .005),
            (x, -.061, .745, .004, .0045), (x * 1.12, -.069, .670, .005, .004),
            (x * 1.35, -.06, .605, .004, .003),
        ], steps=10)
    for i in range(5):
        ellipsoid('Gilt waistcoat button', 'gilt trim', (-.025 + .009 * i, -.073, .752 - .026 * i), (.006, .004, .007), steps=12)

    ellipsoid('Neck', 'porcelain skin', (-.008, .001, .853), (.027, .028, .041), (-.12, -.13, 0))
    ellipsoid('Bald porcelain head', 'porcelain skin', (-.006, -.001, .923), (.042, .042, .061), (0, -.11, -.55), steps=32)
    ellipsoid('Visible ear', 'porcelain skin', (-.042, -.002, .920), (.013, .012, .019), (-.16, -.24, -.5))
    ellipsoid('Half mask', 'charcoal mask', (.013, -.031, .927), (.036, .019, .044), (.09, -.17, .59), steps=28)
    ellipsoid('Mask nose', 'charcoal mask', (.036, -.048, .925), (.016, .017, .016), (.36, 0, .56))
    ellipsoid('Porcelain eye slit', 'porcelain skin', (.023, -.048, .943), (.016, .003, .004), (0, -.12, .40), steps=16)
    sweep('Pointed black beard', 'charcoal mask', [
        (.021, -.031, .920, .025, .016), (.024, -.040, .903, .026, .016),
        (.020, -.039, .876, .021, .015), (.020, -.037, .847, .017, .011),
        (.032, -.037, .821, .006, .006),
    ], steps=24, wrinkles=.13)

    for obj in bpy.context.scene.objects:
        obj.select_set(True)
    bpy.ops.object.join()
    obj = bpy.context.object
    obj.name = 'Brighella | Blender study | 29 cm'
    bpy.context.scene.cursor.location = (0, 0, 0)
    bpy.ops.object.origin_set(type='ORIGIN_CURSOR')
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.context.scene.unit_settings.system = 'METRIC'
    bpy.ops.export_scene.gltf(filepath=str(output), export_format='GLB', export_yup=True)
    print('GLB_WRITTEN', datetime.now(timezone.utc).isoformat(), output.stat().st_size, flush=True)


def inspect_and_render(source, output):
    bpy.ops.import_scene.gltf(filepath=str(source))
    objects = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    triangles = 0
    world_verts = []
    bm = bmesh.new()
    for obj in objects:
        mesh = obj.data
        mesh.calc_loop_triangles()
        triangles += len(mesh.loop_triangles)
        if len(mesh.uv_layers) != 1:
            raise ValueError('Expected the single painted UV layer to survive GLB round-trip')
        uv = mesh.uv_layers.active.uv
        slots = {name: i for i, name in enumerate(PALETTE)}
        for poly in mesh.polygons:
            cell = slots[mesh.materials[poly.material_index].name]
            for li in poly.loop_indices:
                u, v = uv[li].vector
                if (int(u * 4), int(v * 4)) != (cell % 4, cell // 4):
                    raise ValueError(f'Face {poly.index} samples another material’s swatch')
        verts = [bm.verts.new(obj.matrix_world @ v.co) for v in mesh.vertices]
        world_verts.extend(v.co.copy() for v in verts)
        for poly in mesh.polygons:
            bm.faces.new([verts[i] for i in poly.vertices])
    before = len(bm.verts)
    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=0.0000003)
    mn = Vector([min(v[i] for v in world_verts) for i in range(3)])
    mx = Vector([max(v[i] for v in world_verts) for i in range(3)])
    islands = 0
    remain = set(bm.verts)
    while remain:
        islands += 1
        frontier = [remain.pop()]
        while frontier:
            v = frontier.pop()
            for e in v.link_edges:
                other = e.other_vert(v)
                if other in remain:
                    remain.remove(other)
                    frontier.append(other)
    stats = dict(objects=len(objects), triangles=triangles, imported_vertices=before, welded_vertices=len(bm.verts),
                 mesh_islands=islands, outside_two_face_edges=sum(not e.is_manifold for e in bm.edges),
                 nonmanifold_excluding_boundaries=sum(not e.is_manifold and not e.is_boundary for e in bm.edges),
                 open_boundary_edges=sum(e.is_boundary for e in bm.edges),
                 inconsistent_edge_winding=sum(e.is_manifold and not e.is_contiguous for e in bm.edges),
                 degenerate_faces=sum(f.calc_area() < 1.e-13 for f in bm.faces),
                 bounds_min_m=list(mn), bounds_max_m=list(mx), bounds_size_m=list(mx - mn),
                 origins_m=[list(o.matrix_world.translation) for o in objects],
                 uv_layers=[len(o.data.uv_layers) for o in objects],
                 materials=sorted({m.name for o in objects for m in o.data.materials}),
                 images={im.name: dict(size=list(im.size), colorspace=im.colorspace_settings.name,
                                       embedded=im.packed_file is not None) for im in bpy.data.images if im.users > 0})
    print('STATS', json.dumps(stats), flush=True)
    bm.free()

    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 32
    scene.cycles.use_denoising = True
    scene.render.threads_mode = 'FIXED'
    scene.render.threads = 4
    print('RENDER_SETTINGS', scene.render.engine, scene.cycles.device, scene.render.threads, scene.cycles.samples, flush=True)
    scene.render.resolution_x = 768
    scene.render.resolution_y = 768
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.view_settings.view_transform = 'AgX'
    scene.world = bpy.data.worlds.new('Soft neutral studio')
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get('Background').inputs[0].default_value = (.33, .36, .41, 1)
    scene.world.node_tree.nodes.get('Background').inputs[1].default_value = .43
    floor = bpy.data.materials.new('Studio only / warm grey')
    floor.diffuse_color = (.105, .116, .126, 1)
    bpy.ops.mesh.primitive_plane_add(size=5, location=(0, 0, -.0003))
    bpy.context.object.data.materials.append(floor)
    target = Vector((0, 0, (mn.z + mx.z) / 2))
    for name, pos, watts, size in [
        ('soft key', (-.36, -.49, .65), 19, .38), ('fill', (.46, -.14, .40), 9, .37),
        ('rim', (.13, .41, .59), 16, .27),
    ]:
        data = bpy.data.lights.new(name, 'AREA')
        data.energy = watts
        data.shape = 'DISK'
        data.size = size
        light = bpy.data.objects.new(name, data)
        scene.collection.objects.link(light)
        light.location = pos
        light.rotation_euler = (target - light.location).to_track_quat('-Z', 'Y').to_euler()
    bpy.ops.object.camera_add()
    camera = bpy.context.object
    camera.data.type = 'ORTHO'
    camera.data.ortho_scale = .36
    scene.camera = camera
    for label, direction in [('front', (0, -1, .16)), ('threequarter', (.67, -.74, .16)), ('side', (1, 0, .16))]:
        started = perf_counter()
        camera.location = target + Vector(direction) * .75
        camera.rotation_euler = (target - camera.location).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = str(output / (label + '.png'))
        bpy.ops.render.render(write_still=True)
        print('VIEW_WRITTEN', label, round(perf_counter() - started, 3), flush=True)


if __name__ == '__main__':
    mode, model, *args = sys.argv[sys.argv.index('--') + 1:]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if mode == 'build':
        build(Path(model))
    elif mode == 'inspect':
        inspect_and_render(Path(model), Path(args[0]))
    else:
        raise ValueError('expected build or inspect')
