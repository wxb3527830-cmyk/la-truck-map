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
