import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { routeRoadShares, routeLocalMiles, rankRouteAlternatives, routeCardSummary, buildRoutePlan, formatRouteError, vehicleFromForm, validateRouteSafety, dedupeRouteAlternatives, routeCacheKey, ORS_DIRECTIONS_URL } from '../core.js';
import { freewayTable, freewayFixtureNames, assertFreewayTable, assertSafetyTable, safetyCounterexample } from '../acceptance/freeway.mjs';
const feature=(coordinates=[[0,0],[0,.01],[0,.04]],duration=120)=>({geometry:{coordinates},properties:{summary:{distance:4000,duration},segments:[],extras:{waycategory:{values:[[0,1,3],[1,2,0]]},waytype:{values:[[0,2,1]]}}}});
test('shares weight haversine edge distances, bit flags and State Road values',()=>{
  const f=feature();assert.ok(Math.abs(routeRoadShares(f).highway-.25)<1e-10);assert.equal(routeRoadShares(f).major,1);
  f.properties.extras.waycategory.values=[[0,2,0]];f.properties.extras.waytype.values=[[0,1,2],[1,2,1]];
  assert.equal(routeRoadShares(f).highway,0);assert.ok(Math.abs(routeRoadShares(f).major-.75)<1e-12);
});
test('missing/malformed extras, vertex indices and invalid geometry return null without exceptions/NaN',()=>{
  const bad=[null,{},feature([]),feature([[0,0],[0,0]]),feature([[0,NaN],[0,1]])];
  for(const values of [undefined,[],[[0,3,1]],[[-1,2,1]],[[0,1.5,1]],[[0,1,1]],[[0,1,1],[0,2,1]],[[0,2,NaN]],[null]]) {
    const f=feature();f.properties.extras.waycategory.values=values;bad.push(f);
  }
  const f=feature();delete f.properties.extras;bad.push(f);
  const g=feature();delete g.properties.extras.waytype;bad.push(g);
  for(const input of bad) assert.equal(routeRoadShares(input),null);
});
const alt=(id,duration,highway,safe=true)=>({id,duration,shares:highway===null?null:{highway,major:1},safety:{safe}});
const ids=result=>result.alternatives.map(a=>a.id);
test('fastest remains recommended for <5 point gain; unsafe always last, never recommended',()=>{
  const a=[alt('unsafe',1,1,false),alt('slow',150,.84),alt('fast',120,.8)];
  const r=rankRouteAlternatives(a);assert.deepEqual(ids(r),['fast','slow','unsafe']);assert.equal(r.recommendedIndex,0);assert.equal(a[0].id,'unsafe');
});
test('highest highway in budget recommended, equal shares prefer faster, remaining budget first',()=>{
  const r=rankRouteAlternatives([alt('fast',1000,.5),alt('bestSlow',1080,.8),alt('best',1050,.8),alt('outside',1200,1),alt('null',1020,null),alt('unsafe',1,1,false)]);
  assert.deepEqual(ids(r),['best','bestSlow','fast','null','outside','unsafe']);
});
test('all unsafe preserves original order and recommendedIndex -1; empty list supported',()=>{
  assert.deepEqual(ids(rankRouteAlternatives([alt('a',200,.2,false),alt('b',100,1,false)])),['a','b']);
  assert.equal(rankRouteAlternatives([alt('a',200,.2,false)]).recommendedIndex,-1);
  assert.deepEqual(rankRouteAlternatives([]),{alternatives:[],recommendedIndex:-1});
});
test('inclusive +10% and +90 second budget boundaries and exactly 5 points',()=>{
  for(const [fast,limit] of [[1000,1100],[100,190]]) {
    assert.equal(ids(rankRouteAlternatives([alt('fast',fast,.5),alt('edge',limit,.55)]))[0],'edge');
    assert.equal(ids(rankRouteAlternatives([alt('fast',fast,.5),alt('over',limit+.001,.99)]))[0],'fast');
  }
  assert.equal(ids(rankRouteAlternatives([alt('fast',100,.5),alt('gain',101,.5499)]))[0],'fast');
});
test('fastest safe route with unknown shares remains recommended regardless of other shares',()=>{
  for(const highway of [.05,.5,1]) {
    const result=rankRouteAlternatives([alt('known',130,highway),alt('unsafe',1,1,false),alt('unknown',100,null)]);
    assert.deepEqual(ids(result),['unknown','known','unsafe']);assert.equal(result.recommendedIndex,0);
  }
  assert.equal(ids(rankRouteAlternatives([alt('fast',100,0),alt('unknown',110,null)]))[0],'fast');
});
test('card text preserves previous safety text, includes zero shares and highway recommendation reason',()=>{
  const f=feature();
  assert.match(routeCardSummary(f,{safe:true},0,true,true),/沿途无已知限行 · 推荐路线（高速优先） · 高速 25% · 大路 100%$/);
  assert.match(routeCardSummary(f,{safe:true},0,true),/推荐路线 · 高速 25%/);
  f.properties.extras.waycategory.values=[[0,2,0]];
  assert.match(routeCardSummary(f,{safe:true},0),/高速 0%/);
  delete f.properties.extras;
  assert.doesNotMatch(routeCardSummary(f,{safe:true},0,true),/高速|大路/);
});
test('request adds only extras and leaves alternatives parameters intact',()=>{
  const body=buildRoutePlan([34,-118],[34.1,-117.9],{},[]).body;
  assert.deepEqual(body.extra_info,['waycategory','waytype']);
  assert.deepEqual(body.alternative_routes,{target_count:3,weight_factor:1.6,share_factor:.6});
});
const source=fs.readFileSync(new URL('../app.js',import.meta.url),'utf8');
const between=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)));
test('missing or non-finite summary duration sorts last and actual selection renders without throwing',()=>{
  for(const invalid of [undefined,null,NaN,Infinity,'90']) {
    const missing=feature(),known=feature(undefined,120);
    if(invalid===undefined) delete missing.properties.summary;
    else missing.properties.summary.duration=invalid;
    const make=f=>({f,coords:[[0,0],[.01,0]],steps:[],duration:f.properties?.summary?.duration,shares:null,safety:{safe:true}});
    const ranked=rankRouteAlternatives([make(missing),make(known)]);
    assert.equal(ranked.alternatives[0].f,known);
    const elements=new Map();
    const $=id=>{if(!elements.has(id))elements.set(id,{replaceChildren(...children){this.children=children;}});return elements.get(id);};
    const c=vm.createContext({$,routeAlternatives:ranked.alternatives,route:null,selectedRoute:-1,recommendedRoute:0,navActive:false,
      destination:[.01,0],routeRenderer:{},ROUTE_PANE:'route',routeLayer:{clearLayers(){}},L:{polyline:()=>({addTo(){}})},
      routeDisplayCoords:coords=>coords,plannedRouteStyles:()=>({casing:{},line:{}}),routeCardSummary,
      document:{createElement:()=>({setAttribute(k,v){this[k]=v;}})},vehicle:vehicleFromForm(),allRestrictions:()=>[],routeHeightReminders:()=>[],
      turnSpoken:new Set(),renderTurns(){},setRouteStatus:(text)=>{c.status=text;},renderOSM(){},renderEdits(){}});
    vm.runInContext(between('function selectAlternative(', 'async function planRoute('),c);
    assert.doesNotThrow(()=>c.selectAlternative(0));
    assert.equal(c.selectedRoute,0);
    assert.match($('route-options').children[0].textContent,/推荐路线/);
    assert.doesNotMatch(c.status,/高速优先/);
    c.route=null;
    assert.doesNotThrow(()=>c.selectAlternative(1));
    assert.equal(c.selectedRoute,1);
    assert.doesNotMatch($('route-options').children[0].textContent,/高速优先/);
  }
});
function requestHarness(responses) {
  const timeouts=[],bodies=[],timers=new Map();let seq=0;
  const c=vm.createContext({routeEpoch:0,routeRequests:0,ORS_DIRECTIONS_URL:'https://example.invalid/',getKey:()=>'',
    AbortSignal:{timeout:ms=>{timeouts.push(ms);return {aborted:false};}},
    setTimeout:(fn,ms)=>{const id=++seq;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),setRouteStatus:(text,mode)=>{c.status={text,mode};},
    fetch:async(_,opts)=>{bodies.push(JSON.parse(opts.body));const value=responses.shift();if(value instanceof Error)throw value;return value;}});
  vm.runInContext(between('async function requestOrsRoute(', 'function fitRouteBounds('),c);
  return {c,timeouts,bodies,timers};
}
const timeout=()=>Object.assign(Error('timeout'),{name:'TimeoutError'});
const success=()=>({ok:true,json:async()=>({features:[feature()]})});
test('alternatives timeout retries exactly once at 25s, preserving body; second timeout reports existing Chinese error',async()=>{
  const body=buildRoutePlan([34,-118],[34.1,-117.9],{},[]).body;
  const h=requestHarness([timeout(),success()]);
  assert.equal((await h.c.requestOrsRoute(body)).length,1);assert.deepEqual(h.timeouts,[60000,25000]);assert.equal(h.bodies.length,2);
  const {alternative_routes,...single}=h.bodies[0];assert.deepEqual(h.bodies[1],single);assert.equal(h.timers.size,0);
  const bad=requestHarness([timeout(),timeout()]);
  await assert.rejects(bad.c.requestOrsRoute(body),e=>{assert.equal(formatRouteError(e),'请求卡车路线超时，请检查网络连接后重试。');return true;});assert.equal(bad.bodies.length,2);
});
test('401/403/500 and arbitrary network errors do not retry; focused retry cannot add a third request',async()=>{
  for(const status of [401,403,500]) {
    const h=requestHarness([{ok:false,status,json:async()=>({})}]);
    await assert.rejects(h.c.requestOrsRoute({alternative_routes:{}}));assert.equal(h.bodies.length,1);
  }
  const h=requestHarness([Error('network')]);await assert.rejects(h.c.requestOrsRoute({alternative_routes:{}}));assert.equal(h.bodies.length,1);
  const focused=requestHarness([timeout()]);await assert.rejects(focused.c.requestOrsRoute({alternative_routes:{}},false));assert.equal(focused.bodies.length,1);
});
test('slow loading message starts at 8s and timer is cleaned on completion',async()=>{
  const h=requestHarness([]);let resolve;
  h.c.fetch=()=>new Promise(r=>{resolve=r;});
  const pending=h.c.requestOrsRoute({alternative_routes:{}});
  assert.equal([...h.timers.values()][0].ms,8000);[...h.timers.values()][0].fn();
  assert.match(h.c.status.text,/长途路线备选计算较慢.*1 分钟/);assert.equal(h.c.status.mode,'loading');
  resolve(success());await pending;assert.equal(h.timers.size,0);
});
test('quiet requests never schedule a slow message, including timeout and 400 fallback',async()=>{
  for(const first of [null,timeout(),{ok:false,status:400,json:async()=>({message:'alternative distance'})}]) {
    const h=requestHarness(first?[first]:[]);let resolve;
    const fetch=h.c.fetch;
    h.c.fetch=(...args)=>h.bodies.length===0&&first?fetch(...args):new Promise(r=>{resolve=r;});
    const pending=h.c.requestOrsRoute({alternative_routes:{}},true,true);
    await new Promise(r=>setImmediate(r));
    assert.equal(h.timers.size,0);assert.equal(h.c.status,undefined);
    resolve(success());await pending;
    assert.equal(h.timers.size,0);assert.equal(h.c.status,undefined);
  }
});
test('fixed samples use real safety and meet highway acceptance thresholds',async()=>{
  const table=await freewayTable();assertFreewayTable(table);
});
test('offline gates retain mean boundaries, general local/highway OR rule and Alcoa limits',async()=>{
  const table=await freewayTable();
  assert.equal(table.length,(await freewayFixtureNames()).length);
  const renamed=structuredClone(table);renamed.find(r=>r.lane==='L7').lane='L9';
  assert.throws(()=>assertFreewayTable(renamed),/缺少必需线路 L7/);
  for(const row of table) {
    row.baseline.highway=.75;
    row.recommended.highway=.8;
    row.recommended.localMiles={total:4,initial:1,terminal:3};
  }
  table[1].baseline.highway=.55;table[1].recommended.highway=.8;
  // Exactly 80% and 5 points average (L2 gain .25, others adjusted to .021428...).
  for(const row of table.filter(r=>r.lane!=='L2')) row.baseline.highway=.8-(.4-.25)/7;
  assert.doesNotThrow(()=>assertFreewayTable(table));
  let bad=structuredClone(table);bad[0].recommended.highway-=.0001;
  assert.throws(()=>assertFreewayTable(bad),/平均高速不足 80%/);
  bad=structuredClone(table);bad[0].baseline.highway+=.0001;
  assert.throws(()=>assertFreewayTable(bad),/平均高速提升不足 5 个百分点/);
  for(const row of table) {
    bad=structuredClone(table);const r=bad.find(r=>r.lane===row.lane);
    r.recommended.localMiles.total=4.001;
    assert.throws(()=>assertFreewayTable(bad),/总本地超过 4 mi/);
  }
  const highway=structuredClone(table);highway[0].recommended.highway=.85;highway[0].recommended.localMiles.total=5;
  assert.doesNotThrow(()=>assertFreewayTable(highway));
  for(const lane of ['L7','L8']) for(const [field,limit] of [['total',4],['initial',1],['terminal',3]]) {
    bad=structuredClone(table);const r=bad.find(r=>r.lane===lane);
    r.recommended.highway=.85;r.recommended.localMiles[field]=limit+.001;
    assert.throws(()=>assertFreewayTable(bad),new RegExp(lane+'.*本地超过'));
  }
});
test('local miles sum geometry, separate both ends and count intermediate local roads',()=>{
  const f=feature([[0,0],[0,.01],[0,.02],[0,.03],[0,.04],[0,.05]]);
  f.properties.extras.waytype.values=[[0,5,1]];
  f.properties.extras.waycategory.values=[[0,1,0],[1,2,3],[2,3,0],[3,4,1],[4,5,0]];
  const m=routeLocalMiles(f),edge=m.initial;
  assert.ok(Math.abs(m.total-3*edge)<1e-10);assert.ok(Math.abs(m.terminal-edge)<1e-10);
  assert.ok(Math.abs(m.total/(1-routeRoadShares(f).highway)-edge*5)<1e-10);
  f.properties.extras.waycategory.values=[[0,5,0]];
  const all=routeLocalMiles(f);assert.equal(all.total,all.initial);assert.equal(all.total,all.terminal);
  f.properties.extras.waycategory.values=[[0,5,1]];
  assert.deepEqual(routeLocalMiles(f),{total:0,initial:0,terminal:0});
  delete f.properties.extras;assert.equal(routeLocalMiles(f),null);
  assert.equal(routeLocalMiles(null),null);
});
// Actual planRoute + requestOrsRoute with an injected transport; no real service.
function planHarness(responses,{auto=false}={}) {
  const h=requestHarness(responses),c=h.c,elements=new Map();
  Object.assign(c,{
    $:id=>{if(!elements.has(id))elements.set(id,{replaceChildren(){},hidden:true});return elements.get(id);},
    getKey:()=> 'test-placeholder',
    origin:[34,-118],destination:[34.1,-117.9],current:{coords:[34,-118]},vehicle:vehicleFromForm(),
    navActive:auto,route:auto?{old:true}:null,routeBusy:false,routeEpoch:0,activePlanKey:null,queuedPlan:false,pendingGpsPlan:false,gpsPlanTimer:null,
    restrictionsReady:true,routeAlternatives:[],selectedRoute:-1,recommendedRoute:-1,routeCache:new Map(),
    routeCredentialIdentity:()=>'',routeCacheKey,buildRoutePlan,validateRouteSafety,dedupeRouteAlternatives,routeRoadShares,rankRouteAlternatives,
    allRestrictions:()=>[],formatRouteError,setPlanningUi(){},notify(){},fitRouteBounds(){},renderOSM(){},renderEdits(){},renderNav(){},
    routeLayer:{clearLayers(){}},navRerouteDelay:()=>60000,rerouteFailures:0,
    selectAlternative:i=>{c.selectedRoute=i;c.route=c.routeAlternatives[i];},
  });
  vm.runInContext(between('function makeAlternatives(', 'function selectAlternative(')+between('async function planRoute(', "$('route-btn').onclick"),c);
  return h;
}
test('actual auto planner suppresses slow timers on initial and focused requests; manual planning keeps them',async()=>{
  for(const auto of [false,true]) {
    const h=planHarness([],{auto});const timerCounts=[];
    const blocked=feature();blocked.properties.segments=[{steps:[{instruction:'blocked'}]}];
    h.c.fetch=async()=>{timerCounts.push(h.timers.size);return timerCounts.length===1?{ok:true,json:async()=>({features:[blocked]})}:success();};
    h.c.validateRouteSafety=(coords,steps)=>steps[0]?.instruction==='blocked'?{safe:false,blocking:[{point:[34,-118]}]}:{safe:true,blocking:[]};
    await h.c.planRoute(auto);
    assert.deepEqual(timerCounts,auto?[0,0]:[1,1]);
    assert.equal(h.c.route.safety.safe,true);
  }
});
test('actual planner accepts timeout fallback route; second failure shows existing Chinese error',async()=>{
  const h=planHarness([timeout(),success()]);await h.c.planRoute();
  assert.equal(h.bodies.length,2);assert.equal(h.c.route.safety.safe,true);assert.equal(h.c.recommendedRoute,0);
  const failed=planHarness([timeout(),timeout()]);await failed.c.planRoute();
  assert.equal(failed.c.route,null);assert.equal(failed.c.status.mode,'blocked');assert.match(failed.c.status.text,/请求卡车路线超时/);assert.equal(failed.bodies.length,2);
});
test('initial and automatic plans rank the same real L2 candidates and preserve navigation mode',async()=>{
  const fixture=JSON.parse(fs.readFileSync(new URL('../acceptance/fixtures/routes/L2.json',import.meta.url)));
  for(const auto of [false,true]) {
    const h=planHarness([{ok:true,json:async()=>fixture.response}],{auto});await h.c.planRoute(auto);
    assert.equal(h.c.recommendedRoute,0);assert.equal(h.c.route.f.properties.summary.duration,413);
    assert.ok(h.c.route.shares.highway>.48);assert.equal(h.c.navActive,auto);
  }
});
test('focused avoid retry uses the same highway ranking and respects two-request cap',async()=>{
  const fixture=JSON.parse(fs.readFileSync(new URL('../acceptance/fixtures/routes/L2.json',import.meta.url)));
  const first=feature();first.properties.segments=[{steps:[{instruction:'blocked'}]}];
  const h=planHarness([{ok:true,json:async()=>({features:[first]})},{ok:true,json:async()=>fixture.response}]);
  h.c.validateRouteSafety=(coords,steps)=>steps[0]?.instruction==='blocked'?{safe:false,blocking:[{point:[34,-118]}]}:{safe:true,blocking:[]};
  await h.c.planRoute();assert.equal(h.bodies.length,2);assert.equal(h.c.route.duration,413);assert.equal(h.c.recommendedRoute,0);
});
test('invalidated request cannot overwrite status at 8s or start timeout fallback',async()=>{
  const h=requestHarness([]);let reject;
  h.c.fetch=()=>new Promise((_,r)=>{reject=r;});
  const pending=h.c.requestOrsRoute({alternative_routes:{}});
  h.c.routeEpoch++;h.c.status={text:'已停止',mode:'normal'};
  [...h.timers.values()][0].fn();assert.equal(h.c.status.text,'已停止');
  reject(timeout());await assert.rejects(pending);assert.deepEqual(h.timeouts,[60000]);assert.equal(h.timers.size,0);
});
test('release allowlist carries all route fixtures and excludes key paths',()=>{
  const script=fs.readFileSync(new URL('../scripts/release-files.mjs',import.meta.url),'utf8');
  const c=vm.createContext({fixed:[],withConfig:false});
  vm.runInContext(script.slice(script.indexOf('const allowed ='),script.indexOf('function fail('))+'\nglobalThis.allowed=allowed;',c);
  for(let i=1;i<=8;i++)assert.equal(c.allowed(`acceptance/fixtures/routes/L${i}.json`),true);
  for(const file of ['ors_key.txt','_codex_run/ors_key.txt','acceptance/fixtures/routes/L0.json'])assert.equal(c.allowed(file),false);
});

test('all HGV alternatives share full vehicle restrictions, including timeout fallback',async()=>{
  assert.match(ORS_DIRECTIONS_URL,/\/directions\/driving-hgv\/geojson$/);
  for(const vehicle of [vehicleFromForm(),vehicleFromForm({height:`13'6"`,weight:'80000',length:'53',width:'8.5',axle:'20000'})]) {
    const body=buildRoutePlan([34,-118],[34.1,-117.9],vehicle,[]).body;
    const restrictions=body.options.profile_params.restrictions;
    assert.ok(Math.abs(restrictions.height-(4.1148+0.08))<1e-9);
    assert.ok(Math.abs(restrictions.weight-36.2873896)<1e-9);
    for(const [field,key] of [['length','length'],['width','width'],['axle','axleload']]) if(vehicle[field]) assert.equal(restrictions[key],vehicle[field]);
    assert.equal(body.alternative_routes.target_count,3);
    const h=requestHarness([timeout(),success()]);await h.c.requestOrsRoute(body);
    for(const sent of h.bodies) assert.deepEqual(sent.options.profile_params.restrictions,restrictions);
  }
});
test('eight fixed lanes have zero blocking on recommended/default routes and red blockers last',async()=>{
  const table=await freewayTable();assertSafetyTable(table);
  for(const row of table) {
    const rawRecommended=row.safety.raw.filter(r=>r.text.includes('推荐路线'));
    assert.equal(rawRecommended.length,1);
    assert.equal(rawRecommended[0].sourceRoute,row.safety.routes[0].sourceRoute);
    assert.equal(rawRecommended[0].blocking,0);
  }
});
test('real snapshot counterexample: fastest 100% highway blocked route cannot win',async()=>{
  const result=await safetyCounterexample();
  assert.ok(result.blocking>0);assert.equal(result.highway,1);assert.equal(result.duration,1);
  assert.equal(result.sortedIndex,3);assert.notEqual(result.recommended,'unsafe-100');
});
