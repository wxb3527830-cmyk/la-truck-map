import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  parseLimit,
  formatMetersFloor,
  formatHeightImperial,
  formatHeightBadge,
  formatWeightLbs,
  formatWeightLbsNumber,
  formatWeightShort,
  formatDistanceUS,
  prepareEditFormFields,
  resolveEditLimitSubmission,
  label,
  parseDriverDimensionInput,
  parseDriverWeightInput,
  vehicleFromForm,
  migrateVehicleProfile,
  relevant,
  restrictions,
  fromOverpass,
  isTruckRoadElement,
  distance,
  routeProgress,
  nearLine,
  segmentDistance,
  polylineDistance,
  deduplicateCoordsWithIndices,
  extractRouteSegments,
  classifyRouteFeatureOverlap,
  parseOsmLayer,
  approaching,
  routeRequest,
  buildRoutePlan,
  validateRouteSafety,
  JUNCTION_CURB_SETBACK_M,
  MIN_DISPLAY_LENGTH_M,
  estimateRoadHalfWidthMeters,
  classifyWayEndpoint,
  polylineLength,
  trimPolylineEnds,
  trimTerminalOverhangs,
  auditSnapshotGeometry,
  validEdit,
  validateEditDraft,
  editFeature,
  applyDriverOverrides,
  mergeOverpassTileResults,
  followButtonLabel,
  onMapDrag,
  onFollowClick,
  formatDataStatus,
  TRUCK_OK_CLASSES,
  UNLINKED_GREEN_SUPPRESS_RADIUS_M,
  extractWayRef,
  decodeTruckOkRoads,
  filterTruckOkRoads,
  truckOkStyleForZoom,
  validateTruckOkBundle,
  ORS_DIRECTIONS_URL,
  ROUTE_UNAVAILABLE_TITLE,
  getRouteUnavailableState,
  plannedRouteStyles,
  formatRouteError,
} from '../core.js';

test('OSM and driver units do not confuse US tons, metric or feet/inches', () => {
  assert.ok(Math.abs(parseLimit('13\'6"', 'height') - 4.1148) < 0.0001);
  assert.equal(parseLimit('5', 'weight'), 5);
  assert.ok(Math.abs(parseLimit('10000 lbs', 'weight') - 4.5359) < 0.001);
  assert.ok(Math.abs(parseLimit('10 tons', 'weight') - 9.0718474) < 0.001);
  assert.equal(parseLimit('10 tonnes', 'weight'), 10);
  assert.equal(parseLimit('none', 'height'), null);
  assert.equal(parseLimit('default', 'height'), null);
  assert.equal(parseLimit('5 @ (Mo-Fr)', 'weight'), null);
  assert.equal(parseLimit('12 elephants', 'height'), null);
  assert.equal(vehicleFromForm({ weight: 80000, weightUnit: 'lb', height: 13.5, heightUnit: 'ft' }).height, 4.1148);
  assert.ok(Math.abs(vehicleFromForm({ height: "13'6\"", heightUnit: 'ft' }).height - 4.1148) < 0.0001);
});

test('US-only clearance and weight formatting: feet/inches only (no meters), dual weight labels, never rounded UP', () => {
  const h129 = parseLimit('12\'9"', 'height');
  const h135 = parseLimit('13\'5"', 'height');
  const h68 = parseLimit('6\'8"', 'height');
  assert.equal(formatHeightImperial(h129, '12\'9"'), '12\'9"');
  assert.equal(formatHeightImperial(h129), '12\'9"');
  assert.equal(formatHeightImperial(h135, '13\'5"'), '13\'5"');
  assert.equal(formatHeightImperial(h68, '6\'8"'), '6\'8"');
  // 4.0 m = 157.48 in -> must floor to 13'1" (3.9878 m <= 4.0 m), never 13'2"
  assert.equal(formatHeightImperial(4.0), '13\'1"');
  // 4.117 m = 162.086 in -> must floor to 13'6", never 13'7"
  assert.equal(formatHeightImperial(4.117), '13\'6"');

  // Badges and labels show feet/inches ONLY — no meters anywhere in UI strings
  const badge129 = formatHeightBadge(h129, '12\'9"');
  assert.equal(badge129.imperial, '12\'9"');
  assert.equal(badge129.short, '12\'9"');
  assert.equal('metric' in badge129, false);
  const lbl129 = label({ kind: 'height', raw: '12\'9"', value: h129 });
  assert.equal(lbl129, '限高 12\'9"');
  assert.ok(!/\bm\b|米/i.test(lbl129));

  const badge135 = formatHeightBadge(h135, '13\'5"');
  assert.equal(badge135.imperial, '13\'5"');
  assert.equal(badge135.short, '13\'5"');

  // Internal helper formatMetersFloor still floors if called internally
  assert.equal(formatMetersFloor(4.117), '4.11');
  assert.equal(formatMetersFloor(4.1), '4.10');

  // Weights display in lbs ONLY, floored down (never inflating allowed weight)
  assert.equal(formatWeightLbs(parseLimit('6000 lbs', 'weight'), '6000 lbs'), '6,000 lbs');
  assert.equal(formatWeightLbs(parseLimit('3 st', 'weight'), '3 st'), '6,000 lbs');
  // 5 metric tonnes = 11023.113 lbs -> floors to 11,023 lbs (never 11,024 lbs)
  assert.equal(formatWeightLbs(5), '11,023 lbs');
  assert.equal(formatWeightShort(5), '11,023 lbs');
  const wLbl = label({ kind: 'weight', raw: '5 t', value: 5 });
  assert.equal(wLbl, '限重 5 t / 11,023 lbs');
  assert.ok(!/短吨|公吨/i.test(wLbl));

  // Distances use ft / mi, never meters
  assert.match(formatDistanceUS(150), /ft$/);
  assert.match(formatDistanceUS(1609.344), /mi$/);
  assert.ok(!/米|\bm\b/.test(formatDistanceUS(250)));

  // UI forms default to lbs and have no meters option for clearances
  const html = fs.readFileSync('index.html', 'utf8');
  assert.ok(!/<option[^>]*value="m"/i.test(html), 'index.html must not offer meters in clearance selectors');
  assert.ok(!/ft'in"\/m|0\.08 m|150 米|250 米/.test(html), 'index.html must not show meters in legend/hints/warning distances');
  assert.match(html, /id="weight-unit"[\s\S]*?<option value="lb" selected>/);
  assert.match(html, /id="axle-unit"[\s\S]*?<option value="lb" selected>/);
  assert.match(html, /id="edit-weight-unit"[\s\S]*?<option value="lb" selected>/);
});

test('maxheight=default is ignored and non-road POIs (helipads, EV chargers, parking) are filtered out', () => {
  assert.equal(restrictions({ maxheight: 'default' }).length, 0);
  assert.equal(restrictions({ maxheight: 'none' }).length, 0);
  assert.equal(restrictions({ maxheight: 'below_default' }).length, 1);

  const filtered = fromOverpass({
    elements: [
      { type: 'way', id: 1, tags: { aeroway: 'helipad', maxweight: '12000 lbs' }, geometry: [{ lat: 34.05, lon: -118.24 }, { lat: 34.051, lon: -118.24 }] },
      { type: 'node', id: 2, lat: 34.05, lon: -118.24, tags: { amenity: 'charging_station', hgv: 'no' } },
      { type: 'node', id: 3, lat: 34.05, lon: -118.24, tags: { amenity: 'parking_entrance', maxheight: '6\'8"' } },
      { type: 'way', id: 4, tags: { highway: 'motorway', maxheight: 'default' }, geometry: [{ lat: 34.05, lon: -118.24 }, { lat: 34.051, lon: -118.24 }] },
      { type: 'way', id: 5, tags: { highway: 'primary', name: 'S Figueroa St', maxheight: '13\'5"' }, geometry: [{ lat: 34.05, lon: -118.24 }, { lat: 34.051, lon: -118.24 }] },
      { type: 'node', id: 6, lat: 34.05, lon: -118.24, tags: { traffic_sign: 'US:W12-2a', maxheight: '14\'1"' } },
    ],
  });
  assert.equal(filtered.length, 2);
  assert.deepEqual(filtered.map(x => x.osmId), [5, 6]);
  assert.equal(isTruckRoadElement({ type: 'way', tags: { highway: 'footway', maxheight: '3' } }), false);
});

test('unknown/conditional/axle/rating limits and 3-inch height clearance margin demand verification', () => {
  assert.equal(relevant({ kind: 'weight', value: 5 }, { weight: 4 }), false);
  assert.equal(relevant({ kind: 'weight', value: 5 }, { weight: 6 }), true);
  assert.equal(relevant({ kind: 'weight', value: 5 }, {}), true);
  assert.equal(relevant({ kind: 'axle', value: 8 }, { weight: 4 }), true);
  assert.equal(relevant({ kind: 'axle', value: 8 }, { weight: 4, axle: 7 }), false);
  assert.equal(restrictions({ 'hgv:conditional': 'no @ (Mo-Fr)' }).length, 1);
  // 13'6" truck (4.1148 m) facing exact 13'6" bridge must warn due to clearance safety margin
  assert.equal(relevant({ kind: 'height', value: 4.1148 }, { height: 4.1148 }), true);
  // 13'6" truck facing 14'0" bridge (4.2672 m) clears safely
  assert.equal(relevant({ kind: 'height', value: 4.2672 }, { height: 4.1148 }), false);
});

test('Overpass relation members and node geometry retain provenance', () => {
  const f = fromOverpass({
    elements: [
      { type: 'relation', id: 7, tags: { hgv: 'no' }, members: [{ geometry: [{ lat: 34, lon: -118 }, { lat: 34.01, lon: -118 }] }] },
      { type: 'node', id: 8, lat: 34, lon: -118, tags: { maxheight: '4' } },
    ],
  });
  assert.equal(f.length, 2);
  assert.equal(f[0].osmId, 7);
  assert.equal(f[1].coords.length, 1);
  assert.throws(() => fromOverpass({ elements: [], remark: 'timeout' }));
});

test('projection uses segment rather than vertex; approaching rejects retreat', () => {
  const line = [[34, -118], [34.01, -118]];
  assert.ok(nearLine([34.005, -118.0001], line).distance < 10);
  assert.ok(distance([34, -118], [34.001, -118]) > 110);
  assert.equal(approaching([33.999, -118], 0, line), true);
  assert.equal(approaching([33.999, -118], 180, line), false);
  assert.equal(approaching([33.999, -118], null, line, 80), false);
});

test('driver overrides suppress OSM on can-pass, replace height on looser/tighter limit, and block on cannot', () => {
  const osmLowBridge = {
    id: 'way/100/0',
    osmRef: 'way/100',
    osmType: 'way',
    osmId: 100,
    tags: { highway: 'primary', name: 'Test Bridge' },
    coords: [[34.05, -118.24], [34.051, -118.24]],
    restrictions: [{ kind: 'height', raw: '12\'0"', value: 3.6576, key: 'maxheight' }],
  };
  const truck = { height: 4.1148, weight: 36 };

  // 1. Driver marks explicit "can pass" on linked OSM bridge -> suppresses OSM in alerts & routing!
  const canEdit = { id: 'e1', type: 'can', lat: 34.0505, lng: -118.24, osmRef: 'way/100', osmFeatureId: 'way/100/0', notes: 'Rebuilt higher', updated_at: '2026-01-01T00:00:00Z' };
  const resCan = applyDriverOverrides([osmLowBridge], [canEdit]);
  assert.equal(resCan.osmEntries[0].overrideType, 'can');
  assert.equal(resCan.effectiveFeatures.length, 0);
  const reqCan = routeRequest([34.045, -118.24], [34.055, -118.24], truck, resCan.effectiveFeatures);
  assert.equal(reqCan.options.avoid_polygons, undefined);

  // 2. Driver enters looser/higher clearance (15'9" / 4.8 m) on linked OSM bridge -> replaces OSM 12'0", no longer blocks 13'6" truck!
  const higherEdit = { id: 'e2', type: 'restriction', lat: 34.0505, lng: -118.24, osmRef: 'way/100', osmFeatureId: 'way/100/0', height: 4.8, heightRaw: '15\'9"', notes: 'Measured 15\'9"', updated_at: '2026-01-02T00:00:00Z' };
  const resHigher = applyDriverOverrides([osmLowBridge], [higherEdit]);
  assert.equal(resHigher.osmEntries[0].overrideType, 'restriction');
  assert.equal(resHigher.effectiveFeatures.length, 1);
  assert.equal(resHigher.effectiveFeatures[0].restrictions[0].value, 4.8);
  assert.equal(resHigher.effectiveFeatures[0].restrictions.some(r => relevant(r, truck)), false);
  const reqHigher = routeRequest([34.045, -118.24], [34.055, -118.24], truck, resHigher.effectiveFeatures);
  assert.equal(reqHigher.options.avoid_polygons, undefined);

  // 3. Driver enters standalone "cannot" on open road -> enters alerts AND routing avoid_polygons!
  const cannotEdit = { id: 'e3', type: 'cannot', lat: 34.06, lng: -118.24, notes: 'Construction no trucks', updated_at: '2026-01-03T00:00:00Z' };
  const resCannot = applyDriverOverrides([], [cannotEdit]);
  assert.equal(resCannot.effectiveFeatures.length, 1);
  assert.equal(resCannot.effectiveFeatures[0].restrictions[0].kind, 'ban');
  const reqCannot = routeRequest([34.055, -118.24], [34.065, -118.24], truck, resCannot.effectiveFeatures);
  assert.ok(reqCannot.options.avoid_polygons?.coordinates?.length >= 1);

  // 4. Driver enters tighter clearance (3.0 m) on standalone spot -> warns and enters routing avoid_polygons!
  const tightEdit = { id: 'e4', type: 'restriction', lat: 34.06, lng: -118.24, height: 3.0, heightRaw: '9\'10"', notes: 'Low tree branch', updated_at: '2026-01-04T00:00:00Z' };
  const resTight = applyDriverOverrides([], [tightEdit]);
  assert.equal(resTight.effectiveFeatures[0].restrictions.some(r => relevant(r, truck)), true);
  const reqTight = routeRequest([34.055, -118.24], [34.065, -118.24], truck, resTight.effectiveFeatures);
  assert.ok(reqTight.options.avoid_polygons?.coordinates?.length >= 1);
});

test('ORS payload uses lon/lat, metric HGV dimensions (including width/axle), and safety validator blocks illegal routes', () => {
  const b = routeRequest([34, -118], [34.1, -118.1], { weight: 36, height: 4.1, length: 20, width: 2.6, axle: 15 }, []);
  assert.deepEqual(b.coordinates[0], [-118, 34]);
  assert.equal(b.options.profile_params.restrictions.weight, 36);
  assert.equal(b.options.profile_params.restrictions.height, 4.1 + 0.08);
  assert.equal(b.options.profile_params.restrictions.width, 2.6);
  assert.equal(b.options.profile_params.restrictions.axleload, 15);

  // Long route (DTLA -> Long Beach, ~34 km) with hgv=no near Long Beach: safety validator MUST catch it even beyond 15 km!
  const lbBan = {
    id: 'way/855738455/0',
    osmRef: 'way/855738455',
    tags: { highway: 'primary', name: 'West Ocean Boulevard' },
    coords: [[33.760, -118.220], [33.762, -118.220]],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  const routeCoords = [[34.058, -118.248], [33.900, -118.230], [33.761, -118.220], [33.754, -118.216]];
  const safety = validateRouteSafety(routeCoords, [{ type: 9, instruction: 'Make a U-turn' }], { height: 4.11 }, [lbBan]);
  assert.equal(safety.safe, false);
  assert.equal(safety.blocking.length, 1);
  assert.equal(safety.blocking[0].feature.id, 'way/855738455/0');
  assert.ok(safety.turnaroundWarnings.length >= 1);

  // Focused retry plan centered on the Long Beach conflict MUST include Long Beach in avoid_polygons!
  const retryPlan = buildRoutePlan([34.058, -118.248], [33.754, -118.216], { height: 4.11 }, [lbBan], lbBan.coords[0]);
  assert.ok(retryPlan.body.options.avoid_polygons?.coordinates?.length >= 1);
});

test('driver validation rejects empty restriction drafts and legacy empty restrictions still warn', () => {
  const e = { id: 'x', lat: 34, lng: -118, type: 'cannot', notes: 'test' };
  assert.ok(validEdit(e));
  assert.ok(!validEdit({ ...e, lat: 0 }));
  assert.ok(!validEdit({ ...e, notes: 'x'.repeat(501) }));
  assert.ok(!validEdit({ ...e, weight: -1 }));

  // New restriction without height or weight fails UI validation
  assert.equal(validateEditDraft({ id: 'r1', lat: 34, lng: -118, type: 'restriction', weight: null, height: null, notes: '' }).ok, false);
  assert.equal(validateEditDraft({ id: 'r2', lat: 34, lng: -118, type: 'restriction', weight: null, height: 3.5, notes: '' }).ok, true);

  // Defense-in-depth: legacy imported empty restriction still yields a conditional warning restriction
  const legacyFeat = editFeature({ id: 'r3', lat: 34, lng: -118, type: 'restriction', weight: null, height: null, notes: 'low bridge' });
  assert.equal(legacyFeat.restrictions.length, 1);

  // Imperial driver dialog inputs convert accurately
  const hIn = parseDriverDimensionInput('13\'5"', 'ft');
  assert.ok(Math.abs(hIn.value - 4.0894) < 0.0001);
  const wIn = parseDriverWeightInput('80000', 'lb');
  assert.ok(Math.abs(wIn.value - 36.287) < 0.01);
});

test('follow-button state machine handles idle drag and demo recenter without calling GPS', () => {
  assert.equal(followButtonLabel('idle', false), '◎ 开启定位');
  // Dragging before starting GPS/demo keeps idle state ("开启定位", NOT "重新跟随")
  const afterIdleDrag = onMapDrag({ mode: 'idle', following: false });
  assert.deepEqual(afterIdleDrag, { mode: 'idle', following: false });
  assert.equal(followButtonLabel(afterIdleDrag.mode, afterIdleDrag.following), '◎ 开启定位');

  // Dragging in demo mode pauses follow; clicking button recenters demo without calling watchPosition
  const afterDemoDrag = onMapDrag({ mode: 'demo', following: true });
  assert.deepEqual(afterDemoDrag, { mode: 'demo', following: false });
  assert.equal(followButtonLabel(afterDemoDrag.mode, afterDemoDrag.following), '◎ 重新跟随');
  const clickDemo = onFollowClick(afterDemoDrag);
  assert.equal(clickDemo.action, 'recenter_demo');
  assert.deepEqual(clickDemo.next, { mode: 'demo', following: true });
});

test('status bar formatter never duplicates offline fallback suffix', () => {
  const s1 = formatDataStatus('OSM 内置快照 · 120 段道路限行', '在线暂不可用，保留离线数据');
  const s2 = formatDataStatus(s1, '正在更新…');
  const s3 = formatDataStatus(s2, '在线暂不可用，保留离线数据');
  assert.equal(s3, 'OSM 内置快照 · 120 段道路限行 · 在线暂不可用，保留离线数据');
});

test('bundled snapshot contains genuine OSM provenance and road restrictions without helipads', () => {
  const data = JSON.parse(fs.readFileSync('data/osm-snapshot.json'));
  assert.ok(data.snapshot?.source);
  const f = fromOverpass(data);
  assert.ok(f.length > 10);
  assert.ok(f.some(x => x.restrictions.some(r => r.kind === 'ban')));
  assert.ok(f.every(x => !x.tags.aeroway));
  assert.ok(f.every(x => x.tags.amenity !== 'charging_station'));
});

test('route progress advances beyond turn after a GPS jump', () => {
  const c = [[34, -118], [34.005, -118], [34.005, -117.99]];
  const turn = distance(c[0], c[1]);
  assert.ok(routeProgress([34.0034, -118], c) < turn);
  assert.ok(routeProgress([34.005, -117.9876], c) > turn + 35);
});

// === CODEX_REVIEW REWORK REGRESSION TESTS ===

test('Blocker 1: validateRouteSafety catches mid-segment overlap on long no-truck way (vertices far away)', () => {
  // Synthetic 600 m north-south no-truck road with only 2 vertices
  const longNoTruckWay = {
    id: 'way/13296416/0',
    osmRef: 'way/13296416',
    tags: { highway: 'residential', name: '3rd Avenue', hgv: 'no' },
    coords: [[33.981991, -118.320645], [33.979993, -118.320661]],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  // Candidate route travels ~60 m along the middle of the ~222 m span (nearest vertex > 75 m away!)
  const midSpanRoute = [[33.98125, -118.320651], [33.98070, -118.320655]];
  const nearestVertexDist = Math.min(...longNoTruckWay.coords.map(pt => nearLine(pt, midSpanRoute).distance));
  assert.ok(nearestVertexDist > 70, `expected nearest vertex > 70 m, got ${nearestVertexDist}`);

  const segDist = polylineDistance(longNoTruckWay.coords, midSpanRoute).distance;
  assert.ok(segDist < 1, `expected segment distance < 1 m, got ${segDist}`);

  const safety = validateRouteSafety(midSpanRoute, [], { height: 4.11, weight: 36 }, [longNoTruckWay]);
  assert.equal(safety.safe, false);
  assert.equal(safety.blocking.length, 1);
  assert.equal(safety.blocking[0].feature.id, 'way/13296416/0');

  // Also verify crossing segments (X-intersection where all endpoints are > 100 m apart)
  const crossing = segmentDistance([34.0, -118.25], [34.004, -118.25], [34.002, -118.253], [34.002, -118.247]);
  assert.equal(crossing.distance, 0);

  // Parallel safe street 55 m east must remain safe
  const parallelSafeRoute = [[33.98125, -118.32005], [33.98070, -118.32005]];
  assert.equal(validateRouteSafety(parallelSafeRoute, [], { height: 4.11, weight: 36 }, [longNoTruckWay]).safe, true);
});

test('Blocker 2: explicit can-pass override applies ONLY to target way and leaves parallel road ~33 m away intact', () => {
  // Two parallel roads ~33 m apart (0.00036 deg lon at 34 N ≈ 33.2 m)
  const wayA = {
    id: 'way/201/0',
    osmRef: 'way/201',
    tags: { highway: 'residential', name: 'Road A', hgv: 'no' },
    coords: [[34.050, -118.24000], [34.052, -118.24000]],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  const wayB = {
    id: 'way/202/0',
    osmRef: 'way/202',
    tags: { highway: 'residential', name: 'Road B', hgv: 'no' },
    coords: [[34.050, -118.23964], [34.052, -118.23964]],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  const sep = distance([34.051, -118.24000], [34.051, -118.23964]);
  assert.ok(sep > 30 && sep < 40, `expected parallel separation 30-40 m, got ${sep}`);

  // Explicit can-pass on Way A must NOT touch Way B!
  const canA = {
    id: 'edit-a',
    type: 'can',
    lat: 34.051,
    lng: -118.24000,
    osmRef: 'way/201',
    osmFeatureId: 'way/201/0',
    notes: 'Road A open for local trucks',
    updated_at: '2026-01-01T00:00:00Z',
  };
  const res = applyDriverOverrides([wayA, wayB], [canA]);
  const entryA = res.osmEntries.find(x => x.feature.id === 'way/201/0');
  const entryB = res.osmEntries.find(x => x.feature.id === 'way/202/0');
  assert.equal(entryA.overrideType, 'can');
  assert.equal(entryA.effectiveRestrictions.length, 0);
  assert.equal(entryB.overrideType, null);
  assert.equal(entryB.effectiveRestrictions.length, 1);
  assert.equal(res.effectiveFeatures.length, 1);
  assert.equal(res.effectiveFeatures[0].id, 'way/202/0');
  // Routing along Way B is still blocked
  assert.equal(validateRouteSafety(wayB.coords, [], { weight: 20 }, res.effectiveFeatures).safe, false);

  // Explicit osmRef for a non-existent way sitting right next to Way B must NOT fall through spatially!
  const canMissing = {
    id: 'edit-missing',
    type: 'can',
    lat: 34.051,
    lng: -118.23964,
    osmRef: 'way/999999',
    notes: 'Should not clear Way B',
    updated_at: '2026-01-02T00:00:00Z',
  };
  const resMissing = applyDriverOverrides([wayB], [canMissing]);
  assert.equal(resMissing.osmEntries[0].overrideType, null);
  assert.equal(resMissing.effectiveFeatures.length, 1);

  // Ambiguous unlinked spatial can-pass on stacked/adjacent roads (5 m apart) refuses to clear either road!
  const stackedB = { ...wayB, coords: [[34.050, -118.23995], [34.052, -118.23995]] };
  const spatialAmbiguousCan = {
    id: 'edit-ambig',
    type: 'can',
    lat: 34.051,
    lng: -118.23998,
    notes: 'Unlinked click between stacked roads',
    updated_at: '2026-01-03T00:00:00Z',
  };
  const resAmbig = applyDriverOverrides([wayA, stackedB], [spatialAmbiguousCan]);
  assert.equal(resAmbig.effectiveFeatures.length, 2);
});

test('Blocker 3: composing weight and height driver corrections on same feature preserves both', () => {
  const osmBridge = {
    id: 'way/300/0',
    osmRef: 'way/300',
    tags: { highway: 'primary', name: 'Composition Bridge' },
    coords: [[34.050, -118.240], [34.052, -118.240]],
    restrictions: [{ kind: 'height', raw: '13\'0"', value: 3.9624, key: 'maxheight' }],
  };
  // First add 5 t weight limit, then add 5 m height limit on same OSM feature
  const weightEdit = {
    id: 'e-weight',
    type: 'restriction',
    lat: 34.051,
    lng: -118.240,
    osmRef: 'way/300',
    osmFeatureId: 'way/300/0',
    weight: 5,
    weightRaw: '5 t',
    notes: 'Bridge weight cap 5 t',
    updated_at: '2026-01-01T00:00:00Z',
  };
  const heightEdit = {
    id: 'e-height',
    type: 'restriction',
    lat: 34.051,
    lng: -118.240,
    osmRef: 'way/300',
    osmFeatureId: 'way/300/0',
    height: 5,
    heightRaw: '5 m',
    notes: 'Measured 5 m clearance',
    updated_at: '2026-01-02T00:00:00Z',
  };
  const res = applyDriverOverrides([osmBridge], [weightEdit, heightEdit]);
  assert.equal(res.effectiveFeatures.length, 1);
  const effRs = res.effectiveFeatures[0].restrictions;
  assert.equal(effRs.find(r => r.kind === 'weight')?.value, 5);
  assert.equal(effRs.find(r => r.kind === 'height')?.value, 5);

  // 10 t truck (height 4.1 m < 5 m) must STILL be blocked by the 5 t weight correction!
  const safety = validateRouteSafety(osmBridge.coords, [], { weight: 10, height: 4.1 }, res.effectiveFeatures);
  assert.equal(safety.safe, false);
  assert.equal(safety.blocking.length, 1);
  assert.equal(safety.blocking[0].restriction.kind, 'weight');

  // Reverse sequence (height first, then weight) also preserves both
  const resRev = applyDriverOverrides(
    [osmBridge],
    [
      { ...heightEdit, updated_at: '2026-01-01T00:00:00Z' },
      { ...weightEdit, updated_at: '2026-01-02T00:00:00Z' },
    ]
  );
  assert.equal(resRev.effectiveFeatures[0].restrictions.find(r => r.kind === 'weight')?.value, 5);
  assert.equal(resRev.effectiveFeatures[0].restrictions.find(r => r.kind === 'height')?.value, 5);
});

test('Major: partial Overpass tile refresh preserves failed tile features and updates succeeded tiles', () => {
  const tile0 = [33.4, -119.0, 34.125, -117.9];
  const tile1 = [33.4, -117.9, 34.125, -116.8];
  const existing = [
    { type: 'way', id: 10, tags: { highway: 'primary', hgv: 'no' }, geometry: [{ lat: 34.0, lon: -118.2 }, { lat: 34.01, lon: -118.2 }] },
    { type: 'way', id: 20, tags: { highway: 'primary', maxheight: '12\'9"' }, geometry: [{ lat: 33.8, lon: -117.5 }, { lat: 33.81, lon: -117.5 }] },
  ];
  // Tile 0 succeeds with updated way/10 + new way/11; Tile 1 FAILS
  const merged = mergeOverpassTileResults(existing, [
    {
      bbox: tile0,
      ok: true,
      elements: [
        { type: 'way', id: 10, tags: { highway: 'primary', hgv: 'no', name: 'Updated' }, geometry: [{ lat: 34.0, lon: -118.2 }, { lat: 34.01, lon: -118.2 }] },
        { type: 'node', id: 11, lat: 34.05, lon: -118.24, tags: { traffic_sign: 'maxheight', maxheight: '13\'5"' } },
      ],
    },
    { bbox: tile1, ok: false, elements: [] },
  ]);
  assert.equal(merged.partial, true);
  assert.equal(merged.tilesOk, 1);
  assert.equal(merged.tilesTotal, 2);
  const ids = merged.elements.map(e => `${e.type}/${e.id}`).sort();
  assert.deepEqual(ids, ['node/11', 'way/10', 'way/20']);
  assert.equal(merged.elements.find(e => e.id === 10).tags.name, 'Updated');
  assert.equal(merged.elements.find(e => e.id === 20).tags.maxheight, '12\'9"');

  // If 0 tiles succeed, existing snapshot remains completely untouched
  const allFailed = mergeOverpassTileResults(existing, [
    { bbox: tile0, ok: false, elements: [] },
    { bbox: tile1, ok: false, elements: [] },
  ]);
  assert.equal(allFailed.changed, false);
  assert.equal(allFailed.elements.length, 2);
});

test('Major: axle-weight exceedance hard-blocks navigation just like gross weight', () => {
  const axleCap = {
    id: 'way/400/0',
    osmRef: 'way/400',
    tags: { highway: 'secondary', name: 'Axle Cap Bridge' },
    coords: [[34.05, -118.24], [34.052, -118.24]],
    restrictions: [{ kind: 'axle', raw: '5 t', value: 5, key: 'maxaxleload' }],
  };
  const blocked = validateRouteSafety(axleCap.coords, [], { axle: 10 }, [axleCap]);
  assert.equal(blocked.safe, false);
  assert.equal(blocked.blocking.length, 1);
  assert.equal(blocked.blocking[0].restriction.kind, 'axle');

  const safe = validateRouteSafety(axleCap.coords, [], { axle: 4 }, [axleCap]);
  assert.equal(safe.safe, true);
});

test('Honesty: snapshot metadata accurately records partial tile-2-3 instead of claiming 15/15 full success', () => {
  const data = JSON.parse(fs.readFileSync('data/osm-snapshot.json', 'utf8'));
  const snap = data.snapshot;
  assert.equal(snap.tilesFullSucceeded, 14);
  assert.equal(snap.tilesPartial, 1);
  assert.equal(snap.tilesTotal, 15);
  assert.equal(snap.subtileUnitsSucceeded, 59);
  assert.equal(snap.subtileUnitsTotal, 60);
  assert.ok(!snap.coverage.includes('15/15'), 'coverage must not over-claim 15/15 full success');
  const tile23 = snap.tiles.find(t => t.tile === 'tile-2-3');
  assert.ok(tile23 && /partial/i.test(tile23.status));
});

test('Major: popup stacking CSS and app host escape .leaflet-map-pane stacking context above all map overlays', () => {
  const css = fs.readFileSync('style.css', 'utf8');
  const appSrc = fs.readFileSync('app.js', 'utf8');
  const extractZ = selectorRegex => {
    const m = css.match(selectorRegex);
    assert.ok(m, `missing CSS rule for ${selectorRegex}`);
    return Number(m[1]);
  };
  // Ensure neither #map nor .map-shell sets a z-index trap
  const mapRule = css.match(/#map\s*\{([^}]*)\}/);
  const shellRule = css.match(/\.map-shell\s*\{([^}]*)\}/);
  assert.ok(mapRule && !/z-index\s*:/.test(mapRule[1]), '#map must not create a z-index stacking trap');
  assert.ok(shellRule && !/z-index\s*:/.test(shellRule[1]), '.map-shell must not create a z-index stacking trap');

  const popupHostZ = extractZ(/\.leaflet-popup-top-host\s*\{[^}]*z-index\s*:\s*(\d+)/);
  const mapTopZ = extractZ(/\.map-top\s*\{[^}]*z-index\s*:\s*(\d+)/);
  const legendZ = extractZ(/\.legend\s*\{[^}]*z-index\s*:\s*(\d+)/);
  const actionsZ = extractZ(/\.map-actions\s*\{[^}]*z-index\s*:\s*(\d+)/);
  const desktopAlertZ = extractZ(/\.alert-box\s*\{[^}]*z-index\s*:\s*(\d+)/);
  const mobileAlertZ = extractZ(/@media\s*\(max-width:\s*800px\)[\s\S]*?\.alert-box\s*\{[^}]*z-index\s*:\s*(\d+)/);

  assert.ok(popupHostZ > mapTopZ && popupHostZ > legendZ && popupHostZ > actionsZ, 'popup host must float above map-top/legend/map-actions');
  assert.ok(popupHostZ > desktopAlertZ && popupHostZ > mobileAlertZ, 'popup host must float above desktop and mobile alert banners');
  assert.ok(appSrc.includes('leaflet-popup-top-host') && appSrc.includes("map.getPane('popupPane')"), 'app.js must mount popupPane into top-level host');
  assert.ok(appSrc.includes('autoPanPaddingTopLeft') && appSrc.includes('autoPanPaddingBottomRight'), 'POPUP_OPTS must preserve autoPanPadding');
});

test('Minor: decimal-feet driver height marker round-trips cleanly on re-edit', () => {
  const first = parseDriverDimensionInput('13.5', 'ft');
  assert.ok(first);
  assert.equal(first.raw, '13\'6" (13.5 ft)');
  const roundTrip = parseDriverDimensionInput(first.raw, 'ft');
  assert.ok(roundTrip, 'saved decimal-feet raw label must still parse on re-edit');
  assert.ok(Math.abs(roundTrip.value - 4.1148) < 0.0001);
});

// === CODEX REVIEW 2 + SYSTEMIC GEOMETRY & US UNITS TESTS ===

test('Codex Review2 Blocker: unlinked can-pass on legal road 11 m away must NOT clear parallel no-truck road', () => {
  // Parallel no-truck road at lon -118.24000; legal unrestricted road ~11.06 m east at lon -118.23988
  const bannedRoad = {
    id: 'way/501/0',
    osmRef: 'way/501',
    tags: { highway: 'residential', name: 'Banned Neighbor St', hgv: 'no' },
    coords: [[34.050, -118.24000], [34.052, -118.24000]],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  const sep = distance([34.051, -118.24000], [34.051, -118.23988]);
  assert.ok(sep > 9 && sep < 13, `expected ~11 m separation, got ${sep}`);

  // Unlinked "can pass" (no osmRef / osmFeatureId) placed on the legal parallel road
  const unlinkedCan = {
    id: 'can-unlinked-11m',
    type: 'can',
    lat: 34.051,
    lng: -118.23988,
    notes: 'Legal road next door is open',
    updated_at: '2026-01-01T00:00:00Z',
  };
  const res = applyDriverOverrides([bannedRoad], [unlinkedCan]);
  assert.equal(res.osmEntries[0].overrideType, null, 'unlinked can-pass must never suppress OSM feature');
  assert.equal(res.effectiveFeatures.length, 1);
  assert.equal(validateRouteSafety(bannedRoad.coords, [], { weight: 30 }, res.effectiveFeatures).safe, false);
});

test('Codex Review2 Major: grade-separated I-5 crossing over Arroyo Seco Parkway is safe; along-road travel still blocks', () => {
  // Real snapshot geometry: I-5 way/124100056/0 (bridge=yes, layer=1, hgv=designated) crossing Arroyo Seco way/32504702/0 (hgv=no)
  const i5Tags = { highway: 'motorway', bridge: 'yes', layer: '1', hgv: 'designated', name: 'Golden State Freeway', ref: 'I 5' };
  const i5Coords = [
    [34.083065, -118.228009],
    [34.082794, -118.227174],
    [34.082144, -118.224923],
    [34.081949, -118.224367],
    [34.08183, -118.224062],
    [34.081626, -118.223606],
    [34.081401, -118.223158],
    [34.081172, -118.222741],
    [34.080901, -118.222328],
    [34.080708, -118.222044],
  ];
  const arroyoSeco = {
    id: 'way/32504702/0',
    osmRef: 'way/32504702',
    tags: { highway: 'motorway', hgv: 'no', name: 'Arroyo Seco Parkway' },
    coords: [
      [34.082161, -118.223679],
      [34.082045, -118.223908],
      [34.081943, -118.224077],
      [34.081291, -118.224961],
    ],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };

  assert.equal(parseOsmLayer(i5Tags), 1);
  assert.equal(parseOsmLayer(arroyoSeco.tags), 0);
  const overlap = classifyRouteFeatureOverlap(arroyoSeco.coords, i5Coords, 25);
  assert.equal(overlap.relation, 'crossing');
  assert.ok(overlap.crossingAngle > 50);

  // Safe BOTH without explicit routeContext (geometry detects steep crossing) AND with per-segment routeContext (layer=1 vs 0)
  const safetyNoCtx = validateRouteSafety(i5Coords, [], { height: 4.11, weight: 36 }, [arroyoSeco]);
  assert.equal(safetyNoCtx.safe, true, 'I-5 crossing over Arroyo Seco must not false-block');
  const safetyWithCtx = validateRouteSafety(
    i5Coords,
    [],
    { height: 4.11, weight: 36 },
    [arroyoSeco],
    { segments: [{ startIndex: 0, endIndex: i5Coords.length - 1, osmRef: 'way/124100056', tags: i5Tags }] }
  );
  assert.equal(safetyWithCtx.safe, true);

  // Driving ALONG Arroyo Seco Parkway itself MUST still hard-block!
  const alongArroyo = validateRouteSafety(arroyoSeco.coords, [], { height: 4.11, weight: 36 }, [arroyoSeco]);
  assert.equal(alongArroyo.safe, false);
  assert.equal(alongArroyo.blocking.length, 1);

  // At-grade perpendicular crossing across a residential hgv=no side street is safe, but turning onto it blocks!
  const bannedSideSt = {
    id: 'way/601/0',
    osmRef: 'way/601',
    tags: { highway: 'residential', hgv: 'no', name: 'Quiet Side St' },
    coords: [[34.050, -118.240], [34.054, -118.240]],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  const crossOnlyRoute = [[34.052, -118.243], [34.052, -118.237]];
  assert.equal(validateRouteSafety(crossOnlyRoute, [], { weight: 30 }, [bannedSideSt]).safe, true);
  const turnOntoRoute = [[34.052, -118.243], [34.052, -118.240], [34.053, -118.240]];
  assert.equal(validateRouteSafety(turnOntoRoute, [], { weight: 30 }, [bannedSideSt]).safe, false);
});

test('Systemic geometry audit: entire snapshot retains exact 1:1 OSM way geometry, filters off-road parking/service lots, and uses smoothFactor: 0', async () => {
  const snap = JSON.parse(fs.readFileSync('data/osm-snapshot.json', 'utf8'));
  const audit = auditSnapshotGeometry(snap);
  assert.equal(audit.ok, true, `Geometry audit found issues: ${JSON.stringify(audit.issues.slice(0, 5))}`);
  assert.ok(audit.checkedCount > 5500, `Expected >5500 public road features, got ${audit.checkedCount}`);

  // Specifically verify La Palma Ave & Miller St (Anaheim) parking-lot service drives are NOT rendered as public no-truck roads!
  const parsed = fromOverpass(snap);
  const ids = new Set(parsed.map(f => f.osmRef));
  for (const lotId of ['way/575155256', 'way/1516910796', 'way/1516910798']) {
    assert.equal(ids.has(lotId), false, `${lotId} is an unnamed parking-lot service road and must be filtered`);
  }

  // Verify app.js uses smoothFactor: 0 on rendered OSM polylines so Leaflet never smooths vertices off roads
  const appSrc = fs.readFileSync('app.js', 'utf8');
  const renderOsmBlock = appSrc.slice(appSrc.indexOf('function renderOSM()'), appSrc.indexOf('function driverBadgeHtml'));
  assert.ok(renderOsmBlock.includes('L.polyline(coords, style)'));
  const { restrictionOverlayStyle } = await import('../core.js');
  assert.equal(restrictionOverlayStyle().smoothFactor, 0);

  // Verify auditSnapshotGeometry actually catches corrupted/joined/off-way geometry!
  const tampered = {
    elements: [
      {
        type: 'way',
        id: 999999,
        tags: { highway: 'primary', hgv: 'no', name: 'Tampered Way' },
        geometry: [{ lat: 34.05, lon: -118.24 }, { lat: 34.09, lon: -118.24 }], // ~4.4 km single-segment jump!
      },
    ],
  };
  const badAudit = auditSnapshotGeometry(tampered);
  assert.equal(badAudit.ok, false);
  assert.ok(badAudit.issues.some(i => i.reason === 'teleport_segment_jump'));
});

// === CODEX REVIEW 3 REWORK REGRESSION TESTS ===

test('Codex Review3 Blocker 1: legacy metric/ton vehicle profile migrates safely to ft/lbs and survives repeated save/reload', () => {
  const legacySaved = {
    height: '4.11',
    heightUnit: 'm',
    length: '20',
    lengthUnit: 'm',
    width: '2.59',
    widthUnit: 'm',
    weight: '36',
    weightUnit: 't',
    axle: '15',
    axleUnit: 't',
  };
  const origPhysical = vehicleFromForm(legacySaved);
  assert.equal(origPhysical.height, 4.11);
  assert.equal(origPhysical.length, 20);
  assert.equal(origPhysical.weight, 36);

  // Load 1 -> migrate to US units (ft / lb)
  const m1 = migrateVehicleProfile(legacySaved);
  assert.equal(m1.migrated, true);
  assert.equal(m1.profile.heightUnit, 'ft');
  assert.equal(m1.profile.lengthUnit, 'ft');
  assert.equal(m1.profile.widthUnit, 'ft');
  assert.equal(m1.profile.weightUnit, 'lb');
  assert.equal(m1.profile.axleUnit, 'lb');

  // Simulate consecutive save #1 -> reload -> save #2 -> reload
  const save1 = migrateVehicleProfile(m1.profile).profile;
  const reload1 = migrateVehicleProfile(save1).profile;
  const save2 = migrateVehicleProfile(reload1).profile;
  const finalVehicle = vehicleFromForm(save2);

  // Physical dimensions used for safety must stay >= original (never shrink 4.11 m to ~1.25 m!)
  assert.ok(finalVehicle.height >= 4.11 && finalVehicle.height < 4.111, `height drifted to ${finalVehicle.height}`);
  assert.ok(finalVehicle.length >= 20 && finalVehicle.length < 20.001, `length drifted to ${finalVehicle.length}`);
  assert.ok(finalVehicle.width >= 2.59 && finalVehicle.width < 2.591, `width drifted to ${finalVehicle.width}`);
  assert.ok(finalVehicle.weight >= 36 && finalVehicle.weight < 36.001, `weight drifted to ${finalVehicle.weight}`);
  assert.ok(finalVehicle.axle >= 15 && finalVehicle.axle < 15.001, `axle drifted to ${finalVehicle.axle}`);
});

test('Codex Review3 Blocker 2: lbs and ft/in edit round-trip floors consistently and never raises a stored limit', () => {
  const oneTonneEdit = {
    id: 'w-1t',
    type: 'restriction',
    lat: 34.05,
    lng: -118.24,
    weight: 1,
    weightRaw: '1 t',
    height: 4.0,
    heightRaw: '4.0 m',
    notes: 'Original note',
  };
  // Display floors 1 t -> 2,204 lbs (never 2,205 lbs), 4.0 m -> 13'1" (never 13'2")
  assert.equal(formatWeightLbs(oneTonneEdit.weight, oneTonneEdit.weightRaw), '2,204 lbs');
  assert.equal(formatWeightLbsNumber(oneTonneEdit.weight, oneTonneEdit.weightRaw), 2204);

  // Opening edit dialog fills floored values (2204, NOT 2205)
  const formInit = prepareEditFormFields(oneTonneEdit);
  assert.equal(formInit.weightInput, '2204');
  assert.equal(formInit.weightUnit, 'lb');
  assert.equal(formInit.heightInput, '13\'1"');
  assert.equal(formInit.heightUnit, 'ft');

  // Re-saving after changing ONLY notes preserves exact canonical values (never raises limit!)
  const unchangedSave = resolveEditLimitSubmission(
    oneTonneEdit,
    { ...formInit, notes: 'Edited note only' },
    formInit
  );
  assert.equal(unchangedSave.ok, true);
  assert.equal(unchangedSave.weight, 1);
  assert.equal(unchangedSave.height, 4.0);
  assert.equal(formatWeightLbs(unchangedSave.weight, unchangedSave.weightRaw), '2,204 lbs');

  // Even if user explicitly re-enters the floored displayed value '2204' lbs or 13'1", stored limit never increases
  const retypedSave = resolveEditLimitSubmission(
    { ...oneTonneEdit, weight: 0, height: 0 },
    { type: 'restriction', weightInput: '2204', weightUnit: 'lb', heightInput: '13\'1"', heightUnit: 'ft' },
    { type: 'restriction', weightInput: '', weightUnit: 'lb', heightInput: '', heightUnit: 'ft' }
  );
  assert.equal(retypedSave.ok, true);
  assert.ok(retypedSave.weight <= 1, `re-typed 2204 lbs raised limit to ${retypedSave.weight} t`);
  assert.equal(formatWeightLbs(retypedSave.weight, retypedSave.weightRaw), '2,204 lbs');
  assert.ok(retypedSave.height <= 4.0, `re-typed 13'1" raised limit to ${retypedSave.height} m`);
});

test('Codex Review3 Blocker 3: unknown, multi-value, and conditional limits never leak raw metric/ton strings', () => {
  // Multi-value metric height -> floored ft/in only + 需核实
  const multiH = label(restrictions({ maxheight: '3.89 m; 4.0 m' })[0]);
  assert.equal(multiH, '限高 12\'9" / 13\'1"（需核实）');
  assert.ok(!/3\.89|4\.0|\bm\b/i.test(multiH));

  // Conditional metric weight -> floored lbs + 条件限行，需核实
  const condW = label(restrictions({ maxweight: '5 t @ (Mo-Fr)' })[0]);
  assert.equal(condW, '限重 11,023 lbs（条件限行，需核实）');
  assert.ok(!/5\s*t|Mo-Fr/i.test(condW));

  // Unparseable / odd formats -> generic fallback, NEVER echo raw metric/ton text
  for (const raw of ['below_default', '< 3.8 m', 'varies 4.1 m', '12 elephants']) {
    const lbl = label(restrictions({ maxheight: raw })[0]);
    assert.equal(lbl, '限高 限制值需核实');
    assert.ok(!/3\.8|4\.1|\bm\b|elephants|below_default/i.test(lbl));
  }
  const oddW = label(restrictions({ maxweight: 'around 5 t / 10 t' })[0]);
  assert.equal(oddW, '限重 限制值需核实');
  assert.ok(!/\bt\b|5|10/i.test(oddW));

  // Conditional bans with metric/ton expressions never leak raw numbers/units
  const condBanMetric = label(restrictions({ 'hgv:conditional': 'no @ (weight>3)' })[0]);
  assert.equal(condBanMetric, '有条件限行（限制值需核实）');
  const condBanShortTon = label(restrictions({ 'hgv:conditional': 'designated @ (weight<7st)' })[0]);
  assert.equal(condBanShortTon, '有条件限行（限制值需核实）');

  // Standalone inches (real snapshot width: 96") parses to 8'0"
  const width96 = restrictions({ maxwidth: '96"' })[0];
  assert.equal(label(width96), '限宽 8\'0"');

  // Entire bundled snapshot produces ZERO raw metric/ton unit leaks in label()
  const snap = JSON.parse(fs.readFileSync('data/osm-snapshot.json', 'utf8'));
  for (const f of fromOverpass(snap)) {
    for (const r of f.restrictions) {
      const out = label(r).replace(/ [\d.]+ t \/ [\d,]+ lbs/g, ' dual-weight');
      assert.ok(
        !/\d\s*(?:m|cm|mm|kg|t|st|tons?|tonnes?)\b/i.test(out) && !/weight\s*[<>]/i.test(out),
        `Leaked raw metric/ton text in label(${f.id}): ${out}`
      );
    }
  }
});

test('Codex Review3 Blocker 4 + Potential Major: duplicate vertices, 30-deg oblique crossing, and per-segment layer context', () => {
  // Repro 1: Real I-5 over Arroyo Seco with TWO consecutive identical coordinates inserted at the crossing
  const arroyoSeco = {
    id: 'way/32504702/0',
    osmRef: 'way/32504702',
    tags: { highway: 'motorway', hgv: 'no', name: 'Arroyo Seco Parkway' },
    coords: [
      [34.082161, -118.223679],
      [34.082045, -118.223908],
      [34.081943, -118.224077],
      [34.081291, -118.224961],
    ],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  const i5WithDuplicates = [
    [34.083065, -118.228009],
    [34.082794, -118.227174],
    [34.082144, -118.224923],
    [34.081949, -118.224367],
    [34.0818729229, -118.2241720125],
    [34.0818729229, -118.2241720125], // duplicate consecutive coordinate!
    [34.08183, -118.224062],
    [34.081626, -118.223606],
    [34.081401, -118.223158],
    [34.081172, -118.222741],
    [34.080901, -118.222328],
    [34.080708, -118.222044],
  ];
  assert.equal(deduplicateCoordsWithIndices(i5WithDuplicates).length, i5WithDuplicates.length - 1);
  assert.equal(
    validateRouteSafety(i5WithDuplicates, [], { height: 4.11, weight: 36 }, [arroyoSeco]).safe,
    true,
    'Duplicate identical vertices on I-5 crossing must NOT flip safe:true to safe:false'
  );

  // Repro 2: ~30-degree oblique crossing (no layer context passed) must NOT be treated as along-road travel
  const noTruckWay = {
    id: 'way/701/0',
    osmRef: 'way/701',
    tags: { highway: 'secondary', hgv: 'no', name: 'Lower Banned Way' },
    coords: [[34.05, -118.24], [34.052, -118.24]],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  const obliqueRoute30Deg = [[34.05, -118.240697], [34.052, -118.239303]];
  const ov30 = classifyRouteFeatureOverlap(noTruckWay.coords, obliqueRoute30Deg, 25);
  assert.equal(ov30.relation, 'crossing');
  assert.equal(
    validateRouteSafety(obliqueRoute30Deg, [], { height: 4.11, weight: 36 }, [noTruckWay]).safe,
    true,
    '~30 deg oblique crossing without along-road overlap must not false-block'
  );

  // Potential Major: layer=1 overpass followed later by an at-grade layer=0 turn onto a layer=0 no-truck road MUST block!
  const lowerParallelBan = {
    id: 'way/702/0',
    osmRef: 'way/702',
    tags: { highway: 'primary', hgv: 'no', name: 'Lower Deck Ban' },
    coords: [[34.050, -118.240], [34.052, -118.240]], // layer=0
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  const laterSurfaceBan = {
    id: 'way/703/0',
    osmRef: 'way/703',
    tags: { highway: 'residential', hgv: 'no', name: 'Later Surface Ban St' },
    coords: [[34.052, -118.238], [34.054, -118.238]], // layer=0
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  // Route: seg 0..1 on layer=1 overpass directly above lowerParallelBan; seg 1..2 descends to layer=0; seg 2..3 turns onto laterSurfaceBan!
  const mixedLayerRoute = [
    [34.050, -118.240], // idx 0
    [34.052, -118.240], // idx 1 (end of layer=1 overpass)
    [34.052, -118.238], // idx 2 (at-grade connector)
    [34.054, -118.238], // idx 3 (driving along laterSurfaceBan!)
  ];
  const perSegContext = {
    segments: [
      { startIndex: 0, endIndex: 1, layer: 1, bridge: 'yes', osmRef: 'way/9001' },
      { startIndex: 1, endIndex: 3, layer: 0, osmRef: 'way/9002' },
    ],
  };
  const mixedRes = validateRouteSafety(
    mixedLayerRoute,
    [],
    { height: 4.11, weight: 36 },
    [lowerParallelBan, laterSurfaceBan],
    perSegContext
  );
  assert.equal(mixedRes.safe, false, 'At-grade turn onto later layer=0 no-truck road must STILL block');
  assert.equal(mixedRes.blocking.length, 1);
  assert.equal(mixedRes.blocking[0].feature.id, 'way/703/0', 'Should block ONLY on laterSurfaceBan, NOT layer=1 overpass');

  // Legacy whole-route { layer: 1 } without per-segment ranges must NEVER waive at-grade bans!
  const wholeRouteAttempt = validateRouteSafety(
    laterSurfaceBan.coords,
    [],
    { height: 4.11, weight: 36 },
    [laterSurfaceBan],
    { layer: 1, bridge: 'yes' }
  );
  assert.equal(wholeRouteAttempt.safe, false, 'Whole-route layer context must never waive restrictions');
});

test('Valley Blvd / Ferrero Lane (way/13388285): display-only curb trim uses real OSM cross-street evidence while routing keeps full geometry (5/8/10/12 m entry all block)', () => {
  const snap = JSON.parse(fs.readFileSync('data/osm-snapshot.json', 'utf8'));
  const rawFerrero = snap.elements.find(e => e.type === 'way' && e.id === 13388285);
  assert.ok(rawFerrero, 'Ferrero Lane way/13388285 must exist in snapshot');
  const rawCoords = rawFerrero.geometry.map(p => [p.lat, p.lon]);
  const valleyCenterlineNode = rawCoords[rawCoords.length - 1]; // [34.011183, -117.937896] on Valley Blvd centerline
  const prevNode = rawCoords[rawCoords.length - 2];

  // Verify snapshot carries verified shared-node OSM junction evidence for Valley Boulevard at Ferrero Lane's south end
  const ferreroJunc = snap.junctions?.['way/13388285']?.end;
  assert.ok(ferreroJunc, 'Snapshot must contain real OSM junction record for way/13388285 south end');
  assert.ok(ferreroJunc.sharedNodeId != null, 'Junction record must carry verified OSM sharedNodeId');
  assert.match(ferreroJunc.name || '', /Valley Boulevard/i);
  assert.equal(ferreroJunc.highway, 'primary');

  const parsed = fromOverpass(snap);
  const ferrero = parsed.find(f => f.osmRef === 'way/13388285');
  assert.ok(ferrero, 'Ferrero Lane must remain a restricted hgv=no way');

  // 1. Canonical `coords` MUST remain 100% untrimmed OSM way geometry for routing, alerts, and overrides!
  assert.deepEqual(ferrero.coords, rawCoords);

  // 2. Display-only `displayCoords` stops back at Valley Blvd's north curb using real cross-street width/lanes/class
  const expectedHalfW = estimateRoadHalfWidthMeters(ferreroJunc);
  assert.ok(expectedHalfW >= 10 && expectedHalfW <= 16, `expected primary arterial half-width ~10-15 m, got ${expectedHalfW}`);
  const dispSouthEnd = ferrero.displayCoords[ferrero.displayCoords.length - 1];
  const setbackM = distance(dispSouthEnd, valleyCenterlineNode);
  assert.ok(Math.abs(setbackM - expectedHalfW) < 0.5, `expected display setback ~${expectedHalfW} m, got ${setbackM.toFixed(2)} m`);
  assert.ok(nearLine(dispSouthEnd, rawCoords).distance < 0.05);
  assert.ok(dispSouthEnd[0] > valleyCenterlineNode[0], 'Display south end must sit north of Valley Blvd centerline');

  // 3. Codex Review4 Blocker 1 exact reproduction: entering Ferrero north from Valley Blvd centerline
  //    by 5 m, 8 m, 10 m, and 12 m MUST ALL return safe: false!
  const exactCodex12m = [
    [34.011183, -117.937896],
    [34.01129007012617, -117.93787970671994],
  ];
  assert.equal(
    validateRouteSafety(exactCodex12m, [], { height: 4.11, weight: 36 }, [ferrero]).safe,
    false,
    'Exact Codex 12 m entry into Ferrero Lane must be blocked (safe:false)'
  );
  const segLen = distance(valleyCenterlineNode, prevNode);
  for (const enterM of [5, 8, 10, 12]) {
    const t = enterM / segLen;
    const targetPt = [
      valleyCenterlineNode[0] + t * (prevNode[0] - valleyCenterlineNode[0]),
      valleyCenterlineNode[1] + t * (prevNode[1] - valleyCenterlineNode[1]),
    ];
    const shortEntry = [valleyCenterlineNode, targetPt];
    const res = validateRouteSafety(shortEntry, [], { height: 4.11, weight: 36 }, [ferrero]);
    assert.equal(res.safe, false, `Entering Ferrero Lane by ${enterM} m must return safe:false`);
  }

  // Verify app.js renders `displayCoords` with `lineCap: 'butt'` and `smoothFactor: 0`
  const appSrc = fs.readFileSync('app.js', 'utf8');
  const renderOsmBlock = appSrc.slice(appSrc.indexOf('function renderOSM()'), appSrc.indexOf('function driverBadgeHtml'));
  assert.ok(renderOsmBlock.includes('restrictionOverlayParts(f.displayCoords || f.coords, view)'));
  assert.ok(renderOsmBlock.includes('L.polyline(coords, style)'));
  const styleSource = fs.readFileSync('core.js', 'utf8').split('export function restrictionOverlayStyle')[1];
  assert.ok(styleSource.includes("lineCap: 'butt'"));
  assert.ok(styleSource.includes('smoothFactor: 0'));
});

// === CODEX REVIEW 4 REWORK REGRESSION TESTS ===

test('Codex Review4 Blocker 2: T-junction of different-named hgv=no roads trims side street; collinear unnamed maxweight segments keep 0 m gap; audit detects overhang', () => {
  // Repro 1: Two differently named hgv=no roads forming a T-junction (Side Ave hitting middle of Cross Blvd)
  const tJunctionSnap = {
    elements: [
      {
        type: 'way',
        id: 8101,
        tags: { highway: 'primary', lanes: '4', name: 'Cross Boulevard', hgv: 'no' },
        geometry: [{ lat: 34.050, lon: -118.242 }, { lat: 34.050, lon: -118.240 }, { lat: 34.050, lon: -118.238 }],
      },
      {
        type: 'way',
        id: 8102,
        tags: { highway: 'residential', name: 'Side Avenue', hgv: 'no' },
        geometry: [{ lat: 34.052, lon: -118.240 }, { lat: 34.050, lon: -118.240 }],
      },
    ],
  };
  const parsedT = fromOverpass(tJunctionSnap);
  const side = parsedT.find(f => f.osmId === 8102);
  const expectedSetback = estimateRoadHalfWidthMeters({ highway: 'primary', lanes: '4' }); // 8.5 m
  // Side Avenue's display end at Cross Blvd MUST be trimmed by ~8.5 m, NOT left at Cross Blvd centerline!
  assert.ok(side.junctionTrim && Math.abs(side.junctionTrim.endM - expectedSetback) < 0.1);
  assert.ok(Math.abs(distance(side.displayCoords[side.displayCoords.length - 1], [34.050, -118.240]) - expectedSetback) < 0.2);
  // Side Avenue's north open end has NO crossing road evidence -> MUST NOT be trimmed!
  assert.equal(side.junctionTrim.startM, 0);
  assert.deepEqual(side.displayCoords[0], [34.052, -118.240]);
  // Canonical routing coords stay untrimmed!
  assert.deepEqual(side.coords[side.coords.length - 1], [34.050, -118.240]);
  // Audit passes on properly trimmed T-junction, and FAILS if display overhang is left untrimmed!
  assert.equal(auditSnapshotGeometry(tJunctionSnap).ok, true);
  const untrimmedTampered = parsedT.map(f => (f.osmId === 8102 ? { ...f, displayCoords: f.coords } : f));
  const auditFail = auditSnapshotGeometry(tJunctionSnap, untrimmedTampered);
  assert.equal(auditFail.ok, false, 'Audit MUST catch untrimmed T-junction overhang reaching cross-street centerline');
  assert.ok(auditFail.issues.some(i => i.reason === 'untrimmed_tjunction_overhang' && i.id === 'way/8102/0'));

  // Repro 2: Two unnamed, collinear, end-to-end maxweight=5 segments MUST NOT get a ~22 m gap at shared node!
  const unnamedContSnap = {
    elements: [
      {
        type: 'way',
        id: 8201,
        tags: { highway: 'secondary', maxweight: '5' },
        geometry: [{ lat: 34.050, lon: -118.240 }, { lat: 34.051, lon: -118.240 }],
      },
      {
        type: 'way',
        id: 8202,
        tags: { highway: 'secondary', maxweight: '5' },
        geometry: [{ lat: 34.051, lon: -118.240 }, { lat: 34.052, lon: -118.240 }],
      },
    ],
  };
  const parsedCont = fromOverpass(unnamedContSnap);
  const c1 = parsedCont.find(f => f.osmId === 8201);
  const c2 = parsedCont.find(f => f.osmId === 8202);
  assert.equal(distance(c1.displayCoords[c1.displayCoords.length - 1], [34.051, -118.240]), 0, 'Unnamed collinear segment 1 must keep shared endpoint');
  assert.equal(distance(c2.displayCoords[0], [34.051, -118.240]), 0, 'Unnamed collinear segment 2 must keep shared endpoint');
  assert.equal(auditSnapshotGeometry(unnamedContSnap).ok, true);

  // Short-bridge & maxheight-only eligibility tested through REAL fromOverpass() path (not zero-param helper!)
  const shortBridgeSnap = {
    elements: [
      {
        type: 'way',
        id: 8301,
        tags: { highway: 'primary', name: 'Cross Blvd', hgv: 'no' },
        geometry: [{ lat: 34.050, lon: -118.242 }, { lat: 34.050, lon: -118.238 }],
      },
      {
        type: 'way',
        id: 8302,
        tags: { highway: 'secondary', name: 'Short Underpass', maxheight: '12\'9"' },
        geometry: [{ lat: 34.0502, lon: -118.240 }, { lat: 34.050, lon: -118.240 }], // ~22 m maxheight-only
      },
      {
        type: 'way',
        id: 8303,
        tags: { highway: 'residential', name: 'Short Stub', hgv: 'no' },
        geometry: [{ lat: 34.05025, lon: -118.2405 }, { lat: 34.050, lon: -118.2405 }], // ~28 m (< 35 m threshold)
      },
    ],
  };
  const parsedShort = fromOverpass(shortBridgeSnap);
  const underpass = parsedShort.find(f => f.osmId === 8302);
  const shortStub = parsedShort.find(f => f.osmId === 8303);
  assert.equal(underpass.junctionTrim, null);
  assert.deepEqual(underpass.displayCoords, underpass.coords);
  assert.equal(shortStub.junctionTrim, null);
  assert.deepEqual(shortStub.displayCoords, shortStub.coords);
});

test('Codex Review4 Blocker 3: duplicate vertex at layer boundary must NOT exempt the following ground no-truck segment', () => {
  // Exact Codex reproduction
  const route = [
    [34.052, -118.240], // idx 0
    [34.052, -118.238], // idx 1
    [34.052, -118.238], // idx 2 (duplicate at layer boundary!)
    [34.054, -118.238], // idx 3
  ];
  const segments = [
    { startIndex: 0, endIndex: 2, layer: 1, bridge: 'yes', osmRef: 'way/9001' },
    { startIndex: 2, endIndex: 3, layer: 0, osmRef: 'way/9002' },
  ];
  const groundBan = {
    id: 'way/9900/0',
    osmRef: 'way/9900',
    tags: { highway: 'residential', name: 'Ground No Truck St', hgv: 'no' },
    coords: [[34.052, -118.238], [34.054, -118.238]],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };

  // Verify extracted non-zero segments map accurately to [0,1] and [2,3]
  const segs = extractRouteSegments(route);
  assert.equal(segs.length, 2);
  assert.deepEqual(segs.map(s => [s.startIndex, s.endIndex]), [[0, 1], [2, 3]]);

  // Must hard-block BOTH without context AND with the duplicate-boundary per-segment context!
  assert.equal(validateRouteSafety(route, [], { height: 4.11, weight: 36 }, [groundBan]).safe, false);
  const withCtx = validateRouteSafety(route, [], { height: 4.11, weight: 36 }, [groundBan], { segments });
  assert.equal(withCtx.safe, false, 'Duplicate vertex at layer=1 -> layer=0 boundary must NOT waive ground segment');
  assert.equal(withCtx.blocking.length, 1);
  assert.equal(withCtx.blocking[0].feature.id, 'way/9900/0');

  // Segment whose layer context covers only its start index (crosses a layer boundary) must also NOT waive
  const partialSpanRes = validateRouteSafety(
    [[34.052, -118.238], [34.054, -118.238]],
    [],
    { height: 4.11, weight: 36 },
    [groundBan],
    { segments: [{ startIndex: 0, endIndex: 0, layer: 1, bridge: 'yes' }] }
  );
  assert.equal(partialSpanRes.safe, false);
});

test('Codex Review4 Major A + Review5 Major: real DOM checkValidity() & validity.stepMismatch pass for migrated vehicle values', async () => {
  const html = fs.readFileSync('index.html', 'utf8');
  for (const id of ['weight', 'length', 'width', 'axle', 'edit-weight']) {
    const tagMatch = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`));
    assert.ok(tagMatch, `missing input #${id}`);
    assert.match(tagMatch[0], /step="any"/, `input #${id} must use step="any" so migrated precision never triggers stepMismatch`);
  }

  const migrated = migrateVehicleProfile({
    height: '4.11',
    heightUnit: 'm',
    length: '20',
    lengthUnit: 'm',
    width: '2.59',
    widthUnit: 'm',
    weight: '36',
    weightUnit: 't',
    axle: '15',
    axleUnit: 't',
  }).profile;
  assert.equal(migrated.length, '65.6168');
  assert.equal(migrated.width, '8.4974');

  // Execute real Chromium HTML5 constraint validation in-memory (no network, no disk writes)
  process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.resolve('.playwright');
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH || chromium.executablePath(),
  });
  try {
    const page = await browser.newPage();
    // Strip external script tags so setContent evaluates the real HTML form DOM cleanly offline
    const htmlNoScripts = html.replace(/<script[\s\S]*?<\/script>/gi, '');
    await page.setContent(htmlNoScripts, { waitUntil: 'domcontentloaded' });
    const domRes = await page.evaluate(m => {
      const form = document.getElementById('vehicle-form');
      const weight = document.getElementById('weight');
      const height = document.getElementById('height');
      const length = document.getElementById('length');
      const width = document.getElementById('width');
      const axle = document.getElementById('axle');
      weight.value = m.weight;
      height.value = m.height;
      length.value = m.length;
      width.value = m.width;
      axle.value = m.axle;
      const validWithAny = form.checkValidity();
      const states = {
        weight: { valid: weight.validity.valid, stepMismatch: weight.validity.stepMismatch },
        length: { valid: length.validity.valid, stepMismatch: length.validity.stepMismatch },
        width: { valid: width.validity.valid, stepMismatch: width.validity.stepMismatch },
        axle: { valid: axle.validity.valid, stepMismatch: axle.validity.stepMismatch },
      };
      // Negative control: confirm old step="0.1" WOULD trigger native stepMismatch on 65.6168
      length.step = '0.1';
      const oldStepMismatch = length.validity.stepMismatch;
      const validWithOldStep = form.checkValidity();
      return { validWithAny, states, oldStepMismatch, validWithOldStep };
    }, migrated);
    assert.equal(domRes.validWithAny, true, 'vehicle form checkValidity() must be true for migrated values');
    assert.equal(domRes.states.length.valid, true);
    assert.equal(domRes.states.length.stepMismatch, false);
    assert.equal(domRes.states.width.valid, true);
    assert.equal(domRes.states.width.stepMismatch, false);
    assert.equal(domRes.states.weight.valid, true);
    assert.equal(domRes.states.weight.stepMismatch, false);
    assert.equal(domRes.states.axle.valid, true);
    assert.equal(domRes.states.axle.stepMismatch, false);
    assert.equal(domRes.oldStepMismatch, true, 'negative control: step=0.1 must trigger native stepMismatch');
    assert.equal(domRes.validWithOldStep, false, 'negative control: form must be invalid under step=0.1');
  } finally {
    await browser.close();
  }
});

test('Codex Review4 Major B: dead-ends (noexit=yes) and open ends without junction evidence are NEVER trimmed', () => {
  const deadEndAndShortSnap = {
    elements: [
      {
        type: 'way',
        id: 8401,
        tags: { highway: 'residential', name: 'Dead End Lane', hgv: 'no', noexit: 'yes' },
        geometry: [{ lat: 34.060, lon: -118.250 }, { lat: 34.0615, lon: -118.250 }], // ~167 m, no crossing road
      },
      {
        type: 'way',
        id: 8402,
        tags: { highway: 'residential', name: 'Short Standalone Road', hgv: 'no' },
        geometry: [{ lat: 34.070, lon: -118.250 }, { lat: 34.07036, lon: -118.250 }], // ~40 m, no crossing road
      },
    ],
  };
  const parsed = fromOverpass(deadEndAndShortSnap);
  for (const f of parsed) {
    assert.equal(f.junctionTrim, null, `${f.tags.name} has no cross-street evidence and must NOT be trimmed`);
    assert.deepEqual(f.displayCoords, f.coords);
  }
  assert.equal(auditSnapshotGeometry(deadEndAndShortSnap).ok, true);

  // If someone artificially trims an open end without junction evidence, auditSnapshotGeometry MUST flag it!
  const badTrim = parsed.map(f => (f.osmId === 8401 ? { ...f, displayCoords: trimPolylineEnds(f.coords, 11, 11) } : f));
  const auditBad = auditSnapshotGeometry(deadEndAndShortSnap, badTrim);
  assert.equal(auditBad.ok, false);
  assert.ok(auditBad.issues.some(i => i.reason === 'trimmed_without_junction_evidence' && i.id === 'way/8401/0'));
});

// === CODEX REVIEW 5 REWORK REGRESSION TESTS ===

test('Codex Review5 Blocker 1: 1 m near-miss noexit=yes dead-end without shared node is NEVER trimmed and audit flags proximity-only trims', () => {
  // Exact Codex reproduction: both ways hgv=no; Dead End Lane ends ~1 m north of Cross Blvd without sharing a node
  const nearMissSnap = {
    elements: [
      {
        type: 'way',
        id: 8501,
        tags: { highway: 'primary', lanes: '4', name: 'Cross Boulevard', hgv: 'no' },
        geometry: [{ lat: 34.050, lon: -118.242 }, { lat: 34.050, lon: -118.240 }, { lat: 34.050, lon: -118.238 }],
      },
      {
        type: 'way',
        id: 8502,
        tags: { highway: 'residential', noexit: 'yes', name: 'Dead End Lane', hgv: 'no' },
        geometry: [{ lat: 34.052, lon: -118.240 }, { lat: 34.050009, lon: -118.240 }],
      },
    ],
  };
  const sepM = distance([34.050009, -118.240], [34.050, -118.240]);
  assert.ok(sepM > 0.8 && sepM < 1.2, `expected ~1 m gap, got ${sepM}`);

  const parsed = fromOverpass(nearMissSnap);
  const deadEnd = parsed.find(f => f.osmId === 8502);
  assert.equal(deadEnd.junctionTrim, null, '1 m near-miss dead end without shared node must NOT be trimmed');
  assert.deepEqual(deadEnd.displayCoords, deadEnd.coords);
  assert.equal(auditSnapshotGeometry(nearMissSnap).ok, true);

  // If a proximity-only 8.5 m trim were wrongly applied to Dead End Lane, audit MUST flag it!
  const wronglyTrimmed = parsed.map(f => (f.osmId === 8502 ? { ...f, displayCoords: trimPolylineEnds(f.coords, 0, 8.5) } : f));
  const auditRes = auditSnapshotGeometry(nearMissSnap, wronglyTrimmed);
  assert.equal(auditRes.ok, false, 'audit must reject proximity-only trim without shared-node evidence');
  assert.ok(auditRes.issues.some(i => i.reason === 'trimmed_without_junction_evidence' && i.id === 'way/8502/0'));

  // An unverified junctionMap record missing sharedNodeId must NOT trim either
  const unverifiedJuncSnap = {
    ...nearMissSnap,
    junctions: { 'way/8502': { end: { highway: 'primary', lanes: '4', name: 'Cross Boulevard' } } },
  };
  const parsedUnverified = fromOverpass(unverifiedJuncSnap);
  assert.equal(parsedUnverified.find(f => f.osmId === 8502).junctionTrim, null);
});

test('Codex Review5 Blocker 2: 40.03 m road between two 7-lane primary cross streets trims BOTH ends consistently and passes audit', () => {
  // Exact Codex reproduction: all ways hgv=no; middle road 40.03 m between two differently named primary lanes=7 cross streets
  const bothEndsSnap = {
    elements: [
      {
        type: 'way',
        id: 8601,
        tags: { highway: 'primary', lanes: '7', name: 'South Cross Blvd', hgv: 'no' },
        geometry: [{ lat: 34.050, lon: -118.242 }, { lat: 34.050, lon: -118.240 }, { lat: 34.050, lon: -118.238 }],
      },
      {
        type: 'way',
        id: 8602,
        tags: { highway: 'residential', name: 'Middle Connector St', hgv: 'no' },
        geometry: [{ lat: 34.050, lon: -118.240 }, { lat: 34.05036, lon: -118.240 }],
      },
      {
        type: 'way',
        id: 8603,
        tags: { highway: 'primary', lanes: '7', name: 'North Cross Blvd', hgv: 'no' },
        geometry: [{ lat: 34.05036, lon: -118.242 }, { lat: 34.05036, lon: -118.240 }, { lat: 34.05036, lon: -118.238 }],
      },
    ],
  };

  const parsed = fromOverpass(bothEndsSnap);
  const middle = parsed.find(f => f.osmId === 8602);
  const totalLen = polylineLength(middle.coords);
  assert.ok(totalLen > 39.5 && totalLen < 40.5, `expected ~40.03 m, got ${totalLen}`);

  // Both ends MUST be trimmed by 13.75 m, leaving ~12.53 m visible display roadway (NOT reverted to full coords!)
  assert.ok(middle.junctionTrim);
  assert.ok(Math.abs(middle.junctionTrim.startM - 13.75) < 0.05);
  assert.ok(Math.abs(middle.junctionTrim.endM - 13.75) < 0.05);
  assert.notDeepEqual(middle.displayCoords, middle.coords);

  const actualStartTrim = distance(middle.displayCoords[0], middle.coords[0]);
  const actualEndTrim = distance(middle.displayCoords[middle.displayCoords.length - 1], middle.coords[middle.coords.length - 1]);
  assert.ok(Math.abs(actualStartTrim - middle.junctionTrim.startM) < 0.1, `start trim mismatch: ${actualStartTrim} vs ${middle.junctionTrim.startM}`);
  assert.ok(Math.abs(actualEndTrim - middle.junctionTrim.endM) < 0.1, `end trim mismatch: ${actualEndTrim} vs ${middle.junctionTrim.endM}`);
  const remainingDisplayLen = polylineLength(middle.displayCoords);
  assert.ok(remainingDisplayLen >= MIN_DISPLAY_LENGTH_M && remainingDisplayLen < 14, `expected ~12.53 m display line, got ${remainingDisplayLen}`);

  // Audit MUST pass cleanly on the fixed both-end junction!
  assert.equal(auditSnapshotGeometry(bothEndsSnap).ok, true);

  // Canonical `coords` remains full 40.03 m so a short 5 m turn off either cross street still blocks!
  assert.equal(polylineLength(middle.coords), totalLen);
  const enterSouth5m = [[34.050, -118.240], [34.050045, -118.240]];
  assert.equal(validateRouteSafety(enterSouth5m, [], { height: 4.11, weight: 36 }, [middle]).safe, false);
  const enterNorth5m = [[34.05036, -118.240], [34.050315, -118.240]];
  assert.equal(validateRouteSafety(enterNorth5m, [], { height: 4.11, weight: 36 }, [middle]).safe, false);
});

// === GREEN TRUCK-OK ROADS + PHONE READABILITY REGRESSION TESTS ===

test('Green truck-OK bundle: zero snapshot-ID overlap, in-region sanity, filterVersion 2, zoom tiering, and dynamic filtering', () => {
  const snap = JSON.parse(fs.readFileSync('data/osm-snapshot.json', 'utf8'));
  const okData = JSON.parse(fs.readFileSync('data/truck-ok-roads.json', 'utf8'));

  assert.equal(okData.format, 'delta-1e6');
  assert.equal(okData.filterVersion, 2, 'truck-ok-roads.json must be generated with tightened v2 tag filter');
  assert.match(okData.license || '', /OpenStreetMap/i);
  assert.ok(Array.isArray(okData.passes) && okData.passes.length >= 1);
  assert.ok(okData.wayCount > 5000, `expected >5000 truck-OK through-roads, got ${okData.wayCount}`);

  // Bundled consistency check: ZERO restricted way IDs from snapshot, allowed classes only, in-region bounds & jump check
  const check = validateTruckOkBundle(okData, snap);
  assert.equal(check.ok, true, `truck-OK bundle check found ${check.issues.length} issues: ${JSON.stringify(check.issues.slice(0, 5))}`);
  assert.equal(check.checkedCount, okData.wayCount);

  // Spot-check real major truck-OK arterials (Valley Blvd primary segments near Ferrero Lane must exist, while Ferrero Lane way/13388285 is excluded)
  const decoded = decodeTruckOkRoads(okData);
  const okIds = new Set(decoded.map(r => r.osmId));
  assert.equal(okIds.has(13388285), false, 'Restricted Ferrero Lane (way/13388285) must NEVER be in green OK roads');
  assert.equal(okIds.has(32504702), false, 'Restricted Arroyo Seco Parkway (way/32504702) must NEVER be in green OK roads');
  assert.ok(
    decoded.some(r => /Valley Boulevard/i.test(r.name) && r.highway === 'primary'),
    'Valley Boulevard (primary) must appear in green truck-OK through-roads'
  );

  // Dynamic runtime filtering strips newly restricted OSM ways and driver cannot/restriction overrides
  const sample = decoded.slice(0, 5);
  const filtered = filterTruckOkRoads(
    sample,
    [{ osmRef: sample[0].osmRef, osmType: 'way', osmId: sample[0].osmId }],
    [
      { osmRef: sample[1].osmRef, type: 'cannot' },
      { osmRef: sample[2].osmRef, type: 'restriction' },
      { osmRef: sample[3].osmRef, type: 'can' },
    ]
  );
  const keptRefs = new Set(filtered.map(r => r.osmRef));
  assert.equal(keptRefs.has(sample[0].osmRef), false, 'OSM-restricted way must be stripped');
  assert.equal(keptRefs.has(sample[1].osmRef), false, 'Driver-cannot way must be stripped');
  assert.equal(keptRefs.has(sample[2].osmRef), false, 'Driver-restriction way must be stripped');
  assert.equal(keptRefs.has(sample[4].osmRef), true, 'Unrestricted way must remain');

  // Zoom tiering hides green below zoom 10, tiers road classes cleanly, and caps weight
  assert.equal(truckOkStyleForZoom('motorway', 9).visible, false);
  assert.equal(truckOkStyleForZoom('motorway', 10).visible, true);
  assert.equal(truckOkStyleForZoom('secondary', 11).visible, false);
  assert.equal(truckOkStyleForZoom('secondary', 12).visible, true);
  assert.equal(truckOkStyleForZoom('tertiary', 13).visible, false);
  assert.equal(truckOkStyleForZoom('tertiary', 14).visible, true);
  assert.equal(truckOkStyleForZoom('residential', 18).visible, false);
  for (const cls of TRUCK_OK_CLASSES) {
    const st16 = truckOkStyleForZoom(cls, 16);
    assert.equal(st16.visible, true);
    assert.ok(st16.weight >= 4 && st16.weight <= 8, `class ${cls} z16 weight ${st16.weight} out of readable centerline range`);
  }
});

test('Phone readability & UI contracts: muted OSM basemap, green rendering, larger badges/legend, SW cache v1-17', () => {
  const appSrc = fs.readFileSync('app.js', 'utf8');
  const html = fs.readFileSync('index.html', 'utf8');
  const css = fs.readFileSync('style.css', 'utf8');
  const sw = fs.readFileSync('sw.js', 'utf8');
  const srv = fs.readFileSync('server.mjs', 'utf8');

  // Muted light OSM basemap with OSM attribution, never Google or API-key-gated tiles
  assert.match(appSrc, /tile\.openstreetmap\.org/);
  assert.match(appSrc, /muted-basemap-tiles/);
  assert.match(css, /\.muted-basemap-tiles\s*\{[^}]*filter:/);
  assert.match(appSrc, /OpenStreetMap/);
  assert.ok(!/maps\.googleapis\.com|mt\d\.google\.com|basemaps\.cartocdn\.com/i.test(appSrc));

  // Green layer uses dedicated lower pane (<400), quantized coords, smoothFactor:0, lineCap:'butt', distinct #22c55e green
  const okBlock = appSrc.slice(appSrc.indexOf('function renderTruckOkRoads()'), appSrc.indexOf('function renderOSM()'));
  assert.ok(okBlock.includes("pane: 'truckOkPane'"));
  assert.ok(okBlock.includes("color: '#22c55e'"));
  assert.ok(okBlock.includes('smoothFactor: 0'));
  assert.ok(okBlock.includes("lineCap: 'butt'"));
  assert.ok(appSrc.includes("truckOkPane.style.zIndex = '380'"));

  // Legend includes new green OK roads item + all restriction/driver items, with zero meters
  const legendBlock = html.slice(html.indexOf('<div class="legend"'), html.indexOf('</div>', html.indexOf('<div class="legend"')) + 6);
  assert.ok(legendBlock.includes('ok-swatch') && legendBlock.includes('正常通行'));
  assert.ok(legendBlock.includes('ban-swatch') && legendBlock.includes('禁卡车'));
  assert.ok(legendBlock.includes('height-swatch') && legendBlock.includes('限高标牌'));
  assert.ok(legendBlock.includes('限重'));
  assert.ok(legendBlock.includes('司机纠偏'));
  assert.ok(legendBlock.includes('green-dash') && legendBlock.includes('司机标可通'));
  assert.ok(!/\bm\b|米/.test(legendBlock), 'Legend must not contain meters');

  // Enlarged phone-readable badge & legend typography
  const hPillSize = Number(css.match(/\.h-pill\s*\{[^}]*font-size:\s*([\d.]+)px/)?.[1]);
  const banPillSize = Number(css.match(/\.ban-pill\s*\{[^}]*font-size:\s*([\d.]+)px/)?.[1]);
  const weightPillSize = Number(css.match(/\.weight-pill\s*\{[^}]*font-size:\s*([\d.]+)px/)?.[1]);
  const legendSize = Number(css.match(/\.legend\s*\{[^}]*font-size:\s*([\d.]+)px/)?.[1]);
  assert.ok(hPillSize >= 14, `expected .h-pill font-size >= 14px, got ${hPillSize}`);
  assert.ok(banPillSize >= 13.5, `expected .ban-pill font-size >= 13.5px, got ${banPillSize}`);
  assert.ok(weightPillSize >= 13, `expected .weight-pill font-size >= 13px, got ${weightPillSize}`);
  assert.ok(legendSize >= 12.5, `expected .legend font-size >= 12.5px, got ${legendSize}`);

  // Service worker cache bumped & caches truck-ok-roads.json; server.mjs allows it
  assert.match(sw, /CACHE='la-truck-v1-22'/);
  assert.ok(sw.includes('./data/truck-ok-roads.json'));
  assert.ok(srv.includes('/data/truck-ok-roads.json'));
});

test('ORS HeiGIT host migration, prominent no-key unavailable UX, high-contrast blue+white route style, and Chinese route errors', () => {
  const appSrc = fs.readFileSync('app.js', 'utf8');
  const coreSrc = fs.readFileSync('core.js', 'utf8');
  const html = fs.readFileSync('index.html', 'utf8');

  // 1. ORS endpoint migrated to HeiGIT; removed api.openrouteservice.org host must never be used in runtime code
  assert.equal(ORS_DIRECTIONS_URL, 'https://api.heigit.org/openrouteservice/v2/directions/driving-hgv/geojson');
  assert.ok(!/https?:\/\/api\.openrouteservice\.org/i.test(appSrc), 'app.js must not call removed api.openrouteservice.org host');
  assert.ok(!/https?:\/\/api\.openrouteservice\.org/i.test(coreSrc), 'core.js must not reference removed api.openrouteservice.org URL');
  assert.ok(appSrc.includes('fetch(ORS_DIRECTIONS_URL'), 'app.js requestOrsRoute must use ORS_DIRECTIONS_URL');

  // 2. No-key UX clearly surfaces 「卡车路线功能暂未开通」 + ORS key explanation + reassurance that map features work
  const noKey = getRouteUnavailableState(false);
  assert.equal(noKey.available, false);
  assert.equal(noKey.title, '卡车路线功能暂未开通');
  assert.equal(ROUTE_UNAVAILABLE_TITLE, '卡车路线功能暂未开通');
  assert.match(noKey.message, /卡车路线功能暂未开通/);
  assert.match(noKey.message, /设置/);
  assert.match(noKey.message, /OpenRouteService.*API Key/);
  assert.match(noKey.message, /限高.*禁行/);
  assert.equal(getRouteUnavailableState(true).available, true);

  // Initial HTML is neutral until the effective key is resolved at runtime
  const routeTabHtml = html.slice(html.indexOf('id="tab-route"'), html.indexOf('id="tab-vehicle"'));
  assert.ok(!routeTabHtml.includes('卡车路线功能暂未开通'));
  assert.ok(!routeTabHtml.includes('route-unavailable'));
  assert.ok(routeTabHtml.includes('goto-ors-settings'));

  // 3. Planned route style is unmistakable high-contrast blue + white casing (NOT old dark green #147b64 or green OK #22c55e)
  const rs = plannedRouteStyles();
  assert.equal(rs.casing.color, '#ffffff');
  assert.equal(rs.line.color, '#2563eb');
  assert.ok(rs.casing.weight > rs.line.weight && rs.line.weight >= 7);
  assert.equal(rs.line.smoothFactor, 0);
  assert.notEqual(rs.line.color, '#147b64');
  assert.notEqual(rs.line.color, '#22c55e');
  assert.notEqual(rs.line.color, '#16a34a');
  assert.equal(rs.startPin.fillColor, '#1d4ed8');
  assert.equal(rs.endPin.fillColor, '#dc2626');
  assert.ok(!/#147b64|#17694f/i.test(appSrc), 'app.js must not reuse old dark-green route colors');
  assert.ok(appSrc.includes('plannedRouteStyles()') && appSrc.includes('map.fitBounds('));

  // 4. Route failure formatting always produces clear Chinese error text
  assert.match(formatRouteError({ status: 403, message: 'ORS HTTP 403' }), /401\/403.*API Key/);
  assert.match(formatRouteError({ status: 404, message: 'ORS HTTP 404' }), /未找到可通行的卡车路线/);
  assert.match(formatRouteError({ status: 429, message: 'ORS HTTP 429' }), /429/);
  assert.match(formatRouteError(new TypeError('Failed to fetch')), /网络连接失败/);
  assert.match(formatRouteError({ name: 'TimeoutError', message: 'timeout' }), /超时/);
});

// === CODEX REVIEW 7 REWORK REGRESSION TESTS ===

test('Codex Review7 Blocker 1: driver cannot/restriction marks (unlinked midpoint, low clearance, osmFeatureId-only) suppress green OK roads across save/reload without blanking parallel roads', () => {
  const greenTarget = {
    id: 'way/405370515',
    osmRef: 'way/405370515',
    osmId: 405370515,
    highway: 'primary',
    name: 'Valley Boulevard',
    coords: [[34.01118, -117.9390], [34.01118, -117.9370]],
    bbox: [34.01118, -117.9390, 34.01118, -117.9370],
    minZoom: 11,
  };
  // Unrelated parallel green road ~35 m north (must NOT be blanked by unlinked midpoint mark on greenTarget)
  const parallelGreen = {
    id: 'way/900001',
    osmRef: 'way/900001',
    osmId: 900001,
    highway: 'secondary',
    name: 'Parallel Arterial Ave',
    coords: [[34.01150, -117.9390], [34.01150, -117.9370]],
    bbox: [34.01150, -117.9390, 34.01150, -117.9370],
    minZoom: 12,
  };
  const midpoint = [34.01118, -117.9380];
  assert.ok(distance(midpoint, [34.01150, -117.9380]) > 30);
  assert.equal(UNLINKED_GREEN_SUPPRESS_RADIUS_M, 12);
  assert.equal(extractWayRef({ osmFeatureId: 'way/405370515/0' }), 'way/405370515');

  const okRoads = [greenTarget, parallelGreen];

  // Repro 1: Unlinked `cannot` added at midpoint of green segment -> target removed, parallel kept (persisted across JSON save/reload)
  const unlinkedCannot = { id: 'e-c1', type: 'cannot', lat: midpoint[0], lng: midpoint[1], notes: 'Construction no trucks' };
  assert.equal(validEdit(unlinkedCannot), true);
  const reloadedCannot = JSON.parse(JSON.stringify([unlinkedCannot])).filter(validEdit);
  const afterCannot = filterTruckOkRoads(okRoads, [], reloadedCannot);
  assert.deepEqual(afterCannot.map(r => r.osmRef), ['way/900001'], 'Unlinked cannot at midpoint must suppress green road without blanking parallel road');

  // Repro 2: Unlinked low-clearance `restriction` at midpoint -> target removed, parallel kept (across save/reload)
  const unlinkedHeight = { id: 'e-h1', type: 'restriction', lat: midpoint[0], lng: midpoint[1], height: 3.88, heightRaw: '12\'9"', notes: 'Low bridge' };
  assert.equal(validEdit(unlinkedHeight), true);
  const reloadedHeight = JSON.parse(JSON.stringify([unlinkedHeight])).filter(validEdit);
  const afterHeight = filterTruckOkRoads(okRoads, [], reloadedHeight);
  assert.deepEqual(afterHeight.map(r => r.osmRef), ['way/900001'], 'Unlinked low-clearance restriction at midpoint must suppress green road');

  // Repro 3: Linked `cannot` with ONLY `osmFeatureId` (NO `osmRef`) -> target removed across save/reload even if marker coords sit off-segment
  const featIdOnly = { id: 'e-f1', type: 'cannot', lat: 34.0120, lng: -117.9380, osmFeatureId: 'way/405370515/0', notes: 'Linked via osmFeatureId only' };
  assert.equal(validEdit(featIdOnly), true);
  const reloadedFeatId = JSON.parse(JSON.stringify([featIdOnly])).filter(validEdit);
  const afterFeatId = filterTruckOkRoads(okRoads, [], reloadedFeatId);
  assert.deepEqual(afterFeatId.map(r => r.osmRef), ['way/900001'], 'osmFeatureId-only cannot must remove target way from green layer');

  // Deleting the edit restores the green road on redraw
  assert.deepEqual(filterTruckOkRoads(okRoads, [], []).map(r => r.osmRef), ['way/405370515', 'way/900001']);

  // Existing safety preserved: unlinked `can` near a restricted road still does NOT clear that restricted road
  const nearbyBan = {
    id: 'way/13388285/0',
    osmRef: 'way/13388285',
    osmType: 'way',
    osmId: 13388285,
    tags: { highway: 'residential', hgv: 'no', name: 'Ferrero Lane' },
    coords: [[34.01128, -117.93788], [34.0125, -117.9377]],
    restrictions: [{ kind: 'ban', raw: 'no', value: null, conditional: false }],
  };
  const unlinkedCan = { id: 'e-can1', type: 'can', lat: 34.01118, lng: -117.93789, notes: 'Valley Blvd legal' };
  const overrideState = applyDriverOverrides([nearbyBan], [unlinkedCan]);
  assert.equal(overrideState.osmEntries[0].overrideType, null, 'Unlinked can-pass must still NOT clear nearby restricted road');

  // Verify app.js green-road popup exposes explicit correction button wiring osmRef + osmFeatureId into openEdit(), and save/reload redraws green layer
  const appSrc = fs.readFileSync('app.js', 'utf8');
  const greenPopupBlock = appSrc.slice(appSrc.indexOf('function buildTruckOkPopup(r)'), appSrc.indexOf('function renderTruckOkRoads()'));
  assert.ok(greenPopupBlock.includes('标记此路禁行 / 限行'), 'Green road popup must provide correction button');
  assert.ok(greenPopupBlock.includes('osmRef: r.osmRef') && greenPopupBlock.includes('osmFeatureId: r.id'), 'Green popup must link explicit way IDs');
  assert.ok(appSrc.includes('filteredTruckOkRoads = filterTruckOkRoads(rawTruckOkRoads, features, edits);'));
});

test('Codex Review7 Blocker 2: is_truck_ok_way() rejects permit, delivery, and conditional access/height/weight tags while allowing open public through-roads', () => {
  const pyCheck = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('fetch_truck_ok', 'scripts/fetch-truck-ok.py')
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
geom = [{'lat': 34.05, 'lon': -118.24}, {'lat': 34.051, 'lon': -118.24}]

rejected_cases = [
    ('hgv=permit', {'highway': 'primary', 'hgv': 'permit'}),
    ('motor_vehicle=delivery', {'highway': 'secondary', 'motor_vehicle': 'delivery'}),
    ('maxweight:conditional', {'highway': 'primary', 'maxweight:conditional': '7.5 @ (Mo-Fr 07:00-19:00)'}),
    ('access:conditional', {'highway': 'primary', 'access:conditional': 'no @ (Mo-Fr 07:00-19:00)'}),
    ('maxheight:conditional', {'highway': 'primary', 'maxheight:conditional': '12 ft @ (wet)'}),
    ('hgv:forward=no', {'highway': 'primary', 'hgv:forward': 'no'}),
    ('maxheight:forward', {'highway': 'primary', 'maxheight:forward': "12'6\\""}),
    ('goods=permit', {'highway': 'secondary', 'goods': 'permit'}),
    ('access=permit', {'highway': 'tertiary', 'access': 'permit'}),
]
accepted_cases = [
    ('open motorway', {'highway': 'motorway', 'name': 'Interstate 10'}),
    ('designated primary', {'highway': 'primary', 'name': 'Valley Boulevard', 'hgv': 'designated', 'access': 'yes'}),
    ('default maxheight', {'highway': 'motorway', 'maxheight': 'default'}),
    ('permissive secondary', {'highway': 'secondary', 'access': 'permissive'}),
]
errors = []
for name, tags in rejected_cases:
    if mod.is_truck_ok_way({'type': 'way', 'id': 1001, 'tags': tags, 'geometry': geom}, set()):
        errors.append(f'SHOULD_REJECT: {name}')
for name, tags in accepted_cases:
    if not mod.is_truck_ok_way({'type': 'way', 'id': 1002, 'tags': tags, 'geometry': geom}, set()):
        errors.append(f'SHOULD_ACCEPT: {name}')
print(json.dumps({'errors': errors}))
`;
  const out = execFileSync('python3', ['-c', pyCheck], { encoding: 'utf8' });
  const parsed = JSON.parse(out);
  assert.deepEqual(parsed.errors, [], `is_truck_ok_way() filter failures: ${JSON.stringify(parsed.errors)}`);
});
