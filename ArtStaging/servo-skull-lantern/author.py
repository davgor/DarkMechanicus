"""Original servo-skull study from DM-1202's four approved orthographic views.

Run with standard Python and pass an output path for model.json. Every dimension
was authored from the visible component ratios; neither DM-1202 geometry nor
reference pixels are copied. The unseen housing detail follows the artist's rear view.
"""
import json
import math
import sys
from pathlib import Path

MATERIALS = [
    ('Satin brass', 'CBB182', .74, .32, 0),
    ('Polished bevel', 'E5C88E', .8, .23, 0),
    ('Dark bronze', '786041', .75, .35, 0),
    ('Graphite steel', '222D36', .55, .37, 0),
    ('Deep gasket', '151C24', .15, .58, 0),
    ('Amber gasket glass', 'D96E22', .28, .28, .45),
    ('Amber lamp', 'EDAD4C', .05, .26, .75),
]
MESHES = []


def mesh(name, material, vertices, faces, smooth):
    MESHES.append(dict(name=name, material=material, vertices=[[round(coord * .01, 8) for coord in point]
                                                             for point in vertices], faces=faces, smooth=smooth))


def loft(name, material, loops, *, smooth=False, hull=False, reverse=False):
    points = [point for loop in loops for point in loop]
    n = len(loops[0])
    faces = []
    links = len(loops) if hull else len(loops) - 1
    for ring in range(links):
        bottom, top = ring * n, ((ring + 1) % len(loops)) * n
        faces.extend((bottom + i, bottom + (i + 1) % n, top + (i + 1) % n, top + i) for i in range(n))
    if not hull:
        for edge, loop in ((0, loops[0]), (len(loops) - 1, loops[-1])):
            center = len(points)
            points.append(tuple(sum(p[a] for p in loop) / n for a in range(3)))
            for i in range(n):
                face = (center, edge * n + i, edge * n + (i + 1) % n)
                faces.append(face[::-1] if edge == 0 else face)
    mesh(name, material, points, [face[::-1] for face in faces] if reverse else faces, smooth)


def plate(name, material, profile, *, sides=12, phase=math.pi / 12):
    # Each station is height, half width, half depth and depth offset. Slight
    # offset sweeps the skull forward while keeping its back against the body.
    loft(name, material, [[(rx * math.cos(t), y + ry * math.sin(t), z)
                            for i in range(sides) for t in [phase + math.tau * i / sides]]
                           for z, rx, ry, y in profile])


def revolve(name, material, center, axis, profile, *, sides=48, smooth=True, hollow=False, oval=1):
    # The transverse bases have a cross product pointing along their axis.
    bases = {'Z': ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
             'front': ((1, 0, 0), (0, 0, 1), (0, -1, 0)),
             'right': ((0, 1, 0), (0, 0, 1), (1, 0, 0)),
             'left': ((0, -1, 0), (0, 0, 1), (-1, 0, 0))}
    u, v, w = bases[axis]
    loops = []
    for height, radius in profile:
        loop = []
        for i in range(sides):
            angle = math.tau * i / sides
            a, b = radius * math.cos(angle), radius * math.sin(angle) * oval
            loop.append(tuple(center[j] + u[j] * a + v[j] * b + w[j] * height for j in range(3)))
        loops.append(loop)
    loft(name, material, loops, smooth=smooth, hull=hollow)


def beveled_box(name, material, center, size, edge):
    x, y, z = center
    a, b, c = (s / 2 for s in size)
    loops = []
    for dz, bevel in ((-c, edge * .8), (-c + edge, 0), (c - edge, 0), (c, edge * .8)):
        w, h = a - bevel, b - bevel
        cut = edge * .6
        corners = ((w, -h + cut), (w, h - cut), (w - cut, h), (-w + cut, h),
                   (-w, h - cut), (-w, -h + cut), (-w + cut, -h), (w - cut, -h))
        loops.append([(x + i, y + j, z + dz) for i, j in corners])
    loft(name, material, loops)


# Hexagonal base: darker low gasket, brushed skirt and a double-line shoulder.
plate('Hex foot gasket', 'Deep gasket', [(0, 6.43, 5.22, .08), (.18, 6.72, 5.51, .08),
      (.56, 6.72, 5.51, .08), (.64, 6.52, 5.33, .08)], sides=6, phase=0)
plate('Solid brass hex plinth', 'Satin brass', [(.42, 6.53, 5.38, .08), (.66, 6.82, 5.64, .08),
      (1.01, 6.79, 5.63, .08), (3.03, 5.36, 4.35, .12), (3.21, 5.13, 4.16, .12),
      (3.26, 5.02, 4.02, .12)], sides=6, phase=0)
plate('Plinth shoulder highlight', 'Polished bevel', [(3.04, 5.38, 4.37, .12), (3.15, 5.35, 4.33, .12),
      (3.29, 5.14, 4.15, .12), (3.33, 5.02, 4.05, .12)], sides=6, phase=0)
plate('Tapered graphite lantern body', 'Graphite steel', [(3.22, 5.03, 3.97, .4), (3.47, 5., 3.97, .41),
      (4.46, 4.66, 3.75, .45), (10.0, 5.19, 4.2, .52), (14.85, 5.32, 4.11, .46),
      (16.56, 4.56, 3.88, .43), (16.9, 4.18, 3.6, .49)])

# Faceted upper mask, wide cheekbones, then a tighter and lower central muzzle.
plate('Cranial brass mask', 'Satin brass', [(10.69, 4.74, 3.46, -.89), (11.15, 5.57, 3.92, -.83),
      (14.67, 6.00, 4.25, -.69), (16.82, 5.61, 3.99, -.43),
      (18.62, 4.58, 3.48, .15), (19.19, 4.16, 3.41, .29)])
plate('Tapered muzzle', 'Satin brass', [(7.29, 1.88, 1.51, -3.86), (7.59, 2.14, 1.62, -3.86),
      (9.12, 2.45, 1.88, -3.65), (10.1, 2.67, 1.99, -3.47),
      (12.19, 3.02, 2.19, -2.97), (12.77, 2.69, 1.91, -2.63)])
# Real inset nasal pockets: outward lip folds back into a smaller inner wall;
# the graphite bowl sits behind the opening instead of being an inked decal.
for direction in (-1, 1):
    center = (direction * .389, -5.20, 10.29)
    revolve(f'Nasal cup {direction}', 'Deep gasket', center, 'front',
            [(.09, .47), (.25, .53), (.36, .45), (.35, .405), (.15, .32)], sides=32, hollow=True, oval=1.23)
    revolve(f'Nasal cavity {direction}', 'Deep gasket', center, 'front',
            [(.18, .36), (.21, .36), (.23, .29), (.22, .11)], sides=32, oval=1.23)

# Continuous curved mandible, with upturned ends and a row of individually cut teeth.
for name, material, thickness, inset in (('Continuous jaw', 'Satin brass', .68, 0), ('Lower jaw chamfer', 'Polished bevel', .69, .11)):
    stations = []
    for i in range(41):
        angle = -1.18 + i / 40 * 2.36
        x, y = 3.83 * math.sin(angle), -2.57 - 2.98 * math.cos(angle)
        bottom = 4.87 + 1.08 * (abs(i - 20) / 20) ** 3
        top = 6.74 + 1.17 * (abs(i - 20) / 20) ** 4
        lo, hi = (bottom, top) if not inset else (bottom + .15, bottom + .34)
        scale = .91 if inset else 1
        bevel = min(.17, (hi - lo) / 3)
        out_x, out_y = thickness * math.sin(angle), -thickness * math.cos(angle)
        stations.append([(x * scale + out_x * side, y + out_y * side, z)
                         for side, z in ((-1, lo + bevel), (-.68, lo), (.65, lo), (1, lo + bevel),
                                         (.93, hi - bevel), (.65, hi), (-.65, hi), (-1, hi - bevel))])
    loft(name, material, stations, smooth=True, reverse=True)
for i in range(7):
    lane = i - 3
    beveled_box(f'Milled upper tooth {i + 1}', 'Polished bevel' if lane in (-3, 3) else 'Satin brass',
                (lane * .68, -5.67 + .067 * lane * lane, 7.15 + .027 * lane * lane), (.604, .56, .65), .055)

for side in (-1, 1):
    eye = (side * 2.76, -4.62, 12.89)
    revolve(f'Lamp rounded bezel {side}', 'Satin brass', eye, 'front', [(.01, 2.08), (.15, 2.44), (.43, 2.49),
            (.71, 2.39), (.96, 2.16), (1.02, 1.99), (.96, 1.83), (.71, 1.70), (.05, 1.66)], hollow=True, sides=64)
    revolve(f'Lamp eye socket {side}', 'Deep gasket', eye, 'front', [(.05, 1.83), (.41, 1.72),
            (.64, 1.69), (.70, 1.63), (.58, 1.55), (.03, 1.48)], hollow=True)
    revolve(f'Amber lamp gasket {side}', 'Amber gasket glass', eye, 'front', [(.24, 1.64), (.46, 1.66),
            (.63, 1.61), (.60, 1.37), (.38, 1.34)], hollow=True)
    revolve(f'Recessed amber glass {side}', 'Amber lamp', eye, 'front', [(.18, 1.34), (.25, 1.38),
            (.39, 1.37), (.44, 1.10), (.47, .62), (.48, .11)])

    # Earcup: radial bronze hinge plate; a recessed steel wall and bronze centre.
    ear, axis = (side * 5.1, .36, 12.94), 'right' if side == 1 else 'left'
    revolve(f'Ear hinge bronze {side}', 'Dark bronze', ear, axis, [(.01, 2.72), (.27, 2.96), (1.43, 2.98), (1.66, 2.79)])
    revolve(f'Dished earcup rim {side}', 'Polished bevel', ear, axis, [(1.42, 2.83), (1.53, 3.07), (1.72, 3.14),
            (2.02, 3.11), (2.22, 2.93), (2.24, 2.81), (2.08, 2.61), (1.52, 2.54)], hollow=True, sides=64)
    revolve(f'Earcup lining {side}', 'Graphite steel', ear, axis, [(1.52, 2.61), (1.99, 2.63), (2.12, 2.57),
            (1.96, 2.27), (1.58, 1.98), (1.50, 1.99)], hollow=True)
    revolve(f'Earcup bronze disc {side}', 'Dark bronze', ear, axis, [(1.53, 2.04), (1.65, 2.1), (1.75, 1.99)])

# Spun top cap with shallow overhanging metal rim and a dark inset badge.
cap_y = .36
revolve('Tapered brass collar', 'Satin brass', (0, cap_y, 0), 'Z', [(17.94, 3.66), (18.58, 4.52),
        (19.42, 4.59), (19.59, 4.48)])
revolve('Crown rolled edge', 'Polished bevel', (0, cap_y, 0), 'Z', [(19.41, 4.51), (19.49, 4.61),
        (19.60, 4.57), (19.64, 4.49)])
dome = [(19.54 + 3.27 * math.sin(t), 4.27 * math.cos(t)) for i in range(21) for t in [i / 21 * math.pi / 2]]
revolve('Spun upper dome', 'Satin brass', (0, cap_y, 0), 'Z', dome + [(22.81, .03)], sides=64)
beveled_box('Badge mount', 'Dark bronze', (0, -4.187, 19.01), (2.08, .25, .8), .085)
beveled_box('Blank inset badge', 'Deep gasket', (0, -4.33, 19.01), (1.67, .14, .53), .055)

# Carrying strip approximates the approved round profile with continuous rounded edges.
handle = []
for i in range(83):
    t = -.025 + i / 82 * (math.pi + .05)
    x, z = 6.24 * math.cos(t), 14.07 + 10.02 * math.sin(t)
    nx, nz = math.cos(t), math.sin(t)
    handle.append([(x + nx * r, .36 + d, z + nz * r) for d, r in (
        (-.70, -.31), (.70, -.31), (.83, -.19), (.83, .20), (.70, .34), (-.70, .34), (-.83, .20), (-.83, -.19))])
loft('Curved carrying band', 'Polished bevel', handle, smooth=True, reverse=True)

# Rear service plate reflects the turnaround's four fins and bolt heads.
beveled_box('Rear service plate bronze frame', 'Dark bronze', (0, 4.70, 9.55), (5.72, .82, 6.52), .32)
beveled_box('Rear recessed panel', 'Graphite steel', (0, 5.12, 9.58), (4.94, .36, 5.66), .18)
for i in range(4):
    beveled_box(f'Rear ventilation louver {i + 1}', 'Satin brass', (0, 5.35, 8.03 + i * 1.03), (3.56, .30, .27), .075)
for x in (-1.93, 1.93):
    for z in (7.11, 11.92):
        revolve(f'Rear fastener {x}:{z}', 'Polished bevel', (x, 5.34, z), 'front',
                [(-.19, .25), (-.10, .27), (.12, .26)], sides=20)

out = Path(sys.argv[1])
out.write_text(json.dumps({'version': 1, 'materials': [dict(name=n, color=c, metallic=m, roughness=r, emission=e)
                                                      for n, c, m, r, e in MATERIALS], 'meshes': MESHES},
                          separators=(',', ':')) + '\n', encoding='utf-8')
