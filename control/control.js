'use strict';
(() => {
  const cfg = window.DARKHAVEN_CONTROL;
  const $ = id => document.getElementById(id);
  const clone = x => JSON.parse(JSON.stringify(x));
  let session = null, refreshPromise = null, entries = [], selected = null, draft = null;
  let publishTimer = null;
  let dirty = false, busy = false, advancedDirty = false, seasonIndex = -1, episodeNumber = 1, trashView = false;
  function status(message, kind = '') { $('status').textContent = message; $('status').className = kind; }
  function mark() { dirty = true; }
  function setBusy(value) {
    busy = value;
    // Lock every editor control during requests, not just the save button.
    document.querySelectorAll('button,input,select,textarea').forEach(el => { el.disabled = value; });
  }
  function resetSession(message) {
    session = null; entries = []; selected = null; draft = null; dirty = false; trashView = false;
    clearTimeout(publishTimer); expectedKvVersion=null; $('publishPanel').hidden=true; $('publishStatus').textContent='Signed out.';
    $('workspace').hidden = true; $('loginPanel').hidden = false; $('logout').hidden = true;
    $('catalogList').replaceChildren(); $('metadata').value = ''; $('password').value = '';
    $('editor').reset(); $('editor').hidden = true;
    status(message || 'Signed out.');
  }
  async function request(path, options = {}, authenticated = true) {
    if (authenticated) {
      if (!session) throw Error('Sign in first.');
      if (Date.now() >= session.expiresAt - 60000) await refresh();
    }
    const headers = { apikey: cfg.publishableKey, ...(options.body ? {'Content-Type':'application/json'} : {}), ...(options.headers || {}) };
    if (authenticated) headers.Authorization = 'Bearer ' + session.access_token;
    const response = await fetch(cfg.supabaseUrl + path, { ...options, headers, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    const text = await response.text();
    let body; try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    if (!response.ok) {
      if (response.status === 401 && authenticated) resetSession('Your session expired. Sign in again. Unsaved changes were not saved.');
      const message = body?.msg || body?.message || body?.error_description || body?.error || 'Request failed';
      throw Error(String(message).slice(0,350) + ' (HTTP ' + response.status + ')');
    }
    return body;
  }
  function keepSession(data) {
    if (!data?.access_token || !data.refresh_token) throw Error('Incomplete sign-in response.');
    session = {access_token:data.access_token,refresh_token:data.refresh_token,expiresAt:Date.now()+Number(data.expires_in || 3600)*1000};
  }
  async function refresh() {
    if (refreshPromise) return refreshPromise;
    const token = session?.refresh_token;
    if (!token) throw Error('Please sign in again.');
    refreshPromise = (async () => {
      try {
        const data = await request('/auth/v1/token?grant_type=refresh_token', {method:'POST',body:JSON.stringify({refresh_token:token})}, false);
        keepSession(data);
      } catch (error) { resetSession('Session refresh failed. Sign in again. Unsaved changes were not saved.'); throw error; }
      finally { refreshPromise = null; }
    })();
    return refreshPromise;
  }
  async function task(fn) {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (error) { status(error.message || 'Operation failed.', 'error'); }
    finally { setBusy(false); }
  }
  function mayLeave() { return !dirty || window.confirm('Discard unsaved changes?'); }
  function list() {
    const q = $('search').value.trim().toLowerCase();
    const visible = entries.filter(row => trashView ? row.deleted_at != null : row.deleted_at == null);
    const matches = visible.filter(row => [row.payload.title,row.payload.original_title,row.payload.year,row.id].join(' ').toLowerCase().includes(q));
    const trashCount = entries.filter(row=>row.deleted_at!=null).length;
    $('trashToggle').textContent = trashView ? 'Back to catalog' : 'Trash ('+trashCount+')';
    $('count').textContent = matches.length + ' of ' + visible.length + (trashView ? ' in Trash' : ' active entries');
    $('catalogList').replaceChildren();
    for (const row of matches) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'catalog-item' + (selected?.id === row.id ? ' selected' : '');
      const name = document.createElement('span'); name.textContent = row.payload.title;
      const meta = document.createElement('small'); meta.textContent = (row.payload.year || 'Undated') + ' · ' + row.kind;
      if(trashView)meta.textContent+=' · Click to restore';
      button.append(name,meta); button.addEventListener('click', () => { if (!busy && mayLeave()) {if(trashView)restoreEntry(row);else open(row);} });
      $('catalogList').append(button);
    }
  }
  async function load() {
    const rows = [];
    for (let offset = 0; ; offset += 500) {
      const page = await request('/rest/v1/darkhaven_catalog?select=id,kind,payload,revision,updated_at,deleted_at&order=id.asc&limit=500&offset='+offset);
      if (!Array.isArray(page)) throw Error('Unexpected catalog response.');
      rows.push(...page);
      if (page.length < 500) break;
      if (offset > 50000) throw Error('Catalog is too large for this editor version.');
    }
    entries = rows; list();
  }
  function open(row) {
    selected = clone(row); draft = clone(row.payload); dirty = !row.revision; seasonIndex = -1; episodeNumber = 1;
    paint(); list();
  }
  function paint() {
    $('emptyEditor').hidden = true; $('editor').hidden = false;
    $('editorHeading').textContent = selected.kind === 'movie' ? 'Edit movie' : 'Edit series';
    $('identity').textContent = selected.id + ' · ' + (selected.revision ? 'revision '+selected.revision : 'not saved yet');
    $('title').value = draft.title || ''; $('originalTitle').value = draft.original_title || '';
    $('year').value = draft.year || ''; $('overview').value = draft.overview || ''; $('poster').value = draft.poster_local || '';
    $('seasonPanel').hidden = selected.kind !== 'series';
    $('delete').hidden = !selected.revision;
    paintSeasons(); paintSources(); $('metadata').value = JSON.stringify(draft,null,2); advancedDirty = false;
  }
  function currentSeason() { return draft?.seasons?.[seasonIndex]; }
  function currentEpisode(create = true) {
    const season = currentSeason(); if (!season || Number(season.episode_count) < 1) return null;
    if (!Array.isArray(season.episodes_detail)) season.episodes_detail = [];
    let episode = season.episodes_detail.find(ep => Number(ep.episode_number) === episodeNumber);
    if (!episode && create) {
      episode = {episode_number:episodeNumber,title:'Episode '+episodeNumber,servers:[],downloads:[]};
      season.episodes_detail.push(episode); // Catalog placeholder only; no playable source is invented.
    }
    return episode || null;
  }
  function sourceTarget(create = true) { return selected?.kind === 'movie' ? draft : currentEpisode(create); }
  function paintSeasons() {
    $('seasonSelect').replaceChildren(); $('episodeSelect').replaceChildren(); $('seasonFields').hidden = true; $('episodeFields').hidden = true;
    if (selected.kind !== 'series') return;
    if (!Array.isArray(draft.seasons)) draft.seasons = [];
    if (seasonIndex < 0 && draft.seasons.length) seasonIndex = 0;
    draft.seasons.forEach((s,i) => { const option = document.createElement('option'); option.value=String(i); option.textContent=(Number(s.season_number)===0?'Specials':'Season '+s.season_number)+' · '+(s.name || ''); $('seasonSelect').append(option); });
    if (!currentSeason()) return;
    $('seasonSelect').value = String(seasonIndex); $('seasonFields').hidden = false;
    const s = currentSeason(); $('seasonName').value = s.name || ''; $('episodeCount').value = Number(s.episode_count) || 0;
    const count = Math.min(1000, Math.max(0, Number(s.episode_count) || 0));
    episodeNumber = Math.max(1,Math.min(episodeNumber,count || 1));
    for (let n=1;n<=count;n++) { const option=document.createElement('option'); option.value=String(n); const ep=s.episodes_detail?.find(x=>Number(x.episode_number)===n); option.textContent=n+' · '+(ep?.title || 'Episode '+n); $('episodeSelect').append(option); }
    $('episodeSelect').value=String(episodeNumber); paintEpisode();
  }
  function paintEpisode() {
    const ep=currentEpisode(false); const available=Boolean(currentSeason() && Number(currentSeason().episode_count)>0);
    $('episodeFields').hidden=!available;
    $('episodeTitle').value=ep?.title || (available?'Episode '+episodeNumber:'');
    $('episodeDate').value=/^\d{4}-\d{2}-\d{2}$/.test(ep?.air_date || '')?ep.air_date:'';
  }
  function paintSources() {
    $('watchRows').replaceChildren(); $('downloadRows').replaceChildren();
    const target=sourceTarget(false);
    const enabled=selected.kind==='movie' || Boolean(currentSeason() && Number(currentSeason().episode_count)>0);
    $('sourcesHeading').textContent=selected.kind==='movie'?'Movie sources':'Sources for selected episode '+(enabled?episodeNumber:'');
    $('addWatch').disabled=!enabled; $('addDownload').disabled=!enabled;
    for (const [key,parent,urlField] of [['servers','watchRows','embedUrl'],['downloads','downloadRows','url']]) {
      for (const [i,source] of (Array.isArray(target?.[key])?target[key]:[]).entries()) {
        const row=document.createElement('div'); row.className='source-row';
        function field(labelText,value,change,type='text') { const label=document.createElement('label'); label.textContent=labelText; const input=document.createElement('input'); input.type=type; input.value=value || ''; input.addEventListener('input',()=>{change(input.value);mark();}); label.append(input); row.append(label); }
        field('Source name',source.name,v=>{source.name=v;}); field('HTTPS URL',source[urlField],v=>{source[urlField]=v;},'url');
        const label=document.createElement('label');label.className='active'; const active=document.createElement('input');active.type='checkbox';active.checked=source.active===true;active.addEventListener('change',()=>{source.active=active.checked;mark();});label.append(active,document.createTextNode('Active'));row.append(label);
        const remove=document.createElement('button');remove.type='button';remove.textContent='Remove source';remove.addEventListener('click',()=>{target[key].splice(i,1);mark();paintSources();});row.append(remove);$(parent).append(row);
      }
    }
  }
  function addSource(key) {
    const target=sourceTarget(); if (!target) { status('Choose a season and episode first.','error');return; }
    if (!Array.isArray(target[key])) target[key]=[];
    target[key].push(key==='servers'?{name:'New source',embedUrl:'',active:false}:{name:'Download',url:'',active:false});mark();paintSources();
  }
  function validate(value) {
    if (!value || typeof value!=='object' || Array.isArray(value) || value.id!==selected.id) throw Error('Metadata must be an object with the unchanged catalog ID.');
    if (typeof value.title!=='string' || !value.title.trim()) throw Error('A title is required.');
    if (value.year && !/^\d{4}$/.test(String(value.year))) throw Error('Release year must contain four digits.');
    if (value.poster_local && !/^(Movies|Series)\//.test(value.poster_local)) throw Error('Artwork path must start with Movies/ or Series/, relative to /artwork/.');
    const seenSeasons=new Set();
    function sources(target) {
      for (const [key,field] of [['servers','embedUrl'],['downloads','url']]) {
        if (target[key]!==undefined && !Array.isArray(target[key])) throw Error(key+' must be a list.');
        for (const s of target[key] || []) {
          if (!s || typeof s!=='object') throw Error('Invalid source entry.');
          if (!s[field] && s.active!==true) continue;
          let url;try{url=new URL(s[field]);}catch{throw Error('A source URL is invalid.');}
          if (url.protocol!=='https:' || url.username || url.password) throw Error('Source links must use HTTPS without credentials.');
          if (s.active!==true && s.active!==false) throw Error('Each source needs an active true/false value.');
        }
      }
    }
    sources(value);
    if(value.seasons!==undefined && !Array.isArray(value.seasons))throw Error('Seasons must be a list.');
    for (const s of value.seasons || []) {
      if (!Number.isInteger(Number(s.season_number)) || Number(s.season_number)<0 || seenSeasons.has(Number(s.season_number))) throw Error('Season numbers must be unique non-negative integers.');
      seenSeasons.add(Number(s.season_number));
      if (!Number.isInteger(Number(s.episode_count)) || Number(s.episode_count)<0 || Number(s.episode_count)>1000) throw Error('Episode count must be from 0 to 1000.');
      if(s.episodes_detail!==undefined && !Array.isArray(s.episodes_detail))throw Error('Episode details must be a list.');
      const seen=new Set();
      for(const ep of s.episodes_detail || []) {
        const n=Number(ep.episode_number);
        if(!Number.isInteger(n)||n<1||n>Number(s.episode_count)||seen.has(n))throw Error('Episode numbers must be unique and within the season count.');
        seen.add(n);sources(ep);
      }
    }
    if (JSON.stringify(value).length>900000) throw Error('This entry is too large for the editor.');
    function inspect(obj) { if(!obj||typeof obj!=='object')return;for(const [key,x]of Object.entries(obj)){if(/^(service_role|service_role_key|secret_key|password|access_token|refresh_token|video_local|episodes_local|source_path)$/i.test(key))throw Error('Private credentials/local video fields must not be stored in catalog metadata.');if(typeof x==='string' && (/^[a-z]:[\\/]/i.test(x)||x.startsWith('file:')))throw Error('Local filesystem paths cannot be published.');inspect(x);}}
    inspect(value);
  }
  $('loginForm').addEventListener('submit',event=>{event.preventDefault();task(async()=>{
    const email=$('email').value.trim(), password=$('password').value; $('password').value='';
    const data=await request('/auth/v1/token?grant_type=password',{method:'POST',body:JSON.stringify({email,password})},false);keepSession(data);
    const user=await request('/auth/v1/user');
    if(user?.id!==cfg.ownerId){try{await request('/auth/v1/logout?scope=local',{method:'POST'});}finally{resetSession('This account is not the configured owner.');}return;}
    $('loginPanel').hidden=true;$('workspace').hidden=false;$('logout').hidden=false;
    await load(); $('publishPanel').hidden=false; startPublishMonitor(); status('Signed in. '+entries.length+' private entries loaded. Save drafts first, then request publication.','success');
  });});
  $('logout').addEventListener('click',()=>{if(!mayLeave())return;task(async()=>{try{await request('/auth/v1/logout?scope=local',{method:'POST'});}finally{resetSession();}});});
  $('search').addEventListener('input',list);
  $('reload').addEventListener('click',()=>{if(!mayLeave())return;task(async()=>{await load();draft=null;selected=null;dirty=false;$('editor').hidden=true;$('emptyEditor').hidden=false;status('Catalog reloaded.','success');});});
  for(const [id,key]of [['title','title'],['originalTitle','original_title'],['year','year'],['overview','overview'],['poster','poster_local']])$(id).addEventListener('input',()=>{draft[key]=$(id).value;mark();});
  $('seasonSelect').addEventListener('change',()=>{seasonIndex=Number($('seasonSelect').value);episodeNumber=1;paintSeasons();paintSources();});
  $('episodeSelect').addEventListener('change',()=>{episodeNumber=Number($('episodeSelect').value);paintEpisode();paintSources();});
  $('seasonName').addEventListener('input',()=>{currentSeason().name=$('seasonName').value;mark();});
  $('episodeCount').addEventListener('change',()=>{const s=currentSeason();const count=Number($('episodeCount').value);const max=Math.max(0,...(s.episodes_detail || []).map(ep=>Number(ep.episode_number)||0));if(!Number.isInteger(count)||count<max||count<0||count>1000){$('episodeCount').value=s.episode_count;status('Count must be 0–1000 and cannot remove existing episode records.','error');return;}s.episode_count=count;mark();paintSeasons();paintSources();});
  $('episodeTitle').addEventListener('input',()=>{const ep=currentEpisode();if(ep){ep.title=$('episodeTitle').value;mark();}});
  $('episodeDate').addEventListener('input',()=>{const ep=currentEpisode();if(ep){ep.air_date=$('episodeDate').value;mark();}});
  $('addSeason').addEventListener('click',()=>{const input=window.prompt('Season number (0 for specials)');if(input===null)return;const n=Number(input);if(!input.trim()||!Number.isInteger(n)||n<0||n>999||(draft.seasons||[]).some(s=>Number(s.season_number)===n)){status('Use a unique season number from 0 to 999.','error');return;}if(!Array.isArray(draft.seasons))draft.seasons=[];draft.seasons.push({season_number:n,name:n===0?'Specials':'Season '+n,episode_count:0,episodes_detail:[]});seasonIndex=draft.seasons.length-1;episodeNumber=1;mark();paintSeasons();paintSources();});
  $('addWatch').addEventListener('click',()=>addSource('servers'));$('addDownload').addEventListener('click',()=>addSource('downloads'));
  $('showJson').addEventListener('click',()=>{if($('metadata').value!==JSON.stringify(draft,null,2)&&!window.confirm('Replace the JSON text with the current form draft?'))return;$('metadata').value=JSON.stringify(draft,null,2);advancedDirty=false;});
  $('metadata').addEventListener('input',()=>{advancedDirty=true;mark();});
  $('applyJson').addEventListener('click',()=>{try{const parsed=JSON.parse($('metadata').value);validate(parsed);draft=parsed;mark();seasonIndex=-1;paint();status('JSON applied to local draft. Click Save private draft to save.');}catch(e){status(e.message,'error');}});
  $('editor').addEventListener('submit',event=>{event.preventDefault();task(async()=>{
    if(advancedDirty)throw Error('Apply your edited advanced JSON before saving, or refresh JSON to discard it.');
    validate(draft);
    let saved;
    if(selected.revision){const rows=await request('/rest/v1/darkhaven_catalog?id=eq.'+encodeURIComponent(selected.id)+'&revision=eq.'+selected.revision,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({payload:draft})});if(!rows?.length)throw Error('Not saved: revision conflict or access denied. Keep your draft and reload before retrying.');saved=rows[0];}
    else{const rows=await request('/rest/v1/darkhaven_catalog',{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({id:selected.id,kind:selected.kind,payload:draft})});if(!rows?.length)throw Error('No saved record returned. Reload to check before retrying.');saved=rows[0];}
    entries=entries.filter(x=>x.id!==saved.id);entries.push(saved);open(saved);dirty=false;status('Saved in Supabase as a private draft. Public site NOT changed.','success');
  });});
  $('discard').addEventListener('click',()=>{if(mayLeave())open(selected);});
  $('delete').addEventListener('click',()=>{
    if(!selected?.revision||!window.confirm('Move this saved entry to Trash? The saved entry, artwork paths and sources are kept. The public site stays unchanged until you publish. Unsaved edits to this entry are not included.'))return;
    task(async()=>{const rows=await request('/rest/v1/darkhaven_catalog?id=eq.'+encodeURIComponent(selected.id)+'&revision=eq.'+selected.revision+'&deleted_at=is.null',{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({deleted_at:new Date().toISOString()})});if(!rows?.length)throw Error('Move not confirmed: conflict or access denied. Reload the catalog.');entries=entries.map(x=>x.id===rows[0].id?rows[0]:x);draft=null;selected=null;dirty=false;$('editor').hidden=true;$('emptyEditor').hidden=false;list();status('Moved to Trash. Saved data kept; public site unchanged. Restore it from Trash if needed.','success');});
  });
  function restoreEntry(row){
    if(!window.confirm('Restore "'+row.payload.title+'" from Trash? Saved metadata, sources and the same catalog ID are kept. This does not publish.'))return;
    task(async()=>{const rows=await request('/rest/v1/darkhaven_catalog?id=eq.'+encodeURIComponent(row.id)+'&revision=eq.'+row.revision+'&deleted_at=not.is.null',{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({deleted_at:null})});if(!rows?.length)throw Error('Restore not confirmed: conflict or access denied. Reload the catalog.');entries=entries.map(x=>x.id===rows[0].id?rows[0]:x);list();status('Restored to private catalog. Public site unchanged until you publish.','success');});
  }
  $('trashToggle').addEventListener('click',()=>{if(busy||!mayLeave())return;trashView=!trashView;selected=null;draft=null;dirty=false;$('search').value='';$('editor').hidden=true;$('emptyEditor').hidden=false;list();});
  function create(kind){if(!mayLeave())return;const title=window.prompt('Title for the new '+kind);if(!title?.trim())return;trashView=false;const id=(kind==='movie'?'m':'s')+'-user-'+crypto.randomUUID();const payload={id,title:title.trim(),original_title:title.trim(),year:'',overview:'',poster_local:'',backdrop_local:'',servers:[],downloads:[]};if(kind==='series')payload.seasons=[];else payload.group='Foreign Movies';open({id,kind,payload,revision:null});mark();}
  $('newMovie').addEventListener('click',()=>create('movie'));$('newSeries').addEventListener('click',()=>create('series'));
  let expectedKvVersion=null;
  function startPublishMonitor(){clearTimeout(publishTimer);publishTimer=setTimeout(pollPublication,500);}
  async function pollPublication(){
    if(!session)return;
    if(busy){publishTimer=setTimeout(pollPublication,5000);return;}
    try{
      const state=await request('/rest/v1/rpc/darkhaven_kv_publish_status',{method:'POST',body:'{}'});
      const expected=expectedKvVersion||state?.version;
      let current=null;try{const r=await fetch('/catalog.json?check='+Date.now(),{cache:'no-store',credentials:'omit'});if(r.ok)current=await r.json();}catch{}
      if(state?.busy)$('publishStatus').textContent='Preparing publication. The previous published catalog remains available.';
      else if(state?.error)$('publishStatus').textContent=state.error;
      else if(expected&&current?.version===expected)$('publishStatus').textContent='LIVE at this network location: this catalog version is being served by the public site. Other locations may still see the older version temporarily.';
      else if(expected)$('publishStatus').textContent='Written to KV. Waiting for this location to read the new version. KV propagation can take 60 seconds or more; do not repeatedly republish.';
      else if(state?.error)$('publishStatus').textContent=state.error;
      else $('publishStatus').textContent='No KV version published yet. Save your edits, then Publish saved catalog.';
    }catch(error){if(session)$('publishStatus').textContent='Could not check publication: '+error.message;}
    finally{if(session)publishTimer=setTimeout(pollPublication,5000);}
  }
  $('publish').addEventListener('click',()=>{
    if(dirty){status('Save or discard unsaved changes before publishing.','error');return;}
    if(!window.confirm('Publish all ACTIVE saved entries, excluding Trash, to Cloudflare KV? This changes the public catalog.'))return;
    task(async()=>{
      if(!session)throw Error('Sign in first.');if(Date.now()>=session.expiresAt-60000)await refresh();
      $('publishStatus').textContent='Publishing to Cloudflare KV now, without a GitHub build.';
      const r=await fetch('/api/kv-publish',{method:'POST',headers:{Authorization:'Bearer '+session.access_token},cache:'no-store',credentials:'omit'});
      const body=await r.json().catch(()=>({}));
      if(!r.ok){if(r.status===401)resetSession('Sign in again.');throw Error(body.error||'KV publication failed. Check status before retrying.');}
      if(!body.stored||!body.version)throw Error('Write was not confirmed. Check status before retrying.');
      expectedKvVersion=body.version;$('publishStatus').textContent=body.message;startPublishMonitor();
    });
  });
  $('restorePublished').addEventListener('click',()=>{
    if(dirty){status('Save or discard unsaved changes first.','error');return;}
    if(!window.confirm('Restore the previous KV publication? This changes the PUBLIC site, not the private drafts. Publishing drafts later can overwrite this restoration.'))return;
    task(async()=>{if(!session)throw Error('Sign in first.');if(Date.now()>=session.expiresAt-60000)await refresh();const r=await fetch('/api/kv-publish',{method:'POST',headers:{Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},body:JSON.stringify({restore:true}),cache:'no-store',credentials:'omit'});const result=await r.json().catch(()=>({}));if(!r.ok)throw Error(result.error||'Restore failed; check publication status.');if(!result.stored||!result.version)throw Error('Restore write was not confirmed.');expectedKvVersion=result.version;$('publishStatus').textContent='Previous publication written back to KV. Private drafts were not changed.';startPublishMonitor();});
  });
  window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
  if(!cfg?.publishableKey?.startsWith('sb_publishable_')||cfg.supabaseUrl!=='https://ojjqcjbzfwhkwmwnikpm.supabase.co'){setBusy(true);status('Public configuration is missing or invalid.','error');}
})();
