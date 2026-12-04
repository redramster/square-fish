"""Exports one world of the original Buildbox project to files the web game loads.

Usage:
  python3 tools/export_buildbox.py buildbox/Game_01/SquareFish_223.bbdoc "World 01" public/world1

Writes level.json (sections, objects, assets, sprite sizes), sprites/<id>.png and
sounds/<id>.mp3. The .bbdoc file is a zip of plist XML files and media. Each XML
file holds either the attributes or the connections of every object of one class;
objects refer to each other by numeric id.
"""
import json
import plistlib
import re
import sys
import zipfile
from pathlib import Path

VEC = re.compile(r'-?\d+(?:\.\d+)?')


def vec(text, default=(0.0, 0.0)):
    if not isinstance(text, str):
        return list(default)
    return [float(n) for n in VEC.findall(text)]


def num(text, default=0.0):
    try:
        return float(text)
    except (TypeError, ValueError):
        return default


class Project:
    def __init__(self, path):
        self.zip = zipfile.ZipFile(path)
        self.attrs, self.conns = {}, {}
        for name in self.zip.namelist():
            target = self.attrs if name.endswith('.attributes.xml') else self.conns if name.endswith('.connections.xml') else None
            if target is None:
                continue
            # The DOCTYPE in these files is malformed and stops the plist parser.
            raw = re.sub(rb'<!DOCTYPE[^>]*>', b'', self.zip.read(name))
            for item in plistlib.loads(raw).get('ROOT', []):
                target[item['id']] = item

    def val(self, obj_id, key):
        value = self.attrs.get(obj_id, {}).get(key)
        if isinstance(value, dict):
            return value.get('value', value.get('selectedStringValue'))
        return value

    def link(self, obj_id, key):
        value = self.conns.get(obj_id, {}).get(key)
        if isinstance(value, dict):
            return value.get('value') or value.get('connectedModelId')
        return value

    def cls(self, obj_id):
        return self.attrs.get(obj_id, {}).get('className', '')


def export(bbdoc, world, out_dir):
    p = Project(bbdoc)
    out = Path(out_dir)
    (out / 'sprites').mkdir(parents=True, exist_ok=True)
    (out / 'sounds').mkdir(parents=True, exist_ok=True)

    node = next(i for i in p.attrs if p.cls(i) == 'PTNodeScene' and str(p.val(i, 'Name')).startswith(world))
    scene = p.conns[node]['modelId']
    sprites, sounds, assets = {}, {}, {}

    def sprite(sprite_id):
        if sprite_id not in sprites:
            a = p.attrs[sprite_id]
            size, source, offset = vec(a['size']), vec(a['sourceSize']), vec(a['offset'])
            # dx, dy: where the trimmed image centre sits relative to the untrimmed centre, y up.
            sprites[sprite_id] = {
                'w': size[0], 'h': size[1],
                'dx': offset[0] + size[0] / 2 - source[0] / 2,
                'dy': -(offset[1] + size[1] / 2 - source[1] / 2),
            }
            (out / 'sprites' / f'{sprite_id}.png').write_bytes(p.zip.read(f'images/PTModelSprite_ID{sprite_id}.png'))
        return sprite_id

    def sound(sound_id):
        if sound_id and sound_id in p.attrs and sound_id not in sounds:
            sounds[sound_id] = p.val(sound_id, 'Name')
            (out / 'sounds' / f'{sound_id}.mp3').write_bytes(p.zip.read(f'sounds/PTModelSound_ID{sound_id}.mp3'))
        return sound_id if sound_id in sounds else None

    def layers(animation_id):
        result = []
        for child in p.conns.get(animation_id, {}).get('children', []):
            container = p.link(child, 'Image')
            if p.cls(child) != 'PTModelObjectImage' or not container:
                continue
            pos, scale = vec(p.val(child, 'Position')), vec(p.val(child, 'Scale'), (1, 1))
            result.append({
                'x': pos[0], 'y': pos[1], 'sx': scale[0], 'sy': scale[1],
                'rot': num(p.val(child, 'Rotation')), 'z': num(p.attrs[child].get('zDepth')),
                'opacity': num(p.val(child, 'Opacity'), 1.0),
                'duration': num(p.attrs[container].get('duration'), 0.033),
                'frames': [sprite(s) for s in p.conns[container].get('sprites', [])],
            })
        return result

    def shape(raw):
        if not isinstance(raw, dict):
            return None
        # Shape points are stored with y down; the level uses y up.
        points = [[x, -y] for x, y in (vec(pt) for pt in raw.get('points', []))]
        if raw.get('className') == 'PTModelCircle' and len(points) == 2:
            return {'type': 'circle', 'x': points[0][0], 'y': points[0][1], 'r': points[1][0]}
        if len(points) >= 3:
            return {'type': 'poly', 'points': points}
        return None

    def asset(asset_id):
        if asset_id in assets or asset_id not in p.attrs:
            return asset_id if asset_id in assets else None
        a = p.attrs[asset_id]
        data = {
            'name': p.val(asset_id, 'Name'),
            'kind': {'PTModelAssetPowerup': 'powerup', 'PTModelAssetCharacter': 'character'}.get(a['className'], 'obstacle'),
            'shape': shape(a.get('Collision Shape')),
            'layers': layers(p.link(asset_id, 'Idle Animation') or p.link(asset_id, 'Default Animation')),
        }
        if data['kind'] == 'powerup':
            data.update({
                'powerup': p.val(asset_id, 'Powerup Type'), 'coins': num(p.val(asset_id, 'Reward Coins')),
                'points': num(p.val(asset_id, 'Reward Points')), 'duration': num(p.val(asset_id, 'Duration')),
            })
        found = {}
        for key in ('Start Sound', 'Idle Sound', 'Defeated Sound', 'WakeUp Sound'):
            if sound(p.link(asset_id, key)):
                found[key.split()[0].lower()] = p.link(asset_id, key)
        # The sound of a hit is stored on a "move on collision" component.
        for comp in p.conns.get(asset_id, {}).get('components', []):
            if p.val(comp, 'Event') == 'kEventCollision' and sound(p.link(comp, 'Sound')):
                found['hit'] = p.link(comp, 'Sound')
        data['sounds'] = found
        assets[asset_id] = data
        return asset_id

    def placed(obj_id, at=None):
        """One object of a section. An instance repeats another object at a new position."""
        if p.cls(obj_id) == 'PTModelObjectInstance':
            ref = p.conns.get(obj_id, {}).get('reference')
            return placed(ref, obj_id) if ref in p.attrs else None
        src = at or obj_id
        pos, scale = vec(p.val(src, 'Position')), vec(p.val(src, 'Scale'), (1, 1))
        item = {
            'id': src, 'x': pos[0], 'y': pos[1], 'sx': scale[0], 'sy': scale[1],
            'rot': num(p.val(src, 'Rotation')), 'z': num(p.attrs[src].get('zDepth')),
        }
        if p.val(obj_id, 'Opacity') is not None:
            item['opacity'] = num(p.val(obj_id, 'Opacity'), 1.0)
        cls = p.cls(obj_id)
        if cls == 'PTModelObjectAssetScreenJump':
            return {**item, 'role': 'exit'}
        if cls == 'PTModelObjectAssetCharacter':
            return {**item, 'role': 'character', 'asset': asset(p.link(obj_id, 'Asset'))}
        if cls not in ('PTModelObjectAssetUnit', 'PTModelObjectAssetPowerup'):
            return None
        asset_id = asset(p.link(obj_id, 'Asset'))
        if not asset_id:
            return None
        item['asset'] = asset_id
        if cls == 'PTModelObjectAssetPowerup':
            item['role'] = 'powerup'
        else:
            kind = p.val(obj_id, 'Object Type') or ''
            item['role'] = {'kEnemyObjectType': 'enemy', 'kPlatformObjectType': 'platform', 'kPhysicsObjectType': 'physics'}.get(kind, 'decoration')
            item['solid'] = p.val(obj_id, 'Collision Type') == 'kCharacterCollision'
            # A physics object falls under gravity. Joints to other objects hold it.
            if p.val(obj_id, 'Movement Type') == 'kMovementPhysics':
                item['physics'] = True
            velocity = vec(p.val(obj_id, 'Linear Velocity'))
            if any(velocity):
                item['v'] = velocity
            if num(p.val(obj_id, 'Angular Velocity')):
                item['spin'] = num(p.val(obj_id, 'Angular Velocity'))
        return item

    sections = []
    for sec in (i for i in p.attrs if p.cls(i) == 'PTModelLevelSection' and p.attrs[i].get('parentScreenId') == scene):
        if p.attrs[sec].get('muted') == '1':
            continue
        objects = [o for o in (placed(c) for c in p.conns.get(sec, {}).get('children', [])) if o]
        ids = {o['id'] for o in objects}
        joints = [[p.conns[l].get('objectA'), p.conns[l].get('objectB')] for l in p.conns.get(sec, {}).get('childLinkers', []) if l in p.conns]
        sections.append({
            'joints': [j for j in joints if j[0] in ids and j[1] in ids],
            'name': p.val(sec, 'Name'), 'init': p.attrs[sec].get('initSection') == '1',
            'start': num(p.val(sec, 'Start Distance')), 'end': num(p.val(sec, 'End Distance')),
            'width': num(p.val(sec, 'Width')), 'objects': objects,
        })

    backgrounds = []
    for bg in p.conns.get(scene, {}).get('children', []):
        if p.cls(bg) != 'PTModelObjectBackground':
            continue
        container = p.link(bg, 'Image')
        pos = vec(p.val(bg, 'Position'))
        backgrounds.append({
            'x': pos[0], 'y': pos[1], 'opacity': num(p.val(bg, 'Opacity'), 1.0), 'speed': num(p.val(bg, 'Speed')),
            'tile': num(p.val(bg, 'Tiling Offset')), 'duration': num(p.attrs[container].get('duration'), 0.033),
            'frames': [sprite(s) for s in p.conns[container].get('sprites', [])],
        })

    character = next((o['asset'] for s in sections for o in s['objects'] if o['role'] == 'character'), None)
    settings = {}
    if character:
        sound(p.link(character, 'Defeated Sound'))
        assets[character]['sounds']['defeated'] = p.link(character, 'Defeated Sound')
        for comp in p.conns.get(character, {}).get('components', []):
            if p.cls(comp) == 'PTModelComponentCharacterGameplaySettings':
                settings['maxSpeed'] = vec(p.val(comp, 'Max Speed'))
    settings['timeWarp'] = num(p.val(scene, 'Time Warp'), 1.0)
    settings['gravity'] = vec(p.val(scene, 'Gravity'))
    # Sounds that belong to the game UI and not to one asset.
    extra = {}
    for sid in p.attrs:
        if p.cls(sid) == 'PTModelSound' and p.val(sid, 'Name') in ('swim up.mp3', 'swim down.mp3', '170101_Sea Bubbles_BG.mp3'):
            extra[p.val(sid, 'Name').replace('.mp3', '')] = sound(sid)

    # The music belongs to the UI screen that the scene node loads with the world.
    ui_node = p.link(node, 'UI')
    music = sound(p.link(p.conns.get(ui_node, {}).get('modelId'), 'Music'))

    level = {
        'world': p.val(node, 'Name'), 'music': music, 'screen': [1136, 640], 'settings': settings, 'character': character,
        'sections': sections, 'backgrounds': backgrounds, 'assets': assets, 'sprites': sprites,
        'sounds': sounds, 'uiSounds': extra,
    }
    (out / 'level.json').write_text(json.dumps(level, separators=(',', ':')))
    print(f"{level['world']}: {len(sections)} sections, {sum(len(s['objects']) for s in sections)} objects, "
          f"{len(assets)} assets, {len(sprites)} sprites, {len(sounds)} sounds, music={sounds.get(music)}")
    for a in assets.values():
        print(f"  {a['kind']:9} {a['name']!s:22} frames={[len(l['frames']) for l in a['layers']]} "
              f"shape={a['shape'] and a['shape']['type']} sounds={list(a['sounds'])}")


if __name__ == '__main__':
    export(*sys.argv[1:4])
