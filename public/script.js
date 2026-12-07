let me=null, bots=[], selectedBots=new Set(), audioFiles=[];
const $=id=>document.getElementById(id);
const api=async(url,options={})=>{
  const headers={...(options.headers||{})};
  if(options.body && !(options.body instanceof FormData)) headers["Content-Type"]="application/json";
  const response=await fetch(url,{...options,headers,credentials:"same-origin"});
  let data={}; try{data=await response.json()}catch{}
  if(response.status===401){showLogin("Your session expired. Please log in again.");throw new Error(data.error||"Please log in again.")}
  if(!response.ok) throw new Error(data.error||`Request failed (${response.status})`);
  return data;
};
function msg(id,text,error=false){const el=$(id);if(el){el.textContent=text;el.classList.toggle("error",error)}}
function has(...perms){return me?.role==="admin"||perms.some(p=>me?.permissions?.includes(p))}
function showLogin(error=""){ $("app").classList.add("hidden");$("login").classList.remove("hidden");msg("loginError",error,true)}
function showApp(){
  $("login").classList.add("hidden");$("app").classList.remove("hidden");
  $("who").textContent=me.username;$("roleTag").textContent=me.role.toUpperCase();
  document.querySelectorAll("[data-role]").forEach(el=>el.classList.toggle("hidden",!el.dataset.role.split(",").includes(me.role)));
  document.querySelectorAll("[data-permission]").forEach(el=>{
    const perms=el.dataset.permission.split(",");
    el.classList.toggle("hidden",!has(...perms));
  });
  document.querySelectorAll(".admin-only").forEach(el=>el.classList.toggle("hidden",me.role!=="admin"));
  if(me.role!=="admin" && $("accountRole").value==="reseller") $("accountRole").value="user";
  loadAll();
}
function page(name){
  const nav=document.querySelector(`.nav[data-page="${name}"]`);
  if(nav?.classList.contains("hidden")) return;
  document.querySelectorAll(".page").forEach(x=>x.classList.add("hidden"));
  document.querySelectorAll(".nav").forEach(x=>x.classList.remove("active"));
  $(name).classList.remove("hidden");nav?.classList.add("active");
  $("pageTitle").textContent=nav?.textContent.trim()||name;
  if(name==="accounts")loadAccounts();if(name==="logs")loadLogs();
}
async function loadAll(){
  try{const d=await api("/api/overview");$("statBots").textContent=d.bots;$("statCapacity").textContent=`${d.registered} / ${d.capacity}`;$("statAccounts").textContent=d.accounts}catch{}
  if(has("botManager","tokenManager","serverManagement","voiceControl","musicPlayer","announcements"))await loadBots();
  if(has("audioUpload","musicPlayer"))await loadAudio();
  if(me.role==="admin"||me.role==="reseller")loadAccounts();
}
async function loadBots(){
  try{
    const d=await api("/api/bots");bots=d.bots;
    selectedBots=new Set([...selectedBots].filter(id=>bots.some(b=>b.id===id)));
    $("botList").innerHTML="";
    bots.forEach(b=>{
      const el=document.createElement("div");el.className="item";
      const left=document.createElement("div");left.className="item-main";
      const name=document.createElement("strong");name.textContent=b.username;
      const small=document.createElement("small");small.textContent=`ID: ${b.discordId} · ${new Date(b.addedAt).toLocaleDateString()}`;
      left.append(name,small);
      const actions=document.createElement("div");actions.className="item-actions";
      if(has("botManager","tokenManager")){
        const check=document.createElement("input");check.type="checkbox";check.checked=selectedBots.has(b.id);check.title="Select bot";check.addEventListener("change",()=>{check.checked?selectedBots.add(b.id):selectedBots.delete(b.id);updateSelected()});actions.append(check);
      }
      const badge=document.createElement("span");badge.className=`status ${b.online?"online":"offline"}`;badge.textContent=b.online?"ONLINE":"OFFLINE";actions.append(badge);
      if(has("tokenManager")){const remove=document.createElement("button");remove.className="danger";remove.textContent="Remove";remove.onclick=async()=>{if(!confirm(`Remove ${b.username}?`))return;try{await api(`/api/bots/${b.id}`,{method:"DELETE"});selectedBots.delete(b.id);loadBots()}catch(e){alert(e.message)}};actions.append(remove)}
      el.append(left,actions);$("botList").append(el);
    });
    fillBotSelectors();updateSelected();
  }catch(e){msg("botMsg",e.message,true)}
}
function updateSelected(){$("selectedCount").textContent=`${selectedBots.size} selected`}
function fillBotSelectors(){
  ["musicBot","serverBot","announceBot"].forEach(id=>{
    const s=$(id);if(!s)return;const old=s.value;s.innerHTML="";
    bots.forEach(b=>{const o=document.createElement("option");o.value=b.id;o.textContent=`${b.username} (${b.online?"online":"offline"})`;s.append(o)});
    if(bots.some(b=>b.id===old))s.value=old;
  });
}
async function loadAudio(){
  try{const d=await api("/api/audio");audioFiles=d.files;$("audioSelect").innerHTML="";
    audioFiles.forEach(f=>{const o=document.createElement("option");o.value=f.id;o.textContent=f.name;$("audioSelect").append(o)});
    $("audioLibrary").innerHTML=audioFiles.map(f=>`<div class="item"><strong>${escapeHtml(f.name)}</strong><small>${(f.size/1024).toFixed(1)} KB</small></div>`).join("")||'<p class="muted">No uploaded audio yet.</p>';
  }catch(e){msg("audioMsg",e.message,true)}
}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
async function loadAccounts(){
  if(!me||!["admin","reseller"].includes(me.role))return;
  try{const d=await api("/api/accounts");$("accountList").innerHTML="";
    d.accounts.forEach(a=>{
      const row=document.createElement("div");row.className="item";
      const info=document.createElement("div");info.className="item-main";
      const title=document.createElement("strong");title.textContent=`${a.username} · ${a.role.toUpperCase()}`;
      const sub=document.createElement("small");sub.textContent=`Bot limit: ${a.botLimit} · Permissions: ${a.permissions.length} · ${a.disabled?"Disabled":"Enabled"}`;
      info.append(title,sub);
      const actions=document.createElement("div");actions.className="item-actions";
      const toggle=document.createElement("button");toggle.className=a.disabled?"secondary":"danger";toggle.textContent=a.disabled?"Enable":"Disable";
      toggle.onclick=async()=>{try{await api(`/api/accounts/${a.id}/toggle`,{method:"POST"});loadAccounts()}catch(e){alert(e.message)}};
      actions.append(toggle);row.append(info,actions);$("accountList").append(row);
    });
    if(!d.accounts.length)$("accountList").innerHTML='<p class="muted">No managed accounts yet.</p>';
  }catch(e){msg("accountMsg",e.message,true)}
}
async function loadLogs(){try{const d=await api("/api/logs");$("logList").innerHTML=d.logs.map(l=>`<div class="item"><div><strong>${escapeHtml(l.action)}</strong><small>${escapeHtml(l.actor)} · ${new Date(l.at).toLocaleString()}</small></div></div>`).join("")||'<p class="muted">No activity yet.</p>'}catch(e){$("logList").textContent=e.message}}
async function boot(){try{const d=await api("/api/me");me=d.account;showApp()}catch{showLogin()}}
$("loginForm").addEventListener("submit",async e=>{e.preventDefault();msg("loginError","Signing in...");const f=new FormData(e.currentTarget);try{const d=await api("/api/login",{method:"POST",body:JSON.stringify({username:f.get("username"),password:f.get("password")})});me=d.account;showApp()}catch(err){msg("loginError",err.message,true)}});
$("logout").onclick=async()=>{try{await api("/api/logout",{method:"POST"})}catch{}me=null;showLogin("You have logged out.")};
document.querySelectorAll(".nav").forEach(n=>n.addEventListener("click",()=>page(n.dataset.page)));
$("botForm").addEventListener("submit",async e=>{e.preventDefault();const token=new FormData(e.currentTarget).get("token");msg("botMsg","Registering bot...");try{const d=await api("/api/bots",{method:"POST",body:JSON.stringify({token})});e.currentTarget.reset();msg("botMsg",`Added ${d.bot.username}. Your login session is unchanged.`);await loadBots()}catch(err){msg("botMsg",err.message,true)}});
$("selectAllBots").onclick=()=>{bots.forEach(b=>selectedBots.add(b.id));loadBots()};$("clearBotSelection").onclick=()=>{selectedBots.clear();loadBots()};
$("accountForm").addEventListener("submit",async e=>{e.preventDefault();const f=new FormData(e.currentTarget);const payload={username:f.get("username"),password:f.get("password"),role:f.get("role"),botLimit:Number(f.get("botLimit")),permissions:f.getAll("permissions")};msg("accountMsg","Creating account...");try{const d=await api("/api/accounts",{method:"POST",body:JSON.stringify(payload)});msg("accountMsg",`Created ${d.account.username}.`);e.currentTarget.reset();e.currentTarget.querySelectorAll('[name="permissions"]').forEach(x=>x.checked=true);await loadAccounts()}catch(err){msg("accountMsg",err.message,true)}});
$("selectAllPermissions").onclick=()=>$("accountForm").querySelectorAll('[name="permissions"]').forEach(x=>x.checked=true);
$("clearPermissions").onclick=()=>$("accountForm").querySelectorAll('[name="permissions"]').forEach(x=>x.checked=false);
$("botForm").querySelector("button").disabled=false;
$("audioForm").addEventListener("submit",async e=>{e.preventDefault();const fd=new FormData(e.currentTarget);msg("audioMsg","Uploading...");try{await api("/api/upload",{method:"POST",body:fd});e.currentTarget.reset();msg("audioMsg","Audio uploaded.");loadAudio()}catch(err){msg("audioMsg",err.message,true)}});
async function voice(action){
  const bot=$("musicBot").value;if(!bot)throw Error("Select a bot.");
  if(action==="connect")return api(`/api/bots/${bot}/voice/connect`,{method:"POST",body:JSON.stringify({guildId:$("musicGuild").value,channelId:$("musicChannel").value})});
  if(action==="play")return api(`/api/bots/${bot}/voice/play`,{method:"POST",body:JSON.stringify({fileId:$("audioSelect").value})});
  if(action==="disconnect")return api(`/api/bots/${bot}/voice/disconnect`,{method:"POST"});
  return api(`/api/bots/${bot}/voice/control`,{method:"POST",body:JSON.stringify({action})});
}
for(const [id,action] of [["connectVoice","connect"],["playAudio","play"],["pauseAudio","pause"],["resumeAudio","resume"],["stopAudio","stop"],["disconnectVoice","disconnect"]])$(id).onclick=async()=>{msg("playMsg",`${action}...`);try{const d=await voice(action);msg("playMsg",d.playing?`Playing: ${d.playing}`:`${action} successful.`);refreshPlayback()}catch(e){msg("playMsg",e.message,true)}};
async function refreshPlayback(){const b=$("musicBot").value;if(!b)return;try{const d=await api(`/api/bots/${b}/voice/status`);$("playbackStatus").textContent=`Connection: ${d.connected?"connected":"disconnected"} · Playback: ${d.status}${d.track?" · "+d.track:""}`}catch{}}
$("musicBot").addEventListener("change",refreshPlayback);
$("loadGuilds").onclick=async()=>{try{const d=await api(`/api/bots/${$("serverBot").value}/guilds`);$("guildSelect").innerHTML="";d.guilds.forEach(g=>{const o=document.createElement("option");o.value=g.id;o.textContent=g.name;$("guildSelect").append(o)})}catch(e){$("channelList").textContent=e.message}};
$("loadChannels").onclick=async()=>{try{const d=await api(`/api/bots/${$("serverBot").value}/guilds/${$("guildSelect").value}/channels`);$("channelList").innerHTML=d.channels.map(c=>`<div class="item"><div><strong>${escapeHtml(c.name)}</strong><small>${c.type===2||c.type===13?"Voice":"Text"} · ${c.id}</small></div></div>`).join("")}catch(e){$("channelList").textContent=e.message}};
$("sendAnnouncement").onclick=async()=>{try{const d=await api(`/api/bots/${$("announceBot").value}/announce`,{method:"POST",body:JSON.stringify({channelId:$("announceChannel").value,message:$("announceText").value})});msg("announceMsg","Announcement sent successfully.")}catch(e){msg("announceMsg",e.message,true)}};
$("saveStatus").onclick=async()=>{try{if(!selectedBots.size)throw Error("Select at least one bot in Bot Manager.");const d=await api("/api/bots/status/bulk",{method:"POST",body:JSON.stringify({botIds:[...selectedBots],text:$("statusText").value})});msg("statusMsg",`Updated ${d.updated} of ${d.requested} bots.`)}catch(e){msg("statusMsg",e.message,true)}};
$("youtubeForm").addEventListener("submit",async e=>{e.preventDefault();const url=$("youtubeUrl").value;msg("youtubeMsg","Loading preview...");$("youtubePreview").classList.add("hidden");try{const d=await api(`/api/youtube/preview?url=${encodeURIComponent(url)}`);$("youtubePreview").innerHTML=`<iframe src="${d.embed}" title="YouTube preview" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe><div><h4>${escapeHtml(d.title)}</h4><p class="muted">${escapeHtml(d.author)}</p><a href="https://www.youtube.com/watch?v=${d.id}" target="_blank" rel="noopener noreferrer">Open on YouTube</a></div>`;$("youtubePreview").classList.remove("hidden");msg("youtubeMsg","Preview loaded. This is not Discord voice playback.")}catch(err){msg("youtubeMsg",err.message,true)}});
boot();
