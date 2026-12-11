const $=s=>document.querySelector(s);let token=localStorage.getItem("dekal_token"),user=null,current=null,tab="login",guestHistory=[],busy=false,timer,voiceActive=false,recognition=null,voiceRestart=false;
function api(url,opts={}){return fetch(url,{...opts,headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...(opts.headers||{})}}).then(async r=>{let d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||"Erreur");return d})}
function note(t){let n=$("#notice");n.textContent=t;n.classList.add("show");clearTimeout(timer);timer=setTimeout(()=>n.classList.remove("show"),2800)}
function authOpen(t="login"){tab=t;$("#authModal").hidden=false;document.querySelectorAll("[data-tab]").forEach(b=>b.classList.toggle("active",b.dataset.tab===t));$("#nameWrap").hidden=t!=="register";$("#authSubmit").textContent=t==="login"?"Se connecter":"Créer mon compte";$("#authError").textContent=""}
function authClose(){$("#authModal").hidden=true}
function guest(){token=null;user=null;current=null;guestHistory=[];$("#guestLabel").hidden=false;$("#accountBtn").textContent="Se connecter";$("#topAccountBtn").textContent="Se connecter";$("#chatList").innerHTML="";$("#messages").innerHTML="";$("#welcome").hidden=false}
function logged(u){user=u;$("#guestLabel").hidden=true;$("#accountBtn").textContent=u.name||"Mon compte";$("#topAccountBtn").textContent="Mon compte";loadChats().catch(e=>note(e.message))}
async function loadChats(){if(!token)return;let d=await api("/api/conversations");$("#chatList").innerHTML="";d.conversations.forEach(c=>{let b=document.createElement("button");b.textContent=c.title;b.className=c.id===current?"selected":"";b.onclick=()=>openChat(c.id);$("#chatList").append(b)});if(!current&&d.conversations[0])await openChat(d.conversations[0].id)}
async function openChat(id){current=id;let d=await api("/api/conversations/"+id);$("#messages").innerHTML="";$("#welcome").hidden=!!d.messages.length;d.messages.forEach(add);await loadChats();$("#chat").scrollTop=$("#chat").scrollHeight;sidebarClose()}
async function newChat(){if(token){let d=await api("/api/conversations",{method:"POST",body:JSON.stringify({})});current=d.conversation.id;await loadChats()}else{current=null;guestHistory=[]}$("#messages").innerHTML="";$("#welcome").hidden=false;$("#chat").scrollTop=0;sidebarClose()}
function renderMarkdown(target,source){
 const esc=s=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
 let text=String(source??"").replace(/\r\n?/g,"\n");
 const blocks=[];
 text=text.replace(/```([\w+-]*)\n([\s\S]*?)```/g,(_,lang,code)=>{const i=blocks.length;blocks.push({lang,code});return "\n@@CODE"+i+"@@\n";});
 const inline=s=>esc(s)
 .replace(/`([^`\n]+)`/g,'<code>$1</code>')
 .replace(/\*\*(.+?)\*\*/g,"<strong>$1</strong>")
 .replace(/__(.+?)__/g,"<strong>$1</strong>")
 .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g,"$1<em>$2</em>")
 .replace(/(^|[^_])_([^_\n]+)_(?!_)/g,"$1<em>$2</em>")
 .replace(/~~(.+?)~~/g,"<del>$1</del>")
 .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,'<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
 const lines=text.split("\n");let html="",para=[],list=null;
 const flush=()=>{if(para.length){html+="<p>"+para.map(inline).join("<br>")+"</p>";para=[]}};
 const closeList=()=>{if(list){html+=list==="ul"?"</ul>":"</ol>";list=null}};
 for(const line of lines){const t=line.trim();let m;
 if(!t){flush();closeList();continue}
 if((m=t.match(/^@@CODE(\d+)@@$/))){flush();closeList();const b=blocks[Number(m[1])];html+='<div class="code-block"><div class="code-head"><span>'+esc(b.lang||"Code")+'</span><button type="button" class="copy-code">Copier</button></div><pre><code>'+esc(b.code.replace(/\n$/,""))+'</code></pre></div>';continue}
 if(/^([-*_])\1\1+$/.test(t)){flush();closeList();html+="<hr>";continue}
 if((m=t.match(/^(#{1,6})\s+(.+)$/))){flush();closeList();const n=m[1].length;html+="<h"+n+">"+inline(m[2])+"</h"+n+">";continue}
 if((m=t.match(/^\s*[-*+]\s+(.+)$/))){flush();if(list!=="ul"){closeList();html+="<ul>";list="ul"}html+="<li>"+inline(m[1])+"</li>";continue}
 if((m=t.match(/^\s*\d+[.)]\s+(.+)$/))){flush();if(list!=="ol"){closeList();html+="<ol>";list="ol"}html+="<li>"+inline(m[1])+"</li>";continue}
 if(t.startsWith("&gt; ")||t.startsWith("> ")){flush();closeList();html+="<blockquote>"+inline(t.replace(/^&gt; |^> /,""))+"</blockquote>";continue}
 closeList();para.push(line);
 }
 flush();closeList();
 html=html.replace(/@@CODE(\d+)@@/g,(_,i)=>{const b=blocks[Number(i)];return '<div class="code-block"><div class="code-head"><span>'+esc(b.lang||"Code")+'</span><button type="button" class="copy-code">Copier</button></div><pre><code>'+esc(b.code.replace(/\n$/,""))+'</code></pre></div>'});
 target.innerHTML=html;
 target.querySelectorAll(".copy-code").forEach(btn=>btn.onclick=()=>{const code=btn.closest(".code-block").querySelector("pre code").textContent;navigator.clipboard?.writeText(code).then(()=>{btn.textContent="Copié";setTimeout(()=>btn.textContent="Copier",1500)}).catch(()=>{btn.textContent="Copie impossible"})});
}
function add(m){let el=document.createElement("div");el.className="message "+m.role;let a=document.createElement("div");a.className="avatar";a.textContent=m.role==="assistant"?"D":(user?.name?.[0]?.toUpperCase()||"V");let c=document.createElement("div"),r=document.createElement("div"),p=document.createElement("div");r.className="role";r.textContent=m.role==="assistant"?"DEKAL IA":"Vous";p.className="message-content";if(m.role==="assistant")renderMarkdown(p,m.content);else p.textContent=m.content;c.append(r,p);el.append(a,c);$("#messages").append(el);return el}
async function send(raw){let text=raw.trim();if(!text||busy)return;busy=true;$("#sendBtn").disabled=true;$("#welcome").hidden=true;add({role:"user",content:text});$("#prompt").value="";$("#prompt").style.height="auto";let wait=add({role:"assistant",content:"Réflexion en cours…"});try{let d;if(token){if(!current){let c=await api("/api/conversations",{method:"POST",body:JSON.stringify({})});current=c.conversation.id}d=await api("/api/chat/"+current,{method:"POST",body:JSON.stringify({message:text})})}else{guestHistory.push({role:"user",content:text});d=await api("/api/guest-chat",{method:"POST",body:JSON.stringify({messages:guestHistory.slice(-20)})});guestHistory.push({role:"assistant",content:d.reply})}wait.remove();add({role:"assistant",content:d.reply});if(voiceActive)speakReply(d.reply);if(token)await loadChats()}catch(e){wait.remove();add({role:"assistant",content:e.message});if(!token&&guestHistory.at(-1)?.role==="user")guestHistory.pop()}finally{busy=false;$("#sendBtn").disabled=false;$("#chat").scrollTop=$("#chat").scrollHeight}}
$("#composer").onsubmit=e=>{e.preventDefault();send($("#prompt").value)};$("#prompt").oninput=e=>{e.target.style.height="auto";e.target.style.height=Math.min(e.target.scrollHeight,180)+"px"};$("#prompt").onkeydown=e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();$("#composer").requestSubmit()}};
document.querySelectorAll("[data-prompt]").forEach(b=>b.onclick=()=>send(b.dataset.prompt));$("#newChat").onclick=()=>newChat().catch(e=>note(e.message));
$("#accountBtn").onclick=()=>token?note("Connecté : "+(user?.name||"utilisateur")):authOpen();$("#topAccountBtn").onclick=()=>token?note("Connecté : "+(user?.name||"utilisateur")):authOpen();$("#closeAuth").onclick=authClose;$("#continueGuest").onclick=authClose;document.querySelectorAll("[data-close]").forEach(b=>b.onclick=authClose);document.querySelectorAll("[data-tab]").forEach(b=>b.onclick=()=>authOpen(b.dataset.tab));
$("#authForm").onsubmit=async e=>{e.preventDefault();let body=Object.fromEntries(new FormData(e.target));try{let d=await api("/api/auth/"+(tab==="login"?"login":"register"),{method:"POST",body:JSON.stringify(body)});token=d.token;user=d.user;localStorage.setItem("dekal_token",token);authClose();guestHistory=[];$("#messages").innerHTML="";$("#welcome").hidden=false;logged(user);note("Connexion réussie.")}catch(err){$("#authError").textContent=err.message}};
$("#plusBtn").onclick=()=>$("#attachMenu").hidden=!$("#attachMenu").hidden;document.querySelectorAll("[data-feature]").forEach(b=>b.onclick=()=>{let f=b.dataset.feature;$("#attachMenu").hidden=true;if(!token)authOpen();else note("L'envoi de "+f+" sera activé dans une prochaine mise à jour.")});
function voiceSupported(){return !!(window.SpeechRecognition||window.webkitSpeechRecognition)&&!!window.speechSynthesis}
function setVoiceState(active){voiceActive=active;$("#voiceBtn").classList.toggle("active",active);$("#voiceBtn").innerHTML=active?'<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>':'<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/></svg>';$("#voiceBtn").title=active?"Arrêter la conversation vocale":"Démarrer la conversation vocale"}
function stopVoice(){voiceRestart=false;voiceActive=false;try{recognition?.stop()}catch{};window.speechSynthesis?.cancel();setVoiceState(false)}
function startListening(){if(!voiceActive||busy)return;const SR=window.SpeechRecognition||window.webkitSpeechRecognition;if(!SR){note("La reconnaissance vocale n'est pas disponible dans ce navigateur.");stopVoice();return}
 try{recognition=new SR();recognition.lang="fr-FR";recognition.continuous=false;recognition.interimResults=false;recognition.maxAlternatives=1;
 recognition.onresult=e=>{const spoken=e.results?.[0]?.[0]?.transcript?.trim();if(spoken){$("#prompt").value=spoken;send(spoken)}};
 recognition.onerror=e=>{if(e.error==="not-allowed"||e.error==="service-not-allowed"){note("Autorise le microphone dans les paramètres du navigateur.");stopVoice()}else if(e.error!=="no-speech")note("Problème de microphone : "+e.error)};
 recognition.onend=()=>{if(voiceActive&&!busy&&!window.speechSynthesis.speaking)setTimeout(startListening,450)};
 recognition.start();}catch{note("Impossible de démarrer le microphone.");stopVoice()}}
function speakReply(text){if(!voiceActive)return;window.speechSynthesis.cancel();const utterance=new SpeechSynthesisUtterance(String(text||""));utterance.lang="fr-FR";utterance.rate=1;utterance.pitch=1;utterance.onend=()=>{if(voiceActive)setTimeout(startListening,350)};utterance.onerror=()=>{if(voiceActive)setTimeout(startListening,600)};window.speechSynthesis.speak(utterance)}
$("#voiceBtn").onclick=()=>{if(voiceActive){stopVoice();return}if(!voiceSupported()){note("La conversation vocale nécessite un navigateur compatible, comme Chrome sur Android.");return}setVoiceState(true);note("Conversation vocale activée. Parle après le bip ou lorsque le micro est prêt.");startListening()};
function sidebarClose(){$("#sidebar").classList.remove("open");$("#shade").classList.remove("show")}$("#menuBtn").onclick=()=>{$("#sidebar").classList.add("open");$("#shade").classList.add("show")};$("#shade").onclick=sidebarClose;
async function boot(){if(!token){guest();return}try{let d=await api("/api/me");logged(d.user)}catch{localStorage.removeItem("dekal_token");guest()}}boot();