import test from 'node:test';
import assert from 'node:assert/strict';
import { restrictionOverlayContext, restrictionOverlayParts, restrictionOverlayStyle,
  overlayIntersectsBounds, DEFAULT_TRUCK_HEIGHT_M, HEIGHT_MARGIN_M } from '../core.js';
const bounds = [33.9,-118.4,34.2,-118.1];
const routeCoords = [[34,-118.24],[34.1,-118.24]];
const view = options => restrictionOverlayContext({zoom:16,bounds,...options});
const visible = (coords,options={}) => restrictionOverlayParts(coords,view(options));

test('overlay minimum zoom and master toggle suppress points and lines', () => {
  for (const coords of [[[34.01,-118.24]],routeCoords]) {
    for (const zoom of [10,11,14,14.99]) assert.deepEqual(visible(coords,{zoom}),[]);
    assert.deepEqual(visible(coords,{enabled:false}),[]);
    assert.ok(visible(coords,{zoom:15}).length);
  }
});

test('bounds culling includes crossing ways, rejects disjoint diagonals, clips display geometry', () => {
  const b = [0,0,1,1];
  assert.equal(overlayIntersectsBounds([[-1,0.5],[2,0.5]],b),true);
  assert.equal(overlayIntersectsBounds([[0.9,2],[2,0.9]],b),false);
  assert.equal(overlayIntersectsBounds([[2,2]],b),false);
  assert.equal(overlayIntersectsBounds([[1,1]],b),true);
  assert.deepEqual(visible([[-1,0.5],[2,0.5]],{bounds:b}),[[[0,0.5],[1,0.5]]]);
  assert.deepEqual(visible([[34.5,-118.24]]),[]);
  assert.deepEqual(visible(routeCoords,{bounds:[34.02,-118.25,34.03,-118.23]}),[[[34.02,-118.24],[34.03,-118.24]]]);
});

test('route ahead excludes behind, off route and beyond 4km, including near endpoint leaks', () => {
  const options={routeCoords,position:[34.04,-118.24]};
  assert.ok(visible([[34.05,-118.2395]],options).length);
  assert.deepEqual(visible([[34.0398,-118.24]],options),[]);
  assert.deepEqual(visible([[34.05,-118.235]],options),[]);
  assert.deepEqual(visible([[34.09,-118.24]],options),[]);
  assert.ok(visible([[34.01,-118.24]],{routeCoords}).length);
  assert.deepEqual(visible([[34.05,-118.24]],{routeCoords}),[]);
  // A long feature is cut to the forward corridor rather than drawn in full.
  const parts=visible(routeCoords,options);
  assert.ok(parts.length);
  for(const p of parts.flat()) assert.ok(p[0]>=34.04&&p[0]<34.077);
});

test('route bend follows remaining path; GPS without route only shows local vehicle area', () => {
  const bent=[[34,-118.24],[34.02,-118.24],[34.02,-118.22]];
  assert.ok(visible([[34.02,-118.23]],{routeCoords:bent,position:[34.015,-118.24]}).length);
  assert.deepEqual(visible([[34.01,-118.24]],{routeCoords:bent,position:[34.015,-118.24]}),[]);
  assert.ok(visible([[34.005,-118.24]],{position:routeCoords[0],following:true}).length);
  assert.deepEqual(visible([[34.05,-118.24]],{position:routeCoords[0],following:true}),[]);
  assert.ok(visible([[34.05,-118.24]],{position:routeCoords[0],following:false}).length);
});

test('thin styles keep passable heights amber and blocking limits / true bans red', () => {
  for(const [restriction,color] of [
    [{kind:'height',value:15*0.3048},'#d97706'],
    [{kind:'height',value:12*0.3048},'#dc2626'],
    [{kind:'height',value:DEFAULT_TRUCK_HEIGHT_M+HEIGHT_MARGIN_M},'#d97706'],
    [{kind:'ban',raw:'hgv=no',conditional:false},'#dc2626'],
  ]) {
    for (const override of [null,'restriction']) {
      const style=restrictionOverlayStyle([restriction],{},override);
      assert.equal(style.color,color);
      assert.ok(style.weight>=2&&style.weight<=3);
      assert.notEqual(style.color,'#ffffff');
    }
  }
  assert.equal(restrictionOverlayStyle([],{},'can').color,'#16a34a');
});


test('lookahead is preclipped once, with flat caps at route start and at 4km', () => {
  const long = Array.from({length:2001},(_,i)=>[34+i*0.001,-118.24]);
  const context = view({routeCoords:long,position:[34.04,-118.24]});
  assert.ok(context.ahead.length<40);
  assert.equal(context.ahead[0][0],34.04);
  assert.ok(context.ahead.at(-1)[0]<34.077);
  assert.deepEqual(visible([[33.9999,-118.24]],{routeCoords}),[]);
  assert.deepEqual(visible([[34.04+4001/111194.9266,-118.24]],{routeCoords,position:[34.04,-118.24]}),[]);
});
