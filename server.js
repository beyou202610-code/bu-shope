// BU Kids shop server. No dependencies: run with `node server.js`
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||3000;
const PASS=process.env.ADMIN_PASSWORD||'changeme';
const SECRET=process.env.SECRET||crypto.createHash('sha256').update('bu|'+PASS).digest('hex');
const D=path.join(__dirname,'data'),U=path.join(__dirname,'uploads'),P=path.join(__dirname,'public');
fs.mkdirSync(D,{recursive:true});fs.mkdirSync(U,{recursive:true});
const rd=(f,d)=>{try{return JSON.parse(fs.readFileSync(path.join(D,f),'utf8'))}catch(e){return d}};
const wr=(f,v)=>{const t=path.join(D,f+'.tmp');fs.writeFileSync(t,JSON.stringify(v,null,1));fs.renameSync(t,path.join(D,f))};
if(!fs.existsSync(path.join(D,'shop.json')))wr('shop.json',JSON.parse(fs.readFileSync(path.join(__dirname,'seed-shop.json'),'utf8')));
const shop=()=>rd('shop.json',{wa:'',items:[]}),orders=()=>rd('orders.json',[]);
const sha=s=>crypto.createHash('sha256').update(String(s)).digest();
const sign=v=>crypto.createHmac('sha256',SECRET).update(v).digest('hex');
const mkToken=()=>{const e=String(Date.now()+7*864e5);return e+'.'+sign(e)};
const okToken=t=>{if(!t)return false;const[e,s]=t.split('.');return !!s&&+e>Date.now()&&s.length===64&&crypto.timingSafeEqual(Buffer.from(s),Buffer.from(sign(e)))};
const cookie=r=>((r.headers.cookie||'').match(/bu_admin=([^;]+)/)||[])[1];
const authed=r=>okToken(cookie(r));
const hits={};const limit=(k,max,ms)=>{const n=Date.now();hits[k]=(hits[k]||[]).filter(t=>n-t<ms);if(hits[k].length>=max)return false;hits[k].push(n);return true};
const ip=r=>(r.headers['x-forwarded-for']||r.socket.remoteAddress||'').split(',')[0].trim();
const send=(res,code,body,type='application/json',h={})=>{res.writeHead(code,Object.assign({'Content-Type':type,'X-Content-Type-Options':'nosniff'},h));res.end(typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body))};
const body=(r,max=8e6)=>new Promise((ok,no)=>{let b='',n=0;r.on('data',c=>{n+=c.length;if(n>max){no(new Error('big'));r.destroy()}else b+=c});r.on('end',()=>{try{ok(b?JSON.parse(b):{})}catch(e){no(e)}});r.on('error',no)});
const clean=(s,n)=>String(s==null?'':s).replace(/[\u0000-\u001f]/g,' ').trim().slice(0,n);
const types={'.html':'text/html; charset=utf-8','.jpg':'image/jpeg','.png':'image/png','.webp':'image/webp'};
function page(res,file,sub){let h=fs.readFileSync(path.join(P,file),'utf8');if(sub){const s=shop();h=h.replace('%%DATA%%',()=>JSON.stringify(s).replace(/</g,'\\u003c'))}send(res,200,h,types['.html'],{'Cache-Control':'no-store'})}
http.createServer(async(req,res)=>{
 try{
  const u=new URL(req.url,'http://x'),p=u.pathname,m=req.method;
  if(m==='GET'&&p==='/')return page(res,'index.html',true);
  if(m==='GET'&&p==='/admin')return page(res,'admin.html',false);
  if(m==='GET'&&p.startsWith('/uploads/')){const f=path.basename(p);const fp=path.join(U,f);if(!fs.existsSync(fp))return send(res,404,'Not found','text/plain');return send(res,200,fs.readFileSync(fp),types[path.extname(f)]||'application/octet-stream',{'Cache-Control':'public, max-age=86400'})}
  if(m==='POST'&&p==='/api/order'){
   if(!limit('o'+ip(req),20,36e5))return send(res,429,{error:'Too many orders, please try later.'});
   const b=await body(req,2e5),s=shop();
   const name=clean(b.name,80),phone=clean(b.phone,20),address=clean(b.address,300);
   if(!name||!address||!/^[+0-9 ()-]{7,20}$/.test(phone))return send(res,400,{error:'Please check your name, phone and address.'});
   if(!Array.isArray(b.items)||!b.items.length||b.items.length>30)return send(res,400,{error:'Your cart is empty.'});
   let total=0;const items=[];
   for(const it of b.items){const pr=s.items.find(x=>x.id===it.id);const q=Math.max(1,Math.min(20,parseInt(it.q)||1));
    if(!pr||pr.out)return send(res,400,{error:'An item in your cart is not available.'});
    const price=parseInt(String(pr.p).replace(/\D/g,''))||0;total+=price*q;items.push({id:pr.id,n:pr.n,z:clean(it.z,90),q,price})}
   const o={id:crypto.randomBytes(6).toString('hex'),ts:Date.now(),name,phone,address,items,total,status:'New'};
   const all=orders();all.unshift(o);wr('orders.json',all);return send(res,200,{ok:true,id:o.id});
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
   if(m==='GET'&&p==='/api/me')return send(res,200,{ok:true});
   if(m==='GET'&&p==='/api/orders')return send(res,200,orders());
   let r=p.match(/^\/api\/orders\/([a-f0-9]+)$/);
   if(r&&m==='DELETE'){wr('orders.json',orders().filter(o=>o.id!==r[1]));return send(res,200,{ok:true})}
   if(r&&m==='PATCH'){const b=await body(req,1e4),st=['New','Packed','Delivered','Cancelled'];if(!st.includes(b.status))return send(res,400,{error:'Bad status'});
    const all=orders(),o=all.find(x=>x.id===r[1]);if(o){o.status=b.status;wr('orders.json',all)}return send(res,200,{ok:true})}
   if(m==='GET'&&p==='/api/shop')return send(res,200,shop());
   if(m==='PUT'&&p==='/api/shop'){const b=await body(req,5e6);
    if(!b||!Array.isArray(b.items)||b.items.length>300)return send(res,400,{error:'Bad data'});
    const items=b.items.map(i=>({id:clean(i.id,40).replace(/[^a-z0-9-]/gi,'')||'p'+crypto.randomBytes(3).toString('hex'),n:clean(i.n,80)||'New product',t:['tee','shorts','dress'].includes(i.t)?i.t:'tee',p:'₹'+(parseInt(String(i.p).replace(/\D/g,''))||0),z:(Array.isArray(i.z)?i.z:[]).filter(z=>['4-5','6-7','8'].includes(z)),d:clean(i.d,500),mi:(Array.isArray(i.mi)?i.mi:[]).map(x=>clean(x,60).replace(/[^a-zA-Z0-9._-]/g,'')).filter(Boolean).slice(0,3),out:!!i.out}));
    wr('shop.json',{wa:clean(b.wa,20).replace(/\D/g,''),items});return send(res,200,{ok:true})}
   if(m==='POST'&&p==='/api/upload'){const b=await body(req,6e6);const mt=String(b.data||'').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
    if(!mt)return send(res,400,{error:'Only jpg, png or webp images.'});
    const ext=mt[1]==='jpeg'?'.jpg':'.'+mt[1],id=crypto.randomBytes(8).toString('hex')+ext;fs.writeFileSync(path.join(U,id),Buffer.from(mt[2],'base64'));return send(res,200,{id})}
   return send(res,404,{error:'Not found'});
  }
  send(res,404,'Not found','text/plain');
 }catch(e){send(res,500,{error:'Server error'})}
}).listen(PORT,()=>console.log('BU shop running on http://localhost:'+PORT+(PASS==='changeme'?'  (WARNING: set ADMIN_PASSWORD!)':'')));
