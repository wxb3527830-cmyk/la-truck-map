import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isIosInAppBrowser, pinVisibleViewport } from '../viewport.js';

test('iOS embedded UA hint covers WKWebView, common apps and Grok, excludes full browsers', () => {
  const base='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
  for(const suffix of ['', ' Grok/1.0',' MicroMessenger/8',' FBAN/FBIOS',' FBAV/1',' Instagram 1',' Line/1',' Twitter/1']) assert.equal(isIosInAppBrowser(base+suffix),true,suffix);
  for(const suffix of [' Version/18.0 Safari/604.1',' CriOS/130 Mobile',' FxiOS/1 Mobile',' EdgiOS/1 Mobile']) assert.equal(isIosInAppBrowser(base+suffix),false,suffix);
  assert.equal(isIosInAppBrowser('Mozilla/5.0 Android AppleWebKit Grok/1'),false);
});

test('repeated visual viewport events and subpixel container noise never oscillate or write layout', () => {
  const names=['window','document','requestAnimationFrame','cancelAnimationFrame','ResizeObserver'];
  const originals=Object.fromEntries(names.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  try {
    const win=new EventTarget(),v=new EventTarget(),doc=new EventTarget();
    Object.assign(v,{offsetTop:80,offsetLeft:6,width:378,height:664});
    win.visualViewport=v;
    let writes=0,reads=0,scrolls=0,calls=0,observerCallback,disconnected=false;
    win.scrollTo=()=>{scrolls++;};
    const props=new Map();
    const style={setProperty(k,value){writes++;props.set(k,value);}};
    const shell={style:new Proxy(style,{set(target,k,value){writes++;props.set(k,value);return true;}}),
      dataset:new Proxy({}, {set(target,k,value){writes++;target[k]=value;return true;}})};
    const layout=()=>({styles:[...props],dataset:{...shell.dataset}});
    const stable=layout();
    doc.querySelector=()=>shell;
    let size={width:390,height:844};
    const container={getBoundingClientRect(){reads++;return {...size,top:0,left:0};}};
    const frames=new Map();let id=0,observed=[];
    const flush=()=>{const queued=[...frames.values()];frames.clear();for(const fn of queued)fn();};
    Object.assign(globalThis,{window:win,document:doc,
      requestAnimationFrame:fn=>{frames.set(++id,fn);return id;},cancelAnimationFrame:i=>frames.delete(i),
      ResizeObserver:class {constructor(fn){observerCallback=fn;}observe(el){observed.push(el);}disconnect(){disconnected=true;}}
    });
    const stop=pinVisibleViewport({getContainer:()=>container,invalidateSize(options){assert.deepEqual(options,{pan:false,debounceMoveend:true});calls++;}});
    assert.deepEqual(observed,[container],'only the map size is observed');
    for(let i=0;i<240;i++) {
      Object.assign(v,{offsetTop:80+(i%2)*0.5,offsetLeft:(i%2)*0.5,height:480+(i%2)*0.5});
      for(const event of ['resize','scroll'])v.dispatchEvent(new Event(event));
      win.dispatchEvent(new Event('scroll'));doc.dispatchEvent(new Event('focusin'));
      size={width:390+(i%2)*0.5,height:844+(i%2)*0.5};
      observerCallback();win.dispatchEvent(new Event('resize'));
      assert.equal(frames.size,1,'one debounced read per burst');flush();
      assert.deepEqual(layout(),stable,'shell styles and compact state stay unchanged');
      assert.equal(writes,0);assert.equal(calls,0);
    }
    size={width:392,height:846};observerCallback();flush();assert.equal(calls,0,'exactly 2px ignored');
    size={width:393,height:844};
    for(let i=0;i<50;i++){observerCallback();win.dispatchEvent(new Event('resize'));}
    assert.equal(frames.size,1);flush();assert.equal(calls,1,'real width change invalidates once');
    size={width:393,height:830};observerCallback();flush();assert.equal(calls,2,'real height change invalidates once');
    // After a real resize the baseline moves: repeated near-identical frames stay idle.
    for(let i=0;i<240;i++) {
      size={width:393+(i%2)*0.5,height:830+(i%2)*0.5};
      observerCallback();v.dispatchEvent(new Event('scroll'));win.dispatchEvent(new Event('resize'));flush();
      assert.equal(writes,0);assert.equal(calls,2);
    }
    const before=reads;
    for(let i=0;i<60;i++){v.dispatchEvent(new Event('resize'));v.dispatchEvent(new Event('scroll'));flush();}
    assert.equal(reads,before,'visual viewport events do not even read layout');
    assert.equal(frames.size,0);assert.equal(scrolls,0);
    observerCallback();stop();flush();assert.equal(calls,2);assert.equal(disconnected,true);
    win.dispatchEvent(new Event('resize'));assert.equal(frames.size,0);
  } finally {
    for(const [key,descriptor] of Object.entries(originals)) {
      if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];
    }
  }
});

test('shell is fixed CSS only, with conservative search padding and one guarded resize owner', () => {
  const css=readFileSync(new URL('../style.css',import.meta.url),'utf8');
  const viewport=readFileSync(new URL('../viewport.js',import.meta.url),'utf8');
  const app=readFileSync(new URL('../app.js',import.meta.url),'utf8');
  assert.match(css,/html, body, main \{ position:fixed; inset:0; width:100%; height:100%; overflow:hidden;/);
  assert.match(css,/--search-top: calc\(max\(20px, env\(safe-area-inset-top\)\) \+ 12px\)/);
  assert.doesNotMatch(css,/--view-|--dock-bottom|--status-bottom|--card-bottom-space|data-compact/);
  assert.doesNotMatch(viewport,/style\.|dataset\.|scrollTo|visualViewport|focusin|translate/);
  assert.match(app,/L\.map\('map', \{[^}]*trackResize: false/);
  const sw=readFileSync(new URL('../sw.js',import.meta.url),'utf8');
  assert.match(sw,/CACHE='la-truck-v1-19'/);assert.match(sw,/'\.\/viewport\.js'/);
  assert.match(sw,/self\.skipWaiting\(\)/);assert.match(sw,/self\.clients\.claim\(\)/);
});
