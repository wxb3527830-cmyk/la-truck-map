import test from 'node:test';
import { rankRouteAlternatives, routeRoadShares, dedupeRouteAlternatives, routeCardSummary, routeCacheKey, createRouteCredentialIdentity } from '../core.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {navMotion, navRerouteDelay, GPS_OPTIONS, selectGpsFix, buildRoutePlan, validateRouteSafety, routeHeightReminders, plannedRouteStyles, routeDisplayCoords} from '../core.js';

// Exercise the actual application functions without a browser. The full browser
// suite additionally checks layout, click dispatch, ORS responses and screenshots.
const source = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const between = (start,end) => source.slice(source.indexOf(start), source.indexOf(end,source.indexOf(start)));
function harness({missing=false, busy=false}={}) {
  const elements = new Map();
  const $ = id => {
    if(!elements.has(id))elements.set(id,{hidden:true,textContent:'',disabled:false,replaceChildren(...children){this.children=children;},focus(){this.focused=true;},setAttribute(k,v){this[k]=v;}});
    return elements.get(id);
  };
  const timers=new Map(), queued=[];
  let sequence=0;
  const geo={
    watches:0,once:0,clears:0,
    watchPosition(ok,fail,options){this.watches++;this.ok=ok;this.fail=fail;this.options=options;return 1;},
    getCurrentPosition(ok,fail,options){this.once++;this.oneOk=ok;this.oneFail=fail;this.oneOptions=options;},
    clearWatch(){this.clears++;}
  };
  const context=vm.createContext({
    $,navigator:{geolocation:missing?undefined:geo},window:{isSecureContext:true},
    GPS_OPTIONS,selectGpsFix,navMotion,navHeading:0,navSpeed:0,navActive:false,navRerouteDelay,rerouteFailures:0,nextRerouteAt:-Infinity,
    animateTruck(coords){context.truck.setLatLng(coords);},renderNav(){},drawRoute(){},clearTimeout:id=>timers.delete(id),
    setTimeout:(fn,ms)=>{const id=++sequence;timers.set(id,{fn,ms});return id;},
    queueMicrotask:fn=>queued.push(fn),syncFollowUI(){},
    setRouteStatus(text,mode){context.status={text,mode};},
    setEndpoint(type,coords,name){context.origin=coords;context.originName=name;context.pendingGpsPlan=false;context.finishGpsWait();},
    truck:{setLatLng(){},getElement(){return null;},bindTooltip(){}},
    accuracyCircle:{setLatLng(){return this;},setRadius(){}},
    map:{getZoom(){return 15;},setView(){}},renderOSM(){},renderEdits(){},checkAlerts(){},updateNavigation(){},
    current:null,origin:null,destination:[34.06,-118.24],routeBusy:busy,queuedPlan:false,
    vehicle:{height:4.1148},routeEpoch:1,activePlanKey:null,
    pendingGpsPlan:false,gpsPlanTimer:null,GPS_PLAN_TIMEOUT_MS:10000,watch:null,
    followState:{mode:'idle',following:false},
  });
  vm.runInContext([
    between('function setPosition(', 'function setPlanningUi('),
    between('function setPlanningUi(', "$('follow').onclick"),
    between('function makeAlternatives(', 'async function planRoute('),
    between('async function planRoute(', "$('route-btn').onclick"),
  ].join('\n'),context);
  return {context,$,geo,timers,queued};
}

test('plan tap waits visibly, repeats one-shot without extending 10s deadline, and accepts late WebKit fix',async()=>{
  const h=harness(),c=h.context;
  await c.planRoute();
  assert.equal(h.$('route-btn').textContent,'正在规划…');
  assert.equal(h.$('route-btn').disabled,false);
  assert.equal(c.status.mode,'loading');
  assert.equal(h.$('route-pick-start').hidden,false);
  const first=c.gpsPlanTimer;
  await c.planRoute();
  assert.equal(c.gpsPlanTimer,first);
  assert.equal(h.geo.watches,1);
  assert.equal(h.geo.once,2);
  assert.deepEqual(h.geo.oneOptions,GPS_OPTIONS);
  assert.equal(h.timers.get(first).ms,10000);
  h.timers.get(first).fn();
  assert.match(c.status.text,/定位未成功.*下方按钮/);
  assert.equal(c.status.mode,'blocked');
  assert.equal(h.$('route-btn').textContent,'规划卡车路线');
  assert.equal(h.$('route-pick-start').hidden,false);
  assert.equal(h.geo.clears,0);
  h.geo.ok({coords:{latitude:33.976,longitude:-117.905,accuracy:null,heading:null}});
  assert.equal(c.current.accuracy,999);
  assert.ok(Number.isFinite(c.current.timestamp));
  assert.equal(c.originName,'当前位置');
  assert.equal(h.$('route-pick-start').hidden,true);
  assert.equal(h.queued.length,1,'late fix schedules route automatically');
});

test('busy identical plan tap refreshes loading without queuing a duplicate',async()=>{
  const h=harness({busy:true});
  const c=h.context;
  c.origin=[34.05,-118.24];
  c.activePlanKey=JSON.stringify([c.origin,c.destination,c.vehicle,c.routeEpoch]);
  await h.context.planRoute();
  assert.equal(h.$('route-btn').textContent,'正在规划…');
  assert.equal(h.$('route-btn')['aria-busy'],'true');
  assert.equal(h.$('route-btn').disabled,false);
  assert.equal(h.context.status.mode,'loading');
  assert.equal(h.context.queuedPlan,false);
});

for (const changed of ['origin','destination','vehicle','epoch']) test(`busy plan queues changed ${changed}`,async()=>{
  const h=harness({busy:true}),c=h.context;
  c.origin=[34.05,-118.24];
  c.activePlanKey=JSON.stringify([c.origin,c.destination,c.vehicle,c.routeEpoch]);
  if(changed==='origin')c.origin=[34.051,-118.24];
  if(changed==='destination')c.destination=[34.07,-118.24];
  if(changed==='vehicle')c.vehicle={height:4.5};
  if(changed==='epoch')c.routeEpoch++;
  await c.planRoute();
  assert.equal(c.queuedPlan,true);
});

function routingHarness() {
  const h=harness(),c=h.context,calls=[],fits=[];
  Object.assign(c,{
    routeRequests:0,restrictionsReady:true,getKey:()=>true,allRestrictions:()=>[],
    rankRouteAlternatives,routeRoadShares,dedupeRouteAlternatives,routeCardSummary,routeCacheKey,routeCredentialIdentity:createRouteCredentialIdentity(),ROUTE_PANE:'plannedRoutePane',
    routeCache:new Map(),routeAlternatives:[],selectedRoute:-1,recommendedRoute:-1,
    document:{createElement(){return {setAttribute(k,v){this[k]=v;}};}},
    buildRoutePlan,validateRouteSafety,routeHeightReminders,plannedRouteStyles,routeDisplayCoords,routeRenderer:{},
    requestOrsRoute:body=>new Promise(resolve=>calls.push({body,resolve})),
    routeLayer:{clearLayers(){}},L:{polyline:()=>({addTo(){}})},
    renderTurns(){},navStep:0,offCount:0,turnSpoken:new Set(),
    fitRouteBounds:coords=>fits.push(coords),
    formatRouteError:err=>err.message,notify(){},
  });
  const release=index=>{
    const call=calls[index];
    call.resolve([{geometry:{coordinates:call.body.coordinates},properties:{
      segments:[{steps:[]}],summary:{distance:1000,duration:120},
    }}]);
  };
  return {...h,calls,fits,release};
}

for(const gpsPending of [false,true]) test(`actual request lifecycle coalesces taps and caches later identical plan (GPS pending: ${gpsPending})`,async()=>{
  const h=routingHarness(),c=h.context;
  let first;
  if(gpsPending) {
    await c.planRoute();await c.planRoute();
    assert.equal(h.calls.length,0);
    h.geo.ok({coords:{latitude:34.05,longitude:-118.24,accuracy:10}});
    first=h.queued.shift()();
  } else {
    c.origin=[34.05,-118.24];
    first=c.planRoute();
  }
  await c.planRoute();await c.planRoute();
  assert.equal(h.calls.length,1);
  assert.equal(c.queuedPlan,false);
  h.release(0);await first;
  assert.equal(h.$('stop-nav').hidden,false,'successful route accepted');
  assert.equal(c.routeBusy,false);
  assert.equal(h.queued.length,0,'no stale plan left to steal map view');
  assert.equal(h.fits.length,1);
  const refreshed=c.planRoute();
  assert.equal(h.calls.length,1,'identical replan uses cache');
  await refreshed;
  assert.equal(h.fits.length,2,'later explicit refresh still fits route');
});

test('changed destination invalidates old response and queued plan runs with new endpoint',async()=>{
  const h=routingHarness(),c=h.context;
  c.origin=[34.05,-118.24];
  const old=c.planRoute();
  c.destination=[34.07,-118.24];c.routeEpoch++;
  await c.planRoute();
  assert.equal(c.queuedPlan,true);
  h.release(0);await old;
  assert.equal(h.fits.length,0,'invalidated response cannot move the map');
  const next=h.queued.shift()();
  assert.deepEqual(Array.from(h.calls[1].body.coordinates[1]),[-118.24,34.07]);
  h.release(1);await next;
  assert.equal(h.$('stop-nav').hidden,false);
  assert.equal(h.fits.length,1);
});

for(const code of [1,2,3])test(`GPS error ${code} exposes Chinese error and route-card fallback`,async()=>{
  const h=harness();await h.context.planRoute();h.geo.fail({code});
  assert.equal(h.context.status.mode,'blocked');
  assert.match(h.context.status.text,/定位未成功.*下方按钮/);
  assert.equal(h.$('route-pick-start').hidden,false);
  assert.equal(h.$('route-btn').textContent,'规划卡车路线');
  assert.equal(h.geo.clears,code===1?1:0);
  assert.equal(h.context.pendingGpsPlan,true);
});

test('missing geolocation gives immediate visible failure and map-start fallback',async()=>{
  const h=harness({missing:true});await h.context.planRoute();
  assert.equal(h.context.status.mode,'blocked');
  assert.match(h.context.status.text,/定位未成功.*下方按钮/);
  assert.equal(h.$('route-pick-start').hidden,false);
  assert.equal(h.$('route-btn').textContent,'规划卡车路线');
});

test('plan with no destination clearly explains prerequisite and restores button',async()=>{
  const h=harness();h.context.destination=null;await h.context.planRoute();
  assert.match(h.context.status.text,/请先.*搜索目的地/);
  assert.equal(h.context.status.mode,'blocked');
  assert.equal(h.$('route-btn').textContent,'规划卡车路线');
});

test('phone route padding stays within map height and leaves the overlay gap usable',()=>{
  for(const [overlayBottom,cardTop] of [[116,480],[400,480]]) {
    const h=harness(),c=h.context;
    const measured=(rect,visible=true)=>({getBoundingClientRect:()=>rect,getClientRects:()=>visible?[rect]:[]});
    const rect={top:0,bottom:844,width:390,height:844};
    h.$('map').getBoundingClientRect=()=>rect;
    const overlays={
      '.search-dock':measured({bottom:72}),
      '.map-top':measured({bottom:overlayBottom}),
      '#alert':measured({bottom:0},false),
      '.route-card':measured({top:cardTop}),
    };
    c.document={querySelector:selector=>overlays[selector]};
    c.L={latLngBounds:points=>points};
    let captured;
    c.map.fitBounds=(bounds,options)=>{captured={bounds,options};};
    vm.runInContext(between('function fitRouteBounds(', 'async function planRoute('),c);
    c.fitRouteBounds([[34,-118],[34.1,-118.1]]);
    const {paddingTopLeft:top,paddingBottomRight:bottom}=captured.options;
    assert.ok(top[1]>=overlayBottom);
    assert.ok(844-bottom[1]<=cardTop);
    assert.ok(top[1]+bottom[1]<844,'positive visible map height');
    assert.ok(844-top[1]-bottom[1]>=(cardTop-overlayBottom)*0.67);
    assert.equal(captured.options.maxZoom,16);
  }
});

test('changing active ORS credentials requests again without exposing credentials in cache keys',async()=>{
  const h=routingHarness(),c=h.context;
  let active='fake-builtin-credential';
  c.getKey=()=>active;
  c.origin=[34.05,-118.24];
  const first=c.planRoute();h.release(0);await first;
  await c.planRoute();assert.equal(h.calls.length,1);
  for(const next of ['fake-override-one','fake-override-two','fake-builtin-credential']) {
    active=next;
    const plan=c.planRoute();
    assert.equal(h.calls.length,c.routeCache.size+1,'changed key must bypass previous cached route');
    h.release(h.calls.length-1);await plan;
    await c.planRoute();assert.equal(h.calls.length,c.routeCache.size,'unchanged key reuses cache');
  }
  assert.equal(h.calls.length,4);
  for(const key of c.routeCache.keys()) {
    assert.match(key,/credential-\d+/);
    assert.ok(!key.includes('fake-'),'cache keys must not contain credentials');
  }
});

test('automatic reroute bypasses cache even inside the same origin grid cell',async()=>{
  const h=routingHarness(),c=h.context;
  c.origin=[34.05,-118.24];
  const first=c.planRoute();h.release(0);await first;
  c.current={coords:[34.0501,-118.2401],isDemo:false};
  assert.equal(routeCacheKey(c.origin,c.destination,c.vehicle),routeCacheKey(c.current.coords,c.destination,c.vehicle));
  const reroute=c.planRoute(true);
  assert.equal(h.calls.length,2,'automatic reroute must make a fresh request');
  h.release(1);await reroute;
});
test('all unsafe alternatives remain inspectable, cache rejection and cap focused retry',async()=>{
  const h=routingHarness(),c=h.context;
  c.origin=[34.05,-118.24];
  c.validateRouteSafety=()=>({safe:false,blocking:[{point:[34.055,-118.24],restriction:{kind:'height',value:3.6576}}],warnings:[],turnaroundWarnings:[]});
  const first=c.planRoute();h.release(0);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.calls.length,2);h.release(1);await first;
  assert.equal(c.route,null);assert.equal(c.recommendedRoute,-1);assert.equal(c.selectedRoute,-1);
  assert.equal(h.$('start-nav').hidden,true);
  assert.match(c.status.text,/所有备选路线都经过卡车不能走的限行，没有可推荐路线/);
  assert.equal(h.$('route-options').children[0]['aria-pressed'],'false');
  assert.match(h.$('route-options').children[0].textContent,/卡车不能走/);
  assert.equal(h.$('stop-nav').hidden,true);
  await c.planRoute();assert.equal(h.calls.length,2,'cached unsafe plan must not retry');
});


test('navigation reroute rejects all unsafe candidates and retains original safe guidance',async()=>{
  const h=routingHarness(),c=h.context;c.origin=[34.05,-118.24];
  const first=c.planRoute();h.release(0);await first;
  const original=c.route,choices=c.routeAlternatives;
  c.navActive=true;c.current={coords:[34.05,-118.24],accuracy:10,isDemo:false};
  c.allRestrictions=()=>[{coords:[[34.055,-118.24]],tags:{},restrictions:[{kind:'height',value:3.6576,raw:'12 ft'}]}];
  c.requestOrsRoute=async body=>[{geometry:{coordinates:body.coordinates},properties:{segments:[{steps:[]}],summary:{distance:1000,duration:120}}}];
  await c.planRoute(true);
  assert.equal(c.route,original);assert.equal(c.routeAlternatives,choices);assert.equal(c.navActive,true);
  assert.match(c.navPlanError,/未找到安全路线/);
});
test('navigation network failure preserves route and exposes a visible error state',async()=>{
  const h=routingHarness(),c=h.context;c.origin=[34.05,-118.24];
  const first=c.planRoute();h.release(0);await first;
  const original=c.route;c.navActive=true;c.current={coords:[34.05,-118.24],isDemo:false};
  c.requestOrsRoute=async()=>{throw Error('simulated unavailable');};
  await c.planRoute(true);
  assert.equal(c.route,original);assert.equal(c.navActive,true);assert.match(c.navPlanError,/重新规划失败/);
});

test('failed reroutes back off 60/120/240/300 seconds; safe success resets failures',async()=>{
  const h=routingHarness(),c=h.context;c.origin=[34.05,-118.24];
  const first=c.planRoute();h.release(0);await first;
  c.navActive=true;c.current={coords:[34.05,-118.24],isDemo:false};
  c.requestOrsRoute=async()=>{throw Error('unavailable');};
  for(const [index,delay] of [60000,120000,240000,300000,300000].entries()) {
    const before=Date.now();await c.planRoute(true);
    assert.equal(c.rerouteFailures,index+1);
    assert.ok(c.nextRerouteAt>=before+delay && c.nextRerouteAt<=Date.now()+delay);
  }
  c.requestOrsRoute=async body=>[{geometry:{coordinates:body.coordinates},properties:{segments:[],summary:{distance:1000,duration:120}}}];
  await c.planRoute(true);assert.equal(c.rerouteFailures,0);assert.equal(c.nextRerouteAt,-Infinity);
});
test('unsafe response arriving after exit retains the original route and alternatives',async()=>{
  const h=routingHarness(),c=h.context;c.origin=[34.05,-118.24];
  const first=c.planRoute();h.release(0);await first;
  const original=c.route,choices=c.routeAlternatives;
  c.navActive=true;c.current={coords:[34.05,-118.24],isDemo:false};
  c.allRestrictions=()=>[{coords:[[34.055,-118.24]],restrictions:[{kind:'ban'}]}];
  let release;
  const response=new Promise(resolve=>{release=resolve;});
  c.requestOrsRoute=async body=>{await response;return [{geometry:{coordinates:body.coordinates},properties:{segments:[],summary:{distance:1000,duration:120}}}];};
  const pending=c.planRoute(true);c.navActive=false;release();await pending;
  assert.equal(c.route,original);assert.equal(c.routeAlternatives,choices);assert.equal(c.rerouteFailures,1);
});
