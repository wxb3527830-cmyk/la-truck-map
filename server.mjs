import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const root=process.cwd(), port=Number(process.env.PORT || 5173);
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.ico':'image/png'};
const handler=(req,res)=>{
  let name;try{name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);}catch{res.writeHead(400).end('Bad URL');return;}
  if(name==='/favicon.ico')name='/icons/icon-192.png';
  const file=path.resolve(root,'.'+(name==='/'?'/index.html':name));
  const publicFiles=new Set(['/','/index.html','/style.css','/app.js','/viewport.js','/core.js','/storage.js','/config.js','/manifest.webmanifest','/sw.js','/data/osm-snapshot.json','/data/truck-ok-roads.json']);
  const publicAsset=/^\/(vendor|icons)\/[a-zA-Z0-9_./-]+$/.test(name)&&!name.includes('..');
  if(!file.startsWith(root+path.sep)||(!publicFiles.has(name)&&!publicAsset)||name.split('/').some(s=>s.startsWith('.'))||!['GET','HEAD'].includes(req.method)){res.writeHead(403).end();return;}
  fs.stat(file,(err,st)=>{
    if(err||!st.isFile()){res.writeHead(404).end('Not found');return;}
    res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin'});
    if(req.method==='HEAD')res.end();else fs.createReadStream(file).pipe(res);
  });
};
const tls=process.env.HTTPS==='1';
const server=tls?https.createServer({key:fs.readFileSync('certs/localhost-key.pem'),cert:fs.readFileSync('certs/localhost.pem')},handler):http.createServer(handler);
server.listen(port,'0.0.0.0',()=>{
 const protocol=tls?'https':'http'; console.log(`LA 卡车参考地图: ${protocol}://localhost:${port}`);
 for(const entries of Object.values(os.networkInterfaces()))for(const i of entries||[])if(i.family==='IPv4'&&!i.internal)console.log(`同 Wi-Fi 手机: ${protocol}://${i.address}:${port}`);
 console.log('LAN HTTP 可看地图；手机 GPS / 安装通常需要可信 HTTPS。Ctrl+C 停止本项目服务器。');
});
