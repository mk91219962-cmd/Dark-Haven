import {sanitizeCatalog} from '../../publisher-lib/sanitize.js';
const ORIGIN='https://dark-haven-f7r.pages.dev';
const SUPABASE='https://ojjqcjbzfwhkwmwnikpm.supabase.co';
const KEY='sb_publishable_WGNyb3Wm8fb5828dWQYM4A_CQcTPxgH';
const OWNER='d5129a2a-6ead-4eee-a44f-00b52a162f29';
const KV_KEY='catalog:current';
function reply(body,status=200){return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});}
async function rpc(token,name,args={}){const r=await fetch(SUPABASE+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:KEY,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(args),signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error('Database operation failed (HTTP '+r.status+'). Check SQL setup or pending publication.');const raw=await r.text();return raw?JSON.parse(raw):null;}
const slug=v=>String(v||'title').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,100)||'title';
export async function onRequest(context){
 const {request,env}=context;
 if(request.method!=='POST')return reply({error:'POST required'},405);
 if(request.headers.get('Origin')!==ORIGIN)return reply({error:'Untrusted origin'},403);
 if(!env.DARKHAVEN_CATALOG)return reply({error:'Cloudflare KV binding DARKHAVEN_CATALOG is missing'},503);
 const authorization=request.headers.get('Authorization')||'';
 if(!authorization.startsWith('Bearer ')||authorization.length>16000)return reply({error:'Sign in first'},401);
 const token=authorization.slice(7);let prepared=null,writeCompleted=false;
 let input={};try{const raw=await request.text();if(raw.length>200)return reply({error:'Request too large'},413);input=raw?JSON.parse(raw):{};}catch{return reply({error:'Invalid request'},400);}
 const restore=input.restore===true;
 try{
  const u=await fetch(SUPABASE+'/auth/v1/user',{headers:{apikey:KEY,Authorization:authorization},signal:AbortSignal.timeout(15000)});
  if(!u.ok)return reply({error:'Sign in again'},401);
  const user=await u.json();if(user.id!==OWNER)return reply({error:'Owner access required'},403);
  prepared=await rpc(token,'darkhaven_prepare_kv',{p_rollback:restore});
  if(!/^[a-f0-9-]{36}$/.test(prepared?.version||''))throw Error('Invalid publication response');
  let previous=await env.DARKHAVEN_CATALOG.get(KV_KEY,{type:'json'});
  if(prepared.previousVersion&&previous?.version!==prepared.previousVersion){
   previous=await env.DARKHAVEN_CATALOG.get('catalog:version:'+prepared.previousVersion,{type:'json'});
   if(previous?.version!==prepared.previousVersion)throw Error('The previous published version is not visible here yet. Wait before publishing again.');
  }
  let data,restoreRoutes=null;
  if(restore){
   const backup=await env.DARKHAVEN_CATALOG.get('catalog:previous',{type:'json'});
   if(!backup?.movies?.length&&!backup?.series?.length)throw Error('No valid previous version is available');
   restoreRoutes=backup.routes;
   data=sanitizeCatalog([...backup.movies.map(payload=>({id:payload.id,kind:'movie',payload})),...backup.series.map(payload=>({id:payload.id,kind:'series',payload}))]);
  }else data=sanitizeCatalog(prepared.snapshot);
  let oldRoutes=previous?.routes;
  if(restoreRoutes)oldRoutes={...restoreRoutes,...(oldRoutes||{})};
  if(!oldRoutes){const r=await env.ASSETS.fetch(new URL('/assets/routes.json',ORIGIN));if(!r.ok)throw Error('Existing page routes could not be loaded');oldRoutes=await r.json();}
  let baseline=previous;
  if(!baseline){const r=await env.ASSETS.fetch(new URL('/library.json',ORIGIN));if(!r.ok)throw Error('Static baseline unavailable; refusing first publication');baseline=await r.json();}
  if(!restore){
   for(const key of ['movies','series']){const oldList=baseline[key]||[],newList=data[key];if(oldList.length&&newList.length<Math.ceil(oldList.length*0.9))throw Error('Publication blocked: '+key+' count dropped by more than 10%. Review saved deletions.');}
   const oldIds=new Set([...(baseline.movies||[]),...(baseline.series||[])].map(x=>x.id));
   const retained=[...data.movies,...data.series].filter(x=>oldIds.has(x.id)).length;
   if(oldIds.size&&retained<Math.ceil(oldIds.size*0.9))throw Error('Publication blocked: too many existing identities disappeared.');
  }
  const order=new Map(Object.keys(oldRoutes).map((id,i)=>[id,i]));
  for(const list of [data.movies,data.series])list.sort((a,b)=>(order.get(a.id)??Number.MAX_SAFE_INTEGER)-(order.get(b.id)??Number.MAX_SAFE_INTEGER)||a.title.localeCompare(b.title));
  const routes=Object.create(null),seen=new Set();
  for(const [kind,list]of [['movies',data.movies],['series',data.series]])for(const item of list){
   const old=Object.hasOwn(oldRoutes,item.id)?oldRoutes[item.id]:null;
   const route=typeof old==='string'&&/^\/(movies|series)\/[a-z0-9-]+\/$/.test(old)?old:'/'+kind+'/'+slug(item.original_title||item.title)+'-'+slug(item.year||'undated')+'-'+slug(item.id)+'/';
   if(seen.has(route))throw Error('Duplicate page route');seen.add(route);routes[item.id]=route;
  }
  const catalog={version:prepared.version,publishedAt:new Date().toISOString(),...data,routes};
  const value=JSON.stringify(catalog);
  if(new TextEncoder().encode(value).length>20*1024*1024)throw Error('Catalog exceeds this publisher size limit');
  // One complete value: never split the live catalog between multiple KV keys.
  await env.DARKHAVEN_CATALOG.put('catalog:version:'+prepared.version,value,{expirationTtl:7*24*3600});
  if(previous?.version)await env.DARKHAVEN_CATALOG.put('catalog:previous',JSON.stringify(previous));
  await env.DARKHAVEN_CATALOG.put(KV_KEY,value);writeCompleted=true;
  let statusRecorded=true;try{await rpc(token,'darkhaven_finish_kv',{p_version:prepared.version,p_ok:true});}catch{statusRecorded=false;}
  return reply({version:prepared.version,stored:true,statusRecorded,titles:data.movies.length+data.series.length,message:'Saved to Cloudflare KV. Other locations may take 60 seconds or longer to see this version; immediate visibility is not guaranteed.'},202);
 }catch(error){
  if(prepared?.version&&!writeCompleted){try{await rpc(token,'darkhaven_finish_kv',{p_version:prepared.version,p_ok:false});}catch{}}
  return reply({error:error.message||'Publication failed',writeCompleted},503);
 }
}
