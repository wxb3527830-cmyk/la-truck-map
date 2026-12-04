import {jurupaPhoton,jurupaPelias,jurupaNominatim,jurupaCensus} from './geocode-fixtures.mjs';
import assert from 'node:assert/strict';
import {providerRequest} from '../acceptance/common.mjs';
import path from 'node:path';
process.env.PLAYWRIGHT_BROWSERS_PATH ||= path.resolve('.playwright');
const {mkdirSync}=await import('node:fs');
mkdirSync('_codex_run',{recursive:true});
const {chromium}=await import('@playwright/test');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||chromium.executablePath()});
let checks=0;
const pass=name=>{checks++;console.log(`PASS ${checks}: ${name}`);};
const point=[-118.24,34.06];
const photon={features:[
  {geometry:{type:'Point',coordinates:[-118.2,34.02]},properties:{name:'Test Street',osm_key:'highway',osm_type:'W'}},
  {geometry:{type:'Point',coordinates:point},properties:{name:'Test Destination',housenumber:'123',street:'Test Street',city:'Los Angeles',osm_type:'N'}},
]};
const errors=[];
// Existing navigation remains visible during refresh. Wait through final rendering
// and fitRouteBounds before reading results or changing the map view.
const waitForNavigation = page => page.waitForFunction(()=>
  document.querySelector('#route-btn').textContent==='规划卡车路线' &&
  !document.querySelector('#stop-nav').hidden &&
  document.querySelector('#turns').children.length===3 &&
  document.querySelector('#route-status-text').textContent.includes('无实时路况'));
async function setup({savedProfile,clearanceFeet,overlayFixture=false,mobile=false,standalone=false,denied=false,failStorage=false,serviceWorkers='block',builtinKey='builtin-test-key',savedOverride,initialAccuracy=10,gpsMode='normal',viewport,userAgent,visualRect,gpsCoords={latitude:34.05,longitude:-118.24},destinationPoint=point,holdRoute=false,routeFailure=false,peliasOnly=false,geocodeFailure=false,snapEnd=false,jurupa=false,allGeocodeFailure=false}={}) {
  const context=await browser.newContext({viewport:viewport||(mobile?{width:390,height:844}:{width:1440,height:1000}),userAgent,serviceWorkers});
  context.setDefaultTimeout(15000);
  // Substitute the entire config response; tests never handle the live key.
  await context.route('**/config.js',r=>r.fulfill({contentType:'text/javascript',body:`window.APP_CONFIG = ${JSON.stringify({orsKey:builtinKey})};`}));
  await context.route('**/api/interpreter',r=>r.fulfill({status:503,body:'Offline test'}));
  await context.route('https://tile.openstreetmap.org/**',r=>r.abort());
  const geocodeRequests=[];
  await context.route('https://nominatim.openstreetmap.org/search**',r=>{
    if(allGeocodeFailure)return r.abort();
    const u=new URL(r.request().url());assert.equal(u.searchParams.get('dedupe'),'0');
    const q=u.searchParams.get('q');geocodeRequests.push(['nominatim',q]);
    return r.fulfill({json:jurupa&&q.endsWith(', CA')?jurupaNominatim:[]});
  });
  await context.route('https://geocoding.geo.census.gov/**',r=>{
    const u=new URL(r.request().url());
    geocodeRequests.push(['census',u.searchParams.get('address')]);
    assert.equal(r.request().resourceType(),'script');
    assert.equal(u.searchParams.get('format'),'jsonp');
    assert.match(u.searchParams.get('callback'),/^__censusCb_\d+_[a-z0-9]+$/);
    if(allGeocodeFailure||geocodeFailure)return r.abort('failed');
    return r.fulfill({contentType:'application/javascript',body:`/**/${u.searchParams.get('callback')}(${JSON.stringify(jurupa?jurupaCensus:{result:{addressMatches:[]}})})`});
  });
  await context.route('https://photon.komoot.io/**',r=>allGeocodeFailure?r.abort():r.fulfill({json:{features:(jurupa?jurupaPhoton:photon.features).filter(f=>!peliasOnly||!f.properties.housenumber).map(f=>!jurupa&&f.properties.housenumber?{...f,geometry:{type:'Point',coordinates:destinationPoint}}:f)}}));
  await context.route('https://api.heigit.org/pelias/v1/search**',r=>{
    assert.equal(r.request().method(),'GET');
    const u=new URL(r.request().url());geocodeRequests.push(['pelias',u.searchParams.get('text')]);assert.equal(u.searchParams.get('boundary.country'),'US');assert.equal(u.searchParams.get('layers'),'address,venue');
    assert.equal(u.searchParams.has('api_key'),false);
    assert.ok([builtinKey,'test-key',savedOverride].filter(Boolean).includes(r.request().headers().authorization));
    assert.equal([...u.searchParams.values()].includes(r.request().headers().authorization),false);
    if(geocodeFailure||allGeocodeFailure) return r.fulfill({status:503,json:{}});
    if(jurupa) return r.fulfill({json:{features:jurupaPelias}});
    const f=(coordinates,properties)=>({geometry:{type:'Point',coordinates},properties});
    return r.fulfill({json:{features:[
      f(destinationPoint,{name:'123 Test Street',housenumber:'123',street:'Test Street',locality:'Los Angeles',region:'California',layer:'address'}),
      f([-118.23,34.063],{housenumber:'125',street:'Test Street',locality:'Los Angeles',region:'California',layer:'address'}),
      f([-118.22,34.065],{housenumber:'127',street:'Test Street',locality:'Los Angeles',region:'California',layer:'address'}),
    ]}});
  });
  if (overlayFixture) await context.route('**/data/osm-snapshot.json',r=>r.fulfill({json:{
    snapshot:{fetchedAt:'2026-11-28T00:00:00Z'},elements:[
      {type:'node',id:991001,lat:34.055,lon:-118.24,tags:{highway:'traffic_signals',maxheight:'15 ft'}},
      {type:'way',id:991002,tags:{highway:'primary',name:'Passable Clearance',maxheight:'15 ft'},geometry:[{lat:34.056,lon:-118.24},{lat:34.058,lon:-118.24}]},
      {type:'node',id:991003,lat:34.053,lon:-118.242,tags:{highway:'traffic_signals',maxheight:'12 ft'}},
      {type:'way',id:991004,tags:{highway:'primary',name:'No Trucks',hgv:'no'},geometry:[{lat:34.056,lon:-118.243},{lat:34.058,lon:-118.243}]},
      {type:'node',id:991005,lat:34.045,lon:-118.24,tags:{highway:'traffic_signals',maxheight:'15 ft'}},
      {type:'node',id:991006,lat:34.15,lon:-118.24,tags:{highway:'traffic_signals',maxheight:'15 ft'}},
    ]
  }}));
  if (clearanceFeet !== undefined) await context.route('**/data/osm-snapshot.json', r => r.fulfill({json: {
    snapshot: {fetchedAt: '2026-11-26T00:00:00Z'}, elements: [
      {type: 'node', id: 990001, lat: 34.055, lon: -118.24, tags: {highway: 'traffic_signals', maxheight: `${clearanceFeet} ft`}},
      {type: 'way', id: 990002, tags: {highway: 'primary', name: 'Clearance Test Road', maxheight: `${clearanceFeet} ft`},
        geometry: [{lat: 34.056, lon: -118.24}, {lat: 34.058, lon: -118.24}]},
    ],
  }}));
  let orsBody,routeCalls=0,authorizationKinds=[],releaseRoute;
  const routeGate=holdRoute?new Promise(resolve=>{releaseRoute=resolve;}):Promise.resolve();
  await context.route('https://api.heigit.org/openrouteservice/v2/directions/**',async r=>{
    assert.equal(r.request().method(),'POST');
    const auth=r.request().headers().authorization;
    authorizationKinds.push(auth==='builtin-test-key'?'builtin':auth==='test-key'?'override':'unexpected');
    orsBody=r.request().postDataJSON();routeCalls++;
    const [a,b]=orsBody.coordinates;
    await routeGate;
    if(routeFailure) return r.fulfill({status:503,json:{error:{message:'Test service unavailable'}}});
    await r.fulfill({json:{features:[{geometry:{type:'LineString',coordinates:[a,[a[0],(a[1]+b[1])/2],snapEnd?[b[0]+0.001,b[1]]:b]},properties:{summary:{distance:1000,duration:120},segments:[{steps:[{instruction:'Head north',distance:500,type:11,way_points:[0,1]},{instruction:'Turn right',name:'Test Street',distance:500,type:1,way_points:[1,2]},{instruction:'Arrive',distance:0,type:10,way_points:[2,2]}]}]}}]}});
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(({savedProfile,standalone,denied,failStorage,savedOverride,initialAccuracy,builtinKey,gpsMode,gpsCoords,visualRect})=>{
    if(visualRect) {
      const v=new EventTarget();Object.assign(v,visualRect);
      Object.defineProperty(window,'visualViewport',{value:v});
      window.__setVisualRect=rect=>{Object.assign(v,rect);v.dispatchEvent(new Event('resize'));v.dispatchEvent(new Event('scroll'));};
    }
    // Service-worker-owned config fetches can bypass context.route. Pin the
    // effective config before any page scripts, including offline reloads.
    const testConfig=Object.freeze({orsKey:builtinKey});
    Object.defineProperty(window,'APP_CONFIG',{get:()=>testConfig,set:()=>{},configurable:false});
    if(savedProfile!==undefined && !localStorage.getItem('la-truck:profile'))localStorage.setItem('la-truck:profile',JSON.stringify(savedProfile));
    if(savedOverride!==undefined)localStorage.setItem('la-truck:ors-key',JSON.stringify(savedOverride));
    Object.defineProperty(navigator,'standalone',{value:standalone});
    window.__gps={...gpsCoords,accuracy:initialAccuracy,heading:null};window.__gpsCalls=0;window.__gpsOnceCalls=0;window.__clearWatchCalls=0;
    if(gpsMode==='missing') {
      Object.defineProperty(navigator,'geolocation',{value:undefined});
    } else {
      const deliver=(ok,fail)=>{
        if(denied) setTimeout(()=>fail({code:1}),0);
        else if(gpsMode!=='delayed') setTimeout(()=>ok({coords:window.__gps}),0);
      };
      Object.defineProperty(navigator,'geolocation',{value:{
        watchPosition(ok,fail,options){window.__gpsCalls++;window.__gpsOptions=options;window.__gpsCallback=ok;window.__gpsFailure=fail;deliver(ok,fail);return 1;},
        getCurrentPosition(ok,fail,options){window.__gpsOnceCalls++;window.__gpsOnceOptions=options;window.__gpsOnceCallback=ok;deliver(ok,fail);},
        clearWatch(){window.__clearWatchCalls++;window.__gpsCallback=null;}
      }});
    }
    if(failStorage){const original=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k==='la-truck:ors-key')throw Error('Test quota');return original.call(this,k,v);};}
    window.__spoken=[];window.speechSynthesis.speak=u=>window.__spoken.push(u.text);window.speechSynthesis.cancel=()=>{};
    window.__timeouts=[];const timeout=AbortSignal.timeout.bind(AbortSignal);AbortSignal.timeout=ms=>{window.__timeouts.push(ms);return timeout(ms);};
  },{savedProfile,standalone,denied,failStorage,savedOverride,initialAccuracy,builtinKey,gpsMode,gpsCoords,visualRect});
  if (overlayFixture) await page.addInitScript(()=>localStorage.setItem('la-truck:edits',JSON.stringify([
    {id:'overlay-driver',type:'cannot',lat:34.054,lng:-118.2425,notes:'Overlay test fixture',updated_at:'2026-11-28T00:00:00Z'}
  ])));
  const click=id=>page.locator('#'+id).click();
  const menu=async()=>{if(await page.locator('#tools-menu').isHidden())await click('menu-open');};
  const tab=async name=>{await menu();await page.locator(`[data-tab="${name}"]`).click();};
  const search=async()=>{await page.locator('#search').fill('123 Test Street');await click('search-btn');await page.locator('#search-results button').first().waitFor();};
  const ready=async()=>{await page.goto('http://127.0.0.1:5173',{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>document.querySelector('#data-status').textContent.includes('段'));};
  return {context,page,click,menu,tab,search,ready,release:()=>releaseRoute?.(),geocodeRequests,get body(){return orsBody;},get calls(){return routeCalls;},get authorizationKinds(){return authorizationKinds;}};
}
try {
  {
    const j=await setup(),seen=[];
    for(const url of ['https://photon.komoot.io/**','https://api.heigit.org/pelias/v1/search**']) {
      await j.context.route(url,r=>r.fulfill({json:{features:[]}}));
    }
    await j.context.route('https://nominatim.openstreetmap.org/search**',r=>{
      const u=new URL(r.request().url()),p=providerRequest(u);seen.push(p);
      assert.equal(u.searchParams.get('dedupe'),'0');
      const legacy=new URL(u);legacy.searchParams.delete('dedupe');
      assert.deepEqual(p,providerRequest(legacy));
      const structured=p.provider==='nominatimStructured';
      return r.fulfill({json:[{lat:structured?'33.99527':'34.00293',lon:'-118.20866',
        addresstype:structured?'house':'street',address:{road:'Alcoa Avenue',town:'Vernon',state:'California',...(structured?{house_number:'5383'}:{})}}]});
    });
    await j.ready();await j.page.locator('#search').fill('5383 Alcoa Ave, Vernon, CA 90058');await j.click('search-btn');
    await j.page.locator('#search-results button').first().waitFor();
    assert.deepEqual(seen.map(p=>p.provider),['nominatim','nominatimStructured']);
    assert.equal(seen[0].key,'nominatim:5383 alcoa ave, vernon, ca 90058');
    assert.equal(seen[1].key,'nominatimStructured:5383 alcoa ave|vernon|ca');
    assert.match(await j.page.locator('#search-results .result span').first().textContent(),/5383.*Alcoa/);
    await j.context.close();pass('Nominatim dedupe=0 preserves both browser requests and acceptance fixture keys');
  }
  for(const geocodeFailure of [false,true]) {
    const j=await setup({mobile:true,jurupa:true,geocodeFailure});await j.ready();
    await j.page.locator('#search').fill('13052 Jurupa Ave');await j.click('search-btn');
    await j.page.locator('#search-results button').first().waitFor();
    const labels=await j.page.locator('#search-results .result span').allTextContents();
    assert.ok(labels.length>=3&&labels.length<=5);assert.match(labels[0],/13052.*Jurupa.*Fontana/);
    for(const source of ['pelias','nominatim','census'])for(const q of ['13052 Jurupa Ave','13052 Jurupa Ave, CA'])assert.ok(j.geocodeRequests.some(r=>r[0]===source&&r[1]===q));
    const requestCount=j.geocodeRequests.length;
    await j.click('search-btn');
    await j.page.waitForFunction(()=>!document.querySelector('#search-btn').disabled);
    if(!geocodeFailure)assert.equal(j.geocodeRequests.length,requestCount);
    else assert.ok(j.geocodeRequests.length>requestCount); // Census outage must allow a retry.
    assert.deepEqual(await j.page.evaluate(()=>Object.keys(window).filter(k=>k.startsWith('__censusCb_'))),[]);
    await j.page.locator('#search-results button').first().click();await waitForNavigation(j.page);
    const coords=await j.page.evaluate(()=>{let p;window.__truckMap.eachLayer(l=>{if(l.options?.draggable&&l.getElement()?.querySelector('.end'))p=l.getLatLng();});return [p.lat,p.lng];});
    assert.deepEqual(coords,[34.046953,-117.520188]);
    assert.deepEqual(j.body.coordinates.at(-1),coords.slice().reverse());
    assert.match(await j.page.locator('#destination').innerText(),/13052.*Jurupa.*Fontana/);
    await j.page.screenshot({path:`_codex_run/jurupa-correct-${geocodeFailure?'nominatim':'pelias'}.png`,mask:[j.page.locator('#ors-key')]});
    await j.context.close();
    pass(`bare Jurupa query pins Fontana building and full route card (${geocodeFailure?'Census outage fallback retries without cache':'Census JSONP succeeds and caches'})`);
  }
  const offlineSearch=await setup({allGeocodeFailure:true});await offlineSearch.ready();
  await offlineSearch.page.locator('#search').fill('13052 Jurupa Ave');await offlineSearch.click('search-btn');
  await offlineSearch.page.waitForFunction(()=>document.querySelector('#search-results').textContent.includes('搜索服务暂不可用'));
  await offlineSearch.context.close();pass('all geocoders offline reports service failure rather than no matches');
  const precise=await setup({mobile:true,peliasOnly:true,snapEnd:true,overlayFixture:true,gpsCoords:{latitude:33.98,longitude:-118.24},destinationPoint:[-118.24,34.18]});
  await precise.ready();await precise.search();
  const labels=await precise.page.locator('#search-results .result span').allTextContents();
  assert.ok(labels.length>=3&&labels.length<=5);
  for(const number of ['123','125','127'])assert.ok(labels.some(s=>s.includes(number+' Test Street')&&s.includes('Los Angeles, California')));
  assert.match(labels[0],/123 Test Street.*Los Angeles.*California/);
  await precise.page.screenshot({path:'_codex_run/geocode-correct-pin.png',mask:[precise.page.locator('#ors-key')]});
  await precise.page.locator('#search-results button').first().click();await waitForNavigation(precise.page);
  const endPoint=p=>p.evaluate(()=>{let result;window.__truckMap.eachLayer(l=>{if(l.options?.draggable&&l.getElement()?.querySelector('.end')){const p=l.getLatLng();result=[p.lat,p.lng];}});return result;});
  assert.deepEqual(await endPoint(precise.page),[34.18,-118.24]);
  assert.match(await precise.page.locator('#destination').innerText(),/123 Test Street.*Los Angeles.*California/);
  await precise.page.screenshot({path:'_codex_run/geocode-correct-pin.png',mask:[precise.page.locator('#ors-key')]});
  pass('Pelias housenumber beats Photon centroid, full candidate addresses and exact chosen pin');
  for(const zoom of [10,11,12,13,14,15,16,17,18,19]) {
    await precise.page.evaluate(zoom=>window.__truckMap.setView([34.03,-118.24],zoom,{animate:false}),zoom);
    const paths=await precise.page.evaluate(()=>{
      const map=window.__truckMap,pane=map.getPane('plannedRoutePane');let line;
      map.eachLayer(l=>{if(l.options?.color==='#2563eb')line=l;});
      return {count:pane.querySelectorAll('svg path').length,z:Number(pane.style.zIndex),svg:line?._renderer?._container?.tagName,parts:line?._parts?.flat().length,d:line?._path?.getAttribute('d'),end:line?.getLatLngs().at(-1)};
    });
    assert.equal(paths.count,2);assert.equal(paths.svg,'svg');assert.ok(paths.z>400&&paths.z<600);assert.ok(paths.parts>=2);assert.ok(paths.d?.includes('L'));
    assert.deepEqual([paths.end.lat,paths.end.lng],[34.18,-118.24]);
    if([13,16,18].includes(zoom))await precise.page.screenshot({path:`_codex_run/route-zoom${zoom}.png`,mask:[precise.page.locator('#ors-key')]});
  }
  pass('independent SVG route persists at zoom 10–19 on long segment middle, exact final chosen coordinate');
  await precise.page.evaluate(()=>window.__truckMap.setView([34.06,-118.24],14,{animate:false}));
  const tap={x:170,y:330};
  const tapped=await precise.page.evaluate(p=>{const l=window.__truckMap.containerPointToLatLng([p.x,p.y]);return [l.lat,l.lng];},tap);
  let previous=precise.calls;
  await precise.click('pick-destination');await precise.page.locator('#map').click({position:tap});await waitForNavigation(precise.page);
  assert.ok(precise.calls>previous);assert.deepEqual(await endPoint(precise.page),tapped);
  assert.match(await precise.page.locator('#destination').innerText(),/地图终点/);
  pass('visible destination pick sets exact tap and automatically reroutes');
  await precise.search();await precise.page.locator('#search-results button').nth(1).click();await waitForNavigation(precise.page);
  assert.deepEqual(await endPoint(precise.page),[34.063,-118.23]);
  pass('choosing another full-address candidate moves destination pin');
  await precise.page.evaluate(()=>window.__truckMap.setView([34.06,-118.24],14,{animate:false}));
  previous=precise.calls;
  const mapBox=await precise.page.locator('#map').boundingBox();
  const held=await precise.page.evaluate(()=>{const p=window.__truckMap.containerPointToLatLng([220,340]);return [p.lat,p.lng];});
  await precise.page.mouse.move(mapBox.x+220,mapBox.y+340);await precise.page.mouse.down();await precise.page.waitForTimeout(650);await precise.page.mouse.up();await waitForNavigation(precise.page);
  assert.ok(precise.calls>previous);assert.deepEqual(await endPoint(precise.page),held);
  pass('map long-press sets exact destination and automatically reroutes');
  await precise.page.evaluate(()=>window.__truckMap.setView([34.06,-118.24],14,{animate:false}));
  previous=precise.calls;
  const beforeGestures=await endPoint(precise.page);
  await precise.page.locator('#map').click({position:{x:150,y:310}});
  await precise.page.locator('#map').dispatchEvent('pointerdown',{pointerId:41,pointerType:'touch',isPrimary:true,button:0,clientX:160,clientY:320});
  await precise.page.locator('#map').dispatchEvent('pointermove',{pointerId:41,pointerType:'touch',isPrimary:true,clientX:185,clientY:320});
  await precise.page.waitForTimeout(650);
  await precise.page.locator('#map').dispatchEvent('pointerup',{pointerId:41,pointerType:'touch',isPrimary:true});
  assert.equal(precise.calls,previous);assert.deepEqual(await endPoint(precise.page),beforeGestures);
  pass('ordinary map tap and moved touch hold preserve destination and navigation');
  const touchPoint=await precise.page.evaluate(()=>{const p=window.__truckMap.mouseEventToLatLng({clientX:230,clientY:320});return [p.lat,p.lng];});
  await precise.page.locator('#map').dispatchEvent('pointerdown',{pointerId:42,pointerType:'touch',isPrimary:true,button:0,clientX:230,clientY:320});
  await precise.page.waitForTimeout(650);
  await precise.page.locator('#map').dispatchEvent('pointerup',{pointerId:42,pointerType:'touch',isPrimary:true});
  await waitForNavigation(precise.page);
  assert.ok(precise.calls>previous);assert.deepEqual(await endPoint(precise.page),touchPoint);
  pass('touch pointer hold chooses exact destination and automatically reroutes');
  await precise.context.close();
  const fallback=await setup({mobile:true,geocodeFailure:true});await fallback.ready();await fallback.search();
  assert.match(await fallback.page.locator('#search-results .result').first().innerText(),/123 Test Street/);await fallback.context.close();
  pass('Photon search remains usable when Pelias fails');
  const overlay=await setup({mobile:true,overlayFixture:true,holdRoute:true});
  await overlay.ready();
  const setView=async(lat,lng,zoom)=>{
    await overlay.page.evaluate(([lat,lng,zoom])=>window.__truckMap.setView([lat,lng],zoom,{animate:false}),[lat,lng,zoom]);
  };
  const restrictionLayers=()=>overlay.page.evaluate(()=>Object.values(window.__truckMap._layers)
    .filter(l=>['#dc2626','#d97706'].includes(l.options?.color))
    .map(l=>({color:l.options.color,weight:l.options.weight})));
  await setView(34.055,-118.24,11);
  assert.equal((await restrictionLayers()).length,0);
  assert.equal(await overlay.page.locator('.map-badge').count(),0);
  await overlay.page.screenshot({path:'_codex_run/overlay-zoom11-clean.png',mask:[overlay.page.locator('#ors-key')]});
  await setView(34.055,-118.24,14);
  assert.equal((await restrictionLayers()).length,0);
  await setView(34.055,-118.24,15);
  assert.ok((await restrictionLayers()).length>0);
  await setView(34.055,-118.24,16);
  assert.ok((await restrictionLayers()).some(l=>l.color==='#dc2626'));
  assert.ok((await restrictionLayers()).some(l=>l.color==='#d97706'));
  assert.ok((await restrictionLayers()).every(l=>l.weight<=3));
  await overlay.page.locator('.h-pill.clear').first().waitFor();
  await overlay.page.locator('.h-pill.blocked').first().waitFor();
  await overlay.page.locator('.driver-dot.cannot').waitFor();
  await overlay.page.screenshot({path:'_codex_run/overlay-zoom16-local.png',mask:[overlay.page.locator('#ors-key')]});
  await setView(34.2,-118.3,16);
  assert.equal((await restrictionLayers()).length,0);
  assert.equal(await overlay.page.locator('.map-badge').count(),0);
  await setView(34.055,-118.24,16);
  await overlay.menu();await overlay.page.locator('#layer-restrictions').uncheck();
  assert.equal((await restrictionLayers()).length,0);
  assert.equal(await overlay.page.locator('.h-pill,.ban-pill').count(),0);
  assert.equal(await overlay.page.locator('.driver-dot.cannot').count(),1);
  await overlay.page.locator('#layer-edits').uncheck();
  assert.equal(await overlay.page.locator('.map-badge').count(),0);
  await overlay.page.locator('#layer-edits').check();
  assert.equal(await overlay.page.locator('.driver-dot.cannot').count(),1);
  await overlay.page.locator('#layer-restrictions').check();await overlay.click('menu-close');
  await overlay.search();await overlay.page.locator('#search-results button').first().click();await overlay.click('route-btn');
  overlay.release();
  await overlay.page.waitForFunction(()=>!document.querySelector('#stop-nav').hidden &&
    document.querySelector('#route-btn').textContent==='规划卡车路线' &&
    /前方限高 15'0"，可通过/.test(document.querySelector('#route-heights').textContent));
  assert.equal(overlay.calls,1,'destination plus immediate plan tap makes one request');
  await overlay.page.evaluate(()=>window.__truckMap.fire('dragstart'));
  await setView(34.055,-118.24,16);
  await overlay.page.waitForFunction(()=>window.__truckMap.getZoom()===16 && document.querySelectorAll('.h-pill.clear').length===2);
  assert.match(await overlay.page.locator('#route-heights').innerText(),/前方限高 15'0"，可通过/);
  assert.equal((await restrictionLayers()).some(l=>l.color==='#dc2626'),false);
  assert.equal(await overlay.page.locator('.h-pill.blocked,.ban-pill,.driver-dot').count(),0);
  assert.equal(await overlay.page.locator('.h-pill.clear').count(),2); // only ahead node and way
  await overlay.page.screenshot({path:'_codex_run/overlay-route-15ft.png',mask:[overlay.page.locator('#ors-key')]});
  // GPS advances while the map is panned / follow paused: culling still updates.
  await overlay.page.evaluate(()=>window.__gpsCallback({coords:{...window.__gps,latitude:34.0555,longitude:-118.24}}));
  await overlay.page.waitForFunction(()=>document.querySelectorAll('.h-pill.clear').length===1);
  assert.equal(await overlay.page.locator('.h-pill.clear').count(),1);
  await overlay.click('stop-nav');
  await setView(34.055,-118.24,16);
  assert.ok((await restrictionLayers()).some(l=>l.color==='#dc2626'));
  await overlay.context.close();pass('overlay zoom 11/14 hidden, 15/16 thin local yellow/red, pan, toggle, route ahead and GPS progress');
  for (const savedProfile of [undefined, {height: '', heightUnit: 'ft'}]) {
    const t = await setup({mobile:true, savedProfile, clearanceFeet:15});
    await t.ready();
    assert.equal(await t.page.locator('#height').inputValue(), `13'6"`);
    assert.equal(await t.page.evaluate(()=>JSON.parse(localStorage.getItem('la-truck:profile')).height), `13'6"`);
    await t.page.reload();
    await t.page.waitForFunction(()=>document.querySelector('#data-status').textContent.includes('段'));
    assert.equal(await t.page.locator('#height').inputValue(), `13'6"`);
    await t.search();await t.page.locator('#search-results button').first().click();
    await t.click('route-btn');
    await t.page.waitForFunction(()=>!document.querySelector('#stop-nav').hidden &&
      document.querySelector('#route-btn').textContent==='规划卡车路线' &&
      /前方限高 15'0"，可通过/.test(document.querySelector('#route-heights').textContent));
    assert.ok(Math.abs(t.body.options.profile_params.restrictions.height - 4.1948)<1e-8);
    assert.equal(t.body.options.avoid_polygons, undefined);
    assert.match(await t.page.locator('#route-heights').innerText(), /前方限高 15'0"，可通过/);
    assert.equal(await t.page.locator('#route-heights .height-blocked').count(), 0);
    await t.page.evaluate(()=>{
      window.__truckMap.fire('dragstart');
      window.__truckMap.setView([34.055,-118.24],16,{animate:false});
    });
    await t.page.locator('.h-pill.clear').first().waitFor();
    assert.equal(await t.page.locator('.h-pill.blocked').count(), 0);
    assert.equal(await t.page.evaluate(()=>Object.values(window.__truckMap._layers).some(l=>l.options?.fillColor==='#d97706')),true);
    assert.equal(await t.page.evaluate(()=>Object.values(window.__truckMap._layers).some(l=>l.options?.color==='#d97706'&&Array.isArray(l._latlngs))),true);
    await t.tab('vehicle');
    await t.page.locator('#height').fill(`16'0"`);
    await t.page.locator('#vehicle-form button[type="submit"]').click();
    assert.equal(await t.page.locator('#stop-nav').isHidden(),true);
    assert.equal(await t.page.locator('#route-heights li').count(),0);
    await t.page.locator('.h-pill.blocked').first().waitFor();
    await t.page.locator('#height').fill('');
    await t.page.locator('#vehicle-form button[type="submit"]').click();
    assert.equal(await t.page.locator('#height').inputValue(), `13'6"`);
    assert.equal(await t.page.evaluate(()=>JSON.parse(localStorage.getItem('la-truck:profile')).height), `13'6"`);
    await t.context.close();pass('default/empty profile persists 13 feet 6 inches; 15 feet stays amber, route passes with reminders, custom and cleared heights refresh');
  }
  const low = await setup({clearanceFeet:12});
  await low.ready();await low.search();await low.page.locator('#search-results button').first().click();
  await low.click('route-btn');
  await low.page.waitForFunction(()=>document.querySelector('#route-btn').textContent==='规划卡车路线' &&
    document.querySelector('#stop-nav').hidden &&
    document.querySelector('#route-status-text').textContent.includes('已拒绝不安全路线') &&
    /低于本车高度.*勿通行该限高处/.test(document.querySelector('#route-heights').textContent));
  assert.match(await low.page.locator('#route-heights').innerText(), /低于本车高度.*勿通行该限高处/);
  assert.equal(await low.page.locator('#stop-nav').isHidden(),true);
  assert.ok(low.body.options.avoid_polygons);
  await low.context.close();pass('12 foot clearance blocks route and appears in route reminders');
  const iosInApp='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Grok/1.0';
  async function visibleControls(page, rect) {
    await page.waitForFunction(() => {
      const m=window.__truckMap, b=document.querySelector('#map').getBoundingClientRect();
      const follow=document.querySelector('#follow').getBoundingClientRect();
      const card=document.querySelector('.route-card').getBoundingClientRect();
      return Math.abs(m.getSize().y-b.height)<2&&follow.bottom<=card.top-5;
    });
    for(const sel of ['.search-dock','.map-top','#follow','.route-card','footer','.leaflet-control-zoom']) {
      const b=await page.locator(sel).boundingBox();
      assert.ok(b&&b.width>0&&b.height>0,`${sel} has visible size`);
      assert.ok(b.x>=rect.left-1&&b.y>=rect.top-1&&b.x+b.width<=rect.left+rect.width+1&&b.y+b.height<=rect.top+rect.height+1,`${sel} entirely within visible viewport`);
    }
    assert.equal(await page.evaluate(()=>document.scrollingElement.scrollTop),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.body.scrollWidth<=innerWidth),true);
    const dock=await page.locator('.search-dock').boundingBox(), status=await page.locator('.map-top').boundingBox();
    assert.ok(status.y>=dock.y+dock.height,'status below dock');
    assert.ok(await page.locator('#map').evaluate(e=>e.getBoundingClientRect().height>0));
    const follow=await page.locator('#follow').boundingBox(),card=await page.locator('.route-card').boundingBox();
    assert.ok(follow.y+follow.height<=card.y-5,'follow clears actual card');
  }
  for(const height of [664,844,580]) {
    const short=await setup({mobile:true,viewport:{width:390,height},userAgent:iosInApp,gpsMode:'missing'});
    await short.ready();
    const rect={left:0,top:0,width:390,height};
    await visibleControls(short.page,rect);
    assert.match(await short.page.locator('#gps-notice').innerText(),/无法使用 GPS.*Safari/);
    assert.equal(await short.page.locator('#inapp-hint').isVisible(),true);
    await short.page.screenshot({path:`_codex_run/inapp-390x${height}-home.png`,mask:[short.page.locator('#ors-key')]});
    await short.click('route-btn');
    assert.match(await short.page.locator('#route-status').innerText(),/请先.*搜索目的地/);
    assert.equal(await short.page.locator('#search').evaluate(e=>e===document.activeElement),true);
    await visibleControls(short.page,rect);
    await short.page.screenshot({path:`_codex_run/inapp-390x${height}-no-dest.png`,mask:[short.page.locator('#ors-key')]});
    await short.search();
    const result=short.page.locator('#search-results button').first();
    assert.equal(await result.isVisible(),true);
    assert.equal(await result.evaluate(el=>{
      const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }),true,'search result is actionable above the in-app hint');
    await result.click();
    assert.equal(await short.page.locator('#search-results button').count(),0);
    await short.click('inapp-close');assert.equal(await short.page.locator('#inapp-hint').isHidden(),true);
    await short.context.close();pass(`short in-app 390×${height}: visible controls, no scroll, actionable search, GPS notice and dismissible hint`);
  }
  const vv=await setup({mobile:true,visualRect:{offsetTop:80,offsetLeft:6,width:378,height:664},userAgent:iosInApp});
  await vv.ready();await visibleControls(vv.page,{left:0,top:0,width:390,height:844});
  const stability=await vv.page.evaluate(async()=>{
    const m=window.__truckMap, original=m.invalidateSize;
    let invalidations=0,styleWrites=0;
    m.invalidateSize=function(...args){invalidations++;return original.apply(this,args);};
    const shell=document.querySelector('main');
    const observer=new MutationObserver(records=>{styleWrites+=records.length;});
    observer.observe(shell,{attributes:true,subtree:true,attributeFilter:['style','data-compact']});
    // Ignore Leaflet tile/marker styles; only shell and application overlay mutations matter.
    observer.disconnect();
    for(const el of [shell,...document.querySelectorAll('.search-dock,.map-top,#inapp-hint,.route-card,.map-actions,footer')]) observer.observe(el,{attributes:true,attributeFilter:['style','data-compact']});
    const snapshot=()=>JSON.stringify(['main','.search-dock','.map-top','#follow','.route-card','footer'].map(s=>{
      const el=document.querySelector(s),r=el.getBoundingClientRect();return [r.x,r.y,r.width,r.height,el.getAttribute('style'),el.dataset.compact];
    }));
    const initial=snapshot();let stable=true;
    for(let i=0;i<120;i++) {
      window.__setVisualRect({offsetTop:80+(i%2)*0.5,offsetLeft:6+(i%2)*0.5,width:378+(i%2)*0.5,height:480+(i%2)*0.5});
      window.dispatchEvent(new Event('resize'));window.dispatchEvent(new Event('scroll'));
      document.querySelector('#search').dispatchEvent(new Event('focusin',{bubbles:true}));
      await new Promise(requestAnimationFrame);stable &&=snapshot()===initial;
    }
    for(let i=0;i<30;i++){await new Promise(requestAnimationFrame);stable &&=snapshot()===initial;}
    observer.disconnect();return {stable,styleWrites,invalidations};
  });
  assert.deepEqual(stability,{stable:true,styleWrites:0,invalidations:0});
  await vv.click('follow');await vv.page.waitForFunction(()=>Boolean(document.querySelector('.truck-icon')));
  await vv.page.evaluate(()=>window.__truckMap.fire('dragstart'));
  assert.match(await vv.page.locator('#follow').innerText(),/重新跟随/);
  await visibleControls(vv.page,{left:0,top:0,width:390,height:844});
  await vv.page.screenshot({path:'_codex_run/jitter-stable-390x844.png',mask:[vv.page.locator('#ors-key')]});
  await vv.context.close();pass('120 visualViewport jitter frames plus 30 idle frames: stable layout, zero style writes, zero invalidations; re-follow stays visible');
  const resized=await setup({mobile:true});await resized.ready();
  await resized.page.setViewportSize({width:390,height:580});
  await resized.page.waitForFunction(()=>document.querySelector('main').getBoundingClientRect().height===580);
  await visibleControls(resized.page,{left:0,top:0,width:390,height:580});
  await resized.context.close();pass('ordinary window resize from 390×844 to 390×580 keeps the map and controls inside');
  // iOS GPS can deliver no callbacks at all. Advance the real app timer deterministically.
  for(const mode of ['delayed','denied','missing']) {
    const g=await setup({mobile:true,gpsMode:mode==='denied'?'normal':mode,denied:mode==='denied'});
    await g.ready();
    if(mode==='delayed')await g.page.clock.install();
    await g.search();await g.page.locator('#search-results button').first().click();
    if(mode==='delayed') {
      assert.equal(await g.page.locator('#route-btn').innerText(),'正在规划…');
      assert.equal(await g.page.locator('#route-btn').isEnabled(),true);
      assert.equal(await g.page.locator('#route-status').evaluate(e=>e.classList.contains('route-loading')),true);
      assert.ok(Number(await g.page.locator('#route-status').evaluate(e=>getComputedStyle(e).fontSize.replace('px','')))>=15);
      await g.click('route-btn');
      assert.equal(await g.page.locator('#route-btn').innerText(),'正在规划…');
      assert.deepEqual(await g.page.evaluate(()=>window.__gpsOnceOptions),{enableHighAccuracy:true,maximumAge:0,timeout:15000});
      assert.equal(await g.page.evaluate(()=>window.__gpsCalls),1);
      assert.equal(await g.page.evaluate(()=>window.__gpsOnceCalls),2);
      await g.page.clock.fastForward(10100);
      assert.equal(await g.page.evaluate(()=>window.__clearWatchCalls),0);
    }
    await g.page.waitForFunction(()=>document.querySelector('#route-status').classList.contains('route-blocked'));
    assert.match(await g.page.locator('#route-status').innerText(),/定位未成功.*下方按钮/);
    assert.equal(await g.page.locator('#route-pick-start').isVisible(),true);
    assert.equal(await g.page.locator('#route-pick-start').evaluate(e=>!!e.closest('.route-card')),true);
    assert.equal(await g.page.locator('#route-btn').innerText(),'规划卡车路线');
    if(mode==='delayed') {
      // Late watch callback, including WebKit's missing accuracy/timestamp, still consumes pending plan.
      await g.page.evaluate(()=>window.__gpsCallback({coords:{latitude:34.05,longitude:-118.24,accuracy:null,heading:null}}));
      await waitForNavigation(g.page);
      assert.equal(await g.page.locator('#origin').inputValue(),'当前位置');
      assert.equal(await g.page.locator('#route-pick-start').isHidden(),true);
    } else {
      await g.click('route-pick-start');
      await g.page.evaluate(()=>window.__truckMap.fire('click',{latlng:{lat:34.05,lng:-118.24}}));
      await waitForNavigation(g.page);
      assert.match(await g.page.locator('#origin').inputValue(),/地图起点/);
    }
    await g.context.close();pass(`iOS GPS ${mode}: visible feedback, route-card fallback and automatic recovery`);
  }
  // A transient browser timeout also leaves the watch running for a late fix.
  const transient=await setup({mobile:true,gpsMode:'delayed'});await transient.ready();await transient.search();await transient.page.locator('#search-results button').first().click();
  await transient.page.evaluate(()=>window.__gpsFailure({code:3}));
  assert.equal(await transient.page.evaluate(()=>window.__clearWatchCalls),0);
  assert.match(await transient.page.locator('#route-status').innerText(),/定位未成功/);
  await transient.page.evaluate(()=>window.__gpsOnceCallback({coords:window.__gps}));
  await waitForNavigation(transient.page);
  await transient.context.close();pass('transient GPS timeout retains watch; one-shot fix auto-plans');

  const busy=await setup({mobile:true,holdRoute:true,initialAccuracy:null,gpsCoords:{latitude:33.98,longitude:-117.9},destinationPoint:[-117.66,34.04]});
  await busy.ready();await busy.search();await busy.page.locator('#search-results button').first().click();
  await busy.page.waitForFunction(()=>document.querySelector('#origin').value==='当前位置');
  assert.equal(await busy.page.locator('#route-btn').innerText(),'正在规划…');
  await busy.click('route-btn');
  assert.equal(await busy.page.locator('#route-btn').innerText(),'正在规划…');
  assert.equal(await busy.page.locator('#route-status').isVisible(),true);
  assert.match(await busy.page.locator('#route-status').innerText(),/正在规划/);
  busy.release();
  await waitForNavigation(busy.page);
  assert.equal(busy.calls,1,'identical in-flight taps are coalesced');
  await busy.click('route-btn');
  await waitForNavigation(busy.page);
  assert.equal(busy.calls,1,'a later identical plan reuses the route cache');
  const visibleRoute=await busy.page.evaluate(()=>{
    const map=window.__truckMap,rect=document.querySelector('#map').getBoundingClientRect();
    const top=Math.max(...['.search-dock','.map-top','#alert'].map(sel=>{const e=document.querySelector(sel);return e.getClientRects().length?e.getBoundingClientRect().bottom:0;}));
    const bottom=document.querySelector('.route-card').getBoundingClientRect().top;
    let points=[],weight=0;
    map.eachLayer(l=>{if(l.options?.color==='#2563eb'&&l.options.weight>=7&&l.getLatLngs){points=l.getLatLngs().map(p=>{const q=map.latLngToContainerPoint(p);return {x:q.x+rect.left,y:q.y+rect.top};});weight=l.options.weight;}});
    return {points,weight,top,bottom};
  });
  assert.ok(visibleRoute.weight>=7);
  assert.ok(visibleRoute.points.length>=3,'planned royal-blue route polyline present');
  for(const p of visibleRoute.points)assert.ok(p.x>=0&&p.x<=390&&p.y>visibleRoute.top&&p.y<visibleRoute.bottom,'entire route in unobscured map gap');
  for(const kind of ['start','end']) {
    const b=await busy.page.locator(`.endpoint-pin.${kind}`).boundingBox();
    assert.ok(b.y>=visibleRoute.top&&b.y+b.height<visibleRoute.bottom,`${kind} endpoint visible`);
  }
  await busy.page.screenshot({path:'_codex_run/ios-plan-390x844-route.png',mask:[busy.page.locator('#ors-key')]});
  await busy.context.close();pass('busy taps coalesce, later tap refreshes; Rowland Heights–Ontario route and pins visible at 390×844');

  const failed=await setup({mobile:true,routeFailure:true});await failed.ready();await failed.search();await failed.page.locator('#search-results button').first().click();
  await failed.page.waitForFunction(()=>document.querySelector('#route-status').classList.contains('route-blocked'));
  assert.match(await failed.page.locator('#route-status').innerText(),/路线服务|暂时|失败/);
  assert.equal(await failed.page.locator('#route-btn').innerText(),'规划卡车路线');
  await failed.context.close();pass('route service failure shows Chinese error and restores button');

  // Fresh profile and historical empty overrides both route with the built-in key.
  for (const savedOverride of [undefined, '', '   ']) {
    const built=await setup({mobile:true,savedOverride});await built.ready();
    assert.equal(await built.page.locator('#goto-ors-settings').isHidden(),true);
    assert.doesNotMatch(await built.page.locator('#route-status').innerText(),/暂未开通|填入.*密钥|API Key/);
    await built.tab('settings');
    assert.equal(await built.page.locator('#ors-key').inputValue(),'');
    assert.match(await built.page.locator('#ors-form').innerText(),/已有内置密钥.*可选替换/);
    await built.click('menu-close');await built.search();await built.page.locator('#search-results button').first().click();
    await waitForNavigation(built.page);
    assert.equal(built.calls,1);
    assert.deepEqual(built.authorizationKinds,['builtin']);
    if(savedOverride===undefined){
      await built.tab('settings');await built.page.locator('#ors-key').fill('test-key');await built.click('save-key');
      assert.equal(await built.page.evaluate(()=>JSON.parse(localStorage.getItem('la-truck:ors-key'))),'test-key');
      assert.equal(await built.page.locator('#ors-key').inputValue(),'');
      await built.click('menu-close');await built.click('route-btn');
      await waitForNavigation(built.page);
      assert.deepEqual(built.authorizationKinds,['builtin','override']);
      await built.tab('settings');
      await built.page.locator('#ors-key').fill('   ');await built.click('save-key');
      assert.equal(await built.page.evaluate(()=>JSON.parse(localStorage.getItem('la-truck:ors-key'))),'');
      assert.match(await built.page.locator('#key-feedback').innerText(),/已清除.*使用内置密钥/);
      await built.click('menu-close');await built.click('route-btn');
      await waitForNavigation(built.page);
      assert.equal(built.calls,3);
      assert.deepEqual(built.authorizationKinds,['builtin','override','builtin']);
    }
    await built.context.close();
  }pass('built-in key routes fresh/empty/whitespace profiles; optional override saves and clears without exposing key');

  const gps=await setup({mobile:true,initialAccuracy:500});await gps.ready();
  assert.equal(await gps.page.locator('#follow').isVisible(),true);
  await gps.click('follow');await gps.page.waitForFunction(()=>Boolean(window.__gpsCallback));
  await gps.page.waitForFunction(()=>!document.querySelector('#gps-accuracy-hint').hidden);
  assert.deepEqual(await gps.page.evaluate(()=>window.__gpsOptions),{enableHighAccuracy:true,maximumAge:0,timeout:15000});
  assert.match(await gps.page.locator('#gps-accuracy-hint').innerText(),/iPhone.*Safari.*精确位置/);
  const gpsState=()=>gps.page.evaluate(()=>{let point,radius,center;window.__truckMap.eachLayer(l=>{if(l.getElement?.()?.classList.contains('truck-icon')){const p=l.getLatLng();point=[p.lat,p.lng];}if(l.getRadius&&l.options.color==='#2563eb'){radius=l.getRadius();const p=l.getLatLng();center=[p.lat,p.lng];}});return {point,radius,center};});
  assert.equal((await gpsState()).radius,500);
  const time=Date.now()+1000;
  const emitFix=(accuracy,timestamp,latitude)=>gps.page.evaluate(f=>window.__gpsCallback({timestamp:f.timestamp,coords:{latitude:f.latitude,longitude:-118.24,accuracy:f.accuracy,heading:0}}),{accuracy,timestamp,latitude});
  await emitFix(10,time,34.051);
  assert.deepEqual(await gpsState(),{point:[34.051,-118.24],center:[34.051,-118.24],radius:10});
  assert.equal(await gps.page.locator('#gps-accuracy-hint').isHidden(),true);
  await emitFix(500,time+1000,34.06);assert.equal((await gpsState()).radius,10);
  await emitFix(5,time-1000,34.052);assert.equal((await gpsState()).radius,5);
  await emitFix(80,time+6000,34.053);
  assert.deepEqual(await gpsState(),{point:[34.053,-118.24],center:[34.053,-118.24],radius:80});
  await emitFix(500,time+22000,34.054);assert.equal(await gps.page.locator('#gps-accuracy-hint').isVisible(),true);
  await emitFix(100,time+23000,34.055);assert.equal(await gps.page.locator('#gps-accuracy-hint').isHidden(),true);
  await gps.page.waitForTimeout(400);
  await gps.page.evaluate(()=>{window.__truckMap.fire('dragstart');window.__truckMap.setView([34.1,-118.3],15,{animate:false});});
  assert.match(await gps.page.locator('#follow').innerText(),/重新跟随/);
  await emitFix(10,time+24000,34.056);
  await gps.click('follow');
  await gps.page.waitForFunction(()=>window.__truckMap.getCenter().distanceTo([34.056,-118.24])<2);
  assert.equal(await gps.page.evaluate(()=>window.__gpsCalls),1);
  await gps.context.close();pass('fresh accurate GPS, best recent fix, aging, accuracy circle/hint, visible re-center');

  // iPhone: first search is sufficient to request GPS and plan (no separate prerequisite).
  const ui=await setup({mobile:true,builtinKey:''});const {page,click,tab,menu}=ui;await ui.ready();
  assert.equal(await page.locator('.search-dock input').count(),1);
  assert.equal(await page.locator('#search').isVisible(),true);
  assert.equal(await page.locator('#route-btn').innerText(),'规划卡车路线');
  assert.ok((await page.locator('#route-btn').boundingBox()).height>=50);
  assert.equal(await page.locator('#tools-menu').isHidden(),true);
  assert.equal(await page.evaluate(()=>window.__gpsCalls),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal(await page.locator('#map').evaluate(e=>e.clientHeight),844);
  assert.match(await page.locator('footer').innerText(),/仅供参考.*无实时路况.*路牌.*卡车导航/);
  await page.screenshot({path:'test-results/iphone-390x844-home.png',mask:[page.locator('#ors-key')]});pass('iPhone full-screen map, single search, big button, disclaimer, menu hidden');
  await page.waitForFunction(()=>document.querySelector('#data-status').textContent.includes('在线更新没成功'));
  assert.match(await page.locator('#data-status').innerText(),/限行数据用的是内置快照，在线更新没成功/);
  assert.ok((await page.evaluate(()=>window.__timeouts)).includes(30000));pass('Overpass browser timeout and snapshot failure banner');
  await ui.search();assert.match(await page.locator('#search-results .result').first().innerText(),/123/);
  await page.locator('#search-results button').first().click();
  await page.waitForFunction(()=>document.querySelector('#origin').value==='当前位置');
  assert.equal(await page.evaluate(()=>window.__gpsCalls),1);
  await page.waitForFunction(()=>document.querySelector('#route-status').textContent.includes('API Key'));
  const coords=await page.evaluate(()=>{let c;window.__truckMap.eachLayer(l=>{if(l.options?.draggable&&l.getElement()?.querySelector('.end')){const p=l.getLatLng();c=[p.lng,p.lat];}});return c;});
  assert.deepEqual(coords,point);assert.equal(ui.calls,0);
  await click('alert-close');
  await page.screenshot({path:'test-results/iphone-390x844-destination.png',mask:[page.locator('#ors-key')]});pass('precise geocode point, first-plan GPS, no-key makes no fake route');
  await menu();assert.equal(await page.locator('.legend').isVisible(),true);
  assert.equal(await page.locator('#layer-green').isChecked(),false);
  for(const id of ['layer-restrictions','layer-edits','demo','add-marker'])assert.equal(await page.locator('#'+id).isVisible(),true);
  await page.screenshot({path:'test-results/iphone-390x844-menu.png',mask:[page.locator('#ors-key')]});pass('secondary tools and legend in menu');
  await tab('vehicle');await page.locator('#weight').fill('80000');await page.locator('#height').fill('13.5');await page.locator('#length').fill('65');await page.locator('#vehicle-form button').click();assert.match(await page.locator('#vehicle-status').innerText(),/已保存/);
  await tab('settings');await page.locator('#ors-key').fill('test-key');await click('save-key');assert.match(await page.locator('#key-feedback').innerText(),/已保存/);assert.match(await page.locator('#key-install-hint').innerText(),/Safari.*添加到主屏幕/);await click('menu-close');
  await click('route-btn');await waitForNavigation(page);
  assert.deepEqual(ui.body.coordinates,[[-118.24,34.05],point]);assert.equal(ui.body.options.profile_params.restrictions.height,4.1948);assert.ok(ui.body.options.profile_params.restrictions.weight>36);
  await page.screenshot({path:'test-results/iphone-390x844-route.png',mask:[page.locator('#ors-key')]});pass('search-origin route, imperial profile converted for ORS, safe mocked route');
  // Dragging clears navigation while moving and automatically revalidates after release.
  for (const endpoint of ['end','start']) {
    if (endpoint==='start') {
      await click('route-btn');
      await waitForNavigation(page);
    }
    // Both icons must be fully clear of the dock/card, with real pointer hit testing.
    for (const kind of ['start','end']) {
      const marker=page.locator(`.endpoint-pin.${kind}`);
      const b=await marker.boundingBox();
      const dock=await page.locator('.search-dock').boundingBox();
      const card=await page.locator('.route-card').boundingBox();
      assert.ok(b.x>=0&&b.x+b.width<=390&&b.y>=dock.y+dock.height&&b.y+b.height<card.y,`${kind} pin clears dock and route card`);
      assert.equal(await marker.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),true,`${kind} pin receives pointer input`);
    }
    const pin=page.locator('.endpoint-icon').filter({has:page.locator(`.endpoint-pin.${endpoint}`)});
    const position=()=>pin.evaluate(el=>{let result;window.__truckMap.eachLayer(l=>{if(l.getElement?.()===el){const p=l.getLatLng();result=[p.lat,p.lng];}});return result;});
    const before=await position();const calls=ui.calls;
    const box=await pin.boundingBox();
    await page.mouse.move(box.x+18,box.y+20);await page.mouse.down();await page.mouse.move(box.x+48,box.y-13,{steps:8});
    await page.waitForFunction(()=>document.querySelector('#turns').children.length===0);
    assert.equal(await page.locator('#stop-nav').isHidden(),true);
    assert.match(await page.locator('#route-status').innerText(),/位置已改变.*自动重新校验/);
    await page.mouse.up();
    await waitForNavigation(page);
    assert.notDeepEqual(await position(),before);assert.ok(ui.calls>calls);
    pass(`draggable ${endpoint==='end'?'destination':'origin'} automatically reroutes after release`);
  }
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>document.querySelector('#data-status').textContent.includes('段'));await tab('vehicle');assert.equal(await page.locator('#weight').inputValue(),'80000');pass('profile persists as feet/lbs');
  await click('demo');assert.match(await page.locator('#location-status').innerText(),/演示位置/);assert.match(await page.locator('#alert').innerText(),/前方/);
  await click('add-marker');await page.locator('#map').click({position:{x:180,y:300}});await page.locator('#edit-notes').fill('Test driver marker <script>');await page.locator('#edit-form button.primary').click();await tab('edits');assert.match(await page.locator('#edit-list').innerText(),/Test driver marker/);
  await page.locator('#edit-list button').first().click();await page.locator('#edit-notes').fill('Updated driver marker');await page.locator('#edit-form button.primary').click();
  await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>document.querySelector('#data-status').textContent.includes('段'));await tab('edits');assert.match(await page.locator('#edit-list').innerText(),/Updated driver marker/);
  const download=page.waitForEvent('download');await click('export');const dl=await download;assert.match(dl.suggestedFilename(),/json/);
  await page.locator('#import').setInputFiles({name:'driver.json',mimeType:'application/json',buffer:Buffer.from('{"version":1,"edits":[]}')});pass('demo alerts, driver create/edit/persist/import/export');
  await tab('settings');await click('test-alert');assert.ok((await page.evaluate(()=>window.__spoken)).length>0);await click('menu-close');await click('follow');await page.waitForFunction(()=>document.querySelector('#location-status').textContent.includes('GPS 已更新'));await menu();await click('use-gps');await ui.search();await page.locator('#search-results button').first().click();await waitForNavigation(page);
  const moveGPS=c=>page.evaluate(c=>window.__gpsCallback?.({coords:{...c,accuracy:10,heading:0}}),c);
  await page.waitForTimeout(4700);await moveGPS({latitude:34.0534,longitude:-118.24});await page.waitForTimeout(4700);await moveGPS({latitude:34.0535,longitude:-118.24});assert.ok((await page.evaluate(()=>window.__spoken)).some(t=>t.includes('右转')));
  const before=ui.calls;for(const latitude of [34.08,34.081,34.082]){await moveGPS({latitude,longitude:-118.28});await page.waitForTimeout(300);}await page.waitForFunction(()=>document.querySelector('#route-btn').textContent==='规划卡车路线' && !document.querySelector('#route-status').classList.contains('route-loading'));assert.ok(ui.calls>before);pass('GPS follow, voice turns and off-course reroute');

  for(const standalone of [true,false]){
    const k=await setup({standalone,failStorage:true,savedOverride:'test-key'});await k.ready();await k.tab('settings');await k.page.locator('#ors-key').fill('test-key');await k.click('save-key');assert.match(await k.page.locator('#key-feedback').innerText(),/保存失败/);assert.doesNotMatch(await k.page.locator('#key-feedback').innerText(),/已保存/);
    await k.page.locator('#ors-key').fill('');await k.click('save-key');
    assert.match(await k.page.locator('#key-feedback').innerText(),/保存失败/);
    assert.doesNotMatch(await k.page.locator('#key-feedback').innerText(),/已清除|已保存/);
    assert.equal(await k.page.evaluate(()=>JSON.parse(localStorage.getItem('la-truck:ors-key'))),'test-key');
    await k.context.close();
  }pass('failed localStorage write never reports success');
  const standalone=await setup({standalone:true});await standalone.ready();await standalone.tab('settings');await standalone.page.locator('#ors-key').fill('test-key');await standalone.click('save-key');assert.equal(await standalone.page.locator('#key-install-hint').isHidden(),true);await standalone.context.close();pass('standalone key save omits Safari hint');
  const denied=await setup({denied:true});await denied.ready();await denied.search();await denied.page.locator('#search-results button').first().click();await denied.page.waitForFunction(()=>document.querySelector('#location-status').textContent.includes('拒绝'));assert.match(await denied.page.locator('#route-status').innerText(),/地图上点选.*手动/);await denied.menu();await denied.page.locator('#manual-start').fill('34.05, -118.24');await denied.click('set-manual-start');assert.equal(await denied.page.locator('#origin').inputValue(),'手动起点');await denied.context.close();pass('denied first-plan GPS provides manual start fallback');
  // Successful response with remark is used rather than discarded; old snapshot limits remain.
  const partial=await setup();const snapshot=JSON.parse((await import('node:fs')).readFileSync('data/osm-snapshot.json','utf8'));const element=snapshot.elements.find(e=>e.geometry?.length&&e.tags?.highway);
  await partial.context.unroute('**/api/interpreter');await partial.context.route('**/api/interpreter',r=>r.fulfill({json:{elements:[element],remark:'partial result test'}}));await partial.ready();await partial.page.waitForFunction(()=>document.querySelector('#data-status').textContent.includes('部分更新'));assert.match(await partial.page.locator('#data-status').innerText(),/部分更新/);await partial.context.close();pass('usable Overpass remark payload applied as partial update');
  const offline=await setup({serviceWorkers:'allow'});await offline.ready();await offline.page.evaluate(()=>navigator.serviceWorker.ready);await offline.page.reload({waitUntil:'domcontentloaded'});await offline.page.waitForFunction(()=>navigator.serviceWorker.controller);await offline.context.setOffline(true);await offline.page.reload({waitUntil:'domcontentloaded'});await offline.page.waitForFunction(()=>document.querySelector('#data-status').textContent.includes('段'));assert.equal(await offline.page.title(),'洛城卡车 · 限行参考');await offline.context.close();pass('offline PWA shell and bundled restriction fallback');
  assert.deepEqual(errors,[]);pass('no browser runtime errors');console.log(`Browser scenarios passed: ${checks}`);
} finally {await browser.close();}
