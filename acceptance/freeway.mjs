import { mkdir, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fromOverpass, vehicleFromForm, validateRouteSafety, dedupeRouteAlternatives, routeRoadShares, routeLocalMiles, rankRouteAlternatives, routeCardSummary } from '../core.js';
import { ROOT, readJSON, ensure } from './common.mjs';

export async function freewayFixtureNames() {
  return (await readdir(path.join(ROOT,'acceptance/fixtures/routes'))).filter(n=>/^L[1-9]\d*\.json$/.test(n)).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
}
export async function freewayTable() {
  const restrictions=fromOverpass(await readJSON('data/osm-snapshot.json'));
  const vehicle=vehicleFromForm({height:`13'6"`,weight:'80000'});
  const table=[];
  for(const name of await freewayFixtureNames()) {
    const fixture=await readJSON(`acceptance/fixtures/routes/${name}`);
    // Validate every raw alternative as well as the deduplicated candidates.
    const evaluate=f=>({f,duration:f.properties.summary.duration,shares:routeRoadShares(f),localMiles:routeLocalMiles(f),safety:validateRouteSafety(f.geometry.coordinates.map(p=>[p[1],p[0]]),(f.properties.segments || []).flatMap(s=>s.steps || []),vehicle,restrictions)});
    const raw=fixture.response.features.map(evaluate);
    const alternatives=dedupeRouteAlternatives(fixture.response.features).map(evaluate);
    const baseline=alternatives.filter(a=>a.safety.safe).sort((a,b)=>a.duration-b.duration)[0];
    const ranked=rankRouteAlternatives(alternatives), recommended=ranked.alternatives[ranked.recommendedIndex];
    const item={lane:fixture.lane,label:fixture.label,safe:raw.map(a=>a.safety.safe),baseline:baseline ? {highway:baseline.shares?.highway,duration:baseline.duration}:null,recommended:recommended ? {highway:recommended.shares?.highway,major:recommended.shares?.major,localMiles:recommended.localMiles,duration:recommended.duration,safe:recommended.safety.safe}:null};
    const describe=(a,index)=>({sourceRoute:String.fromCharCode(65+fixture.response.features.indexOf(a.f)),blocking:a.safety.blocking.length,safe:a.safety.safe,red:!a.safety.safe,text:routeCardSummary(a.f,a.safety,index,a.f===recommended?.f,a.duration>baseline?.duration)});
    item.safety={vehicle, recommendedIndex:ranked.recommendedIndex,raw:raw.map(describe),routes:ranked.alternatives.map(describe)};
    table.push(item);
  }
  return table;
}
export function assertFreewayTable(table) {
  ensure(table.length>=8,'固定线路不足 8 条');
  ensure(new Set(table.map(r=>r.lane)).size===table.length,'线路重复');
  for(const lane of ['L1','L2','L3','L4','L5','L6','L7','L8']) ensure(table.some(r=>r.lane===lane),`缺少必需线路 ${lane}`);
  for(const row of table) {
    const b=row.baseline,n=row.recommended;
    ensure(n?.safe,`${row.lane} 新推荐不安全或无安全路线`);
    ensure([b?.highway,b?.duration,n.highway,n.major,n.duration].every(Number.isFinite),`${row.lane} 存在缺失占比或 NaN`);
    ensure(n.highway>=b.highway-1e-12,`${row.lane} 高速占比降低`);
    ensure(n.localMiles && Object.values(n.localMiles).every(v=>Number.isFinite(v) && v>=0),`${row.lane} 本地里程无效`);
    ensure(n.localMiles.total<=4 || n.highway>=0.85,`${row.lane} 总本地超过 4 mi 且高速不足 85%`);
    if(['L7','L8'].includes(row.lane)) {
      ensure(n.localMiles.terminal<=3,`${row.lane} 末段本地超过 3 mi`);
      ensure(n.localMiles.initial<=1,`${row.lane} 首段本地超过 1 mi`);
      ensure(n.localMiles.total<=4,`${row.lane} 总本地超过 4 mi`);
      ensure(row.safety.routes[0]?.blocking===0,`${row.lane} 推荐存在阻断`);
    }
    ensure(n.duration<=Math.max(b.duration*1.1,b.duration+90),`${row.lane} 超过时间预算`);
  }
  const l3=table.find(r=>r.lane==='L3');
  ensure(l3?.safe[1]===false && l3?.safe[2]===false,`L3 B/C 实际安全判定与预期不符：${JSON.stringify(l3?.safe)}`);
  const l2=table.find(r=>r.lane==='L2');
  ensure(l2.recommended.highway-l2.baseline.highway>=0.20,'L2 高速提升不足 20 个百分点');
  const baselineAverage=table.reduce((sum,r)=>sum+r.baseline.highway,0)/table.length;
  const recommendedAverage=table.reduce((sum,r)=>sum+r.recommended.highway,0)/table.length;
  ensure(recommendedAverage>=0.80-1e-12,'新推荐平均高速不足 80%');
  ensure(recommendedAverage-baselineAverage>=0.05-1e-12,'平均高速提升不足 5 个百分点');
}
export const freewayTableText=table=>`基线均值 ${(table.reduce((sum,r)=>sum+r.baseline?.highway,0)/table.length*100).toFixed(6)}% → 新推荐均值 ${(table.reduce((sum,r)=>sum+r.recommended?.highway,0)/table.length*100).toFixed(6)}%（提升 ${(table.reduce((sum,r)=>sum+r.recommended?.highway-r.baseline?.highway,0)/table.length*100).toFixed(6)} 个百分点）；`+table.map(r=>`${r.lane}：${Math.round(r.baseline?.highway*100)}% / ${(r.baseline?.duration/60).toFixed(1)} 分钟 → ${Math.round(r.recommended?.highway*100)}% / ${(r.recommended?.duration/60).toFixed(1)} 分钟；总本地 / 首段 / 末段 ${r.recommended.localMiles.total.toFixed(3)} / ${r.recommended.localMiles.initial.toFixed(3)} / ${r.recommended.localMiles.terminal.toFixed(3)} mi`).join('；');
export async function saveFreewayTable(table) {
  const dir=path.join(ROOT,'test-results/acceptance');
  await mkdir(dir,{recursive:true});
  await writeFile(path.join(dir,'11-freeway-table.json'),JSON.stringify(table,null,2)+'\n');
}

// Kept separate from the highway aggregate gate so every safety assertion runs.
export function assertSafetyTable(table) {
  ensure(table.length>=8,'安全样本不足 8 条');
  for(const row of table) {
    const {vehicle,routes,raw,recommendedIndex}=row.safety;
    ensure(Math.abs(vehicle.height-4.1148)<0.001 && Math.abs(vehicle.weight-36.2873896)<0.001,`${row.lane} 车辆错误`);
    ensure(recommendedIndex===0 && routes[0]?.blocking===0 && routes[recommendedIndex]?.safe,`${row.lane} 默认/推荐路线有阻断`);
    let blocked=false;
    for(const r of routes) {
      if(r.blocking>0) blocked=true;
      else ensure(!blocked,`${row.lane} 危险路线排在安全路线前`);
    }
    for(const r of [...raw,...routes]) {
      ensure(r.safe===(r.blocking===0),`${row.lane} 安全状态与阻断数不符`);
      ensure(r.red===(r.blocking>0),`${row.lane} 标红错误`);
      if(r.blocking>0) ensure(r.text.includes('卡车不能走') && !r.text.includes('推荐路线'),`${row.lane} 危险卡片文字错误`);
      else ensure(!r.text.includes('卡车不能走'),`${row.lane} 安全卡片误标`);
    }
  }
}
export async function safetyCounterexample() {
  const restrictions=fromOverpass(await readJSON('data/osm-snapshot.json'));
  const vehicle=vehicleFromForm({height:`13'6"`,weight:'80000'});
  const l2=await readJSON('acceptance/fixtures/routes/L2.json');
  const l3=await readJSON('acceptance/fixtures/routes/L3.json');
  const unsafe=structuredClone(l3.response.features[1]);
  unsafe.properties.summary.duration=1;
  const end=unsafe.geometry.coordinates.length-1;
  unsafe.properties.extras={waycategory:{values:[[0,end,1]]},waytype:{values:[[0,end,1]]}};
  const alternatives=[unsafe,...l2.response.features].map((f,i)=>({id:i===0?'unsafe-100':'L2-'+i,f,duration:f.properties.summary.duration,shares:routeRoadShares(f),localMiles:routeLocalMiles(f),safety:validateRouteSafety(f.geometry.coordinates.map(p=>[p[1],p[0]]),(f.properties.segments||[]).flatMap(s=>s.steps||[]),vehicle,restrictions)}));
  const ranked=rankRouteAlternatives(alternatives);
  const bad=alternatives[0];
  ensure(bad.safety.blocking.length>0 && !bad.safety.safe && bad.shares.highway===1,'反例未构成高速100%的阻断路线');
  ensure(alternatives.slice(1).every(a=>a.duration>bad.duration),'反例不是最快路线');
  ensure(ranked.recommendedIndex===0 && ranked.alternatives[0].safety.safe && ranked.alternatives.at(-1)===bad,'高速优先覆盖安全硬规则');
  const text=routeCardSummary(bad.f,bad.safety,ranked.alternatives.length-1,true);
  ensure(text.includes('卡车不能走') && !text.includes('推荐路线'),'反例错误推荐或缺少危险文字');
  return {id:bad.id,highway:bad.shares.highway,duration:bad.duration,blocking:bad.safety.blocking.length,red:true,text,sortedIndex:ranked.alternatives.length-1,recommended:ranked.alternatives[0].id};
}
export async function saveSafetyTable(table,counterexample) {
  const dir=path.join(ROOT,'test-results/acceptance');
  await mkdir(dir,{recursive:true});
  await writeFile(path.join(dir,'11-safety-table.json'),JSON.stringify({lanes:table.map(r=>({lane:r.lane,label:r.label,...r.safety})),counterexample},null,2)+'\n');
}
