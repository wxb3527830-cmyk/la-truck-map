import test from 'node:test';
import assert from 'node:assert/strict';
import { OVERPASS_FETCH_TIMEOUT_MS, usableOverpassElements, rankPhotonResults, isStandalone, keySaveFeedback, refreshFailureStatus, mergeOverpassTileResults } from '../core.js';

test('Overpass allows 25s server query plus download; usable remark payload survives', () => {
  assert.equal(OVERPASS_FETCH_TIMEOUT_MS, 30000);
  const node = {type:'node', id:1, lat:34.05, lon:-118.24, tags:{maxheight:'12 ft'}};
  assert.deepEqual(usableOverpassElements({elements:[node], remark:'runtime timeout after partial result'}), [node]);
  assert.throws(() => usableOverpassElements({elements:[], remark:'error'}));
  assert.throws(() => usableOverpassElements({elements:[{type:'way',id:2}]}));
});

test('Overpass partial remark merge retains unreturned restrictions in that tile', () => {
  const old = {type:'node',id:1,lat:34.05,lon:-118.24};
  const fresh = {type:'node',id:2,lat:34.06,lon:-118.24};
  const merged = mergeOverpassTileResults([old], [{bbox:[33,-119,35,-117],ok:true,elements:[fresh],preserveExisting:true}]);
  assert.deepEqual(merged.elements,[old,fresh]);
  assert.equal(merged.partial,true);
});

test('Key feedback never claims success on failed storage; standalone hints are conditional', () => {
  for (const hasKey of [true,false]) for (const standalone of [true,false]) {
    const result=keySaveFeedback(false,hasKey,standalone);
    assert.match(result.message,/保存失败/); assert.doesNotMatch(result.message,/已保存/); assert.equal(result.hint,'');
  }
  assert.match(keySaveFeedback(true,true,false).hint,/Safari.*添加到主屏幕/);
  assert.equal(keySaveFeedback(true,true,true).hint,'');
  assert.equal(keySaveFeedback(true,false,false).hint,'');
  assert.equal(isStandalone({standalone:true},()=>({matches:false})),true);
  assert.equal(isStandalone({},()=>({matches:true})),true);
  assert.equal(isStandalone({},()=>({matches:false})),false);
});

test('Photon ranks precise address and POI over street centroid and retains exact point', () => {
  const f=(coords,properties)=>({geometry:{type:'Point',coordinates:coords},properties});
  const results=rankPhotonResults([
    f([-118.2,34],{name:'Main Street',osm_key:'highway',osm_type:'W'}),
    f([-118.24123,34.06123],{name:'Warehouse',osm_key:'amenity',osm_type:'N'}),
    f([-118.24321,34.06321],{housenumber:'123',street:'Main Street'}),
    {geometry:{type:'Point',coordinates:[NaN,34]}},
  ]);
  assert.equal(results.length,3);
  assert.deepEqual(results[0].coords,[34.06321,-118.24321]);
  assert.equal(results[1].name,'Warehouse');
  assert.equal(results[2].name,'Main Street');
});

test('Snapshot refresh failure wording describes restriction data without implying routing offline', () => {
  assert.equal(refreshFailureStatus('OSM 内置快照 · 100 段道路限行'),'限行数据用的是内置快照，在线更新没成功');
  assert.match(refreshFailureStatus('本机 OSM 缓存'),/本机缓存/);
  assert.doesNotMatch(refreshFailureStatus('OSM 内置快照'),/离线|路线不可用/);
});
