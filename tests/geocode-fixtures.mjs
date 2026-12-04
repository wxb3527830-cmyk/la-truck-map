const f=(coordinates,properties)=>({geometry:{type:'Point',coordinates},properties});
export const jurupaPhoton=[
  f([-117.5220143,34.0025686],{name:'Jurupa Valley High School',housenumber:'10551',street:'Bellegrave Avenue',city:'Jurupa Valley',state:'California',osm_key:'amenity'}),
  f([-117.48,34.00],{name:"Jurupa’s Cafe",street:'Mission Boulevard',city:'Jurupa Valley',osm_key:'amenity'}),
  f([-117.49,34.05],{name:'Jurupa Avenue',street:'Jurupa Avenue',city:'Fontana',state:'California',osm_key:'highway'}),
  f([-117.46,34.09],{name:'Fontana',city:'Fontana',state:'California',type:'city'}),
];
export const jurupaPelias=[f([-117.521354,34.047769],{housenumber:'13052',street:'Jurupa Ave',locality:'Fontana',region:'CA',postalcode:'92337',layer:'address'})];
export const jurupaNominatim=[{lat:'34.046953',lon:'-117.520188',addresstype:'house',display_name:'13052 Jurupa Avenue, Fontana, CA 92337',address:{house_number:'13052',road:'Jurupa Avenue',city:'Fontana',state:'California',postcode:'92337'}}];
export const jurupaCensus={result:{addressMatches:[{matchedAddress:'13052 JURUPA AVE, FONTANA, CA, 92337',coordinates:{x:-117.520110,y:34.046930},addressComponents:{streetName:'JURUPA',suffixType:'AVE',city:'FONTANA',state:'CA',zip:'92337'}}]}};
