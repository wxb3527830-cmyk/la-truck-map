"""Small real OSM API extracts used only when Overpass cannot be reached; never fabricated."""
import json,urllib.request,datetime,time
regions=[('Downtown LA',[-118.26,34.04,-118.23,34.06]),('Long Beach / port approaches',[-118.24,33.75,-118.21,33.77]),('Santa Ana / Orange County',[-117.87,33.745,-117.86,33.755]),('Van Nuys / San Fernando Valley',[-118.45,34.185,-118.44,34.195]),('Ontario / Inland Empire edge',[-117.66,34.05,-117.63,34.07])]
keys={'maxweight','maxweightrating','maxaxleload','maxheight','maxheight:physical','maxlength','hgv:conditional','motor_vehicle:conditional'}
merged={};sources=[]
for name,bbox in regions:
 try:
  if bbox:
   url='https://api.openstreetmap.org/api/0.6/map.json?bbox='+','.join(map(str,bbox))
   with urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'LA-Truck-Reference-v1/local-development'}),timeout=35) as r:d=json.load(r)
  else:
   url='https://api.openstreetmap.org/api/0.6/map.json?bbox=-118.26,34.04,-118.23,34.06';d=json.load(open('data/osm-api-probe.json'))
  nodes={e['id']:e for e in d['elements'] if e['type']=='node'};ways={e['id']:e for e in d['elements'] if e['type']=='way'};n=0
  for e in d['elements']:
   tags=e.get('tags',{})
   if not (keys&tags.keys() or tags.get('hgv') in ['no','private','destination','delivery'] or tags.get('goods')=='no'):continue
   if e['type']=='way':e['geometry']=[{'lat':nodes[i]['lat'],'lon':nodes[i]['lon']} for i in e.get('nodes',[]) if i in nodes]
   if e['type']=='relation':
    for m in e.get('members',[]):
     if m['type']=='way' and m['ref'] in ways:m['geometry']=[{'lat':nodes[i]['lat'],'lon':nodes[i]['lon']} for i in ways[m['ref']].get('nodes',[]) if i in nodes]
   merged[(e['type'],e['id'])]=e;n+=1
  sources.append({'region':name,'url':url,'elements':n});print(name,n,flush=True)
 except Exception as e:print(name,type(e).__name__,flush=True)
 if bbox:time.sleep(1)
if not merged:raise RuntimeError('No actual source data')
result={'version':0.6,'generator':'OSM API 0.6 fallback, normalized to Overpass geometry structure','elements':list(merged.values()),'snapshot':{'fetchedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'source':'https://api.openstreetmap.org/api/0.6/map','license':'ODbL 1.0 © OpenStreetMap contributors','coverage':'PARTIAL city sample extracts only; NOT complete Greater LA. Live Overpass uses full bbox.','sources':sources,'reason':'Overpass endpoint HTTP 406 / timeout during build; direct OSM extracts are genuine source data.'}}
with open('data/osm-snapshot.json','w') as f:json.dump(result,f,separators=(',',':'))
print('Saved real OSM fallback snapshot',len(merged))
