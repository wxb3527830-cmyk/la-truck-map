"""Resilient tiled Overpass fetcher for Greater LA public truck-OK through-roads.

Builds `data/truck-ok-roads.json` as a separate lightweight dataset of public
through-roads that do NOT carry truck bans, weight/height/axle/length/width
limits, or private/non-motor access restrictions, and explicitly subtracts every
way ID present in `data/osm-snapshot.json`.

Preserves exact OSM way geometry (delta-encoded micro-degrees 1e-6 deg ≈ 0.11 m,
never merged, never smoothed) and honest tile coverage metadata.
"""
import datetime
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

FULL_BBOX = (33.4, -119.0, 34.85, -116.8)        # Greater LA: motorway + trunk + links
PRIMARY_BBOX = (33.70, -118.48, 34.22, -117.55)  # Core LA / Ports / OC / SGV / Valley / Ontario: primary + links
METRO_BBOX = (33.74, -118.36, 34.12, -117.75)    # Core Freight & Metro (DTLA / Ports / Vernon / Anaheim / Industry / Valley): secondary + tertiary

ENDPOINTS = [
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
]

HEADERS = {
    'User-Agent': 'LA-Truck-Reference-v1/local-development (OSM ODbL truck-OK through-roads)',
    'Accept': 'application/json',
}

CLASS_NAMES = [
    'motorway',        # 0
    'motorway_link',   # 1
    'trunk',           # 2
    'trunk_link',      # 3
    'primary',         # 4
    'primary_link',    # 5
    'secondary',       # 6
    'secondary_link',  # 7
    'tertiary',        # 8
    'tertiary_link',   # 9
]
CLASS_INDEX = {name: idx for idx, name in enumerate(CLASS_NAMES)}

OPEN_ACCESS_VALUES = {'yes', 'designated', 'permissive', 'official'}
ACCESS_TAG_PREFIXES = ('hgv', 'goods', 'motor_vehicle', 'vehicle', 'access')
LIMIT_TAG_PREFIXES = (
    'maxheight',
    'maxweight',
    'maxweightrating',
    'maxaxleload',
    'maxlength',
    'maxwidth',
)
CONDITIONAL_RESTRICT_PREFIXES = set(ACCESS_TAG_PREFIXES) | set(LIMIT_TAG_PREFIXES)
IGNORED_LIMITS = {'default', 'none', 'no', 'unlimited', 'unsigned'}


def is_truck_ok_way(el, restricted_way_ids):
    if el.get('type') != 'way':
        return False
    wid = el.get('id')
    if wid is None or wid in restricted_way_ids:
        return False
    tags = el.get('tags') or {}
    hw = tags.get('highway')
    if hw not in CLASS_INDEX:
        return False
    if tags.get('area') == 'yes':
        return False

    # Conservatively reject ANY non-open access tag (e.g. permit, delivery, destination, private, no, customers, bus, etc.)
    # and ANY conditional or directional access/height/weight/axle/length/width restriction.
    for raw_k, raw_v in tags.items():
        if raw_v is None:
            continue
        k = str(raw_k).strip().lower()
        v = str(raw_v).strip().lower()
        if not v:
            continue
        parts = k.split(':')
        base = parts[0]

        # Conditional restriction on access or physical/weight limits (e.g. maxweight:conditional, access:conditional, maxheight:conditional, hgv:conditional)
        if 'conditional' in parts and base in CONDITIONAL_RESTRICT_PREFIXES:
            return False

        # Base or directional access tags (e.g. hgv=permit, motor_vehicle=delivery, hgv:forward=no, access=private)
        if base in ACCESS_TAG_PREFIXES and (len(parts) == 1 or (len(parts) == 2 and parts[1] in ('forward', 'backward', 'both_ways'))):
            if v not in OPEN_ACCESS_VALUES:
                return False

        # Base, physical, or directional physical/weight limits (e.g. maxheight, maxheight:physical, maxweight:forward, maxaxleload)
        if base in LIMIT_TAG_PREFIXES and (len(parts) == 1 or parts[1] in ('physical', 'signed', 'forward', 'backward', 'both_ways', 'hgv')):
            if v not in IGNORED_LIMITS:
                return False

    if tags.get('busway') or (tags.get('psv') == 'designated' and str(tags.get('motor_vehicle') or '').strip().lower() not in OPEN_ACCESS_VALUES):
        return False
    if tags.get('hov') == 'designated' and str(tags.get('hgv') or '').strip().lower() not in OPEN_ACCESS_VALUES:
        return False

    geom = el.get('geometry') or []
    return len(geom) >= 2


def post_overpass(endpoint, query, timeout=18):
    data = urllib.parse.urlencode({'data': query}).encode('utf-8')
    req = urllib.request.Request(endpoint, data=data, headers=HEADERS, method='POST')
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode('utf-8')
        parsed = json.loads(raw)
        if not isinstance(parsed.get('elements'), list) or parsed.get('remark'):
            raise RuntimeError(parsed.get('remark') or 'Incomplete Overpass response')
        return parsed


def probe_endpoints():
    healthy = []
    fallback = []
    q = '[out:json][timeout:6];way["highway"="motorway"](34.04,-118.26,34.06,-118.23);out ids;'
    for ep in ENDPOINTS:
        try:
            post_overpass(ep, q, timeout=8)
            healthy.append(ep)
            print(f'  [probe] OK: {ep}', flush=True)
        except Exception as exc:
            fallback.append(ep)
            print(f'  [probe] slow/down: {ep} ({exc})', flush=True)
    return healthy, fallback


def fetch_query(query, primary_eps, fallback_eps, timeout=18):
    last_err = None
    # Try healthy endpoints first (up to 2 attempts on sticky primary), then 1 fast try on fallback
    for attempt in range(2):
        for ep in list(primary_eps):
            try:
                res = post_overpass(ep, query, timeout=timeout)
                return ep, res
            except Exception as exc:
                last_err = f'{ep}: {exc}'
                time.sleep(1.5 if attempt == 0 else 0.5)
    for ep in list(fallback_eps):
        try:
            res = post_overpass(ep, query, timeout=12)
            return ep, res
        except Exception as exc:
            last_err = f'{ep}: {exc}'
    raise RuntimeError(last_err or 'All Overpass endpoints failed')


def build_tiles(bbox, lat_steps, lon_steps, prefix):
    s, w, n, e = bbox
    dlat = (n - s) / lat_steps
    dlon = (e - w) / lon_steps
    tiles = []
    for r in range(lat_steps):
        for c in range(lon_steps):
            ts = round(s + r * dlat, 4)
            tn = round(s + (r + 1) * dlat, 4)
            tw = round(w + c * dlon, 4)
            te = round(w + (c + 1) * dlon, 4)
            clat, clon = (ts + tn) / 2, (tw + te) / 2
            dist = (clat - 34.02) ** 2 + (clon + 118.08) ** 2
            tiles.append((dist, f'{prefix}-{r}-{c}', (ts, tw, tn, te)))
    tiles.sort(key=lambda x: x[0])
    return [(name, tb) for _, name, tb in tiles]


def make_query(tb, highways):
    s, w, n, e = tb
    b = f'{s},{w},{n},{e}'
    clauses = ''.join(
        f'way["highway"="{hw}"][!"hgv:conditional"][!"motor_vehicle:conditional"]({b});'
        for hw in highways
    )
    return f'[out:json][timeout:18];({clauses});out tags geom;'


def fetch_tile_resilient(tb, highways, primary_eps, fallback_eps, depth=0):
    q = make_query(tb, highways)
    try:
        ep, res = fetch_query(q, primary_eps, fallback_eps, timeout=20)
        return {'elements': res['elements'], 'full': True, 'partial': False, 'failed': False, 'endpoint': ep}
    except Exception as exc:
        if depth >= 1:
            return {'elements': [], 'full': False, 'partial': False, 'failed': True, 'error': str(exc)}
        s, w, n, e = tb
        if (e - w) >= (n - s):
            mid = round((w + e) / 2, 4)
            halves = [(s, w, n, mid), (s, mid, n, e)]
        else:
            mid = round((s + n) / 2, 4)
            halves = [(s, w, mid, e), (mid, w, n, e)]
        elems = []
        ok_halves = 0
        ep_used = None
        for h in halves:
            time.sleep(0.8)
            sub = fetch_tile_resilient(h, highways, primary_eps, fallback_eps, depth + 1)
            elems.extend(sub['elements'])
            if sub['full']:
                ok_halves += 1
                ep_used = sub.get('endpoint') or ep_used
        return {
            'elements': elems,
            'full': ok_halves == 2,
            'partial': ok_halves == 1,
            'failed': ok_halves == 0,
            'endpoint': ep_used,
        }


def encode_coords_delta(geom):
    out = []
    prev_lat = 0
    prev_lon = 0
    for i, p in enumerate(geom):
        lat_i = round(float(p['lat']) * 1_000_000)
        lon_i = round(float(p['lon']) * 1_000_000)
        if i == 0:
            out.append(lat_i)
            out.append(lon_i)
        else:
            out.append(lat_i - prev_lat)
            out.append(lon_i - prev_lon)
        prev_lat = lat_i
        prev_lon = lon_i
    return out


def save_output(out_path, ways_by_id, restricted_way_ids, meta_passes, source_ep, rejected_count=0):
    name_to_idx = {'': 0}
    names = ['']
    compact_ways = []
    counts_by_class = {c: 0 for c in CLASS_NAMES}

    for wid in sorted(ways_by_id.keys()):
        _, cls_idx, name, dcoords = ways_by_id[wid]
        if name not in name_to_idx:
            name_to_idx[name] = len(names)
            names.append(name)
        compact_ways.append([wid, cls_idx, name_to_idx[name], dcoords])
        counts_by_class[CLASS_NAMES[cls_idx]] += 1

    payload = {
        'version': 1,
        'filterVersion': 2,
        'filterPolicy': 'open-access-allowlist + reject-conditional-and-directional-access-or-physical-limits + subtract-snapshot-way-ids',
        'format': 'delta-1e6',
        'license': 'ODbL 1.0 © OpenStreetMap contributors',
        'fetchedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'source': source_ep,
        'classes': CLASS_NAMES,
        'excludedRestrictedWayCount': len(restricted_way_ids),
        'rejectedByFilterCount': rejected_count,
        'wayCount': len(compact_ways),
        'countsByClass': counts_by_class,
        'passes': meta_passes,
        'names': names,
        'ways': compact_ways,
    }
    tmp_path = out_path + '.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, separators=(',', ':'))
    os.replace(tmp_path, out_path)
    return os.path.getsize(out_path) / (1024 * 1024), counts_by_class


def main():
    snap_path = os.path.join('data', 'osm-snapshot.json')
    out_path = os.path.join('data', 'truck-ok-roads.json')
    with open(snap_path, 'r', encoding='utf-8') as f:
        snap = json.load(f)

    restricted_way_ids = {
        el['id'] for el in snap.get('elements', [])
        if el.get('type') == 'way' and el.get('id') is not None
    }
    print(f'Loaded {len(restricted_way_ids)} restricted way IDs to exclude from green layer.', flush=True)

    primary_eps, fallback_eps = probe_endpoints()
    if not primary_eps:
        primary_eps, fallback_eps = list(ENDPOINTS), []

    ways_by_id = {}
    rejected_ids = set()
    meta_passes = []
    source_ep = primary_eps[0]

    passes = [
        {
            'name': 'greater_la_freeways_trunks',
            'bbox': FULL_BBOX,
            'grid': (2, 3),
            'highways': ['motorway', 'motorway_link', 'trunk', 'trunk_link'],
        },
        {
            'name': 'core_metro_primaries',
            'bbox': PRIMARY_BBOX,
            'grid': (3, 3),
            'highways': ['primary', 'primary_link'],
        },
        {
            'name': 'core_freight_secondaries_tertiaries',
            'bbox': METRO_BBOX,
            'grid': (3, 3),
            'highways': ['secondary', 'tertiary'],
        },
    ]

    for p in passes:
        tiles = build_tiles(p['bbox'], p['grid'][0], p['grid'][1], p['name'])
        full_ok = 0
        partial_ok = 0
        failed_cnt = 0
        added = 0
        print(f"=== Pass {p['name']} ({len(tiles)} tiles, highways={p['highways']}) ===", flush=True)
        for idx, (tname, tb) in enumerate(tiles, 1):
            res = fetch_tile_resilient(tb, p['highways'], primary_eps, fallback_eps)
            if res['full']:
                full_ok += 1
            elif res['partial']:
                partial_ok += 1
            else:
                failed_cnt += 1
            if res.get('endpoint'):
                source_ep = res['endpoint']
            tile_kept = 0
            for el in res['elements']:
                wid = el.get('id')
                if not is_truck_ok_way(el, restricted_way_ids):
                    if wid is not None:
                        rejected_ids.add(wid)
                    continue
                if wid not in ways_by_id:
                    tags = el.get('tags') or {}
                    name = (tags.get('name') or tags.get('ref') or '').strip()
                    ways_by_id[wid] = (
                        wid,
                        CLASS_INDEX[tags['highway']],
                        name,
                        encode_coords_delta(el['geometry']),
                    )
                    added += 1
                    tile_kept += 1
            status = 'FULL' if res['full'] else ('PARTIAL' if res['partial'] else 'FAIL')
            print(f'  [{idx}/{len(tiles)}] {tname}: {status} (+{tile_kept} ways, rejected={len(rejected_ids)}, total={len(ways_by_id)})', flush=True)
            time.sleep(0.8)

        meta_passes.append({
            'name': p['name'],
            'bbox': list(p['bbox']),
            'highways': p['highways'],
            'tilesFullSucceeded': full_ok,
            'tilesPartial': partial_ok,
            'tilesFailed': failed_cnt,
            'tilesTotal': len(tiles),
            'waysAdded': added,
        })

    size_mb, counts = save_output(out_path, ways_by_id, restricted_way_ids, meta_passes, source_ep, len(rejected_ids))
    print(f'DONE {out_path}: {len(ways_by_id)} truck-OK ways, rejected={len(rejected_ids)} ({size_mb:.2f} MB).', flush=True)
    print('Counts by class:', json.dumps(counts), flush=True)
    print('Passes:', json.dumps(meta_passes), flush=True)


if __name__ == '__main__':
    main()
