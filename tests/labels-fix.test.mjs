import test from 'node:test';
import assert from 'node:assert/strict';
import {formatWeightDual, parseLimit, label, restrictionValueText, routeCardSummary, placeRestrictionLabels} from '../core.js';

test('labels fix (a): floored dual weights in labels, popups and route reasons', () => {
  for (const [raw, expected] of [['8500 lbs','3.8 t / 8,500 lbs'],['8500.5 lbs','3.8 t / 8,500 lbs'],['10','10 t / 22,000 lbs'],['36','36 t / 79,300 lbs'],['5','5 t / 11,000 lbs'],['10 short ton','9 t / 20,000 lbs'],['3.96','3.9 t / 8,700 lbs'],['9.99','9.9 t / 22,000 lbs'],['10.99','10 t / 24,200 lbs'],['22046 lbs','9.9 t / 22,046 lbs']]) {
    const r={kind:'weight',raw,value:parseLimit(raw,'weight')};
    assert.equal(formatWeightDual(r.value,raw),expected);
    assert.equal(label(r),`限重 ${expected}`);
    assert.equal(restrictionValueText(r),`限重 ${expected}`);
    assert.match(label(r),/^限重 \d+(\.\d)? t \/ [\d,]+ lbs$/);
    assert.ok(routeCardSummary({properties:{summary:{distance:100,duration:20}}},{safe:false,blocking:[{restriction:r}]},0,false).includes(expected));
  }
});
const candidate=(id,text,x,y,distance=0)=>({featureId:id,text,x,y,distance,width:60,height:26,streetName:'Main Street'});
test('labels fix (b): one per way and same-street same-text labels separated by 160 px, nearest wins', () => {
  const a=candidate('way/1','限重 3.9 t / 8,500 lbs',200,200,0);
  const farther=candidate('way/2',a.text,200,300,100);
  const otherPart=candidate('way/1','限重 10 t / 22,000 lbs',200,450,250);
  const far=candidate('way/3',a.text,200,360,160);
  assert.deepEqual(placeRestrictionLabels([farther,otherPart,far,a],500,600).map(c=>c.featureId),['way/1','way/3']);
});
test('labels fix (c): reject UI intersections including a label edge, retain dense centre', () => {
  const excluded=[{left:0,top:0,right:390,bottom:110},{left:340,top:120,right:390,bottom:220},{left:10,top:500,right:380,bottom:844}];
  const items=[candidate('top','top',190,100),candidate('zoom','zoom',335,160),candidate('bottom','bottom',190,495),candidate('centre','限重 3.9 t / 8,500 lbs',195,300)];
  assert.deepEqual(placeRestrictionLabels(items,390,844,30,excluded).map(c=>c.featureId),['centre']);
});

test('acceptance 8 rejects old precision, nearby same-street duplicate text and UI intersection', async () => {
  const {checkLabelLayout}=await import('../acceptance/checks.mjs');
  const box=(x,y)=>({left:x-30,right:x+30,top:y-13,bottom:y+13});
  const valid={text:'限重 3.9 t / 8,500 lbs',featureId:'way/1',streetName:'Main Street',b:box(195,300)};
  const layout={m:{left:0,right:390,top:0,bottom:844},excluded:[{left:0,right:390,top:0,bottom:110,width:390,height:110}],labels:[valid]};
  assert.doesNotThrow(()=>checkLabelLayout(layout));
  assert.throws(()=>checkLabelLayout({...layout,excluded:[]}),/列表为空/);
  for (const dimension of ['width','height']) {
    assert.throws(()=>checkLabelLayout({...layout,excluded:[{...layout.excluded[0],[dimension]:0}]}),/宽高/);
  }
  assert.throws(()=>checkLabelLayout({...layout,labels:[]}),/中心缺少/);
  assert.doesNotThrow(()=>checkLabelLayout({...layout,labels:[]},0)); // z14 intentionally hides labels.

  assert.throws(()=>checkLabelLayout({...layout,labels:[{...valid,text:'限重 3.855535 t / 8,500 lbs'}]}),/文字格式/);
  assert.throws(()=>checkLabelLayout({...layout,labels:[valid,{...valid,featureId:'way/2',b:box(195,400)}]}),/160 px/);
  assert.throws(()=>checkLabelLayout({...layout,labels:[{...valid,b:box(195,100)}]}),/浮动 UI/);
});

test('labels fix round 2: distinct points, unnamed/different streets and height pills keep equal text', () => {
  const text = `限高 15'0"`;
  const pair = (a,b) => placeRestrictionLabels([a,b],500,600).map(c=>c.featureId);
  const a = candidate('way/1',text,200,200);
  const b = candidate('way/2',text,200,300,100);
  assert.deepEqual(pair(a,b),['way/1']);
  assert.deepEqual(pair({...a,streetName:''},{...b,streetName:''}),['way/1','way/2']);
  assert.deepEqual(pair(a,{...b,streetName:'Other Street'}),['way/1','way/2']);
  assert.deepEqual(pair({...a,streetRef:'US 1'},{...b,streetName:'Other Street',streetRef:'US 1'}),['way/1']);
  assert.deepEqual(pair({...a,featureId:'node/1'},{...b,featureId:'node/2'}),['node/1','node/2']);
  assert.deepEqual(pair({...a,featureId:'node/1'},b),['node/1','way/2']);
  assert.deepEqual(pair({...a,isHeightPill:true},{...b,isHeightPill:true}),['way/1','way/2']);
  assert.deepEqual(pair({...a,isHeightPill:true},b),['way/1','way/2']);
  assert.deepEqual(pair({...a,isHeightPill:true},{...b,isHeightPill:true,x:205,y:205}),['way/1']);
  assert.deepEqual(pair(a,{...b,featureId:a.featureId}),['way/1']);
  const points = Array.from({length:40},(_,i)=>({...candidate(`node/${i}`,text,100+(i%5)*100,100+Math.floor(i/5)*50),isHeightPill:true}));
  assert.equal(placeRestrictionLabels(points,700,700).length,30);
});

test('acceptance 8 allows separate hazards but rejects same-feature and shared-ref duplicates', async () => {
  const {checkLabelLayout}=await import('../acceptance/checks.mjs');
  const a={text:`限高 15'0"`,featureId:'way/1',streetName:'Main Street',b:{left:100,right:160,top:200,bottom:226}};
  const b={...a,featureId:'way/2',b:{left:100,right:160,top:300,bottom:326}};
  const check=(x,y)=>checkLabelLayout({m:{left:0,right:500,top:0,bottom:600},excluded:[{left:0,right:500,top:0,bottom:100,width:500,height:100}],labels:[x,y]});
  assert.throws(()=>check(a,b),/160 px/);
  assert.doesNotThrow(()=>check(a,{...b,streetName:'Other Street'}));
  assert.doesNotThrow(()=>check({...a,streetName:''},{...b,streetName:''}));
  assert.throws(()=>check({...a,streetRef:'US 1'},{...b,streetName:'Other Street',streetRef:'US 1'}),/160 px/);
  assert.doesNotThrow(()=>check({...a,featureId:'node/1'},{...b,featureId:'node/2'}));
  assert.doesNotThrow(()=>check({...a,featureId:'node/1'},b));
  assert.doesNotThrow(()=>check({...a,isHeightPill:true},{...b,isHeightPill:true}));
  assert.throws(()=>check({...a,isHeightPill:true},{...b,isHeightPill:true,featureId:a.featureId}),/同一 OSM/);
  assert.throws(()=>check({...a,isHeightPill:true},{...b,isHeightPill:true,b:a.b}),/标签重叠/);
  assert.throws(()=>checkLabelLayout({labels:Array(31).fill(a)}),/30 张上限/);
});
