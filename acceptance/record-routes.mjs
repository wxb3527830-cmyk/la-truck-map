// Explicit operator-only recorder. Never run as part of tests or acceptance.
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, readJSON, ensure, delay } from './common.mjs';
import { ORS_DIRECTIONS_URL } from '../core.js';

async function main() {
  let key=process.env.ORS_KEY?.trim();
  if(!key) key=(await readFile(path.join(ROOT,'ors_key.txt'),'utf8')).trim();
  ensure(Boolean(key),'缺少 ORS_KEY 或 ors_key.txt');
  for(let i=1;i<=6;i++) {
    const name=`acceptance/fixtures/routes/L${i}.json`,fixture=await readJSON(name);
    const response=await fetch(ORS_DIRECTIONS_URL,{method:'POST',headers:{Authorization:key,'Content-Type':'application/json',Accept:'application/geo+json'},body:JSON.stringify(fixture.requestBody),signal:AbortSignal.timeout(90000)});
    ensure(response.ok,`L${i} 请求失败，未覆盖此样本`);
    const data=await response.json();
    ensure(data.features?.length && data.features.every(f=>f.geometry?.coordinates?.length>1 && f.properties?.extras?.waycategory && f.properties?.extras?.waytype),`L${i} 响应缺少几何或 extras，未覆盖此样本`);
    // Whitelist fields rather than persisting request headers or other runtime metadata.
    const output={lane:fixture.lane,label:fixture.label,originCase:fixture.originCase,destinationCase:fixture.destinationCase,requestBody:fixture.requestBody,response:data};
    const file=path.join(ROOT,name),temporary=`${file}.${process.pid}.tmp`;
    await writeFile(temporary,JSON.stringify(output,null,2)+'\n');await rename(temporary,file);
    console.log(`✅ 已重录 L${i}（仅请求体和响应正文）`);await delay(1100);
  }
}
main().catch(()=>{console.error('❌ 路线录制失败（未输出密钥或请求详情）');process.exitCode=1;});
