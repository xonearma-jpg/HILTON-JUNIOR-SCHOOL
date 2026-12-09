const json = (data, status=200, headers={}) => new Response(JSON.stringify(data), {status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...headers}});
const id = () => crypto.randomUUID();
const enc = new TextEncoder();
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const hex = b => [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
async function digest(s){return hex(await crypto.subtle.digest('SHA-256',enc.encode(s)));}
async function passwordHash(password,salt=b64(crypto.getRandomValues(new Uint8Array(16)))) {
 const key=await crypto.subtle.importKey('raw',enc.encode(password),'PBKDF2',false,['deriveBits']);
 const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:enc.encode(salt),iterations:310000,hash:'SHA-256'},key,256);
 return salt+'.'+b64(bits);
}
async function passwordVerify(password,stored){const [salt]=stored.split('.');return (await passwordHash(password,salt))===stored;}
function cookie(req,name){return (req.headers.get('Cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1)||'';}
function secureCookie(value,maxAge){return 'hjs_session='+value+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+maxAge;}
async function auth(req,env){
 const token=cookie(req,'hjs_session'); if(!token)return null;
 const row=await env.DB.prepare('SELECT users.id,users.name,users.email,users.role,users.active,sessions.expires_at FROM sessions JOIN users ON users.id=sessions.user_id WHERE sessions.token_hash=?').bind(await digest(token)).first();
 if(!row||!row.active||row.expires_at<Math.floor(Date.now()/1000))return null;
 return row;
}
function can(user,roles){return !!user&&roles.includes(user.role);}
function sameOrigin(req){const origin=req.headers.get('Origin');return !origin||origin===new URL(req.url).origin;}
async function limit(env,key,max=8,window=3600){
 const now=Math.floor(Date.now()/1000),bucket=key+':'+Math.floor(now/window),old=await env.DB.prepare('SELECT hits FROM rate_limits WHERE bucket=?').bind(bucket).first();
 if(old&&old.hits>=max)return false;
 await env.DB.prepare('INSERT INTO rate_limits(bucket,hits,reset_at) VALUES(?,?,?) ON CONFLICT(bucket) DO UPDATE SET hits=hits+1').bind(bucket,1,(Math.floor(now/window)+1)*window).run();return true;
}
const roles={super_admin:['*'],headteacher:['dashboard','admissions','enquiries','content','settings'],admissions_officer:['dashboard','admissions','enquiries'],content_editor:['dashboard','content']};
async function body(req){try{return await req.json()}catch{return {}}}
async function settings(env){const r=await env.DB.prepare('SELECT key,value FROM site_settings').all();return Object.fromEntries((r.results||[]).map(x=>[x.key,x.value]));}
async function handle(req,env){
 const u=new URL(req.url),p=u.pathname,m=req.method;
 if(p==='/api/health')return json({ok:true,service:'Hilton Junior School API'});
 if(p==='/api/public/settings'&&m==='GET')return json(await settings(env));
 if(p==='/api/public/content'&&m==='GET'){const r=await env.DB.prepare('SELECT id,section,title,body,image_key,sort_order FROM content WHERE published=1 ORDER BY section,sort_order,updated_at DESC').all();return json(r.results||[]);}
 if(p==='/api/public/media'&&m==='GET'){const key=u.searchParams.get('key');if(!key||!/^uploads\/[a-f0-9-]+\.(jpg|png|webp|avif|pdf)$/.test(key))return json({error:'Invalid media key'},400);const obj=await env.MEDIA.get(key);if(!obj)return new Response('Not found',{status:404});return new Response(obj.body,{headers:{'content-type':obj.httpMetadata?.contentType||'application/octet-stream','cache-control':'public, max-age=86400'}});}
 if(p==='/api/admissions'&&m==='POST'){
  if(!sameOrigin(req))return json({error:'Invalid origin'},403);if((await settings(env)).admissions_open==='false')return json({error:'Online admissions enquiries are currently closed.'},403);const ip=req.headers.get('CF-Connecting-IP')||'unknown';if(!await limit(env,'adm:'+ip,5))return json({error:'Too many submissions. Please try again later.'},429);
  const d=await body(req);for(const k of ['applicant_name','class_applying','parent_name','phone'])if(!String(d[k]||'').trim())return json({error:'Please complete all required fields.'},400);
  if(String(d.applicant_name).length>120||String(d.parent_name).length>120||String(d.message||'').length>2000)return json({error:'Input is too long.'},400);
  await env.DB.prepare('INSERT INTO admissions(id,applicant_name,date_of_birth,class_applying,parent_name,phone,email,message) VALUES(?,?,?,?,?,?,?,?)').bind(id(),d.applicant_name,d.date_of_birth||'',d.class_applying,d.parent_name,d.phone,d.email||'',d.message||'').run();return json({ok:true,message:'Your application enquiry has been received. The school will contact you.'},201);
 }
 if(p==='/api/enquiries'&&m==='POST'){
  if(!sameOrigin(req))return json({error:'Invalid origin'},403);const ip=req.headers.get('CF-Connecting-IP')||'unknown';if(!await limit(env,'enq:'+ip,6))return json({error:'Too many submissions. Please try again later.'},429);
  const d=await body(req);for(const k of ['name','phone','subject','message'])if(!String(d[k]||'').trim())return json({error:'Please complete all required fields.'},400);
  if(String(d.message).length>3000)return json({error:'Message is too long.'},400);
  await env.DB.prepare('INSERT INTO enquiries(id,name,phone,email,subject,message) VALUES(?,?,?,?,?,?)').bind(id(),d.name,d.phone,d.email||'',d.subject,d.message).run();return json({ok:true,message:'Thank you. Your message has been sent to the school.'},201);
 }
 if(p==='/api/auth/bootstrap'&&m==='POST'){
  if(!sameOrigin(req))return json({error:'Invalid origin'},403);const d=await body(req);
  if(!env.BOOTSTRAP_SECRET||d.secret!==env.BOOTSTRAP_SECRET)return json({error:'Invalid setup key'},403);
  const count=await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();if(count.n>0)return json({error:'Initial setup has already been completed.'},409);
  if(!d.name||!d.email||!d.password||String(d.password).length<12)return json({error:'Provide name, email and a password of at least 12 characters.'},400);
  const uid=id(),hash=await passwordHash(d.password);await env.DB.prepare('INSERT INTO users(id,name,email,password_hash,role) VALUES(?,?,?,?,?)').bind(uid,d.name,d.email.toLowerCase(),hash,'super_admin').run();
  return json({ok:true,message:'Super administrator created. You can now sign in.'},201);
 }
 if(p==='/api/auth/login'&&m==='POST'){
  if(!sameOrigin(req))return json({error:'Invalid origin'},403);const ip=req.headers.get('CF-Connecting-IP')||'unknown';if(!await limit(env,'login:'+ip,8))return json({error:'Too many attempts. Try again later.'},429);
  const d=await body(req),user=await env.DB.prepare('SELECT * FROM users WHERE email=? AND active=1').bind(String(d.email||'').toLowerCase()).first();
  if(!user||!await passwordVerify(String(d.password||''),user.password_hash))return json({error:'Email or password is incorrect.'},401);
  const token=b64(crypto.getRandomValues(new Uint8Array(32))),expires=Math.floor(Date.now()/1000)+60*60*8;
  await env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(await digest(token),user.id,expires).run();
  return json({ok:true,user:{id:user.id,name:user.name,email:user.email,role:user.role}},200,{'set-cookie':secureCookie(token,60*60*8)});
 }
 if(p==='/api/auth/logout'&&m==='POST'){const token=cookie(req,'hjs_session');if(token)await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await digest(token)).run();return json({ok:true},200,{'set-cookie':secureCookie('',0)});}
 const user=await auth(req,env);
 if(p==='/api/auth/me'&&m==='GET')return user?json({user}):json({error:'Unauthorised'},401);
 if(!user)return json({error:'Please sign in.'},401);
 if(!sameOrigin(req))return json({error:'Invalid origin'},403);
 const allowed=roles[user.role]||[];
 const requireRole=feature=>allowed.includes('*')||allowed.includes(feature);
 if(p==='/api/admin/summary'&&m==='GET'){if(!requireRole('dashboard'))return json({error:'Forbidden'},403);const [a,e,c,staff]=await Promise.all([env.DB.prepare('SELECT COUNT(*) n FROM admissions').first(),env.DB.prepare('SELECT COUNT(*) n FROM enquiries').first(),env.DB.prepare('SELECT COUNT(*) n FROM content').first(),env.DB.prepare('SELECT COUNT(*) n FROM users WHERE active=1').first()]);return json({admissions:a.n,enquiries:e.n,content:c.n,staff:staff.n});}
 if(p==='/api/admin/admissions'){
  if(!requireRole('admissions'))return json({error:'Forbidden'},403);
  if(m==='GET'){const r=await env.DB.prepare('SELECT * FROM admissions ORDER BY created_at DESC LIMIT 300').all();return json(r.results||[]);}
  if(m==='PATCH'){const d=await body(req);if(!['new','reviewing','accepted','declined'].includes(d.status))return json({error:'Invalid status'},400);await env.DB.prepare('UPDATE admissions SET status=? WHERE id=?').bind(d.status,d.id).run();return json({ok:true});}
 }
 if(p==='/api/admin/enquiries'){
  if(!requireRole('enquiries'))return json({error:'Forbidden'},403);
  if(m==='GET'){const r=await env.DB.prepare('SELECT * FROM enquiries ORDER BY created_at DESC LIMIT 300').all();return json(r.results||[]);}
  if(m==='PATCH'){const d=await body(req);if(!['new','in_progress','resolved'].includes(d.status))return json({error:'Invalid status'},400);await env.DB.prepare('UPDATE enquiries SET status=? WHERE id=?').bind(d.status,d.id).run();return json({ok:true});}
 }
 if(p==='/api/admin/content'){
  if(!requireRole('content'))return json({error:'Forbidden'},403);
  if(m==='GET'){const r=await env.DB.prepare('SELECT * FROM content ORDER BY section,sort_order').all();return json(r.results||[]);}
  if(m==='POST'||m==='PUT'){const d=await body(req);if(!d.section||!d.title||!String(d.title).trim())return json({error:'Section and title are required.'},400);const cid=d.id||id();if(m==='POST')await env.DB.prepare('INSERT INTO content(id,section,title,body,image_key,published,sort_order,updated_by) VALUES(?,?,?,?,?,?,?,?)').bind(cid,d.section,d.title,d.body||'',d.image_key||null,d.published?1:0,Number(d.sort_order)||0,user.id).run();else await env.DB.prepare('UPDATE content SET section=?,title=?,body=?,image_key=?,published=?,sort_order=?,updated_at=CURRENT_TIMESTAMP,updated_by=? WHERE id=?').bind(d.section,d.title,d.body||'',d.image_key||null,d.published?1:0,Number(d.sort_order)||0,user.id,cid).run();return json({ok:true,id:cid});}
  if(m==='DELETE'){const d=await body(req);await env.DB.prepare('DELETE FROM content WHERE id=?').bind(d.id).run();return json({ok:true});}
 }
 if(p==='/api/admin/upload'&&m==='POST'){
  if(!requireRole('content'))return json({error:'Forbidden'},403);const form=await req.formData(),file=form.get('file');if(!file||typeof file.arrayBuffer!=='function')return json({error:'Choose a file.'},400);
  if(file.size>5*1024*1024)return json({error:'Maximum file size is 5 MB.'},400);
  const types=['image/jpeg','image/png','image/webp','image/avif','application/pdf'];if(!types.includes(file.type))return json({error:'Only JPG, PNG, WEBP, AVIF or PDF files are allowed.'},400);const sig=new Uint8Array(await file.slice(0,16).arrayBuffer());const ascii=(a,b)=>String.fromCharCode(...sig.slice(a,b));const valid=file.type==='image/jpeg'?sig[0]===255&&sig[1]===216&&sig[2]===255:file.type==='image/png'?sig[0]===137&&ascii(1,4)==='PNG':file.type==='image/webp'?ascii(0,4)==='RIFF'&&ascii(8,12)==='WEBP':file.type==='image/avif'?ascii(4,8)==='ftyp'&&['avif','avis'].includes(ascii(8,12)):ascii(0,5)==='%PDF-';if(!valid)return json({error:'The file contents do not match the selected file type.'},400);
  const key='uploads/'+id()+(file.type==='application/pdf'?'.pdf':file.type==='image/png'?'.png':file.type==='image/webp'?'.webp':file.type==='image/avif'?'.avif':'.jpg');
  await env.MEDIA.put(key,file.stream(),{httpMetadata:{contentType:file.type}});return json({ok:true,key,url:'/api/public/media?key='+encodeURIComponent(key)});
 }
 if(p==='/api/admin/settings'){
  if(!requireRole('settings'))return json({error:'Forbidden'},403);
  if(m==='GET')return json(await settings(env));
  if(m==='PUT'){const d=await body(req);for(const [k,v] of Object.entries(d)){if(!['school_name','location','motto','phone','email','address','admissions_open','logo_key'].includes(k))continue;await env.DB.prepare('INSERT INTO site_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP').bind(k,String(v).slice(0,500)).run();}return json({ok:true});}
 }
 if(p==='/api/admin/staff'){
  if(!can(user,['super_admin']))return json({error:'Forbidden'},403);
  if(m==='GET'){const r=await env.DB.prepare('SELECT id,name,email,role,active,created_at FROM users ORDER BY created_at').all();return json(r.results||[]);}
  if(m==='POST'){const d=await body(req);if(!d.name||!d.email||!d.password||String(d.password).length<12||!['headteacher','admissions_officer','content_editor'].includes(d.role))return json({error:'Enter valid details and a password of at least 12 characters.'},400);await env.DB.prepare('INSERT INTO users(id,name,email,password_hash,role) VALUES(?,?,?,?,?)').bind(id(),d.name,d.email.toLowerCase(),await passwordHash(d.password),d.role).run();return json({ok:true},201);}
  if(m==='PATCH'){const d=await body(req);if(d.id===user.id)return json({error:'You cannot deactivate your own account here.'},400);await env.DB.prepare('UPDATE users SET active=? WHERE id=?').bind(d.active?1:0,d.id).run();return json({ok:true});}
 }
 return json({error:'Not found'},404);
}
function secure(response){const h=new Headers(response.headers);h.set('X-Content-Type-Options','nosniff');h.set('X-Frame-Options','DENY');h.set('Referrer-Policy','strict-origin-when-cross-origin');h.set('Permissions-Policy','camera=(), microphone=(), geolocation=()');h.set('Strict-Transport-Security','max-age=31536000; includeSubDomains');h.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; frame-src https://www.google.com/maps/; form-action 'self'");return new Response(response.body,{status:response.status,statusText:response.statusText,headers:h});}
export default {async fetch(req,env){try{const response=new URL(req.url).pathname.startsWith('/api/')?await handle(req,env):await env.ASSETS.fetch(req);return secure(response);}catch(e){console.error('Request failed',e);return secure(json({error:'An unexpected server error occurred.'},500));}}};