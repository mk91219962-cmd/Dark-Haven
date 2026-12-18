import {renderCatalog} from '../publisher-lib/render.js';
const ORIGIN='https://dark-haven-f7r.pages.dev';
const CSP="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' https: data:; connect-src 'self' https://ojjqcjbzfwhkwmwnikpm.supabase.co; frame-src https:; media-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests";
function response(body,type,status=200,version=''){
 const headers={'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':CSP,'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Referrer-Policy':'strict-origin-when-cross-origin','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'};
 if(version)headers['X-DarkHaven-Version']=version;
 return new Response(body,{status,headers});
}
export async function onRequest(context){
 const path=new URL(context.request.url).pathname;
 const managed=['/','/index.html','/catalog.json','/library.json','/assets/routes.json','/sitemap.xml','/robots.txt','/publish-status.json'].includes(path)||/^\/(movies|series)\//.test(path);
 if(!managed)return context.next();
 context.passThroughOnException();
 if(!['GET','HEAD'].includes(context.request.method))return response('Method not allowed','text/plain',405);
 const jsonEndpoint=path==='/catalog.json';
 if(!context.env.DARKHAVEN_CATALOG)return jsonEndpoint?response('{"error":"KV binding is not ready"}','application/json',503):context.next();
 let catalog;
 try{catalog=await context.env.DARKHAVEN_CATALOG.get('catalog:current',{type:'json',cacheTtl:30});}catch{}
 const valid=value=>value?.version&&Array.isArray(value.movies)&&Array.isArray(value.series)&&value.movies.length+value.series.length>0&&value.routes;
 if(!valid(catalog)){try{catalog=await context.env.DARKHAVEN_CATALOG.get('catalog:previous',{type:'json',cacheTtl:30});}catch{}}
 if(!valid(catalog))return jsonEndpoint?response('{"error":"No KV catalog available; static HTML fallback remains available"}','application/json',503):context.next();
 let result;
 if(path==='/catalog.json'||path==='/library.json')result=response(JSON.stringify(catalog),'application/json',200,catalog.version);
 else if(path==='/assets/routes.json')result=response(JSON.stringify(catalog.routes),'application/json',200,catalog.version);
 else if(path==='/publish-status.json')result=response(JSON.stringify({version:catalog.version,mode:'kv',publishedAt:catalog.publishedAt,titles:catalog.movies.length+catalog.series.length}),'application/json',200,catalog.version);
 else if(path==='/robots.txt')result=response('User-agent: *\nAllow: /\nDisallow: /control/\nSitemap: '+ORIGIN+'/sitemap.xml\n','text/plain',200,catalog.version);
 else if(path==='/sitemap.xml'){
  const urls=['/',...Object.values(catalog.routes)];
  if(urls.some(p=>typeof p!=='string'||!/^\/(?:$|(?:movies|series)\/[a-z0-9-]+\/)$/.test(p)))return response('Invalid published routes','text/plain',503);
  result=response('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+urls.map(p=>'<url><loc>'+ORIGIN+p+'</loc></url>').join('')+'</urlset>','application/xml',200,catalog.version);
 }else{
  const normalized=path==='/index.html'?'/':path.endsWith('/index.html')?path.slice(0,-10):path.endsWith('/')?path:path+'/';
  let html;try{html=renderCatalog(catalog,normalized);}catch{return context.next();}
  result=html?response(html,'text/html',200,catalog.version):response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="robots" content="noindex"><title>Page not found | DarkHaven</title><h1>Page not found</h1><a href="/">Back to DarkHaven</a></html>','text/html',404,catalog.version);
 }
 return context.request.method==='HEAD'?new Response(null,{status:result.status,headers:result.headers}):result;
}
