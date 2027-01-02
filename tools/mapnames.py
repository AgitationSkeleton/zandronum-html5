"""Level names for the multiplayer setups' map dropdowns ("E1M1 - Hangar"), read from the files
themselves (nothing typed in by hand):

    "C:/Program Files/Python313/python.exe" tools/mapnames.py [--mods DIR]

  src/shell/mapnames.js   the games the page offers: Doom and Doom II (id's names, from the engine's
                          own engine/wadsrc/static/language.enu), the shareware (Doom's episode 1),
                          Freedoom: Phase 1 and 2 and FreeDM (their DEHACKED), LIMEWAR (its MAPINFO,
                          and every level it has)
  src/mods/mods.json      the Recommended mods with levels of their own (they are downloaded only
                          when played, so the names are kept here), from the mod files in --mods
                          (default work/mods-cache; a mod not there is left as it is):
                          - Brutal Doom 64: each release's 'mapNames' (its MAPINFO)
                          - the PSX Doom TC: 'maps' (campaign MAP01-MAP90 in order, its episodes) and
                            'mapNames' (MAPINFO and LANGUAGE)
                          - Brutal Doom Latest (v21): 'addMaps' (its Brutal Deathmatch levels, added to
                            a Doom II-format game's in deathmatch modes) and their 'mapNames'
mods.json keeps its layout and CRLF line endings.
"""
import argparse, io, json, os, re, struct, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SMALL = {'of', 'and', 'the', "o'", 'a', 'to', 'in'}


def wad_lumps(b):
    kind, n, d = struct.unpack('<4sii', b[:12])
    out = []
    for i in range(n):
        p, s, nm = struct.unpack('<ii8s', b[d + i * 16:d + i * 16 + 16])
        out.append((nm.split(b'\0')[0].decode('latin1').upper(), b[p:p + s]))
    return out


def entries(path):
    """(name, bytes) of a WAD's lumps or a PK3's files (a WAD named .pk3 is a WAD)."""
    b = open(path, 'rb').read()
    if b[:4] in (b'IWAD', b'PWAD'):
        return wad_lumps(b)
    z = zipfile.ZipFile(io.BytesIO(b))
    return [(i, z.read(i)) for i in z.namelist()]


def find(items, name):
    """the text of every lump or file called name (any extension, any folder), in load order: later
    definitions win, as in the engine (Brutal Doom 64's maps file has two MAPINFO lumps)"""
    out = [d.decode('latin1') for n, d in items if n.split('/')[-1].upper() == name or n.split('/')[-1].upper().split('.')[0] == name]
    return '\n'.join(out) if out else None


def map_markers(items):
    """the levels a WAD or PK3 holds: markers followed by THINGS / TEXTMAP, and maps/*.wad"""
    out = []
    for i, (n, d) in enumerate(items):
        if i + 1 < len(items) and items[i + 1][0] in ('THINGS', 'TEXTMAP'):
            out.append(n.upper())
        low = n.lower()
        if low.endswith('.wad') and d[:4] in (b'PWAD', b'IWAD'):
            if low.startswith('maps/'):
                out.append(n.split('/')[-1][:-4].upper())
            else:
                out += map_markers(wad_lumps(d))
    return out


def language(text):
    return {k.upper(): v for k, v in re.findall(r'^\s*([A-Za-z0-9_]+)\s*=\s*"((?:[^"\\]|\\.)*)"\s*;', text or '', re.M)}


def dehacked(text):
    return {k.upper(): v.strip() for k, v in re.findall(r'^([A-Z0-9_]+)\s*=\s*(.+?)\s*$', text or '', re.M)}


def mapinfo(text, lang):
    """{ map: name } from MAPINFO 'map X "Name"' / 'map X lookup "KEY"' lines"""
    out = {}
    for m, look, name in re.findall(r'^\s*map\s+([A-Za-z0-9_]+)\s+(lookup\s+)?"([^"]*)"', text or '', re.M | re.I):
        if look and name.upper() in lang:
            name = lang[name.upper()]
        out[m.upper()] = bare(name)
    return out


def bare(name):
    """'E1M1: Hangar', 'level 1: entryway', 'DM01: Tech Test' -> the name alone"""
    return re.sub(r'^(level \d+|E\dM\d|MAP\d\d|DM\d\d)\s*:\s*', '', name.strip(), flags=re.I).strip()


def titled(name):
    """id's Doom II names are lower case: 'the gantlet' -> 'The Gantlet', "barrels o' fun" -> "Barrels o' Fun" """
    if name != name.lower():
        return name
    words = name.split(' ')
    return ' '.join(w if (k and w in SMALL) else re.sub(r'[a-z]', lambda c: c.group(0).upper(), w, count=1) for k, w in enumerate(words))


def num(m):
    d = re.findall(r'\d+', m)
    return (re.sub(r'\d+', '', m), int(d[-1]) if d else 0)


def games():
    lang = language(open(os.path.join(ROOT, 'engine', 'wadsrc', 'static', 'language.enu'), encoding='latin1').read())
    doom = {f'E{e}M{m}': bare(lang[f'HUSTR_E{e}M{m}']) for e in range(1, 5) for m in range(1, 10)}
    doom2 = {f'MAP{n:02d}': titled(bare(lang[f'HUSTR_{n}'])) for n in range(1, 33)}
    out = {'doom': doom, 'doom1': {k: v for k, v in doom.items() if k.startswith('E1')}, 'doom2': doom2}
    wads = os.path.join(ROOT, 'wads')
    for g in ('freedoom1', 'freedoom2', 'freedm'):
        deh = dehacked(find(entries(os.path.join(wads, g + '.wad')), 'DEHACKED'))
        if g == 'freedoom1':
            out[g] = {f'E{e}M{m}': bare(deh[f'HUSTR_E{e}M{m}']) for e in range(1, 5) for m in range(1, 10)}
        else:
            out[g] = {f'MAP{n:02d}': bare(deh[f'HUSTR_{n}']) for n in range(1, 33)}
    lw = entries(os.path.join(wads, 'limewar_zandro_v1.wad'))
    names = mapinfo(find(lw, 'MAPINFO'), {})
    have = set(map_markers(lw))
    out['limewar'] = {m: names[m] for m in sorted(names, key=num) if m in have}
    return out


def write_js(tables):
    path = os.path.join(ROOT, 'src', 'shell', 'mapnames.js')
    body = ',\n'.join(f'  {k}: {json.dumps(v, ensure_ascii=False)}' for k, v in tables.items())
    js = f"""// Level names for the map dropdowns ("E1M1 - Hangar"): the games the page offers, written by
// tools/mapnames.py from the files themselves (Doom and Doom II: the engine's language.enu; Freedoom
// and FreeDM: their DEHACKED; LIMEWAR: its MAPINFO). A Recommended mod's own levels are named in
// src/mods/mods.json ('mapNames': they are downloaded only when played).
//
//   mapLabel(map, names)    "MAP01 - Entryway", or the id alone when it has no name
//   gameNames(key, g)       a game's table: key a setup's game ('limewar', 'doom1', 'lib:...'), g its IWAD
//   LIMEWAR_MAPS            every level LIMEWAR has, in order

export const MAP_NAMES = {{
{body},
}};

export const LIMEWAR_MAPS = Object.keys(MAP_NAMES.limewar);

/** "MAP01 - Entryway" (names: {{ map: name }}), or the id when it has none. */
export const mapLabel = (map, names) => (names && names[map] ? `${{map}} - ${{names[map]}}` : map);

/**
 * A game's names: LIMEWAR's, a bundled IWAD's (Freedoom has its own), a player's own IWAD's by its
 * game (Doom, Doom II: id's names); null for a player's own PWAD (its levels are its own).
 */
export function gameNames(key, g) {{
  if (key === 'limewar') return MAP_NAMES.limewar;
  if (String(key).startsWith('own:')) return null;
  if (g?.sha1 || String(key).startsWith('lib:')) return MAP_NAMES[g?.game] || null;
  return MAP_NAMES[g?.id || key] || null;
}}
"""
    open(path, 'w', encoding='utf-8', newline='\n').write(js)
    print('wrote', os.path.relpath(path, ROOT))


def mods_json(mods_dir):
    path = os.path.join(ROOT, 'src', 'mods', 'mods.json')
    raw = open(path, 'rb').read()
    data = json.loads(raw)
    byid = {m['id']: m for m in data['mods']}
    have = lambda f: os.path.isfile(os.path.join(mods_dir, f))

    # Brutal Doom 64: each release's names (its maps file's MAPINFO), for the levels it lists
    bd64 = byid.get('bd64')
    if bd64:
        listed = bd64['maps']['campaign'] + bd64['maps']['deathmatch']
        for v in bd64['versions']:
            mp = next((f['name'] for f in v['files'] if 'maps' in f['name']), None)
            if mp and have(mp):
                names = mapinfo(find(entries(os.path.join(mods_dir, mp)), 'MAPINFO'), {})
                v['mapNames'] = {m: names[m] for m in listed if m in names}
    # the PSX Doom TC: every level (MAP01-MAP90) in order, its episodes, their names
    psx = byid.get('psxtc')
    if psx and have(psx['files'][0]['name']):
        items = entries(os.path.join(mods_dir, psx['files'][0]['name']))
        text = find(items, 'MAPINFO')
        names = mapinfo(text, language(find(items, 'LANGUAGE')))
        lang = language(find(items, 'LANGUAGE'))
        levels = sorted((m for m in set(map_markers(items)) if re.fullmatch(r'MAP\d\d', m) and m in names), key=num)
        eps = [[lang.get(n.lstrip('$').upper(), n), m.upper()] for m, n in re.findall(r'^\s*Episode\s+(\S+)\s*\{?\s*\n?\s*\{?\s*Name\s*=\s*"([^"]*)"', text, re.M | re.I)]
        maps = {'campaign': levels, 'episodes': eps}
        # (placed after 'keepIwad', as the other mods' 'maps' follow their rules)
        rebuilt = {}
        for k, val in psx.items():
            if k in ('maps', 'mapNames'):
                continue
            rebuilt[k] = val
            if k == 'keepIwad':
                rebuilt['maps'] = maps
                rebuilt['mapNames'] = {m: names[m] for m in levels}
        psx.clear()
        psx.update(rebuilt)
    # Brutal Doom Latest: its Brutal Deathmatch levels, for deathmatch on Doom II-format games
    brutal = byid.get('brutal')
    if brutal:
        v = brutal['versions'][0]
        f = v['files'][0]['name']
        if have(f):
            items = entries(os.path.join(mods_dir, f))
            names = mapinfo(find(items, 'MAPINFO'), {})
            present = set(map_markers(items))
            dm = sorted((m for m in names if re.fullmatch(r'BDM\d\d', m) and m in present), key=num)
            order = {}
            for k, val in v.items():
                if k in ('addMaps', 'mapNames'):
                    continue
                order[k] = val
                if k == 'files':
                    order['addMaps'] = {'deathmatch': dm, 'bases': ['MAPxx']}
                    order['mapNames'] = {m: names[m] for m in dm}
            v.clear()
            v.update(order)
    out = json.dumps(data, indent=2, ensure_ascii=False).replace('\n', '\r\n') + '\r\n'
    if out.encode('utf-8') != raw:
        open(path, 'wb').write(out.encode('utf-8'))
        print('wrote', os.path.relpath(path, ROOT))
    else:
        print(os.path.relpath(path, ROOT), 'unchanged')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mods', default=os.path.join(ROOT, 'work', 'mods-cache'))
    a = ap.parse_args()
    write_js(games())
    mods_json(a.mods)


if __name__ == '__main__':
    main()
