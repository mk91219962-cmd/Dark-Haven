import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
const base='https://ojjqcjbzfwhkwmwnikpm.supabase.co';
const key=process.env.SUPABASE_SERVER_KEY;
if(!key||(!key.startsWith('sb_secret_')&&!key.startsWith('eyJ')))throw Error('Missing server-side Supabase secret in Actions secrets');
const filename=path.join(process.env.RUNNER_TEMP||'/tmp','darkhaven-publication.json');
async function rpc(name,args={}){const headers={apikey:key,'Content-Type':'application/json'};if(key.startsWith('eyJ'))headers.Authorization='Bearer '+key;const response=await fetch(base+'/rest/v1/rpc/'+name,{method:'POST',headers,body:JSON.stringify(args),signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error('Database publish operation failed (HTTP '+response.status+'). Do not paste secrets.');const body=await response.text();return body?JSON.parse(body):null;}
const mode=process.argv[2];
if(mode==='claim'){
 const job=await rpc('darkhaven_claim_publish');
 if(!job){await fs.appendFile(process.env.GITHUB_OUTPUT,'has_job=false\n');console.log('No queued publication.');}
 else{if(!/^[a-f0-9-]{36}$/.test(job.id||'')||!Array.isArray(job.snapshot))throw Error('Invalid queue response');await fs.writeFile(filename,JSON.stringify(job),{mode:0o600});await fs.appendFile(process.env.GITHUB_OUTPUT,'has_job=true\n');console.log('Claimed one publication; no catalog content is logged.');}
}else if(mode==='finish'){
 const job=JSON.parse(await fs.readFile(filename,'utf8'));let outcome=process.env.DH_OUTCOME==='pushed'?'pushed':'failed';let sha=null,hookFailed=false;
 if(outcome==='pushed'){
  sha=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  const hook=process.env.CLOUDFLARE_DEPLOY_HOOK;
  if(!hook||!/^https:\/\/api\.cloudflare\.com\/client\/v4\/pages\/webhooks\/deploy_hooks\/[a-zA-Z0-9_-]+$/.test(hook)){hookFailed=true;}
  else{try{const response=await fetch(hook,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000)});if(!response.ok&&response.status!==304)hookFailed=true;}catch{hookFailed=true;}}
  if(hookFailed)outcome='failed';
 }
 await rpc('darkhaven_finish_publish',{p_id:job.id,p_status:outcome,p_sha:sha});
 await fs.rm(filename,{force:true});
 if(hookFailed)throw Error('Commit pushed, but deploy hook was not confirmed. Check Cloudflare before retrying.');
 console.log(outcome==='pushed'?'Commit pushed and Cloudflare deployment requested. Live status still requires the production receipt.':'Job marked failed.');
}else throw Error('Unsupported worker mode');
