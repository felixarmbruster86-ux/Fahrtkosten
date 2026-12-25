// Speicher (IndexedDB), Sicherung und Texterkennung. Alles läuft auf dem Gerät.
const Lokal=(()=>{
  const STORES=['cats','cars','trips','costs','photos'],SHOWN=STORES.slice(0,4);
  const CAR1='auto1',car1=()=>({[CAR1]:{name:'Mein Auto',pos:0}}); // Auto für Daten aus der Zeit mit nur einem Auto
  // Kategorien der ersten Version, für ältere Daten und Sicherungen
  const OLD=[{id:'arbeit',name:'Arbeit'},{id:'fussball',name:'Fußball'},{id:'privat',name:'Privat'}];
  const catRows=l=>Object.fromEntries(l.map((c,pos)=>[c.id,{name:c.name,pos}]));
  let idb;const subs={};
  const done=tx=>new Promise((ok,no)=>{tx.oncomplete=()=>ok();tx.onabort=tx.onerror=()=>no(tx.error||new Error('Speicherfehler'))});
  const ask=r=>new Promise((ok,no)=>{r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error)});
  const newId=()=>[...crypto.getRandomValues(new Uint8Array(10))].map(b=>b.toString(16).padStart(2,'0')).join('');

  async function open(){
    const r=indexedDB.open('fahrtenkosten',3);
    r.onupgradeneeded=()=>STORES.forEach(s=>{if(!r.result.objectStoreNames.contains(s))r.result.createObjectStore(s)});
    idb=await ask(r);
    idb.onversionchange=()=>idb.close();
    navigator.storage?.persist?.().catch(()=>{});
  }
  async function all(store){
    const s=idb.transaction(store).objectStore(store),[k,v]=await Promise.all([ask(s.getAllKeys()),ask(s.getAll())]);
    return k.map((id,i)=>({id,data:v[i]}));
  }
  async function fire(col){const rows=await all(col);(subs[col]||[]).forEach(f=>f(rows))}
  async function write(store,fn){const tx=idb.transaction(store,'readwrite'),d=done(tx);fn(tx.objectStore(store));await d}

  const doc=p=>{
    const[col,id]=p.split('/');
    return{id,
      async set(data){await write(col,s=>s.put(data,id));await fire(col)},
      async update(part){
        const tx=idb.transaction(col,'readwrite'),d=done(tx),s=tx.objectStore(col),r=s.get(id);let found;
        r.onsuccess=()=>{found=!!r.result;if(found)s.put({...r.result,...part},id)};
        await d;if(!found)throw new Error('Eintrag fehlt');await fire(col)},
      async delete(){await write(col,s=>s.delete(id));await fire(col)}};
  };
  const db={doc,collection:col=>({
    async add(data){const r=doc(col+'/'+newId());await r.set(data);return r},
    listen(f){(subs[col]??=[]).push(f);return fire(col)}
  })};
  const assets={
    async upload(blob){const id=newId();await write('photos',s=>s.put(blob,id));return{id}},
    get:id=>ask(idb.transaction('photos').objectStore('photos').get(id)),
    delete:id=>write('photos',s=>s.delete(id)),
    async purge(used){const k=await ask(idb.transaction('photos').objectStore('photos').getAllKeys());for(const id of k)if(!used.has(id))await assets.delete(id)}
  };

  // Speichert die Kategorien und ordnet Einträge gelöschter Kategorien in einem Schritt um
  async function saveCats(list,moved){
    const tx=idb.transaction(['cats','trips','costs'],'readwrite'),d=done(tx),s=tx.objectStore('cats');
    s.clear();for(const[id,v]of Object.entries(catRows(list)))s.put(v,id);
    if(Object.keys(moved).length)for(const n of['trips','costs'])tx.objectStore(n).openCursor().onsuccess=e=>{
      const c=e.target.result;if(!c)return;if(Object.hasOwn(moved,c.value.cat))c.update({...c.value,cat:moved[c.value.cat]});c.continue()};
    await d;for(const n of['cats','trips','costs'])await fire(n);
  }

  // Sorgt für mindestens ein Auto und ordnet Einträge ohne gültiges Auto dem ersten zu
  async function fixCars(){
    const cars=(await all('cars')).sort((a,b)=>a.data.pos-b.data.pos),ok=new Set(cars.map(c=>c.id)),first=cars[0]?.id||CAR1;let hit=!cars.length;
    const tx=idb.transaction(['cars','trips','costs'],'readwrite'),d=done(tx);
    if(!cars.length){tx.objectStore('cars').put(car1()[CAR1],CAR1);ok.add(CAR1)}
    for(const n of['trips','costs'])tx.objectStore(n).openCursor().onsuccess=e=>{
      const c=e.target.result;if(!c)return;if(!ok.has(c.value.car)){hit=true;c.update({...c.value,car:first})}c.continue()};
    await d;if(hit)for(const n of['cars','trips','costs'])await fire(n);
  }
  // Löscht ein Auto mit allen Fahrten und Kosten in einem Schritt. Die Fotos räumt der nächste Start weg.
  async function dropCar(id){
    const tx=idb.transaction(['cars','trips','costs'],'readwrite'),d=done(tx);tx.objectStore('cars').delete(id);
    for(const n of['trips','costs'])tx.objectStore(n).openCursor().onsuccess=e=>{const c=e.target.result;if(!c)return;if(c.value.car===id)c.delete();c.continue()};
    await d;for(const n of['cars','trips','costs'])await fire(n);
  }

  /* ---------- Dateien ---------- */
  function save(name,blob){
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
  }
  const toUrl=b=>new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>ok(r.result);r.onerror=()=>no(r.error);r.readAsDataURL(b)});
  async function backup(){
    const obj=rows=>JSON.stringify(Object.fromEntries(rows.map(r=>[r.id,r.data])));
    const trips=await all('trips'),costs=await all('costs'),used=new Set([...trips,...costs].map(r=>r.data.photo).filter(Boolean));
    const parts=['{"app":"fahrtenkosten","version":2,"created":"'+new Date().toISOString()+'","cats":',obj(await all('cats')),',"cars":',obj(await all('cars')),',"trips":',obj(trips),',"costs":',obj(costs),',"photos":{'];
    let first=true;
    for(const id of used){const b=await assets.get(id);if(!b)continue;parts.push((first?'':',')+JSON.stringify(id)+':'+JSON.stringify(await toUrl(b)));first=false}
    parts.push('}}');
    return new Blob(parts,{type:'application/json'});
  }
  const isObj=o=>o&&typeof o==='object'&&!Array.isArray(o);
  function readBackup(text){
    let d;try{d=JSON.parse(text)}catch{throw new Error('Das ist keine lesbare Sicherung.')}
    if(!isObj(d)||d.app!=='fahrtenkosten'||![1,2].includes(d.version)||!isObj(d.trips)||!isObj(d.costs))throw new Error('Das ist keine Sicherung dieser App.');
    if(![...Object.values(d.trips),...Object.values(d.costs)].every(isObj))throw new Error('Die Sicherung ist beschädigt.');
    const photos={};
    for(const[id,u]of Object.entries(d.photos||{})){
      const m=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(u);if(!m)continue;
      const s=atob(m[2]),a=new Uint8Array(s.length);for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);
      photos[id]=new Blob([a],{type:m[1]});
    }
    let cats=null;
    if(d.cats!==undefined){
      if(!isObj(d.cats)||!Object.entries(d.cats).every(([id,c])=>/^[\w-]{1,40}$/.test(id)&&isObj(c)&&typeof c.name==='string'&&c.name.trim()))throw new Error('Die Sicherung ist beschädigt.');
      const l=Object.entries(d.cats).sort((a,b)=>a[1].pos-b[1].pos).map(([id,c])=>({id,name:c.name.trim().slice(0,24)}));if(l.length)cats=catRows(l);
    }else if([...Object.values(d.trips),...Object.values(d.costs)].some(r=>r.cat))cats=catRows(OLD);
    let cars=car1();
    if(d.cars!==undefined){
      const good=([id,c])=>/^[\w-]{1,40}$/.test(id)&&isObj(c)&&typeof c.name==='string'&&c.name.trim()&&Number.isFinite(c.pos)&&(!c.sold||isObj(c.sold)&&/^\d{4}-\d\d-\d\d$/.test(c.sold.date)&&(c.sold.price===null||c.sold.price>=0));
      if(!isObj(d.cars)||!Object.entries(d.cars).every(good))throw new Error('Die Sicherung ist beschädigt.');
      if(Object.keys(d.cars).length)cars=d.cars;
    }
    return{cats,cars,trips:d.trips,costs:d.costs,photos,created:d.created};
  }
  // Ersetzt alles in einem Schritt: entweder vollständig oder gar nicht
  async function restore(b){
    const tx=idb.transaction(STORES,'readwrite'),d=done(tx);
    for(const n of STORES){if(!b[n])continue;const s=tx.objectStore(n);s.clear();for(const[id,v]of Object.entries(b[n]))s.put(v,id)}
    await d;for(const n of SHOWN)await fire(n);await fixCars();
  }

  /* ---------- Texterkennung ---------- */
  const OCR='https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  let eng=null,idle,chain=Promise.resolve();
  const script=src=>new Promise((ok,no)=>{const s=document.createElement('script');s.src=src;s.onload=ok;s.onerror=()=>{s.remove();no(new Error('Laden fehlgeschlagen'))};document.head.append(s)});
  const limit=(p,ms)=>{let t;return Promise.race([p,new Promise((_,no)=>t=setTimeout(()=>no(new Error('Zeit abgelaufen')),ms))]).finally(()=>clearTimeout(t))};
  function engine(){
    return eng??=limit((async()=>{if(!window.Tesseract)await script(OCR);return Tesseract.createWorker('deu',1)})(),90000).catch(e=>{eng=null;throw e});
  }
  const warm=()=>{chain=chain.then(engine).catch(()=>{})};
  const loaded=()=>!!window.Tesseract&&!!eng;
  async function kill(){const e=eng;eng=null;try{(await e)?.terminate()}catch{}}
  function read(job){
    const p=chain.then(async()=>{clearTimeout(idle);try{return await limit(job(await engine()),60000)}catch(e){await kill();throw e}finally{idle=setTimeout(kill,90000)}});
    chain=p.catch(()=>{});return p;
  }
  // Graustufen mit gestrecktem Kontrast; dunkler Grund wird umgekehrt, da die Erkennung dunkle Schrift auf Hell erwartet
  async function prep(file,max,flip=false,cut=null,blur=0){
    const url=URL.createObjectURL(file);
    try{
      const im=new Image();im.src=url;await im.decode();
      const W=im.naturalWidth,H=im.naturalHeight,c=document.createElement('canvas');
      // Ausschnitt um den angetippten Punkt, auf lesbare Größe gebracht
      let x=0,y=0,w=W,h=H;
      if(cut){w=W*cut.w;h=Math.min(H,w*.32);x=Math.min(W-w,Math.max(0,cut.x*W-w/2));y=Math.min(H-h,Math.max(0,cut.y*H-h/2))}
      const s=cut?max/w:Math.min(1,max/Math.max(W,H));
      c.width=Math.max(1,Math.round(w*s));c.height=Math.max(1,Math.round(h*s));
      const g=c.getContext('2d',{willReadFrequently:true});g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);if(blur)g.filter='blur('+blur+'px)';g.drawImage(im,x,y,w,h,0,0,c.width,c.height);g.filter='none';
      const d=g.getImageData(0,0,c.width,c.height),p=d.data,hist=new Uint32Array(256),n=p.length/4;let sum=0;
      for(let i=0;i<p.length;i+=4){const v=(p[i]*77+p[i+1]*150+p[i+2]*29)>>8;p[i]=v;hist[v]++;sum+=v}
      let lo,hi;const edge=q=>{let a=0;lo=0;hi=255;while(lo<254&&(a+=hist[lo])<n*q)lo++;a=0;while(hi>lo+1&&(a+=hist[hi])<n*q)hi--};
      edge(.01);if(hi-lo<80)edge(.0003); // fast nur Hintergrund: sonst würde Rauschen statt Schrift verstärkt
      const inv=(sum/n<115)!==flip;
      for(let i=0;i<p.length;i+=4){let v=Math.max(0,Math.min(255,(p[i]-lo)*255/(hi-lo)));if(inv)v=255-v;p[i]=p[i+1]=p[i+2]=v}
      g.putImageData(d,0,0);return c;
    }finally{URL.revokeObjectURL(url)}
  }
  // Wählt aus erkannten Ziffern den Stand, der zum letzten passt; ohne letzten Stand nur eine eindeutige 5- bis 6-stellige Zahl
  function pickOdo(texts,last){
    const words=texts.map(t=>t.split(/\s+/).map(w=>w.replace(/\D/g,'')).filter(Boolean));
    const exact=words.flat(),joined=words.flatMap(w=>w.slice(1).map((x,i)=>w[i]+x));
    if(last==null){for(const set of[exact,joined]){const c=[...new Set(set.filter(w=>/^[1-9]\d{4,5}$/.test(w)))];if(c.length)return c.length===1?+c[0]:null}return null}
    const L=String(last).length,part=[...exact,...joined].flatMap(w=>{const o=[];for(const n of[L,L+1])for(let i=0;i+n<=w.length;i++)o.push(w.slice(i,i+n));return o});
    for(const set of[exact,joined,part]){
      const n={};for(const w of set){const v=+w;if(w.length<=7&&v>last&&v<=last+1500)n[v]=(n[v]||0)+1}
      const r=Object.entries(n).sort((a,b)=>b[1]-a[1]||a[0]-b[0]);if(r.length)return+r[0][0];
    }
    return null;
  }
  // Zahlen, die der Stand sein könnten, häufigste zuerst
  function options(texts,last,join){
    const n={};
    for(const t of texts){
      const w=t.split(/\s+/).map(x=>x.replace(/\D/g,'')).filter(Boolean);
      for(const x of new Set(join?[...w,...w.slice(1).map((b,i)=>w[i]+b)]:w))if(/^[1-9]\d{3,6}$/.test(x)&&(last==null||+x>last&&+x<=last+30000))n[x]=(n[x]||0)+(x.length===5||x.length===6?2:1);
    }
    return Object.entries(n).sort((a,b)=>b[1]-a[1]||a[0]-b[0]).slice(0,5).map(e=>+e[0]);
  }
  const DIG='0123456789. ';
  // Liest nur um den angetippten Punkt (x, y als Anteil des Bildes); das Weichzeichnen verbindet Segmentziffern
  async function odoAt(file,last,x,y){
    const texts=[],seen={};
    for(const w of[.5,.3])for(const blur of[0,4])for(const flip of[false,true]){
      const c=await prep(file,1100,flip,{x,y,w},blur);
      const t=await read(async k=>{await k.setParameters({tessedit_pageseg_mode:'6',tessedit_char_whitelist:DIG});return(await k.recognize(c)).data.text});
      texts.push(t);const k=pickOdo([t],last);
      if(k!==null&&(last!=null||(seen[k]=(seen[k]||0)+1)>1))return{km:k,options:[]};
    }
    return{km:null,options:options(texts,last,true)};
  }
  async function odo(file,last){
    const texts=[];
    for(const[flip,psm]of[[false,'11'],[true,'11'],[false,'6']]){
      const c=await prep(file,1800,flip);
      texts.push(await read(async w=>{await w.setParameters({tessedit_pageseg_mode:psm,tessedit_char_whitelist:'0123456789. '});return(await w.recognize(c)).data.text}));
      if(last!=null){const k=pickOdo(texts,last);if(k!==null)return{km:k,options:[]}}
    }
    const km=pickOdo(texts,last);return{km,options:km===null?options(texts,last):[]};
  }
  const pad=n=>String(n).padStart(2,'0');
  const KIND=[['Kfz-Steuer',/kraftfahrzeugsteuer|kfz-?steuer|hauptzollamt/],['TÜV',/hauptuntersuchung|\btüv\b|\bdekra\b|abgasuntersuchung/],['Versicherung',/versicherung|haftpflicht|\bkasko\b/],['Leasing',/leasing/],['Kreditzinsen',/darlehen|sollzins|kreditzins/],['Tanken',/diesel|super\s?e?\s?\d|\be10\b|\be5\b|tankstelle|zapfs|\baral\b|\bshell\b|\besso\b|totalenergies|\bjet\b/],['Reifen',/reifen/],['Parken',/parkschein|parkhaus|parkgeb|parkticket|parkzeit/],['Werkstatt',/werkstatt|bremse|ölwechsel|inspektion|ersatzteil|arbeitslohn|autohaus|kfz-?service/]];
  function parseBill(text,today){
    const low=text.toLowerCase(),lines=low.split('\n').map(l=>l.trim()).filter(Boolean);
    const dates=[];const dr=/(?<!\d)(\d{1,2})\s?[.,\/-]\s?(\d{1,2})\s?[.,\/-]\s?(20\d\d|\d\d)(?!\d)/g;
    lines.forEach((l,i)=>{for(const m of l.matchAll(dr)){
      const y=+m[3]<100?2000+ +m[3]:+m[3],d=new Date(y,m[2]-1,+m[1]);
      if(d.getMonth()!==m[2]-1||d.getDate()!==+m[1]||y<+today.slice(0,4)-10||y>+today.slice(0,4)+3)continue;
      dates.push({v:y+'-'+pad(m[2])+'-'+pad(m[1]),i,at:m.index,key:/datum|date/.test(l)||/datum\W*$/.test(lines[i-1]||'')});
    }});
    const art=KIND.find(k=>k[1].test(low))?.[0]||'';
    // Zeitraum: zwei Daten in einer Zeile, das zweite später
    let von=null,bis=null;
    for(const a of dates){const b=dates.find(b=>b.i===a.i&&b.at>a.at&&b.v>a.v);if(b){von=a.v;bis=b.v;break}}
    const past=dates.filter(d=>d.v<=today&&d.v!==von&&d.v!==bis),datum=(past.find(d=>d.key)||past[0])?.v||null;
    const ar=/(?<![\d.,])(\d{1,3}(?:\.\d{3})+|\d{1,6})\s?[,.]\s?(\d{2})(?!\s?%|\d|[.,]\d)/g;
    let best=null;const amts=[];
    lines.forEach((l,i)=>{
      const prev=lines[i-1]||'',plain=l.replace(dr,' ');
      const score=t=>(/zu zahlen|zahlbetrag|gesamtbetrag|rechnungsbetrag|endbetrag|gesamtsumme|endsumme/.test(t)?5:/gesamt|summe|total|beitrag|brutto|betrag/.test(t)?3:0)-(/netto|mwst|mw-st|\bust\b|steuerbetrag|gegeben|r[üu]ckgeld|zur[üu]ck|zwischensumme|rabatt|\/\s?l\b|je liter/.test(t)?6:0);
      const own=score(l),s=own||(/\d[.,]\s?\d\d/.test(prev)?0:Math.min(2,score(prev)));
      for(const m of plain.matchAll(ar)){const v=+(m[1].replace(/\./g,'')+'.'+m[2]);if(v>0)amts.push({v,tax:/netto|mwst|mw-st|\bust\b|steuerbetrag/.test(l)});if(v>0&&(!best||s>best.s||(s===best.s&&v>best.v)))best={v,s}}
    });
    // Gegenprobe: Netto + Steuer oder Liter × Literpreis ergibt einen Betrag, der auch auf dem Beleg steht
    const near=(a,b,t)=>Math.abs(a-b)<=t,tax=amts.filter(a=>a.tax).map(a=>a.v),perL=[...low.matchAll(/(?<!\d)([12])[.,](\d{3})(?!\d)/g)].map(m=>+(m[1]+'.'+m[2]));
    const proven=v=>tax.some((a,i)=>tax.some((b,j)=>j>i&&a!==b&&near(a+b,v,.011)))||perL.some(p=>amts.some(a=>a.v>=3&&a.v<=150&&near(a.v*p,v,.03)));
    let betrag=best&&best.s>-3?best.v:null,sicher=betrag!==null&&(proven(betrag)||best.s>0&&amts.filter(a=>a.v===betrag).length>1);
    if(!sicher){
      // Eine bestätigte kleinere Zahl kann eine Teilsumme sein: nur übernehmen, wenn sie wie der verlesene Betrag endet (3562,45 / 62,45)
      const p=amts.filter(a=>!a.tax&&proven(a.v)).sort((a,b)=>b.v-a.v)[0];
      if(p&&(betrag===null||best.s<=0||betrag.toFixed(2).endsWith(p.v.toFixed(2)))){betrag=p.v;sicher=true}
    }
    if(!sicher&&art==='Tanken'&&betrag>250)betrag=null;
    const span=von&&bis?Math.round((new Date(bis)-new Date(von))/2629800000):0;
    const rec=['Versicherung','Kfz-Steuer','Leasing','Kreditzinsen'].includes(art);
    let monate=0;
    if(rec)monate=[1,3,6,12].includes(span)?span:/vierteljähr/.test(low)?3:/halbjähr/.test(low)?6:/monatlich/.test(low)||art==='Leasing'||art==='Kreditzinsen'?1:12;
    return{art,betrag,sicher,datum,monate,von:monate?von:null,bis:monate?bis:null};
  }
  async function bill(file,today){
    const c=await prep(file,2200);let best=null;
    // Quer fotografierte Belege: drehen, bis genug lesbarer Text herauskommt
    for(const turn of[0,270,90,180]){
      const t=await read(async w=>{await w.setParameters({tessedit_pageseg_mode:'4',tessedit_char_whitelist:''});return(await w.recognize(rotate(c,turn))).data.text});
      const n=(t.match(WORDS)||[]).length;
      if(!best||n>best.n)best={t,n};
      if(n>=3)break;
    }
    return parseBill(best.t,today);
  }
  const WORDS=/datum|betrag|summe|gesamt|rechnung|netto|brutto|mwst|steuer|versicherung|\beur\b|euro|€|tankstelle|diesel|super|liter|beleg|quittung|karte|zahlung|parken|\bder\b|\bdie\b|\bund\b|\bvon\b/gi;
  function rotate(c,a){
    if(!a)return c;
    const o=document.createElement('canvas'),q=a%180!==0;o.width=q?c.height:c.width;o.height=q?c.width:c.height;
    const g=o.getContext('2d');g.translate(o.width/2,o.height/2);g.rotate(a*Math.PI/180);g.drawImage(c,-c.width/2,-c.height/2);return o;
  }
  return{open,OLD,newId,saveCats,fixCars,dropCar,db,assets,save,backup,readBackup,restore,odo,odoAt,warm,loaded,bill,pickOdo,parseBill};
})();
