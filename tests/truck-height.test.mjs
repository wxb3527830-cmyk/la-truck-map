import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TRUCK_HEIGHT_M, HEIGHT_MARGIN_M, vehicleFromForm, migrateVehicleProfile,
  relevant, heightPresentation, buildRoutePlan, validateRouteSafety, routeHeightReminders } from '../core.js';

const route = [[34.05, -118.24], [34.06, -118.24]];
const feature = (feet, i = 0) => ({ id: `height/${i}`, coords: [[34.052 + i * 0.001, -118.24]],
  tags: {}, restrictions: [{ kind: 'height', value: feet * 0.3048 }] });

test('fresh, missing, and cleared profile heights migrate to 13 feet 6 inches', () => {
  for (const raw of [{}, { height: '' }, { height: '  ', heightUnit: 'm' }]) {
    const migration = migrateVehicleProfile(raw);
    assert.equal(migration.migrated, true);
    assert.equal(migration.profile.height, `13'6"`);
    assert.equal(migration.profile.heightUnit, 'ft');
    assert.ok(Math.abs(vehicleFromForm(migration.profile).height - DEFAULT_TRUCK_HEIGHT_M) < 1e-9);
    assert.equal(migrateVehicleProfile(migration.profile).migrated, false);
  }
  assert.equal(vehicleFromForm({}).height, DEFAULT_TRUCK_HEIGHT_M);
  assert.ok(Math.abs(vehicleFromForm({ height: `14'2"` }).height - 14.1666666667 * 0.3048) < 1e-8);
});

test('default truck passes 15 feet and 16 feet 5 inches but blocks low clearances', () => {
  for (const truck of [{}, { height: null }, vehicleFromForm({})]) {
    for (const [feet, blocked] of [[15, false], [16 + 5/12, false], [12, true], [13.5, true]]) {
      const f = feature(feet);
      assert.equal(relevant(f.restrictions[0], truck), blocked);
      assert.equal(validateRouteSafety(route, [], truck, [f]).safe, !blocked);
      assert.deepEqual(heightPresentation(f.restrictions[0], truck), {
        className: blocked ? 'blocked' : 'clear', color: blocked ? '#dc2626' : '#d97706',
      });
      const plan = buildRoutePlan(route[0], route[1], truck, [f]);
      assert.equal(Boolean(plan.body.options.avoid_polygons), blocked);
      assert.ok(Math.abs(plan.body.options.profile_params.restrictions.height - (DEFAULT_TRUCK_HEIGHT_M + HEIGHT_MARGIN_M)) < 1e-9);
    }
  }
  assert.equal(relevant({kind: 'height', value: DEFAULT_TRUCK_HEIGHT_M + HEIGHT_MARGIN_M}), false);
  const custom = buildRoutePlan(...route, { height: 4.5 });
  assert.equal(custom.body.options.profile_params.restrictions.height, 4.5 + HEIGHT_MARGIN_M);
});

test('route clearance reminders include nearby passable and low signs, omit distant signs, cap at eight', () => {
  const far = { ...feature(15), coords: [[34.5, -118.24]] };
  const reminders = routeHeightReminders(route, [feature(15), feature(12, 1), far]);
  assert.equal(reminders.length, 2);
  assert.equal(reminders[0].text, `前方限高 15'0"，可通过`);
  assert.equal(reminders[0].blocked, false);
  assert.match(reminders[1].text, /低于本车高度.*勿通行该限高处/);
  assert.equal(reminders[1].blocked, true);
  const many = Array.from({ length: 12 }, (_, i) => ({ ...feature(15, i), coords: [[34.0501 + i * 0.0005, -118.2399]] }));
  assert.equal(routeHeightReminders(route, many).length, 8);
  assert.equal(routeHeightReminders([], many).length, 0);
});
