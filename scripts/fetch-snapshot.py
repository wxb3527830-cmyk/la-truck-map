"""Resilient chunked/tiled Overpass fetcher for Greater LA truck restrictions.

Uses alternate public Overpass endpoints, retries, and road-focused queries
(hgv=no, maxheight, maxweight, etc. on drivable highway ways and road signs)
while excluding non-road POIs like rooftop helipads and EV chargers.
Preserves full OSM tags, geometry, and ODbL provenance. Never fabricates data.
"""
import datetime
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BBOX = (33.4, -119.0, 34.85, -116.8)  # S, W, N, E (Greater LA)

ENDPOINTS = [
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
]

HEADERS = {
    'User-Agent': 'LA-Truck-Reference-v1/local-development (OSM ODbL truck clearance reference)',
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

IGNORED_LIMIT_VALUES = {'default', 'none', 'no', 'unlimited', 'unsigned'}


def build_tiles(bbox=BBOX, lat_steps=3, lon_steps=4):
    """Split Greater LA into smaller tiles, prioritizing dense core LA/OC/Port tiles first."""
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
            # Distance from DTLA (34.05, -118.24) to prioritize core metro tiles
            clat, clon = (ts + tn) / 2, (tw + te) / 2
            dist = (clat - 34.05) ** 2 + (clon + 118.24) ** 2
            tiles.append((dist, f'tile-{r}-{c}', (ts, tw, tn, te)))
    tiles.sort(key=lambda x: x[0])
    return [(name, tb) for _, name, tb in tiles]


def build_query(tb):
    s, w, n, e = tb
    b = f'{s},{w},{n},{e}'
    return (
        f'[out:json][timeout:30];'
        f'('
        f'way["highway"]["hgv"="no"]({b});'
        f'way["highway"]["hgv"="private"]({b});'
        f'way["highway"]["hgv"="destination"]({b});'
        f'way["highway"]["hgv"="delivery"]({b});'
        f'way["highway"]["goods"="no"]({b});'
        f'way["highway"]["hgv:conditional"]({b});'
        f'way["highway"]["motor_vehicle:conditional"]({b});'
        f'way["highway"]["maxheight"]({b});'
        f'way["highway"]["maxheight:physical"]({b});'
        f'way["highway"]["maxweight"]({b});'
        f'way["highway"]["maxweightrating"]({b});'
        f'way["highway"]["maxaxleload"]({b});'
        f'way["highway"]["maxlength"]({b});'
        f'way["highway"]["maxwidth"]({b});'
        f'node["highway"]["maxheight"]({b});'
        f'node["barrier"]["maxheight"]({b});'
        f'node["traffic_sign"]["maxheight"]({b});'
        f');'
        f'out geom;'
    )


def keep_element(el):
    tags = el.get('tags') or {}
    if not tags:
        return False
    if any(k in tags for k in ('aeroway', 'amenity', 'building', 'shop', 'tourism', 'leisure', 'parking')):
        if not tags.get('highway'):
            return False
    hw = tags.get('highway')
    if el.get('type') == 'way':
        if not hw or hw in NON_ROAD_HIGHWAYS:
            return False
        if hw == 'service':
            if tags.get('service') in NON_PUBLIC_SERVICES:
                return False
            if tags.get('access') in NON_PUBLIC_ACCESS or tags.get('motor_vehicle') == 'no':
                return False
            if not str(tags.get('name') or '').strip():
                return False
    # Check if there is at least one meaningful truck restriction (not solely maxheight=default)
    if tags.get('hgv') in ('no', 'private', 'destination', 'delivery') or tags.get('goods') == 'no':
        return True
    if tags.get('hgv:conditional') or tags.get('motor_vehicle:conditional'):
        return True
    for k in ('maxheight', 'maxheight:physical', 'maxweight', 'maxweightrating', 'maxaxleload', 'maxlength', 'maxwidth'):
        val = tags.get(k)
        if val is not None and str(val).strip().lower() not in IGNORED_LIMIT_VALUES:
            return True
    return False


def compact_element(el):
    out = {'type': el['type'], 'id': el['id'], 'tags': el.get('tags') or {}}
    if 'lat' in el and 'lon' in el:
        out['lat'] = round(el['lat'], 6)
        out['lon'] = round(el['lon'], 6)
    if 'geometry' in el:
        out['geometry'] = [{'lat': round(p['lat'], 6), 'lon': round(p['lon'], 6)} for p in el['geometry'] if 'lat' in p and 'lon' in p]
    if 'members' in el:
        out['members'] = [
            {'geometry': [{'lat': round(p['lat'], 6), 'lon': round(p['lon'], 6)} for p in m['geometry'] if 'lat' in p and 'lon' in p]}
            for m in el['members'] if m.get('geometry')
        ]
    return out


def fetch_tile(tile_name, tb, primary_endpoints, fallback_endpoints=None, timeout=25):
    query = build_query(tb)
    body = urllib.parse.urlencode({'data': query}).encode('utf-8')
    errors = []
    endpoints = list(primary_endpoints)
    if fallback_endpoints:
        for ep in fallback_endpoints:
            if ep not in endpoints:
                endpoints.append(ep)
    for ep in endpoints:
        try:
            req = urllib.request.Request(ep, data=body, headers=HEADERS, method='POST')
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.load(resp)
            if data.get('remark'):
                raise RuntimeError(f"Overpass remark: {data['remark']}")
            if not isinstance(data.get('elements'), list):
                raise RuntimeError('Missing elements list')
            return data['elements'], ep, errors, datetime.datetime.now(datetime.timezone.utc).isoformat()
        except Exception as exc:
            errors.append(f'{ep}: {type(exc).__name__} ({exc})')
            time.sleep(0.5)
    return None, None, errors, None


def split_quad(tb):
    s, w, n, e = tb
    mlat = round((s + n) / 2, 4)
    mlon = round((w + e) / 2, 4)
    return [
        (s, w, mlat, mlon),
        (s, mlon, mlat, e),
        (mlat, w, n, mlon),
        (mlat, mlon, n, e),
    ]


def main():
    # Use 3x4 grid, and automatically quad-split the dense core LA tile into 4 sub-tiles upfront!
    base_tiles = build_tiles(BBOX, lat_steps=3, lon_steps=4)
    tiles = []
    for idx, (name, tb) in enumerate(base_tiles):
        if idx == 0:
            for qi, qtb in enumerate(split_quad(tb)):
                tiles.append((f'{name}-q{qi}', qtb))
        else:
            tiles.append((name, tb))

    merged = {}
    tile_reports = []
    used_endpoints = set()
    full_succeeded = 0
    partial_succeeded = 0
    failed_tiles = 0
    subtile_units_ok = 0
    subtile_units_total = len(tiles) * 4

    # Probe endpoints once with a tiny fast query so healthy mirrors go first,
    # while still keeping remaining endpoints as real fallbacks if primary mirrors fail.
    alive = []
    probe_q = urllib.parse.urlencode({'data': '[out:json][timeout:8];way["highway"]["maxheight"](34.04,-118.26,34.06,-118.23);out count;'}).encode('utf-8')
    for ep in ENDPOINTS:
        try:
            req = urllib.request.Request(ep, data=probe_q, headers=HEADERS, method='POST')
            with urllib.request.urlopen(req, timeout=10) as resp:
                if resp.status == 200:
                    alive.append(ep)
                    print(f'Probe OK: {ep}', flush=True)
        except Exception as exc:
            print(f'Probe skip {ep}: {type(exc).__name__}', flush=True)
    active_endpoints = alive if alive else list(ENDPOINTS)
    fallback_endpoints = [ep for ep in ENDPOINTS if ep not in active_endpoints]

    for idx, (tile_name, tb) in enumerate(tiles):
        print(f'[{idx + 1}/{len(tiles)}] Fetching {tile_name} {tb}...', flush=True)
        elements, ep, errs, fetched_at = fetch_tile(tile_name, tb, active_endpoints, fallback_endpoints, timeout=30)
        if elements is None:
            # Retry once with quad-split if dense tile timed out
            sub_ok = 0
            sub_reports = []
            for qi, qtb in enumerate(split_quad(tb)):
                sub_el, sub_ep, sub_errs, sub_at = fetch_tile(
                    f'{tile_name}-s{qi}', qtb, active_endpoints, fallback_endpoints, timeout=25
                )
                if sub_el is not None:
                    sub_ok += 1
                    used_endpoints.add(sub_ep)
                    sub_kept = 0
                    for el in sub_el:
                        if keep_element(el):
                            merged[(el['type'], el['id'])] = compact_element(el)
                            sub_kept += 1
                    sub_reports.append({
                        'subtile': f'{tile_name}-s{qi}',
                        'bbox': list(qtb),
                        'status': 'ok',
                        'endpoint': sub_ep,
                        'fetchedAt': sub_at,
                        'raw': len(sub_el),
                        'kept': sub_kept,
                    })
                else:
                    sub_reports.append({
                        'subtile': f'{tile_name}-s{qi}',
                        'bbox': list(qtb),
                        'status': 'failed',
                        'errors': sub_errs,
                    })
                time.sleep(0.5)
            subtile_units_ok += sub_ok
            if sub_ok == 4:
                full_succeeded += 1
                print(f'  OK via quad-split (4/4)', flush=True)
                tile_reports.append({
                    'tile': tile_name,
                    'bbox': list(tb),
                    'status': 'ok (quad-split 4/4)',
                    'subtilesSucceeded': 4,
                    'subtilesTotal': 4,
                    'subtiles': sub_reports,
                })
            elif sub_ok > 0:
                # Never count a partial quad-split as a full tile success.
                partial_succeeded += 1
                print(f'  PARTIAL via quad-split ({sub_ok}/4)', flush=True)
                tile_reports.append({
                    'tile': tile_name,
                    'bbox': list(tb),
                    'status': f'partial (quad-split {sub_ok}/4)',
                    'subtilesSucceeded': sub_ok,
                    'subtilesTotal': 4,
                    'subtiles': sub_reports,
                })
            else:
                failed_tiles += 1
                print(f'  FAILED {tile_name}: {errs}', flush=True)
                tile_reports.append({
                    'tile': tile_name,
                    'bbox': list(tb),
                    'status': 'failed',
                    'subtilesSucceeded': 0,
                    'subtilesTotal': 4,
                    'errors': errs,
                    'subtiles': sub_reports,
                })
        else:
            active_endpoints = [ep] + [u for u in active_endpoints if u != ep]
            fallback_endpoints = [u for u in fallback_endpoints if u != ep]
            kept = 0
            for el in elements:
                if keep_element(el):
                    merged[(el['type'], el['id'])] = compact_element(el)
                    kept += 1
            full_succeeded += 1
            subtile_units_ok += 4
            used_endpoints.add(ep)
            print(f'  OK via {ep}: raw={len(elements)} kept={kept}', flush=True)
            tile_reports.append({
                'tile': tile_name,
                'bbox': list(tb),
                'status': 'ok',
                'endpoint': ep,
                'fetchedAt': fetched_at,
                'raw': len(elements),
                'kept': kept,
            })
        time.sleep(0.6)

    if (full_succeeded == 0 and partial_succeeded == 0) or not merged:
        print('No Overpass tiles succeeded; keeping existing snapshot untouched.', file=sys.stderr)
        sys.exit(1)

    # Stats summary
    hgv_no = sum(1 for e in merged.values() if (e.get('tags') or {}).get('hgv') == 'no')
    maxh = sum(1 for e in merged.values() if 'maxheight' in (e.get('tags') or {}) or 'maxheight:physical' in (e.get('tags') or {}))
    maxw = sum(1 for e in merged.values() if 'maxweight' in (e.get('tags') or {}) or 'maxweightrating' in (e.get('tags') or {}))

    if partial_succeeded == 0 and failed_tiles == 0:
        tile_summary = f'{full_succeeded}/{len(tiles)} full tiles succeeded'
    else:
        tile_summary = (
            f'{full_succeeded}/{len(tiles)} full tiles + {partial_succeeded} partial + {failed_tiles} failed '
            f'({subtile_units_ok}/{subtile_units_total} sub-tile units succeeded)'
        )

    snapshot_path = 'data/osm-snapshot.json'
    result = {
        'version': 0.6,
        'generator': 'LA-Truck-Reference chunked Overpass fetcher',
        'elements': list(merged.values()),
        'snapshot': {
            'fetchedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
            'bbox': ','.join(map(str, BBOX)),
            'source': ', '.join(sorted(used_endpoints)),
            'endpointsTried': ENDPOINTS,
            'license': 'ODbL 1.0 © OpenStreetMap contributors',
            'coverage': (
                f'Greater LA tiled Overpass snapshot ({tile_summary}; '
                f'{len(merged)} road features: {hgv_no} hgv=no, {maxh} maxheight, {maxw} maxweight). '
                'Non-road POIs (helipads, EV chargers, parking entrances) and maxheight=default excluded.'
            ),
            'tilesSucceeded': full_succeeded,
            'tilesFullSucceeded': full_succeeded,
            'tilesPartial': partial_succeeded,
            'tilesFailed': failed_tiles,
            'tilesTotal': len(tiles),
            'subtileUnitsSucceeded': subtile_units_ok,
            'subtileUnitsTotal': subtile_units_total,
            'tiles': tile_reports,
        },
    }
    tmp_path = snapshot_path + '.tmp'
    with open(tmp_path, 'w', encoding='utf-8') as f:
        json.dump(result, f, separators=(',', ':'), ensure_ascii=False)
    os.replace(tmp_path, snapshot_path)
    print(f'Saved {snapshot_path}: {len(merged)} elements ({hgv_no} hgv=no, {maxh} maxheight, {maxw} maxweight), {tile_summary}.')


if __name__ == '__main__':
    main()
