"""Evaluate a 3ds Max modifier stack that the io_scene_max add-on ignores.

The add-on imports only the base object of a stack, so "Box + Edit Poly" comes
in as a plain box and "Rectangle + Edit Spline + Extrude" is skipped. This
module rebuilds the mesh for the stacks listed in SUPPORTED_BASES and
SUPPORTED_MODIFIERS. For any other stack it returns None and the caller falls
back to the add-on.

The chunk ids and layouts below are not documented by Autodesk. They were read
from the SquareFish files and checked against the rendered artwork.
"""
import struct

import bmesh
import bpy
from mathutils import Vector

from io_scene_max import import_max as im

DERIVED_OBJECT = 0x2032
SUPPORTED_BASES = {"Box", "Rectangle", "Line"}
# Modifiers that are read but change nothing: the result is the rest pose.
IGNORED_MODIFIERS = {"Morpher"}
SUPPORTED_MODIFIERS = {"Edit Poly", "Edit Spline", "Extrude"} | IGNORED_MODIFIERS

# Edit Poly operation ids.
OP_EXTRUDE_FACE = 41
OP_TRANSFORM = 53
OP_SET_MATERIAL = 70
# Edit Poly parameter ids.
PARAM_EXTRUDE_HEIGHT = 0x25
PARAM_MATERIAL_ID = 0x3A


def log(msg):
    print(f"[stack] {msg}")


def cls_name(chunk):
    return im.get_cls_name(chunk).strip("'")


def as_bytes(data):
    return data if isinstance(data, (bytes, bytearray)) else b""


def flatten(obj):
    """Return (base, [(modifier, moddata chunk), ...]) with the first applied
    modifier first. A derived object lists its modifiers last-applied first and
    stores one 0x2500 chunk per modifier in the same order."""
    refs = im.get_references(obj)
    moddata = [c for c in obj.children if c.types == 0x2500]
    mods = list(zip(refs[:-1], moddata + [None] * len(refs)))
    base = refs[-1] if refs else None
    if base is not None and im.get_guid(base) == DERIVED_OBJECT:
        base, inner = flatten(base)
        return base, inner + mods[::-1]
    return base, mods[::-1]


def param_block(owner):
    """Values of an old-style ParamBlock, keyed by parameter index. Animated
    parameters have no stored value and are missing from the result."""
    values = {}
    for ref in im.get_references(owner):
        if ref is None or im.get_guid(ref) != 0x8:
            continue
        for child in ref.children:
            if child.types != 0x2:
                continue
            index = struct.unpack("<I", as_bytes(child.get_first(0x3).data)[:4])[0]
            for value in child.children:
                data = as_bytes(value.data)
                if value.types == 0x100 and len(data) >= 4:
                    values[index] = struct.unpack("<f", data[:4])[0]
                elif value.types == 0x101 and len(data) >= 4:
                    values[index] = struct.unpack("<i", data[:4])[0]
        break
    return values


class Mesh:
    def __init__(self, verts, faces):
        self.verts = [Vector(v) for v in verts]
        self.faces = [list(f) for f in faces]
        self.mat_ids = [0] * len(faces)


def box_mesh(box):
    """Box primitive with the vertex and face order of 3ds Max: bottom grid,
    top grid, then one ring of side vertices for each inner height level."""
    p = param_block(box)
    length, width, height = p.get(0, 0.0), p.get(1, 0.0), p.get(2, 0.0)
    lsegs, wsegs, hsegs = (max(1, int(p.get(i, 1))) for i in (3, 4, 5))
    x0, y0 = -width / 2, -length / 2
    z0, z1 = min(0.0, height), max(0.0, height)
    dx, dy, dz = width / wsegs, length / lsegs, (z1 - z0) / hsegs

    verts = []
    for z in (z0, z1):
        for iy in range(lsegs + 1):
            for ix in range(wsegs + 1):
                verts.append((x0 + ix * dx, y0 + iy * dy, z))
    ring_start = len(verts)
    # One ring: front (x up), right (y up), back (x down), left (y down).
    ring = ([(ix, 0) for ix in range(wsegs)] + [(wsegs, iy) for iy in range(lsegs)]
            + [(ix, lsegs) for ix in range(wsegs, 0, -1)]
            + [(0, iy) for iy in range(lsegs, 0, -1)])
    for iz in range(1, hsegs):
        for ix, iy in ring:
            verts.append((x0 + ix * dx, y0 + iy * dy, z0 + iz * dz))

    def grid(level, ix, iy):
        return level * (lsegs + 1) * (wsegs + 1) + iy * (wsegs + 1) + ix

    def side(iz, k):
        k %= len(ring)
        if iz == 0:
            return grid(0, *ring[k])
        if iz == hsegs:
            return grid(1, *ring[k])
        return ring_start + (iz - 1) * len(ring) + k

    faces = []
    for iy in range(lsegs):
        for ix in range(wsegs):
            faces.append((grid(0, ix, iy), grid(0, ix, iy + 1),
                          grid(0, ix + 1, iy + 1), grid(0, ix + 1, iy)))
    for iy in range(lsegs):
        for ix in range(wsegs):
            faces.append((grid(1, ix, iy), grid(1, ix + 1, iy),
                          grid(1, ix + 1, iy + 1), grid(1, ix, iy + 1)))
    # Sides are stored one whole side after another, each from the bottom up.
    start = 0
    for count in (wsegs, lsegs, wsegs, lsegs):
        for iz in range(hsegs):
            for k in range(start, start + count):
                faces.append((side(iz, k), side(iz, k + 1),
                              side(iz + 1, k + 1), side(iz + 1, k)))
        start += count
    return Mesh(verts, faces)


def edit_spline(moddata):
    """Outlines stored by an Edit Spline modifier, as lists of points. The
    modifier keeps the whole edited shape. Knots are read as corners, so curved
    segments come out as straight lines."""
    local = moddata.get_first(0x2512) if moddata else None
    shape = local.get_first(0x1000) if local else None
    splines_chunk = shape.get_first(0x1040) if shape else None
    if splines_chunk is None:
        return None
    splines = []
    for spline in splines_chunk.children:
        knots = spline.get_first(0x290A) if spline.types == 0x1010 else None
        if knots is None:
            continue
        data = as_bytes(knots.data)
        count = struct.unpack("<I", as_bytes(spline.get_first(0x2900).data)[:4])[0]
        size = len(data) // count if count else 0
        # A knot record: type, line type, du, point, in vector, out vector, flags.
        points = [struct.unpack("<3f", data[i * size + 12:i * size + 24]) for i in range(count)]
        splines.append(points)
    return splines or None


def extrude(splines, modifier):
    """Extrude modifier: the outline at z = 0 and again at z = amount, with caps."""
    amount = param_block(modifier).get(0, 0.0)
    verts, faces = [], []
    for points in splines:
        n, base = len(points), len(verts)
        verts += [(x, y, z) for x, y, z in points]
        verts += [(x, y, z + amount) for x, y, z in points]
        faces.append([base + i for i in range(n)][::-1])
        faces.append([base + n + i for i in range(n)])
        for i in range(n):
            j = (i + 1) % n
            faces.append((base + i, base + j, base + n + j, base + n + i))
    return Mesh(verts, faces)


def bit_array(chunk):
    data = as_bytes(chunk.data)
    count = struct.unpack("<I", data[:4])[0]
    return [i for i in range(count) if i // 8 + 4 < len(data) and data[4 + i // 8] >> (i % 8) & 1]


def edit_poly_ops(moddata):
    """The operation list an Edit Poly modifier stores, in the order applied."""
    local = moddata.get_first(0x2512) if moddata else None
    ops = []
    for child in (local.children if local else []):
        if child.types == 0x230:
            ops.append({"id": struct.unpack("<I", as_bytes(child.data)[:4])[0],
                        "params": {}, "selection": [], "offsets": None})
        elif child.types == 0x234 and ops:
            block = child.get_first(0x600)
            for item in (block.children if block else []):
                data = as_bytes(item.data)
                if item.types == 0x400 and item.children:
                    ops[-1]["selection"] = bit_array(item.children[0])
                elif item.types == 0x410 and len(data) == 8:
                    ops[-1]["params"][struct.unpack("<I", data[:4])[0]] = data[4:]
        elif child.types == 0x238 and ops:
            offsets = child.get_first(0x12C4)
            if offsets is not None:
                data = as_bytes(offsets.data)
                flat = struct.unpack(f"<{len(data) // 4}f", data)
                ops[-1]["offsets"] = [Vector(flat[i:i + 3]) for i in range(0, len(flat), 3)]
    return ops


def face_normal(mesh, face):
    pts = [mesh.verts[i] for i in face]
    normal = Vector((0.0, 0.0, 0.0))
    for a, b in zip(pts, pts[1:] + pts[:1]):
        normal += a.cross(b)
    return normal.normalized()


def edit_poly(mesh, moddata, name):
    """Apply the stored Edit Poly operations. Returns False when an operation
    is not supported, because later operations then refer to other vertices."""
    for op in edit_poly_ops(moddata):
        if op["id"] == OP_TRANSFORM:
            offsets = op["offsets"]
            if offsets is None:
                # The last operation in a list can be an open one with no data yet.
                continue
            if len(offsets) != len(mesh.verts):
                log(f"{name}: a move has {len(offsets)} vertices, the mesh has {len(mesh.verts)}")
                return False
            for vert, offset in zip(mesh.verts, offsets):
                vert += offset
        elif op["id"] == OP_EXTRUDE_FACE:
            height = struct.unpack("<f", op["params"].get(PARAM_EXTRUDE_HEIGHT, b"\0" * 4))[0]
            if len(op["selection"]) != 1:
                log(f"{name}: extrude of {len(op['selection'])} faces is not supported")
                return False
            index = op["selection"][0]
            old = mesh.faces[index]
            normal = face_normal(mesh, old)
            new = list(range(len(mesh.verts), len(mesh.verts) + len(old)))
            mesh.verts += [mesh.verts[i] + normal * height for i in old]
            mesh.faces[index] = new
            for k in range(len(old)):
                j = (k + 1) % len(old)
                mesh.faces.append((old[k], old[j], new[j], new[k]))
                mesh.mat_ids.append(mesh.mat_ids[index])
        elif op["id"] == OP_SET_MATERIAL:
            mat_id = struct.unpack("<I", op["params"].get(PARAM_MATERIAL_ID, b"\0" * 4))[0]
            for index in op["selection"]:
                if index < len(mesh.mat_ids):
                    mesh.mat_ids[index] = mat_id
        else:
            log(f"{name}: Edit Poly operation {op['id']} is not supported")
            return False
    return True


def evaluate(node, shell):
    """Mesh for the stack of this node, or None when the stack is not supported."""
    name = im.get_node_name(node)
    base, mods = flatten(shell)
    if base is None or cls_name(base) not in SUPPORTED_BASES:
        return None
    names = [cls_name(m) for m, _ in mods]
    unknown = [n for n in names if n not in SUPPORTED_MODIFIERS]
    if unknown:
        log(f"{name}: stack {names} on {cls_name(base)} has unsupported {unknown}")
        return None

    mesh = box_mesh(base) if cls_name(base) == "Box" else None
    splines = None
    for (modifier, moddata), mod_name in zip(mods, names):
        if mod_name == "Edit Spline":
            splines = edit_spline(moddata) or splines
        elif mod_name == "Extrude":
            if not splines:
                log(f"{name}: Extrude without a stored outline")
                return None
            mesh = extrude(splines, modifier)
        elif mod_name == "Edit Poly":
            if mesh is None or not edit_poly(mesh, moddata, name):
                return None
    if mesh is None:
        return None
    log(f"{name}: built {cls_name(base)} + {names}, {len(mesh.verts)} verts, {len(mesh.faces)} faces")
    return mesh


def to_object(context, name, mesh):
    data = bpy.data.meshes.new(name)
    data.from_pydata([tuple(v) for v in mesh.verts], [], mesh.faces)
    bm = bmesh.new()
    bm.from_mesh(data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(data)
    bm.free()
    obj = bpy.data.objects.new(name, data)
    context.view_layer.active_layer_collection.collection.objects.link(obj)
    return obj


def install():
    """Route derived objects through evaluate() before the add-on sees them."""
    original = im.create_shell

    def create_shell(context, settings, node, shell, mat, mtx):
        mesh = evaluate(node, shell)
        if mesh is None:
            return original(context, settings, node, shell, mat, mtx)
        filename, obtypes, search = settings
        obj = to_object(context, im.get_node_name(node), mesh)
        if 'MATERIAL' in obtypes:
            im.adjust_material(filename, search, obj, mat)
        slots = max(1, len(obj.material_slots))
        for poly, mat_id in zip(obj.data.polygons, mesh.mat_ids):
            poly.material_index = mat_id % slots
        im.adjust_matrix(obj, mtx)
        return [obj]

    im.create_shell = create_shell
