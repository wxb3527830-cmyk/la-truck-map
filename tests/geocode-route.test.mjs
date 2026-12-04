import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeGeocodeResults, routeDisplayCoords, plannedRouteStyles, ROUTE_PANE, ROUTE_PANE_Z_INDEX, ORS_GEOCODE_URL, geocodeQueries, nominatimFeatures, censusFeatures} from '../core.js';
const f=(coords,properties)=>({geometry:{type:'Point',coordinates:coords},properties});
for (const [city,coords] of [['City of Industry',[-117.96,34.02]],['Ontario',[-117.60,34.04]],['Rowland Heights',[-117.90,33.98]]]) {
  test(`${city}: exact warehouse house number beats street and city centroids`,()=>{
    const pelias=[f(coords,{name:'Warehouse',housenumber:'123',street:'Test Street',locality:city,region:'California',layer:'address'}),
      f([coords[0]+0.00005,coords[1]],{housenumber:'123',street:'Test Street',locality:city,region:'California',layer:'address'}),
      ...[125,127,129,131,133].map((n,i)=>f([coords[0]+0.005*(i+1),coords[1]],{housenumber:String(n),street:'Test Street',locality:city,region:'California',layer:'address'}))];
    const results=mergeGeocodeResults('123 Test St',[
      f([-118.2,34.02],{name:'Test Street',osm_key:'highway'}),f([-118,34],{name:city,type:'city'}),
      f([-118.1,34],{name:'Warehouse',osm_key:'amenity'})],pelias);
    assert.equal(results.length,5);assert.deepEqual(results[0].coords,coords.slice().reverse());
    assert.match(results[0].name,new RegExp(`123 Test Street, ${city}, California`));
    assert.equal(results.filter(c=>c.house==='123').length,1);
    for(const c of results)assert.match(c.name,/\d+ Test Street, .+, California/);
  });
}
test('route uses independent pane above restrictions and preserves exact destination only in drawing',()=>{
  assert.ok(ROUTE_PANE_Z_INDEX>400&&ROUTE_PANE_Z_INDEX<600);
  for(const style of [plannedRouteStyles().line,plannedRouteStyles().casing])assert.equal(style.pane,ROUTE_PANE);
  const coords=[[34,-118],[34.1,-118]];const end=[34.1,-118.001];
  assert.deepEqual(routeDisplayCoords(coords,end),[...coords,end]);assert.equal(coords.length,2);
  assert.equal(routeDisplayCoords(coords,[34.1,-118.000001]).length,2);
  assert.equal(new URL(ORS_GEOCODE_URL).hostname,'api.heigit.org');
});

import {jurupaPhoton,jurupaPelias,jurupaNominatim,jurupaCensus} from './geocode-fixtures.mjs';
import {censusJsonp} from '../core.js';
import {providerRequest,censusScript,parseCensusScript} from '../acceptance/common.mjs';

for (const [query, matchedAddress, coords] of [
  ['17501 E Gale Ave', '17501 E GALE AVE, CITY OF INDUSTRY, CA, 91748', [33.996886,-117.924364]],
  ['18000 E Gale Ave', '18000 E GALE AVE, CITY OF INDUSTRY, CA, 91748', [33.995106,-117.913034]],
  ['19140 E Colima Rd', '19140 COLIMA RD, ROWLAND HEIGHTS, CA, 91748', [33.987273,-117.886213]],
]) {
  test(`Census exact house wins over missing house numbers: ${query}`,()=>{
    const census=censusFeatures({result:{addressMatches:[{matchedAddress,coordinates:{x:coords[1],y:coords[0]}}]}});
    const street=query.includes('Gale')?'Gale Avenue':'Colima Road';
    for (const q of [query,`${query}, CA`]) {
      const results=mergeGeocodeResults(q,
        [f([-117.98,34.02],{name:'Wrong POI',street,osm_key:'amenity'})],
        [f([-117.96,34.01],{name:'City centroid',layer:'locality'})],[],census);
      assert.equal(results[0].source,'census');
      assert.equal(results[0].score,300);
      assert.deepEqual(results[0].coords,coords);
      assert.equal(results[0].house,query.split(' ')[0]);
    }
  });
}

const censusUrl='https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=18000+E+Gale+Ave&benchmark=Public_AR_Current';
test('Census fixture keys normalize address and JSONP wrappers round trip without executing code',()=>{
  const url=`${censusUrl}&format=jsonp&callback=__censusCb_1_test`;
  assert.deepEqual(providerRequest(url),{provider:'census',query:'18000 e gale ave',key:'census:18000 e gale ave'});
  const {body,contentType}=censusScript(url,jurupaCensus);
  assert.equal(contentType,'application/javascript');
  assert.deepEqual(parseCensusScript(url,body),jurupaCensus);
  assert.deepEqual(parseCensusScript(url,`  ${body};\n`),jurupaCensus);
  for(const invalid of [body.replace('__censusCb_1_test','wrongCallback'), '/**/__censusCb_1_test({})', `${body};evil()`]) {
    assert.throws(()=>parseCensusScript(url,invalid));
  }
});
function jsonpEnvironment() {
  const win={}, scripts=[];
  const doc={createElement(tag){
    assert.equal(tag,'script');
    return {remove(){this.removed=true;}};
  },head:{append(script){scripts.push(script);}}};
  return {win,doc,scripts};
}
test('Census JSONP uses unique one-shot callbacks, validates data and cleans scripts',async()=>{
  const {win,doc,scripts}=jsonpEnvironment();
  const a=censusJsonp(censusUrl,7000,doc,win), b=censusJsonp(censusUrl,7000,doc,win);
  const names=scripts.map(s=>new URL(s.src).searchParams.get('callback'));
  assert.notEqual(names[0],names[1]);
  for(const [i,s] of scripts.entries()) {
    const u=new URL(s.src);
    assert.equal(u.searchParams.get('format'),'jsonp');
    assert.equal(u.searchParams.get('address'),'18000 E Gale Ave');
    assert.match(names[i],/^__censusCb_\d+_[a-z0-9]+$/);
  }
  win[names[0]](jurupaCensus);
  assert.equal(await a,jurupaCensus);
  const invalid=assert.rejects(b,/missing addressMatches/);
  win[names[1]]({result:{addressMatches:{}}});
  await invalid;
  assert.deepEqual(Object.keys(win),[]);
  assert.ok(scripts.every(s=>s.removed));
});
test('Census JSONP errors and timeout reject and remove global callback and script',async()=>{
  for(const kind of ['error','timeout','append']) {
    const {win,doc,scripts}=jsonpEnvironment();
    if(kind==='append')doc.head.append=()=>{throw Error('append failed');};
    const p=censusJsonp(censusUrl,kind==='timeout'?5:7000,doc,win);
    const rejected=assert.rejects(p,/Census unavailable/);
    if(kind==='error')scripts[0].onerror();
    await rejected;
    assert.deepEqual(Object.keys(win),[]);
    assert.ok(scripts.every(s=>s.removed));
  }
});
test('Jurupa bare query ranks the Fontana house above live Photon wrong-house and POI results',()=>{
  for(const [pelias,nom,census] of [[jurupaPelias,[],[]],[[],nominatimFeatures(jurupaNominatim),[]],[[],[],censusFeatures(jurupaCensus)]]) {
    const results=mergeGeocodeResults('13052 Jurupa Ave',jurupaPhoton,pelias,nom,census);
    assert.match(results[0].name,/13052.*Jurupa.*Fontana/i);
    assert.ok(Math.abs(results[0].coords[0]-34.047)<0.001);
    assert.ok(Math.abs(results[0].coords[1]+117.521)<0.001);
    assert.equal(results[0].house,'13052');
  }
});
test('Jurupa street outranks wrong house and wrong-street POIs when exact providers fail',()=>{
  const results=mergeGeocodeResults('13052 Jurupa Ave',jurupaPhoton);
  assert.equal(results[0].street,'Jurupa Avenue');
  assert.equal(results[0].house,'');
});
test('only bare numbered streets gain a California query, and Pelias uses migrated path',()=>{
  assert.deepEqual(geocodeQueries('13052 Jurupa Ave'),['13052 Jurupa Ave','13052 Jurupa Ave, CA']);
  for(const q of ['13052 Jurupa Ave, Fontana, CA','13052 Jurupa Ave Fontana','Fontana','Jurupa Ave'])assert.deepEqual(geocodeQueries(q),[q]);
  assert.equal(ORS_GEOCODE_URL,'https://api.heigit.org/pelias/v1/search');
});

test('direction and street abbreviations still identify an exact numbered address',()=>{
  const results=mergeGeocodeResults('123 N Main St',[
    f([-118,34],{street:'N Main Street',osm_key:'highway'}),
    f([-118.01,34.01],{housenumber:'123',street:'North Main Street',city:'Ontario',state:'California'}),
  ]);
  assert.equal(results[0].house,'123');assert.match(results[0].name,/Ontario/);
});

for (const row of [
  {query:'1200 N Spring St, Los Angeles, CA',house:'1200',street:'North Spring Street',city:'Los Angeles',badCity:'Compton',good:[34.065723,-118.233991],bad:[33.9040265,-118.2188459],census:[34.065701,-118.234072],matched:'1200 N SPRING ST, LOS ANGELES, CA, 90012'},
  {query:'11250 Mulberry Ave, Fontana, CA',house:'11250',street:'Mulberry Avenue',city:'Fontana',badCity:'Fontana',good:[34.053041,-117.506915],bad:[34.0485089,-117.5067917],census:[34.052696,-117.506893],matched:'11250 MULBERRY AVE, FONTANA, CA, 92337'},
]) {
  test(`live tie regression: ${row.query}`,()=>{
    const nom = [row.good,row.bad].map((coords,i)=>({lat:String(coords[0]),lon:String(coords[1]),addresstype:'house',
      display_name:`${row.house} ${row.street}, ${i ? row.badCity : row.city}, California`,
      address:{house_number:row.house,road:row.street,city:i ? row.badCity : row.city}}));
    const census=censusFeatures({result:{addressMatches:[{matchedAddress:row.matched,
      coordinates:{x:row.census[1],y:row.census[0]},addressComponents:{city:row.city}}]}});
    // Also put the bad candidate first: city/consensus must win over provider order.
    for(const rows of [nom,[...nom].reverse()]) {
      const results=mergeGeocodeResults(row.query,[],[],nominatimFeatures(rows),census);
      assert.equal(results[0].score,300);
      assert.ok([row.good,row.census].some(coords=>JSON.stringify(coords)===JSON.stringify(results[0].coords)));
      assert.notDeepEqual(results[0].coords,row.bad);
    }
    assert.deepEqual(mergeGeocodeResults(row.query,[],[],nominatimFeatures(nom),census)[0].coords,row.good);
  });
}

test('bare Jurupa picks the Nominatim/Census consensus over the isolated Pelias point',()=>{
  for(const query of ['13052 Jurupa Ave','13052 Jurupa Ave, CA 92337','13052 Jurupa Ave, 92337','13052 Jurupa Ave, California']) {
    const results=mergeGeocodeResults(query,jurupaPhoton,jurupaPelias,nominatimFeatures(jurupaNominatim),censusFeatures(jurupaCensus));
    assert.equal(results[0].source,'nominatim');
    assert.deepEqual(results[0].coords,[34.046953,-117.520188]);
  }
});

test('tie breakers preserve primary scores, exclude same-source/wrong-house support, and retain provider rank',()=>{
  const point=(lon,properties={})=>f([lon,34],{housenumber:'123',street:'Test Street',city:'Ontario',...properties});
  const first=point(-118),second=point(-118.01),third=point(-118.02);
  // Same-source duplicates and a nearby different house cannot corroborate the second result.
  let results=mergeGeocodeResults('123 Test St',[],[first,second,second],[],[point(-118.01001,{housenumber:'124'})]);
  assert.deepEqual(results[0].coords,[34,-118]);
  // Earlier provider-internal rank precedes source concatenation order.
  results=mergeGeocodeResults('123 Test St',[],[first,second],[third]);
  assert.deepEqual(results.slice(0,3).map(c=>c.coords[1]),[-118,-118.02,-118.01]);
  // A city match and cross-provider support never promote a wrong house over an exact one.
  results=mergeGeocodeResults('123 Test St, Fontana, CA',[],[first],
    [point(-118.02,{housenumber:'124',city:'Fontana'})],[point(-118.02001,{housenumber:'124',city:'Fontana'})]);
  assert.equal(results[0].house,'123');
  // City matching also works when a provider supplies only its display label.
  for (const query of ['123 Test St, Los Angeles, CA','123 Test St, Los Angeles CA 90012','123 Test St, Los Angeles California 90012-1234']) {
    results=mergeGeocodeResults(query,[],[first],
      [point(-118.02,{city:'',display_name:'123 Test Street, Los Angeles, CA'})]);
    assert.equal(results[0].source,'nominatim');
  }
});
