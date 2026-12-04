"""Convert 3ds Max .max files to .glb with Blender and the io_scene_max add-on.

Run:
  blender -b --factory-startup --python tools/convert_max.py -- \
      --out public/models [--exclude REGEX] MAX/Fish_01.max [more.max ...]

The add-on reads meshes and basic materials only. Animation, modifiers and
most procedural objects in a .max file do not convert. This script corrects two
add-on faults: the origin of Box primitives and the Arch & Design diffuse colour.
max_stack.py rebuilds the modifier stacks it supports (Edit Poly, Edit Spline,
Extrude). Animation still does not convert.
"""
import argparse
import math
import os
import re
import sys

import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
# The add-on is loaded from tools/vendor so the user's Blender preferences stay unchanged.
sys.path.insert(0, os.path.join(HERE, "vendor"))
sys.path.insert(0, HERE)
import io_scene_max  # noqa: E402
from io_scene_max import import_max as im  # noqa: E402
from mathutils import Matrix  # noqa: E402

import max_stack  # noqa: E402


def arch_material(block):
    """Arch & Design material: the add-on reads parameter 0x1A, which holds the
    same default in every material. The diffuse colour is parameter 0x00."""
    material = im.Material()
    rgb = im.get_rgb(block, 0x00)
    if rgb is not None:
        # The stored values are linear, which is what Blender and glTF expect.
        material.set('diffuse', rgb)
    return material


def box_height(box):
    """Signed height of a Box primitive, read the same way as the add-on reads it."""
    values = im.get_references(box)[0].children
    if len(values[1].data) > 11:
        return im.get_float(values[3].data, len(values[3].data) - 4)[0]
    try:
        return im.get_float(values[4].get_first(0x100).data)[0]
    except Exception:
        return im.UNPACK_BOX_DATA(values[3].data)[6]


_create_box = im.create_box


def create_box(context, settings, node, box, mat, mtx):
    """A 3ds Max Box has its origin at the centre of its base and a negative
    height grows downward. The add-on builds a box centred on the origin."""
    created = _create_box(context, settings, node, box, mat, mtx)
    for obj in created:
        if obj.type == 'MESH':
            obj.data.transform(Matrix.Translation((0.0, 0.0, box_height(box) / 2)))
    return created


_adjust_material = im.adjust_material
_get_material_name = im.get_material_name


def adjust_material(filename, search, obj, mat):
    """Sub-materials of a Multi/Sub-Object material often share one name. The
    add-on then merges them into one Blender material, so the last colour wins.
    Give each sub-material its own name, in slot order."""
    if mat is None or im.get_guid(mat) != 0x0200:
        return _adjust_material(filename, search, obj, mat)
    refs = im.get_references(mat) or list(im.get_reference(mat).values())
    material = None
    for slot, ref in enumerate(r for r in refs if r is not None and im.get_guid(r) != 0x82):
        im.get_material_name = lambda r, slot=slot: f"{_get_material_name(r)} sub{slot + 1}"
        try:
            material = im.adjust_material(filename, search, obj, ref)
        finally:
            im.get_material_name = _get_material_name
    return material


im.get_arch_material = arch_material
im.create_box = create_box
im.adjust_material = adjust_material
max_stack.install()


def fix_fish(objects):
    """Fish_01 only."""
    # The body has a Morpher modifier. Its targets are the separate objects
    # Fish_Morph (mouth open) and Fish_kill (mouth wide open), which have the
    # same vertices as the body. They become morph targets of the body. The
    # lips and teeth import at their wide-open position, so "kill" is set to 1
    # to give one consistent pose.
    body = objects.get("Box001")
    targets = [(objects.get("Fish_Morph"), "open"), (objects.get("Fish_kill"), "kill")]
    if body and all(t and len(t.data.vertices) == len(body.data.vertices) for t, _ in targets):
        body.shape_key_add(name="Basis")
        for target, key_name in targets:
            key = body.shape_key_add(name=key_name)
            for i, vert in enumerate(target.data.vertices):
                key.data[i].co = vert.co
        body.data.shape_keys.key_blocks["open"].value = 0.0
        body.data.shape_keys.key_blocks["kill"].value = 1.0
    # The upper teeth are mirrored copies of the lower teeth. Their rotation
    # imports a quarter turn off, so they point sideways. Turn them to point
    # down, as the mirror image of the lower row.
    for tooth_name in ("Box022", "Box023", "Box024", "Box025", "Box026"):
        tooth = objects.get(tooth_name)
        if tooth:
            tooth.matrix_world = tooth.matrix_world @ Matrix.Rotation(-math.pi / 2, 4, 'Z')
    # The pupils are animated and the two import at different keys: one as a
    # flat dash, one as a full square. The artwork shows a dash.
    dash, square = objects.get("Box007"), objects.get("Box009")
    if dash and square:
        square.scale = dash.scale


# Per-file corrections for data the add-on cannot read, keyed by file name.
FIXUPS = {"Fish_01": fix_fish}


def convert(src, out_dir, exclude):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    io_scene_max.register()
    try:
        result = bpy.ops.import_scene.max(filepath=src, use_image_search=True)
    finally:
        io_scene_max.unregister()

    for m in bpy.data.materials:
        # Material names in the file carry control characters around the text.
        m.name = "".join(ch for ch in m.name if ch.isprintable()).strip()

    name = os.path.splitext(os.path.basename(src))[0]
    if name in FIXUPS:
        FIXUPS[name](bpy.data.objects)
        bpy.context.view_layer.update()
    if exclude:
        for o in [o for o in bpy.data.objects if exclude.search(o.name)]:
            print(f"[convert]   excluded {o.name!r}")
            bpy.data.objects.remove(o, do_unlink=True)

    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    print(f"[convert] {os.path.basename(src)}: import {result}, "
          f"{len(bpy.data.objects)} objects, {len(meshes)} meshes")
    for o in bpy.data.objects:
        detail = ""
        if o.type == "MESH":
            mats = [s.material.name if s.material else "-" for s in o.material_slots]
            detail = f" verts={len(o.data.vertices)} polys={len(o.data.polygons)} mats={mats}"
        parent = o.parent.name if o.parent else "-"
        print(f"[convert]   {o.type:8} {o.name!r} parent={parent!r}{detail}")
    if not meshes:
        print(f"[convert] {os.path.basename(src)}: no meshes, nothing exported")
        return False

    dst = os.path.join(out_dir, name + ".glb")
    bpy.ops.export_scene.gltf(filepath=dst, export_format="GLB", export_yup=True,
                              export_morph=True)
    print(f"[convert] wrote {dst} ({os.path.getsize(dst)} bytes)")
    return True


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    parser.add_argument("--exclude", help="regex, objects whose name matches are left out")
    parser.add_argument("files", nargs="+")
    args = parser.parse_args(argv)
    os.makedirs(args.out, exist_ok=True)
    exclude = re.compile(args.exclude) if args.exclude else None

    failed = []
    for src in args.files:
        try:
            if not convert(os.path.abspath(src), os.path.abspath(args.out), exclude):
                failed.append(src)
        except Exception as exc:  # one bad file must not stop a batch
            print(f"[convert] {src}: FAILED {exc!r}")
            failed.append(src)
    print(f"[convert] done, {len(args.files) - len(failed)} ok, {len(failed)} failed: {failed}")
    sys.exit(1 if failed else 0)


main()
