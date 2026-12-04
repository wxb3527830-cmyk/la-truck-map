import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {parseLimit, restrictions, restrictionValueText, formatWeightDual, vehicleFromForm, relevant, buildRoutePlan, validateRouteSafety, dedupeRouteAlternatives, placeRestrictionLabels, routeCardSummary, routeCacheKey, DEFAULT_TRUCK_WEIGHT_T} from '../core.js';
import {parseArgs} from '../acceptance/run.mjs';
const feature=(coordinates,duration=120)=>({geometry:{coordinates},properties:{summary:{distance:1200,duration},segments:[]}});
test('value labels convert metric tonnes, source lbs and US short tons consistently',()=>{
  for(const raw of ['10','22046 lbs','10 short ton']) {
    const value=parseLimit(raw,'weight');
    const text=restrictionValueText({kind:'weight',raw,value});
    assert.match(text,/^限重 [\d.]+ t \/ [\d,]+ lbs$/);
    assert.equal(text,`限重 ${formatWeightDual(value,raw)}`);
  }
  assert.equal(restrictionValueText({kind:'height',value:parseLimit('12 ft','height')}),`限高 12'0"`);
  assert.equal(restrictionValueText({kind:'ban'}),'禁止卡车');
  assert.equal(restrictionValueText({kind:'weight',value:null}),null);
  assert.equal(formatWeightDual(10),'10 t / 22,000 lbs');
  assert.equal(formatWeightDual(parseLimit('10 short ton','weight')),'9 t / 20,000 lbs');
});
test('default 80000 lbs routes and blocks 10t, while 15000 lbs passes without changing persisted input',()=>{
  const raw={height:`13'6"`}; const v=vehicleFromForm(raw);
  assert.equal(v.weight,DEFAULT_TRUCK_WEIGHT_T); assert.deepEqual(raw,{height:`13'6"`});
  const w={kind:'weight',value:10}; assert.equal(relevant(w,{}),true);
  assert.equal(relevant(w,vehicleFromForm({weight:'15000'})),false);
  const plan=buildRoutePlan([34,-118],[34.01,-118.01],v,[]);
  assert.equal(plan.body.options.profile_params.restrictions.weight,36.2873896);
  assert.deepEqual(plan.body.alternative_routes,{target_count:3,weight_factor:1.6,share_factor:0.6});
  const coords=[[34,-118],[34.01,-118]];
  assert.equal(validateRouteSafety(coords,[],{},[{coords,restrictions:[w],tags:{}}]).safe,false);
});
test('nearest-first placement rejects overlaps and viewport clipping, caps at 30',()=>{
  const candidates=[{id:'clip',x:1,y:1,width:50,height:26},{id:'first',x:50,y:50,width:50,height:26},{id:'overlap',x:60,y:55,width:50,height:26},...Array.from({length:100},(_,i)=>({id:i,x:50+(i%10)*80,y:100+Math.floor(i/10)*40,width:60,height:26}))];
  const placed=placeRestrictionLabels(candidates,1000,1000);
  assert.equal(placed.length,30); assert.equal(placed[0].id,'first');
  for(const [i,p] of placed.entries()) {
    assert.ok(p.box.left>=0&&p.box.right<=1000&&p.box.top>=0&&p.box.bottom<=1000);
    for(const q of placed.slice(i+1)) assert.ok(p.box.right<=q.box.left||p.box.left>=q.box.right||p.box.bottom<=q.box.top||p.box.top>=q.box.bottom);
  }
});
test('alternative dedupe compares shared geometry, retains detours sharing endpoints',()=>{
  const a=feature([[-118,34],[-118,34.01]]);
  const densified=feature([[-118,34],[-118,34.005],[-118,34.01]]);
  const b=feature([[-118,34],[-118.01,34.005],[-118,34.01]]);
  assert.equal(dedupeRouteAlternatives([a,structuredClone(a),densified,b]).length,2);
  assert.equal(dedupeRouteAlternatives([{},feature([[NaN,34],[1,2]])]).length,0);
});
test('summaries distinguish recommended safe route and blocked values',()=>{
  const f=feature([[0,0],[0,1]],3660);
  assert.match(routeCardSummary(f,{safe:true},0,true),/路线 A.*mi.*1 小时 1 分钟.*沿途无已知限行.*推荐路线/);
  const bad=routeCardSummary(f,{safe:false,blocking:[{restriction:{kind:'height',value:3.6576}}]},2,true);
  assert.match(bad,/卡车不能走.*经过限高 12'0"/); assert.ok(!bad.includes('推荐路线'));
});
test('cache key reuses nearby origin but separates destination and vehicle',()=>{
  const a=[34.05,-118.24], b=[34.06,-118.236],v=vehicleFromForm();
  assert.equal(routeCacheKey(a,b,v),routeCacheKey([34.0501,-118.2401],b,v));
  assert.notEqual(routeCacheKey(a,b,v),routeCacheKey(a,b,{...v,height:4.2}));
  assert.notEqual(routeCacheKey(a,b,v),routeCacheKey(a,b,{...v,length:20}));
  assert.notEqual(routeCacheKey(a,b,v),routeCacheKey(a,b,{...v,weight:30}));
  assert.equal(buildRoutePlan(a,b,{...v,length:20},[]).body.options.profile_params.restrictions.length,20);
  assert.notEqual(routeCacheKey(a,b,v),routeCacheKey(a,[34.07,b[1]],v));
});
test('acceptance numbering includes 1–11 by default and explicitly',()=>{
  assert.deepEqual(parseArgs([]).only,[1,2,3,4,5,6,7,8,9,10,11]);
  assert.deepEqual(parseArgs(['--only','8,9']).only,[8,9]);
  assert.deepEqual(parseArgs(['--only','10']).only,[10]);
  assert.deepEqual(parseArgs(['--only','11']).only,[11]);
  assert.throws(()=>parseArgs(['--only','12']));
});
// Exercise actual request code using mock responses; no browser or credentials.
const source=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8');
test('restriction popup ignores duplicate taps across rebuilt entries for 400 ms and removes closing popup DOM',()=>{
  let now=0, opens=0, closes=0, builds=0, activePopup=null;
  const elements=new Set([{}]);
  const c=vm.createContext({performance:{now:()=>now},
    map:{closePopup(){closes++;activePopup=null;},hasLayer:popup=>popup===activePopup,getPane:()=>({querySelectorAll:()=>[...elements].map(el=>({remove:()=>elements.delete(el)}))})},
    buildOsmPopupElement:entry=>{builds++;return entry;},
    L:{popup:opts=>{assert.equal(opts.autoClose,true);return {setLatLng(){return this;},setContent(){return this;},openOn(){opens++;activePopup=this;elements.add({});assert.equal(elements.size,1);return this;}};}}});
  vm.runInContext(source.slice(source.indexOf('const POPUP_OPTS ='),source.indexOf('const say =')),c);
  const entry=id=>({feature:{id}});
  c.openRestrictionPopup([34,-118],entry(0));
  now=399;c.openRestrictionPopup([34,-118],entry(0));
  assert.equal(opens,1);assert.equal(closes,1);assert.equal(builds,1);
  now=400;c.openRestrictionPopup([34,-118],entry(0));
  assert.equal(opens,2);
  now=401;c.openRestrictionPopup([34,-118],entry('node/2'));
  assert.equal(opens,3);assert.equal(closes,3);assert.equal(builds,3);
  // Canvas preclick (or the close button) may close the popup before click.
  activePopup=null;now=402;c.openRestrictionPopup([34,-118],entry('node/2'));
  assert.equal(opens,4);assert.equal(closes,4);assert.equal(builds,4);
});
const requestSource=source.slice(source.indexOf('async function requestOrsRoute('),source.indexOf('function fitRouteBounds('));
test('ORS alternatives fallback happens once, preserves truck options, never retries auth/server errors',async()=>{
  for(const status of [400,401,403,404,422,429,500]) {
    const bodies=[];
    const c=vm.createContext({setTimeout,clearTimeout,setRouteStatus(){},routeEpoch:0,routeRequests:0,ORS_DIRECTIONS_URL:'https://example.invalid/directions',getKey:()=>'',AbortSignal,
      fetch:async(_url,opts)=>{bodies.push(JSON.parse(opts.body));return bodies.length===1?{ok:false,status,json:async()=>({error:{message:'alternative routes distance limit exceeded'}})}:{ok:true,json:async()=>({features:[feature([[0,0],[1,1]])]})};}});
    vm.runInContext(requestSource,c);
    const body=buildRoutePlan([34,-118],[35,-117],vehicleFromForm(),[]).body;
    if(status===400) {
      assert.equal((await c.requestOrsRoute(body)).length,1);assert.equal(bodies.length,2);
      assert.ok(bodies[0].alternative_routes); assert.ok(!bodies[1].alternative_routes);
      assert.deepEqual(bodies[0].options,bodies[1].options);
    } else {await assert.rejects(c.requestOrsRoute(body));assert.equal(bodies.length,1);}
  }
  let calls=0;
  const c=vm.createContext({setTimeout,clearTimeout,setRouteStatus(){},routeEpoch:0,routeRequests:0,ORS_DIRECTIONS_URL:'https://example.invalid',getKey:()=>'',AbortSignal,fetch:async()=>{calls++;return {ok:false,status:400,json:async()=>({error:{message:'alternative routes limit'}})};}});
  vm.runInContext(requestSource,c);await assert.rejects(c.requestOrsRoute({alternative_routes:{}}));assert.equal(calls,2);
});
test('acceptance A/B are safe and C hits mocked 12 foot node (actual safety helper)',()=>{
  const a=[-118.24,34.05],b=[-118.236,34.06];
  const fs=[[-118.23,34.055],[-118.245,34.055],[-118.238,34.055]].map(mid=>feature([a,mid,b]));
  const eff=[{coords:[[34.055,-118.238]],tags:{},restrictions:restrictions({maxheight:'12 ft'})},{coords:[[34.0545,-118.2382],[34.0555,-118.2378]],tags:{highway:'primary'},restrictions:restrictions({maxheight:'12 ft'})}];
  assert.deepEqual(fs.map(f=>validateRouteSafety(f.geometry.coordinates.map(p=>[p[1],p[0]]),[],vehicleFromForm(),eff).safe),[true,true,false]);
});

test('actual alternative selection updates style, reminders and turns; unsafe remains view-only',()=>{
  const elements=new Map(),lines=[];
  const $=id=>{if(!elements.has(id))elements.set(id,{replaceChildren(...children){this.children=children;}});return elements.get(id);};
  const safe=feature([[-118.24,34.05],[-118.245,34.055],[-118.236,34.06]]);
  const bad=feature([[-118.24,34.05],[-118.238,34.055],[-118.236,34.06]]);
  const c=vm.createContext({$,routeAlternatives:[{f:safe,coords:[[34.05,-118.24],[34.055,-118.245],[34.06,-118.236]],steps:[{instruction:'B',type:11}],safety:{safe:true,warnings:[{}],turnaroundWarnings:['核实掉头空间']}},{f:bad,coords:[[34.05,-118.24],[34.055,-118.238],[34.06,-118.236]],steps:[{instruction:'C',type:11}],safety:{safe:false,blocking:[{restriction:{kind:'height',value:3.6576}}]}}],
    navActive:false,selectedRoute:-1,recommendedRoute:0,route:null,destination:[34.06,-118.236],routeRenderer:{},ROUTE_PANE:'plannedRoutePane',
    routeLayer:{clearLayers(){lines.length=0;}},L:{polyline(coords,style){lines.push({coords,style});return {addTo(){}};}},
    routeDisplayCoords:(coords)=>coords,plannedRouteStyles:()=>({casing:{color:'#fff'},line:{color:'#2563eb'}}),routeCardSummary,
    document:{createElement:()=>({setAttribute(k,v){this[k]=v;}})},allRestrictions:()=>[],vehicle:vehicleFromForm(),
    routeHeightReminders:coords=>[{text:coords[1][1]===-118.238?'blocked C':'clear B',blocked:coords[1][1]===-118.238}],
    turnSpoken:new Set(),renderTurns:steps=>{c.turns=steps;},setRouteStatus:(text,mode)=>{c.status={text,mode};},renderOSM(){},renderEdits(){},notify:text=>{c.notice=text;}});
  vm.runInContext(source.slice(source.indexOf('function selectAlternative('),source.indexOf('async function planRoute(')),c);
  c.selectAlternative(0); assert.equal(c.selectedRoute,0);assert.ok(c.route);assert.equal($('stop-nav').hidden,false);
  assert.match(c.status.text,/无实时路况.*已通过本地.*有条件.*核实掉头空间.*ORS 英文/);
  const safeBlue=JSON.stringify(lines.find(l=>l.style.color==='#2563eb').coords);
  c.selectAlternative(1);assert.equal(c.selectedRoute,0);assert.ok(c.route);assert.match(c.notice,/当前安全路线继续导航/);
  c.route=null; // Explicitly stop navigation before previewing an unsafe alternative.
  c.selectAlternative(1);assert.equal(c.selectedRoute,-1);assert.equal(c.route,null);assert.equal($('stop-nav').hidden,true);
  assert.notEqual(JSON.stringify(lines.find(l=>l.style.color==='#b91c1c').coords),safeBlue);
  assert.ok(lines.some(l=>l.style.color==='#93c5fd'&&l.style.opacity===0.6));
  assert.equal(c.turns[0].instruction,'C');assert.equal($('route-heights').children[0].textContent,'blocked C');
  assert.match($('route-options').children[1].textContent,/卡车不能走.*12'0"/);assert.ok(!$('route-options').children[1].textContent.includes('推荐路线'));
  assert.equal($('route-options').children[1]['aria-pressed'],'false');assert.equal(c.status.mode,'blocked');
});

test('driver and conditional badge wording survives value labels',()=>{
  const c=vm.createContext({vehicle:vehicleFromForm(),relevant,restrictionValueText,featureMidpoint:()=>[34,-118],heightPresentation:()=>({className:'blocked'}),esc:x=>x});
  vm.runInContext(source.slice(source.indexOf('function getBadgeDescriptor('),source.indexOf('const labelMeasure =')),c);
  const entry=rs=>({feature:{coords:[[34,-118]]},effectiveRestrictions:rs});
  assert.match(c.getBadgeDescriptor({...entry([]),overrideType:'can'}).text,/✓ 司机可通/);
  assert.equal(c.getBadgeDescriptor(entry([{kind:'ban',conditional:true}])).text,'条件禁行');
  assert.equal(c.getBadgeDescriptor({...entry([{kind:'ban'}]),overrideType:'cannot'}).text,'司机禁行');
  assert.match(c.getBadgeDescriptor(entry([{kind:'height',value:3.6576,driverOverride:true}])).text,/纠偏 限高/);
});
test('label rendering calculates each distance once and reuses widths across rebuilt entries',()=>{
  let distances=0,measures=0;
  const entries=()=>Array.from({length:100},(_,id)=>({feature:{id,coords:[[34,id]]},effectiveRestrictions:[{kind:'ban'}]}));
  const c=vm.createContext({ResizeObserver:class {observe(){}},vehicle:{},relevant:()=>true,restrictionValueText:()=> '禁止卡车',featureMidpoint:coords=>coords[0],esc:x=>x,
    document:{getElementById:()=>({getBoundingClientRect:()=>({left:0,top:0})}),querySelectorAll:()=>[],createElement:()=>({getContext:()=>({measureText:()=>{measures++;return {width:50};}})})},
    $:()=>({getBoundingClientRect:()=>({left:0,top:0})}),
    labelLayer:{clearLayers(){}},overlayView:()=>({}),followState:{following:false},current:null,
    visibleOsmEntries:entries(),map:{getCenter:()=>[34,0],distance:(_p,center)=>{distances++;return center[1];},latLngToContainerPoint:()=>({x:50,y:50}),getSize:()=>({x:390,y:664})},
    restrictionOverlayParts:()=>[[]],placeRestrictionLabels:()=>[]});
  vm.runInContext(source.slice(source.indexOf('function getBadgeDescriptor('),source.indexOf('function buildTruckOkPopup(')),c);
  c.renderLabels();assert.equal(distances,100);assert.equal(measures,60);
  c.visibleOsmEntries=entries();c.renderLabels();assert.equal(distances,200);assert.equal(measures,60);
});
