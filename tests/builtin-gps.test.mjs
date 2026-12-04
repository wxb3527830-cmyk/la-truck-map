import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveOrsKey, GPS_OPTIONS, selectGpsFix, getRouteUnavailableState } from '../core.js';

test('built-in key survives missing, empty, whitespace and malformed local overrides', () => {
  for (const override of [undefined, null, '', '  \n ', false, {}]) {
    assert.equal(effectiveOrsKey(override, 'builtin-test-key'), 'builtin-test-key');
  }
  assert.equal(effectiveOrsKey(' test-key ', 'builtin-test-key'), 'test-key');
  assert.equal(effectiveOrsKey('', ''), '');
  assert.equal(effectiveOrsKey(undefined, undefined), '');
  assert.equal(getRouteUnavailableState(Boolean(effectiveOrsKey('', 'builtin-test-key'))).available, true);
  assert.equal(getRouteUnavailableState(Boolean(effectiveOrsKey('', ''))).available, false);
});

const fix = (accuracy, timestamp) => ({ coords: [34.05, -118.24], accuracy, timestamp });
test('GPS requests fresh high accuracy fixes with an iPhone-friendly timeout', () => {
  assert.equal(GPS_OPTIONS.enableHighAccuracy, true);
  assert.equal(GPS_OPTIONS.maximumAge, 0);
  assert.ok(GPS_OPTIONS.timeout >= 10000 && GPS_OPTIONS.timeout <= 20000);
});

test('GPS improves first coarse fix, keeps recent accuracy, then accepts fresh good movement', () => {
  const coarse = fix(500, 10000), good = fix(10, 11000);
  assert.equal(selectGpsFix(null, coarse), coarse);
  assert.equal(selectGpsFix(coarse, good), good);
  assert.equal(selectGpsFix(good, fix(500, 12000)), good);
  assert.equal(selectGpsFix(good, fix(80, 12000)), good);
  const fresh = fix(80, 16000);
  assert.equal(selectGpsFix(good, fresh), fresh);
  const slightlyOlderBetter = fix(5, 15000);
  assert.equal(selectGpsFix(fresh, slightlyOlderBetter), slightlyOlderBetter);
  assert.equal(selectGpsFix(slightlyOlderBetter, fresh), slightlyOlderBetter);
  const newerGood = fix(25, 21000);
  assert.equal(selectGpsFix(slightlyOlderBetter, newerGood), newerGood);
  assert.equal(selectGpsFix(newerGood, fix(1, 10000)), newerGood);
  const expired = fix(500, 37000);
  assert.equal(selectGpsFix(newerGood, expired), expired);
  for (const invalid of [{...fresh, accuracy:-1}, {...fresh, coords:[NaN,0]}, {...fresh, coords:[91,0]}]) {
    assert.equal(selectGpsFix(good, invalid), good);
  }
});

test('iOS first fix normalizes missing accuracy and timestamp and improves later', () => {
  for (const accuracy of [null, undefined, NaN, Infinity]) {
    for (const timestamp of [null, undefined, NaN, Infinity]) {
      const before = Date.now();
      const first = selectGpsFix(null, {coords:[34.05,-117.9], accuracy, timestamp});
      assert.equal(first.accuracy, 999);
      assert.ok(first.timestamp >= before && first.timestamp <= Date.now());
      const better = {...first, accuracy:10, timestamp:first.timestamp + 1000};
      assert.equal(selectGpsFix(first, better), better);
    }
  }
});
