// Macht die App offline nutzbar. Eigene Dateien: erst Netz, sonst Speicher. Schrift und Texterkennung: erst Speicher.
const APP='fk-app-5',EXT='fk-ext-1';
const FILES=['./','index.html','lokal.js','manifest.webmanifest','icon-192.png','icon-512.png','icon-maske.png'];
const HOSTS=['cdn.jsdelivr.net','fonts.googleapis.com','fonts.gstatic.com'];
self.addEventListener('install',e=>e.waitUntil(caches.open(APP).then(c=>c.addAll(FILES.map(f=>new Request(f,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n.startsWith('fk-')&&n!==APP&&n!==EXT).map(n=>caches.delete(n)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const r=e.request,u=new URL(r.url);
  if(r.method!=='GET')return;
  if(u.origin===location.origin)e.respondWith(own(e,r));
  else if(HOSTS.includes(u.hostname))e.respondWith(ext(r));
});
async function own(e,r){
  const c=await caches.open(APP),net=fetch(r,{cache:'no-cache'}).then(async x=>{if(x.ok)await c.put(r,x.clone());return x});
  e.waitUntil(net.catch(()=>{}));
  const old=await c.match(r,{ignoreSearch:true})||(r.mode==='navigate'?await c.match('index.html'):null);
  if(!old)return net;
  // Bei langsamem Netz nicht warten
  return Promise.race([net.catch(()=>old),new Promise(ok=>setTimeout(()=>ok(old),2500))]);
}
async function ext(r){
  const c=await caches.open(EXT),old=await c.match(r);if(old)return old;
  const x=await fetch(r);if(x.ok||x.type==='opaque')await c.put(r,x.clone());return x;
}
