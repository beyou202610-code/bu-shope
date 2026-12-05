// BU Kids shop server. No dependencies: run with `node server.js`
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||3000;
const PASS=process.env.ADMIN_PASSWORD||'changeme';
const SECRET=process.env.SECRET||crypto.createHash('sha256').update('bu|'+PASS).digest('hex');
const D=path.join(__dirname,'data'),U=path.join(__dirname,'uploads'),P=path.join(__dirname,'public');
fs.mkdirSync(D,{recursive:true});fs.mkdirSync(U,{recursive:true});
// ---- Storage: Supabase (safe, survives restarts) when SUPABASE_URL + SUPABASE_KEY are set, else local files ----
const SBU=(process.env.SUPABASE_URL||'').replace(/\/+$/,''),SBK=process.env.SUPABASE_KEY||process.env.SUPABASE_SECRET_KEY||'',SB=!!(SBU&&SBK);
const cache={};let queue=Promise.resolve();
const fileRd=(f,d)=>{try{return JSON.parse(fs.readFileSync(path.join(D,f),'utf8'))}catch(e){return d}};
const fileWr=(f,v)=>{const t=path.join(D,f+'.tmp');fs.writeFileSync(t,JSON.stringify(v,null,1));fs.renameSync(t,path.join(D,f))};
function sbReq(method,pathq,body,extra){return new Promise((ok,no)=>{try{const u=new URL(SBU+pathq);
 const hd=Object.assign({apikey:SBK,'User-Agent':'bu-shop'},SBK.startsWith('sb_')?{}:{Authorization:'Bearer '+SBK},extra||{});
 let data=null;if(body!==undefined&&body!==null){data=Buffer.isBuffer(body)?body:Buffer.from(typeof body==='string'?body:JSON.stringify(body));hd['Content-Length']=data.length}
 const rq=(u.protocol==='http:'?require('http'):require('https')).request(u,{method,headers:hd},rs=>{const c=[];rs.on('data',x=>c.push(x));rs.on('end',()=>{const t=Buffer.concat(c).toString();rs.statusCode<300?ok(t):no(new Error('Supabase '+rs.statusCode+' '+t.slice(0,200)))})});
 rq.on('error',no);rq.setTimeout(10000,()=>rq.destroy(new Error('Supabase timeout')));if(data)rq.write(data);rq.end()}catch(e){no(e)}})}
let sbErr='';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function sbSet(key,snap){let e;for(let i=0;i<3;i++){try{return await sbReq('POST','/rest/v1/kv?on_conflict=key','['+JSON.stringify({key,value:JSON.parse(snap)})+']',{'Content-Type':'application/json',Prefer:'resolution=merge-duplicates,return=minimal'})}catch(x){e=x;await wait(800*(i+1))}}throw e}
async function sbGet(key){const t=await sbReq('GET','/rest/v1/kv?select=value&key=eq.'+encodeURIComponent(key));const r=JSON.parse(t);return r.length?r[0].value:undefined}
const rd=(f,d)=>SB?(cache[f]!==undefined?cache[f]:d):fileRd(f,d);
const wr=(f,v)=>{if(!SB)return fileWr(f,v);cache[f]=v;const snap=JSON.stringify(v);queue=queue.then(()=>sbSet(f.replace('.json',''),snap)).then(()=>{sbErr=''}).catch(e=>{sbErr=e.message;console.error('SUPABASE SAVE FAILED:',e.message)})};
const seedShop=()=>JSON.parse(fs.readFileSync(path.join(__dirname,'seed-shop.json'),'utf8'));
async function init(){
 if(!SB){if(!fs.existsSync(path.join(D,'shop.json')))fileWr('shop.json',seedShop());return}
 for(let i=0;;i++){try{
   for(const k of ['shop','orders']){const v=await sbGet(k);if(v!==undefined)cache[k+'.json']=v}
   try{await sbReq('POST','/storage/v1/bucket',{id:'uploads',name:'uploads',public:true},{'Content-Type':'application/json'})}catch(e){}
   break}catch(e){console.error('Supabase load failed:',e.message);if(i>=4){console.error('Cannot reach Supabase. Stopping, so that nothing is overwritten.');process.exit(1)}await wait(3000)}}
 if(cache['shop.json']===undefined)wr('shop.json',seedShop());
 if(cache['orders.json']===undefined)wr('orders.json',[]);
 try{await sbSet('health',JSON.stringify({ok:true,ts:Date.now()}));sbErr=''}catch(e){sbErr=e.message;console.error('SUPABASE WRITE TEST FAILED:',e.message)}
 await queue;setInterval(()=>sbGet('shop').catch(()=>{}),12*36e5).unref()}
const shop=()=>rd('shop.json',{wa:'',items:[]}),orders=()=>rd('orders.json',[]);
const sha=s=>crypto.createHash('sha256').update(String(s)).digest();
const sign=v=>crypto.createHmac('sha256',SECRET).update(v).digest('hex');
const mkToken=()=>{const e=String(Date.now()+7*864e5);return e+'.'+sign(e)};
const okToken=t=>{if(!t)return false;const[e,s]=t.split('.');return !!s&&+e>Date.now()&&s.length===64&&crypto.timingSafeEqual(Buffer.from(s),Buffer.from(sign(e)))};
const cookie=r=>((r.headers.cookie||'').match(/bu_admin=([^;]+)/)||[])[1];
const authed=r=>okToken(cookie(r));
const hits={};const limit=(k,max,ms)=>{const n=Date.now();hits[k]=(hits[k]||[]).filter(t=>n-t<ms);if(hits[k].length>=max)return false;hits[k].push(n);return true};
const ip=r=>(r.headers['x-forwarded-for']||r.socket.remoteAddress||'').split(',')[0].trim();
const sendNow=(res,code,body,type='application/json',h={})=>{res.writeHead(code,Object.assign({'Content-Type':type,'X-Content-Type-Options':'nosniff'},h));res.end(typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body))};
const body=(r,max=8e6)=>new Promise((ok,no)=>{let b='',n=0;r.on('data',c=>{n+=c.length;if(n>max){no(new Error('big'));r.destroy()}else b+=c});r.on('end',()=>{try{ok(b?JSON.parse(b):{})}catch(e){no(e)}});r.on('error',no)});
const send=(res,code,body,type,h)=>{queue.then(()=>sendNow(res,code,body,type,h))};
const clean=(s,n)=>String(s==null?'':s).replace(/[\u0000-\u001f]/g,' ').trim().slice(0,n);
const types={'.html':'text/html; charset=utf-8','.jpg':'image/jpeg','.png':'image/png','.webp':'image/webp'};
function page(res,file,sub){let h=fs.readFileSync(path.join(P,file),'utf8');if(sub){const s=shop();h=h.replace('%%DATA%%',()=>JSON.stringify(Object.assign({},s,{rz:PAY?KEY:'',up:s.upi||'',upn:s.upn||'',uq:s.uq||''})).replace(/</g,'\\u003c'))}send(res,200,h,types['.html'],{'Cache-Control':'no-store'})}
const SHEET=process.env.SHEET_URL||'',STOK=process.env.SHEET_TOKEN||'';
function rowOf(o){const pay=o.paid?'Paid':(o.payMethod==='upi'?(o.payRef?'UPI ref '+o.payRef+' (to verify)':'Awaiting UPI payment'):(o.rzp?'Not paid':'-'));
 return [o.id,new Date(o.ts).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}),o.name,o.phone,(o.addr||{line:o.address}).line,(o.addr||{}).city||'',(o.addr||{}).district||'',(o.addr||{}).state||'',(o.addr||{}).pincode||'',o.items.map(i=>i.n+', size '+i.z+' x'+i.q+(i.note?' ('+i.note+')':'')).join('\n'),o.total,pay,o.status]}
function pushSheet(o){if(!SHEET||!o)return Promise.resolve(false);
 return new Promise(ok=>{try{const u=new URL(SHEET),data=JSON.stringify({token:STOK,row:rowOf(o)});
  const lib=u.protocol==='http:'?require('http'):require('https');
  const rq=lib.request(u,{method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}},rs=>{rs.resume();rs.on('end',()=>ok(rs.statusCode<400))});
  rq.on('error',e=>{console.error('sheet:',e.message);ok(false)});rq.setTimeout(20000,()=>rq.destroy());rq.write(data);rq.end()}catch(e){console.error('sheet:',e.message);ok(false)}})}
const KEY=process.env.RAZORPAY_KEY_ID||'',SEC=process.env.RAZORPAY_KEY_SECRET||'',WH=process.env.RAZORPAY_WEBHOOK_SECRET||'',PAY=!!(KEY&&SEC);
const eq=(a,b)=>{a=Buffer.from(String(a));b=Buffer.from(String(b));return a.length===b.length&&crypto.timingSafeEqual(a,b)};
const hmac=(k,v)=>crypto.createHmac('sha256',k).update(v).digest('hex');
function prep(b){const s=shop();
 const name=clean(b.name,80),phone=clean(b.phone,20),address=clean(b.address,200),city=clean(b.city,60),district=clean(b.district,60),state=clean(b.state,40),pincode=clean(b.pincode,6);
 if(!name||!address||!city||!district||!state||!/^[1-9][0-9]{5}$/.test(pincode)||!/^[+0-9 ()-]{7,20}$/.test(phone))return{err:'Please check your name, phone and full address (city, district, state and a 6-digit pincode).'};
 if(!Array.isArray(b.items)||!b.items.length||b.items.length>30)return{err:'Your cart is empty.'};
 let total=0;const items=[];
 for(const it of b.items){const pr=s.items.find(x=>x.id===it.id);const q=Math.max(1,Math.min(20,parseInt(it.q)||1));
  if(!pr||pr.out)return{err:'An item in your cart is not available.'};
  const price=parseInt(String(pr.p).replace(/\D/g,''))||0;total+=price*q;items.push({id:pr.id,n:pr.n,z:clean(it.z,90),note:clean(it.note,300),q,price})}
 return{o:{id:crypto.randomBytes(6).toString('hex'),ts:Date.now(),name,phone,address:[address,city,district,state].join(', ')+' - '+pincode,addr:{line:address,city,district,state,pincode},items,total,status:'New'}}}
function rzpCreate(paise,receipt){return new Promise((ok,no)=>{const data=JSON.stringify({amount:paise,currency:'INR',receipt});
 const rq=require('https').request({hostname:'api.razorpay.com',path:'/v1/orders',method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data),Authorization:'Basic '+Buffer.from(KEY+':'+SEC).toString('base64')}},rs=>{let t='';rs.on('data',c=>t+=c);rs.on('end',()=>{try{const j=JSON.parse(t);rs.statusCode<300&&j.id?ok(j):no(new Error('Razorpay: '+((j.error&&j.error.description)||rs.statusCode)))}catch(e){no(e)}})});
 rq.on('error',no);rq.setTimeout(15000,()=>rq.destroy(new Error('Payment service timeout')));rq.write(data);rq.end()})}
function markPaid(rz,payId){const all=orders(),o=all.find(x=>x.rzp===rz);if(!o)return null;if(!o.paid){o.paid=true;o.payId=payId;o.status='New';wr('orders.json',all);pushSheet(o)}return o}
const raw=(r,max=1e6)=>new Promise((ok,no)=>{let b='',n=0;r.on('data',c=>{n+=c.length;if(n>max){no(new Error('big'));r.destroy()}else b+=c});r.on('end',()=>ok(b));r.on('error',no)});
const server=http.createServer(async(req,res)=>{
 try{
  const u=new URL(req.url,'http://x'),p=u.pathname,m=req.method;
  if(m==='GET'&&p==='/')return page(res,'index.html',true);
  if(m==='GET'&&p==='/admin')return page(res,'admin.html',false);
  if(m==='GET'&&p.startsWith('/uploads/')&&SB){const f=path.basename(p);if(!/^[A-Za-z0-9._-]+$/.test(f))return send(res,404,'Not found','text/plain');res.writeHead(302,{Location:SBU+'/storage/v1/object/public/uploads/'+f,'Cache-Control':'public, max-age=86400'});return res.end()}
  if(m==='GET'&&p.startsWith('/uploads/')){const f=path.basename(p);const fp=path.join(U,f);if(!fs.existsSync(fp))return send(res,404,'Not found','text/plain');return send(res,200,fs.readFileSync(fp),types[path.extname(f)]||'application/octet-stream',{'Cache-Control':'public, max-age=86400'})}
  if(m==='POST'&&p==='/api/order'){
   if(PAY)return send(res,400,{error:'Please pay online to place your order.'});
   if(!limit('o'+ip(req),20,36e5))return send(res,429,{error:'Too many orders, please try later.'});
   const r=prep(await body(req,2e5));if(r.err)return send(res,400,{error:r.err});
   if(shop().upi){r.o.status='Unpaid';r.o.paid=false;r.o.payMethod='upi'}
   const all=orders();all.unshift(r.o);wr('orders.json',all);pushSheet(r.o);return send(res,200,{ok:true,id:r.o.id,total:r.o.total});
  }
  if(m==='POST'&&p==='/api/order/ref'){
   if(!limit('r'+ip(req),30,36e5))return send(res,429,{error:'Too many attempts, please try later.'});
   const b=await body(req,1e4),ref=clean(b.ref,40),all=orders(),o=all.find(x=>x.id===String(b.id));
   if(!/^[A-Za-z0-9]{6,30}$/.test(ref))return send(res,400,{error:'Please enter the transaction ID from your payment app (letters and numbers only).'});
   if(!o||o.payMethod!=='upi'||o.paid)return send(res,400,{error:'This order cannot be updated.'});
   o.payRef=ref;if(o.status==='Unpaid')o.status='New';wr('orders.json',all);pushSheet(o);return send(res,200,{ok:true});
  }
  if(m==='POST'&&p==='/api/checkout'){
   if(!PAY)return send(res,400,{error:'Online payment is not set up.'});
   if(!limit('c'+ip(req),30,36e5))return send(res,429,{error:'Too many attempts, please try later.'});
   const r=prep(await body(req,2e5));if(r.err)return send(res,400,{error:r.err});
   let z;try{z=await rzpCreate(r.o.total*100,r.o.id)}catch(e){console.error(e.message);return send(res,502,{error:'Payment service is not available right now. Please try again.'})}
   r.o.status='Unpaid';r.o.paid=false;r.o.rzp=z.id;
   const all=orders();all.unshift(r.o);wr('orders.json',all);pushSheet(r.o);return send(res,200,{key:KEY,id:r.o.id,rzp:z.id,amount:z.amount});
  }
  if(m==='POST'&&p==='/api/pay/verify'){
   if(!PAY)return send(res,400,{error:'Online payment is not set up.'});
   const b=await body(req,1e4),o=orders().find(x=>x.id===String(b.id));
   if(!o||!o.rzp||!b.razorpay_payment_id||!eq(hmac(SEC,o.rzp+'|'+b.razorpay_payment_id),b.razorpay_signature))return send(res,400,{error:'Payment could not be verified. If money was deducted, please contact us.'});
   markPaid(o.rzp,String(b.razorpay_payment_id).slice(0,40));return send(res,200,{ok:true});
  }
  if(m==='POST'&&p==='/api/razorpay-webhook'){
   if(!WH)return send(res,404,'Not found','text/plain');
   const t=await raw(req);if(!eq(hmac(WH,t),req.headers['x-razorpay-signature']||''))return send(res,400,{error:'bad signature'});
   try{const j=JSON.parse(t),pe=j.payload&&j.payload.payment&&j.payload.payment.entity;
    if((j.event==='payment.captured'||j.event==='order.paid')&&pe){const o=orders().find(x=>x.rzp===pe.order_id);if(o&&pe.amount===o.total*100)markPaid(o.rzp,String(pe.id).slice(0,40))}}catch(e){}
   return send(res,200,{ok:true});
  }
  if(m==='POST'&&p==='/api/login'){
   if(!limit('l'+ip(req),10,9e5))return send(res,429,{error:'Too many attempts. Try again in 15 minutes.'});
   const b=await body(req,1e4);
   if(crypto.timingSafeEqual(sha(b.password),sha(PASS)))return send(res,200,{ok:true},'application/json',{'Set-Cookie':'bu_admin='+mkToken()+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800'+(process.env.COOKIE_SECURE?'; Secure':'')});
   return send(res,401,{error:'Wrong password.'});
  }
  if(m==='POST'&&p==='/api/logout')return send(res,200,{ok:true},'application/json',{'Set-Cookie':'bu_admin=; HttpOnly; Path=/; Max-Age=0'});
  if(p.startsWith('/api/')){
   if(!authed(req))return send(res,401,{error:'Please log in.'});
   if(m==='GET'&&p==='/api/status')return send(res,200,{storage:SB?'supabase':'files',error:sbErr});
   if(m==='GET'&&p==='/api/me')return send(res,200,{ok:true});
   if(m==='GET'&&p==='/api/orders')return send(res,200,orders());
   let r=p.match(/^\/api\/orders\/([a-f0-9]+)$/);
   if(r&&m==='DELETE'){wr('orders.json',orders().filter(o=>o.id!==r[1]));return send(res,200,{ok:true})}
   if(r&&m==='PATCH'){const b=await body(req,1e4),st=['New','Packed','Delivered','Cancelled','Unpaid'];if(b.status!==undefined&&!st.includes(b.status))return send(res,400,{error:'Bad status'});
    const all=orders(),o=all.find(x=>x.id===r[1]);if(o){if(b.status!==undefined)o.status=b.status;if(typeof b.paid==='boolean'){o.paid=b.paid;if(b.paid&&o.status==='Unpaid')o.status='New'}wr('orders.json',all);pushSheet(o)}return send(res,200,{ok:true})}
   if(m==='POST'&&p==='/api/sheet-sync'){
    if(!SHEET)return send(res,400,{error:'Google Sheet is not connected yet (SHEET_URL is not set).'});
    const all=orders().slice().reverse();let n=0;for(const o of all){if(await pushSheet(o))n++}
    return send(res,200,{sent:n,total:all.length});
   }
   if(m==='GET'&&p==='/api/shop')return send(res,200,shop());
   if(m==='PUT'&&p==='/api/shop'){const b=await body(req,5e6);
    if(!b||!Array.isArray(b.items)||b.items.length>300)return send(res,400,{error:'Bad data'});
    const items=b.items.map(i=>({id:clean(i.id,40).replace(/[^a-z0-9-]/gi,'')||'p'+crypto.randomBytes(3).toString('hex'),n:clean(i.n,80)||'New product',t:['tee','shorts','dress'].includes(i.t)?i.t:'tee',p:'₹'+(parseInt(String(i.p).replace(/\D/g,''))||0),z:(Array.isArray(i.z)?i.z:[]).filter(z=>['2-3','4-5','6-7','8'].includes(z)),d:clean(i.d,500),mi:(Array.isArray(i.mi)?i.mi:[]).map(x=>clean(x,60).replace(/[^a-zA-Z0-9._-]/g,'')).filter(Boolean).slice(0,3),out:!!i.out}));
    wr('shop.json',{wa:clean(b.wa,20).replace(/\D/g,''),upi:/^[\w.\-]{2,}@[A-Za-z]{2,}$/.test(clean(b.upi,60))?clean(b.upi,60):'',upn:clean(b.upn,40),uq:clean(b.uq,60).replace(/[^a-zA-Z0-9._-]/g,''),items});return send(res,200,{ok:true})}
   if(m==='POST'&&p==='/api/upload'){const b=await body(req,6e6);const mt=String(b.data||'').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if(!mt)return send(res,400,{error:'Only jpg, png or webp images.'});
    const ext=mt[1]==='jpeg'?'.jpg':'.'+mt[1],id=crypto.randomBytes(8).toString('hex')+ext;const buf=Buffer.from(mt[2],'base64');
    if(SB){try{await sbReq('POST','/storage/v1/object/uploads/'+id,buf,{'Content-Type':'image/'+mt[1],'x-upsert':'true'})}catch(e){console.error(e.message);return send(res,502,{error:'Could not store the photo.'})}}
    else fs.writeFileSync(path.join(U,id),buf);
    return send(res,200,{id})}
   return send(res,404,{error:'Not found'});
  }
  send(res,404,'Not found','text/plain');
 }catch(e){send(res,500,{error:'Server error'})}
});
init().then(()=>server.listen(PORT,()=>console.log('BU shop running on http://localhost:'+PORT+(PASS==='changeme'?'  (WARNING: set ADMIN_PASSWORD!)':'')+(PAY?'  Online payments: ON':'  Online payments: off')+(SHEET?'  Google Sheet: ON':'  Google Sheet: off')+(SB?'  Storage: Supabase':'  Storage: local files (NOT safe on free hosting)'))));
