"""Fetch genuine OSM cross-street junction evidence for open terminal endpoints in data/osm-snapshot.json.

Queries public Overpass mirrors for drivable OSM highways sharing a terminal node with
restricted surface ways in the bundled snapshot, recording real cross-street highway class,
lanes, width, name, and way id under `junctions` in data/osm-snapshot.json.
Never fabricates data or modifies the 6,300 existing snapshot elements.
"""
import datetime
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request

ENDPOINTS = [
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
]

HEADERS = {
    'User-Agent': 'LA-Truck-Reference-v1/local-development (OSM ODbL junction evidence)',
    'Accept': 'application/json',
}

NON_ROAD_HIGHWAYS = {
    'footway', 'cycleway', 'path', 'steps', 'pedestrian', 'bridleway',
    'corridor', 'elevator', 'escalator', 'platform', 'proposed', 'construction',
    'abandoned', 'razed', 'raceway', 'track',
}
NON_PUBLIC_SERVICES = {
    'parking_aisle', 'driveway', 'drive-through', 'emergency_access', 'alley', 'parking',
}
NON_PUBLIC_ACCESS = {'private', 'no', 'customers'}
FREEWAY_HIGHWAYS = {'motorway', 'motorway_link', 'trunk', 'trunk_link'}
IGNORED_LIMIT_VALUES = {'default', 'none', 'no', 'unlimited', 'unsigned'}

ROAD_CLASS_RANK = {
    'motorway': 7, 'trunk': 6, 'primary': 5, 'secondary': 4,
    'tertiary': 3, 'unclassified': 2, 'residential': 1, 'service': 0,
}


def dist_m(a, b):
    r = math.pi / 180.0
    dl = (b['lat'] - a['lat']) * r
    dn = (b['lon'] - a['lon']) * r
    h = math.sin(dl / 2) ** 2 + math.cos(a['lat'] * r) * math.cos(b['lat'] * r) * math.sin(dn / 2) ** 2
    return 6371000.0 * 2.0 * math.atan2(math.sqrt(h), math.sqrt(max(0.0, 1.0 - h)))


def bearing_deg(a, b):
    r = math.pi / 180.0
    y = math.sin((b['lon'] - a['lon']) * r) * math.cos(b['lat'] * r)
    x = (
        math.cos(a['lat'] * r) * math.sin(b['lat'] * r)
        - math.sin(a['lat'] * r) * math.cos(b['lat'] * r) * math.cos((b['lon'] - a['lon']) * r)
    )
    return (math.degrees(math.atan2(y, x)) + 360.0) % 360.0


def acute_angle(b1, b2):
    d = abs(b1 - b2) % 180.0
    return min(d, 180.0 - d)


def normalize_name(name):
    if not name:
        return ''
    import re
    s = str(name).lower()
    s = re.sub(r'\b(north|south|east|west|n|s|e|w)\b', '', s)
    s = re.sub(r'\b(street|st|avenue|ave|boulevard|blvd|road|rd|drive|dr|parkway|pkwy|freeway|fwy|highway|hwy|lane|ln|way|place|pl|court|ct)\b', '', s)
    return re.sub(r'[^a-z0-9]+', '', s).strip()


def is_drivable_cross_way(el):
    if el.get('type') != 'way':
        return False
    tags = el.get('tags') or {}
    hw = tags.get('highway', '')
    if not hw or hw in NON_ROAD_HIGHWAYS:
        return False
    if hw == 'service' and tags.get('service') in NON_PUBLIC_SERVICES:
        return False
    return bool(el.get('geometry') and len(el['geometry']) >= 2)


def is_eligible_surface_way(el):
    if el.get('type') != 'way':
        return False
    tags = el.get('tags') or {}
    hw = tags.get('highway', '')
    if not hw or hw in NON_ROAD_HIGHWAYS or hw in FREEWAY_HIGHWAYS:
        return False
    if hw == 'service':
        if tags.get('service') in NON_PUBLIC_SERVICES:
            return False
        if tags.get('access') in NON_PUBLIC_ACCESS or tags.get('motor_vehicle') == 'no':
            return False
        if not str(tags.get('name') or '').strip():
            return False
    if tags.get('bridge') in ('yes', 'viaduct') or tags.get('tunnel') in ('yes', 'building_passage'):
        return False
    has_road_res = (
        tags.get('hgv') in ('no', 'private', 'destination', 'delivery')
        or tags.get('goods') == 'no'
        or bool(tags.get('hgv:conditional') or tags.get('motor_vehicle:conditional'))
        or any(
            tags.get(k) is not None and str(tags.get(k)).strip().lower() not in IGNORED_LIMIT_VALUES
            for k in ('maxweight', 'maxweightrating', 'maxaxleload', 'maxlength', 'maxwidth')
        )
    )
    if not has_road_res:
        return False
    geom = el.get('geometry') or []
    return len(geom) >= 2


def fetch_batch(way_ids, endpoints):
    id_list = ','.join(str(i) for i in way_ids)
    # Fetch exact node IDs for BOTH source ways (.src) and connected highways (.all)
    # so we verify TRUE shared-node topology (`terminal_node_id in cw['nodes']`), never 2 m proximity.
    query = (
        f'[out:json][timeout:20];'
        f'way(id:{id_list})->.src;'
        f'.src out body;'
        f'node(w.src)->.n;'
        f'way(bn.n)["highway"]->.all;'
        f'(.all; - .src;);'
        f'out body geom;'
    )
    body = urllib.parse.urlencode({'data': query}).encode('utf-8')
    errors = []
    for ep in endpoints:
        try:
            req = urllib.request.Request(ep, data=body, headers=HEADERS, method='POST')
            with urllib.request.urlopen(req, timeout=22) as resp:
                data = json.load(resp)
            if data.get('remark') or not isinstance(data.get('elements'), list):
                raise RuntimeError(data.get('remark') or 'invalid overpass json')
            return data['elements'], ep
        except Exception as exc:
            errors.append(f'{ep}: {exc}')
            time.sleep(0.3)
    raise RuntimeError('; '.join(errors))


def find_cross_street_at_endpoint(src_way, is_start, src_nodes, cross_by_node):
    if not src_nodes or len(src_nodes) < 2:
        return None
    terminal_nid = src_nodes[0] if is_start else src_nodes[-1]
    candidates = cross_by_node.get(terminal_nid) or []
    if not candidates:
        return None

    geom = src_way['geometry']
    pt = geom[0] if is_start else geom[-1]
    neighbor_pt = geom[1] if is_start else geom[-2]
    src_bearing = bearing_deg(neighbor_pt, pt)
    src_name = normalize_name((src_way.get('tags') or {}).get('name'))

    best = None
    best_score = -1

    for cw in candidates:
        if cw['id'] == src_way['id']:
            continue
        cw_nodes = cw.get('nodes') or []
        cg = cw.get('geometry') or []
        if len(cw_nodes) != len(cg) or len(cg) < 2:
            continue
        try:
            match_idx = cw_nodes.index(terminal_nid)
        except ValueError:
            continue

        ctags = cw.get('tags') or {}
        cname = normalize_name(ctags.get('name'))
        is_interior = 0 < match_idx < len(cg) - 1

        # Compute bearing of cross street at the exact shared junction node
        if match_idx > 0:
            cb1 = bearing_deg(cg[match_idx - 1], cg[match_idx])
        else:
            cb1 = bearing_deg(cg[match_idx], cg[match_idx + 1])
        ang = acute_angle(src_bearing, cb1)
        if is_interior and match_idx + 1 < len(cg):
            cb2 = bearing_deg(cg[match_idx], cg[match_idx + 1])
            ang = max(ang, acute_angle(src_bearing, cb2))

        # Same-street continuation: endpoint-to-endpoint shared node, collinear (<= 35 deg), same name or both unnamed
        if not is_interior and ang <= 35.0:
            if (src_name and cname and src_name == cname) or (not src_name and not cname):
                continue

        # Must be a real crossing street (either T-interior shared node or crossing angle > 35 deg)
        if not is_interior and ang <= 35.0:
            continue

        hw = ctags.get('highway', '')
        base_hw = hw.replace('_link', '')
        lanes = 0
        try:
            lanes = int(float(str(ctags.get('lanes', '')).split(';')[0]))
        except Exception:
            lanes = 0
        score = ROAD_CLASS_RANK.get(base_hw, 0) * 100 + lanes * 10 + (50 if is_interior else 0) + int(ang)
        if score > best_score:
            best_score = score
            entry = {
                'crossRef': f"way/{cw['id']}",
                'sharedNodeId': terminal_nid,
                'highway': hw,
                'angle': round(ang, 1),
            }
            if ctags.get('name'):
                entry['name'] = ctags['name']
            if ctags.get('lanes'):
                entry['lanes'] = str(ctags['lanes'])
            if ctags.get('width'):
                entry['width'] = str(ctags['width'])
            best = entry

    return best


def main():
    path = 'data/osm-snapshot.json'
    with open(path, 'r', encoding='utf-8') as f:
        snap = json.load(f)

    eligible = [el for el in snap['elements'] if is_eligible_surface_way(el)]
    # Identify ways with at least one open endpoint (not endpoint-matched to another eligible way)
    ep_counts = {}
    for el in eligible:
        g = el['geometry']
        for p in (g[0], g[-1]):
            k = (round(p['lat'], 5), round(p['lon'], 5))
            ep_counts[k] = ep_counts.get(k, 0) + 1

    open_ways = []
    for el in eligible:
        g = el['geometry']
        k0 = (round(g[0]['lat'], 5), round(g[0]['lon'], 5))
        k1 = (round(g[-1]['lat'], 5), round(g[-1]['lon'], 5))
        if ep_counts[k0] == 1 or ep_counts[k1] == 1:
            open_ways.append(el)

    print(f'Querying real OSM cross-street junctions for {len(open_ways)} open-terminal ways...', flush=True)
    batch_size = 80
    junctions = {}
    # Probe fast healthy mirror first so we don't stall on slow/down mirrors
    alive = []
    probe_q = urllib.parse.urlencode({'data': '[out:json][timeout:6];way(id:13388285);out count;'}).encode('utf-8')
    for ep in ENDPOINTS:
        try:
            req = urllib.request.Request(ep, data=probe_q, headers=HEADERS, method='POST')
            with urllib.request.urlopen(req, timeout=8) as resp:
                if resp.status == 200:
                    alive.append(ep)
        except Exception:
            pass
    endpoints = alive + [ep for ep in ENDPOINTS if ep not in alive]
    used_endpoints = set()
    batches_full = 0
    batches_partial = 0
    batches_failed = 0
    batches_total = (len(open_ways) + batch_size - 1) // batch_size

    for start in range(0, len(open_ways), batch_size):
        chunk = open_ways[start:start + batch_size]
        ids = [el['id'] for el in chunk]
        idx = start // batch_size + 1
        print(f'[{idx}/{batches_total}] Fetching junctions for {len(ids)} ways...', flush=True)
        try:
            raw_cross, ep = fetch_batch(ids, endpoints)
            used_endpoints.add(ep)
            endpoints = [ep] + [u for u in endpoints if u != ep]
            batches_full += 1
        except Exception as exc:
            # Retry as two half-batches if a dense batch timed out
            print(f'  Batch {idx} retry split: {exc}', flush=True)
            raw_cross = []
            half = len(ids) // 2
            sub_lists = [s for s in (ids[:half], ids[half:]) if s]
            sub_ok = 0
            for sub_ids in sub_lists:
                try:
                    sub_el, ep = fetch_batch(sub_ids, endpoints)
                    raw_cross.extend(sub_el)
                    used_endpoints.add(ep)
                    sub_ok += 1
                except Exception as exc2:
                    print(f'  FAILED sub-batch {idx}: {exc2}', file=sys.stderr, flush=True)
            if sub_ok == len(sub_lists):
                batches_full += 1
            elif sub_ok > 0:
                batches_partial += 1
            else:
                batches_failed += 1
                continue

        src_id_set = set(ids)
        src_nodes_by_id = {}
        cross_by_node = {}
        for item in raw_cross:
            if item.get('type') != 'way':
                continue
            if item['id'] in src_id_set and item.get('nodes') and not item.get('geometry'):
                src_nodes_by_id[item['id']] = item['nodes']
            elif item['id'] not in src_id_set and is_drivable_cross_way(item) and item.get('nodes'):
                for nid in item['nodes']:
                    cross_by_node.setdefault(nid, []).append(item)

        for el in chunk:
            src_nodes = src_nodes_by_id.get(el['id'])
            j_start = find_cross_street_at_endpoint(el, True, src_nodes, cross_by_node)
            j_end = find_cross_street_at_endpoint(el, False, src_nodes, cross_by_node)
            if j_start or j_end:
                rec = {}
                if j_start:
                    rec['start'] = j_start
                if j_end:
                    rec['end'] = j_end
                junctions[f"way/{el['id']}"] = rec
        time.sleep(0.5)

    snap['junctions'] = junctions
    snap.setdefault('snapshot', {})['junctionsMeta'] = {
        'fetchedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'source': ', '.join(sorted(used_endpoints)),
        'batchesFullSucceeded': batches_full,
        'batchesPartial': batches_partial,
        'batchesFailed': batches_failed,
        'batchesTotal': batches_total,
        'waysQueried': len(open_ways),
        'waysWithCrossStreet': len(junctions),
        'license': 'ODbL 1.0 © OpenStreetMap contributors',
    }
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(snap, f, separators=(',', ':'), ensure_ascii=False)
    os.replace(tmp, path)
    print(f'Saved {len(junctions)} real OSM cross-street junction records ({batches_full} full + {batches_partial} partial + {batches_failed} failed / {batches_total} batches).')
    if 'way/13388285' in junctions:
        print('Ferrero Lane way/13388285 junction record:', json.dumps(junctions['way/13388285']))


if __name__ == '__main__':
    main()
