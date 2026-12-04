import test from 'node:test';
import assert from 'node:assert/strict';
import { navZoom, navMotion, splitRouteAtProgress, navEta, distance } from '../core.js';
test('navigation zoom uses 35/45 mph hysteresis', () => {
  assert.equal(navZoom(10, 16), 17); assert.equal(navZoom(22, 17), 16);
  assert.equal(navZoom(18, 16), 16); assert.equal(navZoom(18, 17), 17);
  assert.equal(navZoom(null, 16), 17);
});
test('heading uses moving GPS course, then >=5m bearing, then retained heading', () => {
  const a = { coords: [34, -118], timestamp: 1000 };
  const b = { coords: [34.0001, -118], timestamp: 2000, heading: 90, speed: 10 };
  assert.deepEqual(navMotion(a,b,12), {speed:10,heading:90});
  const fallback = navMotion(a,{...b,heading:null,speed:null},12);
  assert.equal(fallback.heading,0); assert.ok(fallback.speed > 10);
  assert.equal(navMotion(a,{...a,timestamp:2000,heading:90,speed:0},12).heading,12);
  assert.equal(navMotion(null,b).heading,90);
});
test('route split conserves geometry and interpolates fractional progress', () => {
  const c = [[34,-118],[34.001,-118],[34.002,-118]];
  const len = distance(c[0],c[1]);
  const split = splitRouteAtProgress(c,len/2);
  assert.ok(Math.abs(split.traveled.at(-1)[0]-34.0005)<1e-8);
  assert.deepEqual(split.traveled.at(-1),split.remaining[0]);
  assert.deepEqual(split.remaining.at(-1),c.at(-1));
  assert.ok(Math.abs(split.total-2*len)<0.01);
  assert.deepEqual(splitRouteAtProgress(c,-1).remaining[0],c[0]);
  assert.deepEqual(splitRouteAtProgress(c,100000).traveled.at(-1),c.at(-1));
  assert.deepEqual(splitRouteAtProgress([],0),{traveled:[],remaining:[],total:0});
});
test('ETA scales duration by remaining fraction and clamps arrival', () => {
  assert.equal(navEta(600,1000,500,10000),310000);
  assert.equal(navEta(600,1000,-20,10000),10000);
  assert.equal(navEta(600,0,500,10000),10000);
  assert.equal(navEta(600,1000,2000,10000),610000);
});

import fs from 'node:fs';
import vm from 'node:vm';
import {bearing, navOffsetCenter, navAheadAlert, navCumulative, navRerouteDelay} from '../core.js';
test('bearing cardinal courses and projected north-up offset',()=>{
  assert.equal(bearing([34,-118],[34.001,-118]),0);
  assert.ok(Math.abs(bearing([34,-118],[34,-117.999])-90)<0.01);
  assert.equal(bearing([34,-118],[33.999,-118]),180);
  for(const height of [664,844]) {
    const truck={x:1000,y:2000},center=navOffsetCenter(truck,height);
    assert.equal(truck.x-center.x,0);
    assert.ok(Math.abs(truck.y-center.y+height/2-height*2/3)<1e-9);
  }
});
test('ahead alert selects impassable values within 2 km along remaining route',()=>{
  const coords=[[34,-118],[34.04,-118]],vehicle={height:4.1148};
  const feature=(lat,value=3.6576,lon=-118)=>({coords:[[lat,lon]],restrictions:[{kind:'height',value,raw:value===3.6576?'12 ft':'15 ft'}]});
  const hit=navAheadAlert(coords,0,[feature(34.03),feature(34.01),feature(34.005,4.572)],vehicle);
  assert.match(hit.text,/限高 12'0"/);assert.ok(hit.distance>1100 && hit.distance<1120);
  assert.equal(navAheadAlert(coords,0,[feature(34.03)],vehicle),null);
  assert.equal(navAheadAlert(coords,1500,[feature(34.01)],vehicle),null);
  assert.equal(navAheadAlert(coords,1500,[feature(34+1490/111194.9266)],vehicle),null);
  assert.equal(navAheadAlert(coords,0,[feature(34+2010/111194.9266)],vehicle),null);
  assert.equal(navAheadAlert(coords,0,[feature(34.01,3.6576,-118.01)],vehicle),null);
  // Long way crossing the route: don't rely only on endpoints.
  assert.ok(navAheadAlert(coords,0,[{coords:[[34.01,-118.01],[34.01,-117.99]],restrictions:[{kind:'ban'}]}],vehicle));
});
const source=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8');
const extract=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
test('real off-route handler gates precision, demo, in-flight and 20 second cooldown',()=>{
  let now=100000,calls=0;
  const elements=new Map();
  const c=vm.createContext({navActive:true,route:{coords:[[34,-118],[34.04,-118]],steps:[]},current:{coords:[34.01,-118.002],accuracy:10,isDemo:false},
    renderNav(){},nearLine:()=>({distance:120}),offCount:0,lastReroute:-Infinity,nextRerouteAt:-Infinity,routeBusy:false,reroutes:0,navCumulative,
    Date:{now:()=>now},$:id=>{if(!elements.has(id))elements.set(id,{});return elements.get(id);},planRoute:auto=>{assert.equal(auto,true);calls++;},
    routeProgress:()=>0,distance:()=>100,navStep:0});
  vm.runInContext(extract('function updateNavigation()',"window.addEventListener('offline'"),c);
  c.updateNavigation();c.updateNavigation();assert.equal(calls,0);c.updateNavigation();assert.equal(calls,1);
  for(let i=0;i<5;i++)c.updateNavigation();assert.equal(calls,1);
  now+=20000;c.routeBusy=true;c.updateNavigation();assert.equal(calls,1);
  c.routeBusy=false;c.updateNavigation();assert.equal(calls,2);
  const streak=c.offCount;c.current.accuracy=51;c.updateNavigation();assert.equal(c.offCount,streak);
  c.current.accuracy=100;c.updateNavigation();assert.equal(c.offCount,streak);
  c.nextRerouteAt=now+60000;c.current.accuracy=50;c.updateNavigation();assert.equal(calls,2);
  now+=60000;c.updateNavigation();assert.equal(calls,3);
  c.current.accuracy=10;c.current.isDemo=true;c.updateNavigation();assert.equal(c.offCount,0);assert.equal(calls,3);
  assert.match(elements.get('nav-message').textContent,/已偏离路线/);
});
test('real marker animation interpolates without stacking camera updates, drives camera and marker in the same frame, respects reduced motion',()=>{
  let frames=[],camera=0,ends=0,position;
  const c=vm.createContext({markerFrame:null,displayedPosition:[34,-118],navActive:true,current:{timestamp:2000},performance:{now:()=>0},
    matchMedia:()=>({matches:false}),cancelAnimationFrame(){frames=[];},requestAnimationFrame:fn=>{frames.push(fn);return 1;},
    truck:{setLatLng:p=>position=p},accuracyCircle:{setLatLng(){}},moveNavCamera:(p,finish)=>{assert.deepEqual(p,position);camera++;if(finish)ends++;}});
  vm.runInContext(extract('function animateTruck(', 'function renderNav('),c);
  c.animateTruck([34.001,-118],{timestamp:1000});assert.equal(camera,1);assert.equal(position[0],34);assert.equal(ends,0);
  frames.shift()(500);assert.equal(position[0],34.0005);assert.equal(camera,2);assert.equal(ends,0);
  frames.shift()(1000);assert.equal(position[0],34.001);assert.equal(camera,3);assert.equal(ends,1);
  c.matchMedia=()=>({matches:true});c.animateTruck([34.002,-118],{timestamp:1000});assert.equal(position[0],34.002);assert.equal(camera,4);assert.equal(ends,2);
});
test('wake lock requests once, handles denied and absent support',async()=>{
  let requests=0,releases=0;
  const c=vm.createContext({navActive:true,wakeLock:null,wakePending:false,document:{visibilityState:'visible'},
    navigator:{wakeLock:{request:async kind=>{assert.equal(kind,'screen');requests++;return {release:async()=>releases++,addEventListener(){}};}}}});
  vm.runInContext(extract('async function acquireWakeLock()', "document.addEventListener('visibilitychange'"),c);
  await c.acquireWakeLock();await c.acquireWakeLock();assert.equal(requests,1);
  await c.wakeLock.release();c.wakeLock=null;c.navigator.wakeLock=undefined;await c.acquireWakeLock();assert.equal(releases,1);
  c.navigator.wakeLock={request:async()=>{throw Error('denied');}};await c.acquireWakeLock();assert.equal(c.wakePending,false);
});

test('visible band offset handles compact screen and bottom safe inset',()=>{
  for (const safe of [0,34]) {
    const height=664,top=142,bottom=height-12-safe-84;
    const pixel={x:0,y:1000},center=navOffsetCenter(pixel,height,top,bottom);
    const screenY=pixel.y-center.y+height/2;
    assert.ok(Math.abs(screenY-(top+(bottom-top)*2/3))<1e-9);
    assert.ok(screenY+21<bottom);
  }
});
test('3000 features and 3000 route points: cold and cached 2km alerts stay below 50ms',t=>{
  const coords=Array.from({length:3000},(_,i)=>[34+i*.0001,-118]);
  const features=Array.from({length:3000},(_,i)=>({coords:[[34+i*.0001,-118.02]],restrictions:[{kind:'ban'}]}));
  features[1499]={coords:[[34.145,-118.01],[34.145,-117.99]],restrictions:[{kind:'ban'}]};
  const progress=distance(coords[0],[34.14,-118]);
  for (const phase of ['cold','cached']) {
    const before=performance.now(),hit=navAheadAlert(coords,progress,features,{height:4.1148});
    const elapsed=performance.now()-before;
    t.diagnostic(`${phase}: ${elapsed.toFixed(2)}ms`);
    assert.ok(elapsed<50,`${phase} ${elapsed}ms exceeds 50ms`);
    assert.ok(hit.distance>550 && hit.distance<560);
  }
  // Also cover 3000 on-route restrictions, including ~180 corridor candidates.
  const onRoute=coords.map(p=>({coords:[p],restrictions:[{kind:'ban'}]}));
  const before=performance.now(),hit=navAheadAlert(coords,navCumulative(coords)[1400],onRoute,{});
  const elapsed=performance.now()-before;
  t.diagnostic(`on-route: ${elapsed.toFixed(2)}ms`);
  assert.ok(elapsed<50,`on-route ${elapsed}ms exceeds 50ms`);
  assert.ok(hit && hit.distance<.01);
  assert.equal(navCumulative(coords),navCumulative(coords));
  assert.notEqual(navCumulative([...coords]),navCumulative(coords));
});
test('reroute failure delay grows from 60s to 5min and success uses 20s cooldown',()=>{
  assert.deepEqual([0,1,2,3,4,5,100].map(navRerouteDelay),[20000,60000,120000,240000,300000,300000,300000]);
});

test('non-navigation guidance still speaks turns, reroutes, and handles arrival',()=>{
  const coords=[[34,-118],[34.001,-118],[34.002,-118]],spoken=[];
  let stopped=false;
  const c=vm.createContext({navActive:false,route:{coords,steps:[{type:1,way_points:[1,2]},{type:10,way_points:[2,2]}]},
    current:{coords:[34.0005,-118],accuracy:10,isDemo:false},renderNav(){},nearLine:()=>({distance:0}),
    offCount:2,navCumulative,navStep:0,turnSpoken:new Set(),routeProgress:()=>0,distance,formatDistanceUS:()=> '100 ft',
    say:text=>{spoken.push(text);return true;},turnNames:{1:'右转',10:'到达终点'},$:()=>null,
    stopNavigation:()=>{stopped=true;}});
  vm.runInContext(extract('function updateNavigation()',"window.addEventListener('offline'"),c);
  c.updateNavigation();assert.ok(spoken.some(text=>text.includes('右转')));assert.equal(c.offCount,0);
  c.navStep=1;c.current.coords=coords[2];c.updateNavigation();assert.equal(stopped,true);
});

test('at a route vertex, clipped start still rejects restrictions behind the truck',()=>{
  const coords=[[34,-118],[34.01,-118],[34.04,-118]],progress=navCumulative(coords)[1];
  const f=lat=>({coords:[[lat,-118]],restrictions:[{kind:'ban'}]});
  assert.equal(navAheadAlert(coords,progress,[f(34.00991)],{}),null);
  const ahead=navAheadAlert(coords,progress,[f(34.01009)],{});
  assert.ok(ahead.distance>9 && ahead.distance<11);
});

test('follow and navigation use distinct deviation thresholds and cooldown boundaries',()=>{
  for (const active of [false,true]) {
    let now=100000,calls=0,progressCalls=0,deviation=active ? 50 : 75;
    const c=vm.createContext({navActive:active,route:{coords:[[34,-118],[34.04,-118]],steps:[]},
      current:{coords:[34,-118],accuracy:10,isDemo:false},renderNav(){},nearLine:()=>({distance:deviation}),
      offCount:2,lastReroute:now,nextRerouteAt:-Infinity,routeBusy:false,reroutes:0,navCumulative,navStep:0,
      Date:{now:()=>now},$:()=>({}),planRoute:auto=>{assert.equal(auto,true);calls++;},
      routeProgress:()=>{progressCalls++;return 0;}});
    vm.runInContext(extract('function updateNavigation()',"window.addEventListener('offline'"),c);
    c.updateNavigation();assert.equal(c.offCount,0,'exact threshold is on route');assert.equal(progressCalls,1);
    deviation+=0.01;
    c.updateNavigation();c.updateNavigation();assert.equal(c.offCount,2);assert.equal(calls,0);
    const cooldown=active ? 20000 : 60000;
    now+=cooldown-1;c.updateNavigation();assert.equal(calls,0,'cooldown must not end early');
    now++;c.updateNavigation();assert.equal(calls,active ? 1 : 0,'navigation allows 20s; original follow requires >60s');
    now++;c.updateNavigation();assert.equal(calls,1);
    // 60m deviation is off-route only in navigation mode.
    deviation=60;c.offCount=0;c.updateNavigation();assert.equal(c.offCount,active ? 1 : 0);
    if (!active) {
      deviation=76;c.current.isDemo=true;const before=progressCalls;
      c.updateNavigation();assert.equal(progressCalls,before,'off-route demo must return before turn/arrival guidance');
      assert.equal(calls,1,'demo must never reroute');
      deviation=75;c.updateNavigation();assert.equal(progressCalls,before+1);assert.equal(c.offCount,0);
    }
  }
});

test('real camera emits move per raw pan and moveend only when finished',()=>{
  const events=[];
  const vector=(x,y)=>({x,y,subtract:p=>vector(x-p.x,y-p.y)});
  const map={getZoom:()=>17,project:()=>vector(100,200),unproject:p=>p,getCenter:()=>[34,-118],
    getSize:()=>({y:664}),_rawPanBy:()=>events.push('pan'),fire:event=>{events.push(event);return map;}};
  const c=vm.createContext({navActive:true,followState:{following:true},navSpeed:8,navCameraZoom:17,navZoom,
    map,L:{point:vector},navOffsetCenter,$:id=>({getBoundingClientRect:()=>id==='map'?{top:0,height:664}:id==='nav-banner'?{bottom:142}:{top:568}})});
  vm.runInContext(extract('function moveNavCamera(', 'function animateTruck('),c);
  c.moveNavCamera([34,-118],false);c.moveNavCamera([34.001,-118],false);
  assert.deepEqual(events,['pan','move','pan','move']);
  c.moveNavCamera([34.002,-118],true);
  assert.deepEqual(events.slice(-3),['pan','move','moveend']);
  c.moveNavCamera([34.002,-118]);assert.equal(events.filter(e=>e==='moveend').length,2,'resume/non-animated camera finishes immediately');
  c.followState.following=false;const before=events.length;c.moveNavCamera([34,-118]);assert.equal(events.length,before);
});
