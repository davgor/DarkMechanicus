"""Offline Blender worker: authored indexed mesh data in, textured GLB and fresh-import views out."""
import json
import math
import re
import struct
import sys
import zlib
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

TILE = 128
TILES = 4
ATLAS = TILE * TILES
RENDERS = {'front': 0, 'three-quarter': 40, 'side': 90}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def number(value, minimum, maximum):
    return type(value) in (float, int) and minimum <= value <= maximum


def png_chunk(kind, payload):
    return struct.pack('>I', len(payload)) + kind + payload + struct.pack('>I', zlib.crc32(kind + payload))


def paint_atlas(materials, path):
    # No reference pixels are copied. Subtle deterministic brushed/stippled paint, per swatch.
    raster = bytearray(ATLAS * (ATLAS * 3 + 1))
    for tile, material in enumerate(materials):
        rgb = bytes.fromhex(material['color'])
        for y in range(TILE):
            start = ((TILES - 1 - tile // TILES) * TILE + y) * (ATLAS * 3 + 1) + 1 + tile % TILES * TILE * 3
            for x in range(TILE):
                noise = ((x * 1877 + y * 1381 + x * y * 719) % 97 - 48) / 48
                brush = math.sin(y * .81 + noise * .4) + math.sin(x * .091 + y * .056)
                factor = 1 + .025 * brush + .018 * noise
                i = start + x * 3
                raster[i:i + 3] = bytes(min(255, round(c * factor)) for c in rgb)
    path.write_bytes(b'\x89PNG\r\n\x1a\n' + png_chunk(b'IHDR', struct.pack('>2I5B', ATLAS, ATLAS, 8, 2, 0, 0, 0))
                     + png_chunk(b'IDAT', zlib.compress(raster)) + png_chunk(b'IEND', b''))
    image = bpy.data.images.load(str(path))
    image.name = 'Artis brushed base-colour atlas'
    image.pack()
    return image


def build(source, glb):
    spec = json.loads(source.read_text(encoding='utf-8'))
    require(isinstance(spec, dict) and spec.get('version') == 1, 'Expected version 1 authored model JSON')
    materials, meshes = spec.get('materials'), spec.get('meshes')
    require(isinstance(materials, list) and 0 < len(materials) <= TILES ** 2, 'Provide one to 16 materials')
    require(isinstance(meshes, list) and 0 < len(meshes) <= 512, 'Provide one to 512 authored mesh parts')
    by_name = {}
    for i, mat in enumerate(materials):
        require(isinstance(mat, dict) and isinstance(mat.get('name'), str) and 0 < len(mat['name']) <= 64
                and mat['name'] not in by_name, 'Materials must have unique names up to 64 characters')
        require(isinstance(mat.get('color'), str) and re.fullmatch(r'[0-9A-Fa-f]{6}', mat['color']), 'Use six hex digits for each material color')
        require(all(number(mat.get(key), 0, 1) for key in ('metallic', 'roughness'))
                and number(mat.get('emission', 0), 0, 8), 'Use metallic/roughness 0–1 and emission strength 0–8')
        by_name[mat['name']] = i
    image = paint_atlas(materials, source.parent / 'atlas.png')
    blender_materials = []
    for mat in materials:
        material = bpy.data.materials.new(mat['name'])
        material.use_nodes = True
        node = material.node_tree.nodes.get('Principled BSDF')
        texture = material.node_tree.nodes.new('ShaderNodeTexImage')
        texture.image = image
        material.node_tree.links.new(texture.outputs['Color'], node.inputs['Base Color'])
        node.inputs['Metallic'].default_value = mat['metallic']
        node.inputs['Roughness'].default_value = mat['roughness']
        if strength := mat.get('emission', 0):
            material.node_tree.links.new(texture.outputs['Color'], node.inputs['Emission Color'])
            node.inputs['Emission Strength'].default_value = strength
        blender_materials.append(material)

    vertices_used = corners_used = 0
    names = set()
    for part in meshes:
        require(isinstance(part, dict) and isinstance(part.get('name'), str) and 0 < len(part['name']) <= 64
                and part['name'] not in names, 'Mesh parts must have unique names up to 64 characters')
        name, material = part['name'], part.get('material')
        require(isinstance(material, str) and material in by_name, 'Every mesh part must refer to a defined material')
        names.add(name)
        vertices, faces = part.get('vertices'), part.get('faces')
        require(isinstance(vertices, list) and len(vertices) >= 4 and isinstance(faces, list) and len(faces) >= 4,
                'Each part needs vertices and faces')
        vertices_used += len(vertices)
        corners_used += sum(len(face) for face in faces if isinstance(face, list))
        require(vertices_used <= 100_000 and corners_used <= 400_000, 'Authored model exceeds the mesh size budget')
        require(all(isinstance(v, list) and len(v) == 3 and all(number(x, -1000, 1000) for x in v) for v in vertices),
                'Use finite XYZ vertex coordinates in metres')
        require(all(isinstance(face, list) and len(face) in (3, 4) and
                    all(type(i) is int and 0 <= i < len(vertices) for i in face) and len(set(face)) == len(face) for face in faces),
                'Use triangles/quads with distinct, in-range vertex indices')
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(vertices, [], faces)
        require(not mesh.validate(verbose=False), 'Invalid mesh topology in authored source')
        mesh.update()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        obj.select_set(True)
        tile = by_name[material]
        mesh.materials.append(blender_materials[tile])
        uv = mesh.uv_layers.new(name='ArtisAtlas').uv
        minimum = [min(v[a] for v in vertices) for a in range(3)]
        size = [max(max(v[a] for v in vertices) - minimum[a], 1e-8) for a in range(3)]
        for face in mesh.polygons:
            face.use_smooth = part.get('smooth') is True
            drop = max(range(3), key=lambda a: abs(face.normal[a]))
            axis_u, axis_v = [a for a in range(3) if a != drop]
            for i in face.loop_indices:
                point = vertices[mesh.loops[i].vertex_index]
                u, v = [(point[a] - minimum[a]) / size[a] for a in (axis_u, axis_v)]
                uv[i].vector = ((tile % TILES + .03 + u * .94) / TILES, (tile // TILES + .03 + v * .94) / TILES)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.join()
    bpy.context.view_layer.objects.active.name = glb.stem
    bpy.context.scene.unit_settings.system = 'METRIC'
    require('FINISHED' in bpy.ops.export_scene.gltf(filepath=str(glb), export_format='GLB', export_yup=True,
                                                    export_animations=False, use_selection=True), 'GLB export did not finish')


def studio(render_dir, low, high):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 24
    scene.cycles.use_denoising = True
    scene.render.resolution_x = scene.render.resolution_y = 640
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.view_settings.view_transform = 'AgX'
    scene.world = bpy.data.worlds.new('Artis studio world')
    scene.world.use_nodes = True
    scene.world.node_tree.nodes.get('Background').inputs[0].default_value = (.19, .21, .26, 1)
    scene.world.node_tree.nodes.get('Background').inputs[1].default_value = .37
    center = (low + high) / 2
    extent = max(high - low)
    bpy.ops.mesh.primitive_plane_add(size=extent * 200, location=(center.x, center.y, low.z - extent * .002))
    floor = bpy.data.materials.new('Studio floor')
    floor.diffuse_color = (.16, .18, .22, 1)
    bpy.context.object.data.materials.append(floor)
    for label, offset, power, size, color in (
        ('Key softbox', (-2.3, -3., 3.6), 440, 3.2, (1., .91, .78)),
        ('Cool front fill', (3., -2., 2.), 270, 3.9, (.77, .86, 1.)),
        ('Crown rim', (1.1, 2.8, 3.8), 580, 2.4, (1., .88, .7)),
        ('Face fill', (0, -4, .25), 80, 2.2, (1., .97, .92)),
    ):
        lamp = bpy.data.lights.new(label, 'AREA')
        obj = bpy.data.objects.new(label, lamp)
        scene.collection.objects.link(obj)
        obj.location = center + Vector(offset) * extent
        obj.rotation_euler = (center - obj.location).to_track_quat('-Z', 'Y').to_euler()
        lamp.energy, lamp.size, lamp.color = power * extent ** 2, size * extent, color
    camera = bpy.data.objects.new('Orthographic self-check', bpy.data.cameras.new('Orthographic self-check'))
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera.data.type = 'ORTHO'
    camera.data.ortho_scale = extent * 1.20
    for view, degrees in RENDERS.items():
        angle = math.radians(degrees)
        camera.location = center + Vector((math.sin(angle), -math.cos(angle), .090)) * extent * 4
        camera.rotation_euler = (center - camera.location).to_track_quat('-Z', 'Y').to_euler()
        scene.render.filepath = str(render_dir / (view + '.png'))
        bpy.ops.render.render(write_still=True)
    return {'engine': 'Cycles', 'device': 'CPU', 'threads': scene.render.threads, 'samples': 24,
            'denoise': True, 'viewTransform': 'AgX', 'resolution': [640, 640], 'azimuthDegrees': RENDERS,
            'elevationDegrees': math.degrees(math.atan(.090)), 'projection': 'orthographic', 'offline': not bpy.app.online_access}


def inspect(glb, render_dir):
    require('FINISHED' in bpy.ops.import_scene.gltf(filepath=str(glb)), 'Fresh GLB import did not finish')
    objects = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    require(objects, 'Fresh GLB import did not contain meshes')
    # glTF packs incoming PNG bytes without decoding them. Size loads the
    # packed image on demand; testing has_data first discards a valid texture.
    images = {im.name: list(im.size) for im in bpy.data.images if im.packed_file}
    require(images and all(w > 0 and h > 0 for w, h in images.values()), 'Fresh GLB import did not contain decodable packed textures')
    low = Vector((math.inf,) * 3)
    high = Vector((-math.inf,) * 3)
    triangles = vertices = welded = boundary = nonmanifold = winding = degenerate = 0
    for obj in objects:
        mesh = obj.data
        require(len(mesh.uv_layers) == 1, 'Fresh GLB import needs one atlas UV layer per mesh')
        mesh.calc_loop_triangles()
        triangles += len(mesh.loop_triangles)
        vertices += len(mesh.vertices)
        for local in obj.bound_box:
            point = obj.matrix_world @ Vector(local)
            for a in range(3):
                low[a], high[a] = min(low[a], point[a]), max(high[a], point[a])
        bm = bmesh.new()
        try:
            bm.from_mesh(mesh)
            bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=1e-7)
            welded += len(bm.verts)
            boundary += sum(edge.is_boundary for edge in bm.edges)
            nonmanifold += sum(len(edge.link_faces) != 2 and not edge.is_boundary for edge in bm.edges)
            winding += sum(edge.is_manifold and not edge.is_contiguous for edge in bm.edges)
            degenerate += sum(face.calc_area() <= 1e-14 for face in bm.faces)
        finally:
            bm.free()
    require(triangles > 0 and max(high - low) > 0, 'Fresh GLB import has no renderable geometry')
    require(not (boundary or nonmanifold or winding or degenerate),
            f'Fresh GLB import has topology defects after seam weld (boundary={boundary}, nonmanifold={nonmanifold}, winding={winding}, degenerate={degenerate})')
    mesh_report = {'objects': len(objects), 'triangles': triangles, 'vertices': vertices, 'weldedVertices': welded,
                   'boundsMinMetres': list(low), 'boundsMaxMetres': list(high),
                   'originsMetres': [list(obj.matrix_world.translation) for obj in objects],
                   'boundaryEdges': boundary, 'nonmanifoldEdges': nonmanifold,
                   'inconsistentWindingEdges': winding, 'degenerateFaces': degenerate, 'positionWeldMetres': 1e-7,
                   'materials': sorted(mat.name for mat in bpy.data.materials if mat.users and mat.name != 'Material'),
                   'packedImages': images, 'uvLayersPerMesh': 1}
    settings = studio(render_dir, low, high)
    report = {'blender': bpy.app.version_string, 'buildHash': bpy.app.build_hash.decode(), 'mesh': mesh_report, 'settings': settings}
    (render_dir / 'inspection.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')


try:
    phase, source, glb, render_dir = sys.argv[sys.argv.index('--') + 1:]
    require(not bpy.app.online_access, 'Blender online access must be disabled')
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete(use_global=False)
    if phase == 'build':
        build(Path(source), Path(glb))
    elif phase == 'inspect':
        inspect(Path(glb), Path(render_dir))
    else:
        raise ValueError('Unknown Blender phase')
except (ValueError, TypeError, OverflowError) as error:
    print(f'Artis: {error}', file=sys.stderr, flush=True)
    raise
