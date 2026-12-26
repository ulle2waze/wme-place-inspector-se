// ==UserScript==
// @name         WME Place Inspector SE
// @namespace    https://www.waze.com/editor
// @version      0.18.46
// @description  Granskar platser i Waze Map Editor med ChatGPT och Gemini i tillfälliga chattar. Sparandet i WME görs alltid manuellt.
// @author       ulle2waze
// @homepageURL  https://github.com/ulle2waze/wme-place-inspector-se
// @supportURL   https://github.com/ulle2waze/wme-place-inspector-se/issues
// @updateURL    https://raw.githubusercontent.com/ulle2waze/wme-place-inspector-se/main/WME_Place_Inspector_SE.user.js
// @downloadURL  https://raw.githubusercontent.com/ulle2waze/wme-place-inspector-se/main/WME_Place_Inspector_SE.user.js
// @match        https://www.waze.com/editor*
// @match        https://www.waze.com/*/editor*
// @match        https://chatgpt.com/*
// @match        https://gemini.google.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        unsafeWindow
// @grant        GM_setValue
// @grant        GM_listValues
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_setClipboard
// @grant        GM_openInTab
// @grant        GM_removeValueChangeListener
// @grant        GM_addValueChangeListener
// @connect      nominatim.openstreetmap.org
// @connect      raw.githubusercontent.com
// @connect      workers.dev
// @connect      script.google.com
// @connect      script.googleusercontent.com
// @connect      *
// ==/UserScript==
(() => {
'use strict';

// WPI diagnostics: no prompt, answer, page text or WME field values.
const WPI_DIAG_VERSION='0.18.46';
// Delade nycklar mellan WME och WPI:s Gemini-flikar.
const WPI_GEMINI_FLOW_KEY='wpi-gemini-flow-v1';
const WPI_GEMINI_FAULT_KEY='wpi-gemini-test-skip-clicks';
// Antal Gemini-laddningar i rad, över alla jobb, där klicket på tillfällig chatt eller
// Skicka inte togs emot. Vid 3 i rad stoppas jobben som ännu inte skickat någon fråga:
// i 0.17.13 tog Gemini sedan inte emot ett enda klick på över fyra minuter.
const WPI_GEMINI_IGNORED_KEY='wpi-gemini-ignored-v1';
// Sätts av en ChatGPT-flik som ser inloggningssidan. WME stoppar då GPT-jobb som ännu
// inte skickat sin fråga, i stället för att varje jobb väntar ut 30 s plus ett omförsök.
const WPI_CHATGPT_LOGGED_OUT_KEY='wpi-chatgpt-logged-out-v1';
// När GPT-flikar får öppnas medan Gemini arbetar (Diagnostik): när alla Gemini-frågor
// tagits emot (standard sedan 0.17.22), när Geminis svar är klara, eller plats för plats
// (0.17.25, test): GPT startar när den egna platsens Gemini-fråga är mottagen, och Gemini
// väntar med sina klick medan en ChatGPT-flik startar. Läget "samtidigt" (0.17.21 och
// 0.17.27) är borttaget: Geminis klick på Skicka missades i 6 av 13 fall när ChatGPT-sidor
// laddade samtidigt, mot 2 av 194 annars. Klicket på tillfällig chatt kräver i stället en
// nyss laddad Gemini-sida (se gemini-fresh-reload).
const WPI_GPT_START_KEY='wpi-gpt-start-v1';
// Tar bekräftelsen av Geminis tillfälliga chatt 2 s eller mer tar Gemini oftast inte emot
// klicket på Skicka: 7 av 9 sådana sändningar misslyckades i loggarna från 0.17.10–0.18.2,
// mot 1 av 131 vid snabbare bekräftelse. Fliken laddas då om innan frågan fylls i (0.18.3).
const WPI_GEMINI_SLOW_TEMPORARY_MS=2000;
const wpiGptStartMode=()=>{
 let value='after-question';
 try{value=GM_getValue(WPI_GPT_START_KEY,'after-question');}catch(_){}
 return ['after-answer','per-place'].includes(value)?value:'after-question';
};
// Antal GPT-flikar som öppnats men ännu inte skickat sin fråga. Gemini klickar och skickar
// inte under tiden.
const WPI_GPT_STARTING_KEY='wpi-gpt-starting-v1';
// Varje WME-flik har en egen räknare (nyckeln följd av ':' och flikens id, 0.17.31). Förut
// delade alla WME-flikar en nyckel, och en flik som blev klar kunde skriva noll över en annan
// fliks pågående GPT-start. Gemini summerar räknare som uppdaterats de senaste 20 s; WME-
// flikens timer har i loggarna kommit upp till 11 s för sent. Den gamla nyckeln räknas med
// för WME-flikar som kör en äldre version.
const gptStartupsRunningTotal=()=>{
 let keys=[];
 try{keys=GM_listValues();}catch(_){}
 let total=0;
 const now=Date.now();
 for(const key of [WPI_GPT_STARTING_KEY,...keys.filter(key=>key.startsWith(WPI_GPT_STARTING_KEY+':'))]){
  let value=null;
  try{value=GM_getValue(key,null);}catch(_){}
  if(Number(value?.count)>0&&now-Number(value.at)<20000)total+=Number(value.count);
 }
 return total;
};
const WPI_CHATGPT_LOGGED_OUT_MESSAGE='ChatGPT är utloggat. Logga in i ChatGPT och starta om GPT-granskningen.';
const WPI_GEMINI_IGNORED_LIMIT=3;
const WPI_GEMINI_IGNORED_MESSAGE='Gemini tar inte emot WPI:s klick just nu. Starta om Gemini-granskningen om en stund.';
// Sätts av en AI-flik som ser ett meddelande om nådd användningsgräns (0.18.1). WME stoppar
// då den AI:ns jobb som ännu inte skickat sin fråga; den andra AI:n fortsätter.
const WPI_GEMINI_LIMIT_KEY='wpi-gemini-usage-limit-v1';
const WPI_CHATGPT_LIMIT_KEY='wpi-chatgpt-usage-limit-v1';
const WPI_GEMINI_LIMIT_MESSAGE='Gemini har nått sin användningsgräns. Vänta tills gränsen återställs, eller granska med GPT.';
// 0.18.46: ChatGPT stoppas tidigt när chatten visar ett fel, eller när varken svar eller pågående
// svar har synts på 60 s efter att frågan skickades. I loggarna 21 dec (0.18.17–0.18.41) kom alla
// svar som väntade på synlig flik inom 13 s, och alla sändningar bekräftades med pågående svar.
const WPI_CHATGPT_ERROR_MESSAGE='ChatGPT visade ett felmeddelande i chatten.';
const WPI_CHATGPT_STALLED_MESSAGE='ChatGPT slutade utan att ge något svar.';
const WPI_CHATGPT_STALL_MS=60000;
// 0.18.46: används bara en AI-tjänst och den inte svarar eller ger ett svagt svar, startar den
// andra automatiskt, en gång per plats. Kryssrutan Byt AI vid fel i kartöversikten, på som standard.
const WPI_AI_FALLBACK_KEY='wpi-ai-fallback-v1';
const wpiAiFallbackEnabled=()=>{try{return GM_getValue(WPI_AI_FALLBACK_KEY,true)!==false;}catch(_){return true;}};
const WPI_CHATGPT_LIMIT_MESSAGE='ChatGPT har nått sin användningsgräns. Vänta tills gränsen återställs, eller granska med Gemini.';
// Gemini avstår ibland från webbsökning och svarar utan källor: i 0.18.0 vartannat svar
// (6–9 s, under 1 120 tecken). WPI frågar då om en gång i en ny tillfällig chatt (0.18.1).
const WPI_GEMINI_NO_SOURCES_MESSAGE='Gemini gav inga källor, inte heller i en ny chatt. Kontrollera Geminis förslag extra noga eller jämför med ChatGPT.';
// 0.18.37: Gemini skriver själv att webbsökningen inte gick. Ett nytt försök hjälpte inte en enda
// gång 20 dec 2026 (sju försök), så WPI importerar direkt och säger det.
// 0.18.38: ett Gemini-svar utan källor godtas först 30 s efter frågan, ifall Gemini söker vidare.
// 0.18.39: Gemini ändrade aldrig ett svar i loggen 21 dec (nio jobb, en version var). Väntan är
// 10 s och hoppas över när Gemini själv skriver att webbsökningen inte gick.
const GEMINI_WEAK_ANSWER_WAIT_MS=10000;
const WPI_GEMINI_NO_SEARCH_MESSAGE='Gemini kunde inte söka på webben och gav inga källor. Jämför med ChatGPT.';
const geminiSaysSearchFailed=summary=>/webbs[öo]k\w*[^.]{0,60}(kunde\s+inte|inte\s+(genomf|utf|möjlig|tillgänglig|kunnat)|misslyck|ej\s+möjlig|systembegränsning)|(kunde\s+inte|kan\s+inte|inte\s+kunnat)\s+(söka|genomföra\s+(en\s+)?(webb)?sökning)/i.test(String(summary??''));
const WPI_SOURCE_HINT_MESSAGE='Adressen i Officiell butikssida kan inte användas. Skriv till exempel https://exempel.se eller töm fältet.';
// En ChatGPT-flik som stängs mitt i en granskning (0.18.3). Före 0.18.3 väntade WME tills
// granskningen stoppades för hand eller efter 10 minuter.
const WPI_CHATGPT_TAB_CLOSED_MESSAGE='ChatGPT-fliken stängdes innan svaret kom. Starta om GPT-granskningen.';
// Känner igen ett meddelande om nådd användningsgräns. Bara text utan JSON prövas, så ett
// vanligt WPI-svar kan inte ge falsklarm. Returnerar ordet som matchade, för loggen.
const wpiUsageLimitWord=text=>{
 const value=String(text||'').replace(/\s+/g,' ').trim();
 if(!value||value.length>3000||value.includes('{'))return '';
 const match=value.match(/användningsgräns|gränsen för|daily limit|usage limit|usage cap|rate limit|message limit|quota|kvot|\blimit\b|\bgräns\b/i);
 if(!match)return '';
 if(!/nått|nådd|nåtts|uppnått|reached|\bhit\b|exceeded|överskr|återställs|\bresets?\b|try again|försök igen|uppgradera|upgrade/i.test(value))return '';
 return match[0].toLowerCase();
};
// Meddelanden som kräver att användaren gör något visas i rött (0.17.32).
const WPI_ALERT_COLOR='#b42318';
// Flytt med radering där raderingen inte gick (0.18.7).
const WPI_MOVE_DELETE_FAILED_MESSAGE='Den gamla platsen kunde inte raderas.';
const wpiIsAlert=text=>{
 const value=String(text||'');
 return value.includes('ChatGPT är utloggat')||value.includes(WPI_GEMINI_IGNORED_MESSAGE)||
  value.includes(WPI_GEMINI_LIMIT_MESSAGE)||value.includes(WPI_CHATGPT_LIMIT_MESSAGE)||
  value.includes(WPI_GEMINI_NO_SOURCES_MESSAGE)||value.includes(WPI_SOURCE_HINT_MESSAGE)||
  value.includes(WPI_CHATGPT_TAB_CLOSED_MESSAGE)||value.includes(WPI_MOVE_DELETE_FAILED_MESSAGE);
};
const wpiShowText=(element,text)=>{
 if(!element)return;
 element.textContent=text;
 const alert=wpiIsAlert(text);
 if(element.dataset.wpiBaseColor===undefined)element.dataset.wpiBaseColor=element.style.color||'';
 element.style.color=alert?WPI_ALERT_COLOR:element.dataset.wpiBaseColor;
 element.style.fontWeight=alert?'bold':'';
};
const WPI_DIAG_PREFIX='wpi-gpt-diagnostics-v1:';
const wpiDiagSource=location.hostname==='chatgpt.com'?'ChatGPT':location.hostname==='gemini.google.com'?'Gemini':'WME';
const wpiDiagStarted=Date.now();
const wpiDiagId=wpiDiagSource+'-'+wpiDiagStarted.toString(36)+'-'+Math.random().toString(36).slice(2,8);
const wpiDiagKey=WPI_DIAG_PREFIX+wpiDiagId;
let wpiDiagToken='';
let wpiDiagSeq=0;
let wpiDiagEvents=[];
const wpiDiagEnabled=()=>wpiDiagSource==='WME'||
 /[?&]wpi_worker=1(?:&|#|$)/.test(location.search)||!!wpiDiagToken;
const wpiDiag=(event,details={},token=wpiDiagToken)=>{
 if(!wpiDiagEnabled())return;
 try{
  const at=Date.now();
  wpiDiagEvents.push({at,seq:++wpiDiagSeq,token:String(token||''),event,
   visible:document.visibilityState|| (document.hidden?'hidden':'visible'),
   focused:!!document.hasFocus?.(),sinceTabStartMs:at-wpiDiagStarted,details});
  // WME-fliken samlar alla jobbs händelser och fick före 0.18.3 bara plats för 10–17 minuter.
  wpiDiagEvents=wpiDiagEvents.slice(-(wpiDiagSource==='WME'?800:300));
  GM_setValue(wpiDiagKey,{version:WPI_DIAG_VERSION,source:wpiDiagSource,
   tab:wpiDiagId,updatedAt:at,events:wpiDiagEvents});
 }catch(_){}
};
const wpiDiagRead=()=>{
 let partial=false,keys=[];
 try{keys=GM_listValues().filter(k=>k.startsWith(WPI_DIAG_PREFIX));}
 catch(_){keys=[wpiDiagKey];partial=true;}
 const streams=[];
 for(const key of keys){
  try{
   const stream=GM_getValue(key,null);
   if(!Array.isArray(stream?.events))continue;
   streams.push(stream);
  }catch(_){partial=true;}
 }
 return {streams,partial};
};
// Flikloggar med jobb behålls före loggar från flikar utan jobb. WME-flikar i andra
// fönster loggar timerhändelser hela tiden och trängde i 0.17.12 undan Gemini-flikarna.
const wpiDiagPrune=()=>{
 try{
  const {streams}=wpiDiagRead();
  const hasJob=stream=>stream.events.some(event=>event.token);
  const jobs=new Map(streams.map(stream=>[stream,hasJob(stream)]));
  streams.sort((a,b)=>(jobs.get(b)-jobs.get(a))||(Number(b.updatedAt)-Number(a.updatedAt)));
  let idle=0;
  for(const [i,stream] of streams.entries()){
   if(!jobs.get(stream))idle++;
   if(stream.tab!==wpiDiagId && (i>=60 || (!jobs.get(stream)&&idle>10) ||
      Date.now()-Number(stream.updatedAt)>7*86400000))
    GM_deleteValue(WPI_DIAG_PREFIX+stream.tab);
  }
 }catch(_){}
};
const wpiDiagReport=()=>{
 const {streams,partial}=wpiDiagRead();
 const all=streams.flatMap(stream=>stream.events.map(e=>({...e,source:stream.source,tab:stream.tab,version:stream.version})))
  .sort((a,b)=>a.at-b.at||a.seq-b.seq).slice(-3000);
 const starts=new Map();
 for(const e of all)if(e.token && !starts.has(e.token))starts.set(e.token,e.at);
 return [
  'WPI AI-DIAGNOSTIK v'+WPI_DIAG_VERSION,
  'Exporterad (UTC): '+new Date().toISOString(),
  'Klockslag nedan: Europe/Stockholm. Tider hämtas från datorns klocka.',
  'Gemini-källor kan visas som domän och sökväg. Frågeparametrar, fragment och sidtext ingår inte.',
  'Delad fliklagring: '+(partial?'OFULLSTÄNDIG – endast tillgängliga flikar':'OK'),
  'Flikloggar: '+streams.length+'; händelser: '+all.length,
  'Tid sedan första loggade händelsen för respektive jobb anges som +ms.',
  '',
  ...all.map(e=>{
   const time=new Date(e.at).toLocaleString('sv-SE',{timeZone:'Europe/Stockholm',hour12:false})+'.'+String(e.at%1000).padStart(3,'0');
   const elapsed=e.token?' +'+(e.at-starts.get(e.token))+'ms':'';
   return time+elapsed+' ['+e.source+' '+e.tab+' v'+e.version+'] '+
    'jobb='+(e.token||'-')+' '+e.event+' synlighet='+e.visible+' fokus='+e.focused+' '+JSON.stringify(e.details);
  })
 ].join('\n');
};
document.addEventListener('visibilitychange',()=>wpiDiag('visibilitychange'));
window.addEventListener('focus',()=>wpiDiag('focus'));
window.addEventListener('blur',()=>wpiDiag('blur'));
window.addEventListener('pagehide',()=>wpiDiag('pagehide'));
window.addEventListener('pageshow',event=>wpiDiag('pageshow',{fromCache:!!event.persisted}));
document.addEventListener('freeze',()=>wpiDiag('freeze'));
document.addEventListener('resume',()=>wpiDiag('resume'));
if(wpiDiagEnabled()){
 wpiDiag('script-start',{readyState:document.readyState,wasDiscarded:!!document.wasDiscarded,
  route:location.pathname==='/'?'home':location.pathname.startsWith('/c/')?'conversation':'other'});
 wpiDiagPrune();
}


// ---------------------------------------------------------------------------
// WPI → ChatGPT one-click bridge
// Runs only in the ChatGPT tab opened by WPI. It receives the generated prompt
// through Tampermonkey's shared userscript storage, inserts it in the composer
// and presses Send.
// ---------------------------------------------------------------------------

const requiredCheckFields=['Namn','Kategori','Gatunamn','Husnummer','Ort','Beskrivning',
 'Webbplats','Telefon','Services','Öppettider'];

const isBusinessChangeValue=value=>/^(?:bytt namn|möjligt namnbyte|tillfälligt stängd|permanent stängd|möjligen stängd|flyttad|ny verksamhet på adressen)$/i.test(String(value??'').trim());
const isBusinessChangeReview=(checks,placeName)=>{
 const status=checks.find(row=>row?.field==='Verksamhetsstatus');
 if(status?.status==='MANUELL KONTROLL'&&isBusinessChangeValue(status.suggestedValue))return true;
 const name=checks.find(row=>row?.field==='Namn');
 return !!String(placeName??'').trim()&&!!name&&['AVVIKER','MANUELL KONTROLL'].includes(name.status)&&
  typeof name.suggestedValue==='string'&&!!name.suggestedValue.trim()&&
  name.suggestedValue.trim()!==String(placeName??'').trim()&&Array.isArray(name.sources)&&name.sources.length>0;
};
const unreportedCheck=(field,wmeValues)=>({
 field,status:'MANUELL KONTROLL',wmeValue:wmeValues?.[field]??'',suggestedValue:'',
 explanation:'Fältet saknades i AI-svaret.',sources:[]
});

// Dubblerade kontrollrader (0.18.11). ChatGPT skrev ibland två rader för samma fält, till
// exempel en Services-rad med källbelagda services och en med det som talar emot profilen.
// Före 0.18.11 stoppades hela svaret med "Dubblerad kontrollrad". Nu slås raderna ihop:
// Services får alla föreslagna services, andra fält ett förslag och vid olika förslag
// MANUELL KONTROLL med det andra förslaget i förklaringen. Ändrar listan på plats.
const wpiLoggedDuplicateMerges=new Set();
const mergeDuplicateCheckRows=(checks,placeId)=>{
 const groups=new Map();
 for(const check of checks){
  if(!groups.has(check.field))groups.set(check.field,[]);
  groups.get(check.field).push(check);
 }
 if(groups.size===checks.length)return checks;
 const merged=[];
 for(const [field,rows] of groups){
  if(rows.length===1){merged.push(rows[0]);continue;}
  const first=rows[0];
  const sources=[];
  for(const source of rows.flatMap(row=>row.sources))if(!sources.some(item=>item.url===source.url))sources.push(source);
  const explanations=[...new Set(rows.map(row=>String(row.explanation||'').trim()).filter(Boolean))];
  const proposals=rows.filter(row=>String(row.suggestedValue||'').trim());
  let status=(proposals[0]||first).status,suggestedValue=proposals[0]?String(proposals[0].suggestedValue).trim():'';
  if(field==='Services'){
   const values=[];
   for(const value of proposals.flatMap(row=>String(row.suggestedValue).split(',')).map(value=>value.trim()).filter(Boolean))
    if(!values.some(item=>item.toLowerCase()===value.toLowerCase()))values.push(value);
   suggestedValue=values.join(', ');
  }else{
   const others=[...new Set(proposals.map(row=>String(row.suggestedValue).trim()))].filter(value=>value!==suggestedValue);
   if(others.length){
    status='MANUELL KONTROLL';
    explanations.push('Svaret hade också förslaget '+others.join(' / ')+'.');
   }
  }
  merged.push({...first,status,suggestedValue,explanation:explanations.join(' '),sources});
  const key=String(placeId)+'|'+field+'|'+rows.length;
  if(!wpiLoggedDuplicateMerges.has(key)){
   wpiLoggedDuplicateMerges.add(key);
   wpiDiag('duplicate-check-merged',{field,rows:rows.length,statuses:rows.map(row=>row.status),conflict:status==='MANUELL KONTROLL'&&field!=='Services'&&proposals.length>1});
  }
 }
 checks.splice(0,checks.length,...merged);
 return checks;
};

// Expand the compact transport format into the existing WPI import schema.
const expandCompactWpiAnswer=(data,wmeValues)=>{
 const localValues=data?.schemaVersion==='wpi-ai-0.7';
 if(!localValues&&data?.schemaVersion!=='wpi-ai-0.6'){
  if(data?.schemaVersion!=='wpi-ai-0.5'||!Array.isArray(data.checks)||
     !isBusinessChangeReview(data.checks,data.placeName))return data;
  const missing=requiredCheckFields.filter(field=>!data.checks.some(row=>row?.field===field));
  return missing.length?{...data,checks:[...data.checks,...missing.map(field=>unreportedCheck(field,wmeValues))]}:data;
 }
 const statusLabels={
  OK:'ÖVERENSSTÄMMER',AV:'AVVIKER',SA:'SAKNAS I WME',
  OV:'KAN INTE VERIFIERAS',MK:'MANUELL KONTROLL'
 };

 if(!Array.isArray(data.sources)||data.sources.length>100||
    !Array.isArray(data.checks)||data.checks.length>50)
  throw Error('Ogiltig källista eller kontrollista i kompakt AI-svar.');
 const sources=data.sources.map((source,index)=>{
  if(!Array.isArray(source)||source.length!==2||typeof source[0]!=='string'||
     typeof source[1]!=='string'||!/^https:\/\//i.test(source[1]))
   throw Error('Källa '+index+' ska innehålla en titel och en HTTPS-adress.');
  return {title:source[0],url:source[1]};
 });
 const resolveSources=ids=>{
  if(!Array.isArray(ids))throw Error('Ogiltigt käll-ID i kompakt AI-svar: käll-ID ska vara en lista.');
  // Felmeddelandet visar ID och antal källor, så att loggen och en eventuell rättningsfråga
  // visar om modellen t.ex. räknat källorna från 1 i stället för från 0.
  const bad=ids.find(id=>!(Number.isInteger(id)&&id>=0&&id<sources.length));
  if(bad!==undefined)throw Error('Ogiltigt käll-ID i kompakt AI-svar: '+String(JSON.stringify(bad)).slice(0,20)+
   ' (svaret har '+sources.length+' källor, numrerade 0–'+Math.max(sources.length-1,0)+').');
  return [...new Set(ids)].map(id=>sources[id]);
 };
 const seen=new Set();
 const checks=data.checks.map((originalRow,index)=>{
  const row=Array.isArray(originalRow)?[...originalRow]:originalRow;
  // In 0.7 a model can omit an empty text slot before the source IDs.
  // SA/AV require a proposal; OK/OV reserve that slot for an empty string.
  if(localValues&&Array.isArray(row)&&row.length===4&&typeof row[2]==='string'&&Array.isArray(row[3])){
   const [field,status,text]=row;
   if(status==='OK'||status==='OV')row.splice(2,0,'');
   else if(['SA','AV'].includes(status)&&text.trim())row.splice(3,0,'');
   else if(status==='MK'){
    const section=field==='Beskrivning'?data.descriptionSuggestion:field==='Kategori'?data.categorySuggestion:
     field==='Öppettider'?data.verifiedOpeningHours:null;
    const isProposal=(field==='Verksamhetsstatus'&&isBusinessChangeValue(text))||
     (Array.isArray(section)&&section[0]===text);
    // Preserve ambiguous text as a review note, outside the writable proposal.
    row.splice(isProposal?3:2,0,'');
   }
  }
  // Gemini skriver ibland Services-förslaget som ["Bokning"] trots att det
  // kompakta formatet kräver en sträng. Normalisera en enkel lista här.
  if(localValues&&Array.isArray(row)&&Array.isArray(row[2])&&
     row[2].every(value=>['string','number'].includes(typeof value))){
   row[2]=row[2].map(String).map(value=>value.trim()).filter(Boolean).join(', ');
  }
  const stringCount=localValues?4:5;
  // 0.18.34: förklaringen (och förslaget i det långa formatet) kan också komma som lista, till
  // exempel [] i stället för "". Källistan sist i raden rörs inte.
  if(Array.isArray(row)&&row.length===stringCount+1){
   for(let position=2;position<stringCount;position++){
    const value=row[position];
    if(Array.isArray(value)&&value.every(item=>['string','number'].includes(typeof item)))
     row[position]=value.map(String).map(item=>item.trim()).filter(Boolean).join(position===stringCount-1?' ':', ');
   }
  }
  if(!Array.isArray(row)||row.length!==stringCount+1||
     !row.slice(0,stringCount).every(value=>typeof value==='string')){
   const error=Error('Ogiltigt format på kontrollrad '+(index+1)+'.');
   // Endast formen loggas: fältnamn och statuskod ur WPI:s egen lista, övrig text maskerad.
   const mask=value=>typeof value==='string'?value.replace(/\p{L}/gu,'a').replace(/\p{N}/gu,'9').slice(0,12):
    Array.isArray(value)?value.map(mask):typeof value==='number'?9:value;
   const shown=Array.isArray(originalRow)?originalRow.map((value,position)=>
    (position===0&&requiredCheckFields.includes(value))||(position===1&&Object.hasOwn(statusLabels,value))?value:mask(value)):mask(originalRow);
   error.rowShape='kontrollrad '+(index+1)+': '+JSON.stringify(shown).slice(0,120);
   throw error;
  }
  const [field,status]=row;
  if(!Object.hasOwn(statusLabels,status))throw Error('Ogiltig status på kontrollrad '+(index+1)+'.');
  const [suggestedValue,explanation,ids]=row.slice(stringCount-2);
  const wmeValue=localValues?(Object.hasOwn(wmeValues||{},field)?wmeValues[field]:''):row[2];
  seen.add(field);
  return {field,status:statusLabels[status],wmeValue,suggestedValue,explanation,sources:resolveSources(ids)};
 });
 mergeDuplicateCheckRows(checks,data.placeId);
 const changeReview=isBusinessChangeReview(checks,data.placeName);
 const missing=requiredCheckFields.filter(field=>!seen.has(field));
 if(missing.length){
  if(!changeReview)throw Error('Kontrollfält saknas ('+missing.join(', ')+').');
  checks.push(...missing.map(field=>unreportedCheck(field,wmeValues)));
 }
 // Äldre eller felskrivna AI-svar kan lägga transportordet "rad" i själva
 // kontrollförslaget. Visa aldrig internhänvisningen för användaren.
 for(const check of checks){
  if(check.suggestedValue.trim().toLowerCase()!=='rad')continue;
  const section=check.field==='Öppettider'?data.verifiedOpeningHours:
   check.field==='Beskrivning'?data.descriptionSuggestion:null;
  const sectionValue=Array.isArray(section)&&typeof section[0]==='string'&&section[0].trim().toLowerCase()!=='rad'
   ?section[0].trim():'';
  check.suggestedValue=sectionValue;
  if(!sectionValue&&['AVVIKER','SAKNAS I WME'].includes(check.status)){
   check.status='MANUELL KONTROLL';
   check.explanation=check.explanation||'AI-svaret saknade själva förslagsvärdet.';
  }
 }
 const expandSection=(row,key,section,field,dropWithoutSource=false)=>{
  if(changeReview&&row==null)return {[key]:'',sources:[]};
  if(localValues&&field&&row==='rad'){
   const check=checks.find(item=>item.field===field);
   if(!check?.suggestedValue.trim()||!check.sources.length)
    throw Error('Förslag eller källa saknas på raden för '+field+'.');
   return {[key]:check.suggestedValue,sources:check.sources};
  }
  if(!Array.isArray(row)||row.length!==2||typeof row[0]!=='string')
   throw Error('Ogiltigt format för '+section+'.');
  let refs=resolveSources(row[1]);
  // 0.18.40: verifierade öppettider utan egna käll-ID använder öppettidsradens källor. Gemini
  // lämnade käll-ID tomt tre gånger 21 dec trots källor i svaret, och hela svaret förkastades.
  if(row[0].trim()&&!refs.length&&field==='Öppettider'){
   const check=checks.find(item=>item.field==='Öppettider');
   if(check?.sources?.length)refs=check.sources;
  }
  // Ett kategoriförslag, beskrivningsförslag eller en öppettidskommentar utan källa stryks
  // i stället för att hela svaret förkastas. Kategori och beskrivning kan läggas till
  // manuellt, och en kommentar utan källa slängdes ändå i normaliseringen.
  // 0.18.40: samma sak för verifierade öppettider som saknar källa även på öppettidsraden.
  // De skrivs aldrig till WME utan källa, och det långa formatet strök dem redan.
  if(row[0].trim()&&!refs.length&&dropWithoutSource)return {[key]:'',sources:[]};
  if(row[0].trim()&&!refs.length)throw Error('Käll-ID saknas för '+section+'.');
  return {[key]:row[0],sources:refs};
 };
 const descriptionSuggestion=expandSection(data.descriptionSuggestion,'text','beskrivningsförslaget','Beskrivning',true);
 // Stryktes beskrivningsförslaget får kontrollraden inte visa samma förslag utan källa.
 const descriptionDropped=Array.isArray(data.descriptionSuggestion)&&String(data.descriptionSuggestion[0]||'').trim()&&!descriptionSuggestion.text;
 if(descriptionDropped){
  const check=checks.find(item=>item.field==='Beskrivning');
  if(check&&check.suggestedValue.trim()&&!check.sources.length&&check.status!=='ÖVERENSSTÄMMER'){
   check.status='KAN INTE VERIFIERAS';
   check.suggestedValue='';
   check.explanation='Beskrivningsförslaget saknade källa och togs bort.';
  }
 }
 const verifiedOpeningHours=expandSection(data.verifiedOpeningHours,'value','verifierade öppettider','Öppettider',true);
 const openingHoursDropped=Array.isArray(data.verifiedOpeningHours)&&String(data.verifiedOpeningHours[0]||'').trim()&&!verifiedOpeningHours.value;
 if(openingHoursDropped){
  const check=checks.find(item=>item.field==='Öppettider');
  if(check&&check.suggestedValue.trim()&&!check.sources.length&&check.status!=='ÖVERENSSTÄMMER'){
   check.status='KAN INTE VERIFIERAS';
   check.suggestedValue='';
   check.explanation='Öppettiderna saknade källa och togs bort.';
  }
 }
 return {
  schemaVersion:'wpi-ai-0.5',placeId:data.placeId,placeName:data.placeName,summary:data.summary,checks,
  verifiedOpeningHours,
  categorySuggestion:expandSection(data.categorySuggestion,'text','kategoriförslaget',undefined,true),
  descriptionSuggestion,
  openingHoursNote:expandSection(data.openingHoursNote,'text','öppettidskommentaren',undefined,true)
 };
};

const acceptedStatuses=['ÖVERENSSTÄMMER','AVVIKER','SAKNAS I WME','KAN INTE VERIFIERAS','MANUELL KONTROLL'];

const aiAddressLabel=value=>typeof value==='string'||typeof value==='number'?String(value).trim():
 value&&typeof value.name==='string'?value.name.trim():'';

// Den kopplade Google-platsen (Service providers) visar ofta adressen även när WME saknar
// den. Den ges som stöd för att hitta rätt filial, aldrig som källa.
const googlePlaceHint=r=>r?.googlePlace
 ?'Kopplad Google-plats i WME (ingen källa, endast stöd för att hitta rätt filial): '+r.googlePlace+'. Bekräfta uppgifterna mot källorna.'
 :'';
const identitySearchRules=`SÖKIDENTITET
- Sök först på verksamhetens namn och ort. Använd WME:s gata enbart som stöd när flera träffar behöver skiljas åt. Husnumret får inte begränsa sökningen eller vara ett krav för att acceptera en träff.
- Identifiera rätt verksamhet med samlat stöd från namn, ort, officiell webbplats, telefon och eventuell flyttinformation. WME:s adress kan vara gammal eller felaktig. Blanda inte ihop olika verksamheter eller filialer med samma namn.
- Jämför gata och husnummer först efter att verksamheten identifierats. En annan gata eller ett annat nummer ska inte förkasta övriga uppgifter. Returnera den källbelagda aktuella adressen som ändringsförslag, med en kort kommentar om skillnaden eller en belagd flytt. Om identiteten är osäker, använd manuell kontroll och förklara kort vad som är osäkert. Påstå inte flytt enbart utifrån adresskillnad.`;

const businessStatusRules=`VERKSAMHETSSTATUS
- Kontrollera särskilt om exakt denna filial fortfarande är aktiv, tillfälligt stängd, permanent stängd eller flyttad. Sök vid behov på namn, adress och nedlagd/stängd/flyttad. Avsaknad av hemsida är inte bevis för nedläggning. Blanda inte ihop närliggande filialer.
- Slutför granskningen även vid ett möjligt namnbyte eller en nedläggning. Behåll ursprungligt placeId och placeName och returnera alla kontrollrader. Redovisa bästa källstödda bedömning per fält så att kartredigeraren kan välja vilka uppgifter som ska till WME. Ange sannolika men osäkra uppgifter som MK/MANUELL KONTROLL med förslag, källa och kort orsak. Saknas underlag för en uppgift, använd OV/KAN INTE VERIFIERAS och lämna förslaget tomt.
- Föreslå det aktuella namnet på raden Namn när källorna stöder ett namnbyte. Om en annan verksamhet kan ha tagit över på adressen, ange båda namnen i summary och förklara vilken verksamhet föreslagna kontaktuppgifter och tider avser. En gemensam adress räcker inte för att fastställa ett namnbyte.
- Lägg alltid till kontrollraden Verksamhetsstatus. För Aktiv används OK/ÖVERENSSTÄMMER med tomt förslag. Vid en förändring används MK/MANUELL KONTROLL med lämplig bedömning som förslag. Välj Bytt namn, Möjligt namnbyte, Ny verksamhet på adressen, Flyttad, Tillfälligt stängd, Möjligen stängd eller Permanent stängd. Ange källorna och förklara osäkerheten när uppgifter går isär.
- Permanent stängning måste stödjas av en källa som uttryckligen avser denna plats. Ange om det endast är en karttjänst som uppger stängning eller om källor motsäger varandra. Framtida stängning betyder fortfarande Aktiv fram till stängningsdatumet; ange datumet i förklaringen.
- Bevara verksamhetsstatus från faktasökningen i slutsvaret. Kort förklaring, helst högst 120 tecken, med källa. Äldre öppettider är inte bevis på att en stängd verksamhet fortfarande är aktiv.`;

if(location.hostname==='gemini.google.com'){
 const urlToken=new URLSearchParams(location.search).get('wpi_job');
 if(!urlToken||!/^[a-z0-9]+$/i.test(urlToken))return;
 const JOB_KEY='wpi-gemini-'+urlToken+'-job';

 const chatJob=GM_getValue(JOB_KEY,null);
 if(chatJob?.token===urlToken&&chatJob.transport==='gemini-web-chat'&&chatJob.prompt){
  wpiDiagToken=chatJob.token;
  const base='wpi-gemini-'+chatJob.token;
  const statusKey=base+'-status';
  const jobIsActive=()=>GM_getValue(JOB_KEY,null)?.token===chatJob.token;
  // A hidden tab may receive DOM or storage events long before its next timer.
  let resumeWait=null,waitStarted=0;
  const wake=()=>resumeWait?.();
  const pause=()=>new Promise(resolve=>{
   waitStarted=Date.now();
   const timer=setTimeout(wake,400);
   resumeWait=()=>{resumeWait=null;clearTimeout(timer);resolve();};
  });
  const observer=new MutationObserver(()=>{if(Date.now()-waitStarted>=150)wake();});
  observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,
   attributes:true,attributeFilter:['aria-pressed','aria-checked','data-state','aria-label','disabled','aria-disabled','aria-busy']});
  document.addEventListener('visibilitychange',wake);
  window.addEventListener('focus',wake);
  let wakeListener;
  try{wakeListener=GM_addValueChangeListener(base+'-wake',wake);}catch(_){}
  const visible=element=>!!element?.getClientRects().length&&getComputedStyle(element).visibility!=='hidden';
  const activeButton=button=>visible(button)&&!button.disabled&&button.getAttribute('aria-disabled')!=='true';
  const deepRoots=()=>{
   const roots=[document],seen=new Set(roots);
   for(let index=0;index<roots.length;index++){
    for(const element of roots[index].querySelectorAll('*')){
     if(element.shadowRoot&&!seen.has(element.shadowRoot)){seen.add(element.shadowRoot);roots.push(element.shadowRoot);}
    }
   }
   return roots;
  };
  const deepQueryAll=selector=>deepRoots().flatMap(root=>[...root.querySelectorAll(selector)]);
  const editorSelector=[
   '.ql-editor[contenteditable="true"]','rich-textarea [contenteditable="true"]',
   '[contenteditable="true"][role="textbox"]','[contenteditable="true"][data-placeholder]',
   'textarea[placeholder]','textarea'
  ].join(',');
  const sendSelector='button.send-button,button[class*="send" i],button[aria-label*="Send" i],button[aria-label*="Skicka" i],[role="button"][aria-label*="Send" i],[role="button"][aria-label*="Skicka" i]';
  const generationSelector=[
   'button.stop-button','button[aria-label="Stop response" i]','button[aria-label*="stop generating" i]',
   'button[aria-label^="Stoppa svar" i]','button[aria-label*="stoppa generer" i]',
   'model-response[aria-busy="true"]','model-response [aria-busy="true"]'
  ].join(',');
  const responseInProgress=()=>deepQueryAll(generationSelector).some(activeButton);
  // "model-response [aria-busy]" ligger ofta kvar i dolda flikar efter ett färdigt svar.
  // Stoppknappen och svarets egen aria-busy räknas som säkra tecken på pågående svar.
  const strongGenerationSelector=generationSelector.split(',')
   .filter(selector=>selector!=='model-response [aria-busy="true"]').join(',');
  const responseGenerating=()=>deepQueryAll(strongGenerationSelector).some(activeButton);
  // Diagnos: vilka av WPI:s egna "svarar fortfarande"-selektorer som träffar just nu.
  const activeIndicators=()=>generationSelector.split(',').filter(selector=>deepQueryAll(selector).some(activeButton));
  // 0.18.38: Geminis nya sida (december 2026) har inte de gamla elementen. En synlig stoppknapp
  // känns igen på etikett, titel eller stoppikon, oavsett element och klassnamn.
  const STOP_LABEL_RE=/(^|\s)(stop|stoppa)(\s|$)|stop\s+(response|generating)|stoppa\s+(svar|generer)/i;
  const newPageGenerating=()=>deepQueryAll('button,[role="button"]').some(element=>activeButton(element)&&(
   STOP_LABEL_RE.test(element.getAttribute('aria-label')||'')||STOP_LABEL_RE.test(element.getAttribute('title')||'')||
   !!element.querySelector?.('mat-icon[fonticon="stop"],[data-mat-icon-name="stop"],[data-icon="stop"]')));
  // Felorsak för loggen utan citerad svars- eller sidtext och utan siffror.
  const diagReason=message=>String(message||'').replace(/"[^"]*"/g,'"…"').replace(/'[^']*'/g,"'…'")
   .replace(/\d/g,'#').slice(0,140);
  // En statusrad under sökningen ska inte räknas som faktaunderlag.
  const substantiveDiscovery=text=>String(text||'').length>=150||/https?:\/\/|\|/.test(String(text||''));
  const turnSelector='user-query,model-response';
  const normalizedText=value=>String(value||'').replace(/\s+/g,'');
  // Ett skrivfält med contenteditable läses som text (0.18.22). Ett nytt Gemini-skrivfält kan ha
  // en egen value-egenskap som är tom fast texten står i fältet.
  const readText=element=>String((element?.getAttribute?.('contenteditable')==='true'?
   (element?.innerText??element?.textContent):(element?.value??element?.innerText??element?.textContent))??'').trim();
  // Skrivfältets text (0.18.20). Gemini kan formatera om text i skrivfältet, till exempel göra
  // "- " till punktlistor eller byta tecken, så att den exakta jämförelsen inte stämmer fast hela
  // frågan står där. Godta därför också samma bokstäver och siffror i samma ordning. En kortad
  // eller annan fråga fångas fortfarande.
  const promptLetters=value=>String(value||'').normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
  const editorHolds=(editor,text)=>{
   const shown=readText(editor);
   if(normalizedText(shown)===normalizedText(text))return true;
   const key=promptLetters(text);
   return !!key&&promptLetters(shown)===key;
  };
  // Diagnos utan fråge- eller sidtext: längder, första skillnaden och tecknens kodpunkter.
  const editorDifference=(editor,text,phase,fill)=>{
   const shown=normalizedText(readText(editor)),expected=normalizedText(text);
   const editors=availableEditors();
   let at=0;
   while(at<shown.length&&at<expected.length&&shown[at]===expected[at])at++;
   const code=value=>value?'U+'+value.codePointAt(0).toString(16).toUpperCase().padStart(4,'0'):'';
   wpiDiag('gemini-editor-text-differs',{phase,expectedChars:expected.length,shownChars:shown.length,firstDiffAt:at,
    expectedChar:code(expected[at]),shownChar:code(shown[at]),lettersShown:promptLetters(shown).length,lettersExpected:promptLetters(expected).length,
    // Skrivfältets uppbyggnad (0.18.21), utan text: element, klasser och hur texten fylldes i.
    tag:String(editor?.tagName||'').toLowerCase(),cls:String(editor?.className||'').slice(0,80),
    editable:String(editor?.getAttribute?.('contenteditable')??''),role:String(editor?.getAttribute?.('role')||''),
    connected:!!editor?.isConnected,editors:editors.length,first:editors[0]===editor,
    innerTextChars:String(editor?.innerText??'').length,textContentChars:String(editor?.textContent??'').length,
    children:Number(editor?.childElementCount||0),method:fill?.method||'',execReturned:fill?.execReturned??null,
    attempts:fill?.attempts||'',pasteHandled:fill?.pasteHandled??null,waitedMs:fill?.waitedMs??null,valueChars:editor&&'value' in editor?String(editor.value??'').length:null},chatJob.token);
  };
  const responseText=response=>{
   const content=response.querySelector('message-content,.model-response-text,.markdown')||response;
   return readText(content)||String(content.textContent||'').trim();
  };
  const chatIsEmpty=()=>/^\/(?:u\/\d+\/)?app\/?$/.test(location.pathname)&&!deepQueryAll(turnSelector).length;
  const editorScore=candidate=>{
   const identity=[candidate.getAttribute('aria-label'),candidate.getAttribute('data-placeholder'),
    candidate.getAttribute('placeholder')].filter(Boolean).join(' ');
   return (/prompt|fråga gemini|ask gemini/i.test(identity)?1000:0)+
    (candidate.matches?.('.ql-editor')?100:0)+(candidate.isContentEditable?20:0)+
    Math.round(candidate.getBoundingClientRect().top/100);
  };
  const availableEditors=()=>[...new Set(deepQueryAll(editorSelector))].filter(visible).filter(candidate=>
   !candidate.matches?.('.ql-clipboard,[aria-hidden="true"]')&&
   !candidate.closest?.('model-response,user-query')&&!candidate.disabled&&candidate.getAttribute('aria-disabled')!=='true')
   .sort((a,b)=>editorScore(b)-editorScore(a));
  const geminiUiText=element=>String(element?.getAttribute?.('aria-label')||element?.getAttribute?.('title')||
   element?.innerText||element?.textContent||'').replace(/\s+/g,' ').trim();
  // Sedan december 2026 heter knappen "Aktivera tillfällig chatt" (prickad ring med penna) i
  // en vanlig chatt och "Inaktivera tillfällig chatt" (kryss) i en tillfällig chatt. Kryssets
  // etikett räknas som bekräftelse från 0.18.13. "Aktivera" innehåller inte "inaktivera".
  const temporaryButtonActive=button=>{
   const identity=geminiUiText(button);
   const state=String(button?.getAttribute?.('data-state')||'').toLowerCase();
   return /stäng av|avsluta|lämna tillfällig|inaktivera tillfällig|turn off|exit temporary|disable temporary|deactivate temporary/i.test(identity)||
    button?.getAttribute?.('aria-pressed')==='true'||button?.getAttribute?.('aria-checked')==='true'||
    ['on','checked','active','selected'].includes(state);
  };
  const temporaryButtons=()=>[...new Set(deepQueryAll('button,[role="button"],[role="switch"]'))]
   .filter(activeButton).filter(button=>{
    const identity=[geminiUiText(button),button.getAttribute('data-test-id'),button.getAttribute('class')]
     .filter(Boolean).join(' ');
    return /temporary[ _-]*chat|tillfällig chatt|temporär chatt/i.test(identity);
   });
  let welcomeSignals={};
  let temporaryClicks=0,temporaryConfirmMs=null;
  const temporaryWelcomeVisible=()=>{
   if(deepQueryAll(turnSelector).length)return false;
   // Gemini can render the heading, links and the remainder of the notice in
   // separate components. Read visible UI text, excluding drafts and help UI.
   const excluded='nav,aside,dialog,[role="dialog"],[role="tooltip"],[role="menu"],[role="textbox"],[hidden],[inert],[aria-hidden="true"],[contenteditable],textarea,script,style,noscript,model-response,user-query';
   const fragments=[];
   const range=document.createRange();
   scanRoot: for(const root of deepRoots()){
    for(let host=root.host;host;host=host.getRootNode().host){
     if(host.closest(excluded))continue scanRoot;
    }
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    let node;
    while((node=walker.nextNode())){
     const parent=node.parentElement||root.host;
     if(!parent||!node.data.trim()||parent.closest(excluded))continue;
     if(getComputedStyle(parent).visibility!=='visible')continue;
     range.selectNodeContents(node);
     if(range.getClientRects().length)fragments.push(node.data);
    }
   }
   const text=fragments.join('').toLowerCase().replace(/[\s\u200b-\u200f\u00ad\ufeff]+/g,'');
   // Gemini ändrade texten den 10 december 2026: rubriken är kvar på svenska men texten under
   // kom på engelska ("Temporary chats don't appear in recent chats ... Saved for around 2
   // months for safety"). Mönstren tål därför både svensk och engelsk text, med eller utan
   // "your"/"dina", och olika lagringstid och formulering om träning (0.18.9).
   const svHistory=/tillfälligachattarvisasinte(?:i|bland)(?:de|dina)?senaste(?:chattarna|chattar)/.test(text);
   const svWelcome=text.includes('tittardubaraförbi?');
   const svRetention=/(?:72timmar|sparas.{0,40})avsäkerhetsskäl/.test(text);
   const enHistory=/temporarychats(?:won['’]t|willnot|don['’]t|donot)(?:appear|showup)in(?:your)?recentchats/.test(text);
   const enRetention=/(?:savedfor|keptfor|keepthemfor)(?:around|about|upto)?\d+(?:hours?|days?|weeks?|months?)forsafety|72hours/.test(text);
   const training=/(?:aren['’]t|arenot)usedto(?:train|improve)|improvegoogleai|användsinteförattförbättragoogleai|användsinteförattträna/.test(text);
   welcomeSignals={svHistory,svWelcome,svRetention,enHistory,enRetention,training};
   const history=svHistory||enHistory;
   return (history&&(svWelcome||svRetention||enRetention||training))||
    (svWelcome&&svRetention&&text.includes('tillfälligachattar'));
  };
  // Vilken signal som bekräftade läget loggas i gemini-temporary-confirmed (0.18.13).
  let temporarySignal='';
  const temporaryModeVisible=()=>{
   if(temporaryButtons().some(temporaryButtonActive)){temporarySignal='button';return true;}
   if(deepQueryAll('h1,h2,[role="heading"]').some(element=>visible(element)&&
    !element.closest('model-response,user-query')&&
    /^(tillfällig chatt|temporary chat|temporär chatt)$/i.test(geminiUiText(element)))){temporarySignal='heading';return true;}
   if(temporaryWelcomeVisible()){temporarySignal='welcome';return true;}
   return false;
  };
  const temporaryButtonLabels=()=>temporaryButtons().map(button=>geminiUiText(button).slice(0,40)).slice(0,3);
  const requireTemporaryMode=()=>{
   if(chatJob.temporary&&!temporaryModeVisible())
    throw Error('Geminis tillfälliga chatt kunde inte bekräftas. Ingen fråga skickades.');
  };
  const ensureGeminiTemporary=async()=>{
   let trigger=null,stableSince=0,previous=null;
   const startDeadline=Date.now()+40000;
   while(Date.now()<startDeadline){
    await pause();
    if(!jobIsActive())throw Error('Gemini-granskningen avbröts.');
    if(temporaryModeVisible())return true;
    const candidates=temporaryButtons();
    const candidate=candidates.length===1?candidates[0]:null;
    const emptyEditor=chatIsEmpty()&&availableEditors().some(editor=>!readText(editor));
    if(candidate&&emptyEditor&&document.readyState==='complete'){
     if(candidate!==previous){previous=candidate;stableSince=Date.now();}
     if(Date.now()-stableSince>=800){trigger=candidate;break;}
    }else{previous=null;}
   }
   if(!trigger)throw Error('Geminis knapp för tillfällig chatt hittades inte på en färdigladdad startsida inom 40 sekunder.');

   // Sidans ålder kontrolleras igen direkt före klicket (0.17.31). Under hög belastning kan
   // väntan på knappen ta flera sekunder efter kontrollen i jobbets start.
   const idleBeforeClick=Date.now()-wpiDiagStarted;
   if(idleBeforeClick>4000&&(Number(GM_getValue(base+'-fresh-reloads',0))||0)<2)return 'stale';
   // Klicka bara en gång: samma Gemini-knapp växlar funktionen av och på. Lyckade
   // bekräftelser har kommit inom 4,6 s. Ett andra klick (0.17.13) hjälpte 0 av 15 gånger:
   // när Gemini missade det första klicket missade sidan även det andra. Läget kontrolleras dessutom
   // igen direkt före varje sändning.
   const clickedAt=Date.now();
   trigger.click();
   temporaryClicks=1;
   wpiDiag('temporary-chat-click',{provider:'Gemini',attempt:1},chatJob.token);
   const confirmDeadline=Date.now()+8000;
   while(Date.now()<confirmDeadline){
    await pause();
    if(!jobIsActive())throw Error('Gemini-granskningen avbröts.');
    if(temporaryModeVisible()){temporaryConfirmMs=Date.now()-clickedAt;return true;}
   }
   wpiDiag('gemini-temporary-unconfirmed',{clicks:temporaryClicks,controls:temporaryButtons().length,labels:temporaryButtonLabels(),editors:availableEditors().length,
    turns:deepQueryAll(turnSelector).length,...welcomeSignals},chatJob.token);
   return false;
  };
  // Returnerar hur texten kom in och om fliken hade fokus, för diagnos av missade klick.
  const fillEditor=(editor,text)=>{
   editor.focus();
   const focus={hasFocus:document.hasFocus(),
    activeIsEditor:document.activeElement===editor||editor.getRootNode?.()?.activeElement===editor};
   if(editor.matches?.('textarea,input')){
    const descriptor=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor),'value');
    descriptor?.set?.call(editor,text);
    if(editor.value!==text)editor.value=text;
    editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text}));
    editor.dispatchEvent(new Event('change',{bubbles:true}));
    return {method:'value',...focus};
   }
   document.execCommand('selectAll',false,null);
   const execReturned=!!document.execCommand('insertText',false,text);
   if(!editorHolds(editor,text)){
    editor.textContent=text;
    editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text}));
    return {method:'textContent',execReturned,...focus};
   }
   return {method:'execCommand',execReturned,...focus};
  };
  // Fyll i och vänta tills skrivfältet visar texten (0.18.22). Sedan den 16 december 2026 var
  // Geminis skrivfält tomt direkt efter ifyllningen, också efter reserven med textContent
  // (gemini-editor-text-differs med shownChars 0). Ett skrivfält som uppdaterar texten en stund
  // efter insertText och tar bort text som skrivs direkt i sidan ger just det. Ordningen är nu
  // insertText, inklistring och sist textContent, med en kort väntan efter varje försök.
  const fillEditorVerified=async(editor,text)=>{
   const started=Date.now();
   const holding=()=>{
    if(editor?.isConnected&&editorHolds(editor,text))return editor;
    const live=availableEditors()[0];
    return live&&live!==editor&&editorHolds(live,text)?live:null;
   };
   // Gemini bytte ut skrivfältet mot ett tomt: avbryt, så att fliken laddas om.
   const replacedNow=()=>!editor.isConnected&&!holding();
   const waitFor=async ms=>{
    const until=Date.now()+ms;
    while(Date.now()<until){
     const found=holding();
     if(found||replacedNow())return found;
     await new Promise(resolve=>setTimeout(resolve,100));
    }
    return holding();
   };
   editor.focus();
   const focus={hasFocus:document.hasFocus(),
    activeIsEditor:document.activeElement===editor||editor.getRootNode?.()?.activeElement===editor};
   const attempts=[];
   let execReturned=null,found=null,pasteHandled=null;
   const result=()=>({method:attempts.at(-1),attempts:attempts.join('>'),execReturned,pasteHandled,
    waitedMs:Date.now()-started,ok:!!found,replaced:!found&&replacedNow(),editor:found||editor,...focus});
   if(editor.matches?.('textarea,input')){
    const descriptor=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor),'value');
    descriptor?.set?.call(editor,text);
    if(editor.value!==text)editor.value=text;
    editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text}));
    editor.dispatchEvent(new Event('change',{bubbles:true}));
    attempts.push('value');
    found=await waitFor(1000);
   }else{
    try{
     document.execCommand('selectAll',false,null);
     execReturned=!!document.execCommand('insertText',false,text);
    }catch(_){execReturned=false;}
    attempts.push('execCommand');
    // Gemini kan visa texten först en stund efter insertText. Ett nej från Chrome betyder att inget lades in.
    found=await waitFor(execReturned?1500:200);
    if(!found&&replacedNow())return result();
    if(!found&&typeof DataTransfer==='function'&&typeof ClipboardEvent==='function'){
     try{
      editor.focus();
      document.execCommand('selectAll',false,null);
      const data=new DataTransfer();
      data.setData('text/plain',text);
      pasteHandled=!editor.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true,composed:true}));
      attempts.push('paste');
      found=await waitFor(pasteHandled?1500:200);
     }catch(_){attempts.push('paste-failed');}
    }
    if(!found&&replacedNow())return result();
    if(!found){
     editor.textContent=text;
     editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:text}));
     attempts.push('textContent');
     found=await waitFor(800);
    }
   }
   return result();
  };
  // Gemini kan visa en skickad fråga med fet stil och listor men utan Markdown-tecknen.
  // Jämför därför utan blanksteg och vanliga Markdown-tecken på båda sidor.
  const visiblePromptKey=value=>normalizedText(value).replace(/[*`#>_\-–—•]/g,'');
  const queryText=query=>[readText(query),String(query?.textContent||'')];
  const queryMatchesPrompt=(query,promptText)=>{
   const key=visiblePromptKey(promptText);
   if(!query||!key)return false;
   const head=key.slice(0,300);
   return queryText(query).some(text=>{
    const shown=visiblePromptKey(text);
    return shown.includes(key)||(head.length>=40&&shown.includes(head));
   });
  };
  // Reserv när Gemini kortar eller formaterar om en lång fråga: platsens namn och ort
  // ska ändå synas, och en fråga om en annan plats saknar dem.
  const queryNamesPlace=query=>{
   const name=visiblePromptKey(chatJob.searchName);
   const city=visiblePromptKey(chatJob.searchCity);
   if(!query||name.length<2)return false;
   return queryText(query).some(text=>{
    const shown=visiblePromptKey(text);
    return shown.includes(name)&&(!city||shown.includes(city));
   });
  };
  const matchesJobQuery=(query,promptText)=>queryMatchesPrompt(query,promptText)||queryNamesPlace(query);
  // En fråga utan läsbar text kan inte bedömas och räknas inte som fel fråga.
  const queryHasReadableText=query=>queryText(query).some(text=>visiblePromptKey(text).length>=20);

  // Leta Skicka-knappen i samma skrivfält som editorn innan hela sidan söks.
  const scopedSendButtons=editor=>{
   let node=editor;
   for(let depth=0;node&&depth<12;depth++){
    node=node.parentElement||node.getRootNode?.()?.host||null;
    if(!node||node===document.body||node===document.documentElement)break;
    const hits=[...new Set(node.querySelectorAll(sendSelector))].filter(activeButton);
    if(hits.length)return hits;
   }
   return [];
  };
  const sendButtonFor=editor=>{
   const scoped=editor?.isConnected?scopedSendButtons(editor):[];
   if(scoped.length===1)return {button:scoped[0],scoped:true};
   if(scoped.length>1)return null;
   const global=[...new Set(deepQueryAll(sendSelector))].filter(activeButton);
   return global.length===1?{button:global[0],scoped:false}:null;
  };
  const editorIsLive=(editor,promptText)=>!!editor?.isConnected&&availableEditors().includes(editor)&&
   editorHolds(editor,promptText);
  // Diagnos utan fråge- eller sidtext.
  const sendSnapshot=(editor,promptText,beforeQueries)=>{
   const live=availableEditors()[0]||null;
   const liveText=live?readText(live):'';
   return {
    userQueries:deepQueryAll('user-query').length,beforeQueries,
    responses:deepQueryAll('model-response').length,
    liveComposerChars:liveText.length,promptChars:String(promptText||'').length,
    composerMatches:!!live&&normalizedText(liveText)===normalizedText(promptText),
    editorConnected:!!editor?.isConnected,editorIsLive:!!editor&&live===editor,
    sendButtons:[...new Set(deepQueryAll(sendSelector))].filter(activeButton).length,
    scopedSendButtons:editor?.isConnected?scopedSendButtons(editor).length:0,
    stopVisible:responseInProgress(),
    dialogs:deepQueryAll('[role="dialog"],[role="alertdialog"],dialog[open]').filter(visible).length,
    alerts:deepQueryAll('[role="alert"],[aria-live="assertive"]').filter(visible).length,
    route:/^\/(?:u\/\d+\/)?app\/?$/.test(location.pathname)?'app':'chat'
   };
  };
  // Felinjektion för test: hoppa över ett angivet antal klick på Skicka.
  const consumeSkippedClick=()=>{
   try{
    const left=Number(GM_getValue(WPI_GEMINI_FAULT_KEY,0))||0;
    if(left<=0)return false;
    GM_setValue(WPI_GEMINI_FAULT_KEY,left-1);
    return true;
   }catch(_){return false;}
  };

  let lastAnswerIssue='Gemini-svaret innehöll inget läsbart WPI-JSON.';
  // Sant när ett fullständigt JSON-objekt kunde tolkas men inte godkändes. Ett sådant
  // svar är färdigskrivet, så rättningsfrågan behöver inte vänta på indikatorn.
  let lastAnswerParsed=false;
  let placeNameDiffLogged=false;
  let jsonShapeLogged=false;
  // Bokstäver blir a och siffror 9, så att bara JSON-strukturen kring felet syns i loggen.
  const jsonErrorShape=(json,error)=>{
   if(error?.rowShape)return error.rowShape;
   const position=Number(String(error?.message||'').match(/position (\d+)/)?.[1]);
   if(!Number.isFinite(position))return '';
   return json.slice(Math.max(0,position-24),position+40).replace(/\p{L}/gu,'a').replace(/\p{N}/gu,'9').replace(/\s+/g,' ');
  };
  const readAnswer=readings=>{
   let firstIssue='',parsedAny=false;
   for(const reading of readings){
    const blocks=[...reading.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map(match=>match[1]);
    for(const candidate of new Set([...blocks,reading])){
     const start=candidate.indexOf('{'),end=candidate.lastIndexOf('}');
     if(start<0||end<=start)continue;
     try{
      const {value,repaired,inserted}=parseWpiJson(candidate.slice(start,end+1));
      parsedAny=true;
      if(!/^wpi-ai-0\.[567]$/.test(value?.schemaVersion))
       throw Error('Schemat saknas eller har fel version: '+String(value?.schemaVersion??'saknas'));
      if(String(value.placeId)!==String(chatJob.placeId))
       throw Error('Fel plats-ID: väntade '+chatJob.placeId+', fick '+String(value.placeId??'saknas'));
      if(!placeNameDiffLogged&&chatJob.searchName&&String(value.placeName??'')!==String(chatJob.searchName)){
       placeNameDiffLogged=true;
       wpiDiag('gemini-placename-differs',{},chatJob.token);
      }
      const expanded=expandCompactWpiAnswer(value);
      if(!Array.isArray(expanded.checks)||expanded.checks.length===0||expanded.checks.length>50||
         !expanded.checks.every(check=>typeof check?.field==='string'&&acceptedStatuses.includes(check.status)))
       throw Error('Kontrollraderna är ofullständiga eller har ogiltig status.');
      if(repaired)wpiDiag('gemini-json-repaired',inserted?.length?{insertedKeys:inserted}:{},chatJob.token);
      return JSON.stringify(value);
     }catch(error){
      if(!firstIssue&&!jsonShapeLogged){
       const shape=jsonErrorShape(candidate.slice(start,end+1),error);
       if(shape){jsonShapeLogged=true;wpiDiag('gemini-json-error-shape',{shape,chars:end-start+1},chatJob.token);}
      }
      firstIssue||='JSON kunde inte importeras: '+String(error?.message||error);
     }
    }
   }
   lastAnswerIssue=firstIssue||'JSON-objekt saknas i Geminis slutsvar.';
   lastAnswerParsed=parsedAny;
   return '';
  };
  // Reserv (0.18.23): Gemini slutade i december 2026 visa frågor och svar som user-query och
  // model-response. WPI letar då efter WPI-JSON var som helst på sidan utanför skrivfältet.
  // Här godtas bara ett helt giltigt svar med rätt schema, rätt plats-ID och kontrollrader.
  // Frågans egen JSON-mall har tomma kontrollrader och underkänns alltid.
  const wpiJsonSlices=text=>{
   const value=String(text||''),slices=[];
   for(const match of [...value.matchAll(/\{\s*"schemaVersion"\s*:/g)].slice(-16)){
    let depth=0,quoted=false,escaped=false;
    const limit=Math.min(value.length,match.index+128000);
    for(let i=match.index;i<limit;i++){
     const char=value[i];
     if(quoted){
      if(escaped)escaped=false;
      else if(char==='\\')escaped=true;
      else if(char==='"')quoted=false;
     }else if(char==='"')quoted=true;
     else if(char==='{')depth++;
     else if(char==='}'&&--depth===0){slices.push(value.slice(match.index,i+1));break;}
    }
   }
   return slices;
  };
  const outsideEditor=element=>!element.closest?.('[contenteditable="true"],textarea,rich-textarea');
  // Textnoder som innehåller platsens ID, utanför skript, stilar och skrivfältet.
  const placeIdTextNodes=(limit=8)=>{
   const id=String(chatJob.placeId),found=[];
   if(!id)return found;
   for(const root of deepRoots()){
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    for(let text=walker.nextNode();text&&found.length<limit;text=walker.nextNode()){
     const parent=text.parentElement;
     if(parent&&text.nodeValue.includes(id)&&!parent.closest('script,style')&&outsideEditor(parent))found.push(parent);
    }
   }
   return found;
  };
  // 0.18.24: Geminis nya sida kan visa svaret som en rad med många span-element i stället för
  // pre/code. Då bryter innerText texten på flera rader och JSON-raden går sönder. Därför
  // läses också textContent från de element som innehåller platsens ID.
  const hitTextSource=parent=>{
   for(let element=parent,level=0;element&&level<14;level++,element=element.parentElement){
    if(element===document.body||element===document.documentElement)break;
    const text=String(element.textContent||'');
    if(text.includes('"schemaVersion"')&&wpiJsonSlices(text).length)return {kind:'id-text',node:element,text,level};
   }
   return null;
  };
  const fallbackSources=()=>{
   const sources=[];
   for(const node of deepQueryAll('pre,code'))if(outsideEditor(node))sources.push({kind:'code',node,text:String(node.textContent||'')});
   const seen=new Set();
   for(const parent of placeIdTextNodes()){
    const source=hitTextSource(parent);
    if(source&&!seen.has(source.node)){seen.add(source.node);sources.push(source);}
   }
   if(document.body)sources.push({kind:'page',node:document.body,text:String(document.body.innerText??document.body.textContent??'')});
   return sources;
  };
  let fallbackKey='',fallbackFound=null,fallbackRejected=null,fallbackCandidates=0;
  // Ingen arr() här: Gemini-delen körs innan den definieras längre ned i skriptet.
  const answerSourceCount=answer=>{try{const list=parseWpiJson(answer).value?.sources;return Array.isArray(list)?list.length:0;}catch(_){return 0;}};
  const answerSummary=answer=>{try{return String(parseWpiJson(answer).value?.summary??'');}catch(_){return '';}};
  // Ett svar från Gemini, inte frågans mall: rätt plats-ID och minst en kontrollrad.
  const looksLikeOwnAnswer=slice=>{
   try{
    const value=parseWpiJson(slice).value;
    return String(value?.placeId)===String(chatJob.placeId)&&Array.isArray(value?.checks)&&value.checks.length>0;
   }catch(_){return false;}
  };
  const fallbackAnswer=()=>{
   const items=fallbackSources().flatMap(source=>wpiJsonSlices(source.text).map(slice=>({...source,slice})));
   const key=JSON.stringify(items.map(item=>item.slice));
   if(key===fallbackKey)return fallbackFound;
   fallbackKey=key;fallbackFound=null;fallbackRejected=null;fallbackCandidates=0;
   // Frågans mall ger alltid ett tolkningsfel. Det ska inte påverka svarets felorsak eller loggen.
   const saved=[lastAnswerIssue,lastAnswerParsed,jsonShapeLogged];
   jsonShapeLogged=true;
   try{
    // 0.18.38: alla godkända svar på sidan jämförs. Flest källor vinner, vid lika det senare,
    // så att ett snabbt utkast utan sökning inte tar över Geminis slutliga svar.
    const accepted=new Set();
    for(const item of items){
     const answer=readAnswer([item.slice]);
     if(answer){
      accepted.add(answer);
      const sources=answerSourceCount(answer);
      if(!fallbackFound||sources>=fallbackFound.sources)fallbackFound={answer,raw:item.slice,kind:item.kind,node:item.node,sources};
      continue;
     }
     if(!fallbackRejected&&looksLikeOwnAnswer(item.slice))fallbackRejected={raw:item.slice,issue:String(lastAnswerIssue||'')};
    }
    fallbackCandidates=accepted.size;
   }finally{[lastAnswerIssue,lastAnswerParsed,jsonShapeLogged]=saved;}
   return fallbackFound;
  };
  // Diagnos utan fråge- eller sidtext: elementnamn och klassnamn (siffror maskade).
  const nodePath=node=>{
   const parts=[];
   for(let element=node,depth=0;element&&depth<10;depth++){
    if(element.nodeType===1){
     if(element===document.body||element===document.documentElement)break;
     const classes=[...(element.classList||[])].slice(0,2).map(name=>name.replace(/\d/g,'#').slice(0,30));
     parts.push(element.tagName.toLowerCase()+(element.id?'#'+element.id.replace(/\d/g,'#').slice(0,30):'')+(classes.length?'.'+classes.join('.'):''));
    }
    element=element.parentElement||element.getRootNode?.()?.host||null;
   }
   return parts.join(' < ');
  };
  // 0.18.25: Geminis nya sida kan visa ett JSON-kodblock som ett träd, med knapparna "Tree" och
  // "Kod". Trädet innehåller ingen JSON-text. WPI klickar då på "Kod" i JSON-rutan, så att
  // svaret visas som text. Bara en Kod-knapp som sitter bredvid en Tree-knapp räknas.
  const viewControlSelector='button,[role="tab"],[role="radio"],[role="button"],[role="option"],[role="switch"]';
  const controlLabels=element=>[element.textContent,element.getAttribute?.('aria-label'),element.getAttribute?.('title')]
   .map(value=>String(value||'').replace(/\s+/g,' ').trim().toLowerCase()).filter(Boolean);
  const isCodeControl=element=>controlLabels(element).some(label=>/^(kod|code|källkod|source)$/.test(label));
  const isTreeControl=element=>controlLabels(element).some(label=>/^(tree|träd|trädvy|tree view)$/.test(label));
  const controlSelected=element=>['aria-selected','aria-pressed','aria-checked'].some(name=>element.getAttribute?.(name)==='true')||
   /^(active|on|checked|selected)$/i.test(element.getAttribute?.('data-state')||'')||
   !!element.hasAttribute?.('data-pressed')||!!element.hasAttribute?.('data-selected');
  const controlStateKnown=element=>['aria-selected','aria-pressed','aria-checked','data-state'].some(name=>element.hasAttribute?.(name))||
   !!element.hasAttribute?.('data-pressed')||!!element.hasAttribute?.('data-selected');
  const jsonViewToggles=()=>{
   const toggles=[];
   for(const control of deepQueryAll(viewControlSelector)){
    if(!outsideEditor(control)||!isCodeControl(control))continue;
    let group=control.parentElement;
    for(let level=0;group&&level<3;level++,group=group.parentElement){
     const tree=[...group.querySelectorAll(viewControlSelector)].find(other=>other!==control&&isTreeControl(other));
     if(tree){toggles.push({code:control,tree});break;}
    }
   }
   return toggles;
  };
  let codeViewClicks=0,lastCodeViewClick=0;
  const showJsonAsCode=()=>{
   if(codeViewClicks>=3||Date.now()-lastCodeViewClick<4000)return false;
   for(const {code,tree} of jsonViewToggles()){
    const known=controlStateKnown(code)||controlStateKnown(tree);
    // Kod visas redan, eller läget syns inte och knappen har redan klickats en gång.
    if(known&&controlSelected(code)&&!controlSelected(tree))continue;
    if(!known&&codeViewClicks)continue;
    const before={treeSelected:controlSelected(tree),codeSelected:controlSelected(code)};
    code.click();
    codeViewClicks++;lastCodeViewClick=Date.now();
    wpiDiag('gemini-json-code-view',{click:codeViewClicks,stateKnown:known,...before,
     tag:code.tagName.toLowerCase(),role:code.getAttribute('role')||''},chatJob.token);
    return true;
   }
   return false;
  };
  // Hur JSON-texten ser ut runt en träff, utan text: längder, antal radbrytningar och om
  // WPI kan läsa ett helt svar ur textContent respektive innerText.
  const answerCheck=slices=>{
   if(!slices.length)return 'none';
   const saved=[lastAnswerIssue,lastAnswerParsed,jsonShapeLogged];
   jsonShapeLogged=true;
   try{
    let issue='';
    for(const slice of slices){
     if(readAnswer([slice]))return 'ok';
     issue||=String(lastAnswerIssue||'').split(':')[0].slice(0,60);
    }
    return 'rejected: '+(issue||'okänd orsak');
   }finally{[lastAnswerIssue,lastAnswerParsed,jsonShapeLogged]=saved;}
  };
  const probeHit=parent=>{
   for(let element=parent,level=0;element&&level<14;level++,element=element.parentElement){
    if(element===document.body||element===document.documentElement)break;
    const text=String(element.textContent||'');
    if(!text.includes('"schemaVersion"'))continue;
    const inner=typeof element.innerText==='string'?element.innerText:'';
    const textSlices=wpiJsonSlices(text),innerSlices=wpiJsonSlices(inner);
    return {level,children:element.children.length,textChars:text.length,innerChars:inner.length,
     innerNewlines:(inner.match(/\n/g)||[]).length,textSlices:textSlices.length,innerSlices:innerSlices.length,
     text:answerCheck(textSlices),inner:answerCheck(innerSlices)};
   }
   return {level:-1};
  };
  const chatStructure=()=>{
   const tags=new Map(),roots=deepRoots();
   for(const root of roots)for(const element of root.querySelectorAll('*')){
    const tag=element.tagName.toLowerCase();
    if(tag.includes('-'))tags.set(tag,(tags.get(tag)||0)+1);
   }
   const hits=placeIdTextNodes(4);
   return {customTags:[...tags].sort((a,b)=>b[1]-a[1]).slice(0,30).map(([tag,count])=>tag+':'+count),
    shadowRoots:roots.length-1,iframes:deepQueryAll('iframe').length,code:deepQueryAll('pre,code').length,
    turns:deepQueryAll(turnSelector).length,placeIdHits:hits.map(nodePath),probes:hits.map(probeHit),
    jsonViews:jsonViewToggles().map(({code,tree})=>({code:controlSelected(code),tree:controlSelected(tree),
     known:controlStateKnown(code)||controlStateKnown(tree)})),codeViewClicks,
    indicators:activeIndicators(),hidden:document.hidden,path:location.pathname.replace(/[0-9a-z_-]{8,}/gi,'…')};
  };

  void (async()=>{
   let submitted=!!GM_getValue(statusKey,null)?.submitted,discoverySentAt=0,reviewSentAt=0;
   // Tidpunkt då fliken började klicka och skicka med skrivfältslåset. WME öppnar inga
   // ChatGPT-flikar under tiden i läget plats för plats.
   let composerBusyAt=0,lastStatusState='',lastStatusMessage='';
   let firstAcceptedAt=0,discoveryAcceptedAt=0,reviewAcceptedAt=0,temporaryConfirmed=false;
   const locksAvailable=!!navigator.locks?.request;
   const flow=chatJob.flow||'two';
   const setStatus=(state,message,sending=false)=>{
    submitted||=sending;
    lastStatusState=state;lastStatusMessage=message;
    GM_setValue(statusKey,{state,message,submitted,discoverySentAt,reviewSentAt,firstAcceptedAt,
     discoveryAcceptedAt,reviewAcceptedAt,temporaryConfirmed,locks:locksAvailable,flow,composerBusyAt,
     at:Date.now(),transport:'gemini-web-chat'});
   };
   let discoveryReading='',rawFinalAnswer='',originalFinalAnswer='',originalParseIssue='';
   let releaseComposerLock=null;
   const waitForGptStartups=async phase=>{
    const started=Date.now();
    let waited=false;
    while(jobIsActive()&&Date.now()-started<45000){
     if(!(gptStartupsRunningTotal()>0))break;
     if(!waited){waited=true;setStatus('working','Gemini väntar tills GPT-flikarna har skickat sina frågor…');}
     await pause();
    }
    if(waited)wpiDiag('gemini-waited-for-gpt',{phase,waitMs:Date.now()-started},chatJob.token);
   };
   const markComposerBusy=()=>{
    composerBusyAt=Date.now();
    const waiting=!lastStatusMessage||/^(WPI väntar på Geminis skrivfält|Gemini väntar tills GPT-flikarna)/.test(lastStatusMessage);
    setStatus(lastStatusState||'working',waiting?'Gemini fyller i och skickar frågan…':lastStatusMessage);
   };
   const acquireComposerLock=async phase=>{
    if(releaseComposerLock||!locksAvailable){
     await waitForGptStartups(phase);
     if(releaseComposerLock)markComposerBusy();
     return;
    }
    const waitingSince=Date.now();
    setStatus('working','WPI väntar på Geminis skrivfält…');
    await new Promise((entered,reject)=>{
     navigator.locks.request('wpi-gemini-composer-v1',{mode:'exclusive'},()=>{
      if(!jobIsActive())throw Error('Gemini-granskningen avbröts.');
      return new Promise(release=>{
       releaseComposerLock=()=>{
        releaseComposerLock=null;
        release();
        if(composerBusyAt){composerBusyAt=0;if(lastStatusState)setStatus(lastStatusState,lastStatusMessage);}
       };
       entered();
      });
     }).catch(reject);
    });
    wpiDiag('gemini-composer-lock',{waitMs:Date.now()-waitingSince,phase},chatJob.token);
    await waitForGptStartups(phase);
    markComposerBusy();
   };

   // Ladda om fliken till en ny tillfällig chatt, högst en gång per jobb. Används bara
   // när inget tyder på att Gemini tog emot frågan. En dubbelsändning hamnar då i en
   // annan chatt och kan inte blandas med svaret som läses.
   const restartKey=base+'-send-restart';
   const MAX_SEND_RESTARTS=2;
   // En kedja bryts om förra missade klicket ligger mer än 90 s bakåt.
   const ignoredStreak=()=>{
    const value=GM_getValue(WPI_GEMINI_IGNORED_KEY,null);
    return value&&Date.now()-Number(value.at)<90000?Number(value.streak)||0:0;
   };
   const noteClicksIgnored=reason=>{
    const streak=ignoredStreak()+1;
    const stop=streak>=WPI_GEMINI_IGNORED_LIMIT;
    GM_setValue(WPI_GEMINI_IGNORED_KEY,{streak,at:Date.now(),stop,token:chatJob.token});
    wpiDiag('gemini-clicks-ignored',{streak,stop,reason},chatJob.token);
    return stop;
   };
   const noteClicksAccepted=()=>{
    if(Number(GM_getValue(WPI_GEMINI_IGNORED_KEY,null)?.streak))GM_setValue(WPI_GEMINI_IGNORED_KEY,{streak:0,at:Date.now(),stop:false});
   };
   // Användningsgräns (0.18.1): Gemini visar gränsen som svarstext eller som en kort notis.
   // WME stoppar då Gemini-jobb som ännu inte fått sin fråga mottagen.
   const geminiNoticeText=()=>[...document.querySelectorAll(
    '[role="alert"],[role="status"],snack-bar-container,mat-snack-bar-container,.mat-mdc-snack-bar-label,.mdc-snackbar__label'
   )].map(node=>node.textContent||'').join(' ').slice(0,3000);
   const reportGeminiLimit=word=>{
    wpiDiag('gemini-usage-limit',{word},chatJob.token);
    try{GM_setValue(WPI_GEMINI_LIMIT_KEY,{at:Date.now(),token:chatJob.token});}catch(_){}
    throw Error(WPI_GEMINI_LIMIT_MESSAGE);
   };
   // Antal källor i ett godkänt svar. Kompakta svar (0.6–0.7) har en gemensam källista.
   const geminiAnswerSourceCount=json=>{
    try{
     const value=JSON.parse(json);
     if(Array.isArray(value?.sources))return value.sources.length;
     const urls=new Set();
     for(const check of Array.isArray(value?.checks)?value.checks:[])
      for(const source of Array.isArray(check?.sources)?check.sources:[])if(source?.url)urls.add(source.url);
     for(const source of Array.isArray(value?.verifiedOpeningHours?.sources)?value.verifiedOpeningHours.sources:[])
      if(source?.url)urls.add(source.url);
     return urls.size;
    }catch(_){return -1;}
   };
   // Ett svar utan källor betyder i regel att Gemini inte sökte. Frågan ställs då en gång till
   // i en ny tillfällig chatt. Sedan 0.18.2 ställs jobbet sist i WME-flikens Gemini-kö i stället
   // för att fliken laddas om på plats. I 0.18.1 väntade kön på omstarten, som dessutom
   // ofta laddade om två gånger; det kostade upp till tre minuter per omstart.
   const requeueWithoutSources=()=>{
    submitted=false;
    discoverySentAt=reviewSentAt=firstAcceptedAt=discoveryAcceptedAt=reviewAcceptedAt=0;
    composerBusyAt=0;
    releaseComposerLock?.();
    setStatus('requeue','Gemini svarade utan källor. Frågan ställs igen sist i kön…');
   };
   const sendRestartCount=()=>{
    const value=GM_getValue(restartKey,null);
    return value?Number(value.count||1):0;
   };
   const restartAfterUnsentPrompt=(phase,reason)=>{
    if(reason==='not-sent'&&noteClicksIgnored('send-'+phase))throw Error(WPI_GEMINI_IGNORED_MESSAGE);
    const replaced=reason==='editor-replaced';
    const restarts=sendRestartCount();
    if(restarts>=MAX_SEND_RESTARTS)
     throw Error(replaced?'Geminis skrivfält byttes ut före sändning, även efter omstart. Ingen fråga skickades.':
      'Gemini tog inte emot frågan efter Skicka, inte heller efter '+restarts+' omstarter. Starta en ny granskning.');
    submitted=false;
    discoverySentAt=reviewSentAt=firstAcceptedAt=discoveryAcceptedAt=reviewAcceptedAt=0;
    GM_setValue(restartKey,{count:restarts+1,at:Date.now(),phase,reason});
    setStatus('working',replaced?'Geminis skrivfält byttes ut. WPI laddar om fliken och försöker igen…':
     'Gemini tog inte emot frågan. WPI laddar om fliken och försöker igen…');
    wpiDiag('gemini-send-restart',{phase,reason,attempt:restarts+1},chatJob.token);
    const appPath=location.pathname.match(/^\/(?:u\/\d+\/)?app/)?.[0]||'/app';
    const url=new URL(appPath,location.origin);
    url.searchParams.set('wpi_worker','1');
    url.searchParams.set('wpi_job',chatJob.token);
    if(url.href===location.href)location.reload();
    else location.replace(url.href);
   };

   // Klickar på Skicka och avgör med sidans egna tecken om Gemini tog emot frågan.
   // Utfall: accepted, restart (inget skickades eller inget syntes), inactive.
   const submitPrompt=async({phase,editor,send,promptText,beforeQueries,matches})=>{
    const promptKey=normalizedText(promptText);
    const beforeResponses=deepQueryAll('model-response').length;
    const clickedAt=Date.now();
    const click=button=>{
     if(consumeSkippedClick()){wpiDiag('gemini-test-click-skipped',{phase},chatJob.token);return;}
     button.click();
    };
    const observe=async ms=>{
     const started=Date.now();
     let mismatchSince=0;
     while(jobIsActive()&&Date.now()-started<ms){
      const queries=deepQueryAll('user-query');
      if(queries.length>beforeQueries+1)return {state:'extra'};
      if(queries.length===beforeQueries+1){
       const latest=queries.at(-1);
       if(matches(latest))return {state:'accepted',method:'user-query'};
       if(!queryHasReadableText(latest))return {state:'accepted',method:'user-query-unreadable'};
       // Ge Gemini en kort stund att rendera hela frågan innan den bedöms som en annan fråga.
       mismatchSince||=Date.now();
       if(Date.now()-mismatchSince>=4000)return {state:'mismatch'};
      }else{
       // Den svaga indikatorn kan ligga kvar från ett tidigare svar och används inte här.
       const live=availableEditors()[0];
       const liveText=live?normalizedText(readText(live)):'';
       if(!liveText&&(responseGenerating()||deepQueryAll('model-response').length>beforeResponses))
        return {state:'accepted',method:'composer-cleared'};
      }
      await pause();
     }
     if(!jobIsActive())return {state:'inactive'};
     const live=availableEditors()[0]||null;
     if(deepQueryAll('user-query').length===beforeQueries&&live&&editorHolds(live,promptText)&&!responseGenerating())
      return {state:'not-sent',live};
     return {state:'unclear'};
    };

    // Lyckade sändningar bekräftas normalt inom en halv sekund (99 % inom 1,5 s), så 5 s räcker väl.
    click(send);
    let result=await observe(5000);
    // Står frågan kvar i skrivfältet har Gemini inte behandlat klicket. För chattens första fråga
    // laddas fliken om direkt (send-restart, 0.18.3): att fylla i igen och klicka, och sedan Enter,
    // lyckades 0 av 8 gånger och kostade cirka 8 s, medan omladdningen lyckades 7 av 7.
    // För senare frågor i samma chatt finns ingen sådan statistik, och en omladdning kastar
    // där faktasvaret. Där görs försöken som förut.
    if(result.state==='not-sent'){
     wpiDiag('gemini-send-unconfirmed',{phase,state:'not-sent',...sendSnapshot(editor,promptText,beforeQueries)},chatJob.token);
     if(beforeQueries>0){
      // Skrivfältet har kvar exakt frågan: Gemini har inte behandlat klicket. Försök först
      // fylla i samma text igen, vilket kan väcka Geminis egen skrivfältsmodell, och klicka
      // på en nyss hittad knapp. Försök sedan med Enter. Ingen av vägarna kan ge en annan fråga.
      const retries=[
       {method:'refill-click',run:live=>{
        // Töm fältet först, så att Gemini får nya input-händelser även om texten står kvar.
        live.focus();
        try{document.execCommand('selectAll',false,null);document.execCommand('delete',false,null);}catch(_){}
        if(readText(live)){
         live.textContent='';
         live.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'deleteContentBackward',data:null}));
        }
        const fill=fillEditor(live,promptText);
        if(!editorHolds(live,promptText))return null;
        const found=sendButtonFor(live);
        if(!found)return null;
        click(found.button);
        return {scoped:found.scoped,fill:fill.method,hasFocus:fill.hasFocus,activeIsEditor:fill.activeIsEditor};
       }},
       {method:'enter',run:live=>{
        live.focus();
        for(const type of ['keydown','keypress','keyup'])
         live.dispatchEvent(new KeyboardEvent(type,{key:'Enter',code:'Enter',keyCode:13,which:13,
          bubbles:true,cancelable:true,composed:true}));
        return {hasFocus:document.hasFocus()};
       }}
      ];
      for(const retry of retries){
       if(result.state!=='not-sent')break;
       const live=result.live;
       if(!live||!editorIsLive(live,promptText))break;
       const info=retry.run(live);
       if(!info)break;
       wpiDiag('gemini-send-retry',{phase,method:retry.method,...info},chatJob.token);
       result=await observe(3000);
      }
     }
    }
    if(result.state==='unclear'){
     wpiDiag('gemini-send-unconfirmed',{phase,state:'unclear',...sendSnapshot(editor,promptText,beforeQueries)},chatJob.token);
     // Skrivfältet är tömt men ingen fråga syns. Frågan kan ha tagits emot utan att den
     // dolda fliken renderat den, så WPI skickar inte igen i samma chatt.
     result=await observe(50000);
     if(result.state==='unclear')result={state:'missing'};
    }
    if(result.state==='inactive')return result;
    if(result.state==='extra')throw Error('Gemini fick frågan två gånger. Starta en ny granskning.');
    if(result.state==='mismatch'){
     wpiDiag('gemini-send-mismatch',{phase,...sendSnapshot(editor,promptText,beforeQueries)},chatJob.token);
     if(beforeQueries===0)throw Error('Gemini visar en annan fråga än den WPI skickade. Svaret används inte.');
     // Senare frågor i samma chatt kontrollerades exakt i skrivfältet före klicket.
     result={state:'accepted',method:'user-query-unverified'};
    }
    if(result.state==='accepted'){
     wpiDiag('gemini-send-confirmed',{phase,method:result.method,ms:Date.now()-clickedAt},chatJob.token);
     noteClicksAccepted();
     return result;
    }
    wpiDiag('gemini-send-failed',{phase,state:result.state,...sendSnapshot(editor,promptText,beforeQueries)},chatJob.token);
    return {state:'restart',reason:result.state};
   };

   try{
    if(GM_getValue(base+'-answer',null)?.json)return;
    if(submitted)
     throw Error('Gemini-fliken laddades om efter att frågan skickades. Starta en ny granskning.');
    const sendRestart=GM_getValue(restartKey,null);
    setStatus('working',sendRestart?'WPI försöker igen i en ny Gemini-chatt…':'WPI väntar på en ny Gemini-chatt…');
    wpiDiag('gemini-worker-start',{transport:chatJob.transport,sourceHint:!!chatJob.sourceHint,flow,
     sendRestart:!!sendRestart,locks:locksAvailable},chatJob.token);
    // Utan Web Locks kan två Gemini-flikar klicka samtidigt, vilket gav 2 av 8 bekräftade
    // tillfälliga chattar i 0.17.12. Stoppa hellre med ett tydligt besked (0.17.31).
    if(!locksAvailable)throw Error('Webbläsaren saknar Web Locks, som WPI behöver för att Gemini-flikar inte ska klicka samtidigt. Ingen fråga skickades.');

    // Skrivfältslåset tas före klicket på tillfällig chatt, så att bara en flik i taget
    // växlar läget. I 0.17.12 togs låset efter bekräftelsen. Då klickade flera flikar
    // samtidigt och bara 2 av 8 laddningar fick tillfällig chatt bekräftad.
    await acquireComposerLock('start');
    if(!jobIsActive())return;
    // Geminis klick på tillfällig chatt lyckas bara på en nyss laddad sida: 143 av 143 inom
    // 4 s efter att WPI startat i fliken, men bara 4 av 49 efter längre väntan på låset eller
    // på GPT. En flik som väntat för länge laddas därför om innan den klickar (högst två gånger).
    const freshKey=base+'-fresh-reloads';
    const freshReload=(idleMs,beforeClick=false,extra=null)=>{
     const freshReloads=Number(GM_getValue(freshKey,0))||0;
     if(freshReloads>=2||submitted||!chatIsEmpty()||!availableEditors().every(input=>!readText(input)))return false;
     GM_setValue(freshKey,freshReloads+1);
     setStatus('working','Gemini laddar om fliken så att klicket görs på en nyladdad sida…');
     wpiDiag('gemini-fresh-reload',{idleMs,attempt:freshReloads+1,beforeClick,...(extra||{})},chatJob.token);
     releaseComposerLock?.();
     const url=new URL(location.pathname,location.origin);
     url.searchParams.set('wpi_worker','1');
     url.searchParams.set('wpi_job',chatJob.token);
     if(url.href===location.href)location.reload();
     else location.replace(url.href);
     return true;
    };
    const idleMs=Date.now()-wpiDiagStarted;
    if(chatJob.temporary&&idleMs>4000&&freshReload(idleMs))return;
    if(chatJob.temporary){
     let temporaryResult=await ensureGeminiTemporary();
     if(temporaryResult==='stale'){
      if(freshReload(Date.now()-wpiDiagStarted,true))return;
      temporaryResult=false;
     }
     if(!temporaryResult){
      if(noteClicksIgnored('temporary'))throw Error('Geminis tillfälliga chatt kunde inte bekräftas. Ingen fråga skickades. '+WPI_GEMINI_IGNORED_MESSAGE);
      // Only reopen an empty WPI tab before any question has been sent. Two tries.
      const retryKey=base+'-startup-retry';
      const startupRetries=Number(GM_getValue(retryKey,0))||0;
      if(!submitted&&chatIsEmpty()&&availableEditors().every(input=>!readText(input))&&startupRetries<2){
       GM_setValue(retryKey,startupRetries+1);
       setStatus('working','Gemini laddar om den tomma fliken för att bekräfta tillfällig chatt…');
       wpiDiag('gemini-temporary-restart',{attempt:startupRetries+1},chatJob.token);
       releaseComposerLock?.();
       const url=new URL(location.pathname,location.origin);
       url.searchParams.set('wpi_worker','1');
       url.searchParams.set('wpi_job',chatJob.token);
       if(url.href===location.href)location.reload();
       else location.replace(url.href);
       return;
      }
      throw Error('Geminis tillfälliga chatt kunde inte bekräftas. Ingen fråga skickades.');
     }
     temporaryConfirmed=true;
     wpiDiag('gemini-temporary-confirmed',{clicks:temporaryClicks,ms:temporaryConfirmMs,signal:temporarySignal,labels:temporaryButtonLabels()},chatJob.token);
     noteClicksAccepted();
     // Långsam bekräftelse: ett misslyckat Skicka kostade cirka 20 s, en omladdning cirka 4 s.
     if(temporaryConfirmMs>=WPI_GEMINI_SLOW_TEMPORARY_MS&&
        freshReload(Date.now()-wpiDiagStarted,false,{reason:'slow-temporary',confirmMs:temporaryConfirmMs}))return;
    }

    const editorDeadline=Date.now()+40000;
    let editor,occupiedSince=0,sawEditor=false;
    while(jobIsActive()&&Date.now()<editorDeadline){
     if(deepQueryAll(turnSelector).length)throw Error('Gemini öppnade en befintlig chatt. Starta en ny granskning.');
     const editors=availableEditors();
     if(editors.length&&(chatIsEmpty()||(chatJob.temporary&&temporaryWelcomeVisible()))){
      sawEditor=true;
      if(!readText(editors[0])){editor=editors[0];break;}
      occupiedSince||=Date.now();
      // Gemini can briefly restore a draft while the new chat initializes.
      // Do not overwrite it; wait for Gemini itself to clear the composer.
      if(Date.now()-occupiedSince>=6000)break;
     }
     await pause();
    }
    if(!jobIsActive())return;
    if(!editor)throw Error(sawEditor
     ?'Geminis skrivfält innehåller redan text efter väntetiden.'
     :'WPI hittade inget synligt skrivfält i Gemini-chatten. Kontrollera att sidan visar ”Fråga Gemini” och kopiera AI-loggen.');

    requireTemporaryMode();
    let directReview=false,chatPath='';
    const discoveryKey=normalizedText(chatJob.discoveryPrompt);
    // The user turn may render the place name in bold and omit the Markdown delimiters.
    const matchesDiscovery=query=>!!chatJob.discoveryPrompt&&matchesJobQuery(query,chatJob.discoveryPrompt);
    if(chatJob.discoveryPrompt){
     const discoveryFill=await fillEditorVerified(editor,chatJob.discoveryPrompt);
     editor=discoveryFill.editor;
     if(discoveryFill.replaced){
      wpiDiag('gemini-editor-replaced',{phase:'discovery',...sendSnapshot(editor,chatJob.discoveryPrompt,0)},chatJob.token);
      restartAfterUnsentPrompt('discovery','editor-replaced');
      return;
     }
     if(!discoveryFill.ok){
      editorDifference(editor,chatJob.discoveryPrompt,'discovery',discoveryFill);
      throw Error('WPI kunde inte fylla i Geminis faktasökning.');
     }
     const discoverySendDeadline=Date.now()+12000;
     let discoverySend;
     while(jobIsActive()&&Date.now()<discoverySendDeadline){
      if(deepQueryAll(turnSelector).length||!editorHolds(editor,chatJob.discoveryPrompt))
       throw Error('Gemini-chatten ändrades före faktasökningen skickades.');
      discoverySend=sendButtonFor(editor);
      if(discoverySend)break;
      await pause();
     }
     if(!discoverySend)throw Error('WPI hittade ingen aktiv Skicka-knapp för Geminis faktasökning.');
     if(!jobIsActive())return;
     if(!editorIsLive(editor,chatJob.discoveryPrompt)){
      wpiDiag('gemini-editor-replaced',{phase:'discovery',...sendSnapshot(editor,chatJob.discoveryPrompt,0)},chatJob.token);
      restartAfterUnsentPrompt('discovery','editor-replaced');
      return;
     }
     requireTemporaryMode();
     discoverySentAt=Date.now();
     setStatus('working','Gemini söker fakta om platsen…',true);
     wpiDiag('gemini-discovery-sent',{promptChars:chatJob.discoveryPrompt.length,scoped:discoverySend.scoped,
      fill:discoveryFill.method,hasFocus:discoveryFill.hasFocus,activeIsEditor:discoveryFill.activeIsEditor},chatJob.token);
     const sentDiscovery=await submitPrompt({phase:'discovery',editor,send:discoverySend.button,
      promptText:chatJob.discoveryPrompt,beforeQueries:0,matches:matchesDiscovery});
     if(sentDiscovery.state==='inactive')return;
     if(sentDiscovery.state==='restart'){restartAfterUnsentPrompt('discovery',sentDiscovery.reason);return;}
     discoveryAcceptedAt=firstAcceptedAt=Date.now();
     composerBusyAt=0;
     setStatus('working','Gemini söker fakta om platsen…',true);
     releaseComposerLock?.();

     const discoveryStarted=Date.now(),discoveryDeadline=discoveryStarted+180000;
     let idleSince=0,mismatchSince=0;
     let discoveryChanged=Date.now(),discoverySeen=false,discoveryComplete=false,discoveryCompletion={};
     while(jobIsActive()&&Date.now()<discoveryDeadline){
      const turns=deepQueryAll(turnSelector);
      const queries=turns.filter(turn=>turn.matches('user-query'));
      if(queries.length>1)throw Error('Gemini-chatten fick en extra fråga under faktasökningen.');
      // Mottagningen kan ha bekräftats innan frågan renderades. Kontrollera den här också.
      if(queries.length===1&&queryHasReadableText(queries[0])&&!matchesDiscovery(queries[0])){
       mismatchSince||=Date.now();
       if(Date.now()-mismatchSince>=4000){
        wpiDiag('gemini-send-mismatch',{phase:'discovery-wait'},chatJob.token);
        throw Error('Gemini visar en annan fråga än WPI:s faktasökning. Svaret används inte.');
       }
      }else mismatchSince=0;
      const responses=turns.filter(turn=>turn.matches('model-response'));
      const response=responses.at(-1);
      const generating=responseInProgress();
      if(queries.length===1&&response){
       const reading=responseText(response);
       if(reading){
        discoverySeen=true;
        if(reading!==discoveryReading){discoveryReading=reading;discoveryChanged=Date.now();}
        const stableMs=Date.now()-discoveryChanged;
        // Normally the stop button disappears. Some Gemini layouts leave a
        // matching control visible; eight seconds of unchanged text is then enough.
        // A short text, such as a status line during the search, needs longer.
        // The weak indicator often stays in hidden tabs; when only it remains, 3 s of
        // unchanged substantial text is enough. Gemini still blocks Send until it is done.
        // A short text with only the weak indicator left in a hidden tab gets 8 s: in
        // 0.17.12 both such cases waited 15 s for 41–65 characters that never changed.
        const substantive=substantiveDiscovery(reading);
        const strongGenerating=generating&&responseGenerating();
        // Kort text medan Gemini fortfarande visar att det arbetar är oftast en sökstatus, inte ett
        // färdigt svar: i 0.18.0 avbröts 4 av 6 faktafrågor efter 8 s på 30–115 tecken, och WPI
        // skickade granskningsfrågan mitt i sökningen. Kort text väntar därför tills Gemini slutat
        // arbeta, högst 25 s stillastående (0.18.1).
        const weakOnlyLimit=substantive?(document.hidden?3000:8000):Infinity;
        if((stableMs>=(substantive?2400:6000)&&!generating)||(stableMs>=weakOnlyLimit&&!strongGenerating)||
           stableMs>=(substantive?8000:25000)){
         discoveryComplete=true;
         discoveryCompletion={stableMs,generating,strongGenerating,substantive,indicators:generating?activeIndicators():[]};
         break;
        }
       }
      }
      // If Gemini accepted this job's question but left the idle chat without
      // readable facts, the full review can perform its own search in this chat.
      if(!discoverySeen&&!responseGenerating()&&matchesDiscovery(queries[0])&&
         availableEditors().some(input=>!readText(input))){
       idleSince||=Date.now();
       if(Date.now()-discoveryStarted>=30000&&Date.now()-idleSince>=5000){
        directReview=true;
        break;
       }
      }else idleSince=0;
      await pause();
     }
     if(!jobIsActive())return;
     if(!discoverySeen&&!directReview){
      wpiDiag('gemini-discovery-unreadable',{queries:deepQueryAll('user-query').length,
       responses:deepQueryAll('model-response').length,generating:responseInProgress()},chatJob.token);
      if(!deepQueryAll(turnSelector).length)throw Error('Gemini tog emot faktasökningen men visade varken frågan eller svaret inom tre minuter.');
      throw Error('Gemini visade inget läsbart faktaunderlag för platsen inom tre minuter.');
     }
     chatPath=location.pathname;
     // Ett mycket kort faktasvar räknas som saknade fakta: den fullständiga
     // granskningsfrågan söker då själv i stället för att utgå från underlaget.
     if(discoveryComplete&&!directReview&&!substantiveDiscovery(discoveryReading)){
      directReview=true;
      discoveryCompletion.reason='short-facts';
     }
     if(discoverySeen&&!discoveryComplete&&Date.now()>=discoveryDeadline){
      // Preserve useful text rather than discarding it solely because Gemini's
      // completion indicator failed. The second step will still validate JSON.
      wpiDiag('gemini-discovery-timeout-with-text',{chars:discoveryReading.length},chatJob.token);
     }
     wpiDiag(directReview?'gemini-direct-review-fallback':'gemini-discovery-ready',
      {chars:discoveryReading.length,...discoveryCompletion},chatJob.token);
     setStatus('working',directReview?'Gemini söker källorna i granskningsfrågan…':'Gemini omvandlar faktaunderlaget till WPI-format…',true);
     await acquireComposerLock('review');
     const secondEditorDeadline=Date.now()+20000;
     editor=null;
     while(jobIsActive()&&Date.now()<secondEditorDeadline){
      const editors=availableEditors();
      if(editors.length&&!readText(editors[0])){editor=editors[0];break;}
      await pause();
     }
     if(!editor)throw Error('WPI hittade inte ett tomt Gemini-skrivfält för WPI-svaret.');
    }

    const evidence=chatJob.sourceEvidence;
    const sourceLabel=chatJob.sourceTextPasted?'INKLISTRAD KÄLLTEXT':'KÄLLUTDRAG FRÅN WPI';
    // Med ett läsbart faktaunderlag används följdfrågan, som bara söker efter saknade uppgifter.
    const usesFacts=!!chatJob.discoveryPrompt&&!directReview;
    const reviewBase=usesFacts&&chatJob.followupPrompt?chatJob.followupPrompt:chatJob.prompt;
    const prompt=(usesFacts?'Utgå från faktaunderlaget i ditt föregående svar. Återanvänd dess exakta HTTPS-källor i JSON-svaret.\n\n':'')+
     reviewBase+(evidence?.length?'\n\n'+sourceLabel+': '+JSON.stringify(evidence)+
     '\nBörja med detta källunderlag. Sök vidare efter uppgifter som saknas.':'');
    const firstPrompt=chatJob.discoveryPrompt||prompt;
    // Samma bekräftade chatt: första frågan är jobbets egen och sökvägen har inte bytts.
    const firstQueryIsOwn=queries=>!queries[0]||!queryHasReadableText(queries[0])||matchesJobQuery(queries[0],firstPrompt);
    const reviewFill=await fillEditorVerified(editor,prompt);
    editor=reviewFill.editor;
    if(reviewFill.replaced){
     const phase=chatJob.discoveryPrompt?'review':'single';
     wpiDiag('gemini-editor-replaced',{phase,...sendSnapshot(editor,prompt,chatJob.discoveryPrompt?1:0)},chatJob.token);
     restartAfterUnsentPrompt(phase,'editor-replaced');
     return;
    }
    if(document.activeElement!==editor&&editor.getRootNode()?.activeElement!==editor)
     throw Error('WPI kunde inte fokusera Geminis skrivfält.');
    const promptKey=normalizedText(prompt);
    if(!reviewFill.ok){
     editorDifference(editor,prompt,chatJob.discoveryPrompt?'review':'single',reviewFill);
     throw Error('WPI kunde inte fylla i hela frågan i Geminis skrivfält.');
    }

    const sendDeadline=Date.now()+30000;
    let send;
    while(jobIsActive()&&Date.now()<sendDeadline){
     const expectedQueries=chatJob.discoveryPrompt?1:0;
     const queries=deepQueryAll('user-query');
     if(queries.length!==expectedQueries||(chatJob.discoveryPrompt&&!firstQueryIsOwn(queries))||
        (chatPath&&location.pathname!==chatPath)||!editorHolds(editor,prompt))
      throw Error('Gemini-chatten ändrades före sändning. Starta en ny granskning.');
     // Vänta medan Gemini säkert skriver. Den svaga indikatorn kan ligga kvar i dolda flikar.
     if(responseGenerating()){await pause();continue;}
     send=sendButtonFor(editor);
     if(send)break;
     await pause();
    }
    if(!jobIsActive())return;
    if(!send)throw Error('WPI hittade ingen aktiv Skicka-knapp i Gemini.');
    const reviewPhase=chatJob.discoveryPrompt?'review':'single';
    if(!editorIsLive(editor,prompt)){
     wpiDiag('gemini-editor-replaced',{phase:reviewPhase,...sendSnapshot(editor,prompt,chatJob.discoveryPrompt?1:0)},chatJob.token);
     restartAfterUnsentPrompt(reviewPhase,'editor-replaced');
     return;
    }
    if(!chatJob.discoveryPrompt)requireTemporaryMode();
    if(chatJob.discoveryPrompt&&chatJob.temporary)
     wpiDiag('gemini-temporary-recheck',{phase:'review',visible:temporaryModeVisible()},chatJob.token);
    if(chatJob.discoveryPrompt&&chatJob.temporary&&!temporaryConfirmed)
     throw Error('Geminis tillfälliga chatt är inte bekräftad. Ingen fråga skickades.');
    // Läs faktasvaret igen: Gemini kan ha skrivit klart efter att WPI bedömde det som färdigt.
    let discoveryCharsAtSend=0;
    if(usesFacts){
     const firstResponse=deepQueryAll('model-response')[0];
     const finalDiscovery=firstResponse?responseText(firstResponse):'';
     if(finalDiscovery)discoveryReading=finalDiscovery;
     discoveryCharsAtSend=finalDiscovery.length;
    }
    reviewSentAt=Date.now();
    setStatus('working','Gemini granskar platsen i webbchatten…',true);
    wpiDiag('gemini-review-sent',{promptChars:prompt.length,transport:chatJob.transport,scoped:send.scoped,usesFacts,
     fill:reviewFill.method,hasFocus:reviewFill.hasFocus,activeIsEditor:reviewFill.activeIsEditor,strongIndicators:responseGenerating(),
     followup:usesFacts&&!!chatJob.followupPrompt,discoveryCharsAtSend},chatJob.token);
    const sentReview=await submitPrompt({phase:reviewPhase,editor,send:send.button,promptText:prompt,
     beforeQueries:chatJob.discoveryPrompt?1:0,matches:query=>matchesJobQuery(query,prompt)});
    if(sentReview.state==='inactive')return;
    if(sentReview.state==='restart'){restartAfterUnsentPrompt(reviewPhase,sentReview.reason);return;}
    reviewAcceptedAt=Date.now();
    firstAcceptedAt||=reviewAcceptedAt;
    composerBusyAt=0;
    setStatus('working','Gemini granskar platsen i webbchatten…',true);
    releaseComposerLock?.();

    let answerDeadline=Date.now()+240000;
    let expectedQueries=chatJob.discoveryPrompt?2:1;
    let answer='',lastReading='',lastChanged=Date.now(),responseSeen=false,correctionSent=false,answerPath='';
    let lastNoticeCheck=0,lastFallbackCheck=0,fallbackRaw='',fallbackChangedAt=0,structureLogged=false,rejectedRaw='',rejectedAt=0;
    let fallbackText='',fallbackVersions=0,fallbackSawGenerating=false;
    while(jobIsActive()&&Date.now()<answerDeadline){
     if(!responseSeen&&Date.now()-lastNoticeCheck>=2000&&Date.now()-(reviewSentAt||lastChanged)>=6000){
      lastNoticeCheck=Date.now();
      const limitWord=wpiUsageLimitWord(geminiNoticeText());
      if(limitWord)reportGeminiLimit(limitWord);
     }
     const turns=deepQueryAll(turnSelector);
     const queries=turns.filter(turn=>turn.matches('user-query'));
     if(queries.length>expectedQueries)throw Error('Gemini-chatten fick en extra fråga under granskningen.');
     const response=turns.at(-1);
     const legacyResponse=queries.length===expectedQueries&&response?.matches('model-response');
     if(!legacyResponse&&!responseSeen&&!correctionSent&&Date.now()-lastFallbackCheck>=1000&&
        Date.now()-(reviewAcceptedAt||Date.now())>=3000){
      lastFallbackCheck=Date.now();
      if(!structureLogged&&Date.now()-reviewAcceptedAt>=15000&&!turns.length){
       structureLogged=true;
       wpiDiag('gemini-chat-structure',{phase:'waiting',...chatStructure()},chatJob.token);
      }
      const found=fallbackAnswer();
      if(!found)showJsonAsCode();
      // 0.18.34: ett eget svar som inte går att importera och som legat stilla i 10 s avslutar
      // granskningen med felorsaken, i stället för att vänta ut fyraminutersgränsen.
      if(!found&&fallbackRejected){
       if(fallbackRejected.raw!==rejectedRaw){rejectedRaw=fallbackRejected.raw;rejectedAt=Date.now();}
       else if(Date.now()-rejectedAt>=10000&&!responseGenerating()){
        rawFinalAnswer=fallbackRejected.raw;
        lastAnswerIssue=fallbackRejected.issue||'Svaret kunde inte importeras.';
        wpiDiag('gemini-fallback-rejected',{issue:lastAnswerIssue.split(':')[0].slice(0,80),stableMs:Date.now()-rejectedAt},chatJob.token);
        break;
       }
      }
      if(found){
       // 0.18.38: före denna version godtogs svaret efter 2–3 s stillhet även medan Gemini arbetade,
       // eftersom de gamla stopptecknen saknas på den nya sidan. Fliken stängdes och ett senare svar
       // med webbsökning gick förlorat (laddstationer 20 dec). Nu krävs att Gemini är klar, högst 20 s
       // väntan om stopptecknet hänger kvar, och ett svar utan källor får vänta tills 30 s efter frågan.
       // 0.18.39: 10 s, och ingen väntan när Gemini skriver att sökningen inte gick.
       if(found.answer!==fallbackText){fallbackText=found.answer;fallbackRaw=found.raw;fallbackChangedAt=Date.now();fallbackVersions++;}
       const stable=Date.now()-fallbackChangedAt;
       const generating=responseGenerating()||newPageGenerating();
       if(generating)fallbackSawGenerating=true;
       const sinceSend=Date.now()-(reviewAcceptedAt||reviewSentAt||fallbackChangedAt);
       const weak=!found.sources&&!geminiSaysSearchFailed(answerSummary(found.answer));
       if(stable>=(generating?20000:3000)&&(!weak||sinceSend>=GEMINI_WEAK_ANSWER_WAIT_MS)){
        answer=found.answer;rawFinalAnswer=found.raw;answerPath||=location.pathname;
        wpiDiag('gemini-answer-fallback',{kind:found.kind,node:found.kind==='page'?'':nodePath(found.node),
         stableMs:stable,sinceSendMs:sinceSend,generating,sawGenerating:fallbackSawGenerating,versions:fallbackVersions,
         candidates:fallbackCandidates,sources:found.sources,indicators:activeIndicators(),...chatStructure()},chatJob.token);
        break;
       }
      }
     }
     if(legacyResponse){
      if(!responseSeen){responseSeen=true;answerPath||=location.pathname;wpiDiag('gemini-chat-response-seen',{},chatJob.token);}
      const code=[...response.querySelectorAll('pre,code')];
      const candidates=[...new Set([...code.map(node=>node.textContent.trim()),...code.map(readText),responseText(response),readText(response)])].filter(Boolean);
      const reading=JSON.stringify(candidates);
      if(reading!==lastReading){
       rawFinalAnswer=candidates.find(value=>value.includes('{'))||candidates[0]||'';
       lastReading=reading;
       lastChanged=Date.now();
       answer=readAnswer(candidates);
      }
      const responseStopped=!responseInProgress();
      const stableFor=Date.now()-lastChanged;
      // I dolda flikar ligger Geminis "svarar"-tecken ofta kvar efter ett färdigt svar.
      // Ett fullständigt JSON-svar med rätt plats-ID kan inte vara avbrutet: ett avkortat
      // JSON går inte att tolka. Därför räcker 3 s stillastående text i en dold flik.
      const indicatorFallbackMs=document.hidden?3000:8000;
      if(answer&&stableFor>=2000&&(responseStopped||stableFor>=indicatorFallbackMs)){
       if(!responseStopped)wpiDiag('gemini-stable-background-answer',{stableMs:stableFor,hidden:document.hidden,
        indicators:activeIndicators()},chatJob.token);
       break;
      }
      // Text utan JSON kan vara en faktatabell före JSON-blocket, med en sökpaus emellan.
      // Vänta då längre innan svaret bedöms som färdigt utan JSON.
      const missingJsonPause=/\{/.test(rawFinalAnswer)?3000:10000;
      // Kräv normalt att "svarar"-tecknet släppt. Om det ligger kvar räcker 15 s oförändrad
      // text i en dold flik (30 s i en synlig), så att ett ogiltigt svar inte väntar ut
      // fyraminutersgränsen utan rättningsfråga. Finns JSON i svaret och syns inte Geminis
      // stoppknapp räcker 6 s i en dold flik: i loggarna låg trasig JSON stilla i 15 s tre
      // gånger, med bara den svaga indikatorn kvar.
      const brokenJsonSettled=document.hidden&&/\{/.test(rawFinalAnswer)&&!responseGenerating();
      const stuckIndicatorMs=lastAnswerParsed?3000:brokenJsonSettled?6000:document.hidden?15000:30000;
      if(!answer&&rawFinalAnswer&&stableFor>=missingJsonPause&&(responseStopped||stableFor>=stuckIndicatorMs)){
       const limitWord=wpiUsageLimitWord(rawFinalAnswer)||wpiUsageLimitWord(geminiNoticeText());
       if(limitWord)reportGeminiLimit(limitWord);
       if(!responseStopped)wpiDiag('gemini-correction-without-stop',{stableMs:stableFor,hidden:document.hidden,
        parsed:lastAnswerParsed,indicators:activeIndicators(),correctionSent},chatJob.token);
       if(correctionSent)break;
       originalFinalAnswer=rawFinalAnswer;
       originalParseIssue=lastAnswerIssue;
       const correctionPrompt=`Ditt senaste svar kunde inte importeras: ${lastAnswerIssue}\nReturnera nu endast ett korrigerat giltigt JSON-objekt i ett json-kodblock. Sätt raka dubbla citattecken runt varje nyckel och sträng, ta bort kommatecken före } eller ] och skriv eventuella radbrytningar i strängar som \\n. Behåll samma fakta och exakt placeId ${chatJob.placeId}. Använd exakt nycklarna schemaVersion, placeId, placeName, summary, sources, verifiedOpeningHours, categorySuggestion, descriptionSuggestion, openingHoursNote och checks. Varje kontrollrad ska vara [fält,statuskod,förslag som sträng,kort förklaring,käll-ID-lista]. Services-förslaget ska vara en kommaseparerad sträng, aldrig en JSON-lista. Returnera exakt en kontrollrad för Namn, Kategori, Gatunamn, Husnummer, Ort, Beskrivning, Webbplats, Telefon, Services, Öppettider och Verksamhetsstatus. Bevara uppgifter om stängning, flytt och framtida nedläggning med källa.`;
       await acquireComposerLock('correction');
       const correctionEditorDeadline=Date.now()+15000;
       let correctionEditor;
       while(jobIsActive()&&Date.now()<correctionEditorDeadline){
        const editors=availableEditors();
        if(editors.length&&!readText(editors[0])){correctionEditor=editors[0];break;}
        await pause();
       }
       if(!correctionEditor)throw Error('Gemini-svaret var ogiltigt och WPI hittade inget skrivfält för automatisk rättning.');
       const correctionFill=await fillEditorVerified(correctionEditor,correctionPrompt);
       correctionEditor=correctionFill.editor;
       if(correctionFill.replaced){
        wpiDiag('gemini-editor-replaced',{phase:'correction',...sendSnapshot(correctionEditor,correctionPrompt,expectedQueries)},chatJob.token);
        restartAfterUnsentPrompt('correction','editor-replaced');
        return;
       }
       if(!correctionFill.ok){
        editorDifference(correctionEditor,correctionPrompt,'correction',correctionFill);
        throw Error('WPI kunde inte fylla i den automatiska rättningsfrågan.');
       }
       const correctionSendDeadline=Date.now()+12000;
       let correctionSend;
       while(jobIsActive()&&Date.now()<correctionSendDeadline){
        const queries=deepQueryAll('user-query');
        if(queries.length!==expectedQueries||!firstQueryIsOwn(queries)||
           (answerPath&&location.pathname!==answerPath)||!editorHolds(correctionEditor,correctionPrompt))
         throw Error('Gemini-chatten ändrades före den automatiska rättningen.');
        correctionSend=sendButtonFor(correctionEditor);
        if(correctionSend)break;
        await pause();
       }
       if(!correctionSend)throw Error('WPI hittade ingen aktiv Skicka-knapp för automatisk rättning.');
       if(!jobIsActive())return;
       if(!editorIsLive(correctionEditor,correctionPrompt)){
        wpiDiag('gemini-editor-replaced',{phase:'correction',...sendSnapshot(correctionEditor,correctionPrompt,expectedQueries)},chatJob.token);
        restartAfterUnsentPrompt('correction','editor-replaced');
        return;
       }
       if(chatJob.temporary)
        wpiDiag('gemini-temporary-recheck',{phase:'correction',visible:temporaryModeVisible()},chatJob.token);
       if(chatJob.temporary&&!temporaryConfirmed)
        throw Error('Geminis tillfälliga chatt är inte bekräftad. Ingen rättningsfråga skickades.');
       setStatus('correcting','Gemini rättar sitt WPI-svar automatiskt…',true);
       wpiDiag('gemini-correction-sent',{reason:lastAnswerIssue,scoped:correctionSend.scoped},chatJob.token);
       const sentCorrection=await submitPrompt({phase:'correction',editor:correctionEditor,send:correctionSend.button,
        promptText:correctionPrompt,beforeQueries:expectedQueries,matches:query=>queryMatchesPrompt(query,correctionPrompt)});
       if(sentCorrection.state==='inactive')return;
       if(sentCorrection.state==='restart'){restartAfterUnsentPrompt('correction',sentCorrection.reason);return;}
       correctionSent=true;
       expectedQueries++;
       lastReading='';lastChanged=Date.now();responseSeen=false;rawFinalAnswer='';
       answerDeadline=Date.now()+60000;
       composerBusyAt=0;
       setStatus('correcting','Gemini rättar sitt WPI-svar automatiskt…',true);
       releaseComposerLock?.();
      }
     }
     await pause();
    }
    if(!jobIsActive())return;
    if(!answer&&!rawFinalAnswer)wpiDiag('gemini-chat-structure',{phase:'timeout',...chatStructure()},chatJob.token);
    const debugData={
     token:chatJob.token,placeId:String(chatJob.placeId),capturedAt:Date.now(),
     discoveryAnswer:typeof discoveryReading==='string'?discoveryReading:'',
     finalAnswer:rawFinalAnswer,originalFinalAnswer,originalParseIssue,parseIssue:answer?'':lastAnswerIssue
    };
    GM_setValue(base+'-debug',debugData);
    GM_setValue('wpi-gemini-last-debug',debugData);
    if(!answer)throw Error(correctionSent&&!rawFinalAnswer?
     'Gemini gav inget rättningssvar. Första slutsvaret sparades i Gemini testdata.':
     rawFinalAnswer?'WPI förkastade Geminis slutsvar: '+lastAnswerIssue:
     'WPI såg inget läsbart slutsvar i Gemini-chatten.');
    const sourceCount=geminiAnswerSourceCount(answer);
    let noSources=false;
    // Inklistrad text har oftast inga källänkar. Där är ett svar utan källor det väntade.
    let searchFailed=false;
    if(sourceCount===0&&chatJob.purpose!=='pasted-text'){
     const searchRetryKey=base+'-search-retry';
     const searchRetries=Number(GM_getValue(searchRetryKey,0))||0;
     try{searchFailed=geminiSaysSearchFailed(parseWpiJson(answer).value?.summary);}catch(_){searchFailed=false;}
     wpiDiag('gemini-no-sources',{attempt:searchRetries+1,chars:answer.length,flow,searchFailed},chatJob.token);
     if(searchRetries<1&&chatJob.temporary&&!searchFailed){
      GM_setValue(searchRetryKey,searchRetries+1);
      requeueWithoutSources();
      return;
     }
     noSources=true;
    }
    wpiDiag('gemini-answer-ready',{chars:answer.length,sources:sourceCount,transport:chatJob.transport},chatJob.token);
    GM_setValue(base+'-answer',{
     json:answer,noSources,searchFailed,sourceUrls:evidence?.map(page=>page.url)||[],
     baseHouseNumberSources:evidence?.length&&evidence.every(page=>page.metadataPartialAddress)?
      evidence.map(page=>({title:page.title||'Butikssidan',url:page.url})):[],
     manualBaseHouseNumberSource:chatJob.manualBaseHouseNumberSource,
     manualHouseNumberUnverified:chatJob.manualHouseNumberUnverified,
     chars:answer.length,copiedAt:Date.now(),transport:chatJob.transport
    });
    setStatus('answer-ready','Gemini-chatten är klar.',true);
   }catch(error){
    if(!jobIsActive())return;
    const submitted=!!GM_getValue(statusKey,null)?.submitted;
    const existingDebug=GM_getValue(base+'-debug',null);
    if(!existingDebug){
     const debugData={token:chatJob.token,placeId:String(chatJob.placeId),capturedAt:Date.now(),
      discoveryAnswer:discoveryReading,finalAnswer:rawFinalAnswer,originalFinalAnswer,originalParseIssue,parseIssue:String(error.message||error)};
     GM_setValue(base+'-debug',debugData);
     GM_setValue('wpi-gemini-last-debug',debugData);
    }
    wpiDiag('gemini-worker-error',{submitted,reason:diagReason(error.message||error)},chatJob.token);
    setStatus('error',String(error.message||error),submitted);
   }finally{
    releaseComposerLock?.();
    observer.disconnect();
    document.removeEventListener('visibilitychange',wake);
    window.removeEventListener('focus',wake);
    if(wakeListener!=null)try{GM_removeValueChangeListener(wakeListener);}catch(_){}
   }
  })();
  return;
 }

 const parseStreamForWpiJson=(raw,accept)=>{
  const queue=[String(raw??'').replace(/^\)\]\}'\s*/,'').trim()];
  const seenText=new Set();
  const parse=text=>{
   try{return JSON.parse(text);}catch(_){return null;}
  };

  while(queue.length){
   const value=queue.pop();
   if(Array.isArray(value)){
    for(const item of value)queue.push(item);
    continue;
   }
   if(value&&typeof value==='object'){
    if(Array.isArray(value.checks)&&accept(value))return JSON.stringify(value);
    for(const item of Object.values(value))queue.push(item);
    continue;
   }
   if(typeof value!=='string'||seenText.has(value))continue;
   seenText.add(value);
   const parsed=parse(value);
   if(parsed!==null){
    queue.push(parsed);
    continue;
   }

   // StreamGenerate separates some JSON payloads with a decimal length line.
   // Delimiters also work when the payload has non-ASCII text or spans several lines.
   const frames=value.split(/(?:^|\r?\n)\d+\r?\n(?=\s*[\[{])/).filter(Boolean);
   if(frames.length>1||frames[0]!==value){
    for(const frame of frames)queue.push(frame.trim());
    continue;
   }

   // Model text can surround a JSON block with Markdown or commentary. Decode
   // each top-level JSON object starting with the schema marker as a unit.
   const starts=[...value.matchAll(/\{\s*"schemaVersion"\s*:/g)].slice(-32);
   for(const match of starts.reverse()){
    let depth=0,quoted=false,escaped=false;
    const limit=Math.min(value.length,match.index+128000);
    for(let i=match.index;i<limit;i++){
     const char=value[i];
     if(quoted){
      if(escaped)escaped=false;
      else if(char==='\\')escaped=true;
      else if(char==='"')quoted=false;
     }else if(char==='"'){
      quoted=true;
     }else if(char==='{'){
      depth++;
     }else if(char==='}'&&--depth===0){
      const answer=parse(value.slice(match.index,i+1));
      if(Array.isArray(answer?.checks)&&accept(answer))return JSON.stringify(answer);
      break;
     }
    }
   }

   for(const line of value.split(/\r?\n/)){
    const ending=line.trim();
    if(ending===value||!/^[[{]/.test(ending))continue;
    const nested=parse(ending);
    if(nested!==null)queue.push(nested);
   }
  }
  return '';
 };

 // Describe small transport replies without keeping arbitrary strings or identifiers.
 const describeShortGeminiReply=raw=>{
  const body=raw.trim();
  const hasGuard=body.startsWith(")]}'");
  const payload=(hasGuard?body.slice(4):body).trim();
  const tags=['wrb.fr','er','e','di','af.httprm'];
  const errorCodes=new Set();
  let remainingNodes=80;
  const describe=(value,depth=0)=>{
   if(--remainingNodes<0||depth>7)return '…';
   if(Array.isArray(value)){
    const tag=tags.includes(value[0])?value[0]:'';
    if(tag==='er'||tag==='e'){
     // Inspect only the simple numeric values directly in an error row.
     for(const item of value.slice(1)){
      if(Number.isInteger(item)&&item>=0&&item<=999)errorCodes.add(item);
     }
    }
    return value.slice(0,10).map((item,index)=>index===0&&tag?tag:describe(item,depth+1));
   }
   if(value===null)return null;
   if(typeof value==='string'){
    if(/^[\s]*[\[{]/.test(value)){
     try{return {encoded:describe(JSON.parse(value),depth+1)};}catch(_){}
    }
    return 'str('+value.length+')';
   }
   if(typeof value==='object')return 'object('+Object.keys(value).length+')';
   return typeof value;
  };
  const frames=[];
  const framed=payload.split(/(?:^|\r?\n)\d+\r?\n(?=\s*[\[{])/);
  let undecoded=0;
  for(const frame of framed){
   const text=frame.trim();
   if(!text)continue;
   try{frames.push(describe(JSON.parse(text)));}
   catch(_){undecoded++;}
  }
  return {hasGuard,kind:!payload?'empty':payload[0]==='<'?'html':frames.length?'json':'text',
   frames,undecoded,errorRowNumbers:[...errorCodes]};
 };

 const extractBoot=(html,key)=>{
  const rx=new RegExp('"'+key+'"\\s*:\\s*"([^"]+)"');
  const m=String(html||'').match(rx);
  return m?.[1]||'';
 };

 const uuid=()=>{
  try{return crypto.randomUUID().toUpperCase();}catch(_){}
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{
   const r=Math.random()*16|0,v=c==='x'?r:(r&3|8);
   return v.toString(16);
  }).toUpperCase();
 };

 const buildModernInner=(prompt,requestUuid)=>{
  // Browser-shaped single-turn request. Keep it stateless and temporary.
  const inner=Array(97).fill(null);
  inner[0]=[String(prompt)];
  inner[1]=[navigator.language||'sv-SE'];
  inner[2]=['','','',null,null,null,null,null,null,''];
  inner[6]=[0];
  inner[7]=1;
  inner[10]=1;
  inner[11]=0;
  inner[17]=[[0]];
  inner[18]=0;
  inner[27]=1;
  inner[30]=[4];
  inner[41]=[2];
  inner[45]=1;       // temporary chat
  inner[53]=0;
  inner[59]=requestUuid;
  inner[61]=[];
  inner[68]=2;       // suppress account memory in temporary mode
  return inner;
 };

 const geminiRequest=async prompt=>{
  // Refresh boot metadata from the logged-in same-origin page.
  const bootRes=await fetch('/app',{
   method:'GET',
   credentials:'include',
   cache:'no-store',
   redirect:'follow'
  });
  const bootHtml=await bootRes.text();

  if(!bootRes.ok)
   throw Error('Gemini /app gav HTTP '+bootRes.status+'.');

  const bl=extractBoot(bootHtml,'cfb2h');
  const sid=extractBoot(bootHtml,'FdrFJe');
  const at=extractBoot(bootHtml,'SNlM0e')||extractBoot(bootHtml,'thykhd');
  const requestUuid=uuid();

  const inner=buildModernInner(prompt,requestUuid);
  const body=new URLSearchParams();
  body.set('f.req',JSON.stringify([null,JSON.stringify(inner)]));
  if(at)body.set('at',at);

  const qs=new URLSearchParams();
  if(bl)qs.set('bl',bl);
  if(sid)qs.set('f.sid',sid);
  qs.set('hl',(navigator.language||'sv-SE').split('-')[0]||'sv');
  qs.set('pageId','none');
  qs.set('_reqid',String(100000+Math.floor(Math.random()*899999)));
  qs.set('rt','c');

  const headers={
   'content-type':'application/x-www-form-urlencoded;charset=UTF-8',
   'x-same-domain':'1',
   'x-goog-ext-525005358-jspb':JSON.stringify([requestUuid,1]),
   'x-goog-ext-73010989-jspb':'[0]',
   'x-goog-ext-73010990-jspb':'[0,0,0]'
  };

  const url='/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?'+qs.toString();
  const res=await fetch(url,{
   method:'POST',
   credentials:'include',
   headers,
   body:body.toString(),
   redirect:'follow'
  });

  const raw=await res.text();
  return {
   ok:res.ok,
   status:res.status,
   raw,
   meta:{
    bl:!!bl,
    sid:!!sid,
    at:!!at,
    bytes:raw.length
   }
  };
 };

 const job=GM_getValue(JOB_KEY,null);
 if(job?.token!==urlToken||!job.prompt)return;

 void (async()=>{
  const base='wpi-gemini-'+job.token;

  try{
   const progress=message=>GM_setValue(base+'-status',{state:'working',message,at:Date.now()});
   wpiDiag('gemini-worker-start',{sourceSearch:!!job.sourcePrompt,sourceHint:!!job.sourceHint},job.token);
   let reviewContextPrefix='';
   let reviewContextSuffix='';
   let evidence=job.sourceEvidence;
   let sourceFailure='';
   if(job.sourcePrompt){
    const tried=new Set();
    const rejectedDiscoveryUrls=[];
    const maxRounds=job.storeAddress?2:1;
    let waitingTimedOut=false;
    for(let round=1;round<=maxRounds;round++){
     progress(round===1?'Gemini söker efter platsens officiella webbplats…':
      'Ingen butikssida verifierades. Gemini söker efter en annan källa…');
     const sourcePrompt=round===1?job.sourcePrompt:
      job.sourcePrompt+'\n\nWPI hittade ingen verifierbar butikssida vid första sökningen. Gör en ny webbsökning med verksamhetens namn och ort tillsammans med ”butik”, ”våra butiker” eller ”öppettider”. Sök efter den kundinriktade butikssidan, butikskatalogen eller den officiella startsida som leder dit. Undvik karriärsidor, platsannonser och rekryteringssajter. Ange inte någon av följande redan prövade länkar: '+JSON.stringify(rejectedDiscoveryUrls)+'.';
     const sourceUrls=[];
     try{
      const discovery=await geminiRequest(sourcePrompt);
      wpiDiag('gemini-source-search-response',{http:discovery.status,chars:discovery.raw.length,round},job.token);
      const found=discovery.ok&&parseStreamForWpiJson(discovery.raw,value=>value.schemaVersion==='wpi-ai-source-1');
      const data=found?JSON.parse(found):null;
      if(data?.schemaVersion==='wpi-ai-source-1'){
       const candidates=Array.isArray(data.urls)?[data.url,...data.urls]:[data.url];
       for(const candidate of candidates.slice(0,3)){
        if(typeof candidate!=='string'||!candidate)continue;
        try{
         const url=new URL(candidate);
         if(url.protocol==='https:'&&!url.username&&!url.password&&!sourceUrls.includes(url.href))sourceUrls.push(url.href);
        }catch(_){}
       }
      }
     }catch(e){
      console.warn('[WPI Gemini] Kunde inte läsa källsökningens svar',e);
     }
     if(GM_getValue(JOB_KEY,null)?.token!==job.token)return;
     wpiDiag('gemini-source-candidate',{found:!!sourceUrls.length,count:sourceUrls.length,round},job.token);
     const fallbackUrls=round===1?[job.chatgptSourceUrl,job.existingSourceUrl].filter(Boolean):[];
     const candidates=[...new Set([...sourceUrls.slice(0,2),...fallbackUrls])];
     for(const sourceUrl of candidates){
      const key=new URL(sourceUrl);
      key.hash='';
      if(tried.has(key.href))continue;
      tried.add(key.href);
      if(round===1&&sourceUrls.includes(sourceUrl))rejectedDiscoveryUrls.push(key.origin+key.pathname);
      wpiDiag('gemini-source-attempt',{
       round,origin:sourceUrls.includes(sourceUrl)?'gemini':sourceUrl===job.chatgptSourceUrl?'chatgpt':'wme'
      },job.token);
      progress('WPI hämtar text från en möjlig platskälla…');
      GM_setValue(base+'-source-request',sourceUrl);
      sourceFailure='WPI fick inget svar från källhämtningen.';
      const deadline=Date.now()+50000;
      let replied=false;
      while(Date.now()<deadline){
       if(GM_getValue(JOB_KEY,null)?.token!==job.token)return;
       const reply=GM_getValue(base+'-source-reply',null);
       if(reply?.requested===sourceUrl){
        replied=true;
        evidence=reply.pages;
        sourceFailure=evidence?.length?'':(reply.error||'Källsidan kunde inte hämtas.');
        break;
       }
       await new Promise(resolve=>setTimeout(resolve,500));
      }
      GM_deleteValue(base+'-source-request');
      waitingTimedOut=!replied;
      if(evidence?.length||waitingTimedOut)break;
     }
     if(evidence?.length||waitingTimedOut)break;
    }
   }
   if(job.storeAddress&&!evidence?.length&&!sourceFailure){
    sourceFailure='Ingen butikssida för den angivna adressen kunde verifieras.';
   }
   if(evidence?.length){
    if(job.storeAddress){
     reviewContextPrefix='Behåll WME:s verksamhetsidentitet. Webbplatsförslag ska vara en butikslänk som WPI har kontrollerat i källutdragen.\n\n';
    }
    const sourceLabel=job.sourceTextPasted?'INKLISTRAD KÄLLTEXT':'KÄLLUTDRAG FRÅN WPI';
    reviewContextSuffix='\n\n'+sourceLabel+': '+JSON.stringify(evidence)+
     '\nBörja med detta källunderlag. Följ sökreglerna ovan för varje uppgift som saknas.';
    progress('Gemini granskar platsen med text från källsidan…');
   }else{
    progress(sourceFailure?'Källhämtningen misslyckades. Gemini granskar övriga fält…':'Gemini granskar platsen…');
   }
   let invalidFormat=false;
   const acceptsReview=value=>{
    if(!/^wpi-ai-0\.[567]$/.test(value.schemaVersion)||String(value.placeId)!==String(job.placeId))return false;
    try{
     const {checks}=expandCompactWpiAnswer(value);
     if(checks.length>0&&checks.length<=50&&checks.every(check=>
      typeof check?.field==='string'&&acceptedStatuses.includes(check.status)))return true;
    }catch(_){}
    invalidFormat=true;
    return false;
   };
   let answer='';
   let result;
   for(let attempt=1;attempt<=2;attempt++){
    if(GM_getValue(JOB_KEY,null)?.token!==job.token)return;
    const useExpanded=attempt===2&&!!job.retryPrompt;
    const reviewPrompt=reviewContextPrefix+(useExpanded?job.retryPrompt:job.prompt)+reviewContextSuffix;
    if(attempt===2)progress(useExpanded?'WPI försöker igen med det längre JSON-formatet…':
     'Gemini gav inget läsbart granskningssvar. WPI försöker igen…');
    invalidFormat=false;
    wpiDiag('gemini-review-sent',{promptChars:reviewPrompt.length,attempt,useExpanded},job.token);
    result=await geminiRequest(reviewPrompt);
    if(GM_getValue(JOB_KEY,null)?.token!==job.token)return;
    wpiDiag('gemini-review-response',{
     http:result.status,chars:result.raw.length,attempt,
     ...(result.raw.length<=1024?{shortReply:describeShortGeminiReply(result.raw)}:{})
    },job.token);

    if(!result.ok){
     throw Error(
      'Gemini StreamGenerate gav HTTP '+result.status+
      ' (bl '+(result.meta.bl?'ja':'nej')+
      ', sid '+(result.meta.sid?'ja':'nej')+
      ', token '+(result.meta.at?'ja':'nej')+').'
     );
    }
    answer=parseStreamForWpiJson(result.raw,acceptsReview);
    if(answer)break;
    wpiDiag('gemini-review-json-missing',{attempt,invalidFormat},job.token);
   }
   if(!answer){
    const message=invalidFormat?'Geminis svar hade ogiltiga kontrollrader även efter omförsöket.':
     'Gemini gav inget komplett granskningssvar efter två försök.';
    throw Error(message+' HTTP '+result.status+', '+result.raw.length+' tecken.'+
     (!invalidFormat?' Kontrollera i Gemini om användningsgränsen har nåtts eller ett fel visas.':''));
   }

   wpiDiag('gemini-answer-ready',{chars:answer.length},job.token);
   GM_setValue(base+'-answer',{
    json:answer,
    sourceFailure,
    sourceUrls:evidence?.map(page=>page.url)||[],
    verifiedStorePage:job.storeAddress&&evidence?.length?{url:evidence[0].url,title:evidence[0].title}:undefined,
    storeCheck:!!job.storeAddress,
    verifiedHouseNumber:evidence?.length?job.storeAddress?.providerHouseNumber:undefined,
    baseHouseNumberSources:evidence?.length&&evidence.every(page=>page.metadataPartialAddress)?
     evidence.map(page=>({title:page.title||'Butikssidan',url:page.url})):[],
    manualBaseHouseNumberSource:job.manualBaseHouseNumberSource,
    manualHouseNumberUnverified:job.manualHouseNumberUnverified,
    chars:answer.length,
    copiedAt:Date.now(),
    transport:'gemini-web-streamgenerate'
   });

   GM_setValue(base+'-status',{
    state:'answer-ready',
    message:'Gemini Web-backend klar.',
    at:Date.now(),
    transport:'streamgenerate'
   });

  }catch(e){
   if(GM_getValue(JOB_KEY,null)?.token!==job.token)return;
   wpiDiag('gemini-worker-error',{},job.token);
   console.error('[WPI Gemini direct worker]',e);
   try{
    GM_setValue(base+'-status',{
     state:'error',
     message:String(e.message||e),
     at:Date.now(),
     transport:'streamgenerate'
    });
   }catch(_){}
  }
 })();
 return;
}



const wpiChatgptJobKey=lane=>'wpi-chatgpt-job-bridge136-v1:'+lane;
const wpiChatgptWorkerKey=lane=>'wpi-chatgpt-worker-bridge136-v1:'+lane;
const wpiConversationPath=value=>/^\/c\/[a-z0-9-]{16,}$/i.test(String(value||''))?String(value):'';

if(location.hostname==='chatgpt.com'){
 const ss={
  get:k=>{try{return sessionStorage.getItem(k);}catch(_){return null;}},
  set:(k,v)=>{try{sessionStorage.setItem(k,v);}catch(_){}}
 };
 let navUrl='';
 try{navUrl=String(performance.getEntriesByType('navigation')[0]?.name||'');}catch(_){}
 const initialParams=new URLSearchParams(new URL(navUrl||location.href).search);
 const pageParams=new URLSearchParams(location.search);
 const lane=pageParams.get('wpi_lane')||initialParams.get('wpi_lane');
 if(lane && /^[a-z0-9-]+$/i.test(lane))ss.set('wpi-lane-136',lane);
 const workerLane=lane&&/^[a-z0-9-]+$/i.test(lane)?lane:ss.get('wpi-lane-136');
 if(!workerLane)return;
 const workerFlag=/[?&]wpi_worker=1(?:&|#|$)/;
 if(workerFlag.test(location.search)||workerFlag.test(navUrl))ss.set('wpi-worker-136','1');
 if(ss.get('wpi-worker-136')!=='1')return;

 const ownerParam=pageParams.get('wpi_owner')||initialParams.get('wpi_owner');
 if(ownerParam)ss.set('wpi-owner-136',ownerParam);
 const workerOwner=ownerParam||ss.get('wpi-owner-136')||'';
 const sameWorkerJob=(a,b)=>a?.token===b?.token && String(a?.workerOwner||'')===String(b?.workerOwner||'');
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));
 const WORKER_KEY=wpiChatgptWorkerKey(workerLane);
 const JOB_KEY=wpiChatgptJobKey(workerLane);

 const visible=el=>{
  if(!el)return false;
  const r=el.getBoundingClientRect?.();
  const s=getComputedStyle(el);
  return !!(r&&r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden');
 };

 const uiText=el=>String(
  el?.getAttribute?.('aria-label') ||
  el?.getAttribute?.('title') ||
  el?.innerText ||
  el?.textContent ||
  ''
 ).replace(/\s+/g,' ').trim();

 const getComposer=()=>{
  return [...document.querySelectorAll(
   '#prompt-textarea,[data-testid="prompt-textarea"],div[contenteditable="true"][role="textbox"]'
  )].find(el=>el.isConnected && visible(el)) || null;
 };

 const composerText=el=>{
  if(!el)return '';
  return String(el.innerText||el.textContent||el.value||'').trim();
 };

 // Keep punctuation, joiners and visible characters significant.
 const normalizedPrompt=text=>String(text||'').normalize('NFC')
  .replace(/[\u200B\uFEFF]/g,'').replace(/\s+/g,' ').trim();

 const promptDifference=(actual,expected,token)=>{
  const left=Array.from(normalizedPrompt(expected));
  const right=Array.from(normalizedPrompt(actual));
  let start=0;
  while(start<left.length && start<right.length && left[start]===right[start])start++;
  let leftEnd=left.length,rightEnd=right.length;
  while(leftEnd>start && rightEnd>start && left[leftEnd-1]===right[rightEnd-1]){
   leftEnd--;rightEnd--;
  }
  const countTypes=chars=>{
   const counts={whitespace:0,format:0,letterOrNumber:0,other:0};
   for(const char of chars){
    if(/\s/u.test(char))counts.whitespace++;
    else if(/\p{Cf}/u.test(char))counts.format++;
    else if(/[\p{L}\p{N}]/u.test(char))counts.letterOrNumber++;
    else counts.other++;
   }
   return counts;
  };
  const excerpt=(chars,end)=>({
   före:chars.slice(Math.max(0,start-24),start).join(''),
   skillnad:chars.slice(start,Math.min(end,start+48)).join(''),
   antalTeckenISkillnad:end-start,
   efter:chars.slice(end,end+24).join('')
  });
  try{
   const key='wpi-prompt-comparison-v1';
   const previous=GM_getValue(key,[]);
   const records=Array.isArray(previous)?previous:[];
   const current={token,tid:new Date().toISOString(),position:start,
    förväntat:excerpt(left,leftEnd),skrivfält:excerpt(right,rightEnd)};
   GM_setValue(key,[...records.filter(record=>record?.token!==token).slice(-7),current]);
  }catch(_){}
  return {offset:start,expected:countTypes(left.slice(start,leftEnd)),
   actual:countTypes(right.slice(start,rightEnd))};
 };
 const promptTextMatches=(actual,expected)=>{
  const actualText=normalizedPrompt(actual);
  const expectedText=normalizedPrompt(expected);
  if(actualText===expectedText)return true;
  // The editor can insert a space immediately before a URL in this JSON field.
  const websitePrefix=/"website":" (?=https?:\/\/[^"\s]+")/gi;
  return actualText.replace(websitePrefix,'"website":"')===
   expectedText.replace(websitePrefix,'"website":"');
 };
 const promptMatches=(el,prompt)=>!!el && promptTextMatches(composerText(el),prompt);

 const findClickableByText=patterns=>{
  const nodes=[
   ...document.querySelectorAll('button,a,[role="button"],[role="menuitem"],[role="option"]')
  ].filter(visible);

  return nodes.find(el=>{
   const t=uiText(el);
   return patterns.some(rx=>rx.test(t));
  })||null;
 };

 const temporaryControlState=control=>{
  if(!control)return false;
  const label=String(control.getAttribute('aria-label')||'').trim();
  // ChatGPTs Work-UI markerar aktivt läge genom att byta knapptexten.
  // Godkänn inga generella state/pressed-värden: de kan tillhöra andra kontroller.
  return /^(stäng av tillfällig chatt|turn off temporary chat)\b/i.test(label);
 };

 const ensureChatgptTemporary=async job=>{
  const identity=node=>[
   uiText(node),node.getAttribute('aria-label'),node.getAttribute('aria-description'),
   node.getAttribute('title'),node.getAttribute('data-testid'),node.getAttribute('data-state')
  ].filter(Boolean).join(' ');
  const allControls=()=>[...document.querySelectorAll(
   'button,a,[role="button"],[role="menuitem"],[role="switch"]'
  )].filter(visible);
  const controls=()=>{
   const named=allControls().filter(node=>
    /temporary|tillfällig|incognito|inkognito|private|privat/i.test(identity(node))&&
    !/save|spara/i.test(identity(node)));
   if(named.length)return named;
   // Work-startsidan visar ibland bara en omärkt glasögonikon uppe till höger.
   return allControls().filter(node=>{
    const rect=node.getBoundingClientRect();
    return rect.top<100&&rect.right>innerWidth-130&&!!node.querySelector('svg')&&!node.querySelector('img');
   });
  };
  const optionPatterns=[
   /^unpersonalized$/i,/^not personalized$/i,/^without personalization$/i,
   /^continue without personalization$/i,/^inte personanpassad$/i,/^ej personanpassad$/i,
   /^utan personanpassning$/i,/^fortsätt utan personanpassning$/i
  ];
  let foundButton=false,clicks=0,lastClickAt=0,loggedOutSince=0;
  // Utloggad ChatGPT visar Logga in och saknar knappen för tillfällig chatt.
  const loginShown=()=>allControls().some(node=>/^(log in|logga in)$/i.test(uiText(node).trim()));
  // Dolda flikar fördröjer varje sleep(100) till minst 1 s. Styr därför efter klockan:
  // klicka först när sidan laddat klart (högst 8 s väntan) och försök sedan igen var 2:a s.
  const startedAt=Date.now(),deadline=startedAt+30000;
  while(Date.now()<deadline){
   await sleep(100);
   let control=controls().find(temporaryControlState);
   if(control)return true;
   const temporaryNamed=controls().some(node=>
    /^(tillfällig chatt|temporary chat)\b/i.test(String(node.getAttribute('aria-label')||'').trim()));
   if(document.readyState==='complete'&&!temporaryNamed&&loginShown()){
    loggedOutSince||=Date.now();
    if(Date.now()-loggedOutSince>=3000){
     wpiDiag('chatgpt-logged-out',{sinceStartMs:Date.now()-startedAt},job.token);
     try{GM_setValue(WPI_CHATGPT_LOGGED_OUT_KEY,{at:Date.now(),token:job.token});}catch(_){}
     const error=Error(WPI_CHATGPT_LOGGED_OUT_MESSAGE+' Ingen fråga skickades.');
     error.wpiLoggedOut=true;
     throw error;
    }
   }else loggedOutSince=0;

   const option=findClickableByText(optionPatterns)||allControls().find(node=>{
    const text=uiText(node);
    return /personaliz|personanpass/i.test(text)&&/un|not|without|inte|ej|utan/i.test(text);
   });
   if(option){option.click();continue;}

   // Den nyöppnade sidan kan visa knappen innan Reacts klickhantering är klar.
   // Hämta därför ett färskt element vid varje försök.
   control=controls().find(node=>
    /^(tillfällig chatt|temporary chat)\b/i.test(String(node.getAttribute('aria-label')||'').trim())
   );
   if(control){
    foundButton=true;
    // Första klicket ignoreras ofta trots att sidan laddat klart. Ett synligt skrivfält
    // tyder på att ChatGPTs gränssnitt är redo; vänta högst 10 s på det.
    const composer=getComposer();
    const pageReady=(document.readyState==='complete'&&!!composer&&visible(composer))||
     Date.now()-startedAt>=10000;
    if(pageReady&&Date.now()-lastClickAt>=2000){
     const rect=control.getBoundingClientRect();
     control.click();
     lastClickAt=Date.now();
     wpiDiag('temporary-chat-click',{provider:'ChatGPT',attempt:++clicks,readyState:document.readyState,
      sinceStartMs:lastClickAt-startedAt,
      identity:identity(control).slice(0,160),top:Math.round(rect.top),right:Math.round(rect.right)},job.token);
    }
   }
  }
  if(!foundButton){
   const home=location.pathname==='/';
   wpiDiag('chatgpt-page-unready',{
    path:home?'/':'chatt',title:home?String(document.title||'').slice(0,60):'',
    controls:allControls().length,composer:!!getComposer(),
    challenge:!!document.querySelector('iframe[src*="challenges.cloudflare.com"],#challenge-form,[name="cf-turnstile-response"],#cf-challenge-running'),
    login:allControls().some(node=>/^(log in|logga in|sign up|registrera dig|skapa konto)/i.test(uiText(node))),
    bodyChars:String(document.body?.innerText??document.body?.textContent??'').length
   },job.token);
   throw Error('ChatGPTs knapp för tillfällig chatt hittades inte. Ingen fråga skickades.');
  }
  throw Error('ChatGPTs tillfälliga chatt kunde inte aktiveras. Ingen fråga skickades.');
 };

 const startFreshChat=async()=>{
  const oldComposer=getComposer();
  const oldUrl=location.href;

  const candidates=[
   document.querySelector('a[data-testid="create-new-chat-button"]'),
   document.querySelector('button[data-testid="create-new-chat-button"]'),
   document.querySelector('a[aria-label*="New chat" i]'),
   document.querySelector('button[aria-label*="New chat" i]'),
   document.querySelector('a[aria-label*="Ny chatt" i]'),
   document.querySelector('button[aria-label*="Ny chatt" i]'),
   findClickableByText([/^new chat$/i,/^ny chatt$/i])
  ].filter(Boolean);

  const btn=candidates.find(visible);
  if(btn){
   try{btn.click();}catch(_){}
  }else{
   try{
    history.pushState({},'', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
   }catch(_){}
  }

  let composer=null;
  let stable=0;
  for(let i=0;i<160;i++){
   await sleep(100);

   const c=getComposer();
   if(!c || !visible(c)){
    composer=null;
    stable=0;
    continue;
   }

   const changed=(c!==oldComposer) || (location.href!==oldUrl) || !composerText(c);
   if(!changed){
    stable=0;
    continue;
   }

   if(c===composer)stable++;
   else{
    composer=c;
    stable=1;
   }

   if(stable>=5 && !composerText(c))return c;
  }

  return null;
 };

 const insertPrompt=async(el,prompt)=>{
  el.focus();

  try{
   if(el.isContentEditable){
    document.execCommand('selectAll',false,null);
    document.execCommand('delete',false,null);
    const ok=document.execCommand('insertText',false,prompt);
    if(ok && composerText(el))return true;
   }
  }catch(_){}

  if('value' in el){
   const proto=Object.getPrototypeOf(el);
   const desc=Object.getOwnPropertyDescriptor(proto,'value');
   if(desc?.set)desc.set.call(el,prompt);
   else el.value=prompt;
   el.dispatchEvent(new InputEvent('input',{
    bubbles:true,composed:true,inputType:'insertText',data:prompt
   }));
   return !!String(el.value||'').trim();
  }

  try{
   el.textContent='';
   const p=document.createElement('p');
   p.textContent=prompt;
   el.appendChild(p);
   el.dispatchEvent(new InputEvent('input',{
    bubbles:true,composed:true,inputType:'insertText',data:prompt
   }));
   return !!composerText(el);
  }catch(_){
   return false;
  }
 };

 const getSendButton=()=>{
  const composer=getComposer();
  if(!composer)return null;
  const scope=composer.closest('form') || composer.closest('[data-testid="composer"]') || document;
  return [...scope.querySelectorAll('button')].find(btn=>
   visible(btn) && (
    btn.getAttribute('data-testid')==='send-button' ||
    /^(send|send prompt|send message|skicka|skicka prompt|skicka meddelande)$/i.test(uiText(btn))
   )
  ) || null;
 };

 const buttonReady=btn=>{
  if(!btn)return false;
  const disabled=btn.disabled ||
   btn.getAttribute('disabled')!==null ||
   btn.getAttribute('aria-disabled')==='true';
  if(disabled)return false;
  const r=btn.getBoundingClientRect?.();
  return !!(r&&r.width>0&&r.height>0);
 };

 const triggerSend=btn=>{
  // One click only. A second synthetic click can send twice or hit Stop.
  btn.click();
 };

 let answerCapture=null;
 const codeBlocks='pre code,pre,code[class*="language-json"],.cm-content[aria-readonly="true"]';
 const answerNodes=()=>[...document.querySelectorAll(
  codeBlocks+',[data-testid*="conversation-turn"],article'
 )].filter(node=>!node.closest?.('[data-message-author-role="user"],#prompt-textarea,[data-testid="prompt-textarea"],[contenteditable="true"]:not([aria-readonly="true"])'));

 // An enclosing turn can contain other text and braces after the code block.
 const chatgptObjectEnd=(raw,start)=>{
  let depth=0,quoted=false;
  for(let i=start;i<raw.length;i++){
   const ch=raw[i];
   if(quoted&&ch==='\\'){i++;continue;}
   if(ch==='"'){quoted=!quoted;continue;}
   if(quoted)continue;
   if(ch==='{')depth++;
   if(ch==='}'&&--depth===0)return i+1;
  }
  return -1;
 };

 // Keep the compact transport object. WME fills its local values on import.
 const readChatgptCandidate=(raw,job,fromAssistant=false)=>{
  if(typeof raw!=='string'||!raw.includes('wpi-ai-'))return null;
  const header=/\{\s*(?:"schemaVersion"|schemaVersion)\s*:\s*"wpi-ai-/.exec(raw);
  const start=header?.index??raw.indexOf('{');
  if(start<0)return null;
  const end=chatgptObjectEnd(raw,start);
  const text=end<0?raw.slice(start).trim():raw.slice(start,end);
  if(job.prompt&&normalizedPrompt(job.prompt).includes(normalizedPrompt(text)))return null;
  let value;
  try{value=parseWpiJson(text).value;}
  catch(_){
   // Only attribute a syntax issue to this job when the response names its exact place.
   const id=/"placeId"\s*:\s*"([^"\\]*)"/.exec(text)?.[1];
   if(id!==String(job.placeId)||!/"schemaVersion"\s*:\s*"wpi-ai-/.test(text))return null;
   const incomplete=end<0&&!raw.trimEnd().endsWith('}');
   return {key:text,incomplete,issue:incomplete?'Slutet på JSON-objektet saknas i svarstexten.':'JSON-syntaxen är ogiltig.'};
  }
  if(!/^wpi-ai-0\.[567]$/.test(value?.schemaVersion)||String(value.placeId)!==String(job.placeId))return null;
  const key=JSON.stringify(value);
  // The prompt carries a template with empty checks. It is never a review.
  if(Array.isArray(value.checks)&&!value.checks.length&&
     !value.summary&&!value.sources?.length)return null;
  try{
   const result=expandCompactWpiAnswer(value);
   if(!Array.isArray(result.checks)||!result.checks.length||result.checks.length>50||
      result.checks.some(row=>typeof row?.field!=='string'||!acceptedStatuses.includes(row.status)))
    throw Error('En eller flera kontrollrader är ogiltiga.');
   if(value.schemaVersion==='wpi-ai-0.5'&&!fromAssistant){
    const missing=requiredCheckFields.filter(field=>!result.checks.some(row=>row.field===field));
    if(missing.length)throw Error('Kontrollfält saknas ('+missing.join(', ')+').');
   }
   return {key,json:key};
  }catch(error){return {key,issue:error.message};}
 };

 const nodeReadings=node=>new Set([node.textContent,node.innerText]);
 const beginAnswerCapture=job=>{
  const before=new Set();
  for(const node of answerNodes()){
   for(const reading of nodeReadings(node)){
    const candidate=readChatgptCandidate(reading,job);
    if(candidate)before.add(candidate.key);
   }
  }
  conversationAnswer=null;
  answerCapture={job,before};
 };

 const latestWpiJson=onRejected=>{
  if(!answerCapture)return '';
  const {job,before}=answerCapture;
  if(job.conversationPath){
   const users=document.querySelectorAll('[data-message-author-role="user"]');
   const last=users[users.length-1];
   if(!last||!promptTextMatches(last.innerText||last.textContent||'',job.prompt))return '';
  }
  const roots=document.querySelectorAll('[data-message-author-role="assistant"]');
  const root=roots[roots.length-1];
  const assistantNodes=new Set(root?[...root.querySelectorAll(codeBlocks),root]:[]);
  const nodes=new Set([...assistantNodes,...answerNodes().reverse()]);
  let rejected;
  for(const node of nodes){
   for(const reading of nodeReadings(node)){
    const candidate=readChatgptCandidate(reading,job,assistantNodes.has(node));
    if(!candidate||before.has(candidate.key))continue;
    if(candidate.json)return candidate.json;
    rejected??=candidate;
   }
  }
  if(rejected&&onRejected)onRejected(rejected);
  return '';
 };

 const chatgptIsStreaming=()=>{
  return [...document.querySelectorAll(
   'button[data-testid="stop-button"],button[aria-label*="Stop" i],button[aria-label*="Avbryt" i]'
  )].some(visible);
 };

 let conversationAnswer=null;
 document.addEventListener('wpi-conversation-answer-v1',event=>{
  try{
   const {token,marker,json,conversationPath}=JSON.parse(event.detail);
   const capture=answerCapture;
   if(!capture || token!==capture.job.token || !marker || marker!==capture.job.conversationMarker ||
      !sameWorkerJob(GM_getValue(JOB_KEY,null),capture.job))return;
   const candidate=readChatgptCandidate(json,capture.job);
   if(!candidate||conversationAnswer?.token===token)return;
   if(candidate.json){
    conversationAnswer={token,answer:candidate.json,path:wpiConversationPath(conversationPath)};
    wpiDiag('conversation-answer-ready',{chars:candidate.json.length},token);
   }else capture.rejected=candidate;
   answerWaitWake?.();
  }catch(_){}
 });

 // Integrated conversation reader. This used to be a separate userscript.
 // It observes ChatGPT's own conversation response and forwards a complete
 // WPI answer to the worker without exposing prompt or answer contents.
 let conversationBridgeJob=null;
 document.addEventListener('wpi-conversation-job-v1',event=>{
  try{
   const {token,placeId,marker}=JSON.parse(event.detail);
   if(typeof token!=='string'||!/^[a-z0-9-]{10,80}$/i.test(token)||
      marker!=='WPI-JOB-'+token||typeof placeId!=='string'||!placeId)return;
   conversationBridgeJob={token,placeId,marker};
  }catch(_){}
 });
 const conversationBridgeMessages=data=>{
  if(Array.isArray(data?.messages))return data.messages;
  if(!data?.mapping||typeof data.current_node!=='string')return null;
  const messages=[],visited=new Set();
  for(let key=data.current_node;key&&!visited.has(key)&&visited.size<500;){
   visited.add(key);
   const node=Object.hasOwn(data.mapping,key)?data.mapping[key]:null;
   if(!node)break;
   if(node.message)messages.push(node.message);
   key=node.parent;
  }
  return messages.reverse();
 };
 const readConversationBridge=async(response,job,conversationPath)=>{
  try{
   if(conversationBridgeJob!==job||!response.ok||
      !/application\/json/i.test(response.headers.get('content-type')||''))return;
   const reader=response.clone().body.getReader(),decoder=new TextDecoder();
   let text='',bytes=0;
   for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    bytes+=value.byteLength;
    if(bytes>1048576||conversationBridgeJob!==job){void reader.cancel().catch(()=>{});return;}
    text+=decoder.decode(value,{stream:true});
   }
   if(conversationBridgeJob!==job)return;
   const messages=conversationBridgeMessages(JSON.parse(text+decoder.decode()));
   if(!messages)return;
   const userIndex=messages.findLastIndex(message=>message?.author?.role==='user');
   if(userIndex<0||!JSON.stringify(messages[userIndex]?.content??null).includes(job.marker))return;
   for(let i=messages.length-1;i>userIndex;i--){
    const message=messages[i];
    if(message?.author?.role!=='assistant'||message.metadata?.is_visually_hidden_from_conversation||
       (message.channel&&message.channel!=='final')||(message.recipient&&message.recipient!=='all'))continue;
    const content=message.content;
    let text='';
    if(content?.content_type==='code')text=content.text;
    else if(['text','multimodal_text'].includes(content?.content_type)&&Array.isArray(content.parts))
     text=content.parts.filter(part=>typeof part==='string').join('');
    const candidate=readChatgptCandidate(text,job);
    if(!candidate)continue;
    if(candidate.json)conversationBridgeJob=null;
    else if(!message.end_turn&&message.status!=='finished_successfully')continue;
    document.dispatchEvent(new CustomEvent('wpi-conversation-answer-v1',{
     detail:JSON.stringify({token:job.token,marker:job.marker,json:candidate.json||text,conversationPath})
    }));
    return;
   }
  }catch(_){}
 };
 try{
  const page=unsafeWindow;
  if(!page.__wpiConversationReaderIntegratedV1){
   page.__wpiConversationReaderIntegratedV1=true;
   const originalFetch=page.fetch;
   page.fetch=function(input,init){
    const response=originalFetch.apply(this,arguments),job=conversationBridgeJob;
    if(!job)return response;
    try{
     const url=new URL(input?.url??String(input),location.href);
     const method=String(init?.method??input?.method??'GET').toUpperCase();
     if(url.origin===location.origin&&method==='GET'&&
        /^\/backend-api\/conversations?\/[a-z0-9-]{16,}$/i.test(url.pathname)){
      const conversationPath='/c/'+url.pathname.split('/').pop();
      void response.then(result=>readConversationBridge(result,job,conversationPath),()=>{});
     }
    }catch(_){}
    return response;
   };
  }
 }catch(error){wpiDiag('conversation-reader-install-failed',{errorName:String(error?.name||'Error')});}

 let answerWaitWake=null;
 const answerWaitTick=()=>new Promise(resolve=>{
  let done=false,timer=null;
  const wake=()=>{
   if(done)return;
   done=true;
   try{clearTimeout(timer);}catch(_){}
   if(answerWaitWake===wake)answerWaitWake=null;
   resolve();
  };
  answerWaitWake=wake;
  timer=setTimeout(wake,250);
 });
 const supersededJob=()=>{const e=Error('Jobbet ersattes eller avslutades.');e.wpiSuperseded=true;return e;};
 // Fel i chatten (0.18.46): ChatGPT visar felet i svarsrutan eller som notis. Användarens egen
 // fråga räknas inte. Returnerar den träffade frasen, för loggen.
 const chatgptErrorShown=()=>{
  const re=/(something went wrong|an error occurred|error in message stream|error generating a response|there was an error|network error|något gick fel|ett fel uppstod|det uppstod ett fel|nätverksfel)/i;
  const assistants=document.querySelectorAll('[data-message-author-role="assistant"]');
  const nodes=[...document.querySelectorAll('[role="alert"],[class*="text-token-text-error"],[class*="text-red-"],[class*="border-red-"]')];
  if(assistants.length)nodes.push(assistants[assistants.length-1]);
  for(const node of nodes){
   if(!node||node.closest?.('[data-message-author-role="user"]'))continue;
   const found=String(node.innerText||node.textContent||'').slice(0,600).match(re);
   if(found)return found[1].toLowerCase();
  }
  return '';
 };
 // Användningsgräns (0.18.1): ChatGPT visar gränsen som eget svar eller som notis vid
 // skrivfältet. Varje del prövas för sig, så att JSON i en annan del inte döljer notisen.
 const chatgptLimitWord=()=>{
  const assistants=document.querySelectorAll('[data-message-author-role="assistant"]');
  const parts=[assistants[assistants.length-1]?.textContent||''];
  for(const node of document.querySelectorAll('[role="alert"],[role="status"],[role="dialog"]'))parts.push(node.textContent||'');
  const form=document.querySelector('form');
  if(form?.parentElement)parts.push(form.parentElement.innerText||form.parentElement.textContent||'');
  for(const part of parts){
   const word=wpiUsageLimitWord(part);
   if(word)return word;
  }
  return '';
 };
 const waitForAnswer=async job=>{
  let last='',stable=0,waitingForView=false,lastVisible=document.hidden,lastLimitCheck=0;
  let rejectedKey='',rejectedSince=0,lastErrorCheck=0,idleSince=0;
  let sawStreaming=chatgptIsStreaming();
  const started=Date.now();
  while(true){
   await answerWaitTick();
   const active=GM_getValue(JOB_KEY,null);
   if(!sameWorkerJob(active,job))throw supersededJob();
   if(conversationAnswer?.token===job.token){
    wpiDiag('answer-source',{source:'conversation'},job.token);
    return conversationAnswer.answer;
   }
   let rejected=answerCapture?.rejected;
   const json=latestWpiJson(candidate=>{rejected??=candidate;});
   const streaming=chatgptIsStreaming();
   sawStreaming=sawStreaming||streaming;
   if(!json&&!streaming&&Date.now()-started>=8000&&Date.now()-lastLimitCheck>=2000){
    lastLimitCheck=Date.now();
    const limitWord=chatgptLimitWord();
    if(limitWord){
     wpiDiag('chatgpt-usage-limit',{word:limitWord},job.token);
     try{GM_setValue(WPI_CHATGPT_LIMIT_KEY,{at:Date.now(),token:job.token});}catch(_){}
     const error=Error(WPI_CHATGPT_LIMIT_MESSAGE);
     error.wpiUsageLimit=true;
     throw error;
    }
   }
   if(!json&&!streaming&&Date.now()-started>=8000&&Date.now()-lastErrorCheck>=2000){
    lastErrorCheck=Date.now();
    const shown=chatgptErrorShown();
    if(shown){
     wpiDiag('chatgpt-error-shown',{phrase:shown,elapsedMs:Date.now()-started},job.token);
     throw Error(WPI_CHATGPT_ERROR_MESSAGE);
    }
   }
   if(json && json===last)stable++;
   else{last=json;stable=0;}
   if(last && !streaming && stable>=6){
    wpiDiag('answer-source',{source:'dom'},job.token);
    return last;
   }
   if(!json&&rejected&&!streaming){
    if(rejected.key!==rejectedKey){rejectedKey=rejected.key;rejectedSince=Date.now();}
    else if(Date.now()-rejectedSince>=(rejected.incomplete?30000:8000)){
     wpiDiag('answer-rejected',{reason:rejected.issue},job.token);
     throw Error('GPT-svaret för platsen kunde inte importeras. '+rejected.issue);
    }
   }else{rejectedKey='';rejectedSince=0;}
   // Inget svar och inget pågående svar (0.18.46). Ett avvisat svar sköts av raden ovan.
   if(!json&&!streaming&&!rejected){
    if(!idleSince)idleSince=Date.now();
    else if(Date.now()-idleSince>=WPI_CHATGPT_STALL_MS){
     wpiDiag('chatgpt-stalled',{idleMs:Date.now()-idleSince,elapsedMs:Date.now()-started,sawStreaming,hidden:document.hidden},job.token);
     throw Error(WPI_CHATGPT_STALLED_MESSAGE);
    }
   }else idleSince=0;

   // A hidden ChatGPT view can finish without mounting readable messages.
   // Retain the job, never send it again, and resume reading on visibility.
   const needsView=!last && ((sawStreaming&&!streaming&&Date.now()-started>10000) || Date.now()-started>240000);
   if(needsView && (!waitingForView || lastVisible!==document.hidden)){
    waitingForView=true;
    lastVisible=document.hidden;
    writeJobStatus(job,'awaiting-view','Väntar på att svaret ska bli tillgängligt. Importen fortsätter automatiskt.');
    wpiDiag('answer-wait-retained',{elapsedMs:Date.now()-started,snapshot:workerSnapshot()},job.token);
   }
  }
 };

 let workerNavigating=false;

 const setWorkerHeartbeat=()=>{
  try{
   GM_setValue(WORKER_KEY,{
    alive:true,
    at:Date.now(),
    url:location.href,
    protocol:'bridge136-v1'
   });
  }catch(_){}
 };

 window.addEventListener('pagehide',()=>{
  if(workerNavigating)return;
  try{
   const cur=GM_getValue(WORKER_KEY,null)||{};
   GM_setValue(WORKER_KEY,{...cur,alive:false,at:Date.now()});
  }catch(_){}
 });

 const workerSnapshot=()=>{
  try{
   const composer=getComposer();
   const job=GM_getValue(JOB_KEY,null);
   const users=[...document.querySelectorAll('[data-message-author-role="user"]')];
   const user=users[users.length-1];
   const assistantCount=document.querySelectorAll('[data-message-author-role="assistant"]').length;
   const userText=user?.innerText||user?.textContent||'';
   const send=getSendButton();
   return {readyState:document.readyState,composerFound:!!composer,
    composerTag:composer?.tagName||null,contentEditable:!!composer?.isContentEditable,
    composerChars:composerText(composer).length,promptChars:String(job?.prompt||'').length,
    composerMatches:!!job?.prompt&&promptMatches(composer,job.prompt),
    sendFound:!!send,sendReady:buttonReady(send),userCount:users.length,
    lastUserChars:userText.length,lastUserMatches:!!job?.prompt&&promptTextMatches(userText,job.prompt),
    assistantCount,codeBlockCount:document.querySelectorAll('pre').length,
    alternativeTurnCount:document.querySelectorAll('[data-testid*="conversation-turn"],article').length,
    streaming:chatgptIsStreaming(),answerCaptureActive:!!answerCapture,answerJsonFound:!!latestWpiJson()};
  }catch(e){return {snapshotError:String(e?.name||'Error')};}
 };

 const writeJobStatus=(job,state,message,extra={})=>{
  wpiDiagToken=String(job.token||'');
  wpiDiag('worker-status',{state,message,snapshot:workerSnapshot()},job.token);
  try{
   GM_setValue('wpi-chatgpt-prompt-'+job.token+'-status',{
    state,message,at:Date.now(),workerOwner,...extra
   });
  }catch(_){}
 };

 const clearRestoredDraft=(el,job,attempt)=>{
  // Only the assigned WPI worker's unsubmitted home-page draft may be cleared.
  if(location.pathname!=='/' || job.submittedAt || !job.workerOwner ||
   workerOwner!==job.workerOwner || !sameWorkerJob(GM_getValue(JOB_KEY,null),job))
   throw Error('Befintlig text lämnades orörd: sidan kunde inte verifieras som jobbets egen GPT-startsida.');
  if(attempt>3)throw Error('GPT återställde utkastet flera gånger. Ingen fråga skickades.');
  const beforeChars=composerText(el).length;
  wpiDiag('draft-clear-start',{attempt,beforeChars},job.token);
  el.focus();
  if('value' in el){
   const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value')?.set;
   if(setter)setter.call(el,'');else el.value='';
  }else{
   try{
    const range=document.createRange();range.selectNodeContents(el);
    const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
    document.execCommand('delete',false,null);
   }catch(_){}
   if(composerText(el))el.textContent='';
  }
  el.dispatchEvent(new InputEvent('input',{
   bubbles:true,composed:true,inputType:'deleteContentBackward',data:null
  }));
  wpiDiag('draft-clear-result',{attempt,remainingChars:composerText(getComposer()).length},job.token);
 };

 let busy=false;
 let completedToken='';
 const runJob=async job=>{
  if(!job?.token||!job?.prompt||job.token===completedToken)return;
  busy=true;
  wpiDiagToken=String(job.token);
  wpiDiag('job-start',{ageMs:Date.now()-Number(job.createdAt||Date.now()),
   retry:Number(job.retries||0),promptChars:String(job.prompt).length,snapshot:workerSnapshot()});
  let completed=false;
  let submissionAttempted=false;
  let failure='';
  let loggedOut=false;
  writeJobStatus(job,'working','ChatGPT bearbetar WPI-frågan');

  try{
   if(!job.submittedAt){
   if(job.temporary)await ensureChatgptTemporary(job);
   const reused=!!job.conversationPath;
   // Samma tomma skrivfält ska ha setts minst två gånger under en viss tid. Tiden mäts
   // med klockan, eftersom räknade varv blir sekundlånga i en dold flik.
   const stableMsNeeded=reused?200:500;
   let composer=null;
   let stable=0,stableSince=0;
   let draftClearAttempts=0;
   const composerDeadline=Date.now()+30000;
   while(Date.now()<composerDeadline){
    if(!sameWorkerJob(GM_getValue(JOB_KEY,null),job))throw supersededJob();
    const live=getComposer();
    if(!live || !visible(live) || chatgptIsStreaming()){
     composer=null;
     stable=0;
    }else if(composerText(live)){
     if(reused)throw Error('GPT-sessionens skrivfält innehåller redan text.');
     clearRestoredDraft(live,job,++draftClearAttempts);
     composer=null;
     stable=0;
    }else{
     if(live===composer)stable++;
     else{stable=1;stableSince=Date.now();}
     composer=live;
     if(stable>=2&&Date.now()-stableSince>=stableMsNeeded)break;
    }
    await sleep(100);
   }
   if(!composer || stable<2 || Date.now()-stableSince<stableMsNeeded)throw Error('ChatGPTs tomma skrivfält blev inte stabilt.');

   writeJobStatus(job,'working','Fyller i hela frågan ('+String(job.prompt).length+' tecken).');
   let inserted=false;
   for(let attempt=0;attempt<3&&!inserted;attempt++){
    const live=getComposer();

    if(live && visible(live)){
     composer=live;
     inserted=await insertPrompt(composer,String(job.prompt));
     wpiDiag('prompt-insert',{attempt:attempt+1,insertReturned:inserted,snapshot:workerSnapshot()});

     // Wait briefly for React/ProseMirror to persist the content.
     await sleep(250);

     const now=getComposer();
     wpiDiag('prompt-verify',{attempt:attempt+1,editorReplaced:now!==composer,snapshot:workerSnapshot()});
     if(now && !promptMatches(now,job.prompt))
      wpiDiag('prompt-difference',promptDifference(composerText(now),job.prompt,job.token),job.token);
     if(!now || !visible(now) || !promptMatches(now,job.prompt)){
      inserted=false;
      composer=now||composer;
     }else{
      composer=now;
      inserted=true;
     }
    }

    if(!inserted)await sleep(350);
   }

   if(!inserted || !promptMatches(getComposer(),job.prompt))
    throw Error('Texten i GPT-skrivfältet matchade inte hela AI-frågan (förväntat '+String(job.prompt).length+
     ' tecken, fick '+composerText(getComposer()).length+'). Inget skickades.');

   writeJobStatus(job,'working','Hela frågan ifylld. Väntar på Skicka-knappen.');

   try{
    composer.dispatchEvent(new InputEvent('input',{
     bubbles:true,composed:true,inputType:'insertText',data:null
    }));
    composer.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
   }catch(_){}

   let send=null;
   for(let i=0;i<200;i++){
    send=getSendButton();
    if(buttonReady(send))break;
    await sleep(100);
   }
   if(!buttonReady(send))throw Error('Skicka-knappen blev inte aktiv.');

   await sleep(250);
   send=getSendButton();
   if(!buttonReady(send))throw Error('Skicka-knappen kunde inte användas.');

   const finalComposer=getComposer();
   if(!promptMatches(finalComposer,job.prompt)){
    if(finalComposer)wpiDiag('prompt-difference',promptDifference(composerText(finalComposer),job.prompt,job.token),job.token);
    throw Error('Frågetexten ändrades före Skicka. Inget skickades.');
   }

   const wasStreamingBeforeSend=chatgptIsStreaming();
   if(wasStreamingBeforeSend)throw Error('ChatGPT arbetar redan. Vänta tills svaret är klart innan ny granskning.');
   beginAnswerCapture(job);
   if(!sameWorkerJob(GM_getValue(JOB_KEY,null),job))throw supersededJob();
   submissionAttempted=true;
   writeJobStatus(job,'sent','Skicka klickas en gång. Kontrollerar att frågan tas emot.');
   wpiDiag('send-before-click',{snapshot:workerSnapshot()});
   // Optional diagnostic bridge in this worker tab.
   document.dispatchEvent(new CustomEvent('wpi-conversation-job-v1',{
    detail:JSON.stringify({token:job.token,placeId:job.placeId,marker:job.conversationMarker})
   }));
   triggerSend(send);
   wpiDiag('send-after-click',{snapshot:workerSnapshot()});

   let acceptedLastDiag=Date.now();
   let accepted=false;
   const acceptedDeadline=Date.now()+15000;
   while(Date.now()<acceptedDeadline){
    await sleep(250);
    if(Date.now()-acceptedLastDiag>=5000){
     wpiDiag('send-wait',{snapshot:workerSnapshot()});
     acceptedLastDiag=Date.now();
    }
    const users=[...document.querySelectorAll('[data-message-author-role="user"]')];
    const last=users[users.length-1];
    if(last && promptTextMatches(last.innerText||last.textContent||'',job.prompt)){
     accepted=true;
     wpiDiag('send-confirmed',{method:'user-message',snapshot:workerSnapshot()});
     break;
    }
    const editor=getComposer();
    const editorCleared=!!editor && !composerText(editor);
    const responseStarted=!wasStreamingBeforeSend && chatgptIsStreaming();
    const completeAnswer=!!latestWpiJson();
    if(editorCleared && (responseStarted || completeAnswer)){
     accepted=true;
     wpiDiag('send-confirmed',{method:responseStarted?'editor-cleared-and-streaming':'editor-cleared-and-answer',
      snapshot:workerSnapshot()});
     break;
    }
   }
   if(!accepted)wpiDiag('send-unconfirmed',{snapshot:workerSnapshot()});
   if(!accepted)throw Error('Kunde inte bekräfta att frågan skickades. Kontrollera ChatGPT-fliken innan du försöker igen.');

   writeJobStatus(job,'sent','Frågan skickad. Väntar på svar.');

   // Persist the accepted send so reloading the worker resumes reading only.
   const pending=GM_getValue(JOB_KEY,null);
   if(!sameWorkerJob(pending,job))throw supersededJob();
   job={...pending,submittedAt:Date.now()};
   GM_setValue(JOB_KEY,job);
   }else{
    submissionAttempted=true;
    answerCapture={job,before:new Set()};
    writeJobStatus(job,'sent','Återupptar svarshämtning för redan skickad fråga.');
    wpiDiag('answer-resume-submitted',{submittedAt:job.submittedAt},job.token);
   }

   const answer=await waitForAnswer(job);
   if(!sameWorkerJob(GM_getValue(JOB_KEY,null),job))throw supersededJob();
   if(!answer)throw Error('Inget komplett WPI-JSON hittades.');

   GM_setValue('wpi-chatgpt-prompt-'+job.token+'-answer',{
     copiedAt:Date.now(),
     workerOwner,
     chars:answer.length,
     json:answer,
     conversationPath:(conversationAnswer?.token===job.token?conversationAnswer.path:'') ||
      wpiConversationPath(location.pathname) || job.conversationPath || ''
   });
   completedToken=job.token;
   writeJobStatus(job,'answer-ready','AI-svar klart');
   try{GM_setClipboard(answer,'text');}catch(_){}
   completed=true;

  }catch(e){
   if(e.wpiSuperseded){
    wpiDiag('job-superseded',{},job.token);
   }else console.error('[WPI ChatGPT worker]',e);
   failure=String(e.message||e);
   loggedOut=!!(e.wpiLoggedOut||e.wpiUsageLimit);
   wpiDiag('worker-error',{message:failure.slice(0,400),submissionAttempted,snapshot:workerSnapshot()});
  }finally{
   try{
    const active=GM_getValue(JOB_KEY,null);
    if(!completed && sameWorkerJob(active,job)){
     const retries=Number(active.retries||0);
     if(!submissionAttempted && retries<1 && !loggedOut){
      GM_setValue(JOB_KEY,{...active,retries:retries+1,lastRetryAt:Date.now()});
      writeJobStatus(job,'retrying','Försöker igen (1/1) på en ny sida: '+failure);
     }else{
      GM_deleteValue(JOB_KEY);
      writeJobStatus(job,'error',failure||'Körningen avbröts.');
     }
    }

   }catch(_){}
   busy=false;
   wpiDiag('job-finished',{completed,submissionAttempted});
   answerCapture=null;
   setWorkerHeartbeat();
  }
 };

 const pollWorkerJob=()=>{
  setWorkerHeartbeat();
  if(busy||workerNavigating)return;

  let job=null;
  try{job=GM_getValue(JOB_KEY,null);}catch(_){}
  if(!job?.token||!job?.prompt||job.token===completedToken)return;
  if(!workerOwner || job.workerOwner!==workerOwner)return;

  if(job.submittedAt){
   wpiDiagToken=String(job.token);
   runJob(job);
   return;
  }

  // Ignore stale jobs before any confirmed send.
  if(job.createdAt && Date.now()-Number(job.createdAt)>5*60*1000){
   try{GM_deleteValue(JOB_KEY);}catch(_){}
   return;
  }

  if(job.lastRetryAt && Date.now()-Number(job.lastRetryAt)<2500)return;
  wpiDiagToken=String(job.token);

  if(job.conversationPath && !job.retries && location.pathname===job.conversationPath){
   wpiDiag('conversation-reused',{},job.token);
   runJob(job);
   return;
  }
  const loadedToken=pageParams.get('wpi_job')||initialParams.get('wpi_job');

  // For every new job, reload the SAME worker tab onto a clean ChatGPT home
  // page. GM storage survives the reload, so the job remains available.
  // This is much more reliable than clicking New chat inside ChatGPT's SPA.
  const loadedAttempt=Number(pageParams.get('wpi_attempt')||initialParams.get('wpi_attempt')||0);
  if(loadedToken!==String(job.token) || loadedAttempt!==Number(job.retries||0)){
   const target='https://chatgpt.com'+(wpiConversationPath(job.conversationPath)||'/')+'?wpi_worker=1&wpi_job='+
    encodeURIComponent(String(job.token))+'&wpi_attempt='+Number(job.retries||0)+
    '&wpi_owner='+encodeURIComponent(workerOwner)+'&wpi_lane='+encodeURIComponent(workerLane);
   writeJobStatus(job,'loading','Laddar ren ChatGPT-sida för jobbet.');
   workerNavigating=true;
   wpiDiag('worker-navigation',{retry:Number(job.retries||0),ageMs:Date.now()-Number(job.createdAt||Date.now())});
   location.replace(target);
   return;
  }

  runJob(job);
 };

 // Each GPT tab reads only the job assigned to its lane.
 setWorkerHeartbeat();
 setInterval(setWorkerHeartbeat,2000);
 setInterval(pollWorkerJob,350);
 try{
  GM_addValueChangeListener(JOB_KEY,(_key,_old,value,remote)=>{
   wpiDiag('job-notification',{remote:!!remote,jobPresent:!!value?.token},value?.token||'');
   answerWaitWake?.();
   pollWorkerJob();
  });
 }catch(_){}
 let lastWorkerTick=Date.now();
 setInterval(()=>{
  const now=Date.now(),gapMs=now-lastWorkerTick;
  lastWorkerTick=now;
  if(busy || gapMs>12000)wpiDiag('worker-timer',{gapMs,busy,snapshot:workerSnapshot()});
 },5000);
 wpiDiag('worker-ready',{snapshot:workerSnapshot()});
 document.addEventListener('visibilitychange',()=>{
  if(!document.hidden){
   wpiDiag('answer-visible-wakeup',{busy,snapshot:workerSnapshot()});
   answerWaitWake?.();
   pollWorkerJob();
  }
 });
 pollWorkerJob();
 return;
}

const VERSION='0.18.46', host=unsafeWindow;
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const arr=x=>Array.isArray(x)?x:[], has=x=>x!==null&&x!==undefined&&String(x).trim()!=='';
// Antal källor och fördelning av statusar i ett importerat svar, för loggen (0.18.1).
// Svarstexten loggas inte, bara antal.
const wpiAnswerStats=result=>{
 const codes={'ÖVERENSSTÄMMER':'OK','SAKNAS I WME':'SA','AVVIKER':'AV','KAN INTE VERIFIERAS':'OV','MANUELL KONTROLL':'MK'};
 const counts={OK:0,SA:0,AV:0,OV:0,MK:0},urls=new Set();
 for(const check of arr(result?.checks)){
  const code=codes[check?.status];
  if(code)counts[code]++;
  for(const source of arr(check?.sources))if(source?.url)urls.add(source.url);
 }
 for(const source of arr(result?.verifiedOpeningHours?.sources))if(source?.url)urls.add(source.url);
 return {sources:urls.size,...counts};
};
const norm=x=>String(x??'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const phone=x=>String(x??'').replace(/[^0-9+]/g,'').replace(/^00/,'+').replace(/^\+46\(0\)/,'+46').replace(/^0(?=\d{7,})/,'+46');
const json=x=>JSON.stringify(x??null);
const safeUrl=raw=>{try{const u=new URL(/^https?:\/\//i.test(raw)?raw:'https://'+raw);if(u.protocol!=='https:'||!u.hostname||u.username||u.password||/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/i.test(u.hostname))return null;return u;}catch{return null;}};
const categoryNames=(v,lookup)=>arr(v.categories).map(c=>lookup.get(String(c))||String(c));
const wmeServices=[
 ['AIR_CONDITIONING','Luftkonditionering','Air conditioning'],
 ['CREDIT_CARDS','Betalkort','Accepts credit cards','Credit card','Kortbetalning'],
 ['CURBSIDE_PICKUP','Upphämtning vid bil','Curbside pickup'],
 ['DELIVERIES','Leverans','Delivery','Hemleverans'],
 ['DRIVETHROUGH','Drive-through','Drive-thru','Drive in'],
 ['OUTSIDE_SEATING','Uteservering','Outdoor seating'],
 ['PARKING_FOR_CUSTOMERS','Kundparkering','Customer parking','Parking'],
 ['RESERVATIONS','Bokning','Reservation','Tidsbokning','Appointment','Appointments'],
 ['RESTROOMS','Toalett','Restroom','Toilets','Toaletter'],
 ['TAKE_AWAY','Takeaway','Takeout','Avhämtning'],
 ['VALET_SERVICE','Parkeringsservice','Valet parking'],
 ['WHEELCHAIR_ACCESSIBLE','Rullstolsanpassat','Wheelchair access','Rullstolsanpassad'],
 ['WI_FI','Wi-Fi']
];
const wmeServiceByAlias=new Map(wmeServices.flatMap(([id,label,...aliases])=>
 [id,label,...aliases].map(value=>[norm(value),{id,label}])));
const serviceLabel=value=>{
 const raw=String(value??'').trim();
 return wmeServiceByAlias.get(norm(raw))?.label||raw.replace(/[_-]+/g,' ').replace(/\b\w/g,c=>c.toUpperCase());
};
function profile(v,cats){let c=cats.join(' ').toLowerCase();let matches=(...xs)=>xs.some(x=>c.includes(x));
 if(v.isResidential||matches('residential','bostad'))return {label:'Bostad',contact:false,hours:false,services:false};
 if(matches('restaurant','restaurang','cafe','coffee','hotel','hotell','supermarket','grocery','shop','store','butik','pharmacy','apotek','gas station','fuel','bank','liquor','systembolag','post office','doctor','hospital','dentist','shopping','charging station'))return {label:'Kundbesöksverksamhet',contact:true,hours:true,services:true};
 if(matches('park','forest','skog','lake','sjö','river','roundabout','bridge','mountain','nature','natur','water'))return {label:'Natur/offentlig miljö',contact:false,hours:false,services:false};
 return {label:'Generell verksamhet/plats',contact:!!has(v.name),hours:false,services:false};}
function audit(v,a,lookup){const out=[];const add=(level,field,detail)=>out.push({level,field,detail});const cats=categoryNames(v,lookup),p=profile(v,cats);
 if(!has(v.name)&&!v.isResidential)add('SAKNAS','Namn','Kontrollera om platsen ska namnges.');
 if(!arr(v.categories).length)add('SAKNAS','Kategori','Ingen kategori registrerad.');
 if(has(v.name)&&(/^(test|unknown|okänd|namnlös|place|plats)$/i.test(v.name)||v.name.trim().length<3))add('GRANSKA','Namn','Generiskt eller kort namn: jämför med skyltning.');
 // WME:s VenueAddress kan innehålla ort/land trots att gata och husnummer saknas.
 // Kontrollera därför gatukoppling och husnummer oberoende av varandra.
 if(!a||json(a)==='{}')add('GRANSKA','Adress','Adress kunde inte utläsas från WME; kontrollera manuellt.');
 else if(p.contact){
  const street=a.street;
  const hasStreet=typeof street==='string'?has(street):!!street&&typeof street==='object'&&(has(street.id)||has(street.name));
  if(!hasStreet)add('SAKNAS','Gatunamn','Ingen gata kopplad till platsens WME-adress.');
  if(!has(a.houseNumber))add('SAKNAS','Husnummer','Husnummer saknas i platsens WME-adress.');
 }
 if(p.contact&&!has(v.phone))add('SAKNAS','Telefon','Telefon saknas i WME; kan vara avsiktligt.');
 if(has(v.phone)&&!/^\+?[0-9 ()\-./]{6,}$/.test(v.phone))add('GRANSKA','Telefon','Oväntat format.');
 if(p.contact&&!has(v.url))add('SAKNAS','Webbplats','Webbadress saknas i WME.');
 if(has(v.url)&&!safeUrl(v.url))add('GRANSKA','Webbplats','Ogiltig eller icke-HTTPS-adress; extern hämtning blockeras.');
 if(p.hours&&!arr(v.openingHours).length)add('SAKNAS','Öppettider','Inga ordinarie öppettider registrerade.');
 for(const h of arr(v.openingHours)){if(!arr(h.days).length||!wmeHourValid(h.fromHour)||!wmeHourValid(h.toHour)){add('GRANSKA','Öppettider','Oväntat öppettidsintervall.');break;}}
 const providers=arr(v.externalProviderIds);
 if(providers.length===0)add('GRANSKA','Service providers','saknas');
 else if(providers.length>1)add('GRANSKA','Service providers',providers.length+' registrerade (fler än en)');
 // Servicesprofil (0.18.6): en profil med Alltid-services gör Services granskningsbara även
 // för kategorier som profile() inte räknar till kundbesök, och saknade Alltid-services flaggas.
 const serviceProfile=serviceProfileFor(v);
 if((p.services||serviceProfile?.always?.length)&&!arr(v.services).length)add('GRANSKA','Services','tomt');
 else{
  const missingServices=profileMissingInWme(v);
  if(missingServices.length)add('GRANSKA','Services','saknar enligt profil: '+missingServices.map(wpiServiceLabelById).join(', '));
 }

 // Navigering/geometri visas endast vid konkreta dataproblem.
 const geom=v.geometry;
 if(!geom||!geom.type){
  add('GRANSKA','Geometri','Geometri saknas eller kunde inte läsas från WME.');
 }else if(geom.type==='Point'){
  const c=geom.coordinates;
  if(!Array.isArray(c)||c.length<2||!Number.isFinite(Number(c[0]))||!Number.isFinite(Number(c[1]))){
   add('GRANSKA','Geometri','Punktgeometrin innehåller ogiltiga koordinater.');
  }
 }else if(geom.type==='Polygon'){
  const ring=Array.isArray(geom.coordinates)&&Array.isArray(geom.coordinates[0])?geom.coordinates[0]:[];
  if(ring.length<4){
   add('GRANSKA','Geometri','Områdesgeometrin verkar vara ofullständig.');
  }
 }
 for(const np of arr(v.navigationPoints)){
  const c=np?.coordinates??np?.geometry?.coordinates;
  if(c && (!Array.isArray(c)||c.length<2||!Number.isFinite(Number(c[0]))||!Number.isFinite(Number(c[1])))){
   add('GRANSKA','Navigering','En explicit navigeringspunkt innehåller ogiltiga koordinater.');
   break;
  }
 }
 if(v.approved===false)add('INFO','Godkännande','Platsen är ännu inte godkänd.');
 return {profile:p,categories:cats,findings:out};}
// AI-resultat kommer enbart från användarens inklistring; inga automatiska nätverksanrop.

function uniqueServiceLabels(values){
 const seen=new Set(), out=[];
 for(const raw of arr(values)){
  const label=serviceLabel(raw);
  const key=norm(label);
  if(!key||seen.has(key))continue;
  seen.add(key);
  out.push(label);
 }
 return out;
}
// Servicesprofiler (0.18.6). Profilerna redigeras i Google-arket "WPI – Standardservices per
// verksamhetstyp", synkas till profiles/services-v2.json i repot och hämtas därifrån. Utan nät
// används cachen, annars kopian nedan. Bara Alltid används; Ofta används inte i dagsläget.
// Format 2 (0.18.12) ligger i en egen fil: kedjornas namnmönster gäller hela ord och kedjan
// kontrollerar platsens kategori. Äldre versioner läser kvar services.json i format 1.
const WPI_PROFILES_URL='https://raw.githubusercontent.com/ulle2waze/wme-place-inspector-se/main/profiles/services-v2.json';
const WPI_PROFILES_CACHE_KEY='wpi-service-profiles-v2';
const WPI_PROFILES_MAX_AGE_MS=24*3600e3;
const WPI_BUNDLED_PROFILES=/*WPI_BUNDLED_PROFILES*/{"format":2,"synced":"2026-12-12T12:21:36+00:00","source":"Google-arket WPI – Standardservices per verksamhetstyp","types":[{"name":"Apotek","categories":["PHARMACY"],"patterns":[],"always":["CREDIT_CARDS"],"often":["WHEELCHAIR_ACCESSIBLE"],"comment":""},{"name":"Bageri","categories":["BAKERY"],"patterns":[],"always":["CREDIT_CARDS"],"often":["WHEELCHAIR_ACCESSIBLE"],"comment":""},{"name":"Bank","categories":["BANK_FINANCIAL"],"patterns":[],"always":["RESERVATIONS"],"often":["WHEELCHAIR_ACCESSIBLE"],"comment":"Många kontor är kontantfria. Betalkort gäller inte."},{"name":"Bar och pub","categories":["BAR"],"patterns":[],"always":["CREDIT_CARDS","RESTROOMS"],"often":["RESERVATIONS","OUTSIDE_SEATING"],"comment":""},{"name":"Bensinstation","categories":["GAS_STATION"],"patterns":[],"always":["CREDIT_CARDS"],"often":["RESTROOMS","PARKING_FOR_CUSTOMERS","TAKE_AWAY"],"comment":""},{"name":"Bibliotek","categories":["LIBRARY"],"patterns":[],"always":["RESTROOMS","WHEELCHAIR_ACCESSIBLE","WI_FI"],"often":[],"comment":""},{"name":"Biltvätt","categories":["CAR_WASH"],"patterns":[],"always":["CREDIT_CARDS"],"often":[],"comment":"Drive-through används inte för biltvätt."},{"name":"Bilverkstad","categories":["GARAGE_AUTOMOTIVE_SHOP"],"patterns":[],"always":["CREDIT_CARDS","RESERVATIONS"],"often":["RESTROOMS","PARKING_FOR_CUSTOMERS"],"comment":""},{"name":"Biograf och teater","categories":["MOVIE_THEATER","THEATER","PERFORMING_ARTS_VENUE"],"patterns":[],"always":["CREDIT_CARDS","RESTROOMS","RESERVATIONS"],"often":["WHEELCHAIR_ACCESSIBLE","AIR_CONDITIONING"],"comment":""},{"name":"Bygghandel och järnhandel","categories":["HARDWARE_STORE"],"patterns":[],"always":["CREDIT_CARDS","PARKING_FOR_CUSTOMERS"],"often":["RESTROOMS","WHEELCHAIR_ACCESSIBLE","DELIVERIES","CURBSIDE_PICKUP"],"comment":""},{"name":"Elektronikbutik","categories":["ELECTRONICS"],"patterns":[],"always":["CREDIT_CARDS"],"often":["WHEELCHAIR_ACCESSIBLE","PARKING_FOR_CUSTOMERS","DELIVERIES","CURBSIDE_PICKUP"],"comment":""},{"name":"Frisör och skönhetssalong","categories":["PERSONAL_CARE"],"patterns":[],"always":["CREDIT_CARDS","RESERVATIONS"],"often":[],"comment":""},{"name":"Gatukök och kiosk","categories":["FAST_FOOD","CONVENIENCE_STORE"],"patterns":["gatukök","grill","kiosk","korv"],"always":["CREDIT_CARDS","TAKE_AWAY"],"often":[],"comment":"Toalett antas inte."},{"name":"Gym och träningscenter","categories":["GYM_FITNESS"],"patterns":[],"always":["CREDIT_CARDS","RESTROOMS"],"often":["WHEELCHAIR_ACCESSIBLE","PARKING_FOR_CUSTOMERS","WI_FI","RESERVATIONS","AIR_CONDITIONING"],"comment":""},{"name":"Hotell","categories":["HOTEL","HOSTEL","BED_AND_BREAKFAST"],"patterns":[],"always":["CREDIT_CARDS","RESTROOMS","WI_FI","RESERVATIONS"],"often":["WHEELCHAIR_ACCESSIBLE","PARKING_FOR_CUSTOMERS","AIR_CONDITIONING"],"comment":""},{"name":"Kafé","categories":["CAFE"],"patterns":[],"always":["CREDIT_CARDS","RESTROOMS"],"often":["WHEELCHAIR_ACCESSIBLE","WI_FI","TAKE_AWAY","OUTSIDE_SEATING"],"comment":""},{"name":"Klädbutik","categories":["FASHION_AND_CLOTHING"],"patterns":[],"always":["CREDIT_CARDS"],"often":["WHEELCHAIR_ACCESSIBLE"],"comment":""},{"name":"Köpcentrum","categories":["SHOPPING_CENTER"],"patterns":[],"always":["RESTROOMS","WHEELCHAIR_ACCESSIBLE","PARKING_FOR_CUSTOMERS"],"often":["WI_FI"],"comment":"Gäller själva köpcentret, inte butikerna i det."},{"name":"Laddstation","categories":["CHARGING_STATION"],"patterns":[],"always":["PARKING_FOR_CUSTOMERS"],"often":[],"comment":"Betalsätt anges i laddstationens egna fält, inte som Services."},{"name":"Livsmedelsbutik","categories":["SUPERMARKET_GROCERY","CONVENIENCE_STORE","MARKET"],"patterns":[],"always":["CREDIT_CARDS"],"often":["WHEELCHAIR_ACCESSIBLE","PARKING_FOR_CUSTOMERS","DELIVERIES","CURBSIDE_PICKUP"],"comment":"Leverans och upphämtning gäller främst större butiker."},{"name":"Museum","categories":["MUSEUM","ART_GALLERY"],"patterns":[],"always":["CREDIT_CARDS","RESTROOMS"],"often":["WHEELCHAIR_ACCESSIBLE"],"comment":""},{"name":"Möbelvaruhus","categories":["FURNITURE_HOME_STORE"],"patterns":[],"always":["CREDIT_CARDS","WHEELCHAIR_ACCESSIBLE","PARKING_FOR_CUSTOMERS","DELIVERIES"],"often":["RESTROOMS"],"comment":""},{"name":"Pizzeria","categories":["RESTAURANT","FAST_FOOD"],"patterns":["pizz"],"always":["CREDIT_CARDS","TAKE_AWAY"],"often":["RESTROOMS","DELIVERIES"],"comment":""},{"name":"Post- och paketombud","categories":["POST_OFFICE"],"patterns":[],"always":["CREDIT_CARDS"],"often":[],"comment":"Ligger ofta i en annan butik. Services följer då butiken."},{"name":"Restaurang","categories":["RESTAURANT"],"patterns":[],"always":["CREDIT_CARDS","RESTROOMS"],"often":["WHEELCHAIR_ACCESSIBLE","WI_FI","RESERVATIONS","TAKE_AWAY","DELIVERIES","OUTSIDE_SEATING","AIR_CONDITIONING"],"comment":"Toalett gäller servering på plats."},{"name":"Sjukhus","categories":["HOSPITAL_URGENT_CARE"],"patterns":[],"always":["CREDIT_CARDS","RESTROOMS","WHEELCHAIR_ACCESSIBLE","PARKING_FOR_CUSTOMERS","AIR_CONDITIONING"],"often":["WI_FI"],"comment":""},{"name":"Skola","categories":["SCHOOL"],"patterns":[],"always":["RESTROOMS","WHEELCHAIR_ACCESSIBLE","WI_FI","AIR_CONDITIONING"],"often":["PARKING_FOR_CUSTOMERS"],"comment":""},{"name":"Snabbmatsrestaurang","categories":["FAST_FOOD"],"patterns":[],"always":["CREDIT_CARDS","TAKE_AWAY"],"often":["RESTROOMS","WHEELCHAIR_ACCESSIBLE","WI_FI","DELIVERIES","OUTSIDE_SEATING","DRIVETHROUGH"],"comment":"Drive-through främst vid infartsleder och externa handelsområden."},{"name":"Sport- och fritidsbutik","categories":["SPORTING_GOODS"],"patterns":[],"always":["CREDIT_CARDS"],"often":["WHEELCHAIR_ACCESSIBLE"],"comment":""},{"name":"Stormarknad","categories":["SUPERMARKET_GROCERY","DEPARTMENT_STORE"],"patterns":["maxi","stormarknad","city gross","stora coop","coop forum"],"always":["CREDIT_CARDS","WHEELCHAIR_ACCESSIBLE","PARKING_FOR_CUSTOMERS","AIR_CONDITIONING"],"often":["RESTROOMS","DELIVERIES","CURBSIDE_PICKUP"],"comment":""},{"name":"Systembolaget","categories":[],"patterns":["systembolaget"],"always":["CREDIT_CARDS","WHEELCHAIR_ACCESSIBLE"],"often":[],"comment":""},{"name":"Tandläkare","categories":["DOCTOR_CLINIC"],"patterns":["tand","dental"],"always":["CREDIT_CARDS","RESTROOMS","RESERVATIONS"],"often":["WHEELCHAIR_ACCESSIBLE"],"comment":""},{"name":"Vårdcentral och läkare","categories":["DOCTOR_CLINIC"],"patterns":[],"always":["CREDIT_CARDS","RESTROOMS","WHEELCHAIR_ACCESSIBLE","RESERVATIONS","AIR_CONDITIONING"],"often":["PARKING_FOR_CUSTOMERS"],"comment":""}],"chains":[{"name":"ChopChop","patterns":["chopchop"],"type":"Snabbmatsrestaurang","typeNames":["Snabbmatsrestaurang"],"always":["CREDIT_CARDS","RESTROOMS","WHEELCHAIR_ACCESSIBLE","TAKE_AWAY","AIR_CONDITIONING"],"often":["PARKING_FOR_CUSTOMERS","WI_FI","OUTSIDE_SEATING","DRIVETHROUGH"],"comment":""},{"name":"MAX","patterns":["max"],"type":"Snabbmatsrestaurang","typeNames":["Snabbmatsrestaurang"],"always":["CREDIT_CARDS","RESTROOMS","WHEELCHAIR_ACCESSIBLE","WI_FI","TAKE_AWAY","AIR_CONDITIONING"],"often":["PARKING_FOR_CUSTOMERS","OUTSIDE_SEATING","DRIVETHROUGH"],"comment":"Drive-through saknas ofta i stadskärnor och gallerior, därför Ofta."},{"name":"McDonald's","patterns":["mcdonald's"],"type":"Snabbmatsrestaurang","typeNames":["Snabbmatsrestaurang"],"always":["CREDIT_CARDS","RESTROOMS","WHEELCHAIR_ACCESSIBLE","WI_FI","TAKE_AWAY","AIR_CONDITIONING"],"often":["PARKING_FOR_CUSTOMERS","OUTSIDE_SEATING","DRIVETHROUGH"],"comment":"Drive-through saknas ofta i stadskärnor och gallerior, därför Ofta."}]}/*END_WPI_BUNDLED_PROFILES*/;
let wpiServiceProfiles=WPI_BUNDLED_PROFILES,wpiServiceProfilesSource='inbyggd';
// Apostrofer tas bort så att McDonald's och McDonalds matchar varandra.
const wpiProfileText=x=>' '+String(x??'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/['\u2019\u00b4`]/g,'').replace(/[^a-z0-9]+/g,' ').trim()+' ';
const wpiServiceIds=new Set(wmeServices.map(([id])=>id));
function wpiValidProfiles(data){
 const okServices=list=>Array.isArray(list)&&list.every(id=>wpiServiceIds.has(id));
 const okRow=row=>row&&typeof row.name==='string'&&Array.isArray(row.patterns)&&okServices(row.always)&&okServices(row.often);
 return !!data&&(data.format===1||data.format===2)&&Array.isArray(data.types)&&Array.isArray(data.chains)&&
  data.types.every(row=>okRow(row)&&Array.isArray(row.categories))&&data.chains.every(okRow);
}
function wpiUseProfiles(data,source){
 if(!wpiValidProfiles(data))return false;
 if(source!=='GitHub'&&String(data.synced||'')<String(wpiServiceProfiles?.synced||''))return false;
 wpiServiceProfiles=data;wpiServiceProfilesSource=source;
 return true;
}
const wpiProfilesSourceLabel=()=>({GitHub:'från GitHub',cache:'sparad kopia',inbyggd:'inbyggd kopia'})[wpiServiceProfilesSource]||wpiServiceProfilesSource;
function wpiProfilesStatus(){
 const d=wpiServiceProfiles||{};
 const synced=String(d.synced||'').slice(0,10);
 return `${arr(d.types).length} verksamhetstyper, ${arr(d.chains).length} kedjor${synced?` · synkade ${synced}`:''} · ${wpiProfilesSourceLabel()}`;
}
// Läser cachen direkt och hämtar en ny fil när cachen är äldre än ett dygn eller saknas.
function refreshServiceProfiles(force=false){
 let cached=null;
 try{cached=JSON.parse(GM_getValue(WPI_PROFILES_CACHE_KEY,'null'));}catch(_){}
 if(cached?.data)wpiUseProfiles(cached.data,'cache');
 if(!force&&cached?.at&&Date.now()-cached.at<WPI_PROFILES_MAX_AGE_MS)return Promise.resolve(false);
 const request=(typeof GM!=='undefined'&&typeof GM.xmlHttpRequest==='function')?GM.xmlHttpRequest:
  (typeof GM_xmlhttpRequest==='function'?GM_xmlhttpRequest:null);
 if(!request)return Promise.resolve(false);
 return new Promise(resolve=>{
  const fail=reason=>{wpiDiag('profiles-failed',{reason:String(reason).slice(0,80),using:wpiServiceProfilesSource});resolve(false);};
  try{
   request({method:'GET',url:WPI_PROFILES_URL+'?t='+Math.floor(Date.now()/3600e3),timeout:15000,
    headers:{'Cache-Control':'no-cache'},
    onload:res=>{
     if(res.status!==200)return fail('HTTP '+res.status);
     let data=null;
     try{data=JSON.parse(res.responseText);}catch(_){return fail('ogiltig JSON');}
     if(!wpiUseProfiles(data,'GitHub'))return fail('ogiltigt profilformat');
     try{GM_setValue(WPI_PROFILES_CACHE_KEY,JSON.stringify({at:Date.now(),data}));}catch(_){}
     wpiDiag('profiles-loaded',{types:data.types.length,chains:data.chains.length,synced:String(data.synced||'')});
     resolve(true);
    },
    onerror:()=>fail('nätverksfel'),
    ontimeout:()=>fail('timeout')
   });
  }catch(error){fail(error?.message||error);}
 });
}
// Profilen för en plats: kedja på namn först, sedan verksamhetstyp med namnmönster, sist
// verksamhetstyp på kategori. En typ utan kategorier matchas bara på namn.
// 0.18.12: kedjans namnmönster måste vara hela ord (MAX träffar inte ICA Maxi), och har kedjan
// verksamhetstyper måste platsen ha någon av deras kategorier. Träffar flera typers namnmönster
// vinner det längsta mönstret, vid lika längd ordningen i arket.
function serviceProfileFor(place){
 const data=wpiServiceProfiles;
 if(!data||!place)return null;
 const name=wpiProfileText(place.name);
 const categories=arr(place.categories).map(String);
 const norm=pattern=>wpiProfileText(pattern).trim();
 const typesByName=new Map(arr(data.types).map(row=>[String(row.name||'').trim().toLowerCase(),row]));
 const chainCategories=row=>{
  const names=Array.isArray(row.typeNames)?row.typeNames:String(row.type||'').split(',');
  return names.map(typeName=>typesByName.get(String(typeName).trim().toLowerCase())).filter(Boolean).flatMap(type=>arr(type.categories));
 };
 const chain=arr(data.chains).find(row=>{
  if(!arr(row.patterns).some(pattern=>{const p=norm(pattern);return p&&name.includes(' '+p+' ');}))return false;
  const allowed=chainCategories(row);
  return !allowed.length||allowed.some(category=>categories.includes(category));
 });
 if(chain)return {...chain,kind:'chain'};
 const types=arr(data.types).filter(row=>!row.categories.length||row.categories.some(c=>categories.includes(c)));
 let byName=null,longest=0;
 for(const row of types)for(const pattern of arr(row.patterns)){
  const p=norm(pattern);
  if(p&&name.includes(p)&&p.length>longest){longest=p.length;byName=row;}
 }
 if(byName)return {...byName,kind:'type'};
 const byCategory=types.find(row=>!row.patterns.length&&row.categories.length);
 return byCategory?{...byCategory,kind:'type'}:null;
}
const wpiServiceLabelById=id=>wmeServices.find(([sid])=>sid===id)?.[1]||id;
// Alltid-services i profilen som saknas i WME, som id:n.
function profileMissingInWme(place){
 const profile=serviceProfileFor(place);
 if(!profile?.always?.length)return [];
 const have=new Set(arr(place?.services).map(value=>wmeServiceByAlias.get(norm(value))?.id).filter(Boolean));
 return profile.always.filter(id=>!have.has(id));
}
// Bara Alltid används i dagsläget (0.18.6). Ofta-värdena i arket följer med i profilfilen
// men skickas inte till AI:n. Från 0.18.7 lägger WPI själv till profilens services; AI:n ska
// bara föreslå källbelagda services och säga till om något talar emot profilen.
function serviceProfilePromptRule(r){
 const profile=serviceProfileFor(r?.place);
 if(!profile)return '';
 const always=profile.always.map(wpiServiceLabelById);
 const who=profile.kind==='chain'?`kedjan ${profile.name}`:profile.name.toLowerCase();
 if(!always.length)return `Servicesprofil för ${who}: inga Services som alltid gäller.`;
 return `Servicesprofil för ${who}: normalt alltid ${always.join(', ')}.${profile.comment?` Notering: ${profile.comment}`:''} WPI lägger själv till dessa när de saknas i WME, så föreslå dem bara om en källa visar dem. Skriv i förklaringen till Services om något i källorna talar emot någon av dem, till exempel att verksamheten bara tar kontanter eller saknar toalett.`;
}
// 0.18.39: tak för laddstationens listor i frågan, oavsett var de kommer ifrån. En för bred
// sökning i WME-panelen gjorde laddstationsfrågorna cirka 4 kB längre (logg 21 dec 2026).
const CHARGING_PROMPT_LIST_MAX={allowedNetworks:120,allowedCosts:6,allowedPaymentMethods:12};
// 0.18.45: operatörernas webbplatser för laddning. Namnen är exakt som i WME:s Network-lista (58 val,
// lästa i WME 22 dec 2026). Domänerna kontrollerades med webbsökning samma dag. Nätverk utan domän
// (små operatörer, installatörer och betalappar där ingen egen webbplats för laddning hittades) får
// bara operatörens namn i frågan. Alias används när Network är tomt och operatören tas från namnet.
// Funktionen bygger listan vid varje anrop, så att den fungerar oavsett var i skriptet den anropas.
function chargingOperatorSites(){
 return {
  'ChargeNode':{domains:['chargenode.eu']},
  'Fortum Charge & Drive':{domains:['fortum.se'],aliases:['Fortum']},
  'Chargestop':{domains:[]},
  'Park & Charge i Sverige AB':{domains:[],aliases:['Park & Charge','Park and Charge']},
  'Recharge':{domains:['rechargeinfra.com'],page:'rechargeinfra.com/se/laddkarta/'},
  'Cloud Charge':{domains:[],aliases:['CloudCharge']},
  'Pay N Charge':{domains:['payncharge.se'],aliases:['PayNCharge']},
  'Pair Recharge':{domains:['pair.se']},
  'Assemblin Charge':{domains:[]},
  'Vattenfall InCharge':{domains:['incharge.vattenfall.se'],page:'incharge.vattenfall.se/ladda-pa-vagen/hitta-laddstationer',aliases:['InCharge','Vattenfall']},
  'Community by Shell Recharge':{domains:[],aliases:['Shell Recharge']},
  'Porsche Charging':{domains:[],aliases:['Porsche']},
  'Stockholm Parkering':{domains:['stockholmparkering.se'],page:'stockholmparkering.se/anlaggningar/'},
  'Mälarenergi':{domains:['malarenergi.se'],page:'malarenergi.se/ladda-elbil/publika-laddstationer/'},
  'Nima Energy':{domains:[]},
  'Sandviken Energi':{domains:[]},
  'Umeå Energi':{domains:[]},
  'Luleå Energi':{domains:['luleaenergi.se'],page:'luleaenergi.se/produktion-och-infrastruktur/laddinfrastruktur/'},
  'Rexel':{domains:['rexel.se']},
  'EVcore':{domains:[]},
  'Clever':{domains:[]},
  'EVcloud':{domains:['evcloud.se'],aliases:['EV Cloud']},
  'Circle K':{domains:['circlek.se'],page:'circlek.se/laddning'},
  'Allego':{domains:['allego.eu'],page:'allego.eu/find-us/sweden/'},
  'Parkster':{domains:[]},
  'Wattigo':{domains:[]},
  'Coop':{domains:[]},
  'Laddkoll':{domains:[]},
  'Ecotap':{domains:[]},
  'Swedavia':{domains:['swedavia.se']},
  'Apcoa':{domains:['apcoa.se'],page:'apcoa.se/elbilsladdning-och-andra-tjaenster/'},
  'EasyPark':{domains:[]},
  'Aimo Park':{domains:['aimopark.se'],aliases:['Aimo Charge']},
  'NIO':{domains:['nio.com'],page:'nio.com/sv_SE/powerswapstations'},
  'E.ON':{domains:['eon.se','edri.com'],page:'eon.se/ladda-elbil/laddstationer/laddkarta',aliases:['E.ON Drive','EON Drive']},
  'Milepost':{domains:[]},
  'OMV eMotion':{domains:[]},
  'EVBox':{domains:['evbox.com']},
  'EFUEL':{domains:['efuel.se']},
  'Eviny':{domains:['charging.eviny.no']},
  'Bravida':{domains:['bravida.se'],aliases:['Bravida Charge']},
  'Qwello':{domains:[]},
  'Plugsurfing':{domains:['plugsurfing.com']},
  'Waybler':{domains:['waybler.com']},
  'Eways':{domains:['eways.se']},
  'OKQ8':{domains:['okq8.se'],page:'okq8.se/hitta-station/'},
  'Rifil':{domains:['rifil.se']},
  'Ionity':{domains:['ionity.eu'],page:'ionity.eu/se'},
  'Mer':{domains:['se.mer.eco']},
  'Mobill':{domains:[]},
  'Monta':{domains:['monta.com']},
  'Tesla':{domains:['tesla.com'],page:'tesla.com/sv_se/findus',aliases:['Supercharger']},
  'Wattif':{domains:['rexel.se'],page:'rexel.se/swe/elbilsladdning/wattif'},
  'kWatt':{domains:['kwatt.se']},
  'Lidl':{domains:['lidl.se'],page:'lidl.se/c/ladda-hos-lidl/s10018428'},
  'Virta':{domains:['virta.global']},
  'Spirii':{domains:['spirii.com']}
 };
}
// Operatören tas från WME:s Network. Är det tomt (eller Non-networked) används platsnamnet, och det
// längsta namn eller alias som står som eget ord i namnet vinner (Pair Recharge före Recharge).
function chargingOperatorFor(r,d){
 const sites=chargingOperatorSites();
 const network=String(d?.network??'').replace(/\s+/g,' ').trim();
 if(network&&!/^non-networked$/i.test(network)){
  const key=Object.keys(sites).find(k=>k.toLowerCase()===network.toLowerCase());
  return key?{name:key,from:'wme',known:true,...sites[key]}:{name:network,from:'wme',known:false,domains:[]};
 }
 const placeName=String(r?.place?.name??'');
 let best=null;
 for(const [key,site] of Object.entries(sites)){
  for(const alias of [key,...arr(site.aliases)]){
   const re=new RegExp('(^|[^\\p{L}\\p{N}])'+alias.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?=$|[^\\p{L}\\p{N}])','iu');
   if(re.test(placeName)&&(!best||alias.length>best.length))best={key,length:alias.length};
  }
 }
 return best?{name:best.key,from:'name',known:true,...sites[best.key]}:null;
}
function chargingOperatorRule(r,op){
 if(!op)return '';
 const city=aiAddressLabel(r?.address?.cityName)||aiAddressLabel(r?.address?.city);
 const who=op.from==='name'?`Trolig operatör enligt platsnamnet: ${op.name}.`:`Operatör enligt WME: ${op.name}.`;
 const use='använd operatörens sida för stationen som källa för Chargers, Kostnad och Betalsätt. Använd laddkartor och andra tredjepartskällor bara när operatörens webbplats saknar uppgiften. Kontrollera ändå Network mot källorna.';
 const domains=arr(op.domains);
 if(!domains.length)return `- ${who} Sök först efter operatörens egen webbplats och dess sida för stationen, och ${use}`;
 return `- ${who} Operatörens webbplats för laddning: ${domains.join(' och ')}${op.page?` (stationer: ${op.page})`:''}. Sök först där, t.ex. "site:${domains[0]}${city?' '+city:''}", och ${use}`;
}
// Till loggen: varifrån operatören kom och om den finns i listan. Namnet loggas bara för nätverk som
// saknas i listan, så att listan kan kompletteras.
function chargingOperatorDiag(r,d){
 const op=chargingOperatorFor(r,d);
 if(!op)return {from:'none'};
 return {from:op.from,known:op.known,sites:arr(op.domains).length,...(op.known?{}:{name:String(op.name).slice(0,40)})};
}
function chargingOperatorHost(url,op){
 try{
  const host=new URL(url).hostname.toLowerCase().replace(/^www\./,'');
  return arr(op?.domains).some(domain=>{const d=String(domain).toLowerCase().split('/')[0];return host===d||host.endsWith('.'+d);});
 }catch(_){return false;}
}
function chargingPromptData(d){
 if(!d||typeof d!=='object')return d;
 const out={...d};
 for(const [key,max] of Object.entries(CHARGING_PROMPT_LIST_MAX)){
  if(!Array.isArray(d[key]))continue;
  out[key]=[...new Set(d[key].map(value=>String(value??'').replace(/\s+/g,' ').trim()).filter(value=>value&&value.length<=60))].slice(0,max);
 }
 return out;
}
// Listornas längd i frågan, för loggen. Bara antal, aldrig värden.
function chargingListCounts(d){
 return {networks:arr(d?.allowedNetworks).length,costs:arr(d?.allowedCosts).length,payments:arr(d?.allowedPaymentMethods).length};
}
function aiPrompt(r,officialHint='',chargingStationData=null,compact=false,{legacyServices=false,manualCopy=false}={}){
 const v=r.place||{};
 const charging=!!chargingStationData;
 const operatorRule=charging?chargingOperatorRule(r,chargingOperatorFor(r,chargingStationData)):'';

 // Skicka bara data som AI faktiskt behöver. Kompakt JSON sparar inputtokens.
 const payload={
  placeId:String(v.id),
  name:v.name??'',
  categories:r.audit.categories,
  allowedCategories:r.allowedCategories??[],
  address:r.address,
  phone:v.phone??'',
  website:v.url??'',
  description:v.description??'',
  openingHours:v.openingHours??[],
  services:uniqueServiceLabels(v.services),
  officialPageHint:officialHint||''
 };
 if(charging)payload.chargingStation=chargingPromptData(chargingStationData);

 const coreRules=`Du granskar en svensk WME-plats med webbsökning. Granska bara den här platsen. Följ svarsformatet nedan.

SÖK
- Sök på namn och ort; använd angiven butikslänk eller WME-webbplats som stöd. Gata och husnummer jämförs efter att verksamheten identifierats och är inte krav för en träff.${googlePlaceHint(r)?'\n- '+googlePlaceHint(r):''}
- Prioritera officiellt underlag. Saknas en uppgift, sök vidare för just den uppgiften. Använd en tredjepartskälla bara om tillgängligt officiellt underlag saknar uppgiften och källan gäller samma plats.
- Ange källans exakta HTTPS-länk där uppgiften faktiskt står. För telefon och öppettider räcker ett sökresultats textutdrag inte.
- Sök särskilt på namn, ort och öppettider när ordinarie veckotider saknas. Lämna uppgiften ej verifierad om källorna inte ger entydigt stöd.

CHECKS
Returnera exakt en check för: Namn, Kategori, Gatunamn, Husnummer, Ort, Beskrivning, Webbplats, Telefon, Services, Öppettider, Verksamhetsstatus.
Status är exakt: SAKNAS I WME, AVVIKER, ÖVERENSSTÄMMER, KAN INTE VERIFIERAS eller MANUELL KONTROLL.
- Befintligt korrekt värde: ÖVERENSSTÄMMER.
- Tomt WME-fält + verifierat värde: SAKNAS I WME.
- Verifierad skillnad: AVVIKER + exakt suggestedValue.
- Ej verifierbart efter rimlig sökning: KAN INTE VERIFIERAS. Utelämna aldrig checken.
- Namn: officiell stavning/versaler/bindestreck gäller.
- Husnummer: återge exakt det nummer källan anger för rätt plats. Om källan uttryckligen anger bara grundnumret och WME också har en bokstav, ange AVVIKER med grundnumret som föreslaget värde och länka källan. Om källan saknar husnummer, lämna förslaget tomt.
- Beskrivning: behåll om den redan är kort, neutral och sakligt täcker kärnverksamheten. Annars föreslå EN neutral svensk mening, helst 60–140 tecken, max 180. Ingen adress, telefon, URL, öppettider eller reklam. Om beskrivningen är tom i WME, använd SAKNAS I WME med källbelagt förslag eller KAN INTE VERIFIERAS om ett förslag saknar stöd.
- descriptionSuggestion.text får ENDAST innehålla själva WME-beskrivningen. Lägg ALDRIG verifieringsinfo, källkommentarer, öppettider, öppettidsanmärkningar eller formuleringar som "enligt webbplatsen", "verifierat" eller "kunde inte verifieras" i descriptionSuggestion.text. Sådan information hör till checks, verifiedOpeningHours eller openingHoursNote.
- Kategori: suggestedValue får ENDAST vara exakt ett namn i allowedCategories. Om nuvarande kategori är bäst: ÖVERENSSTÄMMER.
${legacyServices?`- Services: använd ENDAST dessa WME-värden: Air conditioning; Accepts credit cards; Curbside pickup; Deliveries; Drive-through; Outdoor seating; Parking for customers; Reservations; Restrooms; Take Away; Valet service; Wheelchair accessible; Wi-Fi. Tidsbokning=Reservations.`:`- Services: använd ENDAST dessa WME-värden: ${wmeServices.map(([,label])=>label).join('; ')}. Tidsbokning=Bokning.`}
- Services ska först sökas och verifieras. Verifierade tillägg använder SAKNAS I WME eller AVVIKER och källor.
${serviceProfileFor(v)?'- Föreslå bara Services som en källa visar, med SAKNAS I WME eller AVVIKER och källan, i en enda Services-rad. Gör inga egna bedömningar av Services.\n':'- Om verifiering saknas men WME:s Services är tomma eller sannolikt ofullständiga: gör en försiktig bästa bedömning för exakt verksamhet och använd MANUELL KONTROLL. suggestedValue ska endast innehålla de Services som bör läggas till; sources får vara tom och explanation ska mycket kort ange grunden.\n'}- ${serviceProfilePromptRule(r)||'Bedöm i fall till fall. Betalkort är normalt sannolikt för restauranger och butiker om inget tyder på kontantfrihet/kontant-only-undantag. Toalett är sannolikt för restaurang med servering på plats, men inte automatiskt för kiosk eller ren takeaway. För vård- och tandvårdsmottagningar är Bokning, Toalett och Rullstolsanpassat ofta sannolika, men kontrollera verksamhetens faktiska karaktär. Anta inte Leverans, Kundparkering, Wi-Fi eller andra mer varierande Services utan särskild grund.'}
- Varje service får förekomma högst en gång; slå ihop synonymer och föreslå aldrig en Service som redan finns i WME.

ÖPPETTIDER
- verifiedOpeningHours.value ska alltid fyllas när ordinarie tider hittas, med source.
- Lägg dessutom alltid check "Öppettider".
- Format: Mån, Tis, Ons, Tor, Fre, Lör, Sön. Gruppera bara sammanhängande dagar med identiska tider.
- Skriv en dag med avvikande veckotid på egen rad utanför daggruppen. Använd inga parenteser i tidsvärdet.
- Flera intervall samma dag separeras med komma, t.ex. "Mån–fre: 07:00–12:00, 13:00–17:00". Lunchstängt/paus får ALDRIG slås ihop.
- Heldag/24/7: "Mån–sön: Hela dagen". Ange stängning vid midnatt som 00:00 även när källan skriver 24:00. Behåll 23:59 när källan uttryckligen anger den tiden. "sent"/"late" utan klockslag: 23:59.
- Stängda dagar utelämnas helt. Avvikande tider för enskilda datum räknas inte som veckotider. Om skilda scheman gäller och rätt schema är oklart, markera öppettider för manuell kontroll.
- Varierande jämn/udda vecka är verifierbart: lägg den öppna tiden som veckovis WME-tid och förlorad regel i openingHoursNote.text, t.ex. "Stängt udda fredagar.".

FORMAT
- Telefon: +46-RIKTNUMMER-NUMMER, svensk inledande 0 tas bort.
- Behåll telefonnumret i WME och ange ÖVERENSSTÄMMER om det är ett verifierat allmänt kundnummer för exakt den här platsen, även när flera kundnummer anges. Om telefon saknas eller behöver ändras, välj först angivet huvudnummer, därefter kundnumret i platsens kontaktblock och vid likvärdiga alternativ det första tydligt angivna kundnumret. Prioritera numrets funktion oavsett om det är fast eller mobilt. Märk ett centralt kundservicenummer som sådant i förklaringen om källan anger det för platsen.
- suggestedValue för webbplats: utan https://www. Sources URL ska alltid vara fullständig https://-URL.
- Sources ska vara rätt filial/plats. När text i categorySuggestion, descriptionSuggestion, openingHoursNote eller verifiedOpeningHours inte är tom ska minst en fungerande source finnas.
- summary/explanation ska vara mycket korta, helst högst 120 tecken. Beskriv bara osäkerheten och dess betydelse för förslaget. Upprepa inte samma uppgift i både explanation och openingHoursNote; lägg öppettidskommentaren i openingHoursNote.`;

 const chargingRules=charging?`
LADDSTATION
Lägg dessutom ALLTID exakt en check för: Network, Kostnad, Betalsätt, Location in venue, Access type, Chargers.
Använd chargingStation som WME-data och följ dessa regler:
- Network: verifiera operatör/nätverk från officiell stations-/operatörssida. Använd allowedNetworks när möjligt; om listan är ofullständig får verifierat officiellt namn ändå föreslås.
${operatorRule?operatorRule+'\n':''}- Kostnad: endast allowedCosts. Paid när officiell källa visar att laddning debiteras; Gratis endast när uttryckligen gratis.
- Betalsätt: endast allowedPaymentMethods. App→App; RFID/laddkort/medlemskort→Membership card; uttrycklig webb/ad hoc→Online payment. Flera verifierade värden separeras med komma. Operatörens generella officiella betalinfo får användas om inget stationsundantag finns.
- Location in venue: endast tydligt källbelagd placering inom området; gissa inte från adress.
- Access type: Allmän/Privat/Begränsad endast med stöd. Officiell publik stationssida kan belägga Allmän.
- Chargers: verifiera antal + kontakt + effekt från officiell källa. Format "antal × kontakttyp · effekt kW", t.ex. "6 × CCS2 · 400 kW". Normalisera CCS/Combo/Combo 2→CCS2 när det avser CCS Combo 2.
- Återanvänd laddarfakta som redan hittats för namn/beskrivning/webbplats; Chargers får inte sättas KAN INTE VERIFIERAS om samma officiella källa redan anger antal/kontakt/effekt.
- Importerade/låsta chargers ska ändå granskas men aldrig föreslås ändras: ÖVERENSSTÄMMER om verifierade, annars KAN INTE VERIFIERAS${compact?".":" med wmeValue."}
- För laddstationer: gör vid behov riktad sökning efter Network, Kostnad, Betalsätt och Chargers; undvik separata sökningar när samma officiella sida redan besvarar flera fält.
${arr(chargingStationData?.notRead).length?`- chargingStation.notRead anger fält vars WME-värde WPI inte kunde läsa. Jämför inte med WME för dem. Ange ett källbelagt värde som SAKNAS I WME, annars KAN INTE VERIFIERAS. WPI jämför själv förslaget med WME.
`:''}`:``;

 const schema=compact?`SVARSFORMAT
Skriv giltig JSON på en enda rad i ett json-kodblock. Använd detta schema:
{"schemaVersion":"wpi-ai-0.7","placeId":${JSON.stringify(String(v.id))},"placeName":${JSON.stringify(String(v.name??''))},"summary":"","sources":[],"verifiedOpeningHours":["",[]],"categorySuggestion":["",[]],"descriptionSuggestion":["",[]],"openingHoursNote":["",[]],"checks":[]}
- Lägg varje unik källa en gång i sources som [titel, fullständig HTTPS-URL]. Käll-ID är källans position från noll. Använd [0] för första källan, [0,1] för två källor, [] för inga.
- Varje rad i checks är [fält, statuskod, förslag, förklaring, [käll-ID]]. De första fyra värdena är strängar. WPI hämtar befintliga WME-värden lokalt. Använd exakt de fältnamn som anges ovan.
- Statuskoder: OK=ÖVERENSSTÄMMER, AV=AVVIKER, SA=SAKNAS I WME, OV=KAN INTE VERIFIERAS, MK=MANUELL KONTROLL.
- verifiedOpeningHours, categorySuggestion, descriptionSuggestion och openingHoursNote är [värde eller text,[käll-ID]]. Fyll käll-ID enligt källkraven ovan.
- Skriv alltid själva värdet i verifiedOpeningHours och descriptionSuggestion. Använd aldrig ordet "rad" som värde eller förslag. I checks ska förslaget vara tom sträng vid OK och OV och innehålla det verkliga värdet vid SA eller AV.
- Behåll alla fem värden i varje kontrollrad. Skriv "" direkt före källistan när förklaringen är tom. Skriv högst en kort mening när den tillför information, till exempel vid osäker filial eller motstridiga öppettider.
- Sätt summary till "" om den bara skulle upprepa checks. Skriv en kort mening endast för något som gäller hela granskningen, till exempel "Webbsökning kunde inte genomföras." när sökningen inte gick att använda.`:`JSON:
{
 "schemaVersion":"wpi-ai-0.5",
 "placeId":${JSON.stringify(String(v.id))},
 "placeName":${JSON.stringify(String(v.name??''))},
 "summary":"",
 "verifiedOpeningHours":{"value":"","sources":[]},
 "categorySuggestion":{"text":"","sources":[]},
 "descriptionSuggestion":{"text":"","sources":[]},
 "openingHoursNote":{"text":"","sources":[]},
 "checks":[]
}
Varje checks-post: {"field":"","status":"","wmeValue":"","suggestedValue":"","explanation":"","sources":[{"title":"","url":"https://..."}]}.
${manualCopy?'Skriv objektet i ett enda vanligt json-kodblock. Utelämna text runt kodblocket.':'Returnera strikt JSON utan Markdown.'}`;

 return `${coreRules}${chargingRules}

${identitySearchRules}

${businessStatusRules}

WME-PLATS:
${JSON.stringify(payload)}

${schema}`;
}

// mode: direct = sök och granska i samma fråga (som 0.17.9), followup = steg 2 efter en
// läsbar faktasökning, single = faktatabell och JSON i samma svar (testläge).
// 0.18.40: Gemini-frågan för laddstationer. Den gemensamma frågan gav exemplet "Webbsökning kunde
// inte genomföras." för summary. Exemplet fanns bara i laddstationsfrågan, och bara där svarade
// Gemini ofta med just den meningen och 17 OV utan att söka: 13 av 20 jobb 20–21 dec 2026, medan
// ChatGPT hittade 4–9 källor för samma platser. Gemini får inte exemplet, och frågan börjar med en
// kort sökuppgift. ChatGPT-frågan är oförändrad.
const GEMINI_SEARCH_FAILED_EXAMPLE=', till exempel "Webbsökning kunde inte genomföras." när sökningen inte gick att använda.';
// 0.18.45: med en känd webbplats för operatören söker Gemini där först (site:).
function geminiChargingPrompt(prompt,r,d=null){
 const name=aiAddressLabel(r?.place?.name)||'laddstationen';
 const city=aiAddressLabel(r?.address?.cityName)||aiAddressLabel(r?.address?.city);
 const op=d?chargingOperatorFor(r,d):null;
 const site=arr(op?.domains)[0];
 const lead=site
  ?`Sök först på webben efter ${name}${city?' i '+city:''}: först på operatörens webbplats ${site} (site:${site}${city?' '+city:''}), därefter laddkartor och operatörens betalinformation. Bygg granskningen på sökresultaten och ange källornas exakta HTTPS-länkar.`
  :`Sök först på webben efter ${name}${city?' i '+city:''}: operatörens officiella stationssida, laddkartor och operatörens betalinformation. Bygg granskningen på sökresultaten och ange källornas exakta HTTPS-länkar.`;
 return lead+'\n\n'+String(prompt).replace(GEMINI_SEARCH_FAILED_EXAMPLE,'.');
}
function geminiDirectPrompt(r,officialHint='',chargingStationData=null,{mode='direct',searchPlace={}}={}){
 // Laddstationer har fler specialfält och använder tills vidare den fullständiga frågan.
 if(chargingStationData)return geminiChargingPrompt(aiPrompt(r,officialHint,chargingStationData,true),r,chargingStationData);
 const v=r.place||{};
 const payload={
  placeId:String(v.id),
  name:v.name??'',
  address:r.address,
  categories:r.audit.categories,
  allowedCategories:r.allowedCategories??[],
  description:v.description??'',
  website:v.url??'',
  phone:v.phone??'',
  services:uniqueServiceLabels(v.services),
  openingHours:v.openingHours??[],
  officialPageHint:officialHint||''
 };
 const placeLabel=JSON.stringify({
  namn:payload.name,
  ort:aiAddressLabel(r.address?.cityName)||aiAddressLabel(r.address?.city)
 });
 const opening=mode==='single'
  ?geminiDiscoveryPrompt(r,officialHint,searchPlace).replace('Redovisa kort i en tydlig tabell','Redovisa först kort i en tydlig tabell')+
   ' Ett sökresultats textutdrag räcker inte för telefon eller öppettider.\n\nJämför därefter tabellen med WME-uppgifterna nedan och avsluta svaret med JSON-blocket. Återanvänd tabellens exakta HTTPS-källor i JSON-svaret.'
  :mode==='followup'
  ?`Kontrollera verksamheten ${placeLabel}. Använd faktaunderlaget som källunderlag och gör en ny webbsökning endast för uppgifter som saknas där. Identifiera verksamheten på namn och ort, jämför därefter adressen. Prioritera företagets officiella webbplats och den relevanta filialens sida. Använd en seriös tredjepartskälla endast när officiellt underlag saknar uppgiften. Gör inga ogrundade antaganden. Ange den exakta HTTPS-länk där varje uppgift faktiskt står; ett sökresultats textutdrag räcker inte för telefon eller öppettider.`
  :`Kontrollera verksamheten ${placeLabel} med webbsökning. Identifiera verksamheten på namn och ort, jämför därefter adressen. Prioritera företagets officiella webbplats och den relevanta filialens sida. Använd en seriös tredjepartskälla endast när officiellt underlag saknar uppgiften. Gör inga ogrundade antaganden. Ange den exakta HTTPS-länk där varje uppgift faktiskt står; ett sökresultats textutdrag räcker inte för telefon eller öppettider.${googlePlaceHint(r)?' '+googlePlaceHint(r):''}`;
 // Faktasökningen i single-läget innehåller redan SÖKIDENTITET.
 const rules=mode==='single'?businessStatusRules:`${identitySearchRules}

${businessStatusRules}`;
 const answerLead=mode==='single'
  ?'Avsluta svaret efter tabellen med giltig JSON på en enda rad i ett json-kodblock:'
  :'Svara endast med giltig JSON på en enda rad i ett json-kodblock:';
 return `${opening}

${rules}

Jämför källorna med WME-uppgifterna nedan. Returnera exakt en kontroll för Namn, Kategori, Gatunamn, Husnummer, Ort, Beskrivning, Webbplats, Telefon, Services, Öppettider och Verksamhetsstatus.
- OK: WME-värdet överensstämmer.
- SA: WME-fältet är tomt och ett värde är verifierat.
- AV: en verifierad uppgift avviker; ange exakt förslag.
- OV: uppgiften kan inte verifieras efter rimlig sökning.
- MK: motstridiga eller osäkra uppgifter kräver manuell kontroll.
- Uppgifterna ska avse den identifierade verksamheten. Återge dess aktuella gata och husnummer exakt som källan anger, även när de avviker från WME.
- Kategori får endast föreslås från allowedCategories. Behåll nuvarande kategori om den är bäst.
- Beskrivning: behåll en kort, neutral och korrekt kärnbeskrivning. Annars föreslå en neutral svensk mening, helst 60–140 och högst 180 tecken. Ingen reklam, adress, telefon, URL eller öppettider.
- Webbplatsförslag ska gå direkt till filialen när en sådan officiell sida finns och skrivas utan https://www. Källänkar ska alltid vara fullständiga HTTPS-länkar.
- Telefon ska skrivas +46-RIKTNUMMER-NUMMER utan svensk inledande nolla. Om flera relevanta nummer finns men inget uttryckligt huvudnummer anges: välj det nummer du bedömer mest sannolikt som verksamhetens primära kontakt, använd MK, returnera numret som förslag och förklara kort osäkerheten samt alternativen.
- Services får endast innehålla värden från allowedServices. ${serviceProfileFor(r.place)?'Föreslå bara Services som en källa visar, med SA eller AV och källan, i en enda Services-rad. Gör inga egna bedömningar av Services. '+serviceProfilePromptRule(r):'Sök först efter verifierat stöd. Om WME:s Services är tomma eller sannolikt ofullständiga får du göra en försiktig bästa bedömning för exakt verksamhet: använd MK, föreslå endast Services som saknas i WME, lämna källistan tom om förslaget är en bedömning och ange grunden mycket kort. '+('Betalkort är normalt sannolikt för restauranger och butiker. Toalett är sannolikt för restaurang med servering på plats, men inte automatiskt för kiosk eller ren takeaway. För vård- och tandvårdsmottagningar är Bokning, Toalett och Rullstolsanpassat ofta sannolika. Anta inte mer varierande Services utan särskild grund.')} Ta inte med dubbletter.
- Skriv en dag med avvikande veckotid på egen rad utanför daggruppen. Använd inga parenteser i tidsvärdet.
- Ordinarie öppettider ska alltid returneras när de hittas. Om tider anges men veckodagar saknas: välj den veckodagsfördelning du bedömer mest sannolik för verksamhetstypen, använd MK, returnera det fullständiga WME-förslaget och förklara exakt vad källan inte uttryckligen anger. Använd Mån, Tis, Ons, Tor, Fre, Lör, Sön och gruppera endast sammanhängande dagar med identiska tider. Separera flera intervall samma dag med komma. Ange stängning vid midnatt som 00:00 även när källan skriver 24:00. Behåll 23:59 när källan uttryckligen anger den tiden. Utelämna stängda dagar och enstaka avvikande datum. Hela dagen skrivs \"Mån–sön: Hela dagen\".

WME-DATA:
${JSON.stringify({...payload,allowedServices:wmeServices.map(([,label])=>label)})}

${answerLead}
{"schemaVersion":"wpi-ai-0.7","placeId":${JSON.stringify(String(v.id))},"placeName":${JSON.stringify(String(v.name??''))},"summary":"","sources":[],"verifiedOpeningHours":["",[]],"categorySuggestion":["",[]],"descriptionSuggestion":["",[]],"openingHoursNote":["",[]],"checks":[]}
- sources: varje unik källa en gång som [titel,fullständig HTTPS-URL]. Käll-ID är positionen från noll.
- checks: exakt [fält,statuskod,förslag,kort förklaring,[käll-ID]]. Behåll alla fem värden även när förklaringen är tom. Skriv då "" direkt före källistan. Använd bara statuskoderna OK, SA, AV, OV, MK.
- verifiedOpeningHours, categorySuggestion, descriptionSuggestion och openingHoursNote är alltid [text,[käll-ID]]. Skriv alltid själva texten; använd aldrig ordet "rad" som värde eller förslag. När öppettider får MK ska verifiedOpeningHours innehålla samma fullständiga, mest sannolika WME-tid och openingHoursNote ska beskriva osäkerheten.
- I checks ska förslaget vara tom sträng vid OK och OV. Vid SA eller AV ska förslaget innehålla det verkliga värdet, aldrig en hänvisning som "rad".
- Förslag ska vara tom sträng vid OK och OV. Vid MK ska du returnera ditt mest sannolika WME-värde när källan innehåller tillräckligt underlag för en kvalificerad bedömning; skriv osäkerheten i förklaringen. Förklaring och openingHoursNote ska vara mycket korta, helst högst 120 tecken. Upprepa inte samma uppgift i båda; lägg öppettidskommentaren i openingHoursNote. Förklaring ska vara tom när status, förslag och källa räcker. Summary ska vara tom om inget gäller hela granskningen.`;
}

// Manuell import av fritext (0.18.4): AI:n gör om användarens inklistrade text till WPI:s
// format för platsen. Ingen webbsökning; texten är enda underlaget.
const WPI_PASTED_TEXT_MAX=14000;
function pastedTextPrompt(r,text){
 const v=r.place||{};
 const payload={
  placeId:String(v.id),
  name:v.name??'',
  address:r.address,
  categories:r.audit?.categories||[],
  allowedCategories:r.allowedCategories??[],
  description:v.description??'',
  website:v.url??'',
  phone:v.phone??'',
  services:uniqueServiceLabels(v.services),
  openingHours:v.openingHours??[],
  allowedServices:wmeServices.map(([,label])=>label)
 };
 const pasted=String(text||'').trim().slice(0,WPI_PASTED_TEXT_MAX);
 return `Gör om den inklistrade texten nedan till WPI:s svarsformat för WME-platsen. Texten kommer från användaren och kan vara ett svar från en annan AI-tjänst, text från en webbsida eller egna anteckningar. Använd ENDAST den inklistrade texten. Sök inte på webben och lägg inte till egna uppgifter.

INKLISTRAD TEXT:
<<<
${pasted}
>>>

Jämför texten med WME-uppgifterna nedan. Returnera exakt en kontroll för Namn, Kategori, Gatunamn, Husnummer, Ort, Beskrivning, Webbplats, Telefon, Services, Öppettider och Verksamhetsstatus.
- OK: texten anger samma värde som WME.
- SA: WME-fältet är tomt och texten anger ett värde.
- AV: texten anger ett annat värde; ange exakt förslag.
- OV: texten nämner inte uppgiften.
- MK: texten är motstridig eller oklar; ange det mest sannolika värdet och förklara kort.
- Gäller texten uppenbart en annan verksamhet eller plats: använd MK på Namn och förklara kort.
- Kategori får endast föreslås från allowedCategories, och bara när texten tydligt anger verksamhetstypen.
- Beskrivning: föreslå en neutral svensk mening, helst 60–140 och högst 180 tecken, endast när texten beskriver verksamheten. Ingen reklam, adress, telefon, URL eller öppettider.
- Webbplats skrivs utan https://www. Telefon skrivs +46-RIKTNUMMER-NUMMER utan svensk inledande nolla.
- Services får endast innehålla värden från allowedServices och bara de som texten tydligt anger. Ta inte med dubbletter eller Services som redan finns i WME.
- Öppettider: Mån, Tis, Ons, Tor, Fre, Lör, Sön. Gruppera bara sammanhängande dagar med identiska tider. Flera intervall samma dag separeras med komma. Stängda dagar utelämnas. Hela dygnet skrivs "Mån–sön: Hela dagen".
- Verksamhetsstatus: OK om texten inte säger något annat. Anger texten att verksamheten är stängd eller flyttad: MK med "Permanent stängd", "Tillfälligt stängd" eller "Flyttad" som förslag.
- Källor: lägg en HTTPS-länk i sources bara om texten själv anger den som källa för en uppgift. Annars är sources tom och alla käll-ID [].

WME-DATA:
${JSON.stringify(payload)}

Svara endast med giltig JSON på en enda rad i ett json-kodblock:
{"schemaVersion":"wpi-ai-0.7","placeId":${JSON.stringify(String(v.id))},"placeName":${JSON.stringify(String(v.name??''))},"summary":"","sources":[],"verifiedOpeningHours":["",[]],"categorySuggestion":["",[]],"descriptionSuggestion":["",[]],"openingHoursNote":["",[]],"checks":[]}
- checks: exakt [fält,statuskod,förslag,kort förklaring,[käll-ID]]. Behåll alla fem värden. Förslaget är tom sträng vid OK och OV och det verkliga värdet vid SA, AV och MK.
- verifiedOpeningHours, categorySuggestion, descriptionSuggestion och openingHoursNote är ["",[]] om texten inte anger en källänk för just den uppgiften.
- summary och förklaringar ska vara mycket korta eller tomma.`;
}

// En öppettid i WME. WME:s egen editor skriver 07:00, men platser som ändrats med andra
// verktyg kan ha 7:00. Båda är giltiga och betyder samma sak (0.18.5).
function wmeHourValid(value){
 const m=String(value??'').trim().match(/^(\d{1,2}):(\d{2})$/);
 return !!m&&Number(m[1])<=24&&Number(m[2])<=59;
}

function geminiDiscoveryPrompt(r,officialHint='',searchPlace={}){
 const v=r.place||{};
 const part=aiAddressLabel;
 const a=r.address||{};
 const street=part(searchPlace.street)||part(a.streetName)||part(a.street);
 const city=part(searchPlace.city)||part(a.cityName)||part(a.city);
 const rawWebsite=String(officialHint||v.url||'').trim();
 let website='';
 try{
  const url=new URL(/^https?:\/\//i.test(rawWebsite)?rawWebsite:'https://'+rawWebsite);
  if(rawWebsite&&/^https?:$/.test(url.protocol))website=url.href;
 }catch(_){}
 return `Kontrollera verksamheten **${part(v.name)}${city?', '+city:''}** med webbsökning. ${website?'Använd verksamhetens angivna webbplats '+website+' som stöd och öppna kontakt-/butikssidan för adress, telefon och öppettider.':''} ${street?'Registrerad gata i WME, endast som stöd vid flera träffar: '+street+'.':''}${googlePlaceHint(r)?'\n'+googlePlaceHint(r):''}
${identitySearchRules}
Redovisa kort i en tydlig tabell: officiellt namn, verksamhetstyp, aktuell fullständig besöksadress, kort neutral beskrivning, webbplats, telefon, ordinarie öppettider och verksamhetsstatus (aktiv, tillfälligt stängd, permanent stängd, flyttad eller osäker). Kontrollera särskilt eventuell nedläggning för rätt verksamhet. Skilj en framtida stängning från en redan genomförd. Ange källa och datum för stängning. Ange de exakta HTTPS-källorna där uppgifterna står. Gissa inte.`;
}

function manualAiPrompt(r,officialHint='',chargingStationData=null){
 return aiPrompt(r,officialHint,chargingStationData,false,{manualCopy:true});
}

// Reparera ENBART otillåtna escape-tecken inuti JSON-strängar (t.ex. www\. → www.).
// Tillåtna JSON-escapes, såsom \n, \/, \" och \\, lämnas oförändrade.
function repairInvalidEscapes(input){
 let output='', inString=false, repairs=0;
 for(let i=0;i<input.length;i++){
  const ch=input[i];
  if(ch==='\\'&&inString){
   const next=input[i+1];
   if(next!==undefined&&!['\"','\\','/','b','f','n','r','t','u'].includes(next)){
    repairs++;continue;
   }
   if(next==='u'&&!/^[0-9a-fA-F]{4}$/.test(input.slice(i+2,i+6))){
    repairs++;continue;
   }
   output+=ch;
   if(next!==undefined){output+=next;i++;}
   continue;
  }
  if(ch==='\"')inString=!inString;
  output+=ch;
 }
 return {text:output,repairs};
}

// A model may emit JavaScript-style punctuation even when asked for JSON.
// Only repair separators and known top-level keys outside quoted strings.
// 0.18.37: Gemini skriver ibland schemanamnet fel, oftast "wpi-ai-07" i stället för "wpi-ai-0.7"
// (20 dec 2026: tio laddstationssvar avvisades). Skrivvarianter av rätt schema rättas här, så att
// Gemini, ChatGPT och manuell import tolkar likadant. Andra scheman (t.ex. wpi-ai-source-1) rörs inte.
// Funktionsdeklaration (inte const): Gemini-delen av skriptet körs innan denna rad nås.
function normalizeWpiSchemaVersion(version){
 const match=String(version??'').match(/^\s*wpi[-_ ]?ai[-_ ]?v?0[.,]?([567])(?:\.0)?\s*$/i);
 return match?'wpi-ai-0.'+match[1]:version;
}
function parseWpiJson(input){
 const parsed=parseWpiJsonRaw(input);
 const value=parsed?.value;
 if(value&&typeof value==='object'&&!Array.isArray(value)&&value.schemaVersion!==undefined){
  const fixed=normalizeWpiSchemaVersion(value.schemaVersion);
  if(fixed!==value.schemaVersion){value.schemaVersion=fixed;parsed.schemaFixed=true;}
 }
 return parsed;
}
function parseWpiJsonRaw(input){
 const cleaned=repairInvalidEscapes(input);
 try{return {value:JSON.parse(cleaned.text),repaired:cleaned.repairs>0};}
 catch(originalError){
  const keys=new Set(['schemaVersion','placeId','placeName','summary','sources','verifiedOpeningHours',
   'categorySuggestion','descriptionSuggestion','openingHoursNote','checks']);
  let depth=0,lastKey='',strayOpen=0;
  const inserted=[];
  // Avsnitten kommer alltid i den här ordningen i frågans JSON-mall.
  const sectionOrder=['verifiedOpeningHours','categorySuggestion','descriptionSuggestion','openingHoursNote'];
  const keyPresent=key=>new RegExp('"'+key+'"\\s*:').test(cleaned.text);
  // Gemini har skrivit ["Ort","OK","",",[0]] – ett ensamt citattecken i stället för den tomma
  // förklaringen "". Lagas bara direkt före en lista med käll-ID som avslutar raden.
  const quoted=cleaned.text.replace(/(,\s*""\s*,\s*)"(\s*,\s*\[[\d\s,]*\]\s*\])/g,'$1""$2');
  const repaired=quoted.replace(/"(?:[^"\\]|\\[\s\S])*"|[{}\[\],]|[a-zA-Z][a-zA-Z0-9]*(?=\s*:)/g,
   (token,offset,text)=>{
    if(depth===1&&/^\s*:/.test(text.slice(offset+token.length))){
     const key=token.startsWith('"')?token.slice(1,-1):token;
     if(keys.has(key))lastKey=key;
    }
    // Gemini har skrivit ,["fältnamn": … i stället för ,"fältnamn": …
    if(token==='['&&depth===1&&/[{,]\s*$/.test(text.slice(0,offset))){
     const next=text.slice(offset+1).match(/^\s*"([A-Za-z]+)"\s*:/);
     if(next&&keys.has(next[1])){strayOpen++;return '';}
     // Gemini har utelämnat fältnamnet och skrivit bara värdet, t.ex. ,["Livsmedel",[]]
     // direkt efter öppettiderna. Ett fristående värde i ett objekt är aldrig giltigt, och
     // ordningen är fast, så nästa avsnitt sätts in om det inte redan finns i svaret.
     const index=sectionOrder.indexOf(lastKey);
     const expected=index>=0?sectionOrder[index+1]:undefined;
     if(expected&&/,\s*$/.test(text.slice(0,offset))&&!keyPresent(expected)){
      lastKey=expected;
      inserted.push(expected);
      depth++;
      return JSON.stringify(expected)+':[';
     }
    }
    // … och ibland stängt den med en extra ] efter värdet: ,["fältnamn":["",[0]]],
    // Direkt i svarsobjektet kan ] aldrig vara giltig, så den tas bort mot den borttagna [.
    if(token===']'&&depth===1&&strayOpen>0){strayOpen--;return '';}
    if(token==='{'||token==='[')depth++;
    if(token==='}'||token===']')depth--;
    if(token===','&&/^\s*[}\]]/.test(text.slice(offset+1))&&
       !/[\[{,]\s*$/.test(text.slice(0,offset)))return '';
    if(depth===1&&keys.has(token)&&/[{,]\s*$/.test(text.slice(0,offset)))return JSON.stringify(token);
    return token;
   });
  if(repaired===cleaned.text)throw originalError;
  try{return {value:JSON.parse(repaired),repaired:true,inserted};}
  catch(_){throw originalError;}
 }
}

function decodeHtmlEntitiesForAi(input){
 let s=String(input??'');
 if(!/[&][#a-zA-Z0-9]+;/.test(s))return s;
 try{
  const ta=document.createElement('textarea');
  ta.innerHTML=s;
  return ta.value;
 }catch(_){
  return s
   .replace(/&#x20;/gi,' ')
   .replace(/&#32;/g,' ')
   .replace(/&quot;/gi,'"')
   .replace(/&amp;/gi,'&')
   .replace(/&lt;/gi,'<')
   .replace(/&gt;/gi,'>');
 }
}
function normalizeAiPaste(input,decodeEntities=true){
 let s=(decodeEntities?decodeHtmlEntitiesForAi(input):String(input??''))
  .replace(/\r\n?/g,'\n')
  .trim();
 s=s.replace(/\\[ \t]*\n/g,'\n');
 s=s.replace(/^\s*```(?:json)?\s*/i,'').replace(/\s*```\s*$/,'').trim();
 const first=s.indexOf('{'), last=s.lastIndexOf('}');
 if(first>=0&&last>first)s=s.slice(first,last+1);
 return s;
}
function parseAi(raw,expectedId,wmeValues){
 let data;
 const plain=normalizeAiPaste(raw,false);
 try{data=parseWpiJson(plain).value;}
 catch(error){
  const decoded=normalizeAiPaste(raw);
  if(decoded===plain)throw Error('Ogiltig JSON: '+error.message);
  try{data=parseWpiJson(decoded).value;}
  catch(secondError){throw Error('Ogiltig JSON: '+secondError.message);}
 }
 data=expandCompactWpiAnswer(data,wmeValues);
 if(!data||typeof data!=='object'||Array.isArray(data)||data.schemaVersion!=='wpi-ai-0.5')throw Error('Fel schemaVersion – använd prompten från denna version.');
 if(String(data.placeId)!==String(expectedId))throw Error('AI-svaret avser ett annat plats-ID.');
 if(!Array.isArray(data.checks)||data.checks.length>50)throw Error('checks saknas eller är för stor.');
 const checks=data.checks.map((c,i)=>{
  if(!c||typeof c!=='object'||typeof c.field!=='string'||!acceptedStatuses.includes(c.status))throw Error('Ogiltig kontrollpost '+(i+1));
  const sources=arr(c.sources).slice(0,8).map(src=>({title:String(src?.title??'').slice(0,160),url:String(src?.url??'')})).filter(src=>safeUrl(src.url));
  return {field:c.field.slice(0,100),status:c.status,wmeValue:String(c.wmeValue??'').slice(0,1000),suggestedValue:String(c.suggestedValue??'').slice(0,1000),explanation:String(c.explanation??'').slice(0,2000),sources};
 });
 const vh=data.verifiedOpeningHours;
 const verifiedHoursSources=arr(vh?.sources).slice(0,5).map(src=>({title:String(src?.title??'').slice(0,160),url:String(src?.url??'')})).filter(src=>safeUrl(src.url));
 const verifiedHoursValue=typeof vh?.value==='string'?vh.value.trim().slice(0,2000):'';
 const verifiedOpeningHours=(verifiedHoursValue&&verifiedHoursSources.length)?{value:verifiedHoursValue,sources:verifiedHoursSources}:null;
 const cs=data.categorySuggestion;
 const categorySources=arr(cs?.sources).slice(0,5).map(src=>({title:String(src?.title??'').slice(0,160),url:String(src?.url??'')})).filter(src=>safeUrl(src.url));
 const categoryText=typeof cs?.text==='string'?cs.text.replace(/\s+/g,' ').trim().slice(0,160):'';
 const categorySuggestion=(categoryText&&categorySources.length)?{text:categoryText,sources:categorySources}:null;
 const ds=data.descriptionSuggestion;
 const descriptionSources=arr(ds?.sources).slice(0,5).map(src=>({title:String(src?.title??'').slice(0,160),url:String(src?.url??'')})).filter(src=>safeUrl(src.url));
 const descriptionText=typeof ds?.text==='string'?ds.text.replace(/\s+/g,' ').trim().slice(0,180):'';
 const descriptionSuggestion=(descriptionText&&descriptionSources.length)?{text:descriptionText,sources:descriptionSources}:null;
 const ohn=data.openingHoursNote;
 const openingHoursNoteSources=arr(ohn?.sources).slice(0,5).map(src=>({title:String(src?.title??'').slice(0,160),url:String(src?.url??'')})).filter(src=>safeUrl(src.url));
 const openingHoursNoteText=typeof ohn?.text==='string'?ohn.text.replace(/\s+/g,' ').trim().slice(0,220):'';
 const openingHoursNote=(openingHoursNoteText&&openingHoursNoteSources.length)?{text:openingHoursNoteText,sources:openingHoursNoteSources}:null;
 const normalizedChecks=[...checks];
 return {schemaVersion:data.schemaVersion,placeId:String(data.placeId),placeName:String(data.placeName??''),summary:String(data.summary??'').slice(0,1000),verifiedOpeningHours,categorySuggestion,descriptionSuggestion,openingHoursNote,checks:normalizedChecks,importedAt:new Date().toISOString()};
}

const reportText=r=>[`WME PLACE INSPECTOR SE v${VERSION}`,`Tid: ${r.exportedAt}`,`ID: ${r.place?.id}`,`Namn: ${r.place?.name}`,`Profil: ${r.audit.profile.label}`,`Kategorier: ${r.audit.categories.join(', ')}`,`WME adress: ${json(r.address)}`,`WME telefon: ${r.place?.phone||''}`,`WME webbplats: ${r.place?.url||''}`,`WME öppettider: ${json(r.place?.openingHours)}`,'','LOKAL KONTROLL',...r.audit.findings.map(f=>`[${f.level}] ${f.field}: ${f.detail}`),'','VERIFIERADE ÖPPETTIDER',r.ai?.verifiedOpeningHours?.value||'Inga separat verifierade öppettider.','','KATEGORIFÖRSLAG',r.ai?.categorySuggestion?.text||'Inget källbelagt förslag.','','BESKRIVNINGSFÖRSLAG',r.ai?.descriptionSuggestion?.text||'Inget källbelagt förslag.','', 'AI-KONTROLL',...(r.ai?[r.ai.summary,...r.ai.checks.map(f=>`[${f.status}] ${f.field} | WME: ${f.wmeValue} | Förslag: ${f.suggestedValue} | ${f.explanation} | Källor: ${f.sources.map(x=>x.url).join(', ')}`)]:['Ej importerad.']),'','Varken förslag eller avvikelser är automatiskt fastställda kartfel. Inga ändringar görs i WME.'].join('\n');
function install(sdk){console.log('[WPI] Start v'+VERSION);refreshServiceProfiles().then(changed=>{if(changed&&typeof wpiProfilesChanged==='function')wpiProfilesChanged();});let look=new Map(),categoryMeta=new Map();try{for(const c of arr(sdk.DataModel.Venues.getAllVenueCategories())){const id=c.id??c.categoryId??c.value;if(id!==undefined){const sid=String(id);look.set(sid,String(c.localizedName??c.name??id));categoryMeta.set(sid,{id:sid,name:String(c.name??id),localizedName:String(c.localizedName??c.name??id),raw:c});}}}catch(e){console.warn('[WPI] Kategorier',e);}
 document.getElementById('wpi-se-panel')?.remove();const panel=document.createElement('aside');panel.id='wpi-se-panel';panel.style.cssText='display:none;position:fixed;right:12px;bottom:12px;width:430px;max-width:calc(100vw - 24px);max-height:76vh;overflow:auto;z-index:10000;background:#fff;color:#242b30;border:1px solid #83939a;border-radius:9px;box-shadow:0 5px 18px #0004;font:12px/1.4 Arial,sans-serif;padding:10px;';
 panel.innerHTML=`<div id="wpi-panel-header" style="display:flex;justify-content:space-between;align-items:center;gap:6px;cursor:move;touch-action:none;user-select:none">
  <b title="Dra för att flytta WPI">WME Place Inspector <small>v${VERSION} · BETA</small></b>
  <div style="display:flex;align-items:center;gap:4px">
   <button id="wpi-chatgpt-top" type="button" title="Granska med ChatGPT" aria-label="Granska med ChatGPT" style="width:28px;height:28px;padding:0;font-size:11px;font-weight:700;line-height:1">GPT</button>
   <button id="wpi-gemini-top" type="button" title="Granska med Gemini" aria-label="Granska med Gemini" style="width:28px;height:28px;padding:0;font-size:14px;line-height:1">✦</button>
   <button id="wpi-refresh" type="button" title="Uppdatera WPI-data" aria-label="Uppdatera WPI-data" style="width:28px;height:28px;padding:0;font-size:17px;line-height:1">↻</button>
   <button id="wpi-map-status" type="button" title="Status på kartan" aria-label="Status på kartan" style="width:28px;height:28px;padding:0;font-size:15px;line-height:1">▦</button>
   <button id="wpi-toggle" type="button" title="Minimera WPI" aria-label="Minimera WPI" style="width:28px;height:28px;padding:0">−</button>
  </div>
 </div>
 <div id="wpi-body">
  <div id="wpi-place-switch" hidden style="margin-top:7px">
   <label for="wpi-review-place">Granskade platser</label>
   <select id="wpi-review-place" style="max-width:76%;margin-left:4px;height:25px;box-sizing:border-box;padding:0 4px;font-size:11px"></select>
  </div>
  <div id="wpi-content" style="margin:8px 0">Markera en plats.</div>



  <details id="wpi-api-review-menu" style="margin-top:7px">
   <summary style="cursor:pointer"><b>Granska med AI</b></summary>
   <div style="padding-top:5px">
    <details style="margin-top:2px">
     <summary style="cursor:pointer">Officiell butikssida (valfritt)</summary>
     <input id="wpi-source-hint" placeholder="Klistra in exakt butiks-URL" style="width:100%;box-sizing:border-box;margin:5px 0;font-size:11px">
     <textarea id="wpi-source-text" rows="3" aria-label="Text från källsidan för Gemini" placeholder="Om hämtningen misslyckas: klistra in adress, telefon och öppettider från sidan här" style="width:100%;box-sizing:border-box;font-size:11px"></textarea>
    </details>

    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:7px">
     <button id="wpi-ai-review" disabled style="font-weight:700;background:#e8f2ff;border:1px solid #6f9ed6">Granska med AI</button>
    </div>

    <div id="wpi-ai-server-line" style="margin-top:7px;font-size:11px;color:#53616a">AI-server: <span id="wpi-ai-server-state">○ ej kontrollerad</span></div>
    <div id="wpi-ai-status" style="margin-top:3px;font-size:11px;color:#5f6b73"></div>
    <div id="wpi-ai-usage" style="margin-top:2px;font-size:10px;color:#6f7b82"></div>

    <details id="wpi-ai-server-settings" style="margin-top:5px">
     <summary style="cursor:pointer;font-size:11px">⚙ AI-serverinställningar</summary>
     <input id="wpi-gateway-url" placeholder="https://...workers.dev" style="width:100%;box-sizing:border-box;margin:5px 0 2px;font-size:11px">
     <input id="wpi-gateway-token" type="password" placeholder="Test-token (valfritt)" style="width:100%;box-sizing:border-box;margin:2px 0 5px;font-size:11px">
     <small style="color:#64717a">Sparas bara lokalt i den här webbläsaren.</small>
    </details>
   </div>
  </details>

  <div id="wpi-ai-result-actions" style="display:none;margin-top:9px;padding:7px;border:1px solid #d7dee2;border-radius:5px;background:#fafbfc">
   <div id="wpi-ai-result-summary" style="font-size:11px;font-weight:700;margin-bottom:5px">AI-resultat klart</div>
  </div>

  <details id="wpi-manual-import" style="margin-top:7px">
   <summary style="cursor:pointer"><b>Manuell import</b></summary>
   <div style="margin-top:5px;font-size:10px;color:#5f6b73">Klistra in text om platsen, till exempel svaret från en annan AI-tjänst, text från en webbsida eller egna anteckningar. Gemini tolkar texten utan webbsökning, och förslagen visas i kolumnen Manuell. Svar i WPI-format importeras direkt.</div>
   <textarea id="wpi-ai-input" spellcheck="false" placeholder="Klistra in text om platsen…" style="width:100%;box-sizing:border-box;min-height:64px;font:11px Arial,sans-serif;margin-top:5px"></textarea>
   <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;margin-top:5px">
    <button id="wpi-import" disabled>Importera</button>
    <button id="wpi-clear" type="button" title="Tömmer textrutan och kolumnen Manuell">Rensa</button>
    <button id="wpi-prompt" type="button" disabled style="margin-left:auto;font-size:10px" title="Kopierar WPI:s fråga om platsen, så att du kan ställa den i en annan AI-tjänst. Svaret i WPI-format importeras direkt.">Kopiera WPI-frågan</button>
   </div>
  </details>

  <details id="wpi-advanced" style="margin-top:9px">
   <summary style="cursor:pointer"><b>Avancerat och felsökning</b></summary>
   <details id="wpi-long-move" style="margin-top:7px">
    <summary style="cursor:pointer"><b>Flytta plats</b></summary>
    <div style="margin-top:5px;font-size:10px;color:#5f6b73">Skapar en osparad kopia på den nya platsen. Den gamla platsen ändras inte, om du inte bockar för Radera den gamla platsen.</div>
    <div style="display:flex;gap:10px;margin-top:5px;font-size:11px">
     <label><input type="radio" name="wpi-move-mode" value="coordinates" checked> Koordinater</label>
     <label><input type="radio" name="wpi-move-mode" value="address"> Adress</label>
    </div>
    <div id="wpi-move-coordinate-fields" style="margin-top:5px">
     <input id="wpi-move-coordinates" inputmode="decimal" placeholder="59.337173, 18.01316" style="width:100%;box-sizing:border-box;font-size:11px">
     <div style="margin-top:3px;font-size:10px;color:#64717a">Klistra in latitud och longitud på samma rad. Adressen fylls sedan i manuellt i WME.</div>
    </div>
    <div id="wpi-move-address-fields" hidden style="margin-top:5px">
     <div style="font-size:10px;color:#64717a;margin-bottom:4px">Skriv adressen och välj rätt sökträff.</div>
     <div style="display:grid;grid-template-columns:2fr 1fr;gap:4px">
      <input id="wpi-move-street" placeholder="Nytt gatunamn" style="min-width:0;width:100%;box-sizing:border-box;font-size:11px">
      <input id="wpi-move-house" placeholder="Nr" style="min-width:0;width:100%;box-sizing:border-box;font-size:11px">
     </div>
     <input id="wpi-move-city" placeholder="Ny ort" style="width:100%;box-sizing:border-box;margin-top:4px;font-size:11px">
     <button id="wpi-search-move-address" type="button" style="margin-top:5px">Sök adress</button>
     <select id="wpi-move-address-result" hidden style="width:100%;box-sizing:border-box;margin-top:4px;font-size:11px"></select>
     <div style="margin-top:3px;font-size:9px;color:#6b747b">Adressökning © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap-medverkande</a></div>
    </div>
    <label style="display:flex;gap:5px;align-items:flex-start;margin-top:6px;font-size:11px;cursor:pointer" title="Den gamla platsen raderas i WME när flyttkopian är skapad. Inget sparas förrän du sparar i WME, och du kan ångra med WME:s ångra-knapp."><input id="wpi-move-delete-old" type="checkbox" style="margin:1px 0 0"> Radera den gamla platsen</label>
    <button id="wpi-create-moved-copy" type="button" disabled style="margin-top:5px">Skapa flyttkopia</button>
    <div id="wpi-long-move-status" style="margin-top:4px;font-size:10px;color:#64717a"></div>
   </details>
   <div style="font-size:10px;font-weight:700;color:#66717a;margin-top:7px">Servicesprofiler</div>
   <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:3px;font-size:10px;color:#5f6b73"><span id="wpi-profiles-status"></span><button id="wpi-profiles-refresh" type="button" style="font-size:10px" title="Hämta profilerna från GitHub nu i stället för att vänta på dygnets uppdatering">Hämta nu</button></div>
   <div style="font-size:10px;font-weight:700;color:#66717a;margin-top:7px">Export</div>
   <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:3px">
    <button id="wpi-copy" disabled>Kopiera rapport</button>
    <button id="wpi-copy-ai-json" disabled>Kopiera AI-JSON</button>
    <button id="wpi-json" disabled>Kopiera WME-JSON</button>
   </div>
   <details style="margin-top:7px">
    <summary style="cursor:pointer">Diagnostik</summary>
    <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:3px">
    <button id="wpi-address-debug" disabled>Kopiera adressdiagnostik</button>
    <button id="wpi-gpt-log" type="button" title="Kopiera tidsatt diagnostik från WME och WPI:s ChatGPT- och Gemini-flikar">Kopiera AI-logg</button>
    <button id="wpi-chatgpt-end-session" type="button">Avsluta GPT-sessioner</button>
    <button id="wpi-prompt-comparison" type="button" title="Kopiera korta textutdrag från upp till åtta jobb där frågetexten avvek">Kopiera frågejämförelse</button>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:5px;font-size:11px">
     <label title="Standard: faktatabell och JSON i samma svar. Två frågor: faktasökning och följdfråga. 0.17.9-flöde: tidigare frågor och 35-sekundersgräns, för jämförelse.">Gemini-flöde
      <select id="wpi-gemini-flow" style="font-size:11px;margin-left:3px">
       <option value="one">En fråga (standard)</option>
       <option value="two">Två frågor (jämförelse)</option>
       <option value="two-0179">0.17.9-flöde (jämförelse)</option>
      </select>
     </label>
     <label title="När GPT-flikar får öppnas medan Gemini arbetar. Standard: när alla Gemini-frågor är mottagna. Plats för plats: GPT startar när den egna platsens Gemini-fråga är mottagen, och nästa Gemini-flik öppnas när den ChatGPT-fliken har skickat sin fråga. Efter Geminis svar: när Geminis svar är klara (långsammare, reserv).">GPT-start
      <select id="wpi-gpt-start" style="font-size:11px;margin-left:3px">
       <option value="after-question">efter Geminis fråga (standard)</option>
       <option value="per-place">plats för plats</option>
       <option value="after-answer">efter Geminis svar</option>
      </select>
     </label>
     <label title="Testar mottagningskontrollen: nästa Gemini-flik låter bli att klicka på Skicka det angivna antalet gånger.">Felinjektion
      <select id="wpi-gemini-fault" style="font-size:11px;margin-left:3px">
       <option value="0">av</option>
       <option value="1">missa 1 klick</option>
       <option value="2">missa 2 klick</option>
      </select>
     </label>
    </div>
    <details id="wpi-gemini-testdata" style="margin-top:6px">
     <summary style="cursor:pointer">Gemini testdata</summary>
     <div id="wpi-gemini-testdata-status" style="margin:4px 0;color:#64717a">Ingen testdata registrerad.</div>
     <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:4px">
      <button id="wpi-copy-gemini-testdata" type="button" disabled>Kopiera testdata</button>
     </div>
     <textarea id="wpi-gemini-testdata-text" readonly spellcheck="false" style="width:100%;box-sizing:border-box;min-height:130px;font:10px monospace"></textarea>
    </details>
   </details>
  </details>

  <small style="display:block;color:#52616b;margin-top:7px">
   <span id="wpi-status" role="status">✎ ändrar endast lokalt i WME · du sparar själv.</span>
   <span id="wpi-review-time" style="white-space:nowrap;font-weight:600;font-variant-numeric:tabular-nums"></span>
   <span id="wpi-gpt-reviews" style="display:block;font-variant-numeric:tabular-nums"></span>
  </small>
 </div>`;document.body.append(panel);
 // Håll de vanliga arbetsmomenten synliga och samla hjälpfunktionerna nedanför.
 const advancedSection=panel.querySelector('#wpi-advanced');
 const moveSection=panel.querySelector('#wpi-long-move');
 panel.querySelector('#wpi-content').after(moveSection);
 // Manuell import ligger direkt efter Flytta plats, på samma nivå (0.18.7).
 moveSection.after(panel.querySelector('#wpi-manual-import'));
 const saveHint=document.createElement('div');
 saveHint.textContent='Ändringarna läggs in i WME – spara sedan i WME.';
 saveHint.style.cssText='margin:5px 0;font-size:10px;color:#52616b';
 moveSection.before(saveHint);
 const layoutStyle=document.createElement('style');
 layoutStyle.textContent=`
  #wpi-se-panel details > summary{
   display:block;list-style:none !important;cursor:pointer;
   padding:3px 0;box-sizing:border-box;
  }
  #wpi-se-panel details > summary::-webkit-details-marker{display:none;}
  #wpi-se-panel details > summary::marker{content:'';}
  #wpi-se-panel details > summary::before{
   content:'▸';display:inline-block;width:14px;color:#52616b;
  }
  #wpi-se-panel details[open] > summary::before{content:'▾';}
  #wpi-se-panel details > summary:hover{background:#edf3f7;}
  #wpi-se-panel details > summary:focus-visible{outline:2px solid #6f9ed6;outline-offset:2px;}
  #wpi-se-panel .wpi-ai-column{
   box-sizing:border-box;min-width:0;max-width:100%;overflow:hidden;
   padding:4px 5px !important;overflow-wrap:anywhere;
  }
  #wpi-se-panel .wpi-ai-column summary{max-width:100%;flex-wrap:wrap;}
  #wpi-se-panel .wpi-ai-closed-cell{background:#fff1f2;}
  #wpi-se-panel .wpi-ai-closed-cell,
  #wpi-se-panel .wpi-ai-closed-cell *{color:#b91c1c !important;}
  #wpi-se-panel .wpi-ai-closed-header{background:#fff1f2;}
  #wpi-se-panel .wpi-ai-closed-header summary>span:first-child{color:#b91c1c;}
  #wpi-se-panel .wpi-desc-clamp{
   display:-webkit-box;
   -webkit-box-orient:vertical;
   -webkit-line-clamp:4;
   overflow:hidden;
   line-height:1.2;
   max-height:4.8em;
   white-space:pre-line;
   overflow-wrap:anywhere;
  }
  #wpi-se-panel .wpi-desc-clamp.wpi-expanded{
   display:block;
   max-height:none;
   -webkit-line-clamp:unset;
  }
  #wpi-se-panel .wpi-desc-toggle{
   border:0;background:transparent;padding:1px 0;margin:0;
   color:#52616b;font:10px Arial,sans-serif;text-decoration:underline;cursor:pointer;
  }
 `;
 document.head.appendChild(layoutStyle);
 const el=id=>panel.querySelector('#wpi-'+id),content=el('content'),status=el('status');let current=null,serial=0,hidden=false,writingToWme=false;
 let moveAddressQuery='',moveAddressMatches=[],lastMoveGeocodeAt=0;
 // Tillfällig chatt krävs alltid (0.17.31). Kryssrutan som kunde stänga av den togs bort:
 // ingen AI-fråga får skickas utan bekräftad tillfällig chatt.
 const temporaryChatsEnabled=()=>true;
 try{GM_deleteValue('wpi-temporary-chats-v1');}catch(_){}
 const aiStatus=t=>{const n=el('ai-status');if(n)n.textContent=t||'';};
 const aiUsage=t=>{const n=el('ai-usage');if(n)n.textContent=t||'';};
 const aiServerState=(state,text)=>{
  const n=el('ai-server-state');
  if(!n)return;
  if(state==='ok'){n.innerHTML=`<span style="color:#238636">● ${esc(text||'ansluten')}</span>`;}
  else if(state==='bad'){n.innerHTML=`<span style="color:#b42318">● ${esc(text||'fel')}</span>`;}
  else if(state==='busy'){n.innerHTML=`<span style="color:#b7791f">● ${esc(text||'kontrollerar…')}</span>`;}
  else n.innerHTML=`<span style="color:#66717a">○ ${esc(text||'ej kontrollerad')}</span>`;
 };
 try{
  el('gateway-url').value=localStorage.getItem('wpiAiGatewayUrl')||'';
  el('gateway-token').value=localStorage.getItem('wpiAiGatewayToken')||'';
 }catch(_){}
 el('gateway-url').addEventListener('change',()=>{try{localStorage.setItem('wpiAiGatewayUrl',el('gateway-url').value.trim());}catch(_){} aiStatus('');aiServerState('','ej kontrollerad');buttonState();});
 el('gateway-token').addEventListener('change',()=>{try{localStorage.setItem('wpiAiGatewayToken',el('gateway-token').value.trim());}catch(_){} aiServerState('','ej kontrollerad');buttonState();});

 const note=t=>wpiShowText(status,t);
 const reviewTime=el('review-time');
 let timedReview=null,reviewTicker=0;
 const reviewDuration=(startedAt,finishedAt=Date.now())=>{
  const elapsed=Math.max(0,Math.floor((finishedAt-startedAt)/1000));
  return Math.floor(elapsed/60)+':'+String(elapsed%60).padStart(2,'0');
 };
 const showReviewTime=()=>{
  reviewTime.textContent=` · ${timedReview.provider} ${reviewDuration(timedReview.startedAt,timedReview.finishedAt??undefined)}`;
 };
 const startReviewTimer=(provider,token,startedAt)=>{
  clearInterval(reviewTicker);
  timedReview={provider,token,startedAt,finishedAt:null};
  showReviewTime();
  reviewTicker=setInterval(showReviewTime,1000);
 };
 const stopReviewTimer=token=>{
  if(timedReview?.token!==token||timedReview.finishedAt!==null)return;
  timedReview.finishedAt=Date.now();
  clearInterval(reviewTicker);
  showReviewTime();
 };
 const gatewayConfigured=()=>!!String(el('gateway-url')?.value||'').trim();
 const buttonState=()=>{
  el('copy').disabled=el('json').disabled=el('address-debug').disabled=el('prompt').disabled=el('import').disabled=!current;
  el('create-moved-copy').disabled=!current||writingToWme;
  el('search-move-address').disabled=!current||writingToWme;
  el('ai-review').disabled=!current||!gatewayConfigured();
  const resultKeys=current?.aiResults?Object.keys(current.aiResults).filter(k=>current.aiResults[k]):[];
  const hasAi=!!current?.ai||resultKeys.length>0;
  el('copy-ai-json').disabled=!hasAi;
  content.querySelectorAll('[data-wpi-apply-source],[data-wpi-write],[data-wpi-edit],[data-wpi-edit-apply],[data-wpi-edit-cancel],[data-wpi-edit-field]').forEach(button=>{button.disabled=writingToWme;});
  el('review-place').disabled=writingToWme||switchingGptPlace;
  const box=el('ai-result-actions');
  if(box)box.style.display=hasAi?'block':'none';
  const summary=el('ai-result-summary');
  if(summary&&hasAi){
   const names=resultKeys.map(aiSourceLabel);
   const active=current?.ai;
   const actionable=(active?.checks||[]).filter(c=>isPendingReviewCheck(current,c)).length;
   summary.textContent=names.length
    ?`AI-resultat: ${names.join(' + ')}${active?` · aktivt: ${aiSourceLabel(current.activeAiSource||'active')} (${actionable} förslag)`:''}`
    :`AI-resultat klart · ${actionable} förslag`;
  }
 };
 const short=(v,n=110)=>{const t=String(v??'').trim();return t.length>n?t.slice(0,n-1)+'…':t;};
 const normalizeLateClosingHours=value=>String(value??'')
  .replace(/\b(sent|late)\b/gi,'23:59');

 const normalizeChargerSuggestion=value=>{
  const plugName=raw=>{
   let s=String(raw??'').trim()
    .replace(/\s+/g,' ')
    .replace(/^[-–—:·\s]+|[-–—:·\s]+$/g,'');
   const n=norm(s);
   if(n==='ccscombo'||n==='combo'||n==='combo2'||n==='ccs'||n==='ccs2'||n.includes('combinedchargingsystem'))return 'CCS2';
   if(n.includes('chademo'))return 'CHAdeMO';
   if(n.includes('type2')||n.includes('typ2')||n.includes('mennekes'))return 'Typ 2 - Mennekes';
   if(n.includes('type1')||n.includes('typ1')||n.includes('j1772'))return 'Typ 1 - J1772';
   return s;
  };

  const lines=String(value??'').replace(/\r/g,'').split(/\n|;/).map(s=>s.trim()).filter(Boolean);
  return lines.map(line=>{
   let m;

   // Ex: "CCS/Combo: 400 kW × 6 laddpunkter"
   m=line.match(/^(.+?)\s*:\s*(\d+(?:[.,]\d+)?)\s*kW\s*[×xX]\s*(\d+)(?:\s*(?:laddpunkter|laddare|chargers?|charging points?))?$/i);
   if(m)return `${Number(m[3])} × ${plugName(m[1])} · ${String(m[2]).replace(',','.')} kW`;

   // Ex: "6 × CCS2 · 400 kW"
   m=line.match(/^(\d+)\s*[×xX]\s*(.+?)\s*(?:·|[-–—])\s*(\d+(?:[.,]\d+)?)\s*kW$/i);
   if(m)return `${Number(m[1])} × ${plugName(m[2])} · ${String(m[3]).replace(',','.')} kW`;

   // Ex: "6 laddpunkter, CCS/Combo, 400 kW"
   m=line.match(/^(\d+)\s*(?:laddpunkter|laddare|chargers?|charging points?)\s*[,·-]\s*(.+?)\s*[,·-]\s*(\d+(?:[.,]\d+)?)\s*kW$/i);
   if(m)return `${Number(m[1])} × ${plugName(m[2])} · ${String(m[3]).replace(',','.')} kW`;

   return line
    .replace(/\bCCS\s*\/\s*Combo\b/gi,'CCS2')
    .replace(/\bCombo\s*2\b/gi,'CCS2');
  }).join('\n');
 };

 // Formatet ändrar endast presentation/kopierat förslag, aldrig originaldata eller käll-URL.
 const displaySuggestion=f=>{let value=String(f.suggestedValue??'').trim();const field=norm(f.field);
  if(field.includes('webbplats')||field==='web'||field.includes('website'))return value.replace(/^https?:\/\//i,'').replace(/^www\./i,'');
  if(field.includes('telefon')||field==='phone')return formatSwedishPhone(value);
  if(field==='chargers'||field==='laddare'||field.includes('charger')||field.includes('laddpunkt'))return normalizeChargerSuggestion(value);
  if(field.includes('oppettid')||field.includes('openinghour')){
   value=splitOpeningHourRows(normalizeLateClosingHours(value)).join('\n');
   if(!value.includes('\n'))value=value.replace(/\s+(?=(?:Måndag|Tisdag|Onsdag|Torsdag|Fredag|Lördag|Söndag|Mån|Tis|Ons|Tor|Fre|Lör|Sön)\s*:)/gi,'\n');
   const names=['Mån','Tis','Ons','Tor','Fre','Lör','Sön'];
   const dayIdx={mandag:0,mand:0,man:0,tisdag:1,tisd:1,tis:1,onsdag:2,onsd:2,ons:2,torsdag:3,tors:3,tor:3,fredag:4,fred:4,fre:4,lordag:5,lord:5,lor:5,sondag:6,sond:6,son:6};
   const rows=value.split('\n').map(s=>s.trim()).filter(Boolean).filter(line=>!/\b(stängt|stangd|stängd|closed)\b/i.test(line));
   value=rows.join('\n');
   const parsed=rows.map(line=>{
    const match=line.match(/^([^:]+):\s*(.+)$/);
    if(!match)return null;
    const key=norm(match[1]),idx=dayIdx[key];
    return idx===undefined?null:{idx,time:match[2].trim()};
   });
   // Gruppera öppna dagar med samma tider endast när de är sammanhängande.
   if(parsed.length&&parsed.every(Boolean)&&new Set(parsed.map(x=>x.idx)).size===parsed.length){
    parsed.sort((a,b)=>a.idx-b.idx);
    let groups=[],start=0;
    for(let i=1;i<=parsed.length;i++){
     const consecutive=i<parsed.length&&parsed[i].idx===parsed[i-1].idx+1;
     const sameTime=i<parsed.length&&parsed[i].time===parsed[start].time;
     if(i===parsed.length||!consecutive||!sameTime){
      const from=names[parsed[start].idx],to=names[parsed[i-1].idx];
      groups.push((i-start>1?from+'–'+to:from)+': '+parsed[start].time);
      start=i;
     }
    }
    return groups.join('\n');
   }
   return value;
  }
  return value;
 };
 function issue(f,i){const suggested=f.suggestedValue&&f.sources.length;return `<div style="border-top:1px solid #eee;padding:7px 0"><div><b>${esc(f.field)} · ${esc(f.status==='AVVIKER'?'Avviker':'Saknas')}</b></div>${suggested?`<div style="margin:3px 0;white-space:pre-line">→ <b>${esc(displaySuggestion(f))}</b> <button type="button" data-wpi-suggest="${i}">Kopiera</button></div>`:''}${f.explanation?`<small>${esc(short(f.explanation))}</small>`:''}${f.sources.length?`<details><summary style="cursor:pointer;font-size:11px">Källa (${f.sources.length})</summary>${f.sources.map(src=>`<div><a href="${esc(src.url)}" target="_blank" rel="noopener noreferrer">${esc(short(src.title||src.url,60))}</a></div>`).join('')}</details>`:'<small style="display:block;color:#b42318">Ingen kontrollerbar källa – verifiera manuellt</small>'}</div>`;}
 function compactFinding(f){return `<div style="padding:1px 0;line-height:1.2"><b>${esc(f.field)}:</b> ${esc(f.level==='SAKNAS'?'saknas':short(f.detail,85))}</div>`;}
 function localData(v){
  const providers=arr(v.externalProviderIds), services=uniqueServiceLabels(v.services);
  const providerText=providers.length===0?'saknas':providers.length===1?'1':providers.length+' (fler än en)';
  return `<div style="border-top:1px solid #eee;margin-top:5px;padding-top:4px;line-height:1.2;font-size:12px">
   <div style="padding:1px 0"><b>Service providers:</b> ${esc(providerText)}</div>
   <div style="padding:1px 0"><b>Services:</b> ${esc(services.length?services.join(', '):'tomt')}</div>
  </div>`;
 }


 function aiCheckForKey(key){
  if(!current?.ai?.checks)return null;
  return current.ai.checks.find(c=>fieldKey(c.field)===key)||null;
 }

 function noProposalLabelForCheck(key){
  const c=aiCheckForKey(key);
  if(!c)return '—';
  if(c.status==='KAN INTE VERIFIERAS'||c.status==='MANUELL KONTROLL'){
   return '<span style="color:#8b6516">ej verifierat</span>';
  }
  if(c.status==='ÖVERENSSTÄMMER'){
   return '<span style="color:#25823b">✓ OK</span>';
  }
  return '—';
 }

 function fieldKey(name){
  const k=norm(name);
  if(k.includes('gatunamn')||k==='gata'||k.includes('street'))return 'street';
  if(k.includes('husnummer')||k.includes('housenumber'))return 'houseNumber';
  if(k.includes('namn')||k==='name')return 'name';
  if(k.includes('kategori')||k.includes('category'))return 'category';
  if(k==='ort'||k.includes('stad')||k.includes('city'))return 'city';
  if(k.includes('telefon')||k==='phone')return 'phone';
  if(k.includes('webbplats')||k==='web'||k.includes('website'))return 'website';
  if(k.includes('oppettid')||k.includes('openinghour'))return 'hours';
  if(k.includes('beskriv')||k.includes('description'))return 'description';
  if(k.includes('serviceprovider'))return 'providers';
  if(k==='services'||k.includes('tjanster'))return 'services';
  if(k==='network'||k==='nat'||k==='natverk'||k==='operator')return 'network';
  if(k==='cost'||k==='kostnad'||k==='pris')return 'cost';
  if(k==='paymentmethods'||k==='betalsatt'||k==='betalningssatt')return 'paymentMethods';
  if(k==='locationinvenue'||k==='platsilokalen'||k==='placering')return 'locationInVenue';
  if(k==='accesstype'||k==='atkomsttyp')return 'accessType';
  if(k==='chargers'||k==='laddare'||k==='laddstolpar'||k==='chargingpoints'||k==='laddpunkter')return 'chargers';
  return '';
 }
 // 0.18.35: flyttad hit från toppnivån. Den använder hjälpfunktioner i denna del av skriptet och
 // föll därför med ReferenceError när knappen för adressdiagnos användes.
 function addressDiagnostics(r){
  const a=r?.address||{}, v=r?.place||{};
  const visible=[];
  const labels=['city','ort','stad','locality','kommun','street','gata','gatunamn','house number','housenumber','husnummer'];
  for(const el of [...document.querySelectorAll('input,select,textarea,[role="combobox"],[role="textbox"],label')]){
   if(!visibleElement(el))continue;
   const meta=[
    el.tagName,
    el.getAttribute('aria-label')||'',
    el.getAttribute('placeholder')||'',
    el.getAttribute('name')||'',
    el.id||'',
    el.matches('input,select,textarea')?(el.value||''):(el.textContent||'')
   ].join(' | ').replace(/\s+/g,' ').trim();
   const n=norm(meta);
   if(labels.some(x=>n.includes(norm(x))))visible.push(meta.slice(0,350));
   if(visible.length>=40)break;
  }
  return JSON.stringify({
   version:VERSION,
   placeId:String(v.id||''),
   placeName:String(v.name||''),
   venueAddress:a,
   extracted:{
    cityBySdk:objectName(a.city),
    streetBySdk:objectName(a.street),
    houseNumberBySdk:a.houseNumber??null,
    cityBySelect:wmeCityFromDom(),
    cityByUi:editorField(['city','ort','stad','locality','kommun']),
    streetByUi:editorField(['street','street name','gata','gatunamn']),
    houseNumberByUi:editorField(['house number','housenumber','husnummer'])
   },
   visibleAddressCandidates:visible
  },null,2);
 }
 function objectName(x){
  if(typeof x==='string'||typeof x==='number') return String(x);
  if(x&&typeof x==='object') return x.name??x.label??x.value??x.displayName??'';
  return '';
 }
 function firstName(...values){
  for(const x of values){const s=objectName(x);if(has(s))return s;}
  return '';
 }
 function visibleElement(el){
  if(!el||el.closest('#wpi-se-panel'))return false;
  const st=getComputedStyle(el);
  return st.display!=='none'&&st.visibility!=='hidden'&&el.getClientRects().length>0;
 }
 function cleanUiValue(s){
  return String(s??'').replace(/\s+/g,' ').trim();
 }
 function editorField(labels){
  const wanted=labels.map(x=>norm(x));
  const matchesLabel=t=>{
   const n=norm(cleanUiValue(t));
   return !!n&&wanted.some(w=>n===w||n.startsWith(w+' ')||n.endsWith(' '+w));
  };
  const valueFrom=root=>{
   if(!root||root.closest?.('#wpi-se-panel'))return '';
   const selectors=[
    'input:not([type="hidden"])','select','textarea',
    '[role="combobox"]','[role="textbox"]','[contenteditable="true"]',
    '.form-control','.select2-selection__rendered',
    '[class*="value"]','[class*="selected"]'
   ];
   for(const q of selectors){
    for(const el of root.querySelectorAll?.(q)||[]){
     if(!visibleElement(el))continue;
     let v='';
     if(el.matches('input,select,textarea')) v=el.value;
     else v=el.getAttribute('data-value')||el.getAttribute('title')||el.textContent;
     v=cleanUiValue(v);
     if(v&&!matchesLabel(v)&&v!=='—'&&v!=='-')return v;
    }
   }
   return '';
  };

  // 1) Standard controls with aria-label/name/id/placeholder or associated label.
  const controls=[...document.querySelectorAll('input,select,textarea,[role="combobox"],[role="textbox"],[contenteditable="true"]')].filter(visibleElement);
  for(const el of controls){
   let parts=[
    el.getAttribute('aria-label')||'',
    el.getAttribute('placeholder')||'',
    el.getAttribute('name')||'',
    el.id||''
   ];
   if(el.id){
    try{const lab=document.querySelector(`label[for="${CSS.escape(el.id)}"]`);if(lab)parts.push(lab.textContent||'');}catch(_){}
   }
   let p=el.parentElement;
   for(let i=0;p&&i<3;i++,p=p.parentElement){
    parts.push((p.querySelector(':scope > label')?.textContent||'').trim());
    parts.push((p.getAttribute?.('aria-label')||'').trim());
   }
   if(!wanted.some(w=>norm(parts.join(' ')).includes(w)))continue;
   let val=el.matches('input,select,textarea')?el.value:(el.getAttribute('data-value')||el.getAttribute('title')||el.textContent);
   val=cleanUiValue(val);
   if(val&&!matchesLabel(val))return val;
  }

  // 2) WME often renders address values in custom components rather than input/select.
  // Find a visible label ("Ort", "Stad", "City", etc.) and inspect its nearby container/siblings.
  const candidates=[...document.querySelectorAll('label,span,div,p,strong,b')].filter(visibleElement);
  for(const lab of candidates){
   const labelText=cleanUiValue(lab.textContent);
   if(!matchesLabel(labelText))continue;

   // Direct siblings first.
   for(const sib of [lab.nextElementSibling, lab.previousElementSibling]){
    if(sib&&visibleElement(sib)){
     let v=valueFrom(sib)||cleanUiValue(sib.textContent);
     if(v&&!matchesLabel(v)&&v.length<120)return v;
    }
   }

   // Then parent / grandparent containers.
   let p=lab.parentElement;
   for(let depth=0;p&&depth<3;depth++,p=p.parentElement){
    const v=valueFrom(p);
    if(v&&!matchesLabel(v)&&v.length<120)return v;

    // Text-only fallback: remove label text and common punctuation.
    let t=cleanUiValue(p.textContent);
    if(t){
     const escaped=labelText.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
     t=cleanUiValue(t.replace(new RegExp('^'+escaped+'\\s*[:\\-]?\\s*','i'),''));
     if(t&&!matchesLabel(t)&&t.length<120)return t;
    }
   }
  }
  return '';
 }
 function wmeCityFromDom(){
  const selectors=[
   'select#__selectCity',
   'select[name="__selectCity"]',
   'select[id$="selectCity"]',
   'select[name$="selectCity"]'
  ];
  for(const q of selectors){
   const s=document.querySelector(q);
   if(!s)continue;
   const opt=s.selectedOptions?.[0] || s.options?.[s.selectedIndex] || s.querySelector('option:checked') || s.querySelector('option[selected]');
   const txt=cleanUiValue(opt?.textContent || opt?.label || '');
   if(txt && norm(txt)!=='valj' && norm(txt)!=='select') return txt;
  }
  // Last resort: selected option text even if the select itself has an unexpected id/name.
  for(const opt of document.querySelectorAll('select option:checked, select option[selected]')){
   const t=cleanUiValue(opt.textContent);
   if(!t)continue;
   const parent=opt.parentElement;
   const meta=norm([
    parent?.id||'', parent?.name||'', parent?.getAttribute?.('aria-label')||'',
    parent?.closest?.('label')?.textContent||''
   ].join(' '));
   if(meta.includes('city')||meta.includes('ort')||meta.includes('stad')) return t;
  }
  return '';
 }

 function strictEditorField(labels, validator){
  const wanted=labels.map(x=>norm(x));
  const controls=[...document.querySelectorAll('input,select,textarea,[role="combobox"],[role="textbox"],[contenteditable="true"]')]
   .filter(visibleElement)
   .filter(el=>!el.closest('#wpi-se-panel'));

  for(const el of controls){
   const metaParts=[
    el.getAttribute('aria-label')||'',
    el.getAttribute('placeholder')||'',
    el.getAttribute('name')||'',
    el.id||''
   ];
   if(el.id){
    try{
     const lab=document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
     if(lab)metaParts.push(lab.textContent||'');
    }catch(_){}
   }
   let p=el.parentElement;
   for(let i=0;p&&i<2;i++,p=p.parentElement){
    metaParts.push(p.querySelector?.(':scope > label')?.textContent||'');
    metaParts.push(p.getAttribute?.('aria-label')||'');
   }
   const meta=norm(metaParts.join(' '));
   if(!wanted.some(w=>meta.includes(w)))continue;

   let val=el.matches('input,select,textarea')?el.value:(el.getAttribute('data-value')||el.getAttribute('title')||el.textContent);
   val=cleanUiValue(val);
   if(!val)continue;
   if(validator && !validator(val))continue;
   return val;
  }
  return '';
 }
 function shortWeb(raw){return String(raw??'').replace(/^https?:\/\//i,'').replace(/^www\./i,'');}
 function formatSwedishPhone(raw){
  let digits=String(raw??'').replace(/\D/g,'');
  if(digits.startsWith('0046'))digits=digits.slice(2);
  if(digits.startsWith('46'))digits=digits.slice(2);
  else if(digits.startsWith('0'))digits=digits.slice(1);
  if(!digits)return String(raw??'').trim();

  // Sverige: Stockholm 08 har ett tecken efter +46. Mobil och många större
  // riktnummer har två; övriga geografiska riktnummer har normalt tre.
  const twoDigitPrefixes=new Set([
   '10','11','13','16','18','19','21','23','26','31','33','35','36',
   '40','42','44','46','54','60','63','90',
   '70','72','73','76','79'
  ]);
  let prefixLen;
  if(digits.startsWith('8'))prefixLen=1;
  else if(twoDigitPrefixes.has(digits.slice(0,2)))prefixLen=2;
  else prefixLen=3;

  if(digits.length<=prefixLen)return '+46-'+digits;
  return '+46-'+digits.slice(0,prefixLen)+'-'+digits.slice(prefixLen);
 }
 function missing(){return '<span style="color:#b42318;font-weight:700">saknas</span>';}
 function formatWmeOpeningHours(hours){
  const src=arr(hours);
  if(!src.length)return '';
  const names=['Sön','Mån','Tis','Ons','Tor','Fre','Lör'];
  const byDay=new Map();

  for(const h of src){
   const days=arr(h.days);
   const from=String(h.fromHour??h.from??'').trim();
   const end=String(h.toHour??h.to??'').trim();
   const to=end==='24:00'?'00:00':end;
   if(!from||!to)continue;
   for(const d0 of days){
    const d=Number(d0);
    if(!Number.isInteger(d)||d<0||d>6)continue;
    const val=(from==='00:00'&&to==='00:00')?'Hela dagen':from+'–'+to;
    if(!byDay.has(d))byDay.set(d,[]);
    byDay.get(d).push(val);
   }
  }
  if(!byDay.size)return 'registrerade';

  // WME weekday order Monday..Sunday
  const order=[1,2,3,4,5,6,0];
  const rows=order.filter(d=>byDay.has(d)).map(d=>({d,time:byDay.get(d).join(', ')}));
  const out=[];
  let start=0;
  while(start<rows.length){
   let end=start;
   while(end+1<rows.length){
    const currentPos=order.indexOf(rows[end].d);
    const nextPos=order.indexOf(rows[end+1].d);
    if(nextPos!==currentPos+1||rows[end+1].time!==rows[start].time)break;
    end++;
   }
   const label=end>start?names[rows[start].d]+'–'+names[rows[end].d]:names[rows[start].d];
   out.push(label+': '+rows[start].time);
   start=end+1;
  }
  return out.join('\n');
 }
 
 const providerTextCache=new Map();

function providerTextsFromData(v){
  const raw=arr(v?.externalProviders||v?.externalProviderLinks||v?.externalProviderIds);
  const out=[];
  for(const p of raw){
   if(!p || typeof p==='string' || typeof p==='number')continue;
   const name=firstName(p.name,p.title,p.providerName,p.externalProviderName,p.placeName);
   const addr=firstName(p.formattedAddress,p.address,p.providerAddress,p.description);
   const s=[name,addr].filter(has).join(', ').trim();
   if(s)out.push(s);
  }
  return [...new Set(out)];
 }

 function providerTextsFromDom(v){
  try{
   const roots=typeof allShadowRoots==='function'?allShadowRoots():[document];
   const all=roots.flatMap(root=>[...root.querySelectorAll('*')]);
   const candidates=[];

   const addCandidate=el=>{
    if(!el || el.closest?.('#wpi-se-panel') || !visibleElement(el))return;
    const s=cleanUiValue(el.textContent);
    const n=norm(s);
    if(!s || s.length<5 || s.length>320)return;
    if(n==='externalproviders' || n.includes('laggtillgooglelank'))return;
    if(/^(external providers|service providers)$/i.test(s))return;
    if(/lås nivå|las niva|navigeringspunkt|gör till bostad|gor till bostad/i.test(s))return;

    const looksAddressLike =
      s.includes(',') ||
      /\b(Sverige|Sweden)\b/i.test(s) ||
      /\b\d{3}\s?\d{2}\b/.test(s) ||
      /\b\d{1,4}\s+[A-Za-zÅÄÖåäö]/.test(s);
    if(!looksAddressLike)return;

    // Föredra minsta noden som faktiskt bär korttexten.
    const childSame=[...el.children].some(ch=>{
     const cs=cleanUiValue(ch.textContent);
     return cs && cs===s;
    });
    if(!childSame)candidates.push(s);
   };

   // Första metod: leta i sektionen "External providers".
   const labels=all.filter(el=>
    !el.closest?.('#wpi-se-panel') &&
    visibleElement(el) &&
    norm(cleanUiValue(el.textContent))==='externalproviders'
   );

   for(const label of labels){
    let box=label.parentElement;
    for(let depth=0;box&&depth<6;depth++,box=box.parentElement){
     for(const el of box.querySelectorAll('div,span,p'))addCandidate(el);
     if(candidates.length)break;
    }
   }

   // Robust fallback: ett Google-providerkort innehåller normalt platsnamnet
   // och adress. Detta fångar varianter där WME:s DOM-struktur skiljer sig.
   if(!candidates.length){
    const wanted=norm(v?.name||'');
    if(wanted){
     for(const el of all){
      if(el.closest?.('#wpi-se-panel') || !visibleElement(el))continue;
      const s=cleanUiValue(el.textContent);
      if(!s || s.length>320)continue;
      const ns=norm(s);
      if(!ns.includes(wanted))continue;
      addCandidate(el);
     }
    }
   }

   const unique=[...new Set(candidates)]
    .sort((a,b)=>a.length-b.length);

   // Undvik att visa samma providerkort flera gånger via överordnade noder.
   const filtered=[];
   for(const s of unique){
    if(filtered.some(x=>s.includes(x)))continue;
    filtered.push(s);
   }
   return filtered.slice(0,5);
  }catch(_){
   return [];
  }
 }

 function providerDomMatchesCurrent(textValue,v){
  const s=norm(textValue||'');
  if(!s)return false;

  const wantedName=normalizeProviderName(v?.name||'');
  const resultName=normalizeProviderName(providerResultName(textValue)||'');
  const nameOk=!!wantedName && !!resultName &&
   (resultName===wantedName || resultName.includes(wantedName) || wantedName.includes(resultName));

  const street=norm(currentAddressText('street')||'');
  const city=norm(currentAddressText('city')||'');
  const house=norm(currentAddressText('houseNumber')||'');

  const streetOk=!!street && s.includes(street);
  const cityOk=!!city && s.includes(city);
  const houseOk=!house || s.includes(house);

  // För provider-namn som avviker från WME-platsens namn räcker korrekt
  // adress. Detta är vanligt för t.ex. Google POI-namn och moderbolag.
  return nameOk || (streetOk && cityOk && houseOk);
 }

 function providerTextComplete(textValue,v){
  const raw=cleanUiValue(textValue||'');
  if(!raw)return false;

  // Måste innehålla mer än en ren adressrad.
  const first=cleanUiValue(raw.split(',')[0]||'');
  const firstNorm=norm(first);
  if(!firstNorm)return false;

  const street=norm(currentAddressText('street')||'');
  const house=norm(currentAddressText('houseNumber')||'');

  if(street && firstNorm.includes(street))return false;
  if(/^\d{1,5}[a-zåäö]?\s+\S+/i.test(first))return false;
  if(house && street && firstNorm.includes(house) && firstNorm.includes(street))return false;

  return raw.includes(',');
 }

 function providerTextFromVisibleWmeSection(v){
  // Läs endast från den synliga External providers/Service providers-sektionen.
  // Vi använder adressen som ankare när provider-namnet skiljer sig från WME-namnet.
  const street=norm(currentAddressText('street')||'');
  const city=norm(currentAddressText('city')||'');
  const house=norm(currentAddressText('houseNumber')||'');

  const roots=typeof allShadowRoots==='function'?allShadowRoots():[document];
  const candidates=[];

  for(const root of roots){
   const els=[...root.querySelectorAll('div,span,a,wz-image-chip,wz-chip')];
   for(const el of els){
    if(el.closest?.('#wpi-se-panel') || !visibleElement(el))continue;
    const raw=cleanUiValue(el.textContent);
    if(!raw || raw.length<5 || raw.length>320)continue;

    const n=norm(raw);
    if(!n || n==='externalproviders' || n==='serviceproviders')continue;
    if(/lägg till google-länk|add google link/i.test(raw))continue;

    const addressMatch=
      (!street || n.includes(street)) &&
      (!city || n.includes(city)) &&
      (!house || n.includes(house));

    if(!addressMatch)continue;
    if(!providerTextComplete(raw,v))continue;

    candidates.push(raw);
   }
  }

  return [...new Set(candidates)]
   .sort((a,b)=>b.length-a.length);
 }

 function providerDisplayValues(v){
  const placeId=String(v?.id||'');

  const fromData=providerTextsFromData(v)
   .filter(s=>providerTextComplete(s,v));
  if(fromData.length){
   if(placeId)providerTextCache.set(placeId,fromData);
   return fromData;
  }

  const cached=placeId?providerTextCache.get(placeId):null;
  if(cached?.length)return cached;
  // Providertexten läses bara när WME visar fliken Allmänt (0.18.14). Med Mer info eller
  // Foton öppen kunde annan text med platsens namn läsas som provider.
  if(!wmeGeneralTabVisible())return [];

  const fromDom=providerTextsFromDom(v)
   .filter(s=>providerDomMatchesCurrent(s,v))
   .filter(s=>providerTextComplete(s,v));

  if(fromDom.length){
   if(placeId)providerTextCache.set(placeId,fromDom);
   return fromDom;
  }

  const visible=providerTextFromVisibleWmeSection(v);
  if(visible.length){
   if(placeId)providerTextCache.set(placeId,visible);
   return visible;
  }

  return [];
 }

 // Samma text som WPI visar under Service providers. Om den strikta matchningen inte hittar
 // texten används WME:s provider-läsare utan completeness-filter. Endast för visning och
 // som stöd i AI-frågan, aldrig för automatisk skrivning.
 function providerTextsForDisplay(v){
  const strict=providerDisplayValues(v);
  if(strict.length)return strict;
  // WME:s DOM läses bara när fliken Allmänt visas (0.18.14).
  const relaxed=[
   ...providerTextsFromData(v),
   ...(wmeGeneralTabVisible()?[...providerTextsFromDom(v),...providerTextFromVisibleWmeSection(v)]:[])
  ].map(cleanUiValue).filter(Boolean);
  const unique=[];
  for(const s of relaxed){
   if(unique.some(x=>x===s||x.includes(s)))continue;
   const shorter=unique.findIndex(x=>s.includes(x));
   if(shorter>=0)unique.splice(shorter,1);
   unique.push(s);
  }
  return unique.slice(0,10);
 }

 // Adressen i en service providers text, t.ex. "Namn, Eskilstunavägen 34, 645 34 Strängnäs,
 // Sverige" (0.18.7). Gata och nummer är den sista delen med ett nummer efter ett namn,
 // orten står efter postnumret. Saknas en del lämnas den tom.
 function parseProviderAddress(text){
  const parts=String(text||'').split(',').map(part=>part.replace(/\s+/g,' ').trim()).filter(Boolean);
  let street='',houseNumber='',city='';
  for(const part of parts){
   const postal=part.match(/^\d{3} ?\d{2} +(.+)$/);
   if(postal){city=postal[1];continue;}
   const address=part.match(/^(\D*\p{L}\D*?) +(\d+ ?[A-Za-zÅÄÖåäö]?)(?:\s*[-–]\s*\d+ ?[A-Za-zÅÄÖåäö]?)?$/u);
   if(address){street=address[1];houseNumber=address[2];}
  }
  return {street,houseNumber,city};
 }
 // Skillnader mellan service providers adress och WME:s adress. Gata och husnummer avgör
 // markeringen. Orten är postorten och kan skilja sig från WME:s ort, så den nämns bara.
 function providerAddressDifferences(r){
  if(!arr(r?.place?.externalProviderIds).length)return {differs:false,notes:[]};
  const wme={street:currentAddressText('street',r),houseNumber:currentAddressText('houseNumber',r),city:currentAddressText('city',r)};
  const same=(a,b)=>{const x=norm(a),y=norm(b);return !!x&&!!y&&(x===y||x.includes(y)||y.includes(x));};
  const notes=[];let differs=false;
  for(const text of providerTextsForDisplay(r.place)){
   const g=parseProviderAddress(text);
   if(!g.street||!g.houseNumber)continue;
   if(!same(g.street,wme.street)){differs=true;notes.push(`Gata: ${g.street} i Google, ${wme.street||'saknas'} i WME`);}
   if(norm(g.houseNumber)!==norm(wme.houseNumber)){differs=true;notes.push(`Husnummer: ${g.houseNumber} i Google, ${wme.houseNumber||'saknas'} i WME`);}
   if(g.city&&wme.city&&!same(g.city,wme.city))notes.push(`Ort: ${g.city} i Google, ${wme.city} i WME (postorten kan skilja sig från WME:s ort)`);
  }
  return {differs,notes:[...new Set(notes)]};
 }

 // Den kopplade Google-platsen till AI-frågan: bara vid exakt en länk och en läsbar text.
 function googlePlaceTextFor(place){
  if(arr(place?.externalProviderIds).length!==1)return {text:'',state:'ingen-lank'};
  const values=[...new Set(providerTextsForDisplay(place).map(value=>cleanUiValue(value).replace(/\s+/g,' ').trim()).filter(Boolean))];
  if(values.length===1&&values[0].length<=200)return {text:values[0],state:'med'};
  return {text:'',state:values.length>1?'flera-texter':values.length?'for-lang':'ej-laddad'};
 }

 let providerRefreshTimer=0;
 let providerRefreshToken=0;

 function scheduleProviderRefresh(placeId){
  const token=++providerRefreshToken;
  if(providerRefreshTimer){
   clearTimeout(providerRefreshTimer);
   providerRefreshTimer=0;
  }

  const delays=[250,600,1100,1800,2800,4000,5500,7500];

  const run=idx=>{
   if(token!==providerRefreshToken)return;
   if(!current || String(current.place?.id||'')!==String(placeId||''))return;

   // Om SDK redan har providerdata används den direkt.
   const fromData=providerTextsFromData(current.place)
    .filter(s=>providerTextComplete(s,current.place));
   if(fromData.length){
    providerTextCache.set(String(placeId),fromData);
    paint();
    return;
   }

   // WME:s provider-DOM kan uppdateras senare än övriga platsfält.
   // Läs därför om den några gånger, men acceptera bara data som verkligen
   // matchar aktuell plats, och bara när fliken Allmänt visas (0.18.14).
   if(!wmeGeneralTabVisible()){
    if(idx+1<delays.length)providerRefreshTimer=setTimeout(()=>run(idx+1),delays[idx+1]-delays[idx]);
    return;
   }
   let fromDom=providerTextsFromDom(current.place)
     .filter(s=>providerDomMatchesCurrent(s,current.place))
     .filter(s=>providerTextComplete(s,current.place));

   if(!fromDom.length){
    fromDom=providerTextFromVisibleWmeSection(current.place);
   }

   if(fromDom.length){
    providerTextCache.set(String(placeId),fromDom);
    paint();
    return;
   }

   if(idx+1<delays.length){
    providerRefreshTimer=setTimeout(()=>run(idx+1),delays[idx+1]-delays[idx]);
   }
  };

  providerRefreshTimer=setTimeout(()=>run(0),delays[0]);
 }



 // 0.18.27: kategorins id avgör. WME visar kategorin som Laddningsstation, och före 0.18.27
 // letade WPI bara efter namnet Laddstation, så laddfälten visades aldrig.
 const venueIsChargingStation=v=>arr(v?.categories).some(id=>String(id).toUpperCase()==='CHARGING_STATION');
 function isChargingStation(r){
  if(venueIsChargingStation(r?.place))return true;
  const cats=(r?.audit?.categories||[]).map(x=>norm(x));
  return cats.some(x=>/ladd(nings)?station|chargingstation|evcharging/.test(x));
 }

 function deepVisibleElements(selector='*'){
  const roots=typeof allShadowRoots==='function'?allShadowRoots():[document];
  return roots.flatMap(root=>[...root.querySelectorAll(selector)]).filter(visibleElement);
 }


 function chargingSectionLabel(labelVariants){
  const wanted=labelVariants.map(norm);
  const all=deepVisibleElements('label,div,span,p,wz-body2,wz-caption');
  return all.find(el=>{
   if(el.closest?.('#wpi-se-panel'))return false;
   const t=norm(cleanUiValue(el.textContent));
   return t && wanted.some(w=>t===w);
  })||null;
 }

 function chargingSectionContainer(labelVariants,maxDepth=4){
  const label=chargingSectionLabel(labelVariants);
  if(!label)return null;
  let box=label.parentElement;
  for(let d=0;box&&d<maxDepth;d++,box=box.parentElement){
   const txt=cleanUiValue(box.textContent);
   if(txt && txt.length<800)return box;
  }
  return label.parentElement;
 }

 function selectedTextFromContainer(box,labelVariants=[]){
  if(!box)return '';
  const wanted=labelVariants.map(norm);

  // Native/custom selects often expose their selected value in one of these.
  const direct=[...box.querySelectorAll(
   'select,wz-select,[role="combobox"],input,textarea,[aria-checked="true"],input:checked'
  )].filter(visibleElement);

  for(const el of direct){
   let val='';
   if(el.tagName==='SELECT'){
    val=el.options?.[el.selectedIndex]?.textContent||el.value||'';
   }else if(el.matches?.('input[type="radio"],input[type="checkbox"]')){
    if(!el.checked)continue;
    const id=el.id;
    const lab=id?document.querySelector(`label[for="${CSS.escape(id)}"]`):null;
    val=cleanUiValue(lab?.textContent||el.value||el.parentElement?.textContent||'');
   }else{
    val=cleanUiValue(
     el.value ??
     el.getAttribute?.('value') ??
     el.getAttribute?.('selected-value') ??
     el.getAttribute?.('aria-label') ??
     el.textContent
    );
   }
   if(!val)continue;
   const n=norm(val);
   if(wanted.some(w=>n===w))continue;
   if(/^(lägg till|add|\+|spara|save|avbryt|cancel)$/i.test(val))continue;
   if(val.length<180)return val;
  }

  // Fallback: choose the smallest visible text node after the label.
  const candidates=[...box.querySelectorAll('span,div,p,wz-body2,wz-caption')]
   .filter(visibleElement)
   .map(el=>cleanUiValue(el.textContent))
   .filter(Boolean)
   .filter(s=>s.length<180)
   .filter(s=>{
    const n=norm(s);
    if(wanted.some(w=>n===w))return false;
    if(/^(lägg till|add|\+|spara|save|avbryt|cancel)$/i.test(s))return false;
    return true;
   });

  candidates.sort((a,b)=>a.length-b.length);
  return candidates[0]||'';
 }

 // 0.18.35: WME:s laddstationsformulär (december 2026) har inga egna klasser på kontrollerna.
 // De hittas via etiketten i WME:s redigeringspanel, med de äldre klasserna som reserv.
 // Strukturen och skrivvägarna är verifierade i WME:s övningsläge 20 dec 2026:
 //  Location in place: wz-textarea, värdet läses av WME först vid blur.
 //  Network och Betalningssätt: wz-autocomplete med getItems() och selectItem({id,text}).
 //  Kostnad: wz-select med wz-option value=COST_TYPE_UNSPECIFIED/FREE/FEE.
 const CHARGING_UI_LABELS={
  locationInVenue:[/^location in (place|venue)$/i,/^plats i (lokalen|platsen)$/i,/^placering$/i],
  network:[/^network$/i,/^natverk$/i],
  paymentMethods:[/^betalningssatt$/i,/^betalsatt$/i,/^payment methods?$/i]
 };
 function chargingEditPanel(){return document.querySelector('#edit-panel')||document;}
 function chargingUiLabel(key){
  const patterns=CHARGING_UI_LABELS[key]||[];
  const text=el=>cleanUiValue(el.textContent).normalize('NFKD').replace(/[\u0300-\u036f]/g,'');
  return [...chargingEditPanel().querySelectorAll('wz-label')].find(el=>patterns.some(p=>p.test(text(el))))||null;
 }
 // Närmaste kontroll efter etiketten: högst tre nivåer upp, så att grannfältets kontroll inte väljs.
 function chargingControlNearLabel(key,selector){
  const label=chargingUiLabel(key);
  for(let node=label?.parentElement,level=0;node&&level<3;node=node.parentElement,level++){
   const found=node.querySelector(selector);
   if(found)return found;
  }
  return null;
 }
 function chargingLegacyControl(selector){
  try{
   for(const root of (typeof allShadowRoots==='function'?allShadowRoots():[document])){
    const found=root.querySelector(selector);
    if(found)return found;
   }
  }catch(_){}
  return null;
 }
 function chargingUiControl(key){
  if(key==='locationInVenue')return chargingControlNearLabel(key,'wz-textarea')||
   chargingLegacyControl('.charging-station-location-in-venue-control wz-textarea');
  if(key==='network')return chargingControlNearLabel(key,'wz-autocomplete')||
   chargingLegacyControl('.charging-station-network-control-autocomplete wz-autocomplete');
  if(key==='paymentMethods')return chargingControlNearLabel(key,'.wz-multiselect wz-autocomplete')||
   chargingEditPanel().querySelector('.wz-multiselect wz-autocomplete');
  if(key==='cost'){
   // Språkoberoende: väljaren med WME:s kostnadskoder.
   const option=chargingEditPanel().querySelector('wz-select wz-option[value="COST_TYPE_UNSPECIFIED"]');
   return option?.closest('wz-select')||chargingLegacyControl('wz-select[label="Kostnad"]');
  }
  return null;
 }
 // Valda betalsätt visas som wz-image-chip i ett kort bredvid kontrollen.
 function chargingPaymentCard(){
  const ac=chargingUiControl('paymentMethods');
  return ac?.closest('.wz-multiselect')?.querySelector('.wz-multiselect-card')||
   chargingLegacyControl('.wz-multiselect-card');
 }
 // 0.18.39: tillåtna värden läses bara från respektive WME-kontroll. Den tidigare etikettsökningen
 // gick upp till fem nivåer från alla element vars text började med etiketten, och kunde då ta med
 // listval från hela panelen. De sparades som inlärda betalsätt eller kostnader, och varje
 // laddstationsfråga i bakgrunden blev cirka 4 kB längre (logg 21 dec 2026). Inget här öppnar en
 // lista eller anropar WME:s funktioner.
 const CHARGING_LIST_MAX={networks:120,costs:6,paymentMethods:12};
 function chargingListValues(values,max){
  return [...new Set(arr(values).map(value=>cleanUiValue(value)).filter(value=>value&&value.length<=60))].slice(0,max);
 }
 function chargingCostLabelOk(value){
  return !!CHARGING_COST_CODES[norm(value)]||Object.values(CHARGING_COST_LABELS).some(label=>norm(label)===norm(value));
 }
 function chargingControlOptions(control,selector){
  if(!control)return [];
  const nodes=[...control.querySelectorAll(selector),...(control.shadowRoot?control.shadowRoot.querySelectorAll(selector):[])];
  return nodes.map(node=>cleanUiValue(node.textContent)).filter(Boolean);
 }
 function chargingAllowedNetworksLive(){
  try{return chargingListValues(chargingControlOptions(chargingUiControl('network'),'wz-menu-item,[role="option"],option'),CHARGING_LIST_MAX.networks);}
  catch(_){return [];}
 }
 function chargingAllowedCostsLive(){
  try{
   const sel=chargingUiControl('cost');
   if(!sel)return [];
   const options=[...sel.querySelectorAll('wz-option')].filter(option=>CHARGING_COST_LABELS[option.getAttribute('value')||option.value]);
   return chargingListValues(options.map(option=>option.textContent),CHARGING_LIST_MAX.costs);
  }catch(_){return [];}
 }
 // Valda betalsätt (korten) och WME:s egna listval för betalsätt. Listvalen tas bara med om de
 // motsvarar ett känt betalsätt.
 function chargingAllowedPaymentsLive(){
  try{
   const chips=[...(chargingPaymentCard()?.querySelectorAll('wz-image-chip')||[])].map(chip=>chip.textContent);
   const options=chargingControlOptions(chargingUiControl('paymentMethods'),'wz-menu-item,[role="option"]').filter(value=>chargingPaymentCode(value));
   return chargingListValues([...chips,...options],CHARGING_LIST_MAX.paymentMethods);
  }catch(_){return [];}
 }

 function chargingFieldValue(key){
  try{
   const roots=typeof allShadowRoots==='function'?allShadowRoots():[document];

   const firstDeep=selector=>{
    for(const root of roots){
     const el=root.querySelector(selector);
     if(el)return el;
    }
    return null;
   };

   if(key==='locationInVenue'){
    const ta=chargingUiControl('locationInVenue');
    if(!ta)return '';

    // WME exponerar värdet som value-attribut/property på wz-textarea.
    let v=String(ta.value??ta.getAttribute?.('value')??'').trim();
    if(v)return v;

    // Reservväg: eventuell intern textarea i shadow/light DOM.
    const inner=ta.shadowRoot?.querySelector('textarea') || ta.querySelector?.('textarea');
    return String(inner?.value??'').trim();
   }

   if(key==='network'){
    const ac=chargingUiControl('network');
    if(!ac)return '';

    const extractNetworkValue=value=>{
     if(value===null||value===undefined)return '';
     if(typeof value==='string'||typeof value==='number')return String(value).trim();
     if(typeof value==='object'){
      const fields=[
       value.label,
       value.name,
       value.displayName,
       value.title,
       value.text,
       value.description,
       value.networkName,
       value.providerName
      ];
      for(const f of fields){
       if(typeof f==='string'&&f.trim())return f.trim();
      }
      // Vissa WME-komponenter kapslar valt objekt ytterligare ett steg.
      for(const nested of [value.value,value.item,value.selectedItem,value.data]){
       if(nested && nested!==value){
        const s=extractNetworkValue(nested);
        if(s)return s;
       }
      }
     }
     return '';
    };

    // WME:s wz-autocomplete kan exponera valt Network som objekt.
    for(const candidate of [ac.value,ac.selectedValue]){
     const s=extractNetworkValue(candidate);
     if(s && s!=='[object Object]')return s;
    }

    // Attributes är normalt strängar.
    for(const candidate of [
     ac.getAttribute?.('value'),
     ac.getAttribute?.('selected-value')
    ]){
     const s=extractNetworkValue(candidate);
     if(s && s!=='[object Object]')return s;
    }

    // WZ autocomplete har normalt ett internt inputfält med visningsnamnet.
    const inner=
     ac.shadowRoot?.querySelector('input') ||
     ac.querySelector?.('input');

    if(has(inner?.value))return String(inner.value).trim();

    // Leta även rekursivt i shadow DOM som reservväg.
    try{
     const localRoots=[ac];
     if(ac.shadowRoot)localRoots.push(ac.shadowRoot);
     for(const root of localRoots){
      const inp=root.querySelector?.('input');
      if(has(inp?.value))return String(inp.value).trim();
     }
    }catch(_){}

    return '';
   }

   if(key==='cost'){
    const sel=chargingUiControl('cost');
    if(!sel)return '';

    const raw=String(sel.value??sel.getAttribute?.('value')??'').trim();
    const map={
     COST_TYPE_UNSPECIFIED:'Unspecified',
     FREE:'Gratis',
     FEE:'Paid'
    };
    if(map[raw])return map[raw];

    // Om WME byter kod: slå upp option med samma value.
    const opt=[...sel.querySelectorAll?.('wz-option')||[]]
     .find(o=>String(o.value??o.getAttribute?.('value')??'')===raw);
    return cleanUiValue(opt?.textContent||raw);
   }

   if(key==='paymentMethods'){
    const card=chargingPaymentCard();
    if(!card)return '';

    const vals=[...card.querySelectorAll('wz-image-chip')]
     .map(el=>cleanUiValue(el.textContent))
     .filter(Boolean);

    return [...new Set(vals)].join(', ');
   }

   if(key==='accessType'){
    // Exakt WME-struktur verifierad:
    // input[type="radio"][name="accessType"] med PUBLIC / PRIVATE / RESTRICTED.
    const radios=roots.flatMap(root=>[
     ...root.querySelectorAll('input[type="radio"][name="accessType"]')
    ]);
    const checked=radios.find(r=>r.checked);
    if(!checked)return '';

    const map={
     PUBLIC:'Allmän',
     PRIVATE:'Privat',
     RESTRICTED:'Begränsad'
    };
    const raw=String(checked.value||'').toUpperCase();
    if(map[raw])return map[raw];

    const host=checked.closest?.('wz-radio-button');
    return cleanUiValue(host?.textContent||checked.parentElement?.textContent||raw);
   }

   return '';
  }catch(_){
   return '';
  }
 }


 // Finns fältets kontroll i WME-panelen? Då är ett tomt värde verkligen tomt.
 function chargingFieldPresent(key){
  try{
   if(['locationInVenue','network','cost','paymentMethods'].includes(key))return !!chargingUiControl(key);
   if(key!=='accessType')return false;
   const roots=typeof allShadowRoots==='function'?allShadowRoots():[document];
   return roots.some(root=>root.querySelector('input[type="radio"][name="accessType"]'));
  }catch(_){return false;}
 }

 // Charger-kort läses från verifierad WME-struktur:
 // wz-card.ev-charger-item
 //   .ev-charger-item-title => "1 chargers with 22 kW"
 //   .ev-charger-item-chip  => "Typ 2 - Mennekes"
 // Importerad station känns igen på WME:s varningstext.
 const chargerCache=new Map();
 const chargingDataCache=new Map();
 const chargingReadCache=new Map();

 function chargerImportedFromExternalSource(){
  try{
   const roots=typeof allShadowRoots==='function'?allShadowRoots():[document];
   const alerts=roots.flatMap(root=>[
    ...root.querySelectorAll('wz-alert,[role="alert"],div,span')
   ]);
   return alerts.some(el=>{
    const s=cleanUiValue(el.textContent||'');
    return /can.?t edit chargers at this station because their data was imported from an external source/i.test(s);
   });
  }catch(_){
   return false;
  }
 }

 function readVisibleChargers(){
  const roots=typeof allShadowRoots==='function'?allShadowRoots():[document];
  const cards=roots.flatMap(root=>[
   ...root.querySelectorAll('wz-card.ev-charger-item')
  ]).filter(el=>!el.closest?.('#wpi-se-panel'));

  const grouped=new Map();

  for(const card of cards){
   const title=cleanUiValue(card.querySelector?.('.ev-charger-item-title')?.textContent||'');
   const m=title.match(/(\d+)\s+chargers?\s+with\s+(\d+(?:[.,]\d+)?)\s*kW/i);
   if(!m)continue;

   const count=Number(m[1]);
   const kw=String(m[2]).replace(',','.');
   const chip=card.querySelector?.('.ev-charger-item-chip');
   const img=chip?.querySelector?.('img');
   const plug=cleanUiValue(chip?.textContent||img?.alt||'').trim();

   const key=[kw,norm(plug)].join('|');
   const prev=grouped.get(key)||{count:0,kw,plug};
   prev.count+=count;
   grouped.set(key,prev);
  }

  const rows=[...grouped.values()];

  if(rows.length){
   const placeId=String(current?.place?.id||'');
   if(placeId){
    chargerCache.set(placeId,{
     rows,
     imported:chargerImportedFromExternalSource()
    });
   }
  }

  return rows;
 }

 function currentChargerRows(){
  const visible=readVisibleChargers();
  if(visible.length)return visible;
  return chargerCache.get(String(current?.place?.id||''))?.rows||[];
 }

 function chargersAreImported(){
  const live=chargerImportedFromExternalSource();
  if(live)return true;
  return !!chargerCache.get(String(current?.place?.id||''))?.imported;
 }

 function chargerSummary(){
  const rows=currentChargerRows();
  if(!rows.length)return '';
  return rows.map(r=>`${r.count} × ${r.plug?`${r.plug} · `:''}${r.kw} kW`).join('\n');
 }

 // 0.18.26: WME:s SDK har läsfunktioner för laddstationer: Network, Kostnad, Betalsätt och
 // Access type. De fungerar för alla inlästa platser, även när platsen inte är vald. Location in
 // venue och laddarna finns inte i SDK och läses fortfarande från WME-panelen.
 const CHARGING_UI_KEY='wpi-charging-ui-v1';
 const CHARGING_SDK_FIELDS=['network','cost','paymentMethods','accessType'];
 const CHARGING_FIELD_NAMES={network:'Network',cost:'Kostnad',paymentMethods:'Betalsätt',
  locationInVenue:'Location in venue',accessType:'Access type',chargers:'Chargers'};
 // Samma etiketter som WPI läser från panelen. Okända betalsätt lärs in från panelen.
 const CHARGING_COST_LABELS={COST_TYPE_UNSPECIFIED:'Unspecified',FREE:'Gratis',FEE:'Paid'};
 const CHARGING_ACCESS_LABELS={PUBLIC:'Allmän',PRIVATE:'Privat',RESTRICTED:'Begränsad'};
 const CHARGING_PAYMENT_LABELS={APP:'App',MEMBERSHIP_CARD:'Membership card',ONLINE_PAYMENT:'Online payment',OTHER:'Övrigt',
  CREDIT:'Credit',DEBIT:'Debit',PLUG_IN_AUTO_CHARGE:'Plug-in auto charge'};
 const CHARGING_KNOWN_PAYMENTS=['Online payment','App','Membership card','Övrigt'];
 // 0.18.39: inlärda listor rensas när de läses. Bara kända betalsätt och kostnader behålls.
 // Den rensade versionen sparas, och loggen visar en gång hur många värden som togs bort.
 let chargingUiCleanLogged=false;
 function cleanChargingUiStore(value){
  const payments=arr(value.paymentMethods),costs=arr(value.costs);
  const cleanPayments=chargingListValues(payments.filter(item=>chargingPaymentCode(item)),CHARGING_LIST_MAX.paymentMethods);
  const cleanCosts=chargingListValues(costs.filter(chargingCostLabelOk),CHARGING_LIST_MAX.costs);
  const samePayments=!('paymentMethods' in value)||JSON.stringify(cleanPayments)===JSON.stringify(payments);
  const sameCosts=!('costs' in value)||JSON.stringify(cleanCosts)===JSON.stringify(costs);
  if(samePayments&&sameCosts)return value;
  const next={...value};
  if(!samePayments){if(cleanPayments.length)next.paymentMethods=cleanPayments;else delete next.paymentMethods;}
  if(!sameCosts){if(cleanCosts.length)next.costs=cleanCosts;else delete next.costs;}
  if(!chargingUiCleanLogged){
   chargingUiCleanLogged=true;
   wpiDiag('charging-ui-cleaned',{paymentsBefore:payments.length,paymentsAfter:cleanPayments.length,
    costsBefore:costs.length,costsAfter:cleanCosts.length,charsBefore:JSON.stringify(value).length,charsAfter:JSON.stringify(next).length});
  }
  return next;
 }
 const chargingUiStore=()=>{
  const value=GM_getValue(CHARGING_UI_KEY,null);
  if(!value||typeof value!=='object')return {};
  const clean=cleanChargingUiStore(value);
  if(clean!==value)GM_setValue(CHARGING_UI_KEY,clean);
  return clean;
 };
 const learnChargingUi=change=>{
  const before=chargingUiStore(),next={...before,...change,
   paymentLabels:{...(before.paymentLabels||{}),...(change.paymentLabels||{})}};
  if(JSON.stringify(next)!==JSON.stringify(before))GM_setValue(CHARGING_UI_KEY,next);
 };
 const chargingSdkApi=()=>{try{return sdk?.DataModel?.Venues?.ChargingStation||null;}catch(_){return null;}};
 let chargingSdkLogged=false;
 function chargingSdkData(venueId){
  const api=chargingSdkApi(),id=String(venueId||'');
  if(!api||!id)return null;
  const read=name=>{
   try{return typeof api[name]==='function'?api[name]({venueId:id}):undefined;}catch(_){return undefined;}
  };
  const network=read('getNetwork'),cost=read('getCostType'),payments=read('getPaymentMethods'),access=read('getChargersAccessType');
  // null från SDK: platsen är ingen laddstation, eller den är inte inläst.
  if([network,cost,payments,access].every(value=>value===undefined||value===null))return null;
  const labels=chargingUiStore().paymentLabels||{};
  const paymentCodes=arr(payments).map(String).filter(code=>code&&code!=='PAYMENT_METHOD_UNKNOWN');
  const data={
   network:String(network??'').trim(),
   cost:cost?String(CHARGING_COST_LABELS[cost]||''):'',
   paymentMethods:[...new Set(paymentCodes.map(code=>labels[code]||CHARGING_PAYMENT_LABELS[code]||'').filter(Boolean))].join(', '),
   accessType:access&&access!=='CHARGERS_ACCESS_TYPE_UNKNOWN'?String(CHARGING_ACCESS_LABELS[access]||''):''
  };
  if(!chargingSdkLogged){
   chargingSdkLogged=true;
   wpiDiag('charging-sdk',{fields:CHARGING_SDK_FIELDS.filter(key=>has(data[key])),cost:String(cost||''),
    access:String(access||''),payments:paymentCodes.length,unknownPayments:paymentCodes.filter(code=>!labels[code]&&!CHARGING_PAYMENT_LABELS[code]).length});
  }
  Object.defineProperty(data,'paymentCodes',{value:paymentCodes,enumerable:false});
  return data;
 }
 // 0.18.28: Location in venue och laddarna finns inte i SDK. WME:s äldre datamodell (W.model)
 // har dem i kategoriattributen, om den finns. Bara läsning. Nycklarnas namn loggas en gång,
 // aldrig värdena, så att formen kan kontrolleras i riktiga WME.
 let chargingModelLogged=false;
 function chargingModelData(venueId){
  const id=String(venueId||'');
  let attrs=null;
  try{
   const venues=host?.W?.model?.venues;
   const venue=venues?.getObjectById?.(id)||venues?.getObjectById?.(Number(id))||venues?.objects?.[id]||null;
   const all=venue?.attributes||null;
   attrs=all?.categoryAttributes?.CHARGING_STATION||all?.categoryAttributes?.chargingStation||null;
  }catch(_){attrs=null;}
  if(!attrs||typeof attrs!=='object')return null;
  const keys=Object.keys(attrs);
  const locationKey=keys.find(key=>/location.?in.?venue/i.test(key));
  const chargerKey=keys.find(key=>Array.isArray(attrs[key])&&/charg|port|connector/i.test(key)&&!/payment|access|cost/i.test(key));
  const number=value=>{const n=Number(String(value??'').replace(',','.'));return Number.isFinite(n)?n:null;};
  const entryKeys=new Set();
  const rows=chargerKey?attrs[chargerKey].map(entry=>{
   if(!entry||typeof entry!=='object')return {count:1,kw:'',plug:cleanUiValue(String(entry??''))};
   Object.keys(entry).forEach(key=>entryKeys.add(key));
   const pick=re=>Object.keys(entry).find(key=>re.test(key));
   const countKey=pick(/^(count|number|amount|quantity)|count$/i),kwKey=pick(/kw|power|speed/i),plugKey=pick(/connector|plug|socket/i);
   let kw=kwKey?number(entry[kwKey]):null;
   if(kw!==null&&kw>=1000)kw=kw/1000;
   const plugValue=plugKey?entry[plugKey]:'';
   return {count:(countKey?number(entry[countKey]):null)||(Array.isArray(entry.ports)?entry.ports.length:1),
    kw:kw===null?'':String(kw),plug:cleanUiValue(Array.isArray(plugValue)?plugValue.join('/'):String(plugValue??''))};
  }):null;
  if(!chargingModelLogged){
   chargingModelLogged=true;
   wpiDiag('charging-model',{keys,locationKey:locationKey||'',chargerKey:chargerKey||'',entryKeys:[...entryKeys].slice(0,20)});
  }
  return {locationInVenue:locationKey?cleanUiValue(String(attrs[locationKey]??'')):undefined,chargers:rows};
 }
 // 0.18.29: vem skapade laddstationen? Laddstationer som Waze feed har skapat får laddarnas data
 // och beläggning från flödet. Skaparen läses från platsens modificationData i SDK. Är det ett
 // användar-id slås namnet upp i WME:s äldre datamodell. Feed känns igen på ordet "feed" i namnet.
 const WAZE_FEED_RE=/feed/i;
 // 0.18.36: feed-kontots användar-id. WME läser bara in användarnamn för vissa platser, så utan
 // detta blev feed-stationer ofta "Okänd" i SPK. Sett i WME 20 dec 2026: 1778360296 = "evcs feed 1".
 const WAZE_FEED_USER_IDS=new Map([['1778360296','evcs feed 1']]);
 let chargingOriginLogged=false;
 function chargingOrigin(venueId){
  const id=String(venueId||'');
  let meta=null,legacy=null;
  try{meta=sdk.DataModel.Venues.getById({venueId:id})?.modificationData||null;}catch(_){meta=null;}
  try{legacy=host?.W?.model?.venues?.getObjectById?.(id)?.attributes||null;}catch(_){legacy=null;}
  const userName=raw=>{
   if(raw===null||raw===undefined||raw==='')return '';
   if(typeof raw==='object')return String(raw.userName||raw.name||'');
   const value=String(raw);
   if(!/^-?\d+$/.test(value))return value;
   try{
    const user=host?.W?.model?.users?.getObjectById?.(Number(value));
    return String(user?.attributes?.userName||user?.userName||'');
   }catch(_){return '';}
  };
  const createdRaw=meta?.createdBy??legacy?.createdBy??null,updatedRaw=meta?.updatedBy??legacy?.updatedBy??null;
  const knownFeed=raw=>raw!==null&&raw!==undefined?WAZE_FEED_USER_IDS.get(String(raw))||'':'';
  const createdBy=userName(createdRaw)||knownFeed(createdRaw),updatedBy=userName(updatedRaw)||knownFeed(updatedRaw);
  const imported=!!chargingDataCache.get(id)?.chargersImported||!!chargerCache.get(id)?.imported;
  const kind=createdBy?(WAZE_FEED_RE.test(createdBy)?'feed':'editor'):imported?'feed':'unknown';
  const day=ms=>Number(ms)>0?new Date(Number(ms)).toISOString().slice(0,10):'';
  const origin={kind,createdBy,createdId:!createdBy&&createdRaw!==null?String(createdRaw):'',updatedBy,
   createdOn:day(meta?.createdOn??legacy?.createdOn),updatedOn:day(meta?.updatedOn??legacy?.updatedOn),imported};
  if(!chargingOriginLogged){
   chargingOriginLogged=true;
   wpiDiag('charging-origin',{kind,createdBy:createdRaw===null?'none':/^-?\d+$/.test(String(createdRaw))?'id':'name',
    resolved:!!createdBy,imported});
  }
  return origin;
 }
 const chargingOriginLabel=origin=>({feed:'Waze feed',editor:'Redigerare',unknown:'Okänd'}[origin?.kind]||'Okänd');
 const chargingOriginTitle=origin=>[
  `Skapad av ${origin.createdBy||(origin.createdId?'användar-id '+origin.createdId:'okänd')}${origin.createdOn?' '+origin.createdOn:''}`,
  origin.kind==='feed'?'Waze feed: laddarnas data och beläggning kommer från flödet.':
   origin.kind==='editor'?'Skapad av en redigerare: får ingen data om laddare eller beläggning från Waze feed.':'Skaparen kunde inte läsas.',
  origin.imported?'WME: laddarnas data är importerad från en extern källa.':'',
  origin.updatedBy?`Senast ändrad av ${origin.updatedBy}${origin.updatedOn?' '+origin.updatedOn:''}`:''
 ].filter(Boolean).join('\n');
 const chargingOriginColor=kind=>({feed:['#5b3fb5','#efeafd'],editor:['#3f4b53','#eceff1'],unknown:['#7a858c','#f4f5f6']}[kind]||['#7a858c','#f4f5f6']);
 const chargingOriginPill=(origin,short=false)=>{
  const [fg,bg]=chargingOriginColor(origin.kind);
  const label=short?({feed:'Feed',editor:'Redig.',unknown:'?'}[origin.kind]||'?'):chargingOriginLabel(origin);
  return `<span data-wpi-origin="${esc(origin.kind)}" title="${esc(chargingOriginTitle(origin))}" style="display:inline-block;padding:0 5px;border-radius:8px;font-size:10px;font-weight:700;line-height:15px;color:${fg};background:${bg};white-space:nowrap">${esc(label)}</span>`;
 };

 const chargerRowsText=rows=>arr(rows).map(r=>`${r.count} × ${r.plug?`${r.plug} · `:''}${r.kw?`${r.kw} kW`:''}`.replace(/ · $/,'')).join('\n');

 const chargingReadLogged=new Set();
 const logChargingRead=(placeId,background,sources,notRead)=>{
  const key=placeId+'|'+background;
  if(!placeId||chargingReadLogged.has(key))return;
  chargingReadLogged.add(key);
  wpiDiag('charging-read',{background,sources,notRead});
 };
 // Laddstationens uppgifter för en plats som inte är vald (bakgrund och Granska alla).
 function chargingDataForVenue(venueId){
  const id=String(venueId||''),prev=chargingDataCache.get(id)||{},ui=chargingUiStore();
  const sdkData=chargingSdkData(id),sources={},data={},notRead=[];
  for(const key of CHARGING_SDK_FIELDS){
   if(sdkData){data[key]=sdkData[key];sources[key]='sdk';}
   else if(prev.read?.[key]){data[key]=prev[key]||'';sources[key]='cache';}
   else{data[key]='';sources[key]='none';notRead.push(CHARGING_FIELD_NAMES[key]);}
  }
  const modelData=chargingModelData(id);
  if(prev.read?.locationInVenue){data.locationInVenue=prev.locationInVenue||'';sources.locationInVenue='cache';}
  else if(modelData?.locationInVenue!==undefined){data.locationInVenue=modelData.locationInVenue;sources.locationInVenue='model';}
  else{data.locationInVenue='';sources.locationInVenue='none';notRead.push(CHARGING_FIELD_NAMES.locationInVenue);}
  data.chargers=arr(prev.chargers);
  sources.chargers=data.chargers.length?'cache':'none';
  if(!data.chargers.length)notRead.push(CHARGING_FIELD_NAMES.chargers);
  data.chargersImported=!!prev.chargersImported;
  data.allowedNetworks=[...new Set([...arr(prev.allowedNetworks),...(has(data.network)?[data.network]:[])].filter(Boolean))];
  data.allowedCosts=arr(ui.costs).length?arr(ui.costs):Object.values(CHARGING_COST_LABELS);
  data.allowedPaymentMethods=[...new Set([...arr(ui.paymentMethods),...CHARGING_KNOWN_PAYMENTS])];
  if(notRead.length)data.notRead=notRead;
  logChargingRead(id,true,sources,notRead);
  return data;
 }

 function currentChargingDataFresh(){
  const placeId=String(current?.place?.id||'');
  const prev=placeId?(chargingDataCache.get(placeId)||{}):{};

  const live={
   network: chargingFieldValue('network'),
   cost: chargingFieldValue('cost'),
   paymentMethods: chargingFieldValue('paymentMethods'),
   locationInVenue: chargingFieldValue('locationInVenue'),
   accessType: chargingFieldValue('accessType')
  };
  const sdkData=chargingSdkData(placeId);
  const modelData=chargingModelData(placeId);

  // Panelen först (samma etiketter som när WPI för in värden), sedan SDK, sist tidigare lästa
  // värden när respektive WME-flik inte längre är synlig. Med SDK gäller även ett tomt värde.
  const merged={},sources={},read={...(prev.read||{})};
  for(const key of ['network','cost','paymentMethods','locationInVenue','accessType']){
   if(has(live[key])){merged[key]=live[key];sources[key]='panel';read[key]=true;}
   else if(sdkData&&CHARGING_SDK_FIELDS.includes(key)){merged[key]=sdkData[key];sources[key]='sdk';read[key]=true;}
   else if(key==='locationInVenue'&&chargingFieldPresent('locationInVenue')){merged[key]='';sources[key]='panel';read[key]=true;}
   else if(key==='locationInVenue'&&modelData?.locationInVenue!==undefined){merged[key]=modelData.locationInVenue;sources[key]='model';read[key]=true;}
   else{merged[key]=prev[key]||'';sources[key]=read[key]?'cache':'none';}
  }

  const chargers=currentChargerRows();
  merged.chargers=chargers.length?chargers:(prev.chargers||[]);
  merged.chargersImported=chargersAreImported() || !!prev.chargersImported;
  sources.chargers=chargers.length?'panel':'none';
  const notRead=Object.keys(CHARGING_FIELD_NAMES).filter(key=>key==='chargers'?!merged.chargers.length:!read[key])
   .map(key=>CHARGING_FIELD_NAMES[key]);
  if(notRead.length)merged.notRead=notRead;

  // Lär in betalsättens etiketter när panelen och SDK visar ett enda betalsätt var.
  const chips=String(live.paymentMethods||'').split(',').map(value=>value.trim()).filter(Boolean);
  if(sdkData?.paymentCodes?.length===1&&chips.length===1&&!CHARGING_PAYMENT_LABELS[sdkData.paymentCodes[0]])
   learnChargingUi({paymentLabels:{[sdkData.paymentCodes[0]]:chips[0]}});

  const liveNetworks=chargingAllowedNetworksLive();
  merged.allowedNetworks=chargingListValues([
   ...liveNetworks,
   ...(prev.allowedNetworks||[]),
   ...(has(merged.network)?[merged.network]:[])
  ],CHARGING_LIST_MAX.networks);

  const liveCosts=chargingAllowedCostsLive();
  merged.allowedCosts=liveCosts.length?liveCosts:chargingListValues(arr(prev.allowedCosts).filter(chargingCostLabelOk),CHARGING_LIST_MAX.costs);
  if(!merged.allowedCosts.length)merged.allowedCosts=Object.values(CHARGING_COST_LABELS);

  merged.allowedPaymentMethods=chargingListValues([...chargingAllowedPaymentsLive(),...CHARGING_KNOWN_PAYMENTS],CHARGING_LIST_MAX.paymentMethods);

  if(placeId){
   chargingDataCache.set(placeId,{
    ...prev,
    ...merged,
    read,
    chargers: merged.chargers,
    allowedNetworks: merged.allowedNetworks,
    allowedCosts: merged.allowedCosts,
    allowedPaymentMethods: merged.allowedPaymentMethods
   });
   if(!merged.notRead)delete chargingDataCache.get(placeId).notRead;
   logChargingRead(placeId,false,sources,notRead);
  }
  // Panelens listor används när en laddstation granskas i bakgrunden.
  const learned={};
  const learnedCosts=liveCosts.filter(chargingCostLabelOk);
  if(learnedCosts.length)learned.costs=learnedCosts;
  const extraPayments=arr(merged.allowedPaymentMethods).filter(value=>!CHARGING_KNOWN_PAYMENTS.includes(value)&&chargingPaymentCode(value));
  if(extraPayments.length)learned.paymentMethods=chargingListValues([...arr(chargingUiStore().paymentMethods),...extraPayments],CHARGING_LIST_MAX.paymentMethods);
  if(Object.keys(learned).length)learnChargingUi(learned);

  return merged;
 }

 function currentChargingData(){
  const placeId=String(current?.place?.id||'');
  const now=performance.now();
  const hit=chargingReadCache.get(placeId);
  if(hit && now-hit.ts<600)return hit.value;

  const value=currentChargingDataFresh();
  if(placeId)chargingReadCache.set(placeId,{ts:now,value});
  return value;
 }

 function invalidateChargingReadCache(){
  const placeId=String(current?.place?.id||'');
  if(placeId)chargingReadCache.delete(placeId);
  _shadowRootsCache.ts=0;
 }

 function chargingStationTableDefs(){
  return [
   ['name','Namn'],['category','Kategori'],['street','Gatunamn'],['houseNumber','Husnummer'],['city','Ort'],
   ['description','Beskrivning'],
   ['locationInVenue','Location in venue'],
   ['network','Network'],
   ['cost','Kostnad'],
   ['paymentMethods','Betalsätt'],
   ['accessType','Access type'],
   ['chargers','Laddare'],
   ['providers','Service providers'],['website','Webbplats'],['phone','Telefon'],
   ['services','Services'],['hours','Öppettider']
  ];
 }

function currentFieldValue(r,key){
  const v=r.place||{}, a=r.address||{}, cats=r.audit?.categories||[];
  const providers=arr(v.externalProviderIds), services=uniqueServiceLabels(v.services);
  switch(key){
   case 'name': return has(v.name)?`<strong style="color:#1467a8">${esc(v.name)}</strong>`:missing();
   case 'category': return cats.length?esc(cats.join(', ')):missing();
   case 'street': {
    const x=firstName(a.streetName,a.street,a.address?.streetName,a.address?.street,v.streetName,v.address?.streetName,v.address?.street)
      || editorField(['street','street name','gata','gatunamn']);
    return has(x)?esc(x):missing();
   }
   case 'houseNumber': {
    const x=firstName(a.houseNumber,a.house_number,a.address?.houseNumber,v.houseNumber,v.address?.houseNumber)
      || strictEditorField(['house number','housenumber','husnummer'],val=>{
        const s=String(val).trim();
        return s.length<=20 && /^[0-9A-Za-zÅÄÖåäö\-\/ ]+$/.test(s) && /\d/.test(s);
      });
    return has(x)?esc(x):missing();
   }
   case 'city': {
    const x=firstName(a.cityName,a.city,a.address?.cityName,a.address?.city,a.locality,a.municipalityName,v.cityName,v.city,v.address?.cityName,v.address?.city)
      || wmeCityFromDom()
      || editorField(['city','ort','stad','locality','kommun']);
    return has(x)?esc(x):missing();
   }
   case 'phone': return has(v.phone)?esc(v.phone):missing();
   case 'website': {
    if(!has(v.url))return missing();
    const href=fullUrl(v.url);
    return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">${esc(shortWeb(v.url))}</a>`;
   }
   case 'hours': {
    const h=formatWmeOpeningHours(v.openingHours);
    return has(h)?`<span style="white-space:pre-line">${esc(h)}</span>`:missing();
   }
   case 'description': return has(v.description)?esc(v.description):missing();
   case 'locationInVenue': {
    const x=currentChargingData().locationInVenue;
    return has(x)?esc(x):missing();
   }
   case 'network': {
    const x=currentChargingData().network;
    return has(x)?esc(x):missing();
   }
   case 'cost': {
    const x=currentChargingData().cost;
    return has(x)?esc(x):missing();
   }
   case 'paymentMethods': {
    const x=currentChargingData().paymentMethods;
    return has(x)?esc(x):missing();
   }
   case 'accessType': {
    const x=currentChargingData().accessType;
    return has(x)?esc(x):missing();
   }
   case 'chargers': {
    const x=chargerSummary();
    if(!has(x))return missing();
    const imported=chargersAreImported()
     ?'<span style="display:block;color:#66717a;font-size:10px;margin-top:2px">importerad · låst</span>'
     :'';
    return `<span style="white-space:pre-line">${esc(x)}</span>${imported}`;
   }
   case 'providers': {
    if(providers.length===0)return missing();

    const details=providerTextsForDisplay(v);

    if(details.length){
     const body=esc(details.join('\n'));
     const count=providers.length>1
      ?`<span style="display:block;color:#b42318;font-size:10px;font-weight:700;margin-bottom:2px">${providers.length} registrerade</span>`
      :'';
     return `${count}<span style="white-space:pre-line">${body}</span>`;
    }

    return providers.length===1
     ?'<span title="WME rapporterar en provider men namn/adress är ännu inte läsbart">1 registrerad · uppgift laddas…</span>'
     :`<span style="color:#b42318;font-weight:700">${providers.length} registrerade · uppgifter laddas…</span>`;
   }
   case 'services': return services.length?esc(services.join(', ')):'<span style="color:#b42318;font-weight:700">tomt</span>';
   default:return '—';
  }
 }
 function normalizeServiceName(value){
  return wmeServiceByAlias.get(norm(value))?.label||'';
 }
 function serviceRawValue(value){
  return wmeServiceByAlias.get(norm(value))?.id||null;
 }
 function splitServiceValues(value){
  return [...new Set(String(value??'').split(/[\n,;|]+/).map(normalizeServiceName).filter(Boolean))];
 }
 // Alltid-services enligt profilen som saknas i WME och som AI:n varken föreslog eller tog
 // ställning mot (0.18.6). Gäller inte manuell import, som bara får bygga på inklistrad text.
 function profileServicesToAdd(r,aiProposed=[]){
  if(r?.aiSource==='manual'||!r?.ai)return [];
  const missing=profileMissingInWme(r.place);
  if(!missing.length)return [];
  const proposed=new Set(arr(aiProposed).map(serviceRawValue).filter(Boolean));
  const serviceChecks=arr(r.ai.checks).filter(check=>fieldKey(check.field)==='services');
  // Services som AI:n föreslår någonstans, även i ett förslag utan källa som inte visas, är
  // inget nej. Profilen fyller då på dem.
  const suggested=new Set();
  for(const check of serviceChecks)for(const label of splitServiceValues(check.suggestedValue)){
   const id=serviceRawValue(label);if(id)suggested.add(id);
  }
  const discussed=norm(serviceChecks.map(check=>check.explanation||'').join(' '));
  const cashOnly=/endast kontant|bara kontant|kontant ?only|cash ?only|tar (inte|ej) (emot )?kort|inga kort/i
   .test(serviceChecks.map(check=>check.explanation||'').join(' '));
  return missing.filter(id=>{
   if(proposed.has(id))return false;
   if(id==='CREDIT_CARDS'&&cashOnly)return false;
   if(suggested.has(id))return true;
   const names=wmeServices.find(([sid])=>sid===id)||[];
   // Nämner AI:n servicen utan att föreslå den har den tagit ställning mot den.
   return !names.some(name=>{const n=norm(name);return n.length>=4&&discussed.includes(n);});
  });
 }
 // Services-förslaget består av tre delar (0.18.7): det som redan finns i WME, AI:ns
 // källbelagda tillägg (aiAdded) och profilens tillägg (profileAdded). aiText är WME + AI:ns
 // tillägg och används när GPT och Gemini jämförs, så att profilen inte döljer olikheter.
 function combinedServicesProposal(r){
  const ai=aiServicesProposal(r);
  const current=uniqueServiceLabels(r.place?.services);
  const currentKeys=new Set(current.map(norm));
  const aiProposed=ai?splitServiceValues(ai.text):[];
  const aiAdded=aiProposed.filter(label=>!currentKeys.has(norm(label)));
  const add=profileServicesToAdd(r,aiProposed);
  if(!add.length)return ai?{...ai,current,aiAdded,aiText:ai.text}:null;
  const profile=serviceProfileFor(r.place);
  const labels=add.map(wpiServiceLabelById);
  const note=`Grått med +: från servicesprofilen (${profile?.name||'profil'}), kontrollera att det stämmer för platsen.`;
  if(ai){
   return {...ai,text:[...new Set([...aiProposed,...labels])].join(', '),current,aiAdded,aiText:ai.text,profileAdded:labels,
    comment:[ai.comment,note].filter(Boolean).join(' ')};
  }
  return {text:[...new Set([...current,...labels])].join(', '),sources:[],index:{type:'profile'},
   profile:true,current,aiAdded:[],aiText:current.join(', '),profileAdded:labels,comment:note};
 }
 function aiServicesProposal(r){
  const checks=arr(r.ai?.checks);
  const index=checks.findIndex(check=>{
   if(fieldKey(check.field)!=='services'||
      !['SAKNAS I WME','AVVIKER','MANUELL KONTROLL'].includes(check.status)||
      !splitServiceValues(check.suggestedValue).length)return false;
   // Verifierade avvikelser kräver en källa. AI-bedömda MK-förslag får
   // sakna källa men visas separat som osäkra förslag. Har platsen en servicesprofil
   // krävs alltid källa: profilen står för antagandena (0.18.7).
   const sourced=arr(check.sources).some(src=>/^https:\/\//i.test(src?.url||'')&&safeUrl(src.url));
   if(serviceProfileFor(r.place))return sourced;
   return check.status==='MANUELL KONTROLL'||sourced;
  });
  if(index<0)return null;

  const check=checks[index];
  const current=uniqueServiceLabels(r.place?.services);
  const proposed=splitServiceValues(check.suggestedValue);
  const inferred=check.status==='MANUELL KONTROLL';
  return {
   text:[...new Set([...current,...proposed])].join(', '),
   sources:arr(check.sources).filter(src=>/^https:\/\//i.test(src?.url||'')&&safeUrl(src.url)),
   index:{type:'check',index},
   inferred,
   comment:String(check.explanation||'').trim()||
    (inferred?'AI-bedömning utifrån verksamhetstyp – kontrollera manuellt.':'')
  };
 }

 function canonicalAllowedCategory(r,value){
  const wanted=norm(value);
  if(!wanted)return '';
  const list=arr(r?.allowedCategories);
  const exact=list.find(x=>norm(x)===wanted);
  if(exact)return exact;
  return '';
 }
 function normalizeComparable(key,value){
  const s=String(value??'').trim();
  if(key==='website')return norm(shortWeb(s).replace(/\/+$/,''));
  if(key==='phone')return norm(formatSwedishPhone(s));
  if(key==='category')return norm(s);
  if(key==='services'){
   return splitServiceValues(s).map(serviceRawValue).sort().join('|');
  }
  return norm(s);
 }
 function currentComparableValue(r,key,chargingData){
  const v=r.place||{},a=r.address||{};
  if(key==='name')return v.name??'';
  if(key==='category')return (r.audit?.categories||[]).join(', ');
  if(key==='street')return currentAddressText('street');
  if(key==='houseNumber')return currentAddressText('houseNumber');
  if(key==='city')return currentAddressText('city');
  if(key==='phone')return v.phone??'';
  if(key==='website')return v.url??'';
  if(key==='description')return v.description??'';
  if(['network','cost','paymentMethods','locationInVenue','accessType','chargers'].includes(key)){
   const d=chargingData??currentChargingData();
   if(key==='chargers')return (d.chargers||[]).map(r=>`${r.count} × ${r.plug?`${r.plug} · `:''}${r.kw} kW`).join('\n');
   return d[key]??'';
  }
  if(key==='services')return uniqueServiceLabels(v.services).join(', ');
  if(key==='hours')return formatWmeOpeningHours(v.openingHours);
  return '';
 }

 function snapshotWmeValues(context,chargingData){
  const fields=['Namn','Kategori','Gatunamn','Husnummer','Ort','Beskrivning',
   'Webbplats','Telefon','Services','Öppettider'];
  if(chargingData)fields.push('Network','Kostnad','Betalsätt','Location in venue','Access type','Chargers');
  return Object.fromEntries(fields.map(field=>[
   field,String(currentComparableValue(context,fieldKey(field),chargingData)??'')
  ]));
 }

 function sourceHostname(raw){
  try{
   let s=String(raw??'').trim();
   if(!s)return '';
   if(!/^https?:\/\//i.test(s))s='https://'+s.replace(/^www\./i,'');
   return new URL(s).hostname.toLowerCase().replace(/^www\./,'');
  }catch(_){return '';}
 }

 function officialHostnames(r){
  const hosts=new Set();
  const add=raw=>{
   const h=sourceHostname(raw);
   if(h)hosts.add(h);
  };

  add(r?.place?.url);

  // User-supplied official page hint.
  try{add(el('source-hint')?.value);}catch(_){}

  // If WME website is missing/incorrect, AI's website proposal establishes
  // the official domain for color classification.
  for(const c of r?.ai?.checks||[]){
   if(fieldKey(c.field)==='website' && has(c.suggestedValue))add(c.suggestedValue);
  }

  return [...hosts];
 }

 function sourcesAreOfficial(r,sources){
  const official=officialHostnames(r);
  if(!official.length)return false;
  return arr(sources).some(src=>{
   const h=sourceHostname(src?.url);
   if(!h)return false;
   return official.some(o=>h===o || h.endsWith('.'+o) || o.endsWith('.'+h));
  });
 }

 function sourceQualityColor(r,sources){
  if(r.ai?.sourceFetchFailed||!arr(sources).length)return '#b42318';
  return sourcesAreOfficial(r,sources)?'#166534':'#2146b5';
 }

 function sourceQualityLabel(r,sources){
  if(r.ai?.sourceFetchFailed)return 'WPI kunde inte kontrollera källsidan';
  if(!arr(sources).length)return 'Källänk saknas – kontrollera manuellt';
  if(sourcesAreOfficial(r,sources))return 'Länken matchar verksamhetens domän';
  return arr(sources).length?'Annan källa':'Källänk saknas';
 }

 function sourcesForKey(r,key){
  if(!r.ai)return [];
  if(key==='category'&&r.ai.categorySuggestion?.sources?.length)return r.ai.categorySuggestion.sources;
  if(key==='description'){
   if(r.ai.descriptionSuggestion?.sources?.length)return r.ai.descriptionSuggestion.sources;
  }
  if(key==='hours'&&r.ai.verifiedOpeningHours?.sources?.length)return r.ai.verifiedOpeningHours.sources;
  const checks=r.ai.checks||[];
  let c=checks.find(c=>fieldKey(c.field)===key&&arr(c.sources).length);
  if(!c&&['street','houseNumber','city'].includes(key))c=checks.find(c=>['adress','address'].includes(norm(c.field))&&arr(c.sources).length);
  return c?.sources||[];
 }

 function expandOpeningHourExceptions(value){
  const text=String(value??'');
  if(!text.includes('('))return text;
  const days=['mån','tis','ons','tor','fre','lör','sön'];
  const day='(?:mån(?:dag)?|tis(?:dag)?|ons(?:dag)?|tor(?:sdag)?|fre(?:dag)?|lör(?:dag)?|sön(?:dag)?)\\.?';
  const time='\\d{1,2}[:.]\\d{2}';
  const interval=time+'\\s*[–—-]\\s*'+time;
  const times=interval+'(?:\\s*,\\s*'+interval+')*';
  const exception=new RegExp('(?<![\\p{L}])('+day+')\\s*[–—-]\\s*('+day+')\\s*:?\\s*('+times+')'+
   '\\s*\\(\\s*('+day+')\\s*:?\\s*('+times+')\\s*\\)','giu');
  return text.replace(exception,(match,first,last,base,override,special,offset)=>{
   // A preceding comma can also belong to a list of days, e.g. "Mån, fre–lör".
   if(new RegExp(day+'\\s*(?:,|och|&|[–—-])\\s*$','iu').test(text.slice(0,offset)))return match;
   const start=days.indexOf(first.slice(0,3).toLowerCase());
   const end=days.indexOf(last.slice(0,3).toLowerCase());
   const overrideDay=override.slice(0,3).toLowerCase();
   const group=Array.from({length:(end-start+7)%7+1},(_,i)=>days[(start+i)%7]);
   if(!group.includes(overrideDay))return match;
   return group.map(d=>d[0].toUpperCase()+d.slice(1)+': '+(d===overrideDay?special:base)).join('\n');
  });
 }

 function splitOpeningHourRows(value){
  const day='(?:måndag|tisdag|onsdag|torsdag|fredag|lördag|söndag|mån|tis|ons|tor|fre|lör|sön)\\.?';
  // Starta en rad först när en hel daglista följs av en tid. Därmed
  // skiljs kommatecken mellan dagar från kommatecken mellan lunchintervall.
  const label=new RegExp('(?<![\\p{L}])('+day+'(?:\\s*(?:[–—-]|,|och|&)\\s*'+day+')*)\\s*:?\\s*(?=\\d{1,2}[:.]\\d{2}|hela dagen|heldag|all day|24\\s*h|24/7|stängt|closed)','giu');
  const midnight=String(value??'').replace(/([–—-]\s*)(?:24[:.]00|0{1,2}[:.]00|midnatt|midnight)\b/gi,(_,dash)=>dash+'00:00');
  const schedule=expandOpeningHourExceptions(midnight).replace(/\b0{1,2}[:.]00\s*[–—-]\s*00:00\b/g,'Hela dagen');
  return schedule.replace(/\r/g,'').replace(/\u00a0/g,' ')
   .replace(label,'\n$1: ')
   .split(/[\n;|]/).map(row=>row.replace(/^[,\s]+|[,\s]+$/g,'')).filter(Boolean)
   .flatMap(row=>{
    const match=row.match(/^([^:]+):\s*(.+)$/);
    if(!match)return [row];
    return match[1].split(/\s*(?:,|\boch\b|&)\s*/i).map(days=>days.trim()+': '+match[2]);
   });
 }

 function normalizeHoursText(value){
  const dayMap={mandag:'Mån',mand:'Mån',man:'Mån',tisdag:'Tis',tisd:'Tis',tis:'Tis',onsdag:'Ons',onsd:'Ons',ons:'Ons',torsdag:'Tor',tors:'Tor',tor:'Tor',fredag:'Fre',fred:'Fre',fre:'Fre',lordag:'Lör',lord:'Lör',lor:'Lör',sondag:'Sön',sond:'Sön',son:'Sön'};
  const order=['Mån','Tis','Ons','Tor','Fre','Lör','Sön'];
  const idxMap=Object.fromEntries(order.map((d,i)=>[d,i]));
  const rows=splitOpeningHourRows(value).filter(x=>!/\b(stängt|stangd|stängd|closed)\b/i.test(x));
  const expanded=[];
  for(const row of rows){
   const m=row.match(/^([^:]+):\s*(.+)$/);
   if(!m){expanded.push(row);continue;}
   const dayPart=m[1].trim();
   const time=m[2]
    .replace(/\s+/g,'')
    // 7:00 och 07:00 jämförs som samma tid (0.18.5).
    .replace(/(\d{1,2})[.:](\d{2})/g,(_,h,mm)=>h.padStart(2,'0')+':'+mm)
    .replace(/[—-]/g,'–');
   const parts=dayPart.split(/\s*[–—-]\s*/);
   const a=dayMap[norm(parts[0])];
   const b=parts[1]?dayMap[norm(parts[1])]:a;
   if(!a||!b){expanded.push(row);continue;}
   let ia=idxMap[a],ib=idxMap[b];
   if(ib<ia)ib+=7;
   for(let i=ia;i<=ib;i++)expanded.push(order[i%7]+':'+time);
  }
  return expanded.sort((x,y)=>order.indexOf(x.slice(0,3))-order.indexOf(y.slice(0,3))).join('|');
 }
 function okForKey(r,key){
  if(key==='providers')return arr(r.place?.externalProviderIds).length===1;
  if(!r.ai)return false;

  const checks=r.ai.checks||[];
  const sameKey=checks.filter(c=>fieldKey(c.field)===key);

  if(key==='services'&&!arr(r.place?.services).length)return false;
  if(key==='services'&&profileServicesToAdd(r,aiServicesProposal(r)?splitServiceValues(aiServicesProposal(r).text):[]).length)return false;
  if(key==='description'&&!has(currentComparableValue(r,key)))return false;
  if(sameKey.some(c=>c.status==='ÖVERENSSTÄMMER'&&
    (key!=='services'||arr(c.sources).some(src=>/^https:\/\//i.test(src?.url||'')&&safeUrl(src.url)))))return true;
  if(['street','houseNumber','city'].includes(key) &&
     checks.some(c=>['adress','address'].includes(norm(c.field))&&c.status==='ÖVERENSSTÄMMER'))return true;

  if(key==='category'&&r.ai.categorySuggestion?.text){
   const validCategory=canonicalAllowedCategory(r,r.ai.categorySuggestion.text);
   return !!validCategory && normalizeComparable(key,currentComparableValue(r,key))===normalizeComparable(key,validCategory);
  }
  if(key==='services'){
   const p=combinedServicesProposal(r);
   if(p){
    return normalizeComparable(key,currentComparableValue(r,key))===normalizeComparable(key,p.text);
   }
  }
  if(key==='hours'){
   const currentHours=normalizeHoursText(formatWmeOpeningHours(r.place?.openingHours));
   if(r.ai.verifiedOpeningHours?.value &&
      normalizeHoursText(r.ai.verifiedOpeningHours.value)===currentHours)return true;
   for(const c of sameKey){
    if(has(c.suggestedValue) && normalizeHoursText(c.suggestedValue)===currentHours)return true;
   }
  }
  return false;
 }

 function swedishWeekdayPlural(dayText){
  const d=norm(dayText);
  const map={
   man:'måndagar',mand:'måndagar',mandag:'måndagar',
   tis:'tisdagar',tisd:'tisdagar',tisdag:'tisdagar',
   ons:'onsdagar',onsd:'onsdagar',onsdag:'onsdagar',
   tor:'torsdagar',tors:'torsdagar',torsdag:'torsdagar',
   fre:'fredagar',fred:'fredagar',fredag:'fredagar',
   lor:'lördagar',lord:'lördagar',lordag:'lördagar',
   son:'söndagar',sond:'söndagar',sondag:'söndagar'
  };
  return map[d]||String(dayText).trim().toLowerCase();
 }

 function deriveAlternatingHoursNote(value){
  const lines=String(value??'')
   .replace(/\r/g,'')
   .split(/\n|;/)
   .map(s=>s.trim())
   .filter(Boolean);

  const notes=[];
  for(const raw of lines){
   const m=raw.match(/^([^:]+):\s*(.+)$/);
   if(!m)continue;
   const dayPart=m[1].trim();
   const timePart=m[2].trim();
   if(!/\b(stängt|stangd|stängd|closed)\b/i.test(timePart))continue;

   let q='';
   if(/\boj[aä]mn(?:a)?\s+veck(?:a|or)\b/i.test(dayPart) || /\budda\s+veck(?:a|or)\b/i.test(dayPart))q='udda';
   else if(/\bj[aä]mn(?:a)?\s+veck(?:a|or)\b/i.test(dayPart))q='jämna';
   else continue;

   const day=dayPart
    .replace(/\b(oj[aä]mn(?:a)?|udda|j[aä]mn(?:a)?)\s+veck(?:a|or)\b/ig,'')
    .replace(/\s+/g,' ')
    .trim();

   if(day)notes.push(`Stängt ${q} ${swedishWeekdayPlural(day)}.`);
  }
  return [...new Set(notes)].join(' ');
 }

 function openingHoursSpecialNote(r){
  const aiNote=String(r?.ai?.openingHoursNote?.text||'').trim();
  if(aiNote)return aiNote;

  // Reservväg för jämn/udda vecka även om AI inte skickat openingHoursNote.
  const vh=r?.ai?.verifiedOpeningHours?.value||'';
  return deriveAlternatingHoursNote(vh);
 }


 function sameReviewValue(key,a,b){
  if(key==='hours')return normalizeHoursText(a)===normalizeHoursText(b);
  if(key==='description')return normalizeDescriptionText(a)===normalizeDescriptionText(b);
  return normalizeComparable(key,a)===normalizeComparable(key,b);
 }

 function proposalMatchesWme(r,key,proposal){
  return !!proposal&&key!=='providers'&&sameReviewValue(key,currentComparableValue(r,key),proposal.text);
 }

 function proposalFor(r,key){
  const proposal=reviewProposalFor(r,key);
  return proposalMatchesWme(r,key,proposal)?null:proposal;
 }

 function reviewProposalFor(r,key){
  if(key==='providers'){
   const count=arr(r.place?.externalProviderIds).length;
   if(count===0)return {text:'Sök Google-länk',sources:[],index:'providerSearch'};
   return null;
  }

  if(!r.ai)return null;

  if(key==='services'){
   if(okForKey(r,key))return null;
   return combinedServicesProposal(r);
  }

  if(['network','cost','paymentMethods','locationInVenue','accessType','chargers'].includes(key)){
   if(!r.ai)return null;
   const aliases={
    network:['network','nat','natverk','operator'],
    cost:['cost','kostnad','pris'],
    paymentMethods:['paymentmethods','betalsatt','betalningssatt'],
    locationInVenue:['locationinvenue','platsilokalen','placering'],
    accessType:['accesstype','atkomsttyp','tillganglighet'],
    chargers:['chargers','laddare','laddstolpar','chargingpoints']
   }[key]||[];
   const match=r.ai.checks.map((c,i)=>({c,i})).find(x=>aliases.includes(norm(x.c.field)));
   if(match&&has(match.c.suggestedValue)&&['SAKNAS I WME','AVVIKER'].includes(match.c.status)){
    const raw=String(match.c.suggestedValue).trim();
    const value=key==='chargers'?normalizeChargerSuggestion(raw):raw;
    return {text:value,sources:match.c.sources||[],index:match.i};
   }
   return null;
  }

  if(key==='category'&&r.ai.categorySuggestion?.text){
   const validCategory=canonicalAllowedCategory(r,r.ai.categorySuggestion.text);
   if(!validCategory)return null;
   if(okForKey(r,key))return null;
   return {text:validCategory,sources:r.ai.categorySuggestion.sources||[],index:'category'};
  }

  const matching=r.ai.checks.map((c,i)=>({c,i})).find(x=>fieldKey(x.c.field)===key);

  if(key==='hours' && r.ai.verifiedOpeningHours?.value){
   const currentHours=normalizeHoursText(formatWmeOpeningHours(r.place?.openingHours));
   const simplified=normalizeLateClosingHours(simplifyAlternatingWeekHoursForWme(r.ai.verifiedOpeningHours.value));
   const verified=normalizeHoursText(simplified);
   if(!currentHours || currentHours!==verified){
    return {text:simplified,sources:r.ai.verifiedOpeningHours.sources||[],index:'verifiedHours',
     comment:openingHoursSpecialNote(r)||matching?.c?.explanation||''};
   }
   return null;
  }

  if(key==='description'){
   if(matching&&has(matching.c.suggestedValue)&&['SAKNAS I WME','AVVIKER','MANUELL KONTROLL'].includes(matching.c.status)){
    const proposed=displaySuggestion(matching.c);
    return {text:proposed,sources:matching.c.sources||[],index:matching.i,comment:matching.c.explanation||''};
   }

   if(r.ai.descriptionSuggestion?.text){
    const proposed=String(r.ai.descriptionSuggestion.text).trim();
    return {text:proposed,sources:r.ai.descriptionSuggestion.sources||[],index:'description'};
   }

   if(matching?.c?.status==='ÖVERENSSTÄMMER')return null;
   return null;
  }

  if(matching&&has(matching.c.suggestedValue)&&['SAKNAS I WME','AVVIKER','MANUELL KONTROLL'].includes(matching.c.status)){
   const currentSuffix=key==='houseNumber'?suffixedHouseNumber(currentComparableValue(r,key)):null;
   if(currentSuffix&&String(matching.c.suggestedValue).trim()===currentSuffix[1]&&!arr(matching.c.sources).length)return null;
   const value=key==='hours'
    ?normalizeLateClosingHours(simplifyAlternatingWeekHoursForWme(matching.c.suggestedValue))
    :displaySuggestion(matching.c);
   return {text:value,sources:matching.c.sources||[],index:matching.i,comment:matching.c.explanation||''};
  }
  return null;
 }
 function aiSourceLabel(key){
  return ({
   chatgpt:'ChatGPT',
   gemini:'Gemini',
   gateway:'AI',
   manual:'Manuell',
   active:'Föreslaget'
  })[key]||key;
 }

 function aiForSource(r,key){
  if(key==='active')return r?.ai||null;
  return r?.aiResults?.[key]||null;
 }

 function aiView(r,key){
  return {...r,ai:aiForSource(r,key),aiSource:key};
 }

 function activateAiSource(key){
  if(!current)return null;
  const ai=aiForSource(current,key);
  if(!ai)return null;
  current.activeAiSource=key;
  current.ai=ai;
  return ai;
 }

 function aiReportsPermanentClosure(r){
  const check=r?.ai?.checks?.find(item=>item.field==='Verksamhetsstatus');
  return /^permanent\s+stängd\b/i.test(String(check?.suggestedValue||'').trim());
 }

 function businessStatusSummary(r,label){
   const ai=r?.ai;
   if(!ai)return esc(label);
   const check=ai.checks?.find(item=>item.field==='Verksamhetsstatus');
   const state=String(check?.suggestedValue||'').trim()||
    (check?.status==='ÖVERENSSTÄMMER'?'Aktiv':check?'Osäker':'Ej kontrollerad');
   const sources=arr(check?.sources);
   const closure=/stängd|flyttad/i.test(state);
   const marker=/permanent/i.test(state)?{color:'#b91c1c',background:'#dc2626',ink:'#fff',symbol:'×'}:
    /flyttad/i.test(state)?{color:'#1d4ed8',background:'#2563eb',ink:'#fff',symbol:'→'}:
    state==='Aktiv'&&sources.length?{color:'#166534',background:'#15803d',ink:'#fff',symbol:'✓'}:
    state==='Ej kontrollerad'?{color:'#475569',background:'#64748b',ink:'#fff',symbol:'–'}:
    {color:'#854d0e',background:'#facc15',ink:'#422006',symbol:/tillfälligt/i.test(state)?'Ⅱ':'?'};
   const color=marker.color;
   const explanation=String(check?.explanation||'').trim();
   const summary=String(ai.summary||'').trim();
   const links=sources.map((source,index)=>`<a href="${esc(source.url)}" target="_blank" rel="noopener noreferrer" title="${esc(source.title||source.url)}">källa ${index+1} ↗</a>`).join(' · ');
   return `<details data-wpi-business-status="1" style="margin:0">
    <summary title="${esc(label+': '+state+' – klicka för info och källor')}" style="cursor:pointer;list-style:none;display:inline-flex;gap:6px;align-items:center"><span>${esc(label)}</span><span style="display:inline-flex;align-items:center;justify-content:center;flex:0 0 20px;width:20px;height:20px;box-sizing:border-box;border:2px solid ${color};border-radius:50%;background:${marker.background};color:${marker.ink};font:700 15px/1 Arial,sans-serif" aria-label="${esc(state)}">${marker.symbol}</span></summary>
    <div style="padding:5px 7px;border-left:3px solid ${color};background:#fafbfc;margin-top:3px">
    <b>${esc(label)}: <span style="color:${color}">${esc(state)}</span></b>
    ${explanation?`<div style="font-size:11px">${esc(explanation)}</div>`:''}
    ${summary&&summary!==explanation?`<div style="font-size:11px">${esc(summary)}</div>`:''}
    <div style="font-size:10px">${links||'Ingen källänk – kontrollera manuellt.'}</div>
    ${closure?'<small>Kontrollera källan före eventuell borttagning i WME.</small>':''}
   </div></details>`;
 }

 function comparisonTable(r){
  const defs=isChargingStation(r)
   ?chargingStationTableDefs()
   :[
     ['name','Namn'],['category','Kategori'],['street','Gatunamn'],['houseNumber','Husnummer'],['city','Ort'],
     ['description','Beskrivning'],['providers','Service providers'],['website','Webbplats'],['phone','Telefon'],
     ['services','Services'],['hours','Öppettider']
    ];

  const editing=wmeEditActive(r);
  const sourceOrder=['chatgpt','gemini','gateway','manual'];
  const aiCols=sourceOrder
   .filter(key=>!!r?.aiResults?.[key])
   .map(key=>({key,label:aiSourceLabel(key),view:aiView(r,key)}));

  // Compatibility with old/imported state that only has current.ai.
  if(!aiCols.length && r?.ai){
   aiCols.push({key:'active',label:'Föreslaget',view:aiView(r,'active')});
  }
  for(const col of aiCols)col.closed=aiReportsPermanentClosure(col.view);
  const skipped=skipFieldsFor(r);
  const columnKeys=new Map(aiCols.map(c=>[c.key,applicableProposalKeys(c.view)]));
  const selectable=new Set(editing?[]:[...columnKeys.values()].flat());

  const compareEnabled=aiCols.some(c=>c.key==='chatgpt')&&aiCols.some(c=>c.key==='gemini');
  // Fältkolumnen breddas när kryssrutor visas, så att fältnamnen inte radbryts (0.18.6).
  const columnParts=[selectable.size?'94px':'82px',aiCols.length>1?'minmax(0,.72fr)':'minmax(0,1fr)'];
  for(const col of aiCols){
   if(compareEnabled&&col.key==='gemini')columnParts.push('22px');
   columnParts.push(aiCols.length>1?'minmax(0,1.14fr)':'minmax(0,1fr)');
  }
  const cols=columnParts.join(' ');
  const beforeAiColumn=(col,html='')=>compareEnabled&&col.key==='gemini'
   ?`<div style="border-left:1px solid #c8d0d4;display:flex;align-items:center;justify-content:center;min-width:0">${html}</div>`
   :'';

  const header=`<div style="display:grid;grid-template-columns:${cols};border-bottom:1px solid #9aa7b0;align-items:stretch">
    <div></div>
    <div style="padding:4px 5px;border-left:1px solid #c8d0d4;font-weight:700">WME</div>
    ${aiCols.map(c=>`${beforeAiColumn(c,'<span title="Jämförelse mellan GPT och Gemini" style="color:#59666e;font-weight:700">↔</span>')}<div class="wpi-ai-column ${c.closed?'wpi-ai-closed-header':''}" style="border-left:1px solid #c8d0d4;font-weight:700">${businessStatusSummary(c.view,c.label)}</div>`).join('')}
   </div>`;

  const cellFor=(view,key,sourceKey)=>{
   const candidate=reviewProposalFor(view,key);
   const matches=proposalMatchesWme(view,key,candidate);
   const p=matches?null:candidate;
   const isOk=matches||okForKey(view,key);
   const manual=view.ai?.checks?.find(check=>check.status==='MANUELL KONTROLL'&&fieldKey(check.field)===key);
   const okSources=matches?candidate.sources:sourcesForKey(view,key);
   const okSrc=okSources?.[0]?.url?` <a href="${esc(okSources[0].url)}" target="_blank" rel="noopener noreferrer" title="Öppna källa" style="text-decoration:none">↗</a>`:'';
   const localProviderOk=key==='providers'&&isOk;
   const okColor=localProviderOk?'#166534':sourceQualityColor(view,okSources);
   const okLabel=localProviderOk?'Kontrollerat mot WME:s service provider-data':sourceQualityLabel(view,okSources);
   let proposal=isOk?`<span style="color:${okColor};font-weight:700" title="${okLabel}">✓ OK</span>${okSrc}`:'—';

   if(key==='services'&&!isOk&&!p){
    proposal='<span style="color:#8b6516">Inga verifierade förslag</span>';
   }
   if(!isOk && key==='category' && view.ai?.categorySuggestion?.text && !canonicalAllowedCategory(view,view.ai.categorySuggestion.text)){
    proposal='<span style="color:#8b6516;font-weight:600">ogiltig WME-kategori</span>';
   }
   if(!isOk&&!p&&key==='description'&&!has(currentComparableValue(view,key))){
    proposal='<span style="color:#b42318;font-weight:600">ej verifierat</span>';
   }
   if(!isOk&&!p&&(key==='website'||key==='houseNumber'||(key==='hours'&&!view.ai?.verifiedOpeningHours?.value))&&
      view.ai?.checks?.some(c=>fieldKey(c.field)===key&&['KAN INTE VERIFIERAS','MANUELL KONTROLL'].includes(c.status))){
    proposal='<span style="color:#b42318;font-weight:600">ej verifierat</span>';
   }
   if(!isOk && key==='chargers' && !p){
    const chargerCheck=view.ai?.checks?.find(c=>fieldKey(c.field)==='chargers');
    if(chargerCheck && ['KAN INTE VERIFIERAS','MANUELL KONTROLL'].includes(chargerCheck.status)){
     proposal='<span style="color:#b42318;font-weight:600">ej verifierat</span>';
    }else if(!chargerCheck){
     proposal='<span style="color:#8b6516;font-weight:600">AI saknar kontroll</span>';
    }
   }

   if(!isOk&&!p&&manual?.explanation){
    const links=arr(manual.sources).map((source,index)=>`<a href="${esc(source.url)}" target="_blank" rel="noopener noreferrer" title="${esc(source.title)}">källa ${index+1} ↗</a>`);
    proposal=`<details><summary style="cursor:pointer;color:#854d0e">Manuell kontroll</summary><div>${esc(manual.explanation)}</div>${links.join(' · ')}</details>`;
   }
   // Förklaringen till ett fält som inte kunde verifieras visas bakom ⓘ vid fältet. Förut stod
   // den bara i listan "att kontrollera manuellt" under tabellen, som togs bort i 0.17.30.
   const unverified=!isOk&&!p&&!manual?.explanation?view.ai?.checks?.find(check=>fieldKey(check.field)===key&&
    ['KAN INTE VERIFIERAS','AVVIKER','SAKNAS I WME'].includes(check.status)&&String(check.explanation||'').trim()):null;
   if(unverified){
    const comment=String(unverified.explanation).trim();
    proposal=`<div data-wpi-proposal="1"><div style="display:flex;align-items:flex-start;gap:3px;line-height:1.2">${proposal}<button type="button" data-wpi-comment-toggle="1" title="Visa kommentar: ${esc(comment)}" aria-label="Visa kommentar" style="border:0;background:transparent;padding:0;margin:0;font-size:12px;line-height:1.1;cursor:pointer">ⓘ</button></div><div data-wpi-comment-box hidden style="margin-top:3px;padding:4px;border-left:3px solid #b7791f;background:#fff8e6;color:#5f4700;font-size:10px">${esc(comment)}</div></div>`;
   }
   if(p){
    const src=p.sources?.[0]?.url?`<a href="${esc(p.sources[0].url)}" target="_blank" rel="noopener noreferrer" title="Öppna källa" style="text-decoration:none;flex:0 0 auto">↗</a>`:'';
    const copyButton=p.index==='providerSearch'?'':`<button type="button" data-wpi-copy-proposal="${esc(key)}" data-wpi-source="${esc(sourceKey)}" title="Kopiera värde" aria-label="Kopiera värde" style="border:0;background:transparent;padding:0;margin:0;font-size:12px;line-height:1.1;cursor:pointer">⧉</button>`;
    const comment=String(p.comment||'').trim();
    const commentButton=comment?`<button type="button" data-wpi-comment-toggle="1" title="Visa kommentar och osäkerhet: ${esc(comment)}" aria-label="Visa kommentar och osäkerhet" style="border:0;background:transparent;padding:0;margin:0;font-size:12px;line-height:1.1;cursor:pointer">ⓘ</button>`:'';
    const chargerLocked=key==='chargers'&&chargersAreImported();
    const writeButton=key==='chargers'
      ?(chargerLocked?'':`<button type="button" data-wpi-write="chargers" data-wpi-source="${esc(sourceKey)}" title="Lägg in laddare i WME:s Add charger-formulär och tryck formulärets interna Spara" aria-label="Lägg in laddare" style="border:0;background:transparent;padding:0;margin:0;font-size:12px;line-height:1.1;cursor:pointer">✎</button>`)
      :(()=>{
        const fill=wmeEditActive()&&wmeEditable(key);
        const title=fill?'Fyll i förslaget i redigeringen':'Lägg in i WME – spara sedan i WME';
        return `<button type="button" data-wpi-write="${esc(key)}" data-wpi-source="${esc(sourceKey)}" title="${title}" aria-label="${title}" style="border:0;background:transparent;padding:0;margin:0;font-size:12px;line-height:1.1;cursor:pointer">✎</button>`;
       })();
    const warn=chargerLocked
      ?`<span title="Importerade chargers är låsta i WME" style="color:#66717a;font-size:10px">låst</span>`
      :'';
    const proposalColor=p.inferred?'#a65f00':sourceQualityColor(view,p.sources||[]);
    const aiQuality=p.inferred
     ?'AI-bedömt serviceförslag – kontrollera manuellt'
     :sourceQualityLabel(view,p.sources||[]);
    const proposalQuality=p.profile
     ?'Grått med +: från servicesprofilen – kontrollera att det stämmer för platsen'
     :p.profileAdded?.length
     ?aiQuality+'\nGrått med +: från servicesprofilen – kontrollera att det stämmer för platsen'
     :aiQuality;
    let displayText=p.text;
    if(key==='hours'){
     try{
      const hours=parseHoursForWme(p.text);
      if(hours.length)displayText=formatWmeOpeningHours(hours);
     }catch{} // Behåll originalet om en särskild tidsuppgift inte kan tolkas.
    }
    // Services (0.18.7): WME:s services neutralt, AI:ns tillägg i källans färg och profilens
    // tillägg på en egen rad i grått med +.
    const servicesText=()=>{
     const first=[
      ...arr(p.current).map(label=>`<span style="font-weight:400;color:#33414a">${esc(label)}</span>`),
      ...arr(p.aiAdded).map(label=>`<span style="font-weight:600;color:${proposalColor}">${esc(label)}</span>`)
     ].join(', ');
     const plus=arr(p.profileAdded).length
      ?`<span data-wpi-profile-services="1" style="display:block;color:#66717a;font-weight:400">+ ${esc(p.profileAdded.join(', '))}</span>`
      :'';
     return `<span title="${esc(proposalQuality)}" style="min-width:0">${first?`<span style="display:block">${first}</span>`:''}${plus}</span>`;
    };
    const proposalText=key==='services'&&Array.isArray(p.current)?servicesText():key==='description'
     // Hovring visar källtyp och hela texten, klick fäller ut och ihop (0.18.6). "visa mer"
     // visas när texten faktiskt är avklippt, oavsett längd; det mäts efter att panelen ritats.
     ?`<span style="min-width:0;flex:1 1 auto"><span class="wpi-desc-clamp" data-wpi-desc-text="1" title="${esc(proposalQuality+'\n\n'+String(p.text||''))}" style="font-weight:600;color:${proposalColor}">${esc(p.text)}</span><button type="button" class="wpi-desc-toggle" data-wpi-desc-toggle="1" hidden>visa mer</button></span>`
     :`<span title="${proposalQuality}" style="white-space:pre-line;font-weight:600;color:${proposalColor};min-width:0">${esc(displayText)}</span>`;
    proposal=`<div data-wpi-proposal="1"><div style="display:flex;${key==='hours'?'flex-direction:column;':''}align-items:flex-start;gap:3px;line-height:1.2">
      ${proposalText}
      <span style="display:inline-flex;align-items:flex-start;gap:2px;flex:0 0 auto">${src}${copyButton}${writeButton}${commentButton}${warn}</span>
     </div>${comment?`<div data-wpi-comment-box hidden style="margin-top:3px;padding:4px;border-left:3px solid #b7791f;background:#fff8e6;color:#5f4700;font-size:10px">${esc(comment)}</div>`:''}</div>`;
    // Under värdet, så att GPT:s och Geminis värden står på samma höjd i tabellen.
    // För Services gäller Manuell kontroll bara när AI:ns eget tillägg visas.
    if(manual&&!(key==='services'&&!arr(p.aiAdded).length))proposal+='<small style="display:block;color:#854d0e;margin-top:2px">Manuell kontroll</small>';
   }
   return proposal;
  };

  const comparisonValue=(view,key)=>{
   const candidate=reviewProposalFor(view,key);
   // Services jämförs på AI:ns egna fynd, utan profilens tillägg (0.18.7).
   if(key==='services'&&candidate&&candidate.aiText!==undefined)return candidate.aiText;
   if(candidate&&candidate.index!=='providerSearch'){
    return proposalMatchesWme(view,key,candidate)
     ?currentComparableValue(view,key)
     :candidate.text;
   }
   return okForKey(view,key)?currentComparableValue(view,key):null;
  };

  const comparisonMarker=key=>{
   if(!compareEnabled)return '';
   const gpt=aiCols.find(c=>c.key==='chatgpt');
   const gemini=aiCols.find(c=>c.key==='gemini');
   const left=comparisonValue(gpt.view,key),right=comparisonValue(gemini.view,key);
   if(left===null||right===null||left===undefined||right===undefined){
    return '<span title="Uppgiften kan inte jämföras" style="color:#7b8790;font-weight:700">–</span>';
   }
   const same=sameReviewValue(key,left,right);
   return same
    ?'<span title="GPT och Gemini anger samma uppgift" style="color:#15803d;font-weight:800;font-size:14px">=</span>'
    :'<span title="GPT och Gemini anger olika uppgifter" style="color:#c26a00;font-weight:800;font-size:14px">≠</span>';
  };

  const labelCell=(key,label)=>{
   if(!selectable.has(key))return `<div style="padding:4px 4px 4px 0;font-weight:600;line-height:1.18">${esc(label)}</div>`;
   const off=skipped.has(key);
   // Rutan står högerjusterad, så att fältnamnen förblir vänsterställda i en rak kolumn.
   return `<label style="padding:4px 4px 4px 0;font-weight:600;line-height:1.18;display:flex;gap:3px;align-items:flex-start;justify-content:space-between;cursor:pointer" title="${off?'Hoppas över vid Alla → WME. Kryssa i för att ta med fältet.':'Bocka ur för att hoppa över fältet vid Alla → WME.'}"><span style="min-width:0;${off?'text-decoration:line-through;color:#7b8790':''}">${esc(label)}</span><input type="checkbox" data-wpi-skip-field="${esc(key)}" ${off?'':'checked'} style="margin:1px 0 0;flex:0 0 auto;width:12px;height:12px"></label>`;
  };
  // Adressrader där någon AI föreslår ett annat värde än WME, och service providers med en
  // annan adress än WME, får ljusröd bakgrund (0.18.7).
  const ADDRESS_DIFF_BG='#fde8e8';
  const addressDiff=key=>['street','houseNumber','city'].includes(key)&&aiCols.some(c=>{
   const proposal=proposalFor(c.view,key);
   return !!proposal&&has(proposal.text)&&proposal.index!=='providerSearch';
  });
  const providerDiff=defs.some(([key])=>key==='providers')?providerAddressDifferences(r):{differs:false,notes:[]};
  const rowBackground=key=>addressDiff(key)?`;background:${ADDRESS_DIFF_BG}`:skipped.has(key)&&selectable.has(key)?';background:#f4f5f6':'';
  const wmeCellExtra=key=>{
   if(key==='providers'&&providerDiff.differs)return ` title="${esc('Adressen skiljer sig från WME:\n'+providerDiff.notes.join('\n'))}" data-wpi-address-diff="providers"`;
   if(key==='providers'&&providerDiff.notes.length)return ` title="${esc(providerDiff.notes.join('\n'))}"`;
   if(addressDiff(key))return ' title="AI föreslår en annan adress än WME – kontrollera om platsen har flyttat eller ligger fel" data-wpi-address-diff="row"';
   return '';
  };
  const rows=defs.map(([key,label])=>`
   <div style="display:grid;grid-template-columns:${cols};border-bottom:1px solid #c8d0d4;align-items:stretch${rowBackground(key)}">
    ${labelCell(key,label)}
    <div${wmeCellExtra(key)} style="padding:${editing&&wmeEditable(key)?'2px 3px':'4px 5px'};border-left:1px solid #c8d0d4;line-height:1.18;min-width:0;overflow-wrap:anywhere${key==='providers'&&providerDiff.differs?`;background:${ADDRESS_DIFF_BG}`:''}">${editing&&wmeEditable(key)?wmeEditInput(r,key,label):currentFieldValue(r,key)}</div>
    ${aiCols.map(c=>`${beforeAiColumn(c,comparisonMarker(key))}<div class="wpi-ai-column ${c.closed?'wpi-ai-closed-cell':''}" ${c.closed?'title="AI anger permanent stängd – kontrollera verksamhetsstatus före inläggning"':''} style="border-left:1px solid #c8d0d4;line-height:1.18${skipped.has(key)&&selectable.has(key)?';opacity:.45':''}">${cellFor(c.view,key,c.key)}</div>`).join('')}
   </div>`).join('');

  const origin=isChargingStation(r)&&r.place?.id?chargingOrigin(r.place.id):null;
  const originLine=origin?`<div data-wpi-charging-origin style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:4px 5px;border-bottom:1px solid #c8d0d4;font-size:11px;line-height:1.3">
    <b>Skapad av</b> <span style="overflow-wrap:anywhere">${esc(origin.createdBy||(origin.createdId?'användar-id '+origin.createdId:'okänd'))}${origin.createdOn?` · ${esc(origin.createdOn)}`:''}</span>
    ${chargingOriginPill(origin)}</div>`:'';
  const positionBlock=isChargingStation(r)&&r.place?.id?chargingPositionBlock(r):'';
  const reportBlock=isChargingStation(r)&&r.place?.id?chargerReportBlock(r):'';

  return `<div style="border-top:1px solid #c8d0d4;margin-top:7px;padding-top:2px">
    ${originLine}${positionBlock}${reportBlock}${header}${rows}
    <div style="display:grid;grid-template-columns:${cols};gap:0;padding-top:5px">
     <div></div>
     <div class="wpi-ai-column">${editing
      ?'<div style="display:flex;gap:4px;flex-wrap:wrap"><button type="button" data-wpi-edit-apply title="Lägg in de ändrade fälten i WME – spara sedan i WME" aria-label="Lägg in de ändrade fälten i WME">→ WME</button><button type="button" data-wpi-edit-cancel>Avbryt</button></div>'
      :'<button type="button" data-wpi-edit title="Redigera alla WME-fält på en gång">Redigera</button>'}</div>
     ${aiCols.map(c=>{
      const keys=columnKeys.get(c.key)||[];
      const chosen=keys.filter(key=>!skipped.has(key));
      const partial=chosen.length<keys.length;
      // Kortare knapptexter (0.18.15). Hela texten visas vid hovring och läses upp av skärmläsare.
      const text=partial?`Valda (${chosen.length}) → WME`:'Alla → WME';
      const full=(partial?`Lägg in valda förslag (${chosen.length})`:'Lägg in alla förslag')+' från '+c.label+' i WME – spara sedan i WME';
      const title=c.closed?'AI anger permanent stängd – kontrollera verksamhetsstatus före inläggning. '+full:full;
      return `${beforeAiColumn(c)}<div class="wpi-ai-column ${c.closed?'wpi-ai-closed-cell':''}"><button type="button" data-wpi-apply-source="${esc(c.key)}" ${partial&&!chosen.length?'disabled':''} title="${esc(title)}" aria-label="${esc(full)}">${esc(text)}</button></div>`;
     }).join('')}
    </div>
    <details style="font-size:10px;margin-top:5px;color:#59666e">
     <summary style="cursor:pointer">Symbolförklaring och färger</summary>
     <div style="margin:4px 0;line-height:1.5">↗ Öppna källa · ⧉ Kopiera värde<br>✎ Lägg in i WME – spara sedan i WME<br>ⓘ Visa kommentar och osäkerhet</div>
     ${compareEnabled?'<div><b style="color:#15803d">=</b> samma uppgift · <b style="color:#c26a00">≠</b> olika uppgift · <b>–</b> kan inte jämföras</div>':''}
     Källmarkering: <span style="color:#166534;font-weight:700">grön = officiell webbplats</span> ·
     <span style="color:#2146b5;font-weight:700">blå = annan extern källa</span> ·
     <span style="color:#b42318;font-weight:700">röd = saknad eller obekräftad källa</span>
     ${aiCols.some(c=>c.closed)?'<div style="color:#b91c1c;font-weight:700">Röd kolumn = AI anger permanent stängd.</div>':''}
    </details>
    ${editing?`<div style="margin-top:5px;font-size:10px;color:#59666e;line-height:1.4">Redigering: ändrade fält är blå. Bara de läggs in, och du sparar sedan i WME. ✎ vid ett AI-förslag fyller i fältet.<br>Öppettider: ${esc(WPI_EDIT_HINTS.hours)}. Services: ${esc(WPI_EDIT_HINTS.services)}.</div>
    <datalist id="wpi-edit-categories">${(r.allowedCategories||[]).map(c=>`<option value="${esc(c)}">`).join('')}</datalist>`:''}
   </div>`;
 }

 function fullUrl(value){
  let s=String(value??'').trim();
  if(!s)return '';
  if(!/^https?:\/\//i.test(s))s='https://'+s.replace(/^www\./i,'');
  return s;
 }

 function simplifyAlternatingWeekHoursForWme(value){
  const lines=splitOpeningHourRows(value);

  const out=[];
  const seen=new Set();

  for(const raw of lines){
   // Exempel:
   // "Fre jämn vecka: 08:00–13:00"
   // "Fredag ojämn vecka: Stängt"
   const m=raw.match(/^([^:]+):\s*(.+)$/);
   if(!m){out.push(raw);continue;}

   let dayPart=m[1].trim();
   const timePart=m[2].trim();

   const hasWeekQualifier=/\b(j[aä]mn(?:a)?|oj[aä]mn(?:a)?|udda|varannan)\b.*\bveck(?:a|or)\b/i.test(dayPart);
   if(!hasWeekQualifier){
    out.push(raw);
    continue;
   }

   // Ta bort veckovillkoret och behåll veckodagen.
   dayPart=dayPart
    .replace(/\b(j[aä]mn(?:a)?|oj[aä]mn(?:a)?|udda)\s+veck(?:a|or)\b/ig,'')
    .replace(/\bvarannan\s+veck(?:a|or)\b/ig,'')
    .replace(/\s+/g,' ')
    .trim();

   // Om denna variant är stängd: ignorera den.
   if(/\b(stängt|stangd|stängd|closed)\b/i.test(timePart))continue;

   const line=`${dayPart}: ${timePart}`;
   const key=norm(line);
   if(!seen.has(key)){
    seen.add(key);
    out.push(line);
   }
  }

  return out.join('\n');
 }

 function hoursAreWmeCompatible(value){
  // Växlande veckor förenklas enligt svensk WPI-regel:
  // en öppen variant gäller som vanlig veckotid, stängda varianter ignoreras.
  return has(simplifyAlternatingWeekHoursForWme(value));
 }
 // WPI stödjer flera intervall per dag. Exempel:
 // "Mån–fre: 07:00–12:00, 13:00–17:00"
 // blir två separata WME openingHours-poster för samma vardagar.
 function parseHoursForWme(value){
  const raw=String(value??'')
   .replace(/\r/g,'')
   .replace(/\u00a0/g,' ')
   .trim();
  if(!raw)return [];

  const dayOrder=['mån','tis','ons','tor','fre','lör','sön'];
  // WME SDK OpeningHour.days: 0=söndag, 1=måndag, ... 6=lördag.
  const dayMap={
   'mån':1,'måndag':1,
   'tis':2,'tisdag':2,
   'ons':3,'onsdag':3,
   'tor':4,'torsdag':4,
   'fre':5,'fredag':5,
   'lör':6,'lördag':6,
   'sön':0,'söndag':0
  };

  const normDay=s=>String(s||'')
   .trim()
   .toLowerCase()
   .replace(/\.$/,'')
   .replace(/–|—/g,'-');

  const expandDays=label=>{
   const s=normDay(label);

   // comma separated day groups are allowed too
   if(s.includes(',')){
    return [...new Set(s.split(',').flatMap(expandDays))];
   }

   if(s.includes('-')){
    const [a0,b0]=s.split('-').map(x=>x.trim());
    const a=dayOrder.indexOf(a0.slice(0,3));
    const b=dayOrder.indexOf(b0.slice(0,3));
    if(a<0||b<0)throw Error('Kan inte tolka dagintervallet: '+label);

    const out=[];
    let i=a;
    for(let guard=0;guard<7;guard++){
     out.push(dayMap[dayOrder[i]]);
     if(i===b)break;
     i=(i+1)%7;
    }
    return out;
   }

   const key=s.slice(0,3);
   if(!(key in dayMap))throw Error('Kan inte tolka dagen: '+label);
   return [dayMap[key]];
  };

  const cleanTime=t=>String(t||'').trim().replace('.',':');

  const rows=[];
  const lines=splitOpeningHourRows(raw);

  if(lines.some(line=>/[()]/.test(line)))throw Error('Otydligt undantag i öppettiderna. Kontrollera dagarna och ange tiderna separat.');
  for(const line of lines){
   const m=line.match(/^([^:]+):\s*(.+)$/);
   if(!m)throw Error('Kan inte tolka öppettidsraden: '+line);

   const days=expandDays(m[1]);
   const rhs=m[2].trim();

   const allDay=/^(hela dagen|heldag|all day|24\s*h|24\/7)$/i.test(rhs) ||
    /^00:00\s*[–—-]\s*(24:00|00:00)$/i.test(rhs);

   if(allDay){
    rows.push({
     days,
     fromHour:'00:00',
     toHour:'00:00'
    });
    continue;
   }

   // Supports multiple intervals on the same day, separated by comma.
   const intervals=rhs.split(/\s*,\s*/).filter(Boolean);

   for(const interval of intervals){
    const tm=interval.match(/^(\d{1,2}[:.]\d{2})\s*[–—-]\s*(\d{1,2}[:.]\d{2}|sent|late)$/i);
    if(!tm)throw Error('Kan inte tolka tiden: '+line);

    let fromHour=cleanTime(tm[1]);
    let toHour=/^(sent|late)$/i.test(tm[2]) ? '23:59' : cleanTime(tm[2]);

    const valid=t=>{
     const mm=t.match(/^(\d{1,2}):(\d{2})$/);
     if(!mm)return false;
     const h=Number(mm[1]), min=Number(mm[2]);
     return h>=0 && h<=24 && min>=0 && min<=59;
    };

    if(!valid(fromHour)||!valid(toHour))
     throw Error('Kan inte tolka tiden: '+line);

    // Normalize one-digit hour.
    fromHour=fromHour.replace(/^(\d):/,'0$1:');
    toHour=toHour.replace(/^(\d):/,'0$1:');

    rows.push({days,fromHour,toHour});
   }
  }

  return rows;
 }
 function categoryIdFromText(value){
  const wanted=norm(value);
  if(!wanted)return null;
  const entries=[...look.entries()];
  let exact=entries.find(([id,label])=>norm(label)===wanted||norm(id)===wanted);
  if(exact)return exact[0];
  const parts=String(value).split(/[,;/]/).map(x=>norm(x)).filter(Boolean);
  if(parts.length){
   exact=entries.find(([id,label])=>parts.includes(norm(label))||parts.includes(norm(id)));
   if(exact)return exact[0];
  }
  const fuzzy=entries.filter(([id,label])=>norm(label).includes(wanted)||wanted.includes(norm(label)));
  return fuzzy.length===1?fuzzy[0][0]:null;
 }
 function currentAddressText(key,context=current,readEditor=true){
  const a=context?.address||{},v=context?.place||{};
  if(key==='city')return firstName(a.cityName,a.city,a.address?.cityName,a.address?.city,a.locality,a.municipalityName,v.cityName,v.city,v.address?.cityName,v.address?.city)||(readEditor?(wmeCityFromDom()||editorField(['city','ort','stad','locality','kommun'])):'');
  if(key==='street')return firstName(a.streetName,a.street,a.address?.streetName,a.address?.street,v.streetName,v.address?.streetName,v.address?.street)||(readEditor?(editorField(['street','street name','gata','gatunamn'])):'');
  if(key==='houseNumber')return firstName(a.houseNumber,a.house_number,a.address?.houseNumber,v.houseNumber,v.address?.houseNumber)||(readEditor?(strictEditorField(['house number','housenumber','husnummer'],val=>{const s=String(val).trim();return s.length<=20&&/^[0-9A-Za-zÅÄÖåäö\-\/ ]+$/.test(s)&&/\d/.test(s);})):'');
  return '';
 }
 function proposalTextForKey(key){
  const p=proposalFor(current,key);
  return p?String(p.text??'').trim():'';
 }

 function serviceLabelCandidates(){
  return [...document.querySelectorAll('label,span,div')].filter(el=>{
   if(el.closest?.('#wpi-se-panel'))return false;
   const t=cleanUiValue(el.textContent);
   return t && t.length<80;
  });
 }
 function findWmeServiceControl(label){
    const wanted=serviceRawValue(label);
  if(!wanted)return null;

  // Match the WME service even when the editor uses another language.
  for(const el of serviceLabelCandidates()){
   const txt=cleanUiValue(el.textContent);
   if(serviceRawValue(txt)!==wanted)continue;

   if(el.tagName==='LABEL'){
    const forId=el.getAttribute('for');
    if(forId){
     try{
      const cb=document.getElementById(forId);
      if(cb?.matches?.('input[type="checkbox"]'))return {checkbox:cb,label:el};
     }catch(_){}
    }
    const inside=el.querySelector?.('input[type="checkbox"]');
    if(inside)return {checkbox:inside,label:el};
   }

   let p=el;
   for(let i=0;p&&i<4;i++,p=p.parentElement){
    const cb=p.querySelector?.('input[type="checkbox"]');
    if(cb)return {checkbox:cb,label:el};
   }
  }

  // 2. Search native checkboxes and infer their visible label/container text.
  for(const cb of [...document.querySelectorAll('input[type="checkbox"]')]){
   if(cb.closest?.('#wpi-se-panel'))continue;
   const texts=[];
   if(cb.id){
    try{
     const lab=document.querySelector(`label[for="${CSS.escape(cb.id)}"]`);
     if(lab)texts.push(cleanUiValue(lab.textContent));
    }catch(_){}
   }
   let p=cb.parentElement;
   for(let i=0;p&&i<3;i++,p=p.parentElement){
    const lab=p.querySelector?.(':scope > label');
    if(lab)texts.push(cleanUiValue(lab.textContent));
    if(p.children?.length<=4)texts.push(cleanUiValue(p.textContent));
   }
   if(texts.some(t=>serviceRawValue(t)===wanted))return {checkbox:cb,label:null};
  }

  return null;
 }
 function nativeSetChecked(cb,checked){
  const desc=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'checked');
  if(desc?.set)desc.set.call(cb,checked);
  else cb.checked=checked;
  cb.dispatchEvent(new Event('input',{bubbles:true}));
  cb.dispatchEvent(new Event('change',{bubbles:true}));
 }
 function findExactWmeServiceCheckbox(label){
  const raw=serviceRawValue(label);
  if(!raw)return null;
  return document.querySelector(`input[type="checkbox"][name="services"][value="${CSS.escape(raw)}"]`);
 }
 function setExactWmeServices(labels){
  const wanted=labels.map(normalizeServiceName).filter(Boolean);
  if(!wanted.length)throw Error('Inga giltiga WME-services att lägga in.');
  const missing=[];
  for(const label of wanted){
   const cb=findExactWmeServiceCheckbox(label)||findWmeServiceControl(label)?.checkbox;
   if(!cb){missing.push(label);continue;}
   if(!cb.checked){
    cb.click();
    // Verify; fallback to native checked + events if WME ignored click()
    if(!cb.checked){
     const desc=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'checked');
     if(desc?.set)desc.set.call(cb,true); else cb.checked=true;
     cb.dispatchEvent(new Event('input',{bubbles:true}));
     cb.dispatchEvent(new Event('change',{bubbles:true}));
    }
   }
  }
  if(missing.length)throw Error('Hittade inte WME-service: '+missing.join(', '));
  return true;
 }

 // En plats utan någon adress i WME saknar län och land. Före 0.18.3 kunde WPI då inte lägga
 // in gata, husnummer eller ort ("WME-adressen saknar stateId"). Nu används kartområdets
 // län och land, samma som WME föreslår för en ny plats.
 function rawAddressBase(){
  const venueId=String(current?.place?.id||'');
  if(!venueId)throw Error('Ingen plats markerad.');
  const addr=sdk.DataModel.Venues.getAddress({venueId});
  const known=value=>value!==undefined&&value!==null&&value!=='';
  let stateId=addr?.state?.id;
  let countryId=addr?.country?.id;
  if(known(stateId)&&known(countryId))return {venueId,addr,stateId,countryId};
  const fallback={};
  if(!known(countryId)){
   try{countryId=sdk.DataModel.Countries.getTopCountry()?.id;}catch(_){}
   if(known(countryId))fallback.country='top';
  }
  if(!known(stateId)){
   try{stateId=sdk.DataModel.States.getTopState()?.id;}catch(_){}
   if(known(stateId))fallback.state='top';
   else if(known(countryId)){
    // Ett land utan egna län har bara ett standardlän i WME.
    let states=[];
    try{states=arr(sdk.DataModel.States.getAll()).filter(state=>String(state?.countryId??state?.country?.id)===String(countryId));}catch(_){}
    if(states.length===1){stateId=states[0].id;fallback.state='only';}
   }
  }
  wpiDiag('address-base-fallback',{...fallback,state:known(stateId),country:known(countryId)});
  if(!known(stateId)||!known(countryId))
   throw Error('Platsen saknar adress i WME och WPI hittade inget län eller land för kartområdet. Lägg in orten i WME först.');
  return {venueId,addr,stateId,countryId};
 }

 function venueCategoryIds(place){
  return arr(place?.categories).map(value=>{
   if(value&&typeof value==='object')return value.id??value.categoryId??value.value??'';
   return value;
  }).map(String).map(x=>x.trim()).filter(Boolean);
 }

 function updatePrimaryCategory(venueId,categoryId){
  if(selectedVenueId()!==venueId)throw Error('Markera platsen i WME innan du ändrar kategorin.');
  const venue=sdk.DataModel.Venues.getById({venueId});
  if(!Array.isArray(venue?.categories))throw Error('Platsens befintliga kategorier kunde inte läsas.');
  const ids=venueCategoryIds(venue);
  if(ids.length!==venue.categories.length||venue.categories.some(id=>id==null))
   throw Error('Platsens befintliga kategorier kunde inte tolkas.');
  const categories=[categoryId,...ids.slice(1).filter(id=>id!==String(categoryId))];
  sdk.DataModel.Venues.updateVenue({venueId,categories});
 }

 function finiteCoordinate(value,label,min,max){
  const normalized=String(value??'').trim().replace(',','.');
  if(!normalized)throw Error(label+' saknas.');
  const number=Number(normalized);
  if(!Number.isFinite(number)||number<min||number>max)throw Error(label+' är ogiltig.');
  return number;
 }

 function parsedCoordinatePair(value){
  const match=String(value??'').trim().match(/^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/);
  if(!match)throw Error('Ange koordinater som latitud, longitud – exempelvis 59.337173, 18.01316.');
  return {
   latitude:finiteCoordinate(match[1],'Latitud',-90,90),
   longitude:finiteCoordinate(match[2],'Longitud',-180,180)
  };
 }

 function moveAddressSearchQuery(){
  const street=String(el('move-street').value||'').trim();
  const house=String(el('move-house').value||'').trim();
  const city=String(el('move-city').value||'').trim();
  if(!street)throw Error('Nytt gatunamn saknas.');
  if(!city)throw Error('Ny ort saknas.');
  return [street+(house?' '+house:''),city,'Sverige'].join(', ');
 }

 function clearMoveAddressMatches(){
  moveAddressQuery='';
  moveAddressMatches=[];
  const select=el('move-address-result');
  if(select){select.hidden=true;select.innerHTML='';}
 }

 function renderMoveAddressMatches(results){
  const select=el('move-address-result');
  select.innerHTML='';
  for(let index=0;index<results.length;index++){
   const option=document.createElement('option');
   option.value=String(index);
   option.textContent=results[index].displayName;
   select.appendChild(option);
  }
  select.hidden=!results.length;
 }

 function cachedMoveAddress(query){
  try{
   const raw=localStorage.getItem('wpi-move-geocode-v1:'+norm(query));
   if(!raw)return null;
   const item=JSON.parse(raw);
   if(!item||Date.now()-Number(item.savedAt)>30*86400000||!Array.isArray(item.results))return null;
   return item.results;
  }catch(_){return null;}
 }

 function saveMoveAddressCache(query,results){
  try{localStorage.setItem('wpi-move-geocode-v1:'+norm(query),JSON.stringify({savedAt:Date.now(),results}));}catch(_){}
 }

 async function searchMoveAddress(){
  const query=moveAddressSearchQuery();
  const cached=cachedMoveAddress(query);
  let results=cached;
  if(!results){
   const remaining=1000-(Date.now()-lastMoveGeocodeAt);
   if(remaining>0)await sleep(remaining);
   lastMoveGeocodeAt=Date.now();
   const url='https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=se&limit=5&q='+encodeURIComponent(query);
   const response=await gmRequest({
    method:'GET',url,timeout:15000,
    headers:{'Accept':'application/json','Accept-Language':'sv','User-Agent':'WME-Place-Inspector-SE/'+VERSION}
   });
   if(Number(response.status)<200||Number(response.status)>=300)throw Error('Adressökningen svarade med HTTP '+response.status+'.');
   let parsed;
   try{parsed=JSON.parse(response.responseText||'[]');}catch(_){throw Error('Adressökningen gav ett ogiltigt svar.');}
   results=arr(parsed).map(row=>({
    latitude:Number(row.lat),longitude:Number(row.lon),displayName:String(row.display_name||'')
   })).filter(row=>Number.isFinite(row.latitude)&&Number.isFinite(row.longitude)&&row.displayName);
   saveMoveAddressCache(query,results);
  }
  if(!results.length)throw Error('Ingen adress hittades. Kontrollera stavningen eller prova närmaste ort.');
  moveAddressQuery=query;
  moveAddressMatches=results;
  renderMoveAddressMatches(results);
  return results;
 }

 function copiedVenuePatch(place,categories){
  const patch={};
  if(has(place?.name))patch.name=String(place.name);
  if(categories.length)patch.categories=categories;
  if(has(place?.description))patch.description=String(place.description);
  if(has(place?.url))patch.url=String(place.url);
  if(has(place?.phone))patch.phone=String(place.phone);
  if(Array.isArray(place?.openingHours)&&place.openingHours.length)patch.openingHours=structuredClone(place.openingHours);
  if(Array.isArray(place?.services)&&place.services.length)patch.services=structuredClone(place.services);
  return patch;
 }

 async function centerMapForMovedVenue(latitude,longitude){
  const geometry={type:'Point',coordinates:[longitude,latitude]};
  sdk.Map.centerMapOnGeometry({geometry});
  for(let attempt=0;attempt<20;attempt++){
   await sleep(150);
   const center=sdk.Map.getMapCenter();
   const centerLon=Number(center?.lon??center?.longitude);
   const centerLat=Number(center?.lat??center?.latitude);
   if(Number.isFinite(centerLon)&&Number.isFinite(centerLat)&&
      Math.abs(centerLon-longitude)<0.0002&&Math.abs(centerLat-latitude)<0.0002){
    // Ge kartlagren ytterligare tid att ladda innan platsen skapas.
    await sleep(500);
    return geometry;
   }
  }
  throw Error('WME-kartan kunde inte flyttas till den valda positionen. Ingen plats skapades.');
 }

 async function createLongMoveCopy(){
  if(!current)throw Error('Markera platsen som ska flyttas.');
  if(typeof sdk.DataModel.Venues.addVenue!=='function')throw Error('WME SDK saknar stöd för att skapa plats.');

  const source=current.place;
  const mode=panel.querySelector('input[name="wpi-move-mode"]:checked')?.value||'coordinates';
  let latitude,longitude;
  const streetName=String(el('move-street').value||'').trim();
  const houseNumber=String(el('move-house').value||'').trim();
  const cityName=String(el('move-city').value||'').trim();
  if(mode==='coordinates'){
   ({latitude,longitude}=parsedCoordinatePair(el('move-coordinates').value));
  }else{
   if(!streetName)throw Error('Nytt gatunamn saknas.');
   if(!cityName)throw Error('Ny ort saknas.');
   const query=moveAddressSearchQuery();
   if(query!==moveAddressQuery||!moveAddressMatches.length)throw Error('Sök adressen och välj rätt träff först.');
   const index=Number(el('move-address-result').value);
   const match=moveAddressMatches[index];
   if(!match)throw Error('Välj en adress i träfflistan.');
   latitude=finiteCoordinate(match.latitude,'Adressens latitud',-90,90);
   longitude=finiteCoordinate(match.longitude,'Adressens longitud',-180,180);
  }

  const categories=venueCategoryIds(source);
  if(!categories.length)throw Error('Källplatsen saknar en kopierbar WME-kategori.');
  // Radering av den gamla platsen (0.18.7): kontrolleras innan något skapas, så att flytten
  // aldrig blir halvgjord på grund av behörighet.
  const deleteOld=!!el('move-delete-old')?.checked;
  const oldVenueId=String(source.id);
  if(deleteOld){
   if(typeof sdk.DataModel.Venues.deleteVenue!=='function')throw Error('WME SDK saknar stöd för att radera plats. Ingen kopia skapades.');
   let allowed=true;
   try{if(typeof sdk.DataModel.Venues.hasPermissions==='function')allowed=!!sdk.DataModel.Venues.hasPermissions({venueId:oldVenueId});}catch(_){allowed=false;}
   if(!allowed)throw Error('Du har inte behörighet att ändra den gamla platsen, till exempel för att den är låst över din nivå. Ingen kopia skapades.');
  }
  const copiedPatch=copiedVenuePatch(source,categories);
  const addressBase=mode==='address'?rawAddressBase():null;
  const accepted=confirm(
   'Skapa en ny osparad kopia av “'+String(source.name||'platsen')+'” på '+
   latitude+', '+longitude+'?'+
   (mode==='address'?'\nAdress: '+streetName+(houseNumber?' '+houseNumber:'')+', '+cityName:'')+
   (deleteOld
    ?'\n\nDen gamla platsen raderas. Bilder, Google-kopplingen och platsens historik följer inte med. Inget sparas förrän du sparar i WME.'
    :'\n\nDen gamla platsen lämnas orörd. Bilder och externa providerkopplingar kopieras inte.')
  );
  if(!accepted)return null;

  const targetGeometry=await centerMapForMovedVenue(latitude,longitude);
  const created=sdk.DataModel.Venues.addVenue({
   category:categories[0],
   geometry:targetGeometry
  });
  const venueId=String(created?.id??created?.venueId??created);
  if(!venueId||venueId==='undefined'||venueId==='null')throw Error('WME returnerade inget ID för den nya platsen.');

  await updateVenueWithRetry(venueId,copiedPatch);
  if(mode==='address'){
   const addressData={streetName,cityName,stateId:addressBase.stateId,countryId:addressBase.countryId};
   if(houseNumber)addressData.houseNumber=houseNumber;
   sdk.DataModel.Venues.updateAddress({venueId,addressData});
  }

  let oldDeleted=null;
  if(deleteOld)oldDeleted=await deleteOldVenueAfterMove(oldVenueId,source.geometry,targetGeometry);

  await sleep(250);
  const currentSelection=sdk.Editing.getSelection();
  const objectType=isVenueSelection(currentSelection)?currentSelection.objectType:'venue';
  await sdk.Editing.setSelection({selection:{objectType,ids:[venueId]}});
  await sleep(250);
  refresh();
  return {venueId,deleteOld,oldDeleted};
 }
 // Raderar den gamla platsen efter att flyttkopian skapats. Platsen måste finnas i WME:s
 // inlästa data; annars flyttas kartan tillbaka till den och raderingen görs där. Kartan
 // centreras sedan på kopian igen. Returnerar true eller ett felmeddelande.
 async function deleteOldVenueAfterMove(oldVenueId,oldGeometry,newGeometry){
  const tryDelete=()=>{
   if(!sdk.DataModel.Venues.getById({venueId:oldVenueId}))return false;
   sdk.DataModel.Venues.deleteVenue({venueId:oldVenueId});
   return true;
  };
  try{
   let deleted=tryDelete();
   if(!deleted&&oldGeometry){
    sdk.Map.centerMapOnGeometry({geometry:oldGeometry});
    for(let attempt=0;attempt<30&&!deleted;attempt++){
     await sleep(200);
     deleted=tryDelete();
    }
    sdk.Map.centerMapOnGeometry({geometry:newGeometry});
    await sleep(500);
   }
   if(!deleted)throw Error('den gamla platsen kunde inte läsas in');
   wpiDiag('move-old-deleted',{});
   return true;
  }catch(error){
   const reason=String(error?.message||error);
   wpiDiag('move-old-delete-failed',{reason:reason.slice(0,120)});
   return reason;
  }
 }
 
 let _shadowRootsCache={ts:0,roots:[document]};
 function allShadowRoots(root=document){
  if(root===document){
   const now=performance.now();
   if(now-_shadowRootsCache.ts<750 && _shadowRootsCache.roots?.length){
    return _shadowRootsCache.roots;
   }
  }

  const roots=[root];
  const stack=[root];
  while(stack.length){
   const r=stack.pop();
   for(const el of r.querySelectorAll?.('*')||[]){
    if(el.shadowRoot){
     roots.push(el.shadowRoot);
     stack.push(el.shadowRoot);
    }
   }
  }

  if(root===document)_shadowRootsCache={ts:performance.now(),roots};
  return roots;
 }

 function deepQueryAll(selector){
  const out=[];
  for(const root of allShadowRoots()){
   try{out.push(...root.querySelectorAll(selector));}catch(_){}
  }
  return out;
 }

 function sleep(ms){return new Promise(resolve=>setTimeout(resolve,ms));}

 function findExactVisibleText(textValue){
  const wanted=norm(textValue);
  const els=deepQueryAll('a,button,div,span,wz-button,wz-menu-item');
  const hits=els.filter(el=>!el.closest?.('#wpi-se-panel'))
    .filter(visibleElement)
    .filter(el=>norm(cleanUiValue(el.textContent))===wanted);
  hits.sort((a,b)=>(a.children?.length||0)-(b.children?.length||0));
  return hits[0]||null;
 }
 function nativeSetInputValue(input,value){
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')?.set;
  if(setter)setter.call(input,value);
  else input.value=value;
  input.dispatchEvent(new Event('input',{bubbles:true}));
  input.dispatchEvent(new Event('change',{bubbles:true}));
 }

 function providerResultName(textValue){
  return String(textValue??'').split(',')[0].trim();
 }

 
 function normalizeProviderName(value){
  let s=String(value??'')
   .toLowerCase()
   .replace(/&/g,' och ');

  // Fold diacritics so e.g. café/kafé and cafe/kafe can be compared.
  try{s=s.normalize('NFD').replace(/[\u0300-\u036f]/g,'');}catch(_){}

  s=s
   .replace(/\bcafe\b/g,'kafe')
   .replace(/\bkafe\b/g,'kafe')
   .replace(/cafe/g,'kafe')   // also inside compounds: sjocafe -> sjokafe
   .replace(/\boch\b/g,' ')
   .replace(/[^0-9a-z]+/g,' ')
   .replace(/\s+/g,' ')
   .trim();

  return s.replace(/\s+/g,'');
 }

 function providerSearchQueries(placeName){
  const raw=String(placeName??'').trim();
  const street=currentAddressText('street')||'';
  const house=currentAddressText('houseNumber')||'';
  const city=currentAddressText('city')||'';

  const out=[];
  const push=q=>{
   q=String(q??'').replace(/\s+/g,' ').trim();
   if(q && !out.some(x=>norm(x)===norm(q)))out.push(q);
  };

  // Adressvarianter först.
  push([raw,street,house,city].filter(Boolean).join(' '));
  push([raw,street,city].filter(Boolean).join(' '));
  push([raw,city].filter(Boolean).join(' '));

  // Därefter de stabila namnvarianterna från v0.15.3.
  push(raw);
  push(raw.replace(/&/g,' och '));
  push(raw.replace(/\boch\b/gi,' & '));
  push(raw.replace(/&/g,' och ').replace(/[^\p{L}\p{N}]+/gu,' '));

  const words=raw
   .replace(/&/g,' ')
   .replace(/[^\p{L}\p{N}]+/gu,' ')
   .split(/\s+/)
   .filter(Boolean)
   .filter(w=>!['och','ab','hb'].includes(norm(w)));

  if(words.length>=2)push(words.slice(0,2).join(' '));
  if(words.length>=1)push(words[0]);

  return out.slice(0,9);
 }

 async function waitForProviderItems(){
  for(let i=0;i<24;i++){
   await sleep(150);
   const items=deepQueryAll('wz-menu-item.simple-item')
    .filter(visibleElement)
    .filter(el=>!el.closest?.('#wpi-se-panel'));
   if(items.length)return items;
  }
  return [];
 }

async function addGoogleProvider(){
  const placeName=String(current?.place?.name||'').trim();
  if(!placeName)throw Error('Platsen saknar namn.');

  // Bulk kan komma från Chargers/Mer info.
  await openGeneralTab();

  const add=findExactVisibleText('+ Lägg till Google-länk');
  if(!add)throw Error('Hittade inte "+ Lägg till Google-länk".');
  (add.closest?.('a,button,wz-button')||add).click();

  let input=null;
  for(let i=0;i<25&&!input;i++){
   await sleep(100);
   input=deepQueryAll('input[placeholder="Sök efter en plats"]')
     .filter(visibleElement)[0]||null;
  }
  if(!input)throw Error('Google-sökfältet öppnades inte.');

  const wantedName=normalizeProviderName(placeName);
  const wantedStreet=norm(currentAddressText('street')||'');
  const wantedCity=norm(currentAddressText('city')||'');
  const wantedHouse=norm(currentAddressText('houseNumber')||'');

  let items=[];
  const queries=providerSearchQueries(placeName);

  for(const q of queries){
   input.focus();
   input.select();

   const ok=document.execCommand('insertText',false,q);
   if(!ok)continue;

   await sleep(350);
   items=await waitForProviderItems();
   if(items.length)break;
  }

  if(!items.length){
   throw Error('Ingen Google-träff hittades efter flera sökvarianter. Sökresultatet lämnas öppet.');
  }

  const candidates=items.map(el=>{
   const txt=cleanUiValue(el.textContent);
   const resultName=providerResultName(txt);
   const n=normalizeProviderName(resultName);
   const full=norm(txt);

   let score=0;

   // Stabil namntolerans från v0.15.3.
   if(n===wantedName)score+=100;
   else if(n.includes(wantedName)||wantedName.includes(n))score+=80;
   else return {el,txt,resultName,score:-1};

   // Adressen avgör mellan liknande namn.
   if(wantedCity && full.includes(wantedCity))score+=40;
   if(wantedStreet && full.includes(wantedStreet))score+=35;

   if(wantedHouse){
    const escHouse=wantedHouse.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const houseRx=new RegExp('(?:^|[^0-9a-zåäö])'+escHouse+'(?:[^0-9a-zåäö]|$)','i');
    if(houseRx.test(full))score+=20;
   }

   return {el,txt,resultName,score};
  }).filter(x=>x.score>=80)
    .sort((a,b)=>b.score-a.score);

  if(!candidates.length){
   throw Error('Google-träffar hittades, men ingen matchade namn/adress tillräckligt väl. Sökresultatet lämnas öppet.');
  }

  const chosen=candidates[0];
  const second=candidates[1];

  if(second && second.score===chosen.score){
   throw Error('Flera Google-träffar matchar lika bra. Sökresultatet lämnas öppet för manuellt val.');
  }

  await sleep(100);

  // Viktigt: klicka på en FÄRSK menu-item efter att WME har uppdaterat listan.
  const freshItems=deepQueryAll('wz-menu-item.simple-item')
   .filter(visibleElement)
   .filter(el=>!el.closest?.('#wpi-se-panel'));

  const chosenText=norm(chosen.txt);
  const fresh=freshItems.find(el=>norm(cleanUiValue(el.textContent))===chosenText) || chosen.el;

  fresh.click();
  await sleep(400);

  const placeId=String(current?.place?.id||'');
  if(placeId && chosen.txt)providerTextCache.set(placeId,[chosen.txt]);

  return chosen.txt;
 }
 // 0.18.35: skrivning av laddstationsfält. Före 0.18.35 saknades funktionerna för Network,
 // Kostnad och Betalsätt helt, och Location in venue använde en klass som WME tagit bort.
 // Varje funktion kontrollerar resultatet i WME:s datamodell, inte bara i formuläret.
 async function chargingControlOrGeneralTab(key,name){
  let control=chargingUiControl(key);
  if(!control){
   try{await openGeneralTab();}catch(_){}
   for(let i=0;i<10&&!control;i++){await sleep(100);control=chargingUiControl(key);}
  }
  if(!control)throw Error('Hittade inte '+name+' i WME. Öppna fliken Allmänt.');
  return control;
 }
 async function chargingAutocompleteItems(ac){
  if(typeof ac?.getItems!=='function'||typeof ac?.selectItem!=='function')
   throw Error('WME:s listkontroll saknar de funktioner WPI använder. Välj manuellt.');
  let items=ac.getItems('');
  if(items&&typeof items.then==='function')items=await items;
  return arr(items).filter(item=>item&&has(item.id));
 }
 async function waitForCharging(check,tries=12){
  for(let i=0;i<tries;i++){
   await sleep(100);
   try{if(check())return true;}catch(_){}
  }
  return false;
 }
 function chargingVenueId(){return String(current?.place?.id||'');}
 // 0.18.35: saknades tidigare men anropas av beskrivningens reservväg. Sätter värdet på en
 // wz-textarea/wz-text-input (eller vanlig textarea/input) och skickar händelserna WME lyssnar på.
 function setCustomElementText(control,text){
  const value=String(text??'');
  const inner=control.matches?.('textarea,input')?control:
   (control.shadowRoot?.querySelector('textarea,input')||control.querySelector?.('textarea,input'));
  try{control.value=value;}catch(_){}
  if(inner&&inner!==control){
   inner.value=value;
   inner.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
   inner.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
  }else{
   control.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
   control.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
  }
  control.dispatchEvent(new FocusEvent('focusout',{bubbles:true,composed:true}));
 }

 async function setChargingLocationInVenue(value){
  const venueId=chargingVenueId();
  const wanted=cleanUiValue(value);
  if(wanted.length>270)throw Error('Location in place blir längre än WME:s gräns 270 tecken. Korta texten först.');
  const ta=await chargingControlOrGeneralTab('locationInVenue','Location in place');
  ta.value=wanted;
  // WME läser fältet först när det tappar fokus (onBlur i WME:s formulär).
  ta.dispatchEvent(new FocusEvent('focusout',{bubbles:true,composed:true}));
  ta.dispatchEvent(new FocusEvent('blur',{composed:true}));
  const stored=()=>{
   const model=chargingModelData(venueId);
   return model&&model.locationInVenue!==undefined?cleanUiValue(model.locationInVenue):null;
  };
  if(await waitForCharging(()=>stored()===wanted))return;
  // Utan läsbar datamodell: godta formulärets värde.
  if(stored()===null&&cleanUiValue(ta.value)===wanted)return;
  throw Error('Location in place kunde inte registreras i WME.');
 }

 function chargingNetworkMatch(items,value){
  const wanted=norm(value);
  if(!wanted)return null;
  const exact=items.filter(item=>norm(item.id)===wanted||norm(item.text)===wanted);
  if(exact.length)return exact[0];
  // Annars endast en entydig träff, till exempel "Vattenfall" mot "Vattenfall InCharge".
  const partial=items.filter(item=>{const n=norm(item.text||item.id);return n.length>=3&&(n.includes(wanted)||wanted.includes(n));});
  return partial.length===1?partial[0]:null;
 }
 async function setChargingNetwork(value){
  const venueId=chargingVenueId();
  const ac=await chargingControlOrGeneralTab('network','Network');
  const items=await chargingAutocompleteItems(ac);
  const item=chargingNetworkMatch(items,value);
  if(!item)throw Error('Nätverket "'+cleanUiValue(value)+'" finns inte entydigt i WME:s lista. Välj nätverket manuellt.');
  const readNetwork=()=>chargingSdkApi()?.getNetwork?.({venueId});
  if(norm(readNetwork())===norm(item.id))return;
  ac.selectItem(item);
  if(await waitForCharging(()=>norm(readNetwork())===norm(item.id)))return;
  throw Error('Network kunde inte registreras i WME.');
 }

 const CHARGING_COST_CODES={gratis:'FREE',free:'FREE',kostnadsfri:'FREE',paid:'FEE',fee:'FEE',avgift:'FEE',
  avgiftsbelagd:'FEE',betald:'FEE',betalning:'FEE',unspecified:'COST_TYPE_UNSPECIFIED',ospecificerad:'COST_TYPE_UNSPECIFIED',
  costtypeunspecified:'COST_TYPE_UNSPECIFIED'};
 async function setChargingCost(value){
  const venueId=chargingVenueId();
  const code=CHARGING_COST_CODES[norm(value)]||String(value??'').trim().toUpperCase();
  if(!['FREE','FEE','COST_TYPE_UNSPECIFIED'].includes(code))throw Error('Okänd kostnad "'+cleanUiValue(value)+'". Ange Gratis eller Paid.');
  const sel=await chargingControlOrGeneralTab('cost','Kostnad');
  const option=sel.querySelector(`wz-option[value="${code}"]`);
  if(!option)throw Error('WME:s kostnadsval saknar '+code+'. Välj manuellt.');
  const read=()=>chargingSdkApi()?.getCostType?.({venueId})??sel.value;
  if(read()===code)return;
  option.click();
  if(await waitForCharging(()=>read()===code))return;
  throw Error('Kostnad kunde inte registreras i WME.');
 }

 // Betalsätt i AI-förslag och WME (svenska och engelska etiketter) till WME:s koder.
 const CHARGING_PAYMENT_CODES={
  app:'APP',
  membershipcard:'MEMBERSHIP_CARD',medlemskort:'MEMBERSHIP_CARD',laddkort:'MEMBERSHIP_CARD',rfid:'MEMBERSHIP_CARD',rfidkort:'MEMBERSHIP_CARD',
  onlinepayment:'ONLINE_PAYMENT',onlinebetalning:'ONLINE_PAYMENT',webbetalning:'ONLINE_PAYMENT',
  credit:'CREDIT',creditcard:'CREDIT',kreditkort:'CREDIT',
  debit:'DEBIT',debitcard:'DEBIT',betalkort:'DEBIT',
  pluginautocharge:'PLUG_IN_AUTO_CHARGE',pluginautocharging:'PLUG_IN_AUTO_CHARGE',plugandcharge:'PLUG_IN_AUTO_CHARGE',
  other:'OTHER',ovrigt:'OTHER',annat:'OTHER'
 };
 function chargingPaymentCode(label){
  const n=norm(label);
  if(CHARGING_PAYMENT_CODES[n])return CHARGING_PAYMENT_CODES[n];
  const code=Object.keys(CHARGING_PAYMENT_LABELS).find(key=>norm(key)===n||norm(CHARGING_PAYMENT_LABELS[key])===n);
  return code||null;
 }
 // Lägger till de betalsätt i förslaget som saknas i WME. Befintliga betalsätt tas inte bort.
 async function addPaymentMethods(value){
  const venueId=chargingVenueId();
  const labels=String(value??'').split(/[,;\n]+/).map(cleanUiValue).filter(Boolean);
  if(!labels.length)throw Error('Inget betalsätt att lägga in.');
  const unknown=labels.filter(label=>!chargingPaymentCode(label));
  if(unknown.length)throw Error('Okänt betalsätt: '+unknown.join(', ')+'.');
  const wanted=[...new Set(labels.map(chargingPaymentCode))];
  const have=()=>new Set(arr(chargingSdkApi()?.getPaymentMethods?.({venueId})).map(String));
  if(wanted.every(code=>have().has(code)))return;
  const ac=await chargingControlOrGeneralTab('paymentMethods','Betalningssätt');
  for(const code of wanted){
   if(have().has(code))continue;
   const item=(await chargingAutocompleteItems(ac)).find(entry=>String(entry.id)===code);
   if(!item)throw Error('WME erbjuder inte betalsättet '+(CHARGING_PAYMENT_LABELS[code]||code)+'. Välj manuellt.');
   ac.selectItem(item);
   if(!await waitForCharging(()=>have().has(code)))throw Error('Betalsättet '+(CHARGING_PAYMENT_LABELS[code]||code)+' kunde inte registreras i WME.');
  }
 }

 async function setChargingAccessType(value){
  const map={allman:'PUBLIC',public:'PUBLIC',privat:'PRIVATE',private:'PRIVATE',begransad:'RESTRICTED',restricted:'RESTRICTED'};
  const raw=map[norm(value)]||String(value).toUpperCase();
  const roots=typeof allShadowRoots==='function'?allShadowRoots():[document];
  const radio=roots.map(root=>root.querySelector(`input[type="radio"][name="accessType"][value="${raw}"]`)).find(Boolean);
  if(!radio)throw Error('Hittade inte Access type "'+value+'". Öppna fliken Mer info.');
  const host=radio.closest?.('wz-radio-button')||radio;
  host.click();
  await sleep(120);
 }

 function parseChargerProposal(value){
  const rows=[];
  for(const line of normalizeChargerSuggestion(value).split(/\n|;/).map(s=>s.trim()).filter(Boolean)){
   const m=line.match(/^(\d+)\s*[×xX]\s*(.+?)\s*·\s*(\d+(?:[.,]\d+)?)\s*kW$/i);
   if(!m)throw Error('Kan inte tolka laddaren: '+line);
   rows.push({count:Number(m[1]),plug:m[2].trim(),kw:String(m[3]).replace(',','.')});
  }
  if(!rows.length)throw Error('Inga laddare kunde tolkas.');
  return rows;
 }

 function clickExactText(textValue,selector='button,wz-button,wz-tab,wz-menu-item,[role="tab"]'){
  const wanted=norm(textValue);
  const el=deepQueryAll(selector).filter(visibleElement).filter(x=>!x.closest?.('#wpi-se-panel'))
   .find(x=>norm(cleanUiValue(x.textContent))===wanted);
  if(el){el.click();return true;}
  return false;
 }

 // Fliken Allmänt i WME:s redigeringspanel. Den känns igen på rubrikerna i fliken, eftersom
 // WME inte markerar vald flik på ett sätt som WPI kan läsa. Listorna ligger i funktionerna,
 // eftersom providerDisplayValues kan anropas innan den här delen av skriptet har körts.
 function wmeGeneralTabVisible(){
  if(document.querySelector('.charging-station-network-control-autocomplete'))return true;
  const labels=['externalproviders','alternativanamn','alternatenames','alternativenames',
   'entrepunkter','entrypoints','lasniva','locklevel','locationinvenue','locationinplace','network'];
  // Texten kontrolleras före synligheten, som kräver getComputedStyle per element.
  return deepQueryAll('div,span,wz-label')
   .filter(el=>labels.includes(norm(cleanUiValue(el.textContent))))
   .some(visibleElement);
 }
 function wmeGeneralTab(){
  return deepQueryAll('button,wz-button,wz-tab,[role="tab"],a,span,div')
   .filter(x=>['allmant','general'].includes(norm(cleanUiValue(x.textContent))))
   .filter(x=>!x.closest?.('#wpi-se-panel'))
   .find(visibleElement);
 }
 async function openGeneralTab(){
  if(wmeGeneralTabVisible())return;
  const tab=wmeGeneralTab();
  if(!tab)throw Error('Hittade inte fliken Allmänt i WME.');
  tab.click();

  for(let i=0;i<25;i++){
   await sleep(100);
   if(wmeGeneralTabVisible())return;
  }
  throw Error('Allmänt-fliken öppnades men innehållet blev inte tillgängligt.');
 }
 // Allmänt vid platsbyte (0.18.14). WME öppnar den flik som senast var öppen. När en ny plats
 // markeras byter WPI till Allmänt, där namn, adress och External providers finns. Högst två
 // klick inom 4 s, och bara för den plats som just markerades: byter du själv flik efteråt
 // står den kvar.
 async function showGeneralTabForSelection(id){
  const token=showGeneralTabForSelection.token=(showGeneralTabForSelection.token||0)+1;
  const started=Date.now();
  let clicks=0;
  while(Date.now()-started<4000){
   await sleep(clicks?300:200);
   if(token!==showGeneralTabForSelection.token||selectedVenueId()!==id)return;
   if(wmeGeneralTabVisible())return;
   if(clicks>=2)continue;
   const tab=wmeGeneralTab();
   if(tab){tab.click();clicks++;}
  }
  if(token===showGeneralTabForSelection.token&&selectedVenueId()===id)wpiDiag('wme-general-tab-missing',{clicks});
 }
 async function openChargersTab(){
  if(deepQueryAll('wz-card.ev-charger-item').some(visibleElement) || deepQueryAll('wz-alert').some(x=>/can.?t edit chargers/i.test(cleanUiValue(x.textContent))))return;
  if(!clickExactText('Chargers','button,wz-button,wz-tab,[role="tab"],a,span,div'))throw Error('Hittade inte fliken Chargers i WME.');
  await sleep(300);
 }

 function chargerFormTitle(){
  return deepQueryAll('div,span,h1,h2,h3,h4,wz-subhead4,wz-subhead5')
   .filter(visibleElement).filter(x=>!x.closest?.('#wpi-se-panel'))
   .find(x=>norm(cleanUiValue(x.textContent))==='addchargers')||null;
 }

 function chargerEditForm(){
  const forms=deepQueryAll('form.edit-ev-charger-item-form')
   .filter(visibleElement).filter(x=>!x.closest?.('#wpi-se-panel'));
  return forms.length===1?forms[0]:null;
 }

 function chargerFormGroups(){
  const form=chargerEditForm();
  return form?[...form.querySelectorAll(':scope > .form-group')]:[];
 }

 function chargerGroupByLabel(labels){
  const wanted=labels.map(norm);
  for(const group of chargerFormGroups()){
   const label=group.querySelector('wz-label,label');
   const n=norm(cleanUiValue(label?.textContent||''));
   if(wanted.includes(n)||wanted.some(w=>n.startsWith(w)))return group;
  }
  return null;
 }

 function chargerNumericControl(labels){
  const group=chargerGroupByLabel(labels);
  if(!group)return null;

  // Verifierad struktur: .form-group > wz-text-input[type=number] > input
  const custom=group.querySelector('wz-text-input[type="number"],wz-text-input');
  if(custom){
   const inner=
    custom.querySelector?.('input[type="number"],input') ||
    custom.shadowRoot?.querySelector?.('input[type="number"],input');
   return inner||custom;
  }

  return group.querySelector('input[type="number"],input:not([type="hidden"])');
 }

 function writeChargerNumber(control,value,labelName){
  if(!control)throw Error('Hittade inte '+labelName+' i Add chargers.');
  const str=String(value);

  if(control.matches?.('input')){
   control.focus();
   control.select?.();

   let inserted=false;
   try{inserted=document.execCommand('insertText',false,str);}catch(_){}
   if(!inserted || String(control.value)!==str)control.value=str;

   control.dispatchEvent(new InputEvent('input',{
    bubbles:true,composed:true,inputType:'insertText',data:str
   }));
   control.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
   control.blur?.();
   return;
  }

  try{control.value=str;}catch(_){}
  try{control.setAttribute('value',str);}catch(_){}
  control.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
  control.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
 }

 function readChargerNumber(control){
  if(!control)return NaN;
  if(control.matches?.('input')){
   return Number(String(control.value??'').replace(',','.'));
  }
  const inner=
   control.querySelector?.('input[type="number"],input') ||
   control.shadowRoot?.querySelector?.('input[type="number"],input');
  if(inner)return Number(String(inner.value??'').replace(',','.'));
  return Number(String(control.value??control.getAttribute?.('value')??'').replace(',','.'));
 }

 async function chooseChargerPlug(plug,checkForm){
  const form=chargerEditForm();
  if(!form)throw Error('Add chargers-formuläret hittades inte.');

  const group=chargerGroupByLabel(['Plugs']);
  if(!group)throw Error('Plugs-gruppen hittades inte.');

  const ac=group.querySelector('.plug-types-control wz-autocomplete,wz-autocomplete');
  if(!ac)throw Error('Plugs-autocomplete hittades inte.');

  const want=norm(plug);
  const aliases=new Set([want]);
  if(want==='ccs2')for(const a of ['ccs2','ccscombo2','combo2','ccscombo','ccs'])aliases.add(a);
  if(want.includes('chademo'))aliases.add('chademo');
  if(want.includes('typ2')||want.includes('mennekes'))for(const a of ['type2mennekes','typ2mennekes','type2','typ2','mennekes'])aliases.add(a);

  // Om rätt kontakt redan finns vald: gör inget.
  const selected=[...group.querySelectorAll('wz-image-chip')]
   .find(x=>{
    const n=norm(cleanUiValue(x.textContent)+' '+(x.querySelector?.('img')?.alt||''));
    return [...aliases].some(a=>n===a||n.includes(a)||a.includes(n));
   });
  if(selected)return;

  const plus=ac.querySelector?.('i.w-icon-plus,[slot="trailing-icon"]') || group.querySelector?.('i.w-icon-plus');
  (plus||ac).click();
  await sleep(220);

  const findHit=()=>deepQueryAll('wz-menu-item,[role="option"]')
   .filter(visibleElement)
   .filter(x=>!x.closest?.('#wpi-se-panel'))
   .find(x=>{
    const n=norm(cleanUiValue(x.textContent)+' '+(x.querySelector?.('img')?.alt||''));
    return [...aliases].some(a=>n===a||n.includes(a)||a.includes(n));
   });

  let hit=findHit();
  let selectedViaItems=false;

  // 0.18.35: öppnas inte listan, välj via kontrollens egen lista (getItems/selectItem), som
  // för Network och Betalningssätt. Den tidigare reservvägen anropade funktioner som saknades.
  if(!hit&&typeof ac.getItems==='function'&&typeof ac.selectItem==='function'){
   let items=[];
   try{items=await chargingAutocompleteItems(ac);}catch(_){items=[];}
   const item=items.find(entry=>{
    const n=norm(String(entry.text??'')+' '+String(entry.id??''));
    return [...aliases].some(a=>n===a||n.includes(a)||a.includes(n));
   });
   if(item){checkForm();ac.selectItem(item);selectedViaItems=true;await sleep(220);}
  }
  // Sista reservväg: skriv söktext i just Plugs-autocomplete.
  if(!hit&&!selectedViaItems){
   const input=ac.shadowRoot?.querySelector('wz-text-input')||ac.querySelector?.('input');
   if(input){
    checkForm();
    setCustomElementText(input,plug);
    await sleep(300);
    hit=findHit();
   }
  }

  if(!hit&&!selectedViaItems)throw Error('Kontakttypen "'+plug+'" hittades inte i WME.');
  if(hit){
   checkForm();
   hit.click();
   await sleep(220);
  }

  // Verifiera att rätt chip faktiskt finns.
  const now=[...group.querySelectorAll('wz-image-chip')]
   .find(x=>{
    const n=norm(cleanUiValue(x.textContent)+' '+(x.querySelector?.('img')?.alt||''));
    return [...aliases].some(a=>n===a||n.includes(a)||a.includes(n));
   });
  if(!now)throw Error('Kontakttypen kunde inte väljas i WME.');
 }

 function internalChargerSave(form){
  const matches=[...form.querySelectorAll('button,wz-button,[role="button"]')].filter(button=>
   button.closest('form')===form&&(!button.form||button.form===form)&&visibleElement(button)&&
   !button.disabled&&!button.hasAttribute('disabled')&&button.getAttribute('aria-disabled')!=='true'&&
   ['spara','save'].includes(norm(cleanUiValue(button.textContent||button.getAttribute('aria-label')))));
  if(matches.length!==1)throw Error('Laddarformulärets Spara kunde inte identifieras entydigt. Kontrollera formuläret manuellt.');
  return matches[0];
 }

 async function addChargersToWme(value,venueId){
  const checkVenue=()=>{
   if(!venueId||selectedVenueId()!==venueId||String(current?.place?.id)!==venueId)
    throw Error('Platsvalet ändrades. Inläggningen av laddare avbröts.');
  };
  checkVenue();
  if(chargersAreImported())throw Error('Laddarna är importerade från extern källa och kan inte redigeras i WME.');
  const rows=parseChargerProposal(value);
  await openChargersTab();

  for(const row of rows){
   checkVenue();
   const add=deepQueryAll('button,wz-button').filter(visibleElement).filter(x=>!x.closest?.('#wpi-se-panel'))
    .find(x=>norm(cleanUiValue(x.textContent))==='addcharger');
   if(!add)throw Error('Hittade inte Add charger. Stationen kan vara låst eller formuläret inte öppet.');
   add.click();
   await sleep(220);

   checkVenue();
   const form=chargerEditForm();
   if(!form)throw Error('Hittade inget entydigt laddarformulär.');
   const checkForm=()=>{
    checkVenue();
    if(chargerEditForm()!==form)throw Error('Laddarformuläret byttes ut. Kontrollera det manuellt.');
   };
   await chooseChargerPlug(row.plug,checkForm);
   checkForm();

   const speedControl=chargerNumericControl(['Högsta hastighet','Highest speed','Max speed','Maximum speed']);
   if(!speedControl)throw Error('Hittade inte Högsta hastighet i Add chargers.');

   writeChargerNumber(speedControl,row.kw,'Högsta hastighet');
   await sleep(220);

   if(readChargerNumber(speedControl)!==Number(row.kw)){
    throw Error('Högsta hastighet kunde inte fyllas i WME.');
   }

   checkForm();
   const countControl=chargerNumericControl(['Number of chargers','Antal laddare','Number of charging points']);
   if(!countControl)throw Error('Hittade inte Number of chargers i Add chargers.');

   writeChargerNumber(countControl,row.count,'Number of chargers');
   await sleep(220);

   if(readChargerNumber(countControl)!==Number(row.count)){
    throw Error('Number of chargers kunde inte fyllas i WME.');
   }

   checkForm();
   internalChargerSave(form).click();
   await sleep(300);
  }
  checkVenue();
  readVisibleChargers();
 }



 async function updateVenueWithRetry(venueId,patch){
  try{
   sdk.DataModel.Venues.updateVenue({venueId,...patch});
   return;
  }catch(first){
   await sleep(200);
   const fresh=sdk.DataModel.Venues.getById({venueId});
   if(!fresh)throw first;
   sdk.DataModel.Venues.updateVenue({venueId,...patch});
  }
 }


 function normalizeDescriptionText(value){
  return String(value??'').replace(/\r/g,'').trim();
 }

 async function waitForVenueDescription(venueId,wanted,attempts=12,delay=125){
  const target=normalizeDescriptionText(wanted);
  for(let i=0;i<attempts;i++){
   await sleep(delay);
   const probe=sdk.DataModel.Venues.getById({venueId});
   const got=normalizeDescriptionText(probe?.description);
   if(got===target)return true;
  }
  return false;
 }

 function findDescriptionControl(){
  // Prefer an exact form-group by visible label.
  const groups=deepQueryAll('.form-group,div[class*="description"],section')
   .filter(visibleElement)
   .filter(x=>!x.closest?.('#wpi-se-panel'));

  for(const g of groups){
   const labels=[...g.querySelectorAll?.('wz-label,label')||[]]
    .map(x=>cleanUiValue(x.textContent));
   if(!labels.some(t=>['beskrivning','description'].includes(norm(t))))continue;

   const control=g.querySelector?.('wz-textarea,textarea');
   if(control && visibleElement(control))return control;
  }

  // Conservative fallback: visible textarea close to a description label.
  const labels=deepQueryAll('wz-label,label')
   .filter(visibleElement)
   .filter(x=>['beskrivning','description'].includes(norm(cleanUiValue(x.textContent))));

  for(const lab of labels){
   let p=lab.parentElement;
   for(let i=0;p&&i<4;i++,p=p.parentElement){
    const control=p.querySelector?.('wz-textarea,textarea');
    if(control && visibleElement(control) && !control.closest?.('#wpi-se-panel'))return control;
   }
  }
  return null;
 }


 function normalizePhoneComparable(value){
  let s=String(value??'').trim();
  if(!s)return '';
  s=s.replace(/[^\d+]/g,'');
  if(s.startsWith('0046'))s='+46'+s.slice(4);
  else if(s.startsWith('46'))s='+46'+s.slice(2);
  else if(s.startsWith('0'))s='+46'+s.slice(1);
  return s;
 }

 async function waitForVenuePhone(venueId,wanted,attempts=12,delay=125){
  const target=normalizePhoneComparable(wanted);
  for(let i=0;i<attempts;i++){
   await sleep(delay);
   const probe=sdk.DataModel.Venues.getById({venueId});
   const got=normalizePhoneComparable(probe?.phone);
   if(got===target)return true;
  }
  return false;
 }

 function findPhoneControl(){
  // Direct selectors first.
  const direct=deepQueryAll(
   'input[type="tel"],input[name="phone"],input[name*="phone" i],input[aria-label*="phone" i],input[aria-label*="telefon" i]'
  )
   .filter(visibleElement)
   .filter(x=>!x.closest?.('#wpi-se-panel'));
  if(direct.length)return direct[0];

  // Exact visible label: Telefon / Phone.
  const labels=deepQueryAll('wz-label,label,span,div')
   .filter(visibleElement)
   .filter(x=>{
    if(x.closest?.('#wpi-se-panel'))return false;
    const t=norm(cleanUiValue(x.textContent));
    return t==='telefon'||t==='phone';
   });

  for(const lab of labels){
   let p=lab.parentElement;
   for(let i=0;p&&i<5;i++,p=p.parentElement){
    const control=p.querySelector?.(
     'input[type="tel"],input[name="phone"],input[name*="phone" i],input,wz-text-input'
    );
    if(!control)continue;
    const input=control.matches?.('input')?control:control.querySelector?.('input');
    if(input && visibleElement(input) && !input.closest?.('#wpi-se-panel'))return input;
   }
  }
  return null;
 }

 function setWmeTextInput(input,value){
  const v=String(value??'');
  input.focus?.();

  const proto=input instanceof HTMLTextAreaElement
   ? HTMLTextAreaElement.prototype
   : HTMLInputElement.prototype;
  const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;
  if(setter)setter.call(input,v);
  else input.value=v;

  try{
   input.dispatchEvent(new InputEvent('input',{
    bubbles:true,composed:true,inputType:'insertText',data:v
   }));
  }catch(_){
   input.dispatchEvent(new Event('input',{bubbles:true,composed:true}));
  }
  input.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
  input.blur?.();
 }

 async function setVenuePhone(venueId,value){
  const wanted=formatSwedishPhone(value);
  if(!wanted)throw Error('Telefonnumret är tomt.');

  // 1. Official WME SDK path.
  sdk.DataModel.Venues.updateVenue({venueId,phone:wanted});
  if(await waitForVenuePhone(venueId,wanted,10,120))return true;

  // 2. Re-read venue and retry once.
  const fresh=sdk.DataModel.Venues.getById({venueId});
  if(fresh){
   sdk.DataModel.Venues.updateVenue({venueId,phone:wanted});
   if(await waitForVenuePhone(venueId,wanted,10,120))return true;
  }

  // 3. UI fallback for the currently open venue editor.
  const input=findPhoneControl();
  if(input){
   setWmeTextInput(input,wanted);
   await sleep(250);

   if(await waitForVenuePhone(venueId,wanted,12,125))return true;

   // Some WME forms commit only after a second change/blur cycle.
   input.focus?.();
   input.dispatchEvent(new Event('change',{bubbles:true,composed:true}));
   input.blur?.();
   await sleep(200);

   if(await waitForVenuePhone(venueId,wanted,8,125))return true;
  }

  throw Error('Telefonnumret kunde inte registreras i WME trots SDK-skrivning och verifiering.');
 }


 async function setVenueDescription(venueId,value){
  const wanted=normalizeDescriptionText(value);
  if(!wanted)throw Error('Beskrivningen är tom.');
  if(wanted.length>300)throw Error('Beskrivningen blir längre än WME:s maxgräns 300 tecken. Korta texten först.');

  // 1. Official WME SDK path.
  sdk.DataModel.Venues.updateVenue({venueId,description:wanted});
  if(await waitForVenueDescription(venueId,wanted,10,120))return true;

  // 2. Re-read venue and retry once. updateVenue is void, so lack of exception
  // is not enough proof that WME actually accepted the change.
  const fresh=sdk.DataModel.Venues.getById({venueId});
  if(fresh){
   sdk.DataModel.Venues.updateVenue({venueId,description:wanted});
   if(await waitForVenueDescription(venueId,wanted,10,120))return true;
  }

  // 3. UI fallback. This handles cases where WME's currently open venue form
  // has a custom textarea state that has not synchronized with the SDK model.
  const control=findDescriptionControl();
  if(control){
   setCustomElementText(control,wanted);
   await sleep(250);

   // Give WME a chance to mirror UI state into the venue model.
   if(await waitForVenueDescription(venueId,wanted,12,125))return true;

   // Some WME controls only commit after change/blur.
   try{
    const inner=control.matches?.('textarea,input')?control:control.querySelector?.('textarea,input');
    if(inner){
     inner.dispatchEvent(new Event('change',{bubbles:true}));
     inner.blur?.();
    }else{
     control.dispatchEvent?.(new Event('change',{bubbles:true}));
     control.blur?.();
    }
   }catch(_){}
   await sleep(250);

   if(await waitForVenueDescription(venueId,wanted,8,125))return true;
  }

  throw Error('Beskrivningen kunde inte registreras i WME trots SDK-skrivning och verifiering.');
 }

async function writeProposalToWme(key,options={}){
  if(!current)return false;
  const venueId=String(current.place.id);
  const value=options.value??proposalTextForKey(key);
  if(!value&&!options.manual){if(!options.silent)note('Inget förslag att lägga in.');return false;}
  try{
   if(key==='name'){
    if(!value)throw Error('Ange ett platsnamn.');
    await updateVenueWithRetry(venueId,{name:value});
   }
   else if(key==='phone'){
    if(value)await setVenuePhone(venueId,value);
    else await updateVenueWithRetry(venueId,{phone:''});
   }
   else if(key==='website'){
    const url=fullUrl(value);
    if(options.manual&&url&&!safeUrl(url))throw Error('Ange en giltig webbadress.');
    await updateVenueWithRetry(venueId,{url});
   }
   else if(key==='description'){
    if(value)await setVenueDescription(venueId,value);
    else await updateVenueWithRetry(venueId,{description:''});
   }
   else if(key==='hours'){
    sdk.DataModel.Venues.updateVenue({venueId,openingHours:parseHoursForWme(value)});
   }
   else if(key==='network'){
    await setChargingNetwork(value);
   }
   else if(key==='cost'){
    await setChargingCost(value);
   }
   else if(key==='paymentMethods'){
    await addPaymentMethods(value);
   }
   else if(key==='locationInVenue'){
    await setChargingLocationInVenue(value);
   }
   else if(key==='accessType'){
    await setChargingAccessType(value);
   }
   else if(key==='chargers'){
    await addChargersToWme(value,venueId);
   }
   else if(key==='category'){
    const validCategory=canonicalAllowedCategory(current,value);
    if(!validCategory)throw Error('Förslaget är inte en valbar WME-kategori.');
    const categoryId=categoryIdFromText(validCategory);
    if(!categoryId)throw Error('Kategorin "'+validCategory+'" kunde inte matchas entydigt mot WME:s kategorier.');
    updatePrimaryCategory(venueId,categoryId);
   }else if(key==='street'){
    const base=rawAddressBase();
    const cityName=currentAddressText('city');
    const houseNumber=currentAddressText('houseNumber');
    const addressData={streetName:value,stateId:base.stateId,countryId:base.countryId};
    if(has(cityName))addressData.cityName=cityName;
    if(has(houseNumber))addressData.houseNumber=houseNumber;
    sdk.DataModel.Venues.updateAddress({venueId,addressData});
   }else if(key==='houseNumber'){
    const base=rawAddressBase();
    const streetName=currentAddressText('street');
    const cityName=currentAddressText('city');
    const addressData={houseNumber:value,stateId:base.stateId,countryId:base.countryId};
    if(has(streetName))addressData.streetName=streetName;
    if(has(cityName))addressData.cityName=cityName;
    sdk.DataModel.Venues.updateAddress({venueId,addressData});
   }else if(key==='city'){
    const base=rawAddressBase();
    const streetName=currentAddressText('street');
    const houseNumber=currentAddressText('houseNumber');
    const addressData={cityName:value,stateId:base.stateId,countryId:base.countryId};
    if(has(streetName))addressData.streetName=streetName;
    if(has(houseNumber))addressData.houseNumber=houseNumber;
    sdk.DataModel.Venues.updateAddress({venueId,addressData});
   }else if(key==='providers'){
    await addGoogleProvider();
    await sleep(350);
   }else if(key==='services'){
    const labels=splitServiceValues(value);
    if(options.manual){
     const services=[...new Set(value.split(/[,;\n]+/).map(label=>label.trim()).filter(Boolean).map(serviceRawValue))];
     if(services.some(service=>!service))throw Error('Ange giltiga WME-tjänster, separerade med kommatecken.');
     sdk.DataModel.Venues.updateVenue({venueId,services});
    }else setExactWmeServices(labels);

    // WME uppdaterar sin lokala venue-modell asynkront efter checkbox-klick.
    // Vänta tills de valda services syns i modellen innan WPI målas om.
    const wanted=labels.map(normalizeServiceName).filter(Boolean);
    for(let i=0;i<12;i++){
     await sleep(125);
     const probe=sdk.DataModel.Venues.getById({venueId});
     const got=arr(probe?.services).map(normalizeServiceName).filter(Boolean);
     if(wanted.every(x=>got.includes(x)))break;
    }
   }else{
    throw Error('Automatisk inläggning stöds ännu inte för detta fält.');
   }

   invalidateChargingReadCache();

   // Hämta ny WME-data efter varje ändring; detta sparar INTE till servern.
   const v=sdk.DataModel.Venues.getById({venueId});
   if(String(current?.place?.id||'')!==venueId)return true;
   let address=current.address;
   try{address=sdk.DataModel.Venues.getAddress({venueId});}catch(_){}
   current.place=v||current.place;
   current.address=address;
   current.audit=audit(current.place,current.address,look);
   paint();
   if(!options.silent)note(key==='phone'
    ?'Telefonnumret är inlagt och verifierat i WME. Kontrollera numret och tryck sedan WME:s Spara.'
    :key==='description'
    ?'Beskrivningen är inlagd och verifierad i WME. Kontrollera texten och tryck sedan WME:s Spara.'
    :key==='services'
    ?'Services ikryssade i WME. Kontrollera listan och tryck sedan WME:s Spara.'
    :key==='providers'
      ?'Google-länk vald. Kontrollera Service providers och tryck sedan WME:s Spara.'
      :key==='chargers'
       ?'Laddare tillagda via Add charger-formulärets interna Spara. Kontrollera och tryck sedan WME:s globala Spara.'
       :'Inlagt i WME-fältet. Kontrollera och tryck WME:s Spara när du är nöjd.');
   return true;
  }catch(e){
   console.error('[WPI] Kunde inte lägga in förslag',key,e);
   wpiDiag('wme-write-failed',{field:key,message:String(e.message||e)});
   if(options.throwOnError)throw e;
   if(!options.silent)note('Kunde inte lägga in: '+String(e.message||e));
   return false;
  }
 }


 async function applyAllProposals(source){
  const view=aiView(current,source);
  if(!view.ai){note('Importera AI-svaret först.');return;}

  const venueId=String(current.place.id);
  const stillSelected=()=>selectedVenueId()===venueId&&String(current?.place?.id||'')===venueId;

  // Fånga charger-förslaget innan andra fält ändrar WME/DOM.
  // Den manuella ✎-knappen fungerar, så bulk ska använda exakt samma
  // addChargersToWme()-rutin med ett stabilt, redan fångat värde.
  const skipped=skipFieldsFor(current);
  const chargerValue=skipped.has('chargers')?null:proposalFor(view,'chargers')?.text;

  const order=[
   'name','category','street','houseNumber','city','description',
   'locationInVenue','network','cost','paymentMethods','accessType',
   'website','phone','services','hours'
  ];

  const labels={
   name:'Namn',category:'Kategori',street:'Gatunamn',houseNumber:'Husnummer',city:'Ort',
   description:'Beskrivning',locationInVenue:'Location in venue',network:'Network',
   cost:'Kostnad',paymentMethods:'Betalsätt',accessType:'Access type',
   website:'Webbplats',phone:'Telefon',services:'Services',hours:'Öppettider',
   chargers:'Laddare'
  };

  const skippedCount=applicableProposalKeys(view).filter(key=>skipped.has(key)).length;
  const skippedText=skippedCount?`, ${skippedCount} bortvalda hoppades över`:'';
  const values=new Map(order.flatMap(key=>{
   if(skipped.has(key))return [];
   const proposal=proposalFor(view,key);
   if(!proposal)return [];
   return has(proposal.text)?[[key,proposal.text]]:[];
  }));
  const hasCharger=!!chargerValue;

  if(!values.size && !hasCharger){
   note('Inga åtgärdsförslag att lägga in.');
   return;
  }

  const ok=[],failed=[];

  for(const [key,value] of values){
   if(!stillSelected())return;
   note(`Lägger in ${labels[key]||key}…`);
   try{
    const done=await writeProposalToWme(key,{value,silent:true,throwOnError:true});
    if(done)ok.push(labels[key]||key);
   }catch(e){
    failed.push(`${labels[key]||key}: ${String(e.message||e)}`);
   }
   await sleep(120);
  }

  if(!stillSelected())return;
  // Laddare som ett eget steg med exakt samma rutin som den manuella raden.
  if(hasCharger){
   note('Lägger in Laddare…');
   try{
    invalidateChargingReadCache();
    await addChargersToWme(chargerValue,venueId);
    invalidateChargingReadCache();
    ok.push('Laddare');

    // Läs om WME-modellen efter charger-subformulärets interna Spara.
    if(!stillSelected())return;
    const v=sdk.DataModel.Venues.getById({venueId});
    let address=current.address;
    try{address=sdk.DataModel.Venues.getAddress({venueId});}catch(_){}
    current.place=v||current.place;
    current.address=address;
    current.audit=audit(current.place,current.address,look);
    await sleep(180);
   }catch(e){
    console.error('[WPI] Lägg in alla – Laddare',e);
    failed.push(`Laddare: ${String(e.message||e)}`);
   }
  }

  paint();

  if(failed.length){
   note(`${ok.length} fält inlagda${skippedText}. ${failed.length} misslyckades: ${failed.join(' | ')}. Kontrollera och tryck sedan WME:s Spara.`);
  }else{
   note(`${ok.length} fält inlagda${skippedText}. Kontrollera allt och tryck sedan WME:s Spara.`);
  }
 }
 function isPendingReviewCheck(r,check){
  if(check.field==='Verksamhetsstatus')return false;
  if(!['AVVIKER','SAKNAS I WME','MANUELL KONTROLL'].includes(check.status)||!has(check.suggestedValue))return false;
  const key=fieldKey(check.field);
  const proposal=key?reviewProposalFor(r,key):null;
  return !proposalMatchesWme(r,key,proposal)&&!(key&&okForKey(r,key));
 }

 // Redigering av hela WME-kolumnen (0.18.4). Utkastet hör till en plats och överlever att
 // panelen ritas om, till exempel när ett AI-svar kommer in medan du skriver.
 // Fält som ska hoppas över vid "Lägg in alla" (0.18.6). Valen gäller den markerade platsen
 // och nollställs när en annan plats väljs.
 const WPI_APPLY_KEYS=['name','category','street','houseNumber','city','description',
  'locationInVenue','network','cost','paymentMethods','accessType','website','phone','services','hours','chargers'];
 let wpiSkipFields={placeId:'',keys:new Set()};
 function skipFieldsFor(r){
  const id=String(r?.place?.id||'');
  if(wpiSkipFields.placeId!==id)wpiSkipFields={placeId:id,keys:new Set()};
  return wpiSkipFields.keys;
 }
 function applicableProposalKeys(view){
  return WPI_APPLY_KEYS.filter(key=>{
   const proposal=proposalFor(view,key);
   return !!proposal&&proposal.index!=='providerSearch'&&has(proposal.text)&&!(key==='chargers'&&chargersAreImported());
  });
 }
 var wmeEdit=null;
 const WPI_EDIT_ORDER=['name','category','street','houseNumber','city','description',
  'locationInVenue','network','cost','accessType','website','phone','services','hours'];
 const WPI_EDIT_LABELS={name:'Namn',category:'Kategori',street:'Gatunamn',houseNumber:'Husnummer',city:'Ort',
  description:'Beskrivning',locationInVenue:'Location in venue',network:'Network',cost:'Kostnad',
  accessType:'Access type',website:'Webbplats',phone:'Telefon',services:'Services',hours:'Öppettider'};
 const WPI_EDIT_HINTS={
  hours:'En rad per dagintervall, till exempel Mån–fre: 08:00–11:00, 12:00–17:00',
  services:'WME:s tjänstenamn separerade med kommatecken',
  category:'Ett kategorinamn från WME'
 };
 const wmeEditable=key=>WPI_EDIT_ORDER.includes(key);
 function wmeEditActive(r=current){
  return !!(wmeEdit&&r?.place&&wmeEdit.placeId===String(r.place.id));
 }
 function wmeEditValue(r,key){
  return wmeEdit?.values&&Object.prototype.hasOwnProperty.call(wmeEdit.values,key)
   ?String(wmeEdit.values[key]):String(currentComparableValue(r,key)??'');
 }
 function wmeEditChanged(r,key){
  return !!wmeEdit?.values&&Object.prototype.hasOwnProperty.call(wmeEdit.values,key)&&
   String(wmeEdit.values[key]).trim()!==String(currentComparableValue(r,key)??'').trim();
 }
 function wmeEditInput(r,key,label){
  const value=wmeEditValue(r,key);
  const changed=wmeEditChanged(r,key);
  const hint=WPI_EDIT_HINTS[key]||'';
  const common=`data-wpi-edit-field="${esc(key)}" aria-label="${esc(label)}"${hint?` title="${esc(hint)}"`:''} spellcheck="false" style="width:100%;box-sizing:border-box;font:inherit;font-size:11px;padding:2px 3px;border:1px solid ${changed?'#1467a8':'#b9c3c8'};border-radius:3px;background:${changed?'#eef5ff':'#fff'}"`;
  if(['description','hours','services'].includes(key)){
   const rows=Math.min(8,Math.max(key==='description'?3:2,value.split('\n').length));
   return `<textarea rows="${rows}" ${common}>${esc(value)}</textarea>`;
  }
  return `<input type="text" value="${esc(value)}" ${common}${key==='category'?' list="wpi-edit-categories"':''}>`;
 }
 async function applyWmeEdit(){
  if(!wmeEditActive())return;
  const venueId=String(current.place.id);
  const changes=WPI_EDIT_ORDER.filter(key=>wmeEditChanged(current,key))
   .map(key=>[key,String(wmeEdit.values[key]).trim()]);
  if(!changes.length){wmeEdit=null;paint();note('Inga ändringar att lägga in.');return;}
  await runWmeWrite(async()=>{
   const ok=[],failed=[];
   for(const [key,value] of changes){
    if(selectedVenueId()!==venueId||String(current?.place?.id||'')!==venueId){failed.push('platsen byttes');break;}
    const label=WPI_EDIT_LABELS[key]||key;
    note('Lägger in '+label+'…');
    try{
     if(await writeProposalToWme(key,{value,manual:true,silent:true,throwOnError:true})){
      ok.push(label);
      if(wmeEdit)delete wmeEdit.values[key];
     }
    }catch(e){failed.push(label+': '+String(e.message||e));}
    await sleep(120);
   }
   wpiDiag('wme-edit-applied',{fields:changes.length,ok:ok.length,failed:failed.length});
   if(!failed.length)wmeEdit=null;
   paint();
   note(failed.length
    ?`${ok.length} fält inlagda. ${failed.length} misslyckades: ${failed.join(' | ')}. Rätta och klicka → WME igen.`
    :`${ok.length} fält inlagda. Kontrollera och tryck sedan WME:s Spara.`);
  });
 }

 async function runWmeWrite(action){
  if(writingToWme){note('En inläggning pågår redan.');return;}
  writingToWme=true;
  try{
   try{buttonState();}catch(error){
    console.warn('[WPI] Kunde inte uppdatera knappstatus',error);
    wpiDiag('write-button-state-error',{message:String(error.message||error)});
   }
   await action();
  }finally{
   writingToWme=false;
   try{buttonState();}catch(error){console.warn('[WPI] Kunde inte återställa knappstatus',error);}
   scheduleMapStatusRefresh(150);
  }
 }

 function paint(){if(!current)return;
 const headerId=document.getElementById('wpi-header-id');
 if(headerId){
  const fullId=String(current.place?.id||'');
  headerId.innerHTML=fullId?`· ID <span title="${esc(fullId)}">${esc(fullId.slice(0,10))}…</span> <button type="button" data-wpi-copy-id="1" title="Kopiera hela ID-numret" aria-label="Kopiera ID" style="border:0;background:transparent;padding:0;margin:0;font-size:11px;line-height:1;cursor:pointer;color:#66717a">⧉</button>`:'';
 }

 const ai=current.ai;
 const resultKeys=current?.aiResults?Object.keys(current.aiResults).filter(k=>current.aiResults[k]):[];
 const hasChatResult=resultKeys.includes('chatgpt');
 const hasGeminiResult=resultKeys.includes('gemini');
 const setAiUsedStyle=(node,used)=>{
  if(!node)return;
  node.style.opacity=used?'0.38':'1';
  node.style.filter=used?'grayscale(1)':'none';
  node.title=(node.id.includes('chatgpt')?'ChatGPT':'Gemini')+(used?' – redan körd för aktuell plats; klicka för att köra igen':' – granska aktuell plats');
 };
 setAiUsedStyle(el('chatgpt-top'),hasChatResult);
 setAiUsedStyle(el('gemini-top'),hasGeminiResult);
 panel.style.width=resultKeys.length>1?'560px':'430px';
 let output='';

 if(ai){
  const unsubstantiated=ai.checks.filter(f=>['AVVIKER','SAKNAS I WME'].includes(f.status)&&(!f.sources.length||!has(f.suggestedValue)));
  const uncertain=[...ai.checks.filter(f=>f.field!=='Verksamhetsstatus'&&['KAN INTE VERIFIERAS','MANUELL KONTROLL'].includes(f.status) && !(fieldKey(f.field)==='hours'&&ai.verifiedOpeningHours?.value)),...unsubstantiated];
  const noSearch=uncertain.some(f=>/webbsökning kunde inte|extern verifiering saknas|utan tillgång till webbsökning|utan webbsökning/i.test([f.explanation,f.field,ai.summary].join(' ')));
  const activeName=aiSourceLabel(current.activeAiSource||'active');
  // Rubriken "AI: N åtgärdsförslag" och listan "N att kontrollera manuellt" togs bort i 0.17.30:
  // förslagen syns i tabellen och förklaringarna bakom ⓘ vid respektive fält.
  output+=comparisonTable(current);
  if(uncertain.length&&noSearch)
   output+=`<div style="border-top:1px solid #ddd;padding:7px 0;color:#8b6516">${esc(activeName)}: ingen extern faktakontroll.</div>`;
 }else{
  output+=comparisonTable(current);
 }

 output+='<small style="display:block;color:#64717a;margin-top:8px"></small>';
 // Fältet du skriver i behåller fokus och markering när panelen ritas om (0.18.4).
 const activeEdit=document.activeElement?.dataset?.wpiEditField&&content.contains(document.activeElement)
  ?{key:document.activeElement.dataset.wpiEditField,start:document.activeElement.selectionStart,end:document.activeElement.selectionEnd}:null;
 const activeReport=document.activeElement?.dataset?.wpiReportField&&content.contains(document.activeElement)
  ?{key:document.activeElement.dataset.wpiReportField,start:document.activeElement.selectionStart,end:document.activeElement.selectionEnd}:null;
 content.innerHTML=output;
 bindChargingPositionButton(content);
 bindChargerReport(content,activeReport);
 content.querySelector('[data-wpi-edit]')?.addEventListener('click',()=>{
  if(!current)return;
  wmeEdit={placeId:String(current.place.id),values:{}};
  wpiDiag('wme-edit-opened',{});
  paint();
  content.querySelector('[data-wpi-edit-field]')?.focus();
 });
 content.querySelector('[data-wpi-edit-cancel]')?.addEventListener('click',()=>{
  wmeEdit=null;
  paint();
  note('Redigeringen avbröts. Inget lades in.');
 });
 content.querySelector('[data-wpi-edit-apply]')?.addEventListener('click',()=>{
  applyWmeEdit().catch(e=>note('Kunde inte lägga in: '+String(e.message||e)));
 });
 content.querySelectorAll('[data-wpi-edit-field]').forEach(input=>input.addEventListener('input',()=>{
  if(!wmeEditActive())return;
  const key=input.dataset.wpiEditField;
  wmeEdit.values[key]=input.value;
  const changed=wmeEditChanged(current,key);
  input.style.borderColor=changed?'#1467a8':'#b9c3c8';
  input.style.background=changed?'#eef5ff':'#fff';
 }));
 if(activeEdit){
  const input=content.querySelector(`[data-wpi-edit-field="${activeEdit.key}"]`);
  if(input){input.focus();try{input.setSelectionRange(activeEdit.start,activeEdit.end);}catch(_){}}
 }
 content.querySelectorAll('[data-wpi-apply-source]').forEach(button=>{
  button.onclick=()=>runWmeWrite(()=>applyAllProposals(button.dataset.wpiApplySource))
   .catch(e=>note('Kunde inte lägga in alla: '+String(e.message||e)));
 });

 content.querySelectorAll('[data-wpi-skip-field]').forEach(box=>box.addEventListener('change',()=>{
  const keys=skipFieldsFor(current);
  if(box.checked)keys.delete(box.dataset.wpiSkipField);
  else keys.add(box.dataset.wpiSkipField);
  paint();
 }));
 const descToggle=(t,b)=>{
  const expanded=t.classList.toggle('wpi-expanded');
  // Utfälld text visas redan hel, så hovringsrutan behövs inte då.
  if(expanded){t.dataset.wpiTitle=t.title;t.removeAttribute('title');}
  else if(t.dataset.wpiTitle){t.title=t.dataset.wpiTitle;delete t.dataset.wpiTitle;}
  if(b){b.hidden=false;b.textContent=expanded?'visa mindre':'visa mer';}
 };
 content.querySelectorAll('[data-wpi-desc-toggle]').forEach(b=>b.addEventListener('click',()=>{
  const t=b.parentElement?.querySelector('.wpi-desc-clamp');
  if(t)descToggle(t,b);
 }));
 content.querySelectorAll('[data-wpi-desc-text]').forEach(t=>{
  const b=t.parentElement?.querySelector('[data-wpi-desc-toggle]');
  t.addEventListener('click',()=>{
   // Markerar man text för att kopiera ska den inte fällas ihop.
   if(String(window.getSelection?.()||'').trim())return;
   if(t.classList.contains('wpi-expanded')||t.scrollHeight>t.clientHeight+1)descToggle(t,b);
  });
 });
 const markClampedDescriptions=()=>content.querySelectorAll('[data-wpi-desc-text]').forEach(t=>{
  const b=t.parentElement?.querySelector('[data-wpi-desc-toggle]');
  const clamped=t.scrollHeight>t.clientHeight+1;
  t.style.cursor=clamped||t.classList.contains('wpi-expanded')?'pointer':'';
  if(b&&!t.classList.contains('wpi-expanded'))b.hidden=!clamped;
 });
 markClampedDescriptions();
 requestAnimationFrame(markClampedDescriptions);
 // Panelen kan vara dold vid ritningen eller ändra bredd; mät om när storleken ändras.
 try{
  content._wpiDescObserver?.disconnect();
  if(typeof ResizeObserver==='function'&&content.querySelector('[data-wpi-desc-text]')){
   content._wpiDescObserver=new ResizeObserver(()=>markClampedDescriptions());
   content._wpiDescObserver.observe(content);
  }
 }catch(_){}

 content.querySelectorAll('[data-wpi-comment-toggle]').forEach(button=>button.addEventListener('click',()=>{
  const box=button.closest('[data-wpi-proposal]')?.querySelector('[data-wpi-comment-box]');
  if(!box)return;
  box.hidden=!box.hidden;
  button.setAttribute('aria-expanded',String(!box.hidden));
 }));

 content.querySelector('[data-wpi-copy-id]')?.addEventListener('click',()=>{copy(String(current.place.id));note('ID kopierat.');});

 content.querySelectorAll('[data-wpi-copy-proposal]').forEach(b=>b.addEventListener('click',()=>{
  const source=b.dataset.wpiSource||'active';
  const view=aiView(current,source);
  const p=proposalFor(view,b.dataset.wpiCopyProposal);
  if(p?.text)copy(displaySuggestion({field:b.dataset.wpiCopyProposal,suggestedValue:p.text}));
 }));

 content.querySelectorAll('[data-wpi-write]').forEach(b=>b.addEventListener('click',()=>{
  const source=b.dataset.wpiSource||current.activeAiSource||'active';
  const key=b.dataset.wpiWrite;
  if(wmeEditActive()&&wmeEditable(key)){
   const proposal=proposalFor(aiView(current,source),key);
   if(!proposal?.text){note('Inget förslag att fylla i.');return;}
   let text=String(proposal.text);
   if(key==='hours'){try{const hours=parseHoursForWme(text);if(hours.length)text=formatWmeOpeningHours(hours);}catch(_){}}
   wmeEdit.values[key]=text;
   paint();
   content.querySelector(`[data-wpi-edit-field="${key}"]`)?.focus();
   note((WPI_EDIT_LABELS[key]||key)+' är ifyllt. Justera vid behov och klicka → WME.');
   return;
  }
  runWmeWrite(async()=>{
   const view=aiView(current,source);
   const proposal=proposalFor(view,key);
   if(!proposal?.text){note('Inget förslag kvar att lägga in.');return;}
   activateAiSource(source);
   await writeProposalToWme(key,{value:proposal.text,throwOnError:true});
  }).catch(e=>{
   console.error('[WPI] write',e);
   note('Kunde inte lägga in: '+String(e.message||e));
  });
 }));

 buttonState();
}

 const WPI_GATEWAY_URL_KEY='wpiAiGatewayUrl';
 const WPI_GATEWAY_TOKEN_KEY='wpiAiGatewayToken';

 let wpiAudioCtx=null;
 function wpiUnlockAudio(){
  try{
   const AC=window.AudioContext||window.webkitAudioContext;
   if(!AC)return;
   if(!wpiAudioCtx)wpiAudioCtx=new AC();
   if(wpiAudioCtx.state==='suspended')wpiAudioCtx.resume().catch(()=>{});
  }catch(_){}
 }
 function wpiPlayImportClick(){
  try{
   wpiUnlockAudio();
   const ctx=wpiAudioCtx;
   if(!ctx||ctx.state!=='running')return;
   const osc=ctx.createOscillator();
   const gain=ctx.createGain();
   osc.type='sine';
   osc.frequency.setValueAtTime(920,ctx.currentTime);
   gain.gain.setValueAtTime(0.0001,ctx.currentTime);
   gain.gain.exponentialRampToValueAtTime(0.045,ctx.currentTime+0.004);
   gain.gain.exponentialRampToValueAtTime(0.0001,ctx.currentTime+0.055);
   osc.connect(gain); gain.connect(ctx.destination);
   osc.start(ctx.currentTime); osc.stop(ctx.currentTime+0.06);
  }catch(_){}
 }

 function normalizeMissingDescription(result,wmeDescription){
  if(has(wmeDescription))return;
  for(const check of result.checks){
   if(fieldKey(check.field)!=='description'||check.status!=='ÖVERENSSTÄMMER')continue;
   const proposal=has(check.suggestedValue)&&check.sources.length
    ?{text:check.suggestedValue,sources:check.sources}:result.descriptionSuggestion;
   check.wmeValue='';
   check.status=proposal?'SAKNAS I WME':'KAN INTE VERIFIERAS';
   check.suggestedValue=proposal?.text||'';
   check.sources=proposal?.sources||[];
   check.explanation=proposal?'Beskrivning saknas i WME.':'Beskrivning saknas i WME och AI-svaret gav inget källbelagt förslag.';
  }
 }

 // 0.18.45: loggar om svaret har operatörens webbplats som källa, för Chargers och för hela svaret.
 // Bara ja/nej och antal loggas, inga adresser.
 function logChargingOperatorSources(parsed,source){
  try{
   if(!current||!isChargingStation(current))return;
   const op=chargingOperatorFor(current,currentChargingData());
   if(!op||!arr(op.domains).length)return;
   const urls=list=>arr(list).map(s=>String(s?.url||'')).filter(Boolean);
   const chargers=urls(parsed.checks.find(c=>fieldKey(c.field)==='chargers')?.sources);
   const all=[...parsed.checks.flatMap(c=>urls(c.sources)),...urls(parsed.sources)];
   wpiDiag('charging-operator-source',{source,from:op.from,chargerSources:chargers.length,
    chargersFromOperator:chargers.some(url=>chargingOperatorHost(url,op)),anyFromOperator:all.some(url=>chargingOperatorHost(url,op))});
  }catch(_){}
 }
 function importAiResultObject(result,source='manual',{sourceFetchFailed=false}={}){
  if(!current)throw Error('Ingen WME-plats vald.');
  const parsed=parseAi(JSON.stringify(result),current.place.id);
  normalizeMissingDescription(parsed,current.place.description);
  if(sourceFetchFailed)parsed.sourceFetchFailed=true;
  if(arr(current.place?.openingHours).length && !parsed.checks.some(c=>fieldKey(c.field)==='hours') && !parsed.verifiedOpeningHours){
   parsed.checks.push({
    field:'Öppettider',
    status:'MANUELL KONTROLL',
    wmeValue:formatWmeOpeningHours(current.place.openingHours),
    suggestedValue:'',
    explanation:'AI-svaret saknade verifiering av öppettider.',
    sources:[]
   });
  }
  if(!current.aiResults)current.aiResults={};
  current.aiResults[source]=parsed;
  logChargingOperatorSources(parsed,source);
  current.activeAiSource=source;
  current.ai=parsed;
  paint();
  buttonState();
  wpiPlayImportClick();
 }


 function gmRequest(opts){
  const modern=(typeof GM!=='undefined' && typeof GM.xmlHttpRequest==='function') ? GM.xmlHttpRequest : null;
  const legacy=(typeof GM_xmlhttpRequest==='function') ? GM_xmlhttpRequest : null;
  if(!modern && !legacy) return Promise.reject(Error('Tampermonkeys nätverks-API saknas. Kontrollera scriptets @grant-rader.'));

  return new Promise((resolve,reject)=>{
   let done=false;
   const finish=(fn,val)=>{if(done)return;done=true;fn(val);};
   const req={
    ...opts,
    onload:r=>finish(resolve,r),
    onerror:r=>finish(reject,Error(
      'Tampermonkey nätverksfel'+
      (r?.status?' · HTTP '+r.status:'')+
      (r?.statusText?' · '+r.statusText:'')
    )),
    ontimeout:()=>finish(reject,Error('Anropet svarade inte inom '+(opts.timeout/1000)+' sekunder.')),
    onabort:()=>finish(reject,Error('Anropet avbröts.'))
   };
   try{
    const ret=(modern||legacy)(req);
    if(ret && typeof ret.then==='function'){
     ret.then(r=>finish(resolve,r)).catch(e=>finish(reject,e));
    }
   }catch(e){
    finish(reject,e);
   }
  });
 }

 function geminiSourceExcerpt(lines){
  const limit=14000;
  const full=lines.join('\n');
  if(full.length<=limit)return full;

  const relevant=new Set();
  lines.forEach((line,index)=>{
   const contactLabel=/öppet|lunch|telefon|besöksadress|vår station|\b0\d{1,3}[ -]\d/i;
   const streetAddress=/\b[\p{L}-]*(?:gata|gatan|väg|vägen|gränd|torget|allé|allén|plan|stigen)\s+\d|\b\d{3}\s*\d{2}\s+\p{L}/iu;
   const openingInterval=/\b\d{1,2}[:.]\d{2}\s*[–—-]\s*\d{1,2}[:.]\d{2}\b/;
   if(contactLabel.test(line)||streetAddress.test(line)||openingInterval.test(line)){
    for(let i=Math.max(0,index-2);i<Math.min(lines.length,index+5);i++)relevant.add(i);
   }
  });
  return (relevant.size?lines.filter((_,index)=>relevant.has(index)).join('\n'):full).slice(0,limit);
 }

 function geminiStructuredStoreText(content,url,storeAddress){
  if(!storeAddress?.name||!storeAddress.street||!storeAddress.city)return '';
  const days={
   monday:'Måndag',tuesday:'Tisdag',wednesday:'Onsdag',thursday:'Torsdag',
   friday:'Fredag',saturday:'Lördag',sunday:'Söndag',
  };
  const time=/^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/;
  const entities=[...content.querySelectorAll('script[type="application/ld+json"]')].flatMap(script=>{
   try{return [JSON.parse(script.textContent)];}catch(_){return [];}
  });
  const matches=[];
  for(let i=0;i<entities.length&&i<250;i++){
   const entity=entities[i];
   if(Array.isArray(entity)){
    entities.push(...entity.slice(0,250));
    continue;
   }
   if(!entity||typeof entity!=='object')continue;
   entities.push(...arr(entity['@graph']).slice(0,250),entity.mainEntity);
   const address=entity.address;
   if(typeof entity.name!=='string'||norm(entity.name)!==norm(storeAddress.name)||
      typeof address?.streetAddress!=='string'||norm(address.addressLocality)!==norm(storeAddress.city))continue;
   if(entity.url){
    try{
     if(geminiWebsiteKey(new URL(entity.url,url).href)!==geminiWebsiteKey(url))continue;
    }catch(_){continue;}
   }
   const text=address.streetAddress+'\n'+address.addressLocality;
   const exactAddress={...storeAddress,providerHouseNumber:storeAddress.houseNumber};
   if(!matchingGeminiStorePages([{url,title:entity.name,text}],exactAddress).length)continue;
   const hours=arr(entity.openingHoursSpecification).flatMap(period=>{
    if(!period||period.validFrom||period.validThrough||
       !time.test(period.opens)||!time.test(period.closes))return [];
    const periodDays=Array.isArray(period.dayOfWeek)?period.dayOfWeek:[period.dayOfWeek];
    return periodDays.flatMap(day=>{
     const label=days[String(day??'').split(/[/#]/).pop().toLowerCase()];
     return label?[label+' '+period.opens+'–'+period.closes]:[];
    });
   });
   const lines=[
    entity.name,text,
    typeof entity.telephone==='string'&&entity.telephone.trim()?'Telefon: '+entity.telephone.trim():'',
    hours.length?'Ordinarie öppettider:\n'+hours.join('\n'):'',
    typeof entity.description==='string'?entity.description.slice(0,2500):'',
   ];
   matches.push(lines.filter(Boolean).join('\n'));
  }
  const unique=[...new Set(matches)];
  return unique.length===1?unique[0]:'';
 }

 function geminiDiagnosticSourceUrl(raw){
  try{
   const url=new URL(raw);
   if(!/^https?:$/.test(url.protocol)||url.username||url.password)return '';
   const parts=url.pathname.split('/').map(part=>decodeURIComponent(part));
   const safeParts=parts.map((part,index)=>{
    if(!part)return part;
    const value=part;
    return !/^[\p{L}\p{N}._~-]{1,64}$/u.test(value)||
     /(?:auth|token|session|credential|password|secret)[._~-]/i.test(value)||
     /^(?:auth|token|session|credential|password|secret|key)$/i.test(parts[index-1]||'')||
     /[a-zA-Z0-9_-]{28,}/.test(value)?'[maskerat]':encodeURIComponent(part);
   });
   return url.origin+safeParts.join('/');
  }catch(_){return '';}
 }

 function suffixedHouseNumber(value){
  return String(value??'').trim().match(/^(\d+)\s*(\p{L})$/u);
 }

 function geminiManualHouseNumberEvidence(text,address,url){
  const suffix=suffixedHouseNumber(address.houseNumber);
  if(!text||!suffix)return {};
  const words=value=>String(value??'').normalize('NFC').toLowerCase().replace(/\s+/g,' ').trim();
  const street=words(address.street).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  if(!street)return {manualHouseNumberUnverified:true};
  const numberStart='(?:^|[^\\p{L}\\p{N}])'+street+' '+suffix[1];
  const exactAddress=new RegExp(numberStart+' ?'+words(suffix[2])+'(?=$|[^\\p{L}\\p{N}])','u');
  const sourceText=words(text);
  if(exactAddress.test(sourceText))return {};
  const bareAddress=new RegExp(numberStart+'(?=$|[^\\p{L}\\p{N}])(?! +\\p{L}(?=$|[^\\p{L}\\p{N}]))','u');
  return bareAddress.test(sourceText)?
   {manualBaseHouseNumberSource:{title:'Inklistrad källtext',url}}:
   {manualHouseNumberUnverified:true};
 }

 function geminiMetadataStoreAddress(content,page,address){
  if(!address?.street||!address.houseNumber||!address.city||isGeminiHomepage(new URL(page.url)))return null;
  const canonical=content.querySelector('link[rel="canonical"]')?.getAttribute('href');
  const metadata=content.querySelector('meta[name="description"]')?.getAttribute('content')?.trim();
  if(!canonical||!metadata||metadata.length>1000)return null;
  try{
   if(geminiWebsiteKey(new URL(canonical,page.url).href)!==geminiWebsiteKey(page.url))return null;
  }catch(_){return null;}
  if(!matchingGeminiStorePages([{...page,text:page.title}],{...address,street:''}).length)return null;
  const candidate={...page,text:metadata};
  if(!matchingGeminiStorePages([candidate],address).length)return null;
  const exact={...address,providerHouseNumber:address.houseNumber};
  return {metadata,metadataPartialAddress:!matchingGeminiStorePages([candidate],exact).length};
 }

 async function fetchGeminiSource(url,storeAddress,token){
  if(token)wpiDiag('gemini-source-page-request',{url:geminiDiagnosticSourceUrl(url)},token);
  const response=await gmRequest({
   method:'GET',url:url.href,anonymous:true,timeout:15000,
   headers:{Accept:'text/html,application/xhtml+xml'}
  });
   if(token)wpiDiag('gemini-source-page-response',{
    http:response.status,url:geminiDiagnosticSourceUrl(response.finalUrl||url.href)
   },token);
   if(response.status<200||response.status>=300)throw Error('Källsidan gav HTTP '+response.status+'.');
   const finalUrl=new URL(response.finalUrl||url.href);
   if(finalUrl.protocol!=='https:'||finalUrl.username||finalUrl.password)throw Error('Källsidan omdirigerades till en ogiltig adress.');
   const template=document.createElement('template');
   template.innerHTML=String(response.responseText||'').slice(0,1500000);
   const links=[...template.content.querySelectorAll('a[href]')].flatMap(link=>{
    try{
     const target=new URL(link.getAttribute('href'),finalUrl);
     if(target.origin!==finalUrl.origin||target.username||target.password||
        target.pathname.replace(/\/+$/,'')===finalUrl.pathname.replace(/\/+$/,''))return [];
     return [{url:target,label:link.textContent.trim()}];
    }catch(_){return [];}
   });
   const contactUrl=links.find(({url})=>
    /\/(?:kontakta(?:-oss)?|kontakt(?:-oss)?|contact(?:-us)?|hitta-oss)(?:\.[a-z]+)?\/?$/i.test(url.pathname))?.url;
   const storeDirectoryUrl=links.find(({url,label})=>
    /^(?:(?:våra|alla) )?(?:butiker|varuhus|filialer|anläggningar)$|^(?:hitta (?:din )?butik|store locator)$/i.test(label)||
    /\/(?:vara-(?:butiker|varuhus|filialer|anlaggningar)|butiker|varuhus|store-locator)\/?$/i.test(url.pathname))?.url;
   const structuredText=geminiStructuredStoreText(template.content,finalUrl.href,storeAddress);
   template.content.querySelectorAll('script, style, template, svg, nav, noscript, [hidden]').forEach(node=>node.remove());
   template.content.querySelectorAll('p, div, li, br, h1, h2, h3, h4, td').forEach(node=>node.after(document.createTextNode('\n')));
   const lines=template.content.textContent.split(/\n+/).map(line=>line.trim()).filter(Boolean);
   const title=template.content.querySelector('title')?.textContent||'';
   const text=geminiSourceExcerpt(lines);
   const page={url:finalUrl.href,text,title,contactUrl,storeDirectoryUrl};
   if(storeAddress&&!matchingGeminiStorePages([page],storeAddress).length){
    if(structuredText){
     page.text=structuredText;
     page.title=structuredText.split('\n',1)[0];
    }else{
     const match=geminiMetadataStoreAddress(template.content,page,storeAddress);
     if(match){
      page.text='Sidans metabeskrivning om butiken: '+match.metadata+'\n\n'+page.text;
      page.metadataPartialAddress=match.metadataPartialAddress;
     }
    }
   }
   if(!page.text)throw Error('Ingen läsbar text på källsidan.');
   return page;
 }

 async function geminiSourcePages(sourceUrl,token,storeAddress){
  const {contactUrl,storeDirectoryUrl,...sourcePage}=await fetchGeminiSource(sourceUrl,storeAddress,token);
  const {url}=sourcePage;
  const pages=[sourcePage];
  const homepage=isGeminiHomepage(new URL(url));
  const followDirectory=storeAddress&&storeDirectoryUrl&&
   (homepage||!matchingGeminiStorePages(pages,storeAddress).length);
  const followLinks=[...new Set([followDirectory?storeDirectoryUrl?.href:'',contactUrl?.href].filter(Boolean))];
  for(const link of followLinks){
   try{
    const {url:linkedUrl,text,title,metadataPartialAddress}=await fetchGeminiSource(new URL(link),storeAddress,token);
    if(new URL(linkedUrl).origin!==new URL(url).origin||pages.some(item=>item.url===linkedUrl))continue;
    const linkedPage={url:linkedUrl,text,title,metadataPartialAddress};
    if(homepage&&link===storeDirectoryUrl?.href&&!isGeminiHomepage(new URL(linkedUrl))&&
       matchingGeminiStorePages([linkedPage],storeAddress).length){
     pages[0]=linkedPage;
    }else{
     pages.push(linkedPage);
    }
   }catch(_){
    wpiDiag('gemini-linked-page-fetch-failed',{},token);
   }
  }
  return pages;
 }

 async function testGatewayHealth(base){
  const health=base.replace(/\/+$/,'')+'/health';
  aiStatus('Testar anslutning till AI-servern…'); aiServerState('busy','kontrollerar…');
  const r=await gmRequest({
   method:'GET',
   url:health,
   timeout:20000,
   headers:{'Accept':'application/json'}
  });
  const status=Number(r?.status||0);
  const raw=String(r?.responseText||'');
  let body=null;
  try{body=JSON.parse(raw);}catch(_){}
  if(status<200||status>=300){
   const main=String(body?.error||('Health HTTP '+status));
   const detail=String(body?.detail||'').trim();
   throw Error(main+(detail && detail!==main ? ' · '+detail : ''));
  }
  if(!body?.ok)throw Error('AI-serverns /health svarade, men inte med ok=true.');
  aiServerState('ok',`${body.model||'AI'} · ansluten`);
  return body;
 }

 function formatAiUsage(meta){
  const u=meta?.usage||{};
  const input=Number(u.inputTokens||0);
  const output=Number(u.outputTokens||0);
  const thinking=Number(u.thinkingTokens||0);
  const total=Number(u.totalTokens||0);
  const searches=Number(meta?.searchRequests||0);
  const usd=Number(meta?.estimatedModelCostUsd||0);

  const p=[];
  if(input)p.push(`in ${input.toLocaleString('sv-SE')}`);
  if(output)p.push(`ut ${output.toLocaleString('sv-SE')}`);
  if(thinking)p.push(`thinking ${thinking.toLocaleString('sv-SE')}`);
  if(total)p.push(`tot ${total.toLocaleString('sv-SE')}`);
  if(searches)p.push(`Google-sök ${searches}`);
  if(Number.isFinite(usd)&&usd>0)p.push(`modell ≈ $${usd.toFixed(4)}`);
  return p.join(' · ');
 }
 async function reviewWithGateway(){
  if(!current)return;
  aiServerState('busy','arbetar…');
  const base=String(el('gateway-url').value||'').trim().replace(/\/+$/,'');
  if(!base)throw Error('Ange adressen till WPI AI Gateway först.');
  const url=/\/review$/i.test(base)?base:base+'/review';
  const token=String(el('gateway-token').value||'').trim();
  const prompt=aiPrompt(
   current,
   sourceHintValue(),
   isChargingStation(current)?currentChargingData():null
  );

  el('ai-review').disabled=true;
  aiUsage('');
  note('AI-granskning startad…');

  try{
   const health=await testGatewayHealth(base);
   aiStatus(`AI-server OK · ${health.model||'modell ok'} · skickar platsen…`);

   const payload=JSON.stringify({
    placeId:String(current.place.id),
    prompt
   });

   const startedAt=Date.now();
   const ticker=setInterval(()=>{
    const s=Math.floor((Date.now()-startedAt)/1000);
    aiStatus(`Gemini arbetar… ${s} s`);
   },1000);

   let result;
   try{
    result=await gmRequest({
     method:'POST',
     url,
     headers:{
      'Content-Type':'application/json',
      'Accept':'application/json',
      ...(token?{'X-WPI-Token':token}:{})
     },
     data:payload,
     timeout:240000
    });
   }finally{
    clearInterval(ticker);
   }

   const statusCode=Number(result?.status||0);
   const responseText=String(result?.responseText||'');
   aiStatus('Svar mottaget från AI-servern. Tolkar resultat…');

   let body=null;
   try{body=JSON.parse(responseText);}catch(_){}

   if(statusCode<200||statusCode>=300 || body?.ok===false){
    const main=String(body?.error||('HTTP '+statusCode));
    const detail=String(body?.detail||'').trim();
    const extra=detail && detail!==main ? ' · '+detail : '';
    throw Error(main+extra);
   }
   if(!body?.result)throw Error('AI-servern returnerade inget result-objekt.');

   importAiResultObject(body.result,'gateway');
  aiServerState('ok',`${body.model||'AI'} · ansluten`);
   const elapsedSeconds=Math.max(1,Math.round((Date.now()-startedAt)/1000));
   aiStatus(`Klar · ${body.model||'AI'} · ${elapsedSeconds} s`);
   aiUsage(formatAiUsage(body));
   note(`AI-granskning klar${body.model?' · '+body.model:''} · ${elapsedSeconds} s. Kontrollera källorna före ändring.`);
  }catch(e){
   const msg=String(e?.message||e);
   aiStatus('Fel: '+msg);
   note('AI-fel: '+msg);
   throw e;
  }finally{
   buttonState();
  }
 }

 // 0.18.27: laddstationernas egna fält, lästa via WME:s SDK. Kolumnerna visas när listan har
 // minst en laddstation. Andra platser får tomma rutor där.
 // 0.18.28: samma laddfält som i WPI-panelen. Läge (Location in venue) och Laddare läses ur WME:s
 // äldre datamodell eller ur panelen när platsen har varit vald; annars grå ruta.
 // Skapad (0.18.29) är en upplysning och räknas inte när Dölj kompletta avgör om raden är klar.
 // 0.18.36: Position (avstånd till adressens husnummer eller gata i WME) och Dubblett (annan
 // laddstation inom 50 m). De räknas bara som ofullständiga när de är gula eller röda.
 const MAP_CHARGING_COLUMNS=[['creator','Skapad'],['location','Läge'],['network','Nätverk'],['cost','Kostnad'],['payment','Betalsätt'],['access','Åtkomst'],['chargers','Laddare'],['position','Position'],['duplicate','Dubblett']];
 function mapChargingStatus(v){
  if(!venueIsChargingStation(v))return null;
  const id=String(v.id),data=chargingSdkData(id),model=chargingModelData(id);
  const cached=chargingDataCache.get(id)||{},cachedChargers=chargerCache.get(id)?.rows||[];
  const na=title=>({state:'na',title});
  const notReadable='WPI kan inte läsa fältet här. Välj platsen i WME och öppna fliken med fältet.';
  const cell=(value,label,missing)=>has(value)?{state:'ok',title:label+': '+value}:{state:'bad',title:missing};
  const creator={origin:chargingOrigin(id)};
  const positionResult=chargingPositionCached(id);
  const position=positionResult?{state:positionResult.state,title:positionResult.text}:{state:'na',title:'Kontrollerar läget…'};
  const duplicateStatus=chargingDuplicateStatus(id);
  const duplicate={state:duplicateStatus.state,title:duplicateStatus.title};
  const location=model?.locationInVenue!==undefined?cell(model.locationInVenue,'Location in venue','Location in venue saknas')
   :cached.read?.locationInVenue?cell(cached.locationInVenue,'Location in venue','Location in venue saknas'):na(notReadable);
  const chargerRows=model?.chargers||(cachedChargers.length?cachedChargers:null);
  const chargers=chargerRows?(chargerRows.length?{state:'ok',title:'Laddare:\n'+chargerRowsText(chargerRows)}:{state:'bad',title:'Laddare saknas'})
   :na(notReadable);
  if(!data){
   const sdkNa=na('WPI kan inte läsa laddfälten här. Välj platsen i WME.');
   return {creator,location,network:sdkNa,cost:sdkNa,payment:sdkNa,access:sdkNa,chargers,position,duplicate};
  }
  return {
   creator,
   location,
   chargers,
   position,
   duplicate,
   network:cell(data.network,'Network','Nätverk saknas'),
   cost:data.cost&&data.cost!==CHARGING_COST_LABELS.COST_TYPE_UNSPECIFIED?{state:'ok',title:'Kostnad: '+data.cost}:{state:'bad',title:'Kostnad saknas'},
   payment:cell(data.paymentMethods,'Betalsätt','Betalsätt saknas'),
   access:cell(data.accessType,'Access type','Åtkomst saknas')
  };
 }
 // Är något WME-fält inte grönt? Laddfälten räknas för laddstationer.
 const MAP_CHARGING_INFO_COLUMNS=new Set(['position','duplicate']);
 const mapStatusIncomplete=status=>MAP_STATUS_COLUMNS.some(([key])=>status?.[key]?.state!=='ok')||
  (!!status?.charging&&MAP_CHARGING_COLUMNS.some(([key])=>key!=='creator'&&(MAP_CHARGING_INFO_COLUMNS.has(key)
   ?['warn','bad'].includes(status.charging[key]?.state):status.charging[key]?.state!=='ok')));

 const MAP_STATUS_COLUMNS=[
  ['category','Kat.'],
  ['address','Adress'],
  ['description','Beskr.'],
  ['provider','Provider'],
  ['website','Webb'],
  ['phone','Tel.'],
  ['services','Services'],
  ['hours','Tider']
 ];

 // Rutornas färger: blå väntar (startkö, GPT som väntar på Gemini, Gemini i kö), röd arbetar,
 // grön svar klart, svart sparat eller markerat, gul fel eller avbrutet, grå ingen granskning.
 const MAP_WAIT_COLOR='#3d7cc9';
 // Förklaring med samma färgade rutor som i tabellen (0.17.33): GPT och Gemini samt WME-fälten
 // står på en rad direkt ovanför tabellhuvudet.
 function mapLegendItem(color,label){
  return `<span style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap"><span style="display:inline-block;width:11px;height:11px;border-radius:2px;background:${color};box-shadow:inset 0 0 0 1px #0002"></span>${esc(label)}</span>`;
 }

 function mapStatusDot(state,title=''){
  const cfg={
   ok:['#239a55','Ifyllt och strukturellt rimligt'],
   warn:['#d49700','Finns men bör kontrolleras'],
   bad:['#c9362b','Saknas eller uppenbart ogiltigt'],
   na:['#c4ccd1','Kan inte läsas']
  }[state]||['#d49700','Kontrollera'];
  return `<span title="${esc(title||cfg[1])}" style="display:inline-block;width:14px;height:14px;border-radius:3px;background:${cfg[0]};box-shadow:inset 0 0 0 1px #0002"></span>`;
 }

 // Anropas när nya servicesprofiler har hämtats, så att kartstatus och tabell följer dem.
 function wpiProfilesChanged(){
  try{const n=panel.querySelector('#wpi-profiles-status');if(n)n.textContent=wpiProfilesStatus();}catch(_){}
  try{if(document.getElementById('wpi-map-status-overlay'))renderMapStatus();}catch(_){}
  try{if(current)paint();}catch(_){}
 }
 function mapStatusForVenue(v){
  let a={};
  try{a=sdk.DataModel.Venues.getAddress({venueId:String(v.id)})||{};}catch(_){}

  const street=firstName(a.streetName,a.street,a.address?.streetName,a.address?.street,v.streetName,v.address?.streetName,v.address?.street);
  const house=firstName(a.houseNumber,a.house_number,a.address?.houseNumber,v.houseNumber,v.address?.houseNumber);

  const catCount=arr(v.categories).length;
  const desc=String(v.description||'').trim();
  const providerCount=arr(v.externalProviderIds).length;
  const web=String(v.url||'').trim();
  const ph=String(v.phone||'').trim();
  const serviceCount=arr(v.services).length;
  const hrs=arr(v.openingHours);

  // 0.18.28: orten räknas också, som raden Ort i WPI-panelen.
  const city=firstName(a.cityName,a.city,a.address?.cityName,a.address?.city,a.locality,a.municipalityName,v.cityName,v.city,v.address?.cityName,v.address?.city);
  const addressMissing=[!has(street)&&'gata',!has(house)&&'husnummer',!has(city)&&'ort'].filter(Boolean);
  let addressState='bad';
  if(!addressMissing.length)addressState='ok';
  else if(addressMissing.length<3)addressState='warn';

  let descState='bad';
  if(desc.length>=8)descState='ok';
  else if(desc.length)descState='warn';

  let webState='bad';
  if(web)webState=safeUrl(web)?'ok':'warn';

  let phoneState='bad';
  if(ph)phoneState=/^\+?[0-9 ()\-./]{6,}$/.test(ph)?'ok':'warn';

  let hoursState='bad';
  if(hrs.length){
   // 7:00 och 07:00 är båda giltiga. Före 0.18.5 gav 7:00 en gul ruta (0.18.5).
   const valid=hrs.every(h=>
    arr(h.days).length &&
    wmeHourValid(h.fromHour) &&
    wmeHourValid(h.toHour)
   );
   hoursState=valid?'ok':'warn';
  }

  return {
   category:{
    state:catCount?'ok':'bad',
    title:catCount?`${catCount} kategori(er)`:'Kategori saknas'
   },
   address:{
    state:addressState,
    title:addressState==='ok'?`${street} ${house}, ${city}`:
      `Saknas: ${addressMissing.join(', ')}`
   },
   description:{
    state:descState,
    title:descState==='ok'?'Beskrivning finns':
      descState==='warn'?'Beskrivningen är mycket kort':'Beskrivning saknas'
   },
   provider:{
    state:providerCount===1?'ok':providerCount===0?'bad':'warn',
    title:providerCount===1?'1 provider registrerad':
      providerCount===0?'Service provider saknas':`${providerCount} providers registrerade`
   },
   website:{
    state:webState,
    title:webState==='ok'?web:webState==='warn'?'Webbadressen bör kontrolleras':'Webbplats saknas'
   },
   phone:{
    state:phoneState,
    title:phoneState==='ok'?ph:phoneState==='warn'?'Telefonformatet bör kontrolleras':'Telefon saknas'
   },
   services:(()=>{
    if(!serviceCount)return {state:'bad',title:'Services saknas'};
    // Gul när Alltid-services enligt servicesprofilen saknas (0.18.6).
    const missing=profileMissingInWme(v);
    return missing.length
     ?{state:'warn',title:'Saknar enligt profil: '+missing.map(wpiServiceLabelById).join(', ')}
     :{state:'ok',title:`${serviceCount} service(s)`};
   })(),
   hours:{
    state:hoursState,
    title:hoursState==='ok'?`${hrs.length} öppettidsintervall`:
      hoursState==='warn'?'Öppettider finns men bör kontrolleras':'Öppettider saknas'
   },
   ...(venueIsChargingStation(v)?{charging:mapChargingStatus(v)}:{})
  };
 }

 function mapStatusRepresentativePoint(v){
  const g=v?.geometry;
  if(!g)return null;
  if(g.type==='Point'&&Array.isArray(g.coordinates))return g.coordinates;
  if(g.type==='Polygon'){
   const ring=Array.isArray(g.coordinates)&&Array.isArray(g.coordinates[0])?g.coordinates[0]:[];
   let sx=0,sy=0,n=0;
   for(const c of ring){
    if(Array.isArray(c)&&Number.isFinite(Number(c[0]))&&Number.isFinite(Number(c[1]))){
     sx+=Number(c[0]); sy+=Number(c[1]); n++;
    }
   }
   return n?[sx/n,sy/n]:null;
  }
  return null;
 }

 function mapStatusExtentBounds(extent){
  if(!extent)return null;

  // Common SDK/object shapes.
  const pick=(...xs)=>xs.find(x=>Number.isFinite(Number(x)));
  const minX=pick(extent.minX,extent.left,extent.west,extent.xmin,extent.minLon,extent.minLng,extent[0]);
  const minY=pick(extent.minY,extent.bottom,extent.south,extent.ymin,extent.minLat,extent[1]);
  const maxX=pick(extent.maxX,extent.right,extent.east,extent.xmax,extent.maxLon,extent.maxLng,extent[2]);
  const maxY=pick(extent.maxY,extent.top,extent.north,extent.ymax,extent.maxLat,extent[3]);

  if([minX,minY,maxX,maxY].some(x=>x===undefined))return null;
  return {
   minX:Number(minX),minY:Number(minY),
   maxX:Number(maxX),maxY:Number(maxY)
  };
 }

 function mapStatusPointInExtent(point,bounds){
  if(!bounds)return true;
  if(!Array.isArray(point)||point.length<2)return false;
  const x=Number(point[0]),y=Number(point[1]);
  if(!Number.isFinite(x)||!Number.isFinite(y))return false;
  return x>=Math.min(bounds.minX,bounds.maxX)&&x<=Math.max(bounds.minX,bounds.maxX)&&
         y>=Math.min(bounds.minY,bounds.maxY)&&y<=Math.max(bounds.minY,bounds.maxY);
 }

 function mapStatusVisibleVenues(){
  let venues=[];
  try{venues=arr(sdk.DataModel.Venues.getAll());}
  catch(e){console.warn('[WPI] Venues.getAll misslyckades',e);return [];}

  let extent=null;
  try{extent=sdk.Map.getMapExtent?.();}catch(_){}

  // WME SDK getMapExtent() returns GeoJSON BBox:
  // [left, bottom, right, top] in WGS84.
  let bounds=null;
  if(Array.isArray(extent) && extent.length>=4){
   const nums=extent.slice(0,4).map(Number);
   if(nums.every(Number.isFinite)){
    bounds={minX:nums[0],minY:nums[1],maxX:nums[2],maxY:nums[3]};
   }
  }
  if(!bounds)bounds=mapStatusExtentBounds(extent);

  // If extent cannot be interpreted, return nothing instead of stale venues
  // from a previously loaded area.
  if(!bounds){
   console.warn('[WPI] Kunde inte tolka aktuell kartutbredning',extent);
   return [];
  }

  return venues.filter(v=>{
   const p=mapStatusRepresentativePoint(v);
   return p && mapStatusPointInExtent(p,bounds);
  });
 }

 let mapStatusPosition=null;
 let mapStatusCollapsed=false;
 const deletedMapVenueIds=new Set();

 function mapVenueIsDeleted(venueId,loaded=false){
  const id=String(venueId);
  try{
   const deleted=sdk.DataModel.isDeleted({dataModelName:'venues',objectId:id});
   if(deleted===true)deletedMapVenueIds.add(id);
   // A live object with a cleared deletion flag can return after Undo.
   if(deleted===false&&deletedMapVenueIds.has(id)&&(loaded||sdk.DataModel.Venues.getById({venueId:id})))
    deletedMapVenueIds.delete(id);
  }catch(_){
   // WME throws for unloaded objects. Keep any confirmed deletion.
  }
  return deletedMapVenueIds.has(id);
 }

 function renderMapStatusIfOpen(){
  if(document.getElementById('wpi-map-status-overlay'))renderMapStatus();
 }

 // Fältprickarna läser platsen direkt ur WME. Före 0.18.2 ritades översikten bara om vid
 // sparande i WME, ångra och kartbyte, så värden som WPI-fliken lagt in syntes inte förrän
 // senare. Ändringar från WPI-fliken, WME:s egna fält och ångra/gör om ritar nu om tabellen.
 function scheduleMapStatusRefresh(delay=250){
  if(!document.getElementById('wpi-map-status-overlay'))return;
  clearTimeout(scheduleMapStatusRefresh.timer);
  scheduleMapStatusRefresh.timer=setTimeout(()=>{
   scheduleMapStatusRefresh.timer=0;
   try{renderMapStatusIfOpen();}catch(error){console.warn('[WPI] Kunde inte uppdatera kartöversikten',error);}
  },delay);
 }

 // Uppföljningsrader utanför kartvyn visade tidigare fälten från när granskningen startade.
 // Finns platsen kvar i WME:s datamodell används de aktuella värdena och raden uppdateras.
 function liveMapRowStatus(job){
  const id=String(job?.placeId||'');
  if(!id)return job?.mapRow?.status||null;
  try{
   const venue=sdk.DataModel.Venues.getById({venueId:id});
   if(venue&&has(venue.name)){
    const status=mapStatusForVenue(venue);
    if(job.mapRow){
     job.mapRow.status=status;
     job.mapRow.venue={...job.mapRow.venue,name:venue.name,modificationData:venue.modificationData??job.mapRow.venue?.modificationData};
    }
    return status;
   }
  }catch(_){
   // Platsen är inte inläst. Använd ögonblicksbilden.
  }
  return job?.mapRow?.status||null;
 }

 function handleMapVenueDeleted({dataModelName,objectIds}){
  if(dataModelName!=='venues')return;
  for(const id of arr(objectIds))deletedMapVenueIds.add(String(id));
  setTimeout(renderMapStatusIfOpen,0);
 }

 let wpiPanelPosition=null;

 function positionWindow(element,left,top){
  const rect=element.getBoundingClientRect();
  const root=document.documentElement;
  const x=Math.min(Math.max(0,left),Math.max(0,root.clientWidth-rect.width));
  const y=Math.min(Math.max(0,top),Math.max(0,root.clientHeight-rect.height));
  Object.assign(element.style,{transform:'none',left:x+'px',top:y+'px',right:'auto',bottom:'auto'});
  return {left:x,top:y};
 }

 function enableWindowDrag(element,header,move,onStart){
  let drag=null;
  header.onpointerdown=e=>{
   if(!e.isPrimary||e.button!==0||e.target.closest('button'))return;
   const rect=element.getBoundingClientRect();
   drag={pointerId:e.pointerId,x:e.clientX-rect.left,y:e.clientY-rect.top};
   onStart?.();
   header.setPointerCapture(e.pointerId);
   e.preventDefault();
  };
  header.onpointermove=e=>{
   if(drag?.pointerId===e.pointerId)move(e.clientX-drag.x,e.clientY-drag.y);
  };
  header.onlostpointercapture=()=>{drag=null;};
 }

 enableWindowDrag(panel,el('panel-header'),(left,top)=>{wpiPanelPosition=positionWindow(panel,left,top);});
 const panelResize=new ResizeObserver(()=>{
  if(wpiPanelPosition&&panel.offsetWidth)wpiPanelPosition=positionWindow(panel,wpiPanelPosition.left,wpiPanelPosition.top);
 });
 panelResize.observe(panel);

 function positionMapStatus(ov,left,top){
  mapStatusPosition=positionWindow(ov,left,top);
 }

 function setupMapStatusWindow(ov){
  const header=ov.querySelector('#wpi-map-status-header');
  const toggle=ov.querySelector('#wpi-map-status-collapse');
  const filters=ov.querySelector('#wpi-map-status-filters');
  const table=ov.querySelector('#wpi-map-status-table');
  const refreshButton=ov.querySelector('#wpi-map-status-refresh');
  const legend=ov.querySelector('#wpi-map-status-legend');

  const updateLayout=()=>{
   for(const item of [filters,table,refreshButton,legend])item.style.display=mapStatusCollapsed?'none':'';
   if(!mapStatusCollapsed){filters.style.display='flex';legend.style.display='flex';}
   applyMapStatusSize(ov);
   toggle.textContent=mapStatusCollapsed?'+':'−';
   toggle.title=mapStatusCollapsed?'Fäll ut kartöversikten':'Fäll ihop kartöversikten';
   toggle.setAttribute('aria-label',toggle.title);
   toggle.setAttribute('aria-expanded',String(!mapStatusCollapsed));
   if(mapStatusPosition)positionMapStatus(ov,mapStatusPosition.left,mapStatusPosition.top);
  };
  toggle.onclick=()=>{
   closeMapStatusCategoryPopup();
   mapStatusCollapsed=!mapStatusCollapsed;
   updateLayout();
  };

  enableWindowDrag(ov,header,(left,top)=>positionMapStatus(ov,left,top),closeMapStatusCategoryPopup);
  enableMapStatusResize(ov,ov.querySelector('#wpi-map-status-resize-e'),'e',updateLayout);
  enableMapStatusResize(ov,ov.querySelector('#wpi-map-status-resize-s'),'s',updateLayout);
  enableMapStatusResize(ov,ov.querySelector('#wpi-map-status-resize-se'),'se',updateLayout);
  // Hovring över en rad markerar platsen på WME-kartan (0.18.32).
  table.addEventListener('mouseover',event=>{
   const row=event.target?.closest?.('[data-map-row]');
   if(row)showMapHover(row.getAttribute('data-map-row'));else clearMapHover();
  });
  table.addEventListener('mouseleave',clearMapHover);

  updateLayout();
 }

 // 0.18.32–0.18.33: kartöversikten kan göras bredare med högerkanten, och lägre med nederkanten.
 // Bredden stannar när alla kolumner syns, så att Plats-kolumnen inte breddas. Höjden kan bara
 // minskas: annars sätter innehållet höjden som förut. När översikten blir lägre rullar listan
 // så att den valda platsens rad syns, ner till en enda synlig rad. Dubbelklick ger standardstorleken.
 const MAP_STATUS_SIZE_KEY='wpi-map-status-size-v1';
 const loadMapStatusSize=()=>{
  try{const value=GM_getValue(MAP_STATUS_SIZE_KEY,null);return value&&typeof value==='object'?value:{};}catch(_){return {};}
 };
 function applyMapStatusSize(ov){
  const size=loadMapStatusSize(),handles=ov.querySelectorAll('[id^="wpi-map-status-resize-"]');
  handles.forEach(handle=>{handle.style.display=mapStatusCollapsed?'none':'';});
  if(mapStatusCollapsed){
   Object.assign(ov.style,{width:'min(360px, calc(100vw - 12px))',height:'',maxHeight:'86vh'});
   return;
  }
  const width=Number(size.width)>0?Math.round(size.width):880,height=Number(size.height)>0?Math.round(size.height):0;
  ov.style.width=`min(${width}px, calc(100vw - 12px))`;
  ov.style.height='';
  ov.style.maxHeight=height?`min(${height}px, 86vh)`:'86vh';
  capMapStatusWidth(ov);
 }
 // Bredden när alla kolumner syns: tabellens minsta bredd plus ram, marginal och rullningslist.
 function mapStatusMaxWidth(ov){
  const table=ov?.querySelector?.('#wpi-map-status-table');
  const content=parseFloat(table?.firstElementChild?.style?.minWidth||'')||0;
  if(!table||!content||!table.clientWidth||!ov.offsetWidth)return 0;
  return Math.ceil(content+ov.offsetWidth-table.clientWidth);
 }
 function capMapStatusWidth(ov){
  if(!ov||mapStatusCollapsed)return;
  const max=mapStatusMaxWidth(ov);
  if(max&&ov.offsetWidth>max+1)ov.style.width=max+'px';
 }
 // Höjden med en enda synlig rad: allt utom listan, plus rubrikraden och den valda raden.
 function mapStatusMinHeight(ov){
  const table=ov.querySelector('#wpi-map-status-table');
  if(!table||!ov.offsetHeight)return 0;
  const row=table.querySelector('[data-map-selected="1"]')||table.querySelector('[data-map-row]');
  const head=table.firstElementChild?.matches?.('[data-map-row]')?0:(table.firstElementChild?.offsetHeight||0);
  return Math.ceil(ov.offsetHeight-table.clientHeight+head+(row?.offsetHeight||0))+1;
 }
 function mapStatusNaturalHeight(ov){
  const previous=ov.style.maxHeight;
  ov.style.maxHeight='86vh';
  const natural=ov.offsetHeight;
  ov.style.maxHeight=previous;
  return natural;
 }
 function enableMapStatusResize(ov,handle,mode,done){
  if(!handle)return;
  handle.ondblclick=()=>{
   GM_setValue(MAP_STATUS_SIZE_KEY,{});
   done();
  };
  handle.onpointerdown=event=>{
   if(!event.isPrimary||event.button!==0||mapStatusCollapsed)return;
   event.preventDefault();event.stopPropagation();
   closeMapStatusCategoryPopup();
   const rect=ov.getBoundingClientRect();
   // Vänsterkanten står still medan bredden ändras.
   positionMapStatus(ov,rect.left,rect.top);
   const start={x:event.clientX,y:event.clientY,width:rect.width,height:rect.height,left:rect.left,top:rect.top};
   try{handle.setPointerCapture(event.pointerId);}catch(_){}
   const root=document.documentElement;
   const maxWidth=mapStatusMaxWidth(ov)||Infinity;
   const natural=mode==='e'?0:mapStatusNaturalHeight(ov);
   const minHeight=mode==='e'?0:(mapStatusMinHeight(ov)||120);
   let height=0;
   const move=moveEvent=>{
    if(mode!=='s'){
     const width=Math.max(520,Math.min(start.width+moveEvent.clientX-start.x,root.clientWidth-start.left-4,maxWidth));
     ov.style.width=Math.round(width)+'px';
    }
    if(mode!=='e'){
     height=Math.round(Math.max(minHeight,Math.min(start.height+moveEvent.clientY-start.y,natural||Infinity)));
     ov.style.maxHeight=height+'px';
     highlightMapSelection(true);
    }
   };
   const finish=()=>{
    handle.removeEventListener('pointermove',move);
    handle.removeEventListener('pointerup',finish);
    handle.removeEventListener('pointercancel',finish);
    const previous=loadMapStatusSize();
    // Höjden sparas bara när översikten gjorts lägre än innehållet.
    const savedHeight=mode==='e'?(previous.height||0):(height&&(!natural||height<natural-2)?height:0);
    GM_setValue(MAP_STATUS_SIZE_KEY,{width:mode==='s'?(previous.width||0):Math.round(ov.offsetWidth||parseFloat(ov.style.width)||0),height:savedHeight});
    done();
   };
   handle.addEventListener('pointermove',move);
   handle.addEventListener('pointerup',finish);
   handle.addEventListener('pointercancel',finish);
  };
 }


 // 0.18.36: positions- och dubblettkontroll för laddstationer, enbart ur WME:s egna data.
 // Referens för var stationen borde ligga är adressens husnummer i WME (SDK:ns HouseNumbers),
 // annars närmaste punkt på adressens gata. Inga externa källor används. Gränserna bygger på
 // WME:s övningsläge i Stockholm 20 dec 2026: stationer med husnummer låg 4–64 m från numret,
 // och tre feed-stationer hade en redigerarskapad station 13–46 m bort.
 const CHARGING_POS_OK_M=75,CHARGING_POS_FAR_M=250,CHARGING_DUP_M=50;
 const CHARGING_HN_TTL_MS=5*60*1000;
 const chargingHouseNumberCache=new Map();   // segmentId -> {at,list}
 const chargingPositionCache=new Map();      // venueId -> {key,result}
 const chargingPositionPending=new Set();
 const chargingPositionFinished=new Set();
 let chargingPositionTimer=null,chargingPositionQueue=Promise.resolve();

 function geoDistanceMeters(a,b){
  const rad=d=>d*Math.PI/180,R=6371008.8;
  const dLat=rad(b[1]-a[1]),dLon=rad(b[0]-a[0]);
  const h=Math.sin(dLat/2)**2+Math.cos(rad(a[1]))*Math.cos(rad(b[1]))*Math.sin(dLon/2)**2;
  return 2*R*Math.asin(Math.min(1,Math.sqrt(h)));
 }
 // Närmaste punkt på en linje (lokal plan projektion, tillräckligt exakt på några kilometer).
 function nearestPointOnLine(point,coords){
  let best=null;
  const kx=Math.cos(point[1]*Math.PI/180);
  for(let i=1;i<arr(coords).length;i++){
   const a=coords[i-1],b=coords[i];
   const ax=(a[0]-point[0])*kx,ay=a[1]-point[1],bx=(b[0]-point[0])*kx,by=b[1]-point[1];
   const dx=bx-ax,dy=by-ay,len=dx*dx+dy*dy;
   const t=len?Math.max(0,Math.min(1,-(ax*dx+ay*dy)/len)):0;
   const q=[a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];
   const d=geoDistanceMeters(point,q);
   if(!best||d<best.distance)best={distance:d,point:q};
  }
  return best;
 }
 function venuePoint(geometry){
  if(geometry?.type==='Point')return geometry.coordinates;
  const ring=geometry?.type==='Polygon'?arr(geometry.coordinates[0]):geometry?.type==='MultiPolygon'?arr(geometry.coordinates?.[0]?.[0]):[];
  const pts=ring.slice(0,ring.length>1&&ring[0][0]===ring[ring.length-1][0]&&ring[0][1]===ring[ring.length-1][1]?-1:undefined);
  if(!pts.length)return null;
  return [pts.reduce((s,p)=>s+p[0],0)/pts.length,pts.reduce((s,p)=>s+p[1],0)/pts.length];
 }
 function chargingVenue(venueId){
  try{return sdk.DataModel.Venues.getById({venueId:String(venueId)})||null;}catch(_){return null;}
 }
 function chargingAddressParts(venueId){
  let a={};
  try{a=sdk.DataModel.Venues.getAddress({venueId:String(venueId)})||{};}catch(_){a={};}
  const v=chargingVenue(venueId)||{};
  return {
   street:cleanUiValue(firstName(a.streetName,a.street,a.address?.streetName,a.address?.street,v.streetName,v.address?.streetName,v.address?.street)),
   houseNumber:cleanUiValue(firstName(a.houseNumber,a.house_number,a.address?.houseNumber,v.houseNumber,v.address?.houseNumber)),
   city:cleanUiValue(firstName(a.cityName,a.city,a.address?.cityName,a.address?.city,a.locality,v.cityName,v.city,v.address?.cityName,v.address?.city))
  };
 }
 // AI-förslagets adress, när granskningen föreslår en annan gata eller ett annat husnummer.
 function chargingAiAddress(r){
  const checks=arr(r?.ai?.checks);
  const value=field=>{
   const c=checks.find(item=>item.field===field);
   return c&&['AVVIKER','SAKNAS I WME'].includes(c.status)?cleanUiValue(c.suggestedValue):'';
  };
  const street=value('Gatunamn'),houseNumber=value('Husnummer'),city=value('Ort');
  if(!street&&!houseNumber)return null;
  const wme=chargingAddressParts(r.place.id);
  return {street:street||wme.street,houseNumber:houseNumber||wme.houseNumber,city:city||wme.city};
 }
 function chargingStreetSegments(address){
  const wantedStreet=norm(address.street),wantedCity=norm(address.city);
  if(!wantedStreet)return [];
  let segments=[];
  try{segments=arr(sdk.DataModel.Segments.getAll());}catch(_){return [];}
  const streetCache=new Map();
  const street=id=>{
   if(!streetCache.has(id)){
    let st=null,city='';
    try{st=sdk.DataModel.Streets.getById({streetId:id});}catch(_){st=null;}
    try{if(st?.cityId!=null)city=sdk.DataModel.Cities.getById({cityId:st.cityId})?.name||'';}catch(_){city='';}
    streetCache.set(id,{name:norm(st?.name),city:norm(city)});
   }
   return streetCache.get(id);
  };
  return segments.filter(seg=>seg?.geometry?.type==='LineString'&&[seg.primaryStreetId,...arr(seg.alternateStreetIds)]
   .some(id=>{if(id==null)return false;const st=street(id);return st.name===wantedStreet&&(!wantedCity||!st.city||st.city===wantedCity);}));
 }
 async function chargingHouseNumbers(segmentIds){
  const now=Date.now();
  const missing=segmentIds.filter(id=>{const c=chargingHouseNumberCache.get(id);return !c||now-c.at>CHARGING_HN_TTL_MS;});
  for(let i=0;i<missing.length;i+=100){
   const chunk=missing.slice(i,i+100);
   const list=arr(await sdk.DataModel.HouseNumbers.fetchHouseNumbers({segmentIds:chunk}));
   for(const id of chunk)chargingHouseNumberCache.set(id,{at:now,list:list.filter(h=>String(h.segmentId)===String(id))});
  }
  return segmentIds.flatMap(id=>chargingHouseNumberCache.get(id)?.list||[]);
 }
 function chargingPositionState(distance){
  return distance<CHARGING_POS_OK_M?'ok':distance<=CHARGING_POS_FAR_M?'warn':'bad';
 }
 function addressLabel(address){
  return [address.street+(address.houseNumber?' '+address.houseNumber:''),address.city].filter(Boolean).join(', ');
 }
 // Resultat: {state, distance, point, reference:{kind:'house'|'street',point}, address, text}
 async function chargingPositionFor(venueId,address){
  const venue=chargingVenue(venueId);
  const point=venuePoint(venue?.geometry);
  const label=addressLabel(address);
  if(!point)return {state:'na',text:'WPI kan inte läsa stationens läge.'};
  if(!address.street)return {state:'na',point,address,text:'Adressen saknar gata, så läget kan inte jämföras.'};
  const segments=chargingStreetSegments(address);
  if(!segments.length)return {state:'na',point,address,
   text:`Gatan ${address.street} finns inte i den inlästa kartan. Zooma ut eller flytta kartan och kontrollera igen.`};
  let house=null;
  if(address.houseNumber){
   try{
    const numbers=await chargingHouseNumbers(segments.map(seg=>seg.id));
    const wanted=norm(address.houseNumber);
    const hits=numbers.filter(h=>norm(h.number)===wanted&&h.geometry?.type==='Point');
    for(const h of hits){
     const d=geoDistanceMeters(point,h.geometry.coordinates);
     if(!house||d<house.distance)house={distance:d,point:h.geometry.coordinates};
    }
   }catch(error){wpiDiag('charging-position-hn-error',{message:String(error?.message||error).slice(0,120)});}
  }
  if(house){
   const m=Math.round(house.distance);
   const state=chargingPositionState(house.distance);
   return {state,distance:house.distance,point,address,reference:{kind:'house',point:house.point},
    text:state==='ok'?`Ligger ${m} m från ${label} (husnummer i WME).`:
     `Ligger ${m} m från ${label} (husnummer i WME). Antingen ligger stationen fel eller så är adressen fel.`};
  }
  let street=null;
  for(const seg of segments){
   const near=nearestPointOnLine(point,seg.geometry.coordinates);
   if(near&&(!street||near.distance<street.distance))street=near;
  }
  if(!street)return {state:'na',point,address,text:'WPI kunde inte mäta avståndet till gatan.'};
  const m=Math.round(street.distance);
  const state=chargingPositionState(street.distance);
  const why=address.houseNumber?`husnummer ${address.houseNumber} finns inte i WME`:'adressen saknar husnummer';
  return {state,distance:street.distance,point,address,reference:{kind:'street',point:street.point},
   text:`Ligger ${m} m från ${address.street} (närmaste punkt på gatan, ${why}).`+(state==='ok'?'':' Kontrollera läget.')};
 }
 function chargingPositionKey(venueId,address){
  const p=venuePoint(chargingVenue(venueId)?.geometry);
  return JSON.stringify([p?p.map(x=>x.toFixed(6)):null,address.street,address.houseNumber,address.city]);
 }
 // Synkron läsning för SPK och panelen. Saknas ett aktuellt resultat beräknas det i bakgrunden,
 // och tabellen eller panelen ritas om när det är klart.
 function chargingPositionCached(venueId,address=chargingAddressParts(venueId),cacheId=String(venueId)){
  const key=chargingPositionKey(venueId,address);
  const hit=chargingPositionCache.get(cacheId);
  if(hit&&hit.key===key)return hit.result;
  if(!chargingPositionPending.has(cacheId)){
   chargingPositionPending.add(cacheId);
   // En beräkning i taget, så att SPK inte startar många husnummerhämtningar samtidigt.
   chargingPositionQueue=chargingPositionQueue.then(()=>chargingPositionFor(venueId,address)).then(result=>{
    chargingPositionCache.set(cacheId,{key,result});
   }).catch(error=>{
    chargingPositionCache.set(cacheId,{key,result:{state:'na',text:'Kontrollen misslyckades: '+String(error?.message||error).slice(0,100)}});
   }).finally(()=>{
    chargingPositionPending.delete(cacheId);
    chargingPositionFinished.add(cacheId);
    clearTimeout(chargingPositionTimer);
    chargingPositionTimer=setTimeout(()=>{
     const finished=[...chargingPositionFinished];chargingPositionFinished.clear();
     try{scheduleMapStatusRefresh(50);}catch(_){}
     // Panelen ritas bara om när resultatet gäller den valda stationen.
     const selected=String(current?.place?.id||'');
     try{if(selected&&finished.some(item=>item===selected||item===selected+'|ai'))paint();}catch(_){}
    },150);
   });
  }
  return null;
 }

 // Dubbletter: andra laddstationer inom 50 m i den inlästa kartan.
 function chargingDuplicates(venueId){
  const id=String(venueId);
  const point=venuePoint(chargingVenue(id)?.geometry);
  if(!point)return null;
  let venues=[];
  try{venues=arr(sdk.DataModel.Venues.getAll());}catch(_){return null;}
  const own=chargingOrigin(id)?.kind;
  return venues.filter(v=>String(v.id)!==id&&venueIsChargingStation(v)).map(v=>{
   const p=venuePoint(v.geometry);
   if(!p)return null;
   const distance=geoDistanceMeters(point,p);
   if(distance>CHARGING_DUP_M)return null;
   const origin=chargingOrigin(String(v.id))?.kind;
   let network='';
   try{network=chargingSdkApi()?.getNetwork?.({venueId:String(v.id)})||'';}catch(_){network='';}
   // Feed mot en station som inte är feed (redigerare, eller skapare som WME inte har läst in).
   const likely=(own==='feed')!==(origin==='feed');
   return {id:String(v.id),name:cleanUiValue(v.name)||'(namnlös)',distance,point:p,origin,network,likely};
  }).filter(Boolean).sort((a,b)=>a.distance-b.distance);
 }
 function chargingDuplicateStatus(venueId){
  const list=chargingDuplicates(venueId);
  if(!list)return {state:'na',title:'WPI kan inte läsa stationens läge.',list:[]};
  if(!list.length)return {state:'ok',title:'Ingen annan laddstation inom '+CHARGING_DUP_M+' m.',list};
  const likely=list.some(item=>item.likely);
  const lines=list.map(item=>`${item.name} – ${Math.round(item.distance)} m, ${chargingOriginLabel({kind:item.origin})}${item.network?', '+item.network:''}`);
  return {state:likely?'bad':'warn',list,
   title:(likely?'Trolig dubblett (en från Waze feed, en från redigerare):\n':'Möjlig dubblett:\n')+lines.join('\n')};
 }

 // Kartan: stationen, referenspunkten med streckad linje och eventuella dubbletter.
 const CHARGING_POSITION_LAYER='wpi-charging-position';
 let chargingPositionLayer=null,chargingPositionShown='';
 function ensureChargingPositionLayer(){
  if(chargingPositionLayer!==null)return chargingPositionLayer;
  try{
   sdk.Map.addLayer({layerName:CHARGING_POSITION_LAYER,styleRules:[
    {predicate:p=>p.kind==='line',style:{strokeColor:'#1a73e8',strokeWidth:3,strokeOpacity:0.95,strokeDashstyle:'dash'}},
    {predicate:p=>p.kind==='target',style:{pointRadius:9,graphicName:'circle',fillColor:'#1a73e8',fillOpacity:0.9,strokeColor:'#ffffff',strokeWidth:3}},
    {predicate:p=>p.kind==='station',style:{pointRadius:16,graphicName:'circle',fillOpacity:0,strokeColor:'#ff6d00',strokeWidth:4}},
    {predicate:p=>p.kind==='dup',style:{pointRadius:16,graphicName:'circle',fillColor:'#c9362b',fillOpacity:0.15,strokeColor:'#c9362b',strokeWidth:3}}
   ]});
   // WME:s husnummer- och platsmarkörer ligger kring z-index 6200 och täckte annars markeringarna.
   try{sdk.Map.setLayerZIndex({layerName:CHARGING_POSITION_LAYER,zIndex:10000});}catch(_){}
   chargingPositionLayer=true;
  }catch(error){
   chargingPositionLayer=false;
   wpiDiag('charging-position-layer-error',{message:String(error?.message||error).slice(0,160)});
  }
  return chargingPositionLayer;
 }
 function clearChargingPositionMap(){
  if(!chargingPositionShown)return;
  chargingPositionShown='';
  try{if(chargingPositionLayer)sdk.Map.removeAllFeaturesFromLayer({layerName:CHARGING_POSITION_LAYER});}catch(_){}
 }
 function showChargingPositionOnMap(venueId,result,duplicates){
  const id=String(venueId);
  if(chargingPositionShown===id){clearChargingPositionMap();return false;}
  clearChargingPositionMap();
  const point=result?.point||venuePoint(chargingVenue(id)?.geometry);
  if(!point||!ensureChargingPositionLayer())return false;
  const features=[{type:'Feature',id:'wpi-pos-station',geometry:{type:'Point',coordinates:point},properties:{kind:'station'}}];
  const target=result?.reference?.point;
  if(target){
   features.push({type:'Feature',id:'wpi-pos-line',geometry:{type:'LineString',coordinates:[point,target]},properties:{kind:'line'}});
   features.push({type:'Feature',id:'wpi-pos-target',geometry:{type:'Point',coordinates:target},properties:{kind:'target'}});
  }
  arr(duplicates).forEach((item,index)=>features.push({type:'Feature',id:'wpi-pos-dup-'+index,geometry:{type:'Point',coordinates:item.point},properties:{kind:'dup'}}));
  try{
   sdk.Map.addFeaturesToLayer({layerName:CHARGING_POSITION_LAYER,features});
   chargingPositionShown=id;
   const pts=features.map(f=>f.geometry.type==='Point'?f.geometry.coordinates:null).filter(Boolean);
   const pad=0.0004;
   const bbox=[Math.min(...pts.map(p=>p[0]))-pad,Math.min(...pts.map(p=>p[1]))-pad,Math.max(...pts.map(p=>p[0]))+pad,Math.max(...pts.map(p=>p[1]))+pad];
   if(pts.length>1)sdk.Map.zoomToExtent({bbox});
   wpiDiag('charging-position-map',{reference:result?.reference?.kind||'',duplicates:arr(duplicates).length,distance:Math.round(result?.distance||0)});
   return true;
  }catch(error){
   wpiDiag('charging-position-map-error',{message:String(error?.message||error).slice(0,160)});
   return false;
  }
 }

 // Rad i WPI-panelen under "Skapad av".
 function chargingPositionBlock(r){
  const id=String(r.place.id);
  const wmeAddress=chargingAddressParts(id);
  const results=[{label:'WME-adressen',result:chargingPositionCached(id,wmeAddress,id)}];
  const ai=chargingAiAddress(r);
  if(ai&&addressLabel(ai)!==addressLabel(wmeAddress))
   results.push({label:'AI-förslagets adress',result:chargingPositionCached(id,ai,id+'|ai'),ai:true});
  const dup=chargingDuplicateStatus(id);
  const line=({label,result})=>{
   if(!result)return `<div>${mapStatusDot('na','Kontrollerar…')} <span style="color:#64717a">${esc(label)}: kontrollerar…</span></div>`;
   return `<div style="display:flex;gap:6px;align-items:flex-start">${mapStatusDot(result.state,result.text)}<span><b>${esc(label)}:</b> ${esc(result.text)}</span></div>`;
  };
  const dupLine=`<div style="display:flex;gap:6px;align-items:flex-start">${mapStatusDot(dup.state,dup.title)}<span><b>Dubbletter:</b> ${esc(
   dup.state==='ok'?dup.title:dup.state==='na'?dup.title:(dup.state==='bad'?'Trolig dubblett: ':'Möjlig dubblett: ')+
    dup.list.map(item=>`${item.name} (${Math.round(item.distance)} m, ${chargingOriginLabel({kind:item.origin})})`).join('; '))}</span></div>`;
  const shown=chargingPositionShown===id;
  return `<div data-wpi-charging-position style="display:grid;gap:3px;padding:4px 5px;border-bottom:1px solid #c8d0d4;font-size:11px;line-height:1.3">
   ${results.map(line).join('')}${dupLine}
   <div><button type="button" data-wpi-charging-map title="Visa stationen, var adressen ligger och eventuella dubbletter på kartan">${shown?'Dölj på kartan':'Visa på kartan'}</button>
   <small style="color:#64717a"> Blå punkt = adressen i WME, röd ring = annan laddstation inom ${CHARGING_DUP_M} m.</small></div>
  </div>`;
 }
 function bindChargingPositionButton(content){
  content.querySelector('[data-wpi-charging-map]')?.addEventListener('click',()=>{
   if(!current?.place?.id)return;
   const id=String(current.place.id);
   const ai=chargingAiAddress(current);
   const aiResult=ai?chargingPositionCache.get(id+'|ai')?.result:null;
   const wmeResult=chargingPositionCache.get(id)?.result;
   // Med ett AI-förslag som avviker visas AI-adressens punkt, annars WME-adressens.
   const result=aiResult?.reference?aiResult:wmeResult;
   showChargingPositionOnMap(id,result,chargingDuplicateStatus(id).list);
   paint();
  });
 }


 // 0.18.42: rapport om fel laddare. Laddarnas antal, typ och effekt går ofta inte att ändra i WME
 // (importerade från Waze feed). Rapporten blir en rad i Google-arket WPI – Charger reports, via en
 // Apps Script-webbapp som bara kan lägga till rader. Utan adress kan raden bara kopieras.
 // 0.18.43: webbappen är distribuerad (Kör som ägaren, åtkomst Alla). Adressen är inte arkets länk.
 // 0.18.44: arket är på engelska. Webbappen översätter skapare och kontakttyp; den kopierade raden
 // och förhandsvisningen använder samma engelska värden (Editor, Type 2, status New).
 const WPI_CHARGER_REPORT_URL='https://script.google.com/macros/s/AKfycbzMfd3QEWANGcpku2bP6FzyM8G9YKwy1txyhMXmGniv-tWRfX3nMttbET40qYy5v5JXWw/exec';
 const CHARGER_PLUG_TYPES=['CCS2','CHAdeMO','Typ 2 - Mennekes','Typ 1 - J1772','Tesla','Schuko'];
 let chargerReport=null;
 function chargerRowsFromText(text){
  return String(text??'').split(/\n|,(?=\s*\d+\s*×)/).map(line=>line.trim()).filter(Boolean).map(line=>{
   let m=line.match(/^(\d+)\s*×\s*(.+?)\s*·\s*(\d+(?:[.,]\d+)?)\s*kW$/i);
   if(m)return {count:Number(m[1]),plug:m[2].trim(),kw:String(m[3]).replace(',','.')};
   m=line.match(/^(\d+)\s*×\s*(\d+(?:[.,]\d+)?)\s*kW$/i);
   if(m)return {count:Number(m[1]),plug:'',kw:String(m[2]).replace(',','.')};
   return null;
  }).filter(Boolean);
 }
 const chargerReportRowText=row=>`${row.count} × ${row.plug?row.plug+' · ':''}${row.kw} kW`;
 const chargerReportRowsText=rows=>arr(rows).map(chargerReportRowText).join(', ');
 const CHARGER_REPORT_ORIGINS={'Waze feed':'Waze feed','Redigerare':'Editor','Okänd':'Unknown'};
 const chargerReportSheetText=text=>String(text??'').replace(/\bTyp (\d)/g,'Type $1');
 function chargerReportWmeRows(){
  try{return arr(currentChargingData()?.chargers).map(row=>({count:Number(row.count)||1,plug:String(row.plug||''),kw:String(row.kw||'')}));}
  catch(_){return [];}
 }
 // AI-källor att fylla i från: förslaget på Laddare, annars kontrollradens källor.
 function chargerReportOptions(r){
  const out=[];
  for(const key of ['chatgpt','gemini','gateway','manual']){
   if(!r?.aiResults?.[key])continue;
   const view=aiView(r,key);
   const proposal=reviewProposalFor(view,'chargers');
   const check=view.ai?.checks?.find(c=>fieldKey(c.field)==='chargers');
   const rows=proposal?chargerRowsFromText(proposal.text):[];
   const links=[...new Set(arr(proposal?.sources?.length?proposal.sources:check?.sources).map(source=>String(source?.url||'')).filter(url=>/^https:\/\//i.test(url)))].slice(0,5);
   if(rows.length)out.push({key,label:aiSourceLabel(key),rows,links});
  }
  return out;
 }
 function chargerReportFill(state,option){
  state.from=option?option.key:'wme';
  state.rows=option?option.rows.map(row=>({...row})):chargerReportWmeRows();
  if(!state.rows.length)state.rows=[{count:1,plug:'CCS2',kw:''}];
  state.links=option?option.links.join('\n'):'';
  state.error='';
 }
 function chargerReportOpen(r){
  const state={placeId:String(r.place.id),rows:[],from:'wme',links:'',note:'',error:'',status:'',sending:false,sent:false};
  const options=chargerReportOptions(r);
  chargerReportFill(state,options[0]||null);
  chargerReport=state;
  wpiDiag('charger-report-opened',{options:options.length,from:state.from,rows:state.rows.length});
 }
 function wmeReporterName(){
  const tries=[
   ()=>sdk.State.getUserInfo()?.userName,
   ()=>host.W?.loginManager?.user?.getUsername?.(),
   ()=>host.W?.loginManager?.user?.userName,
   ()=>host.W?.loginManager?.user?.attributes?.userName
  ];
  for(const t of tries){try{const v=String(t()||'').trim();if(v)return v;}catch(_){}}
  return '';
 }
 function chargerReportLinks(state){
  return String(state.links||'').split(/\s+/).map(s=>s.trim()).filter(Boolean);
 }
 function chargerReportProblem(state){
  if(!state.rows.length)return 'Lägg till minst en rad i rättelsen.';
  for(const row of state.rows){
   if(!(Number.isInteger(Number(row.count))&&Number(row.count)>0))return 'Antal ska vara ett heltal större än 0 på varje rad.';
   if(!String(row.plug||'').trim())return 'Ange kontakttyp på varje rad.';
   if(!(Number(row.kw)>0))return 'Ange effekt i kW på varje rad.';
  }
  const links=chargerReportLinks(state);
  if(links.length>5)return 'Högst fem källor.';
  if(links.some(url=>!/^https:\/\/\S{4,300}$/i.test(url)))return 'Källan ska vara en https-länk, en per rad.';
  if(!links.length&&!String(state.note||'').trim())return 'Ange en källa eller förklara i kommentaren, till exempel sett på plats.';
  if(String(state.note||'').length>500)return 'Kommentaren får vara högst 500 tecken.';
  if(!wmeReporterName())return 'Hittade inte ditt WME-namn. Ladda om WME och försök igen.';
  return '';
 }
 function chargerReportPayload(r,state){
  const id=String(r.place.id);
  let address='',network='',origin='';
  try{address=addressLabel(chargingAddressParts(id));}catch(_){}
  try{network=String(currentChargingData()?.network||'');}catch(_){}
  try{origin=chargingOriginLabel(chargingOrigin(id));}catch(_){}
  let env='row';
  try{env=new URLSearchParams(location.search).get('env')||'row';}catch(_){}
  return {v:1,reporter:wmeReporterName(),placeId:id,placeName:String(r.place.name||''),env,address,network,origin,
   wmeChargers:chargerReportRowsText(chargerReportWmeRows()),
   correction:chargerReportRowsText(state.rows.map(row=>({count:Number(row.count),plug:String(row.plug).trim(),kw:String(Number(row.kw))}))),
   sources:chargerReportLinks(state),comment:String(state.note||'').trim(),wpi:VERSION};
 }
 function chargerReportTsv(payload){
  const now=new Date(),pad=n=>String(n).padStart(2,'0');
  const time=`${now.getFullYear()}-${pad(now.getMonth()+1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const link=`https://www.waze.com/editor?env=${payload.env}&venues=${payload.placeId}`;
  return [time,payload.reporter,payload.placeName,payload.placeId,link,payload.address,payload.network,
   CHARGER_REPORT_ORIGINS[payload.origin]||payload.origin,chargerReportSheetText(payload.wmeChargers),
   chargerReportSheetText(payload.correction),payload.sources.join(' '),payload.comment,'New']
   .map(value=>String(value??'').replace(/[\t\r\n]+/g,' ')).join('\t');
 }
 async function sendChargerReport(r){
  const state=chargerReport;
  if(!state||state.sending)return;
  const problem=chargerReportProblem(state);
  if(problem){state.error=problem;paint();return;}
  const payload=chargerReportPayload(r,state);
  state.sending=true;state.error='';state.status='Skickar…';paint();
  const started=Date.now();
  try{
   const res=await gmRequest({method:'POST',url:WPI_CHARGER_REPORT_URL,data:JSON.stringify(payload),
    headers:{'Content-Type':'text/plain;charset=utf-8'},timeout:20000});
   let reply=null;
   try{reply=JSON.parse(res.responseText||'');}catch(_){}
   if(!reply)throw Error('Arket svarade inte som väntat'+(res.status?' (HTTP '+res.status+')':'')+'.');
   if(reply.ok){
    state.sent=true;state.status=`Rapporten finns nu på rad ${reply.row} i arket WPI – Charger reports.`;
    wpiDiag('charger-report-sent',{ok:true,row:reply.row,ms:Date.now()-started,rows:state.rows.length,sources:payload.sources.length});
   }else{
    state.status='';state.error=String(reply.error||'Arket tog inte emot rapporten.');
    wpiDiag('charger-report-sent',{ok:false,duplicate:!!reply.duplicate,ms:Date.now()-started,reason:String(reply.error||'').slice(0,80)});
   }
  }catch(e){
   state.status='';state.error='Rapporten kunde inte skickas: '+String(e?.message||e)+' Kopiera raden och klistra in den i arket i stället.';
   wpiDiag('charger-report-failed',{ms:Date.now()-started,reason:String(e?.message||e).slice(0,80)});
  }finally{
   state.sending=false;paint();
  }
 }
 function chargerReportBlock(r){
  const id=String(r.place.id);
  const box='padding:4px 5px;border-bottom:1px solid #c8d0d4;font-size:11px;line-height:1.3';
  if(!chargerReport||chargerReport.placeId!==id){
   return `<div data-wpi-charger-report style="${box};display:flex;gap:6px;align-items:center;flex-wrap:wrap">
    <button type="button" data-wpi-report-open title="Rapportera fel antal, typ eller effekt till arket WPI – Charger reports">Rapportera laddare</button>
    <small style="color:#64717a">Fel laddare som inte går att ändra i WME</small></div>`;
  }
  const state=chargerReport,options=chargerReportOptions(r);
  const wme=chargerReportRowsText(chargerReportWmeRows())||'inga laddare inlästa';
  const plugs=[...new Set([...CHARGER_PLUG_TYPES,...chargerReportWmeRows().map(x=>x.plug),...options.flatMap(o=>o.rows.map(x=>x.plug))].filter(Boolean))];
  const fillButtons=[...options.map(o=>({key:o.key,label:o.label})),{key:'wme',label:'WME'}]
   .map(o=>`<button type="button" data-wpi-report-fill="${esc(o.key)}" aria-pressed="${state.from===o.key}" style="${state.from===o.key?'font-weight:700':''}">${esc(o.label)}</button>`).join(' ');
  const input='font-size:11px;padding:1px 3px;box-sizing:border-box;width:100%';
  const rows=state.rows.map((row,i)=>`<div style="display:grid;grid-template-columns:44px minmax(0,1fr) 58px 20px;gap:4px;align-items:center;margin-bottom:3px">
    <input type="number" min="1" step="1" value="${esc(row.count)}" data-wpi-report-field="count:${i}" aria-label="Antal" style="${input}">
    <input type="text" list="wpi-plug-types" value="${esc(row.plug)}" data-wpi-report-field="plug:${i}" aria-label="Kontakttyp" style="${input}">
    <input type="number" min="1" step="any" value="${esc(row.kw)}" data-wpi-report-field="kw:${i}" aria-label="Effekt i kW" style="${input}">
    <button type="button" data-wpi-report-remove="${i}" title="Ta bort raden" aria-label="Ta bort raden" style="padding:0">×</button></div>`).join('');
  const sendButton=WPI_CHARGER_REPORT_URL&&!state.sent
   ?`<button type="button" data-wpi-report-send ${state.sending?'disabled':''} style="font-weight:700">Skicka</button>`:'';
  return `<div data-wpi-charger-report style="${box};display:grid;gap:4px;background:#f7f9fa">
   <b>Rapportera laddare</b>
   <div><span style="color:#64717a">I WME:</span> ${esc(wme)}</div>
   <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap"><span style="color:#64717a">Rättelse, fyll i från</span> ${fillButtons}</div>
   <div style="display:grid;grid-template-columns:44px minmax(0,1fr) 58px 20px;gap:4px;color:#64717a"><span>Antal</span><span>Kontakt</span><span>kW</span><span></span></div>
   ${rows}<datalist id="wpi-plug-types">${plugs.map(p=>`<option value="${esc(p)}"></option>`).join('')}</datalist>
   <div><button type="button" data-wpi-report-add>+ Lägg till rad</button></div>
   <div style="color:#64717a">Blir i arket: <span data-wpi-report-preview style="color:#1f2a30">${esc(chargerReportSheetText(chargerReportRowsText(state.rows)))}</span></div>
   <label style="display:grid;gap:2px"><span style="color:#64717a">Källa, en https-länk per rad</span>
    <textarea rows="2" data-wpi-report-field="links" style="${input}">${esc(state.links)}</textarea></label>
   <label style="display:grid;gap:2px"><span style="color:#64717a">Kommentar (krävs utan källa)</span>
    <textarea rows="2" data-wpi-report-field="note" maxlength="500" style="${input}">${esc(state.note)}</textarea></label>
   <div data-wpi-report-error aria-live="polite" style="color:#b42318">${esc(state.error)}</div>
   <div data-wpi-report-status aria-live="polite" style="color:#1d6b3a">${esc(state.status)}</div>
   <div style="display:flex;gap:4px;justify-content:flex-end;flex-wrap:wrap">
    <button type="button" data-wpi-report-copy title="Kopiera raden för att klistra in den i arket">Kopiera rad</button>
    ${sendButton}
    <button type="button" data-wpi-report-cancel>${state.sent?'Stäng':'Avbryt'}</button>
   </div>
   ${WPI_CHARGER_REPORT_URL?'':'<small style="color:#64717a">Arkets webbapp är inte inställd i den här versionen. Kopiera raden och klistra in den i arket.</small>'}
  </div>`;
 }
 function bindChargerReport(content,activeReport){
  const block=content.querySelector('[data-wpi-charger-report]');
  if(!block)return;
  block.querySelector('[data-wpi-report-open]')?.addEventListener('click',()=>{if(!current)return;chargerReportOpen(current);paint();});
  const state=chargerReport;
  if(!state||!current||state.placeId!==String(current.place?.id))return;
  const preview=block.querySelector('[data-wpi-report-preview]');
  block.querySelectorAll('[data-wpi-report-field]').forEach(el=>el.addEventListener('input',()=>{
   const [field,index]=el.dataset.wpiReportField.split(':');
   if(field==='links'||field==='note')state[field]=el.value;
   else if(state.rows[Number(index)])state.rows[Number(index)][field]=el.value;
   state.error='';
   const err=block.querySelector('[data-wpi-report-error]');if(err)err.textContent='';
   if(preview)preview.textContent=chargerReportSheetText(chargerReportRowsText(state.rows));
  }));
  block.querySelectorAll('[data-wpi-report-fill]').forEach(btn=>btn.addEventListener('click',()=>{
   const key=btn.dataset.wpiReportFill;
   chargerReportFill(state,key==='wme'?null:chargerReportOptions(current).find(o=>o.key===key)||null);
   paint();
  }));
  block.querySelector('[data-wpi-report-add]')?.addEventListener('click',()=>{state.rows.push({count:1,plug:'CCS2',kw:''});paint();});
  block.querySelectorAll('[data-wpi-report-remove]').forEach(btn=>btn.addEventListener('click',()=>{
   state.rows.splice(Number(btn.dataset.wpiReportRemove),1);paint();
  }));
  block.querySelector('[data-wpi-report-cancel]')?.addEventListener('click',()=>{chargerReport=null;paint();});
  block.querySelector('[data-wpi-report-copy]')?.addEventListener('click',()=>{
   const problem=chargerReportProblem(state);
   if(problem){state.error=problem;paint();return;}
   const text=chargerReportTsv(chargerReportPayload(current,state));
   try{GM_setClipboard(text,'text');state.status='Raden är kopierad. Klistra in den under sista raden i arket.';}
   catch(_){state.error='Raden kunde inte kopieras.';}
   wpiDiag('charger-report-copied',{rows:state.rows.length});
   paint();
  });
  block.querySelector('[data-wpi-report-send]')?.addEventListener('click',()=>{sendChargerReport(current);});
  if(activeReport){
   const el=block.querySelector(`[data-wpi-report-field="${activeReport.key}"]`);
   if(el){el.focus();try{if(activeReport.start!=null)el.setSelectionRange(activeReport.start,activeReport.end);}catch(_){}}
  }
 }

 // 0.18.32: hovring över en rad i kartöversikten markerar platsen på WME-kartan med en orange
 // ring eller kontur i ett eget kartlager. Kartan flyttas inte och platsen väljs inte.
 const MAP_HOVER_LAYER='wpi-map-status-hover';
 let mapHoverLayer=null,mapHoverId='';
 function ensureMapHoverLayer(){
  if(mapHoverLayer!==null)return mapHoverLayer;
  try{
   sdk.Map.addLayer({layerName:MAP_HOVER_LAYER,styleRules:[{style:{
    strokeColor:'#ff6d00',strokeWidth:4,strokeOpacity:1,fillColor:'#ffb300',fillOpacity:0.28,pointRadius:17,graphicName:'circle'}}]});
   mapHoverLayer=true;
  }catch(error){
   mapHoverLayer=false;
   wpiDiag('map-hover-layer-error',{message:String(error?.message||error).slice(0,160)});
  }
  return mapHoverLayer;
 }
 function clearMapHover(){
  if(!mapHoverId)return;
  mapHoverId='';
  try{if(mapHoverLayer)sdk.Map.removeAllFeaturesFromLayer({layerName:MAP_HOVER_LAYER});}catch(_){}
 }
 function showMapHover(id){
  const venueId=String(id||'');
  if(!venueId||venueId===mapHoverId)return;
  clearMapHover();
  let geometry=null;
  try{geometry=sdk.DataModel.Venues.getById({venueId})?.geometry||null;}catch(_){geometry=null;}
  if(!geometry||!ensureMapHoverLayer())return;
  try{
   sdk.Map.addFeatureToLayer({layerName:MAP_HOVER_LAYER,feature:{type:'Feature',id:'wpi-hover-'+venueId,geometry,properties:{venueId}}});
   mapHoverId=venueId;
  }catch(error){
   wpiDiag('map-hover-error',{message:String(error?.message||error).slice(0,160)});
  }
 }

 window.addEventListener('resize',()=>{
  if(wpiPanelPosition&&panel.offsetWidth)wpiPanelPosition=positionWindow(panel,wpiPanelPosition.left,wpiPanelPosition.top);
  const ov=document.getElementById('wpi-map-status-overlay');
  if(ov&&mapStatusPosition)positionMapStatus(ov,mapStatusPosition.left,mapStatusPosition.top);
 });

 function ensureMapStatusOverlay(){
  let ov=document.getElementById('wpi-map-status-overlay');
  if(ov)return ov;

  ov=document.createElement('div');
  ov.id='wpi-map-status-overlay';
  ov.addEventListener('pointerdown',()=>{panel.style.zIndex='10000';},true);
  ov.style.cssText=[
   'position:fixed','z-index:1000000','left:50%','transform:translateX(-50%)','top:7vh',
   'width:min(880px,calc(100vw - 40px))','max-height:86vh','display:flex','flex-direction:column',
   'background:#fff','border:1px solid #89969e',
   'border-radius:7px','box-shadow:0 10px 34px #0005',
   'overflow:hidden','font:12px/1.25 Arial,sans-serif','color:#202124'
  ].join(';');

  const prefs=loadMapStatusPrefs();

  // Filterraden får egna regler (0.18.17). WME:s CSS gör label fetstil med marginal under och
  // ger select större text, så rutorna och texterna hamnade på olika höjd och i olika stil.
  ov.innerHTML=`
   <style>
    #wpi-map-status-filters>label,#wpi-map-status-filters>span,#wpi-map-status-filters>span>span{
     font:400 11px/24px Arial,sans-serif!important;margin:0!important;padding:0!important;height:24px;display:flex;align-items:center}
    #wpi-map-status-filters select,#wpi-map-status-filters>details>summary{
     height:24px!important;min-height:0!important;box-sizing:border-box!important;margin:0!important;padding:0 6px!important;
     font:400 11px Arial,sans-serif!important;line-height:normal!important;color:#202124!important;
     border:1px solid #aab4b9!important;border-radius:4px!important;background-color:#fff!important}
    #wpi-map-status-filters select:disabled{color:#8a969c!important;background-color:#f3f5f6!important}
    #wpi-map-status-filters>label>input[type=checkbox]{margin:0!important;width:13px;height:13px;flex:0 0 auto}
    #wpi-map-status-filters>button{height:24px!important;min-height:0!important;box-sizing:border-box!important;margin:0!important;padding:0 9px!important;
     font:400 11px Arial,sans-serif!important;line-height:normal!important;color:#202124!important;white-space:nowrap;
     border:1px solid #8d9aa1!important;border-radius:4px!important;background:#fff!important;cursor:pointer}
    #wpi-map-status-filters>button:disabled{color:#8a969c!important;background:#f3f5f6!important;border-color:#c3cbcf!important;cursor:default}
    #wpi-map-status-filters>button[data-running="1"]{border-color:#3d7cc9!important;color:#1d4f8f!important}
    #wpi-map-status-table [data-map-row-excluded="1"]>:not(:first-child){opacity:.42}
    #wpi-map-status-table [data-map-row][data-map-selected="1"]{background:#fff3bf!important;box-shadow:inset 4px 0 0 #1a73e8}
    #wpi-map-status-table [data-map-row][data-map-selected="1"] [data-map-status-venue]{color:#0b3f70!important;font-weight:700!important}
    #wpi-map-status-table input[type=checkbox]{margin:0;width:13px;height:13px;cursor:pointer}
   </style>
   <div style="background:#f3f5f6;border-bottom:1px solid #c9d0d4">
    <div id="wpi-map-status-header" style="display:flex;align-items:center;gap:9px;padding:7px 10px;cursor:move;touch-action:none;user-select:none">
     <b style="font-size:14px" title="Dra för att flytta översikten">WPI – status på kartan</b>
     <span id="wpi-map-status-count" style="color:#607078"></span>
     <button id="wpi-map-status-refresh" type="button" style="margin-left:auto" title="Läs om platserna som för närvarande är inlästa i WME:s kartvy">Läs om kartvyn</button>
     <button id="wpi-map-status-collapse" type="button" aria-controls="wpi-map-status-filters wpi-map-status-table">−</button>
     <button id="wpi-map-status-close" type="button">Stäng</button>
    </div>
    <div id="wpi-map-status-filters" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:3px 10px 7px;font-size:11px">
     <details id="wpi-map-status-category-menu" style="position:relative">
      <summary id="wpi-map-status-category-summary"
       style="cursor:pointer;list-style:none;border:1px solid #aab4b9;border-radius:4px;background:#fff;padding:0 7px;min-width:105px;height:25px;box-sizing:border-box;display:flex;align-items:center;user-select:none">
       Kategorier ▾
      </summary>
      <div id="wpi-map-status-categories"
       style="display:none">
      </div>
     </details>
     <label style="display:flex;align-items:center;gap:4px;white-space:nowrap">
      <input id="wpi-map-status-hide-complete" type="checkbox"${prefs.hideComplete?' checked':''}> Dölj kompletta
     </label>
     <span style="display:flex;align-items:center;gap:4px;white-space:nowrap" title="Filtrera på platsens senaste redigering i WME. Äldre än: platser som inte har redigerats under perioden. Senaste: bara platser som har redigerats under perioden.">Redigerade
      <select id="wpi-map-status-recent-mode" aria-label="Filtrera på senaste redigering" style="height:25px;box-sizing:border-box;padding:0 4px">
       ${[['all','alla'],['older','äldre än'],['recent','senaste']].map(([value,text])=>`<option value="${value}"${prefs.recentMode===value?' selected':''}>${text}</option>`).join('')}
      </select>
      <select id="wpi-map-status-recent-days" aria-label="Antal dagar" style="height:25px;box-sizing:border-box;padding:0 4px"${prefs.recentMode==='all'?' disabled':''}>
       ${MAP_STATUS_RECENT_DAYS.map(days=>`<option value="${days}"${prefs.recentDays===days?' selected':''}>${days}</option>`).join('')}
      </select><span id="wpi-map-status-recent-unit" style="${prefs.recentMode==='all'?'opacity:.45':''}">dagar</span>
     </span>
     <label style="display:flex;align-items:center;gap:4px;white-space:nowrap">Granska med
      <select id="wpi-map-review-mode" style="height:25px;box-sizing:border-box;padding:0 5px"><option value="gpt">GPT</option><option value="gemini">Gemini</option><option value="both">Båda</option></select>
     </label>
     <label style="display:flex;align-items:center;gap:3px;white-space:nowrap" title="Granskas en plats bara med GPT eller bara med Gemini, och tjänsten misslyckas eller ger ett svagt svar (sökningen misslyckades, inga källor eller inget verifierat fält), startar den andra tjänsten automatiskt. En gång per plats. Gäller också granskningar som startas från panelen.">
      <input type="checkbox" id="wpi-map-ai-fallback">Byt AI vid fel
     </label>
     <button id="wpi-map-batch" type="button">Granska alla</button>
     <span id="wpi-map-gpt-message" role="status" style="color:#52616b"></span>
    </div>
    <div id="wpi-map-status-legend" style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 18px;padding:0 10px 7px;font-size:11px;color:#52616b">
     <span style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px"><b>GPT och Gemini:</b>${mapLegendItem(MAP_WAIT_COLOR,'väntar')}${mapLegendItem('#c9362b','pågår')}${mapLegendItem('#239a55','svar klart')}${mapLegendItem('#111','sparat/markerat')}${mapLegendItem('#d49700','fel/avbrutet')}</span>
     <span style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px"><b>WME-fält:</b>${mapLegendItem('#239a55','ifyllt')}${mapLegendItem('#d49700','kontrollera')}${mapLegendItem('#c9362b','saknas/ogiltigt')}</span>
    </div>
   </div>
   <div id="wpi-map-status-table" style="overflow:auto;min-height:0;margin:0 6px 6px 0"></div>
   <div id="wpi-map-status-resize-e" title="Dra för att ändra bredden. Dubbelklicka för standardstorlek." style="position:absolute;top:44px;right:0;width:7px;bottom:16px;cursor:ew-resize;z-index:5;touch-action:none"></div>
   <div id="wpi-map-status-resize-s" title="Dra uppåt för att göra översikten lägre. Dubbelklicka för standardstorlek." style="position:absolute;left:0;right:16px;bottom:0;height:7px;cursor:ns-resize;z-index:5;touch-action:none"></div>
   <div id="wpi-map-status-resize-se" title="Dra för att ändra storleken. Dubbelklicka för standardstorlek." style="position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;z-index:6;touch-action:none;
    background:linear-gradient(135deg,transparent 0 55%,#8d9aa1 55% 62%,transparent 62% 72%,#8d9aa1 72% 79%,transparent 79%)"></div>`;

  document.body.appendChild(ov);
  const modeSelect=ov.querySelector('#wpi-map-review-mode');
  modeSelect.value=mapReviewMode;
  const fallbackBox=ov.querySelector('#wpi-map-ai-fallback');
  fallbackBox.checked=wpiAiFallbackEnabled();
  fallbackBox.onchange=()=>{
   GM_setValue(WPI_AI_FALLBACK_KEY,fallbackBox.checked);
   mapGptMessage(fallbackBox.checked?'Byt AI vid fel är på.':'Byt AI vid fel är av.');
  };
  modeSelect.onchange=()=>{
   mapReviewMode=modeSelect.value;
   GM_setValue('wpi-map-review-mode',mapReviewMode);
   updateMapGptStatus();
   updateMapBatchUi();
  };
  ov.querySelector('#wpi-map-batch').onclick=()=>mapBatch?
   stopMapBatch('Omgången stoppades. Granskningar som redan har startat blir klara.'):startMapBatch();
  setupMapStatusWindow(ov);

  const catHost=ov.querySelector('#wpi-map-status-categories');
  if(catHost){
   // Hidden state holder; visible popup is rendered directly under document.body.
   catHost.innerHTML=MAP_STATUS_CATEGORY_GROUPS.map(c=>`
    <input type="checkbox" data-wpi-map-status-category="${esc(c)}"${prefs.categories.includes(c)?' checked':''}>`).join('');
  }
  updateMapStatusCategorySummary(ov);

  const categoryMenu=ov.querySelector('#wpi-map-status-category-menu');
  const categorySummary=ov.querySelector('#wpi-map-status-category-summary');
  if(categoryMenu)categoryMenu.removeAttribute('open');
  if(categorySummary){
   categorySummary.onclick=e=>{
    e.preventDefault();
    e.stopPropagation();
    if(document.getElementById('wpi-map-status-category-popup'))closeMapStatusCategoryPopup();
    else openMapStatusCategoryPopup(ov);
   };
  }

  ov.querySelector('#wpi-map-status-close').onclick=()=>{
   closeMapStatusCategoryPopup();
   clearMapHover();
   ov.remove();
  };
  ov.querySelector('#wpi-map-status-refresh').onclick=()=>{
   closeMapStatusCategoryPopup();
   renderMapStatus();
   mapGptMessage('Uppdaterad '+new Date().toLocaleTimeString('sv-SE'));
  };

  ov.querySelector('#wpi-map-status-hide-complete').onchange=renderMapStatus;
  ov.querySelector('#wpi-map-status-recent-mode').onchange=event=>{
   const all=event.target.value==='all';
   ov.querySelector('#wpi-map-status-recent-days').disabled=all;
   ov.querySelector('#wpi-map-status-recent-unit').style.opacity=all?'.45':'';
   renderMapStatus();
  };
  ov.querySelector('#wpi-map-status-recent-days').onchange=renderMapStatus;

  return ov;
 }


 function mapStatusCategoryGroup(v){
  const rawIds=arr(v?.categories).map(x=>String(x));

  // Exact WPI grouping supplied by the user.
  // Match both canonical WME category names and category metadata names.
  const mapped={
  "CAR_WASH": "Bilservice",
  "CHARGING_STATION": "Laddstation",
  "GARAGE_AUTOMOTIVE_SHOP": "Bilservice",
  "GAS_STATION": "Bensinstation",
  "DONATION_CENTERS": "Övrigt",
  "SHELTER_LOCATIONS": "Övrigt",
  "ART_GALLERY": "Kultur och nöjen",
  "CASINO": "Kultur och nöjen",
  "CLUB": "Kultur och nöjen",
  "TOURIST_ATTRACTION_HISTORIC_SITE": "Kultur och nöjen",
  "MOVIE_THEATER": "Kultur och nöjen",
  "MUSEUM": "Kultur och nöjen",
  "MUSIC_VENUE": "Kultur och nöjen",
  "PERFORMING_ARTS_VENUE": "Kultur och nöjen",
  "GAME_CLUB": "Kultur och nöjen",
  "STADIUM_ARENA": "Kultur och nöjen",
  "THEME_PARK": "Kultur och nöjen",
  "ZOO_AQUARIUM": "Kultur och nöjen",
  "RACING_TRACK": "Kultur och nöjen",
  "THEATER": "Kultur och nöjen",
  "RESTAURANT": "Mat och dryck",
  "BAKERY": "Mat och dryck",
  "DESSERT": "Mat och dryck",
  "CAFE": "Mat och dryck",
  "FAST_FOOD": "Mat och dryck",
  "FOOD_COURT": "Mat och dryck",
  "BAR": "Mat och dryck",
  "ICE_CREAM": "Mat och dryck",
  "HOTEL": "Boende",
  "HOSTEL": "Boende",
  "CAMPING_TRAILER_PARK": "Boende",
  "COTTAGE_CABIN": "Boende",
  "BED_AND_BREAKFAST": "Boende",
  "ISLAND": "Natur",
  "SEA_LAKE_POOL": "Natur",
  "RIVER_STREAM": "Natur",
  "FOREST_GROVE": "Natur",
  "FARM": "Natur",
  "CANAL": "Natur",
  "SWAMP_MARSH": "Natur",
  "DAM": "Natur",
  "CONSTRUCTION_SITE": "Övrigt",
  "PARK": "Utomhus",
  "PLAYGROUND": "Utomhus",
  "BEACH": "Utomhus",
  "SPORTS_COURT": "Professionellt och offentligt",
  "GOLF_COURSE": "Professionellt och offentligt",
  "PLAZA": "Utomhus",
  "PROMENADE": "Utomhus",
  "POOL": "Professionellt och offentligt",
  "SCENIC_LOOKOUT_VIEWPOINT": "Utomhus",
  "SKI_AREA": "Professionellt och offentligt",
  "COLLEGE_UNIVERSITY": "Professionellt och offentligt",
  "SCHOOL": "Professionellt och offentligt",
  "CONVENTIONS_EVENT_CENTER": "Professionellt och offentligt",
  "GOVERNMENT": "Professionellt och offentligt",
  "LIBRARY": "Professionellt och offentligt",
  "CITY_HALL": "Professionellt och offentligt",
  "ORGANIZATION_OR_ASSOCIATION": "Professionellt och offentligt",
  "PRISON_CORRECTIONAL_FACILITY": "Professionellt och offentligt",
  "COURTHOUSE": "Professionellt och offentligt",
  "CEMETERY": "Professionellt och offentligt",
  "FIRE_DEPARTMENT": "Professionellt och offentligt",
  "POLICE_STATION": "Professionellt och offentligt",
  "MILITARY": "Professionellt och offentligt",
  "HOSPITAL_URGENT_CARE": "Professionellt och offentligt",
  "DOCTOR_CLINIC": "Professionellt och offentligt",
  "OFFICES": "Professionellt och offentligt",
  "POST_OFFICE": "Professionellt och offentligt",
  "RELIGIOUS_CENTER": "Professionellt och offentligt",
  "KINDERGARDEN": "Professionellt och offentligt",
  "FACTORY_INDUSTRIAL": "Professionellt och offentligt",
  "EMBASSY_CONSULATE": "Professionellt och offentligt",
  "INFORMATION_POINT": "Professionellt och offentligt",
  "EMERGENCY_SHELTER": "Professionellt och offentligt",
  "TRASH_AND_RECYCLING_FACILITIES": "Professionellt och offentligt",
  "ARTS_AND_CRAFTS": "Shopping och tjänster",
  "BANK_FINANCIAL": "Shopping och tjänster",
  "SPORTING_GOODS": "Shopping och tjänster",
  "BOOKSTORE": "Shopping och tjänster",
  "PHOTOGRAPHY": "Shopping och tjänster",
  "CAR_DEALERSHIP": "Shopping och tjänster",
  "FASHION_AND_CLOTHING": "Shopping och tjänster",
  "CONVENIENCE_STORE": "Shopping och tjänster",
  "PERSONAL_CARE": "Shopping och tjänster",
  "DEPARTMENT_STORE": "Shopping och tjänster",
  "PHARMACY": "Shopping och tjänster",
  "ELECTRONICS": "Shopping och tjänster",
  "FLOWERS": "Shopping och tjänster",
  "FURNITURE_HOME_STORE": "Shopping och tjänster",
  "GIFTS": "Shopping och tjänster",
  "GYM_FITNESS": "Shopping och tjänster",
  "SWIMMING_POOL": "Shopping och tjänster",
  "HARDWARE_STORE": "Shopping och tjänster",
  "MARKET": "Shopping och tjänster",
  "SUPERMARKET_GROCERY": "Shopping och tjänster",
  "JEWELRY": "Shopping och tjänster",
  "LAUNDRY_DRY_CLEAN": "Shopping och tjänster",
  "SHOPPING_CENTER": "Shopping och tjänster",
  "MUSIC_STORE": "Shopping och tjänster",
  "PET_STORE_VETERINARIAN_SERVICES": "Shopping och tjänster",
  "TOY_STORE": "Shopping och tjänster",
  "TRAVEL_AGENCY": "Shopping och tjänster",
  "ATM": "Shopping och tjänster",
  "CURRENCY_EXCHANGE": "Shopping och tjänster",
  "CAR_RENTAL": "Shopping och tjänster",
  "TELECOM": "Shopping och tjänster",
  "AIRPORT": "Transport",
  "BUS_STATION": "Transport",
  "FERRY_PIER": "Transport",
  "SEAPORT_MARINA_HARBOR": "Transport",
  "SUBWAY_STATION": "Transport",
  "TRAIN_STATION": "Transport",
  "BRIDGE": "Transport",
  "TUNNEL": "Transport",
  "TAXI_STATION": "Transport",
  "JUNCTION_INTERCHANGE": "Transport",
  "REST_AREAS": "Transport",
  "CARPOOL_SPOT": "Transport"
};

  for(const rawId of rawIds){
   // PARKING_LOT is a WME main category rather than a VENUE_SUBCATEGORY,
   // so it is handled explicitly as its own WPI group.
   if(rawId==='PARKING_LOT')return 'Parkering';

   const meta=categoryMeta.get(rawId);
   const candidates=[
    rawId,
    meta?.name,
    meta?.localizedName
   ].filter(Boolean).map(String);

   for(const candidate of candidates){
    if(mapped[candidate])return mapped[candidate];

    // Some SDK payloads expose a localized label instead of the canonical ID.
    // Compare normalized forms only as a fallback.
    const nc=norm(candidate);
    for(const [id,group] of Object.entries(mapped)){
     if(norm(id)===nc)return group;
    }
   }
  }

  // Categories not present in the supplied structure fall into Övrigt.
  return 'Övrigt';
 }

 const MAP_STATUS_CATEGORY_GROUPS=[
  "Bilservice",
  "Laddstation",
  "Bensinstation",
  "Parkering",
  "Övrigt",
  "Kultur och nöjen",
  "Mat och dryck",
  "Boende",
  "Natur",
  "Utomhus",
  "Professionellt och offentligt",
  "Shopping och tjänster",
  "Transport"
];

 const MAP_STATUS_PREFS_KEY='wpi-map-status-prefs-v3';
 // Datumfiltret i kartöversikten (0.18.16): alla, äldre än N dagar (som den tidigare kryssrutan
 // Dölj redigerade senaste) eller bara redigerade de senaste N dagarna.
 const MAP_STATUS_RECENT_MODES=['all','older','recent'];
 const MAP_STATUS_RECENT_DAYS=[1,2,3,7,14,30,60,90,180,365];

 function loadMapStatusPrefs(){
  let raw=null;
  try{raw=GM_getValue(MAP_STATUS_PREFS_KEY,null);}catch(_){}

  const savedCats=Array.isArray(raw?.categories)
   ? raw.categories.filter(c=>MAP_STATUS_CATEGORY_GROUPS.includes(c))
   : null;

  return {
   categories:savedCats===null ? [...MAP_STATUS_CATEGORY_GROUPS] : savedCats,
   hideComplete:!!raw?.hideComplete,
   // Före 0.18.16 fanns bara kryssrutan Dölj redigerade senaste (hideRecent), som motsvarar
   // äldre än.
   recentMode:MAP_STATUS_RECENT_MODES.includes(raw?.recentMode)?raw.recentMode:(raw?.hideRecent?'older':'all'),
   recentDays:MAP_STATUS_RECENT_DAYS.includes(Number(raw?.recentDays))?Number(raw.recentDays):2
  };
 }

 function saveMapStatusPrefs(prefs){
  const safe={
   categories:arr(prefs?.categories)
    .map(String)
    .filter(c=>MAP_STATUS_CATEGORY_GROUPS.includes(c)),
   hideComplete:!!prefs?.hideComplete,
   recentMode:MAP_STATUS_RECENT_MODES.includes(prefs?.recentMode)?prefs.recentMode:'all',
   recentDays:MAP_STATUS_RECENT_DAYS.includes(Number(prefs?.recentDays))?Number(prefs.recentDays):2
  };
  // hideRecent sparas också, så att en äldre version läser äldre än som förut.
  safe.hideRecent=safe.recentMode==='older';
  try{GM_setValue(MAP_STATUS_PREFS_KEY,safe);}catch(_){}
  return safe;
 }

 function saveMapStatusPrefsFromOverlay(ov){
  if(!ov)return loadMapStatusPrefs();
  const categories=[...ov.querySelectorAll('[data-wpi-map-status-category]:checked')]
   .map(cb=>String(cb.dataset.wpiMapStatusCategory||''))
   .filter(c=>MAP_STATUS_CATEGORY_GROUPS.includes(c));

  return saveMapStatusPrefs({
   categories,
   hideComplete:!!ov.querySelector('#wpi-map-status-hide-complete')?.checked,
   recentMode:ov.querySelector('#wpi-map-status-recent-mode')?.value||'all',
   recentDays:Number(ov.querySelector('#wpi-map-status-recent-days')?.value)||2
  });
 }

 function updateMapStatusCategorySummary(ov){
  const summary=ov?.querySelector?.('#wpi-map-status-category-summary');
  if(!summary)return;

  const selected=[...ov.querySelectorAll('[data-wpi-map-status-category]:checked')]
   .map(cb=>String(cb.dataset.wpiMapStatusCategory||''))
   .filter(c=>MAP_STATUS_CATEGORY_GROUPS.includes(c));

  let label='Kategorier';
  if(selected.length===MAP_STATUS_CATEGORY_GROUPS.length)label='Alla kategorier';
  else if(selected.length===0)label='Ingen kategori';
  else if(selected.length===1)label=selected[0];
  else label=`${selected.length} kategorier`;

  summary.textContent=label+' ▾';
  summary.title=selected.length
   ? selected.join(', ')
   : 'Inga kategorier valda';
 }

 function closeMapStatusCategoryPopup(){
  document.getElementById('wpi-map-status-category-popup')?.remove();
 }

 function openMapStatusCategoryPopup(ov){
  closeMapStatusCategoryPopup();

  const summary=ov?.querySelector?.('#wpi-map-status-category-summary');
  if(!summary)return;

  const r=summary.getBoundingClientRect();
  const prefs=loadMapStatusPrefs();

  const popup=document.createElement('div');
  popup.id='wpi-map-status-category-popup';
  popup.style.cssText=[
   'position:fixed',
   'z-index:2147483646',
   'min-width:220px',
   'max-height:min(360px,calc(100vh - 24px))',
   'overflow-y:auto',
   'overscroll-behavior:contain',
   'background:#fff',
   'border:1px solid #aab4b9',
   'border-radius:5px',
   'box-shadow:0 5px 18px #0004',
   'padding:6px 8px',
   'font:11px/1.35 Arial,sans-serif'
  ].join(';');

  const below=window.innerHeight-r.bottom-8;
  const above=r.top-8;
  const openBelow=below>=180 || below>=above;
  const top=openBelow
   ? Math.min(r.bottom+3,window.innerHeight-24)
   : Math.max(8,r.top-Math.min(360,above));

  popup.style.left=Math.max(8,Math.min(r.left,window.innerWidth-238))+'px';
  popup.style.top=top+'px';

  popup.innerHTML=MAP_STATUS_CATEGORY_GROUPS.map(c=>`
   <label style="display:flex;align-items:center;gap:6px;white-space:nowrap;cursor:pointer;padding:3px 1px">
    <input type="checkbox" data-wpi-map-popup-category="${esc(c)}"${prefs.categories.includes(c)?' checked':''}> ${esc(c)}
   </label>`).join('');

  popup.querySelectorAll('[data-wpi-map-popup-category]').forEach(cb=>{
   cb.onchange=()=>{
    const categories=[...popup.querySelectorAll('[data-wpi-map-popup-category]:checked')]
     .map(x=>String(x.dataset.wpiMapPopupCategory||''))
     .filter(c=>MAP_STATUS_CATEGORY_GROUPS.includes(c));

    // Keep hidden in-overlay checkboxes synced because renderMapStatus() reads them.
    ov.querySelectorAll('[data-wpi-map-status-category]').forEach(hidden=>{
     hidden.checked=categories.includes(String(hidden.dataset.wpiMapStatusCategory||''));
    });

    updateMapStatusCategorySummary(ov);
    renderMapStatus();
   };
  });

  document.body.appendChild(popup);

  const clickAway=e=>{
   if(popup.contains(e.target) || summary.contains(e.target))return;
   closeMapStatusCategoryPopup();
   document.removeEventListener('mousedown',clickAway,true);
  };
  setTimeout(()=>document.addEventListener('mousedown',clickAway,true),0);
 }

 const mapEditDateFormat=new Intl.DateTimeFormat('sv-SE',{
  timeZone:'Europe/Stockholm',year:'numeric',month:'2-digit',day:'2-digit'
 });

 function mapStatusEditDate(venue){
  const {updatedOn,updatedBy,createdOn,createdBy}=venue.modificationData??{};
  const created=updatedOn==null;
  const timestamp=created?createdOn:updatedOn;
  const editor=(created?createdBy:updatedBy)?.trim()||'okänd redigerare';
  if(!Number.isFinite(timestamp)||timestamp<=0||!Number.isFinite(new Date(timestamp).getTime())){
   return {date:'–',title:updatedBy?.trim()||editor};
  }
  const fullDate=mapEditDateFormat.format(timestamp);
  const date=fullDate.slice(2).replaceAll('-','');
  return {date,fullDate,title:editor};
 }

 function recentMapEditDates(days=2,now=Date.now()){
  const today=mapEditDateFormat.format(now);
  const date=new Date(today+'T00:00:00Z'),dates=new Set();
  for(let offset=0;offset<Math.max(1,Number(days)||1);offset++){
   const value=new Date(date);
   value.setUTCDate(value.getUTCDate()-offset);
   dates.add(value.toISOString().slice(0,10));
  }
  return dates;
 }

 function renderMapStatus(){
  const ov=ensureMapStatusOverlay();
  const {hideComplete,recentMode,recentDays}=saveMapStatusPrefsFromOverlay(ov);
  updateMapStatusCategorySummary(ov);
  const host=ov.querySelector('#wpi-map-status-table');
  const counter=ov.querySelector('#wpi-map-status-count');

  const allVenues=mapStatusVisibleVenues().filter(v=>has(v?.name)&&!mapVenueIsDeleted(v.id,true));

  const selectedCategories=[...ov.querySelectorAll('[data-wpi-map-status-category]:checked')]
   .map(cb=>String(cb.dataset.wpiMapStatusCategory||''))
   .filter(c=>MAP_STATUS_CATEGORY_GROUPS.includes(c));

  let venues=allVenues.filter(v=>selectedCategories.includes(mapStatusCategoryGroup(v)));

  const visibleVenues=new Map(allVenues.map(v=>[String(v.id),v]));
  let pendingReviews=[...new Map([
   ...[...mapGptReviews.values()].filter(mapReviewNeedsAttention),
   ...[...mapGeminiReviews.values()].filter(mapReviewNeedsAttention)
  ].map(job=>[job.placeId,job])).values()]
   .filter(job=>visibleVenues.has(String(job.placeId))||!mapVenueIsDeleted(job.placeId));

  // Dölj kompletta gäller själva WME-platsen. En pågående eller omarkerad
  // AI-granskning får inte återinföra en rad vars samtliga WME-fält är gröna.
  if(hideComplete){
   pendingReviews=pendingReviews.filter(job=>{
    const venue=visibleVenues.get(String(job.placeId));
    const s=venue?mapStatusForVenue(venue):liveMapRowStatus(job);
    return mapStatusIncomplete(s);
   });
  }

  // Datumfiltret ska även gälla AI-svar som ligger kvar som uppföljningsrader.
  // Använd den aktuella WME-platsen när den finns, annars radens sparade ögonblicksbild.
  // Med senaste visas bara platser med känt redigeringsdatum inom perioden.
  const recentDates=recentMode!=='all'?recentMapEditDates(recentDays):null;
  const keepByEditDate=venue=>{
   const inPeriod=recentDates.has(mapStatusEditDate(venue).fullDate);
   return recentMode==='recent'?inPeriod:!inPeriod;
  };
  if(recentDates){
   pendingReviews=pendingReviews.filter(job=>{
    const venue=visibleVenues.get(String(job.placeId))||job.mapRow?.venue;
    return !venue||keepByEditDate(venue);
   });
  }
  const pendingIds=new Set(pendingReviews.map(job=>job.placeId));

  venues=venues.filter(v=>!pendingIds.has(String(v.id)));
  const beforeRowFilters=venues.length;
  if(recentDates){
   venues=venues.filter(keepByEditDate);
  }
  // Samma regel som för uppföljningsraderna ovan: bara WME-fälten avgör. Före 0.18.3 visades
  // en rad med enbart gröna fält ändå så länge ett AI-svar inte var markerat.
  if(hideComplete){
   venues=venues.filter(v=>{
    return mapStatusIncomplete(mapStatusForVenue(v));
   });
  }

  const pinned=pendingReviews.map(job=>({
   venue:visibleVenues.get(job.placeId)||job.mapRow.venue,
   job
  }));
  const rows=[...pinned,...venues.map(venue=>({venue,job:null}))].sort((a,b)=>
   String(a.venue.name).localeCompare(String(b.venue.name),'sv')||
   String(a.venue.id).localeCompare(String(b.venue.id)));

  const categoryFilterActive=selectedCategories.length!==MAP_STATUS_CATEGORY_GROUPS.length;

  counter.textContent=hideComplete||recentDates
   ? `${rows.length} visas av ${beforeRowFilters+pinned.length}`
   : categoryFilterActive
      ? `${venues.length}/${allVenues.length} platser`
      : `${venues.length} platser`;

  if(pinned.length)counter.textContent+=` · ${pinned.length} AI-svar att följa upp`;

  // Första kolumnen (0.18.18): kryssrutan som tar med platsen i Granska alla.
  const rowStatuses=rows.map(({venue:v,job})=>job&&!visibleVenues.has(String(v.id))?liveMapRowStatus(job):mapStatusForVenue(v));
  const showCharging=rowStatuses.some(status=>!!status?.charging);
  const chargingCols=showCharging?MAP_CHARGING_COLUMNS:[];
  const cols=`24px minmax(170px,1fr) 58px 42px 48px 48px 48px repeat(${MAP_STATUS_COLUMNS.length},52px)${chargingCols.length?` repeat(${chargingCols.length},60px)`:''}`;
  const tableMinWidth=24+170+58+42+3*48+MAP_STATUS_COLUMNS.length*52+chargingCols.length*60;
  const batchRowIds=rows.filter(({venue,job})=>!(job&&!visibleVenues.has(String(venue.id)))).map(({venue})=>String(venue.id));

  let html=`<div style="display:grid;min-width:${tableMinWidth}px;grid-template-columns:${cols};position:sticky;top:0;z-index:3;background:#fff;border-bottom:1px solid #97a4ac;font-weight:700">
    <div style="display:flex;align-items:center;justify-content:center">${batchRowIds.length?`<input type="checkbox" id="wpi-map-batch-all" title="Ta med alla platser i Granska alla" aria-label="Ta med alla platser i Granska alla"${batchRowIds.every(id=>!mapBatchExcluded.has(id))?' checked':''}>`:''}</div>
    <div style="padding:5px 7px 5px 2px">Plats</div>
    <div style="padding:5px 2px;text-align:center;border-left:1px solid #d4dade;font-size:11px" title="Platsens senaste redigeringsdatum i WME">Redigerad</div>
    <div></div>
    <div style="padding:5px 2px;text-align:center;border-left:1px solid #d4dade">GPT</div>
    <div style="padding:5px 2px;text-align:center;border-left:1px solid #d4dade">Gemini</div>
    <div style="padding:5px 2px;text-align:center;border-left:1px solid #d4dade">Tid</div>
    ${MAP_STATUS_COLUMNS.map(([,label])=>`<div style="padding:5px 2px;text-align:center;border-left:1px solid #d4dade;font-size:11px">${esc(label)}</div>`).join('')}
    ${chargingCols.map(([,label])=>`<div data-map-charging-head style="padding:5px 2px;text-align:center;border-left:1px solid #d4dade;font-size:11px;background:#eef4f8" title="Gäller laddstationer">${esc(label)}</div>`).join('')}
   </div>`;

  if(!rows.length){
   html+=`<div style="padding:14px">${allVenues.length?'Inga platser matchar filtren.':'Inga WME-platser hittades i den aktuella kartvyn.'}</div>`;
  }else{
   for(const [rowIndex,{venue:v,job}] of rows.entries()){
    const outside=job&&!visibleVenues.has(String(v.id));
    const s=rowStatuses[rowIndex];
    const editDate=mapStatusEditDate(v);
    const excluded=!outside&&mapBatchExcluded.has(String(v.id));
    html+=`<div data-map-row="${esc(String(v.id))}" data-map-row-excluded="${excluded?'1':'0'}" style="display:grid;min-width:${tableMinWidth}px;grid-template-columns:${cols};align-items:center;border-bottom:1px solid #e2e6e8">
      <span style="display:flex;align-items:center;justify-content:center">${outside?'':`<input type="checkbox" data-map-batch-include="${esc(String(v.id))}" title="Ta med i Granska alla" aria-label="Ta med ${esc(v.name)} i Granska alla"${excluded?'':' checked'}>`}</span>
      <button type="button" data-map-status-venue="${esc(String(v.id))}" title="${outside?'Gå tillbaka till platsen i WME':'Välj platsen i WME'}" data-map-status-outside="${outside?'1':'0'}"
       style="border:0;background:transparent;text-align:left;padding:4px 7px 4px 2px;color:#1267a5;font-weight:600;cursor:pointer;white-space:normal;line-height:1.15">${esc(v.name)}${outside?' <small style="color:#52616b">· utanför kartvyn</small>':''}</button>
      <span title="${esc(editDate.title)}" style="text-align:center;font-variant-numeric:tabular-nums;cursor:help">${esc(editDate.date)}</span>
      <button type="button" data-map-review-start="${esc(String(v.id))}" title="Starta granskning" style="justify-self:center;font-size:10px;padding:2px 4px">Start</button>
      <button type="button" data-map-gpt-state="${esc(String(v.id))}" style="justify-self:center;width:14px;height:14px;padding:0;border-radius:3px;border:1px solid #0002;box-sizing:border-box"></button>
      <button type="button" data-map-gemini-status="${esc(String(v.id))}" style="justify-self:center;width:14px;height:14px;padding:0;border-radius:3px;border:1px solid #0002;box-sizing:border-box"></button>
      <span data-map-review-time="${esc(String(v.id))}" style="text-align:center;font-variant-numeric:tabular-nums" aria-label="Granskningstid"></span>
      ${MAP_STATUS_COLUMNS.map(([key])=>`<div style="padding:4px 2px;text-align:center;border-left:1px solid #edf0f2">${mapStatusDot(s[key].state,s[key].title)}</div>`).join('')}
      ${chargingCols.map(([key])=>`<div data-map-charging="${esc(key)}" style="padding:4px 2px;text-align:center;border-left:1px solid #edf0f2">${!s?.charging?.[key]?'':key==='creator'?chargingOriginPill(s.charging[key].origin,true):mapStatusDot(s.charging[key].state,s.charging[key].title)}</div>`).join('')}
     </div>`;
   }
  }

  host.innerHTML=html;
  highlightMapSelection(true);
  capMapStatusWidth(ov);
  updateMapGptStatus();
  updateMapGeminiStatus();
  host.querySelectorAll('[data-map-batch-include]').forEach(box=>{
   box.onchange=()=>{
    const id=String(box.dataset.mapBatchInclude);
    if(box.checked)mapBatchExcluded.delete(id);else mapBatchExcluded.add(id);
    box.closest('[data-map-row]')?.setAttribute('data-map-row-excluded',box.checked?'0':'1');
    const all=host.querySelector('#wpi-map-batch-all');
    if(all)all.checked=[...host.querySelectorAll('[data-map-batch-include]')].every(item=>item.checked);
    updateMapBatchUi();
   };
  });
  const allBox=host.querySelector('#wpi-map-batch-all');
  if(allBox)allBox.onchange=()=>{
   for(const box of host.querySelectorAll('[data-map-batch-include]')){
    box.checked=allBox.checked;
    const id=String(box.dataset.mapBatchInclude);
    if(allBox.checked)mapBatchExcluded.delete(id);else mapBatchExcluded.add(id);
    box.closest('[data-map-row]')?.setAttribute('data-map-row-excluded',allBox.checked?'0':'1');
   }
   updateMapBatchUi();
  };
  updateMapBatchUi();

  host.querySelectorAll('[data-map-review-start]').forEach(button=>{
   button.onclick=()=>startMapReview(button.dataset.mapReviewStart);
  });
  for(const [selector,key,reviews,save,provider] of [
   ['[data-map-gpt-state]','mapGptState',mapGptReviews,saveChatgptReview,'GPT'],
   ['[data-map-gemini-status]','mapGeminiStatus',mapGeminiReviews,saveGeminiReview,'Gemini']
  ]){
   host.querySelectorAll(selector).forEach(button=>{
    button.onclick=()=>{
     const job=reviews.get(button.dataset[key]);
     if(!chatgptIsActive(job)&&mapBatchPending(button.dataset[key],provider)){
      const index=mapBatch.items.findIndex(item=>item.id===String(button.dataset[key]));
      const [removed]=mapBatch.items.splice(index,1);
      wpiDiag('map-batch-unqueued',{left:mapBatch.items.length});
      mapGptMessage(removed.name+' togs bort ur omgången.');
      pumpMapBatch();
      return;
     }
     const queued=!chatgptIsActive(job)&&mapStartPending(button.dataset[key],provider);
     if(queued){
      if(queued===mapStartCurrent){mapGptMessage('Platsen startar just nu.');return;}
      mapStartQueue.splice(mapStartQueue.indexOf(queued),1);
      wpiDiag('map-start-unqueued',{queue:mapStartQueue.length});
      mapGptMessage(queued.name+' togs bort ur startkön.');
      updateMapGptStatus();updateMapGeminiStatus();
      return;
     }
     if(chatgptIsActive(job)){
      wpiDiag('map-review-cancelled',{provider},job.token);
      if(provider==='GPT'){
       closeChatgptLane(job.lane);
       finishChatgptReview(job,'cancelled');
      }else{
       clearGeminiReview(job.token,'cancelled','Gemini-granskningen avbröts');
      }
      mapGptMessage(provider+' för '+job.placeName+' stoppades.');
      return;
     }
     if(!mapReviewCanMark(job))return;
     job.markedComplete=!mapReviewIsMarked(job);
     if(job.state==='ready')save(job);
     renderMapStatus();
    };
   });
  }
  host.querySelectorAll('[data-map-status-venue]').forEach(btn=>{
   btn.onclick=async()=>{
    const id=String(btn.getAttribute('data-map-status-venue')||'');
    if(!id)return;
    const geometry=btn.dataset.mapStatusOutside==='1'?(mapGptReviews.get(id)?.mapRow||mapGeminiReviews.get(id)?.mapRow)?.venue.geometry:null;
    // Startkön håller platserna valda medan den läser in dem (0.18.4). Platsen väljs
    // då direkt efter inläsningen, i stället för beskedet "Vänta tills startkön är klar".
    if(startingMapReview){
     deferMapSelection(id,geometry,String(btn.firstChild?.textContent||'').trim());
     return;
    }
    await openMapStatusVenue(id,geometry);
   };
  });
 }


 const isVenueSelection=selection=>String(selection?.objectType??'').toLowerCase().includes('venue');
 // 0.18.30: raden för platsen som är vald i WME, och visas i WPI, markeras i kartöversikten:
 // gul bakgrund och en blå kant till vänster. Väljs en plats på kartan rullas listan så att
 // raden syns, om den inte redan gör det.
 function highlightMapSelection(scroll=false){
  const table=document.getElementById('wpi-map-status-table');
  if(!table)return;
  let id='';
  try{id=selectedVenueId();}catch(_){id='';}
  let found=null;
  for(const row of table.querySelectorAll('[data-map-row]')){
   if(id&&row.getAttribute('data-map-row')===id){row.setAttribute('data-map-selected','1');found=row;}
   else row.removeAttribute('data-map-selected');
  }
  if(!scroll||!found||!table.clientHeight)return;
  const header=table.firstElementChild?.matches?.('[data-map-row]')?0:(table.firstElementChild?.offsetHeight||0);
  const box=table.getBoundingClientRect(),row=found.getBoundingClientRect(),bottom=box.top+table.clientHeight;
  if(row.top<box.top+header)table.scrollTop-=box.top+header-row.top;
  else if(row.bottom>bottom)table.scrollTop+=row.bottom-bottom;
 }

 function selectedVenueId(){
  const selection=sdk.Editing.getSelection();
  return isVenueSelection(selection)&&arr(selection.ids).length===1?String(selection.ids[0]):'';
 }

 async function selectVenueInWme(id,geometry){
  if(writingToWme)throw Error('Vänta tills inläggningen i WME är klar.');
  if(typeof sdk.Editing.setSelection!=='function')throw Error('WME SDK setSelection saknas.');
  if(geometry){
   sdk.Map.centerMapOnGeometry({geometry});
   for(let i=0;i<80&&!sdk.DataModel.Venues.getById({venueId:id});i++)await sleep(75);
   if(!sdk.DataModel.Venues.getById({venueId:id}))throw Error('Platsen laddades inte. Zooma in och klicka på platsnamnet igen.');
  }
  const existing=sdk.Editing.getSelection();
  const objectType=isVenueSelection(existing)?existing.objectType:'venue';
  if(selectedVenueId()!==id)await sdk.Editing.setSelection({selection:{objectType,ids:[id]}});
  for(let i=0;i<20;i++){
   if(selectedVenueId()===id&&sdk.DataModel.Venues.getById({venueId:id})){
    refresh();
    return;
   }
   await sleep(75);
  }
  throw Error('Platsen kunde inte väljas i den aktuella kartvyn.');
 }

 function freshAiContextFromSelection(){
  const id=selectedVenueId();
  if(!id)throw Error('Markera exakt en WME-plats innan AI körs.');

  const place=sdk.DataModel.Venues.getById({venueId:id});
  if(!place)throw Error('Den valda WME-platsen är ännu inte inläst.');

  let address=null;
  try{address=sdk.DataModel.Venues.getAddress({venueId:id});}catch(e){console.warn('[WPI] AI-adress',e);}

  const same=String(current?.place?.id||'')===id;
  if(!same){el('source-hint').value='';el('source-text').value='';}
  const previousGptResult=chatgptResults.get(id);
  const previousGeminiResult=geminiResults.get(id);
  const previousManualResult=manualResults.get(id);
  const rememberedResults={
   ...(previousGptResult?{chatgpt:previousGptResult}:{}),
   ...(previousGeminiResult?{gemini:previousGeminiResult}:{}),
   ...(previousManualResult?{manual:previousManualResult}:{})
  };
  current={
   exportedAt:new Date().toISOString(),
   place,address,
   audit:audit(place,address,look),
   allowedCategories:[...look.values()].filter(Boolean).sort((a,b)=>String(a).localeCompare(String(b),'sv')),
   ai:same?current.ai:previousGptResult||previousGeminiResult||previousManualResult||null,
   aiResults:same?current.aiResults:rememberedResults,
   activeAiSource:same?current.activeAiSource:previousGptResult?'chatgpt':previousGeminiResult?'gemini':previousManualResult?'manual':null
  };
  current.googlePlace='';
  current.googlePlaceState='fel';
  try{
   const google=googlePlaceTextFor(place);
   current.googlePlace=google.text;
   current.googlePlaceState=google.state;
  }catch(e){console.warn('[WPI] Google-plats för AI-frågan',e);}
  return current;
 }

 function refresh(){
  providerRefreshToken++;
  if(providerRefreshTimer){clearTimeout(providerRefreshTimer);providerRefreshTimer=0;}
  aiStatus('');
  aiUsage('');
  const previousPlaceId=String(current?.place?.id||'');
  const refreshSerial=++serial;
  try{
   if(!selectedVenueId()){
    current=null;
    content.textContent='Markera exakt en plats i WME.';
    note('Ingen enskild plats vald.');
    return;
   }
   const {place}=freshAiContextFromSelection();
   const id=String(place.id);
   if(previousPlaceId!==id){
    el('ai-input').value='';
    showGeneralTabForSelection(id).catch(error=>wpiDiag('wme-general-tab-error',{message:String(error?.message||error).slice(0,160)}));
   }
   invalidateChargingReadCache();
   providerTextCache.delete(id);
   scheduleProviderRefresh(id);
   paint();
   note('WME-data uppdaterades '+new Date().toLocaleTimeString('sv-SE'));
   setTimeout(()=>{try{if(selectedVenueId()===id)pollSelectedGeminiReview(id);}catch(_){}} ,0);
   for(const delay of [300,1100])setTimeout(()=>{
    if(serial!==refreshSerial||String(current?.place?.id||'')!==id||selectedVenueId()!==id)return;
    if(!sdk.DataModel.Venues.getById({venueId:id}))return;
    freshAiContextFromSelection();
    invalidateChargingReadCache();
    paint();
   },delay);
  }catch(e){
   const selectedId=selectedVenueId();
   if(previousPlaceId!==selectedId || (selectedId&&!sdk.DataModel.Venues.getById({venueId:selectedId}))){
    current=null;
    content.textContent='Platsen är ännu inte inläst.';
   }
   note(String(e.message||e));
  }finally{
   showChatgptPlaces();
   panel.style.display=current||!el('place-switch').hidden?'block':'none';
   buttonState();
  }
 }
 async function copy(t){try{await navigator.clipboard.writeText(t);note('Kopierat till urklipp.');}catch(e){note('Kopiering blockerades. Använd HTTPS och kontrollera urklippsbehörighet.');}}
 function geminiTestdataText(data){
  if(!data)return '';
  return [
   'GEMINI TESTDATA',
   'Plats-ID: '+String(data.placeId||''),
   'Tid: '+(data.capturedAt?new Date(data.capturedAt).toLocaleString('sv-SE'):'') ,
   'Förkastningsorsak: '+String(data.parseIssue||'Ingen – svaret accepterades.'),
   '',
   'FAKTASVAR FRÅN FÖRSTA STEGET',
   String(data.discoveryAnswer||'(saknas)'),
   '',
   'SLUTSVAR SOM WPI FÖRSÖKTE IMPORTERA',
   String(data.finalAnswer||'(saknas)'),
   ...(data.originalFinalAnswer?[
    '',
    'FÖRSTA SLUTSVARET FÖRE AUTOMATISK RÄTTNING',
    'Förkastningsorsak: '+String(data.originalParseIssue||''),
    String(data.originalFinalAnswer)
   ]:[])
  ].join('\n');
 }
 function showGeminiTestdata(){
  const data=GM_getValue('wpi-gemini-last-debug',null);
  const text=geminiTestdataText(data);
  const area=el('gemini-testdata-text'),status=el('gemini-testdata-status'),button=el('copy-gemini-testdata');
  if(area&&area.value!==text)area.value=text;
  if(button)button.disabled=!text;
  if(status)status.textContent=!data?'Ingen testdata registrerad.':
   (data.parseIssue?'Förkastat: '+String(data.parseIssue):'Senaste Gemini-svaret accepterades.');
 }
 el('refresh').onclick=refresh;el('copy').onclick=()=>current&&copy(reportText(current));el('json').onclick=()=>current&&copy(JSON.stringify(current,null,2));el('address-debug').onclick=()=>current&&copy(addressDiagnostics(current));el('copy-ai-json').onclick=()=>{
  if(!current)return;
  const keys=current.aiResults?Object.keys(current.aiResults).filter(k=>current.aiResults[k]):[];
  const payload=keys.length>1?current.aiResults:(current.ai||current.aiResults?.[keys[0]]);
  if(payload)copy(JSON.stringify(payload,null,2));
 };el('prompt').onclick=()=>current&&copy(manualAiPrompt(
  current,
  sourceHintValue(),
  isChargingStation(current)?currentChargingData():null
 ));
 el('map-status').onclick=()=>{
  panel.style.zIndex='10000';
  if(mapStatusCollapsed){
   const overlay=document.getElementById('wpi-map-status-overlay');
   if(overlay)overlay.querySelector('#wpi-map-status-collapse').click();
   else mapStatusCollapsed=false;
  }
  renderMapStatus();
 };
 el('ai-review').onclick=()=>{wpiUnlockAudio();return reviewWithGateway().catch(e=>{console.error('[WPI] AI Gateway',e);aiServerState('bad','fel');note('AI-fel: '+String(e.message||e));buttonState();});};
 el('gpt-log').onclick=()=>{
  wpiDiag('log-export');
  copy(wpiDiagReport());
 };
 el('copy-gemini-testdata').onclick=()=>{
  const text=geminiTestdataText(GM_getValue('wpi-gemini-last-debug',null));
  if(text)copy(text);
 };
 el('gemini-testdata').ontoggle=()=>{if(el('gemini-testdata').open)showGeminiTestdata();};
 el('prompt-comparison').onclick=()=>{
  const records=GM_getValue('wpi-prompt-comparison-v1',[]);
  if(!Array.isArray(records)||!records.length){
   note('Ingen frågeskillnad har registrerats.');
   return;
  }
  copy('Positionen räknas från noll i den normaliserade texten. Ett blanktecken visas som " ".\n'+
   JSON.stringify(records.map(({token,...comparison})=>comparison),null,2));
 };
 wpiDiag('wme-ready');

 let chatgptSessionOwner=wpiDiagId;
 try{
  chatgptSessionOwner=sessionStorage.getItem('wpi-chatgpt-wme-owner-136')||wpiDiagId;
  sessionStorage.setItem('wpi-chatgpt-wme-owner-136',chatgptSessionOwner);
 }catch(_){}
 const CHATGPT_MAX_CONCURRENT=5;
 const chatgptLanes=Array.from({length:CHATGPT_MAX_CONCURRENT},(_,index)=>({
  id:chatgptSessionOwner+'-'+(index+1),tab:null,path:'',owner:''
 }));
 const chatgptActivePrefix='wpi-chatgpt-active-136:'+chatgptSessionOwner+':';
 const chatgptReviews=new Map();
 const chatgptResults=new Map();
 const mapGptReviews=new Map();
 const mapGeminiReviews=new Map();
 const geminiResults=new Map();
 // Manuell import (JSON eller tolkad fritext) per plats, så att kolumnen finns kvar vid platsbyte (0.18.4).
 const manualResults=new Map();
 const initialMapMode=GM_getValue('wpi-map-review-mode','gpt');
 let mapReviewMode=['gpt','gemini','both'].includes(initialMapMode)?initialMapMode:'gpt';
 let startingMapReview=false;
 // Kartans startkö, se startMapReview.
 const mapStartQueue=[];
 let mapStartCurrent=null,mapStartRun=null;
 // Granska alla (0.18.18): omgången med ikryssade platser och de platser som har bockats ur.
 // Urbockningen gäller tills WME laddas om.
 const MAP_BATCH_MAX=20;
 const mapBatchExcluded=new Set();
 let mapBatch=null,mapBatchTimer=null;
 // Den plats som startkön senast valde i WME (0.18.19). Är en annan plats vald har användaren
 // själv valt den, och då startar kön i bakgrunden utan att byta plats. Värdet gäller medan
 // kön eller en omgång pågår. Efteråt räknas den valda platsen som användarens.
 let mapQueueSelectedId='';
 const mapStartItems=()=>[...(mapStartCurrent?[mapStartCurrent]:[]),...mapStartQueue];
 // En plats som användaren valt medan startkön läser in platser (0.18.4). Senaste valet gäller.
 let mapPendingSelection=null;
 async function openMapStatusVenue(id,geometry){
  try{
   await selectVenueInWme(id,geometry);
   closeMapStatusCategoryPopup();
   setWpiCollapsed(false);
   panel.style.zIndex='1000001';
  }catch(e){
   console.warn('[WPI] Kunde inte välja plats från statusöversikten',e);
   mapGptMessage('Kunde inte öppna platsen: '+String(e.message||e));
  }
 }
 function deferMapSelection(id,geometry,name=''){
  mapPendingSelection={id:String(id),geometry:geometry||null,at:Date.now()};
  wpiDiag('map-select-deferred',{queue:mapStartItems().length});
  mapGptMessage((name||'Platsen')+' väljs så snart startkön har läst in platserna.');
 }
 async function openDeferredMapSelection(){
  const pending=mapPendingSelection;
  mapPendingSelection=null;
  if(!pending)return false;
  wpiDiag('map-select-resumed',{waitMs:Date.now()-pending.at});
  mapGptMessage('');
  await openMapStatusVenue(pending.id,pending.geometry);
  return true;
 }
 const mapStartUses=(item,provider)=>!provider||(provider==='GPT'?item.mode!=='gemini':item.mode!=='gpt');

 const chatgptIsActive=job=>job?.state==='running'||job?.state==='waiting';
 const mapGptMessage=text=>{
  wpiShowText(document.getElementById('wpi-map-gpt-message'),text);
 };

 function savedReviewChangesMatch(review){
  if(!review.saveCandidates?.length)return false;
  const place=sdk.DataModel.Venues.getById({venueId:review.placeId});
  if(!place)return false;
  let address=null;
  try{address=sdk.DataModel.Venues.getAddress({venueId:review.placeId});}catch(_){}
  const r={place,address,audit:audit(place,address,look)};
  return review.saveCandidates.some(({key,before,proposal})=>{
   const value=['city','street','houseNumber'].includes(key)?currentAddressText(key,r,false):currentComparableValue(r,key);
   if(sameReviewValue(key,before,value))return false;
   if(key!=='services')return sameReviewValue(key,value,proposal);
   const savedServices=new Set(splitServiceValues(value));
   return splitServiceValues(proposal).every(label=>savedServices.has(label));
  });
 }

 function handleMapGptSave({dataModelName,objectIds}){
  if(dataModelName!=='venues')return;
  const savedIds=arr(objectIds).map(String);
  for(const id of savedIds){
   const review=mapGptReviews.get(String(id));
   try{
    if(review?.state==='done'&&!review.savedAt&&savedReviewChangesMatch(review))review.savedAt=Date.now();
   }catch(e){console.warn('[WPI] Kunde inte kontrollera sparad plats',e);}
  }
  if(document.getElementById('wpi-map-status-overlay'))renderMapStatus();
  // WME emits the same save event for edits and deletions. Wait until its
  // data model has settled; a missing saved object is then a removed venue.
  setTimeout(()=>{
   for(const id of savedIds){
    try{
     if(!sdk.DataModel.Venues.getById({venueId:id}))deletedMapVenueIds.add(id);
     else mapVenueIsDeleted(id,true);
    }catch(e){console.warn('[WPI] Kunde inte kontrollera om platsen tagits bort',e);}
   }
   if(deletedMapVenueIds.has(selectedVenueId()))refresh();
   if(document.getElementById('wpi-map-status-overlay'))renderMapStatus();
  },250);
  scheduleMapStatusRefresh(1500);
 }

 const mapReviewCanMark=job=>job?.state==='ready'||job?.state==='done';
 const mapReviewIsMarked=job=>job?.markedComplete??Boolean(job?.savedAt);
 const mapReviewNeedsAttention=job=>Boolean(job?.mapRow)&&
  (chatgptIsActive(job)||(mapReviewCanMark(job)&&!mapReviewIsMarked(job)));

 function completedMapReviewTitle(job){
  const duration=job.finishedAt
   ?'Körtid '+reviewDuration(job.mapStartedAt||job.startedAt||job.createdAt,job.finishedAt).replace(':','.').padStart(5,'0')+' · '
   :'';
  return duration+(mapReviewIsMarked(job)?'Klicka för att avmarkera':'Klicka för att markera som klar');
 }

 function mapReviewDuration(placeId){
  const jobs=[mapGptReviews.get(placeId),mapGeminiReviews.get(placeId)].filter(job=>job?.createdAt);
  if(!jobs.length)return '';
  const startedAt=Math.max(...jobs.map(job=>job.mapStartedAt||job.createdAt));
  const latest=jobs.filter(job=>(job.mapStartedAt||job.createdAt)===startedAt);
  const finishedAt=latest.every(job=>job.finishedAt)?Math.max(...latest.map(job=>job.finishedAt)):undefined;
  return reviewDuration(startedAt,finishedAt);
 }

 function updateMapReviewTimes(){
  const overlay=document.getElementById('wpi-map-status-overlay');
  if(!overlay||mapStatusCollapsed)return;
  for(const cell of overlay.querySelectorAll('[data-map-review-time]')){
   const value=mapReviewDuration(cell.dataset.mapReviewTime);
   if(cell.textContent!==value)cell.textContent=value;
  }
 }

 function updateMapGptStatus(){
  const overlay=document.getElementById('wpi-map-status-overlay');
  if(!overlay)return;
  for(const button of overlay.querySelectorAll('[data-map-review-start]')){
   const blocked=mapStartPending(button.dataset.mapReviewStart)?'Platsen står i startkön':mapReviewBlock(button.dataset.mapReviewStart,mapReviewMode,true);
   button.disabled=!!blocked;
   const placeId=button.dataset.mapReviewStart;
   const restarting=(mapReviewMode!=='gemini'&&mapGptReviews.has(placeId))||
    (mapReviewMode!=='gpt'&&mapGeminiReviews.has(placeId));
   button.title=blocked||(restarting?'Starta om ':'Starta ')+mapReviewLabel(mapReviewMode);
  }
  for(const square of overlay.querySelectorAll('[data-map-gpt-state]')){
   const job=mapGptReviews.get(square.dataset.mapGptState);
   const queued=!chatgptIsActive(job)&&(mapStartPending(square.dataset.mapGptState,'GPT')||mapBatchPending(square.dataset.mapGptState,'GPT'));
   const [color,label]=queued?[MAP_WAIT_COLOR,mapBatchPending(square.dataset.mapGptState,'GPT')?'GPT väntar i omgången · Klicka för att ta bort platsen ur omgången':'GPT står i startkön · Klicka för att ta bort platsen ur kön']:
    chatgptIsActive(job)&&job.held?[MAP_WAIT_COLOR,({'after-question':'GPT väntar tills Gemini fått sin fråga','per-place':'GPT väntar på sin tur efter Gemini'}[wpiGptStartMode()]||'GPT väntar tills Gemini är klar')+' · Klicka för att stoppa']:
    chatgptIsActive(job)?['#c9362b','GPT-granskning pågår · Klicka för att stoppa']:
    mapReviewCanMark(job)&&mapReviewIsMarked(job)?['#111',job.markedComplete?'Markerad som färdig':'Sparat i WME']:
    mapReviewCanMark(job)?['#239a55','GPT-svar klart']:
    job?.state==='error'||job?.state==='cancelled'?['#d49700',job.message||
     (job.state==='error'?'GPT-granskningen misslyckades':'GPT-granskningen avbröts')]:
    ['#e4e9eb','Ingen GPT-granskning startad'];
   square.style.backgroundColor=color;
   square.disabled=!queued&&!chatgptIsActive(job)&&!mapReviewCanMark(job);
   square.style.cursor=square.disabled?'default':'pointer';
   square.style.opacity='1';
   square.title=!queued&&mapReviewCanMark(job)?completedMapReviewTitle(job):label;
   square.setAttribute('aria-label',square.title);
   square.setAttribute('aria-pressed',String(mapReviewIsMarked(job)));
  }
  updateMapReviewTimes();
 }

 function updateMapGeminiStatus(){
  const overlay=document.getElementById('wpi-map-status-overlay');
  if(!overlay||mapStatusCollapsed)return;
  for(const cell of overlay.querySelectorAll('[data-map-gemini-status]')){
   const job=mapGeminiReviews.get(cell.dataset.mapGeminiStatus);
   const queued=!chatgptIsActive(job)&&(mapStartPending(cell.dataset.mapGeminiStatus,'Gemini')||mapBatchPending(cell.dataset.mapGeminiStatus,'Gemini'));
   const [color,label]=queued?[MAP_WAIT_COLOR,mapBatchPending(cell.dataset.mapGeminiStatus,'Gemini')?'Gemini väntar i omgången · Klicka för att ta bort platsen ur omgången':'Gemini står i startkön · Klicka för att ta bort platsen ur kön']:
    job?.queued&&job.state==='running'?[MAP_WAIT_COLOR,job.searchRetry?
     'Gemini svarade utan källor och står i kö för ett nytt försök · Klicka för att stoppa':
     'Gemini står i kö · Klicka för att stoppa']:
    job?.state==='running'?['#c9362b','Gemini-granskning pågår · Klicka för att stoppa']:
    mapReviewCanMark(job)&&mapReviewIsMarked(job)?['#111','Markerad som klar']:
    mapReviewCanMark(job)?['#239a55','Gemini-svar klart']:
    job?.state==='error'||job?.state==='cancelled'?['#d49700',job.message||
     (job.state==='cancelled'?'Gemini-granskningen avbröts':'Gemini-granskningen misslyckades')]:
    ['#e4e9eb','Ingen Gemini-granskning startad'];
   cell.style.backgroundColor=color;
   cell.disabled=!queued&&!chatgptIsActive(job)&&!mapReviewCanMark(job);
   cell.style.cursor=cell.disabled?'default':'pointer';
   cell.style.opacity='1';
   cell.title=!queued&&mapReviewCanMark(job)?completedMapReviewTitle(job):label;
   cell.setAttribute('aria-label',cell.title);
   cell.setAttribute('aria-pressed',String(mapReviewIsMarked(job)));
  }
 }

 const mapReviewLabel=mode=>({gpt:'GPT',gemini:'Gemini',both:'GPT och Gemini'}[mode]);
 function mapReviewBlock(placeId,mode,queueing=false){
  if(mode!=='gemini'){
   const gpt=mapGptReviews.get(placeId);
   if(chatgptIsActive(gpt))return 'GPT-granskning pågår för platsen';
   if([...chatgptReviews.values()].filter(chatgptIsActive).length+mapStartOthers(placeId,'GPT')>=chatgptLanes.length)return 'Alla GPT-platser är upptagna';
  }
  if(mode==='gpt')return '';
  if([...geminiReviews.values()].filter(job=>job.state==='running').length+mapStartOthers(placeId,'Gemini')>=GEMINI_MAX_CONCURRENT)
   return `Alla ${GEMINI_MAX_CONCURRENT} Gemini-granskningar pågår`;
  return geminiStartBlock(placeId,true,queueing);
 }

 // Startkö (0.17.26): varje klick på Start läggs i kön direkt och rutorna visas som igång.
 // Kön startar platserna en i taget, eftersom WME måste välja platsen och vänta in
 // Google-texten innan frågan byggs. Fördröjningen mellan GPT och Gemini sköts sedan av
 // GPT-startläget och Geminis kö.
 function mapStartPending(placeId,provider){
  return mapStartItems().find(item=>item.id===String(placeId)&&mapStartUses(item,provider))||null;
 }
 function mapStartOthers(placeId,provider){
  return mapStartItems().filter(item=>item.id!==String(placeId)&&mapStartUses(item,provider)).length;
 }
 function startMapReview(id){
  id=String(id);
  const mode=mapReviewMode;
  if(mapStartPending(id)){mapGptMessage('Platsen står redan i startkön.');return mapStartRun;}
  const blocked=mapReviewBlock(id,mode,true);
  if(blocked){mapGptMessage(blocked);return mapStartRun;}
  mapGptMessage('');
  const name=(()=>{try{return String(document.querySelector(`[data-map-status-venue="${CSS.escape(id)}"]`)?.firstChild?.textContent||'').trim();}catch(_){return '';}})();
  mapStartQueue.push({id,mode,name:name||'Platsen',queuedAt:Date.now()});
  wpiDiag('map-start-queued',{queue:mapStartItems().length});
  updateMapGptStatus();
  updateMapGeminiStatus();
  return ensureMapStartRun();
 }
 // Granska alla (0.18.18). Omgången tar de ikryssade platserna i listans ordning, högst 20, och
 // hoppar över platser som redan har ett svar eller granskas. Den matar startkön en plats i taget
 // så fort det finns en ledig GPT- respektive Gemini-plats, så att samma gränser gäller som när
 // användaren klickar Start: högst 5 granskningar per tjänst samtidigt. En plats som inte längre
 // är inläst i WME hoppas över. Användningsgräns eller utloggning stoppar omgången.
 const mapBatchHasReview=(id,mode)=>{
  const busyOrDone=job=>!!job&&(chatgptIsActive(job)||mapReviewCanMark(job));
  return (mode!=='gemini'&&busyOrDone(mapGptReviews.get(id)))||(mode!=='gpt'&&busyOrDone(mapGeminiReviews.get(id)));
 };
 const mapBatchPending=(id,provider)=>!!mapBatch&&mapStartUses({mode:mapBatch.mode},provider)&&mapBatch.items.some(item=>item.id===String(id));
 const mapBatchCapacityBlock=text=>text==='Alla GPT-platser är upptagna'||text===`Alla ${GEMINI_MAX_CONCURRENT} Gemini-granskningar pågår`;
 function mapBatchCandidates(mode=mapReviewMode){
  const overlay=document.getElementById('wpi-map-status-overlay');
  if(!overlay)return [];
  return [...overlay.querySelectorAll('[data-map-status-venue]')]
   .filter(button=>button.dataset.mapStatusOutside!=='1')
   .map(button=>({id:String(button.dataset.mapStatusVenue||''),name:String(button.firstChild?.textContent||'').trim()||'Platsen'}))
   .filter(item=>item.id&&!mapBatchExcluded.has(item.id)&&!mapBatchHasReview(item.id,mode)&&!mapStartPending(item.id));
 }
 function updateMapBatchUi(){
  const button=document.getElementById('wpi-map-batch');
  if(!button)return;
  if(mapBatch&&!mapBatch.items.length){
   button.textContent='Startar de sista…';
   button.title='Omgångens sista platser startar.';
   button.disabled=true;
   button.dataset.running='1';
   return;
  }
  if(mapBatch){
   button.textContent=`Stoppa (${mapBatch.items.length} kvar)`;
   button.title='Stoppa omgången. Platser som väntar tas bort, och granskningar som redan har startat blir klara.';
   button.disabled=false;
   button.dataset.running='1';
   return;
  }
  const count=mapBatchCandidates().length;
  button.textContent=count>MAP_BATCH_MAX?`Granska ${MAP_BATCH_MAX} av ${count}`:`Granska alla (${count})`;
  button.title=`Granskar de ikryssade platserna i listan som inte redan har ett svar, med ${mapReviewLabel(mapReviewMode)}. Högst ${MAP_BATCH_MAX} per omgång och högst ${CHATGPT_MAX_CONCURRENT} samtidigt.`;
  button.disabled=!count;
  button.dataset.running='0';
 }
 function startMapBatch(){
  if(mapBatch)return;
  const mode=mapReviewMode;
  const items=mapBatchCandidates(mode).slice(0,MAP_BATCH_MAX);
  if(!items.length){mapGptMessage('Inga ikryssade platser att granska.');return;}
  mapBatch={mode,items,total:items.length,started:0,skipped:[]};
  wpiDiag('map-batch-started',{mode,places:items.length});
  mapGptMessage(`Granskar ${items.length} platser med ${mapReviewLabel(mode)}, högst ${CHATGPT_MAX_CONCURRENT} åt gången.`);
  clearInterval(mapBatchTimer);
  mapBatchTimer=setInterval(pumpMapBatch,1500);
  pumpMapBatch();
 }
 function stopMapBatch(message='',event='map-batch-stopped'){
  if(!mapBatch)return;
  wpiDiag(event,{started:mapBatch.started,left:mapBatch.items.length,skipped:mapBatch.skipped.length});
  clearInterval(mapBatchTimer);
  mapBatchTimer=null;
  mapBatch=null;
  if(!mapStartRun&&!mapStartItems().length)mapQueueSelectedId='';
  if(message)mapGptMessage(message);
  updateMapBatchUi();
  updateMapGptStatus();
  updateMapGeminiStatus();
 }
 // Användningsgräns, utloggning eller en Gemini som inte tar emot klick stoppar omgången för
 // den tjänsten, så att resten av platserna inte startar och stoppas en efter en.
 function stopMapBatchFor(provider,notice){
  if(mapBatch&&mapStartUses({mode:mapBatch.mode},provider))
   stopMapBatch('Omgången stoppades. '+notice,'map-batch-stopped-'+provider.toLowerCase());
 }
 function pumpMapBatch(){
  const batch=mapBatch;
  if(!batch)return;
  while(batch.items.length){
   const item=batch.items[0];
   // Startad på annat sätt, till exempel med Start, sedan omgången började.
   if(mapStartPending(item.id)||mapBatchHasReview(item.id,batch.mode)){batch.items.shift();continue;}
   let loaded=null;
   try{loaded=sdk.DataModel.Venues.getById({venueId:item.id});}catch(_){}
   if(!loaded||mapVenueIsDeleted(item.id,true)){
    batch.items.shift();
    batch.skipped.push(item.name+' (utanför kartvyn)');
    wpiDiag('map-batch-skipped',{reason:'not-loaded'});
    continue;
   }
   const blocked=mapReviewBlock(item.id,batch.mode,true);
   if(blocked&&mapBatchCapacityBlock(blocked))break;
   if(blocked){
    batch.items.shift();
    batch.skipped.push(item.name);
    wpiDiag('map-batch-skipped',{reason:blocked.slice(0,60)});
    continue;
   }
   batch.items.shift();
   batch.started++;
   mapStartQueue.push({id:item.id,mode:batch.mode,name:item.name,queuedAt:Date.now()});
   wpiDiag('map-start-queued',{queue:mapStartItems().length,batch:true});
   ensureMapStartRun();
  }
  // Klar först när startkön har startat de sista platserna, så att beskedet inte skrivs över.
  if(!batch.items.length&&mapStartItems().length){updateMapBatchUi();return;}
  if(!batch.items.length){
   const skipped=batch.skipped.length?` ${batch.skipped.length} hoppades över: ${batch.skipped.slice(0,3).join(', ')}${batch.skipped.length>3?' …':''}.`:'';
   stopMapBatch(`Alla ${batch.started} platser i omgången har startat.${skipped}`,'map-batch-done');
   return;
  }
  updateMapBatchUi();
  updateMapGptStatus();
  updateMapGeminiStatus();
 }
 // En körning = kön plus valet efteråt. Start-klick under valet hamnar i kön och får en ny
 // körning direkt efteråt, så att två körningar aldrig väljer platser samtidigt.
 function ensureMapStartRun(){
  if(mapStartRun)return mapStartRun;
  mapStartRun=(async()=>{
   await runMapStartQueue();
   await afterMapStartQueue();
  })().finally(()=>{
   mapStartRun=null;
   if(mapStartQueue.length)ensureMapStartRun();
   else if(!mapBatch)mapQueueSelectedId='';
  });
  return mapStartRun;
 }
 async function runMapStartQueue(){
  startingMapReview=true;
  try{
   while(mapStartQueue.length){
    mapStartCurrent=mapStartQueue.shift();
    try{await startQueuedMapReview(mapStartCurrent);}
    catch(e){mapGptMessage('Kunde inte starta granskningen: '+String(e.message||e));}
    finally{mapStartCurrent=null;updateMapGptStatus();updateMapGeminiStatus();}
   }
  }finally{
   startingMapReview=false;
   updateMapGptStatus();
   updateMapGeminiStatus();
  }
 }
 // Efter kön (0.18.4): frågorna byggdes utan att panelen ritades om. Antingen väljs platsen
 // som användaren klickade på under tiden, eller så visas den senast inlästa platsen.
 async function afterMapStartQueue(){
  if(mapStartQueue.length)return;
  if(!await openDeferredMapSelection().catch(()=>false)){
   try{paint();buttonState();}catch(_){}
  }
 }
 // Bakgrundsstart (0.18.19). Har användaren själv en annan plats vald startar kön platsen utan
 // att välja den i WME, så att användaren kan arbeta vidare med sin plats. Frågan byggs då av
 // WME:s data för platsen. Google-texten kommer bara med om platsen har varit öppen tidigare
 // under sessionen, eftersom den bara kan läsas när platsen är vald. Utan vald plats, eller när
 // den valda platsen är den som kön själv valde, väljs platsen som förut.
 function aiContextForVenue(id){
  const place=sdk.DataModel.Venues.getById({venueId:id});
  if(!place)throw Error('Platsen är inte inläst i WME.');
  let address=null;
  try{address=sdk.DataModel.Venues.getAddress({venueId:id});}catch(_){}
  const cached=[...new Set(arr(providerTextCache.get(String(id))).map(value=>cleanUiValue(value).replace(/\s+/g,' ').trim()).filter(Boolean))];
  const google=arr(place.externalProviderIds).length!==1?{text:'',state:'ingen-lank'}:
   cached.length===1&&cached[0].length<=200?{text:cached[0],state:'med'}:{text:'',state:'bakgrund'};
  return {
   exportedAt:new Date().toISOString(),
   place,address,
   audit:audit(place,address,look),
   allowedCategories:[...look.values()].filter(Boolean).sort((a,b)=>String(a).localeCompare(String(b),'sv')),
   ai:null,aiResults:{},activeAiSource:null,
   googlePlace:google.text,googlePlaceState:google.state,
   background:true
  };
 }
 async function startQueuedMapReview({id,mode,queuedAt,fallbackFrom=''}){
  if(Date.now()-queuedAt>1000)wpiDiag('map-start-dequeued',{waitMs:Date.now()-queuedAt});
  const startedAt=Date.now();
  const userPlace=String(selectedVenueId()||'');
  // Ett automatiskt byte (0.18.46) väljer aldrig om platsen i WME, utom när användaren redan har
  // platsen vald. Annars kunde bytet ta bort det användaren hade markerat.
  const background=fallbackFrom?userPlace!==String(id):!!userPlace&&userPlace!==String(id)&&userPlace!==mapQueueSelectedId;
  let googleState='',context=null;
  if(background){
   context=aiContextForVenue(String(id));
   googleState=context.googlePlaceState;
   wpiDiag('map-start-background',{google:googleState});
  }else{
   await selectVenueInWme(id);
   mapQueueSelectedId=String(id);
   // WME läser in den kopplade Google-platsens text en stund efter att platsen valts.
   // Utan väntan kom raden inte med i någon fråga när fem platser startades från kartan.
   const googleWaitStarted=Date.now();
   while(true){
    try{context=freshAiContextFromSelection();googleState=context.googlePlaceState;}catch(_){context=null;break;}
    if(googleState!=='ej-laddad'||Date.now()-googleWaitStarted>=5000)break;
    await sleep(250);
   }
   wpiDiag('google-place-wait',{state:googleState,waitMs:Date.now()-googleWaitStarted});
  }
  const blocked=mapReviewBlock(id,mode);
  if(blocked){mapGptMessage(blocked);return;}
  // Tiden i kartans tabell räknas från klicket på Start, inklusive tiden i startkön.
  const mapStartedAt=queuedAt;
  // Läs in först (0.18.4): båda frågorna byggs av samma inlästa plats, utan att panelen ritas
  // om två gånger. Före 0.18.4 läste varje start in platsen på nytt och ritade om panelen.
  const prepared=context&&String(context.place?.id)===id?context:null;
  // Gemini startas först. När GPT-fliken får öppnas styrs av GPT-startläget (geminiChatBusy).
  let gemini=null;
  if(mode!=='gpt'){
   try{gemini=await startGeminiReview(false,id,mapStartedAt,prepared);}
   catch(e){note('Kunde inte starta Gemini: '+String(e.message||e));}
  }
  const gpt=mode==='gemini'?null:startChatgptReview(id,true,mapStartedAt,prepared);
  wpiDiag('map-start-read',{readMs:Date.now()-startedAt,prepared:!!prepared,google:googleState});
  if(fallbackFrom)wpiDiag('ai-fallback-started',{from:fallbackFrom,to:mode,started:!!(gpt||gemini)});
  const started=[gpt&&'GPT',gemini&&'Gemini'].filter(Boolean);
  if(started.length===1&&mode==='both')mapGptMessage((gpt?'Gemini':'GPT')+' kunde inte starta.');
  else if(started.length)mapGptMessage('');
  else mapGptMessage(status.textContent);
 }
 const gptReviewStatus=el('gpt-reviews');
 const gptPlaceSelect=el('review-place');
 let gptPlaceOptions=[],switchingGptPlace=false;
 // Granskade platser (0.18.10): alla platser som granskats med GPT eller Gemini, eller fått en
 // manuell import, under sessionen. Före 0.18.10 räknades bara GPT-jobben, så en plats som bara
 // granskats med Gemini kom aldrig med, och avslutade GPT-jobb föll bort efter fem nya.
 const reviewedPlaces=new Map();
 const rememberReviewedPlace=(id,name)=>{
  id=String(id||'');
  if(!id)return;
  const known=reviewedPlaces.get(id);
  if(known&&(!name||known===name))return;
  let fallback=known||'';
  if(!name&&!fallback){try{fallback=String(sdk.DataModel.Venues.getById({venueId:id})?.name||'');}catch(_){}}
  reviewedPlaces.set(id,String(name||fallback||id));
 };
 function showChatgptPlaces(){
  for(const job of chatgptReviews.values())rememberReviewedPlace(job.placeId,job.placeName);
  try{for(const job of geminiReviews.values())rememberReviewedPlace(job.placeId,job.placeName);}catch(_){}
  for(const map of [chatgptResults,geminiResults,manualResults])for(const id of map.keys())rememberReviewedPlace(id,'');
  const selectedId=String(current?.place?.id||'');
  const places=[...reviewedPlaces].filter(([id])=>!deletedMapVenueIds.has(id));
  // Listan visas när det finns en annan granskad plats att byta till.
  el('place-switch').hidden=!places.some(([id])=>id!==selectedId);
  const options=[['','Välj granskad plats'],...places];
  if(JSON.stringify(options)!==JSON.stringify(gptPlaceOptions)){
   gptPlaceOptions=options;
   gptPlaceSelect.replaceChildren(...options.map(([id,name])=>new Option(name,id)));
  }
  gptPlaceSelect.value=places.some(([id])=>id===selectedId)?selectedId:'';
 }
 gptPlaceSelect.onchange=async()=>{
  const id=gptPlaceSelect.value;
  if(!id){showChatgptPlaces();return;}
  if(startingMapReview){
   deferMapSelection(id,null,gptPlaceSelect.selectedOptions?.[0]?.textContent||'');
   note('Platsen väljs så snart startkön har läst in platserna.');
   showChatgptPlaces();
   return;
  }
  switchingGptPlace=true;
  buttonState();
  try{await selectVenueInWme(id);}
  catch(e){note(String(e.message||e));}
  finally{
   switchingGptPlace=false;
   showChatgptPlaces();
   buttonState();
  }
 };

 const showChatgptReviews=()=>{
  const text=[...chatgptReviews.values()].filter(chatgptIsActive).map(job=>{
   const label=job.state==='waiting'?'väntar på svar':'pågår';
   return job.placeName+' · '+label+' '+reviewDuration(job.startedAt,job.finishedAt);
  }).join('  |  ');
  if(gptReviewStatus.textContent!==text)gptReviewStatus.textContent=text;
 };

 const watchChatgptJob=review=>{
  review.listeners=[];
  for(const suffix of ['-status','-answer']){
   try{
    const id=GM_addValueChangeListener('wpi-chatgpt-prompt-'+review.token+suffix,()=>{
     // Statusändringar loggas redan som wme-observed-status med ålder (0.18.3).
     if(suffix==='-answer')wpiDiag('wme-job-notification',{kind:suffix},review.token);
     setTimeout(()=>pollChatgptAnswer(review),0);
    });
    review.listeners.push(id);
   }catch(_){}
  }
 };

 const closeChatgptLane=lane=>{
  try{lane.tab?.close?.();}catch(_){}
  lane.tab=null;
  lane.path='';
  lane.owner='';
 };

 // Close a completed worker tab, but retain a normal conversation path so a
 // later non-temporary review can reopen and reuse it. Temporary chats have no path.
 const completeChatgptLane=lane=>{
  try{lane.tab?.close?.();}catch(_){}
  lane.tab=null;
  lane.owner='';
 };

 const launchChatgptWorker=(review,reason)=>{
  const {token,lane}=review;
  try{
   const key=wpiChatgptJobKey(lane.id);
   const job=GM_getValue(key,null);
   if(job?.token!==token)return false;
   const owner=token+'-'+Math.random().toString(36).slice(2,10);
   GM_setValue(key,{...job,workerOwner:owner});
   closeChatgptLane(lane);
   lane.owner=owner;
   review.workerOwner=owner;
   review.launches++;
   review.launchedAt=Date.now();
   saveChatgptReview(review);
   const url='https://chatgpt.com'+(wpiConversationPath(job.conversationPath)||'/')+'?wpi_worker=1&wpi_job='+encodeURIComponent(token)+
    '&wpi_attempt='+Number(job.retries||0)+'&wpi_owner='+encodeURIComponent(owner)+'&wpi_lane='+encodeURIComponent(lane.id);
   wpiDiag('worker-launch',{reason,active:false,foreground:false},token);
   lane.tab=GM_openInTab(url,{active:false,insert:true,setParent:true});
   return true;
  }catch(e){
   wpiDiag('worker-launch-failed',{errorName:String(e?.name||'Error')},token);
   note('Kunde inte öppna ChatGPT-flik: '+String(e.message||e));
   return false;
  }
 };

 el('chatgpt-top').onclick=()=>startChatgptReview();
 function startChatgptReview(expectedPlaceId,fromMap=false,mapStartedAt,prepared=null,options={}){
  const pastedText=String(options.pastedText||'').trim();
  const purpose=pastedText?'pasted-text':'review';
  if(startingMapReview&&!expectedPlaceId){if(pastedText)note('Vänta tills startkön är klar.');return;}
  const startedAt=Date.now();
  wpiUnlockAudio();
  let review;
  try{
   const aiContext=prepared||freshAiContextFromSelection();
   const placeId=String(aiContext.place.id);
   if(expectedPlaceId&&placeId!==expectedPlaceId)throw Error('WME har bytt plats. Starta granskningen igen från listan.');
   if(prepared&&!prepared.background&&selectedVenueId()!==placeId)throw Error('WME har bytt plats. Starta granskningen igen från listan.');
   const previousMapReview=pastedText?null:mapGptReviews.get(placeId);
   // Tolkning av inklistrad text och vanlig granskning räknas var för sig (0.18.4).
   const samePurpose=job=>(job.purpose||'review')===purpose;
   const previousReady=[...chatgptReviews.values()].find(job=>job.placeId===placeId&&job.state==='ready'&&samePurpose(job));
   if([...chatgptReviews.values()].some(job=>job.placeId===placeId&&chatgptIsActive(job)&&samePurpose(job))||
      (!fromMap&&!pastedText&&(previousReady||mapReviewNeedsAttention(previousMapReview)))){
    note(pastedText?'ChatGPT tolkar redan text för den här platsen.':'Det finns redan en GPT-granskning för den här platsen.');
    return;
   }
   const occupied=new Set([...chatgptReviews.values()].filter(chatgptIsActive).map(job=>job.lane));
   const freeLanes=chatgptLanes.filter(candidate=>!occupied.has(candidate));
   const lane=freeLanes.find(candidate=>candidate.path&&candidate.tab&&!candidate.tab.closed)||freeLanes[0];
   if(!lane){
    note(`Alla ${CHATGPT_MAX_CONCURRENT} GPT-granskningar pågår. Starta nästa när en är klar.`);
    return;
   }
   if(!prepared)paint();
   // I bakgrunden (0.18.19) gäller panelens laddardata och Officiell butikssida den plats som
   // användaren har öppen, inte platsen som granskas.
   const chargingData=!isChargingStation(aiContext)?null:aiContext.background?chargingDataForVenue(aiContext.place?.id):currentChargingData();
   const wmeValues=snapshotWmeValues(aiContext,chargingData);
   const basePrompt=pastedText?pastedTextPrompt(aiContext,pastedText):aiPrompt(aiContext,aiContext.background?'':sourceHintValue(),chargingData,true);
   const token=crypto.randomUUID?.()||(Date.now().toString(36)+'-'+Math.random().toString(36).slice(2));
   const conversationMarker='WPI-JOB-'+token;
   const prompt=(pastedText?'Tolka endast texten i denna fråga och bortse från tidigare platsuppgifter.\n\n':
    'Granska endast platsen i denna fråga. Använd källor för denna plats och bortse från tidigare platsuppgifter.\n\n')+
    basePrompt+'\n\nIntern körningsreferens (utelämna från svaret): '+conversationMarker;
   const temporary=temporaryChatsEnabled();
   const conversationPath=temporary?'':lane.path;
   const reuse=!temporary&&!!(conversationPath&&lane.tab&&!lane.tab.closed&&lane.owner);
   const createdAt=Date.now();
   review={token,lane,placeId,placeName:String(aiContext.place.name||placeId),wmeValues,temporary,
    createdAt,startedAt,mapStartedAt,state:'running',launches:0,launchedAt:createdAt,workerOwner:reuse?lane.owner:'',
    ...(pastedText?{purpose,target:'manual'}:{})};
   if(fromMap){
    const place=aiContext.place;
    review.mapRow={
     venue:{id:placeId,name:review.placeName,geometry:place.geometry,modificationData:place.modificationData},
     status:mapStatusForVenue(place)
    };
   }
   chatgptReviews.set(token,review);
   if(!pastedText)mapGptReviews.set(placeId,review);
   saveChatgptReview(review);
   watchChatgptJob(review);
   // Plats-ID och WME-namn gör att loggen kan kopplas till rätt plats vid analys.
   wpiDiag('request-created',{placeId,place:review.placeName.slice(0,80),googlePlace:aiContext.googlePlaceState||'',promptChars:prompt.length,foreground:false,reuse,
    ...(chargingData?{chargingLists:chargingListCounts(chargingData),chargingOperator:chargingOperatorDiag(aiContext,chargingData)}:{}),...(pastedText?{purpose}:{})},token);
   GM_setValue(wpiChatgptJobKey(lane.id),{token,prompt,placeId,conversationMarker,createdAt,temporary,
    conversationPath,workerOwner:review.workerOwner});
   // Frågan är sparad, men fliken öppnas först när inget Gemini-jobb arbetar.
   const held=!reuse&&geminiChatBusy(review);
   if(held){
    review.held=true;
    saveChatgptReview(review);
    wpiDiag('gpt-held-for-gemini',{mode:wpiGptStartMode()},token);
   }
   if(reuse||held||launchChatgptWorker(review,'granskning i bakgrunden')){
    if(previousReady)finishChatgptReview(previousReady,'cancelled');
    note(pastedText?(held?'ChatGPT tolkar texten när Gemini är klar.':'ChatGPT tolkar den inklistrade texten…'):held?'GPT startar när Gemini är klar.':'ChatGPT arbetar i bakgrunden.');
    showChatgptReviews();
    showChatgptPlaces();
    if(fromMap&&document.getElementById('wpi-map-status-overlay'))renderMapStatus();
    else updateMapGptStatus();
    return review;
   }
   if(previousReady&&previousMapReview&&!pastedText)mapGptReviews.set(placeId,previousMapReview);
   finishChatgptReview(review,'error');
  }catch(e){
   if(review)finishChatgptReview(review,'error');
   note('Kunde inte starta ChatGPT: '+String(e.message||e));
  }
 }

 el('chatgpt-end-session').onclick=()=>{
  for(const review of chatgptReviews.values()){
   if(['running','waiting'].includes(review.state))finishChatgptReview(review,'cancelled');
  }
  for(const lane of chatgptLanes)closeChatgptLane(lane);
  note('GPT-sessionerna avslutades. Färdiga svar kan fortfarande visas när du väljer platsen.');
 };
 function chatgptWebsiteCandidate(context){
  const website=aiForSource(context,'chatgpt')?.checks.find(check=>fieldKey(check.field)==='website');
  if(!website||!['SAKNAS I WME','AVVIKER'].includes(website.status)||!has(website.suggestedValue))return '';
  return safeUrl(website.suggestedValue)?.href||'';
 }

 function geminiStoreAddressForReview(place,providerHouseNumber,existingWebsite,chatgptSourceUrl){
  const houseNumber=place.houseNumber||providerHouseNumber;
  const hasAddress=place.street&&houseNumber&&place.city;
  if(!hasAddress&&!existingWebsite&&!providerHouseNumber&&!chatgptSourceUrl)return null;
  return {...place,houseNumber,providerHouseNumber};
 }

 function geminiProviderHouseNumber(place,street){
  if(!street)return '';
  const streetPattern=street.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const pattern=new RegExp('(?:^|[,\\n])\\s*'+streetPattern+'\\s+(\\d+\\s*[a-zåäö]?)(?=\\s*[,\\n]|$)','iu');
  const values=providerDisplayValues(place).filter(value=>norm(value.split(/[,\n]/)[0])===norm(place.name));
  const numbers=[...new Set(values.map(value=>value.match(pattern)?.[1]?.replace(/\s+/g,'').toUpperCase()).filter(Boolean))];
  return numbers.length===1?numbers[0]:'';
 }

 const GEMINI_MAX_CONCURRENT=CHATGPT_MAX_CONCURRENT;
 const geminiReviews=new Map();
 // Sant när GPT-flikar ska vänta på Gemini. Standard: tills alla planerade Gemini-frågor är
 // mottagna. "Efter Geminis svar": så länge ett Gemini-jobb i webbchatten står i kö eller arbetar.
 // Plats för plats: GPT-jobbet väntar bara på sin egen plats Gemini-fråga, och på att ingen
 // Gemini-flik just då klickar och skickar.
 const geminiChatBusy=gptReview=>{
  const mode=wpiGptStartMode();
  const statusOf=job=>{try{return GM_getValue('wpi-gemini-'+job.token+'-status',null);}catch(_){return null;}};
  return [...geminiReviews.values()].some(job=>{
   if(job.state!=='running'||job.transport==='gemini-web-streamgenerate')return false;
   if(mode==='per-place'&&gptReview){
    const status=statusOf(job);
    if(status?.composerBusyAt&&Date.now()-Number(status.composerBusyAt)<30000)return true;
    if(String(job.placeId)!==String(gptReview.placeId))return false;
    return !!job.queued||!status?.reviewAcceptedAt;
   }
   if(mode==='after-answer'||job.queued)return true;
   return !statusOf(job)?.reviewAcceptedAt;
  });
 };
 const geminiSessionKey='wpi-gemini-review-tokens';
 let preparingGemini=false;
 // queueing: platsen läggs bara i kartans startkö. Att Gemini just förbereder en annan
 // plats spärrar inte, eftersom kön startar platserna en i taget.
 function geminiStartBlock(placeId,fromMap=false,queueing=false,purpose='review'){
  if(preparingGemini&&!queueing)return 'Gemini förbereder en granskning';
  // Tolkning av inklistrad text och vanlig granskning stoppar inte varandra (0.18.4).
  const samePurpose=job=>(job.purpose||'review')===purpose;
  if(purpose==='pasted-text'&&[...geminiReviews.values()].some(job=>job.placeId===placeId&&samePurpose(job)&&job.state==='running')){
   return 'Gemini tolkar redan text för platsen';
  }
  if(purpose!=='pasted-text'&&[...geminiReviews.values()].some(job=>job.placeId===placeId&&samePurpose(job)&&(job.state==='running'||!fromMap))){
   return 'Gemini arbetar eller har ett svar att öppna för platsen';
  }
  if([...geminiReviews.values()].filter(job=>job.state==='running').length>=GEMINI_MAX_CONCURRENT)return `Alla ${GEMINI_MAX_CONCURRENT} Gemini-granskningar pågår`;
  return '';
 }
 function rememberGeminiReviews(){
  try{sessionStorage.setItem(geminiSessionKey,JSON.stringify([...geminiReviews.keys()]));}catch(_){}
 }
 function saveGeminiReview(review){
  const {tab,fetching,importing,listeners,lastWakeAt,prepared,...data}=review;
  GM_setValue('wpi-gemini-'+review.token+'-active',data);
 }
 function openGeminiReviewTab(review){
  review.queued=false;
  review.openedAt=Date.now();
  saveGeminiReview(review);
  try{
   const url='https://gemini.google.com/app?wpi_worker=1&wpi_job='+review.token;
   review.tab=GM_openInTab(url,{active:false,insert:true,setParent:true});
   wpiDiag('gemini-tab-opened',{queueMs:review.openedAt-(review.requeuedAt||review.createdAt),
    ...(review.searchRetry?{retry:true}:{})},review.token);
  }catch(error){
   clearGeminiReview(review.token,'error','Gemini-fliken kunde inte öppnas. '+String(error?.message||error));
  }
 }
 // Plats för plats: släpp GPT-jobb vars Gemini-fråga är mottagen och publicera räknaren
 // innan nästa Gemini-flik öppnas. Den nya fliken väntar då med sina klick tills ChatGPT
 // har skickat sin fråga, även om WME-flikens timer går långsamt.
 function releaseEligibleGpt(){
  if(wpiGptStartMode()!=='per-place')return;
  try{
   for(const gpt of chatgptReviews.values())if(gpt.held)pollChatgptAnswer(gpt);
   publishGptStartups();
  }catch(_){}
 }
 // Antal GPT-jobb vars flik har öppnats men ännu inte skickat sin fråga.
 function countGptStartups(){
  let count=0;
  for(const review of chatgptReviews.values()){
   if(!['running','waiting'].includes(review.state)||review.held)continue;
   let job=null;
   try{job=GM_getValue(wpiChatgptJobKey(review.lane.id),null);}catch(_){}
   if(job?.token===review.token&&!job.submittedAt)count++;
  }
  return count;
 }
 function launchNextGeminiReview(){
  const running=[...geminiReviews.values()].filter(job=>job.state==='running'&&job.transport!=='gemini-web-streamgenerate');
  const next=running.find(job=>job.queued);
  if(!next)return;
  // Plats för plats: nästa Gemini-flik öppnas först när föregående Gemini-fråga är mottagen
  // och ingen ChatGPT-flik startar. Då klickar Gemini direkt på en nyladdad sida och laddar
  // inte samtidigt som ChatGPT. I 0.17.26–0.17.27 öppnades fliken tidigare, väntade 13–17 s
  // på GPT och fick laddas om före klicket.
  if(wpiGptStartMode()==='per-place'){
   releaseEligibleGpt();
   if(running.some(job=>!job.queued&&!GM_getValue('wpi-gemini-'+job.token+'-status',null)?.reviewAcceptedAt&&
      Date.now()-(job.openedAt||job.createdAt)<60000))return;
   if(countGptStartups()>0)return;
  }
  // Flikarna hålls isär av egna tokennycklar, composer-låset, textkontrollen efter
  // sändning och plats-ID-kontrollen. Nästa plats får därför starta så snart föregående
  // första fråga är bekräftat mottagen i en bekräftad tillfällig chatt med lås. I övriga
  // lägen, och i 0.17.9-flödet, gäller den tidigare gränsen på 35 sekunder.
  if(running.some(job=>{
   if(job.queued)return false;
   const status=GM_getValue('wpi-gemini-'+job.token+'-status',null);
   // Nästa flik öppnas först när föregående fråga är mottagen (0.17.31; förut redan när
   // sändningen började). En flik som öppnas tidigare får vänta på låset, och Geminis klick
   // på tillfällig chatt lyckas bara på en nyss laddad sida: 132 av 132 inom 3 s efter att
   // WPI startat i fliken, 0 av 38 efter 10 s eller mer. Gränsen på 60 s finns bara för att
   // en flik som hängt sig inte ska stoppa kön för alltid.
   if(status?.reviewAcceptedAt)return false;
   if(job.flow!=='two-0179'&&status?.firstAcceptedAt&&status.temporaryConfirmed&&status.locks)return false;
   if(job.flow!=='two-0179'&&status?.locks&&!status.firstAcceptedAt&&
      Date.now()-(job.openedAt||job.createdAt)>=60000)return false;
   return !(status?.discoverySentAt&&Date.now()-status.discoverySentAt>=35000);
  }))return;
  openGeminiReviewTab(next);
  refreshGeminiMap(next);
 }
 // När Gemini slutat ta emot klick stoppas köade jobb och jobb utan mottagen fråga.
 // Jobb som redan fått en fråga mottagen får fortsätta. Nya starter prövas på nytt.
 // Samma stopp används när Gemini nått sin användningsgräns (0.18.1).
 function stopUnsentGeminiReviews(signal,notice=WPI_GEMINI_IGNORED_MESSAGE,event='gemini-stopped-unresponsive'){
  stopMapBatchFor('Gemini',notice);
  const message='Ingen fråga skickades. '+notice;
  let stopped=0;
  for(const job of [...geminiReviews.values()]){
   if(job.state!=='running'||job.transport==='gemini-web-streamgenerate')continue;
   // Jobbet som såg gränsen avslutas av sitt eget felbesked.
   if(event!=='gemini-stopped-unresponsive'&&job.token===signal?.token)continue;
   const status=GM_getValue('wpi-gemini-'+job.token+'-status',null);
   if(!job.queued&&status?.firstAcceptedAt)continue;
   wpiDiag(event,{queued:!!job.queued,streak:signal?.streak},job.token);
   clearGeminiReview(job.token,'error',message);
   stopped++;
  }
  if(stopped||event!=='gemini-stopped-unresponsive'){note(notice);mapGptMessage(notice);}
 }
 try{
  GM_addValueChangeListener(WPI_GEMINI_IGNORED_KEY,(_key,_old,value)=>{
   if(value?.stop&&Date.now()-Number(value.at)<10000)stopUnsentGeminiReviews(value);
  });
  GM_addValueChangeListener(WPI_GEMINI_LIMIT_KEY,(_key,_old,value)=>{
   if(value&&Date.now()-Number(value.at)<10000)
    stopUnsentGeminiReviews(value,WPI_GEMINI_LIMIT_MESSAGE,'gemini-stopped-usage-limit');
  });
 }catch(_){}
 function watchGeminiReview(review){
  if(review.listeners||typeof GM_addValueChangeListener!=='function')return;
  review.listeners=[];
  const changed=(_key,_old,value)=>{
   if(!value||geminiReviews.get(review.token)!==review||review.queued)return;
   pollGeminiReview(review);
   releaseEligibleGpt();
   launchNextGeminiReview();
  };
  for(const suffix of ['status','answer']){
   try{review.listeners.push(GM_addValueChangeListener('wpi-gemini-'+review.token+'-'+suffix,changed));}catch(_){}
  }
 }
 function refreshGeminiMap(review){
  if(review.mapRow&&document.getElementById('wpi-map-status-overlay'))renderMapStatus();
  else updateMapGptStatus();
 }

 // En fråga är standard sedan 0.17.21: 10–15 s snabbare per plats med samma resultat i testet.
 function geminiFlow(){
  let value='one';
  try{value=GM_getValue(WPI_GEMINI_FLOW_KEY,'one');}catch(_){}
  return ['two','one','two-0179'].includes(value)?value:'one';
 }
 function syncGeminiFault(){
  let value=0;
  try{value=Math.max(0,Math.min(2,Number(GM_getValue(WPI_GEMINI_FAULT_KEY,0))||0));}catch(_){}
  const select=el('gemini-fault');
  if(select&&select.value!==String(value))select.value=String(value);
 }
 el('gemini-flow').value=geminiFlow();
 el('gpt-start').value=wpiGptStartMode();
 el('gpt-start').onchange=()=>{
  GM_setValue(WPI_GPT_START_KEY,el('gpt-start').value);
  note('GPT-start: '+el('gpt-start').selectedOptions[0].textContent+'. Gäller även GPT-jobb som väntar.');
 };
 el('gemini-flow').onchange=()=>{
  GM_setValue(WPI_GEMINI_FLOW_KEY,el('gemini-flow').value);
  note('Gemini-flöde: '+el('gemini-flow').selectedOptions[0].textContent+'. Gäller nästa granskning.');
 };
 syncGeminiFault();
 el('gemini-fault').onchange=()=>{
  const value=Number(el('gemini-fault').value)||0;
  GM_setValue(WPI_GEMINI_FAULT_KEY,value);
  note(value?'Nästa Gemini-flik hoppar över '+value+' klick på Skicka.':'Felinjektion avstängd.');
 };
 el('gemini-top').onclick=()=>startGeminiReview(false);
 // Fältet Officiell butikssida (0.18.1): en adress utan https:// får det tillagt och http
 // blir https. GPT visar webbplatser utan https://www, och i 0.18.0 stoppade en sådan
 // inklistrad adress Gemini-starten med ett kort engelskt felbesked.
 function sourceHintValue(strict=false){
  const raw=String(el('source-hint')?.value||'').trim();
  if(!raw)return '';
  const withScheme=/^https?:\/\//i.test(raw)?raw.replace(/^http:/i,'https:'):
   /^[a-z][a-z0-9+.-]*:/i.test(raw)?raw:'https://'+raw.replace(/^\/+/,'');
  try{
   const url=new URL(withScheme);
   if(url.protocol==='https:'&&!url.username&&!url.password&&/\.[a-z]{2,}$/i.test(url.hostname))return url.href;
  }catch(_){}
  if(strict)throw Error(WPI_SOURCE_HINT_MESSAGE);
  return raw;
 }
 async function startGeminiReview(legacy,expectedPlaceId='',mapStartedAt,prepared=null,options={}){
  // Den äldre frågan (direktanrop utan bekräftad tillfällig chatt) togs bort i 0.17.31.
  if(legacy)throw Error('Gemini: äldre fråga finns inte längre.');
  if(startingMapReview&&!expectedPlaceId){if(options.pastedText)note('Vänta tills startkön är klar.');return;}
  const pastedText=String(options.pastedText||'').trim();
  const purpose=pastedText?'pasted-text':'review';
  const blocked=geminiStartBlock(expectedPlaceId||selectedVenueId(),!!expectedPlaceId,false,purpose);
  if(blocked){note(blocked);return;}
  preparingGemini=true;
  const startedAt=Date.now();
  wpiUnlockAudio();
  let token;
  try{
   const aiContext=prepared||freshAiContextFromSelection();
   if(expectedPlaceId&&String(aiContext.place.id)!==expectedPlaceId)throw Error('WME har bytt plats. Starta igen från listan.');
   if(!prepared)paint();
   const hint=pastedText||aiContext.background?'':sourceHintValue(true);
   const sourceText=legacy||pastedText||aiContext.background?'':el('source-text').value.trim().slice(0,14000);
   if(sourceText&&!/^https:\/\//i.test(hint))throw Error('Ange HTTPS-adressen som den inklistrade källtexten kommer från.');
   const chargingData=!isChargingStation(aiContext)?null:aiContext.background?chargingDataForVenue(aiContext.place?.id):currentChargingData();
   const wmeValues=snapshotWmeValues(aiContext,chargingData);
   const searchPlace={
    name:aiContext.place.name,
    street:currentAddressText('street',aiContext,false),
    houseNumber:currentAddressText('houseNumber',aiContext,false),
    city:currentAddressText('city',aiContext,false)
   };
   // one = en fråga (standard), two = faktasökning + följdfråga, two-0179 = 0.17.9:s frågor och startgräns.
   // Inklistrad text tolkas alltid med en fråga (0.18.4).
   const flow=legacy?'legacy':pastedText?'one':geminiFlow();
   const prompt=legacy
    ?aiPrompt(aiContext,hint,chargingData,false,{legacyServices:true})
    :pastedText?pastedTextPrompt(aiContext,pastedText)
    :geminiDirectPrompt(aiContext,hint,chargingData,flow==='one'?{mode:'single',searchPlace}:{});
   const followupPrompt=flow==='two'?geminiDirectPrompt(aiContext,hint,chargingData,{mode:'followup'}):'';
   const retryPrompt=legacy?'':pastedText?prompt:aiPrompt(aiContext,hint,chargingData);
   const discoveryPrompt=legacy||flow==='one'?'':geminiDiscoveryPrompt(aiContext,hint,searchPlace);
   const providerHouseNumber=!legacy&&!hint&&!pastedText&&!searchPlace.houseNumber
    ?geminiProviderHouseNumber(aiContext.place,searchPlace.street):'';
   const existingWebsite=safeUrl(aiContext.place.url);
   const chatgptSourceUrl='';
   const storeAddress=null;
   // Den direkta Gemini-frågan söker och granskar i samma anrop. Separat källsökning
   // och hämtning används inte, eftersom den gav extra väntetid och kunde tappa filialen.
   const sourcePrompt='';
   token=crypto.randomUUID().replaceAll('-','');
   const placeId=String(aiContext.place.id);

   startReviewTimer(legacy?'Gemini äldre fråga':pastedText?'Gemini tolkar text':'Gemini',token,startedAt);
   const transport=legacy?'gemini-web-streamgenerate':'gemini-web-chat';
   wpiDiag('gemini-request-created',{placeId,place:String(aiContext.place.name||placeId).slice(0,80),googlePlace:aiContext.googlePlaceState||'',
    sourceSearch:!!sourcePrompt,sourceHint:!!hint,legacy,transport,flow,
    ...(chargingData?{chargingLists:chargingListCounts(chargingData),chargingOperator:chargingOperatorDiag(aiContext,chargingData)}:{}),...(pastedText?{purpose,chars:pastedText.length}:{})},token);
   let sourceEvidence;
   if(hint&&!legacy){
    const sourceUrl=new URL(hint);
    if(sourceUrl.protocol!=='https:'||sourceUrl.username||sourceUrl.password)throw Error('Ange en HTTPS-länk till den officiella sidan.');
    if(sourceText){
     sourceEvidence=[{url:sourceUrl.href,text:sourceText}];
     wpiDiag('gemini-source-pasted',{chars:sourceText.length},token);
    }else{
     note('WPI hämtar källsidan från WME-fliken…');
     wpiDiag('gemini-source-fetch-start',{},token);
     try{
      sourceEvidence=await geminiSourcePages(sourceUrl,token,searchPlace);
     }catch(e){
      wpiDiag('gemini-source-fetch-failed',{},token);
      throw Error('Källhämtning: '+String(e.message||e)+' Öppna sidan eller klistra in källtexten under Officiell butikssida.');
     }
     wpiDiag('gemini-source-fetch-success',{pages:sourceEvidence.length,chars:sourceEvidence.reduce((sum,page)=>sum+page.text.length,0)},token);
    }
   }
   if(!aiContext.background&&selectedVenueId()!==placeId)throw Error('Platsen ändrades under källhämtningen. Starta granskningen igen.');
   const base='wpi-gemini-'+token;
   const temporary=temporaryChatsEnabled();
   GM_setValue(base+'-job',{
    token,prompt,discoveryPrompt,followupPrompt,retryPrompt,sourcePrompt,sourceHint:hint,sourceEvidence,storeAddress,chatgptSourceUrl,sourceTextPasted:!!sourceText,transport,temporary,flow,purpose,
    searchName:String(aiContext.place.name||''),searchCity:String(searchPlace.city||''),
    ...geminiManualHouseNumberEvidence(sourceText,searchPlace,sourceEvidence?.[0]?.url),
    existingSourceUrl:storeAddress?existingWebsite?.href||'':'',placeId
   });
   const {place}=aiContext;
   const previousReady=[...geminiReviews.values()].find(job=>job.placeId===placeId&&job.state==='ready'&&(job.purpose||'review')===purpose);
   const review={token,placeId,placeName:String(place.name||placeId),wmeValues,temporary,transport,flow,queued:!legacy,createdAt:Date.now(),mapStartedAt,state:'running',
    ...(pastedText?{purpose,target:'manual',pastedText}:{})};
   if(expectedPlaceId)review.mapRow={
    venue:{id:placeId,name:review.placeName,geometry:place.geometry,modificationData:place.modificationData},
    status:mapStatusForVenue(place)
   };
   geminiReviews.set(token,review);
   saveGeminiReview(review);
   rememberGeminiReviews();
   if(!pastedText)mapGeminiReviews.set(placeId,review);
   watchGeminiReview(review);
   showChatgptPlaces();
   if(legacy)openGeminiReviewTab(review);
   else launchNextGeminiReview();
   if(review.state==='error'){note(review.message);return;}
   if(previousReady)clearGeminiReview(previousReady.token,'cancelled');
   refreshGeminiMap(review);
   if(review.queued)wpiDiag('gemini-queued',{},token);
   note(pastedText?'Gemini tolkar den inklistrade texten…':review.queued?'Gemini står i kö för '+review.placeName+'.':legacy?'Gemini kör den äldre frågan i ett direktanrop.':'Gemini granskar platsen i den vanliga webbchatten.');
   return review;
  }catch(e){
   if(token){
    const failed=geminiReviews.get(token);
    if(failed&&mapGeminiReviews.get(failed.placeId)?.state!=='ready')mapGeminiReviews.set(failed.placeId,failed);
    clearGeminiReview(token,'error',String(e.message||e));
   }
   note('Kunde inte starta Gemini: '+String(e.message||e));
   if(expectedPlaceId)mapGptMessage('Kunde inte starta Gemini: '+String(e.message||e));
  }finally{
   preparingGemini=false;
   updateMapGptStatus();
  }
 }
 const saveChatgptReview=review=>{
  const {lane,listeners,lastStatus,...data}=review;
  GM_setValue(chatgptActivePrefix+review.token,{...data,laneId:lane.id});
 };

 const stopWatchingChatgptReview=review=>{
  for(const id of review.listeners||[]){try{GM_removeValueChangeListener(id);}catch(_){}}
  review.listeners=[];
  const {token,lane}=review;
  try{
   const key=wpiChatgptJobKey(lane.id);
   if(GM_getValue(key,null)?.token===token)GM_deleteValue(key);
   GM_deleteValue('wpi-chatgpt-prompt-'+token+'-status');
   GM_deleteValue('wpi-chatgpt-prompt-'+token+'-answer');
  }catch(_){}
 };

 // 0.18.46: byte till den andra AI-tjänsten. När bara en tjänst används och den misslyckas,
 // eller svaret är svagt (sökningen misslyckades, inga källor eller inget verifierat fält),
 // ställs platsen i startkön för den andra tjänsten. En gång per plats och session, och bara om
 // den andra tjänsten inte redan granskar eller har granskat platsen. Kör man båda finns redan
 // ett andra svar. Inklistrad text har en egen regel (0.18.4). Vid full kapacitet väntar bytet
 // på en ledig plats i högst 15 minuter. Ingen text ur frågan eller svaret loggas.
 const aiFallbackDone=new Set();
 const aiFallbackPending=[];
 const aiServiceName=key=>key==='gpt'?'GPT':'Gemini';
 const aiFallbackReasonText={'error':'misslyckades','search-failed':'kunde inte söka på webben','no-sources':'gav inga källor','nothing-verified':'verifierade inget fält'};
 function aiWeakAnswerReason(result,{noSources=false,searchFailed=false}={}){
  const stats=wpiAnswerStats(result);
  if(searchFailed||geminiSaysSearchFailed(String(result?.summary||'')))return 'search-failed';
  if(noSources||!stats.sources)return 'no-sources';
  if(!(stats.OK+stats.SA+stats.AV))return 'nothing-verified';
  return '';
 }
 function queueAiFallback(review,from,reason){
  try{
   if(!review||review.purpose==='pasted-text'||!wpiAiFallbackEnabled())return false;
   const id=String(review.placeId||'');
   if(!id||aiFallbackDone.has(id))return false;
   const to=from==='gpt'?'gemini':'gpt';
   const other=to==='gpt'?mapGptReviews.get(id):mapGeminiReviews.get(id);
   if(other||mapStartPending(id,aiServiceName(to))||mapBatchPending(id,aiServiceName(to)))return false;
   aiFallbackDone.add(id);
   const name=String(review.placeName||id);
   aiFallbackPending.push({id,mode:to,from,reason,name,at:Date.now()});
   wpiDiag('ai-fallback-queued',{from,to,reason},review.token);
   const text=`${name} – ${aiServiceName(from)} ${aiFallbackReasonText[reason]||'misslyckades'}. ${aiServiceName(to)} tar över.`;
   mapGptMessage(text);
   if(String(current?.place?.id||'')===id)note(text);
   setTimeout(pumpAiFallbacks,0);
   return true;
  }catch(_){return false;}
 }
 function pumpAiFallbacks(){
  for(const item of [...aiFallbackPending]){
   const blocked=mapReviewBlock(item.id,item.mode,true);
   if(blocked&&mapBatchCapacityBlock(blocked)&&Date.now()-item.at<15*60*1000)continue;
   aiFallbackPending.splice(aiFallbackPending.indexOf(item),1);
   if(blocked){
    wpiDiag('ai-fallback-skipped',{from:item.from,to:item.mode,capacity:mapBatchCapacityBlock(blocked)});
    mapGptMessage(item.name+' – '+aiServiceName(item.mode)+' kunde inte ta över: '+blocked);
    continue;
   }
   mapStartQueue.push({id:item.id,mode:item.mode,name:item.name,queuedAt:Date.now(),fallbackFrom:item.from});
   wpiDiag('map-start-queued',{queue:mapStartItems().length,fallback:true});
   updateMapGptStatus();
   updateMapGeminiStatus();
   ensureMapStartRun();
  }
 }

 const finishChatgptReview=(review,state)=>{
  if(['running','waiting'].includes(review.state))stopWatchingChatgptReview(review);
  review.state=state;
  review.finishedAt??=Date.now();
  try{GM_deleteValue(chatgptActivePrefix+review.token);}catch(_){}
  wpiDiag('session-cleared',{state},review.token);
  const finished=[...chatgptReviews.values()].filter(job=>['done','error','cancelled'].includes(job.state));
  for(const old of finished.filter(job=>!mapReviewNeedsAttention(job)).slice(0,-CHATGPT_MAX_CONCURRENT))chatgptReviews.delete(old.token);
  showChatgptReviews();
  showChatgptPlaces();
  if(review.mapRow&&document.getElementById('wpi-map-status-overlay'))renderMapStatus();
  else updateMapGptStatus();
  if(state==='error')try{queueAiFallback(review,'gpt','error');}catch(_){}
 };

 // Samma stopp används när ChatGPT nått sin användningsgräns (0.18.1).
 const stopUnsentChatgptReviews=(notice=WPI_CHATGPT_LOGGED_OUT_MESSAGE,event='gpt-stopped-logged-out')=>{
  stopMapBatchFor('GPT',notice);
  let stopped=0;
  for(const review of [...chatgptReviews.values()]){
   if(!['running','waiting'].includes(review.state))continue;
   const job=GM_getValue(wpiChatgptJobKey(review.lane.id),null);
   if(!review.held&&job?.token===review.token&&job.submittedAt)continue;
   wpiDiag(event,{held:!!review.held},review.token);
   review.message=notice;
   finishChatgptReview(review,'error');
   stopped++;
  }
  if(stopped||event!=='gpt-stopped-logged-out'){note(notice);mapGptMessage(notice);}
 };
 try{
  GM_addValueChangeListener(WPI_CHATGPT_LOGGED_OUT_KEY,(_key,_old,value)=>{
   if(value&&Date.now()-Number(value.at)<10000)stopUnsentChatgptReviews();
  });
  GM_addValueChangeListener(WPI_CHATGPT_LIMIT_KEY,(_key,_old,value)=>{
   if(value&&Date.now()-Number(value.at)<10000)stopUnsentChatgptReviews(WPI_CHATGPT_LIMIT_MESSAGE,'gpt-stopped-usage-limit');
  });
 }catch(_){}

 const pollChatgptAnswer=review=>{
  const {token,lane}=review;
  const selected=String(current?.place?.id||'')===review.placeId&&selectedVenueId()===review.placeId;
  if(review.state==='ready'){
   if(!selected||writingToWme)return;
   try{
    const beforeImport=snapshotWmeValues(current,null);
    const target=review.target||'chatgpt';
    importAiResultObject(review.result,target);
    review.saveCandidates=Object.entries(beforeImport).flatMap(([field,before])=>{
     const key=fieldKey(field);
     if(!key)return [];
     const proposal=proposalFor(current,key);
     return proposal?[{key,before,proposal:proposal.text}]:[];
    });
    (target==='manual'?manualResults:chatgptResults).set(review.placeId,current.ai);
    el('manual-import').open=false;
    wpiDiag('import-completed',{...(review.purpose?{purpose:review.purpose}:{}),...wpiAnswerStats(review.result)},token);
    finishChatgptReview(review,'done');
    note(target==='manual'?'Den inklistrade texten är tolkad. Förslagen visas i kolumnen Manuell.':'ChatGPT-svaret för '+review.placeName+' importerades.');
   }catch(e){
    review.message='ChatGPT-svaret kunde inte importeras. '+String(e.message||e);
    wpiDiag('import-failed',{phase:'import',errorName:String(e?.name||'Error')},token);
    finishChatgptReview(review,'error');
    note(review.placeName+' – '+review.message);
   }
   return;
  }
  if(!['running','waiting'].includes(review.state))return;
  if(review.held){
   if(geminiChatBusy(review)&&Date.now()-review.createdAt<5*60*1000)return;
   review.held=false;
   wpiDiag('gpt-released-after-gemini',{mode:wpiGptStartMode(),heldMs:Date.now()-review.createdAt,geminiBusy:geminiChatBusy(review)},token);
   if(!launchChatgptWorker(review,'Gemini är klar')){
    review.message='ChatGPT-fliken kunde inte öppnas';
    finishChatgptReview(review,'error');
   }
   updateMapGptStatus();
   return;
  }

  const key='wpi-chatgpt-prompt-'+token;
  let st,answer;
  try{
   st=GM_getValue(key+'-status',null);
   answer=GM_getValue(key+'-answer',null);
  }catch(_){return;}
  if(st?.workerOwner!==review.workerOwner)st=null;
  if(answer?.workerOwner!==review.workerOwner)answer=null;
  const now=Date.now();

  if(st && st.at!==review.lastStatus){
   review.lastStatus=st.at;
   // 0.18.46: tiden räknas från att frågan skickades, inte från att granskningen skapades.
   if(st.state==='sent'&&!review.sentAt){review.sentAt=st.at||now;saveChatgptReview(review);}
   wpiDiag('wme-observed-status',{state:st.state,message:String(st.message||'').slice(0,400),
    statusAgeMs:now-st.at,answerPresent:!!answer?.json},token);
   if(selected && st.state!=='error' && st.state!=='answer-ready')note('ChatGPT: '+st.message);
  }

  if(answer?.json){
   try{
    review.result=parseAi(String(answer.json),review.placeId,review.wmeValues);
    review.finishedAt=answer.copiedAt||now;
    review.state='ready';
    saveChatgptReview(review);
    // Kontrollen av svaga svar får aldrig stoppa mottagningen av svaret.
    try{
     const weak=review.purpose==='pasted-text'?'':aiWeakAnswerReason(review.result);
     if(weak){wpiDiag('ai-weak-answer',{service:'gpt',reason:weak},token);queueAiFallback(review,'gpt',weak);}
    }catch(_){}
    lane.path=review.temporary?'':(wpiConversationPath(answer.conversationPath)||lane.path);
    completeChatgptLane(lane);
    stopWatchingChatgptReview(review);
    showChatgptReviews();
    updateMapGptStatus();
    if(selected)pollChatgptAnswer(review);
   }catch(e){
    review.message='ChatGPT-svaret kunde inte läsas. '+String(e.message||e);
    wpiDiag('import-failed',{phase:'parse',errorName:String(e?.name||'Error')},token);
    stopWatchingChatgptReview(review);
    finishChatgptReview(review,'error');
    note(review.placeName+' – '+review.message);
   }
   return;
  }

  if(st?.state==='error'){
   review.message=String(st.message||'GPT-granskningen misslyckades');
   finishChatgptReview(review,'error');
   note('ChatGPT för '+review.placeName+': '+String(st.message||'okänt fel'));
   return;
  }
  // Fliken stängd utan svar. WME stänger själv bara flikar som är klara eller ersätts, och
  // sätter då lane.tab till null eller en ny flik. Ett svar som sparats precis före stängningen
  // hinner läsas under de 3 sekunderna.
  if(lane.tab?.closed&&lane.owner===review.workerOwner){
   review.tabClosedAt??=now;
   if(now-review.tabClosedAt>=3000){
    wpiDiag('gpt-tab-closed',{state:st?.state||'none',waitedMs:now-review.tabClosedAt},token);
    review.message=WPI_CHATGPT_TAB_CLOSED_MESSAGE;
    closeChatgptLane(lane);
    finishChatgptReview(review,'error');
    note(review.placeName+' – '+WPI_CHATGPT_TAB_CLOSED_MESSAGE);
    mapGptMessage(review.placeName+' – '+WPI_CHATGPT_TAB_CLOSED_MESSAGE);
    return;
   }
  }else if(review.tabClosedAt)delete review.tabClosedAt;
  // 0.18.46: 10 minuter från att frågan skickades. Före sändningen räknas från att fliken
  // öppnades, så att väntan på Gemini inte äter av tiden. Förut räknades från att
  // granskningen skapades, inklusive väntan på Gemini (median 41 s, som mest 9 min).
  const limitFrom=review.sentAt||review.launchedAt||review.createdAt;
  if(now-limitFrom>=10*60*1000){
   wpiDiag('review-time-limit',{state:st?.state||'none',from:review.sentAt?'sent':review.launchedAt?'launched':'created'},token);
   review.message='GPT stoppades efter 10 minuter utan komplett svar';
   closeChatgptLane(lane);
   finishChatgptReview(review,'error');
   note('GPT-granskningen för '+review.placeName+' stoppades efter 10 minuter utan komplett svar.');
   return;
  }
  if(['sent','awaiting-view','answer-ready'].includes(st?.state)){
   review.state='waiting';
   return;
  }
  const lastActivity=Math.max(st?.at||0,review.launchedAt);
  const timeout=!st?(review.launches?40000:7000):({loading:35000,working:45000}[st.state]??Infinity);
  if(now-lastActivity>timeout){
   wpiDiag('watchdog-timeout',{launches:review.launches,state:st?.state||'none'},token);
   if(review.launches<2 && launchChatgptWorker(review,'ingen kvittens eller start fastnade')){
    note('ChatGPT-fliken för '+review.placeName+' öppnas på nytt.');
   }else{
    review.message='GPT-fliken svarade inte';
    finishChatgptReview(review,'error');
    note('ChatGPT-fliken för '+review.placeName+' svarar inte.');
   }
  }
 };

 // Pending answers belong to the WME tab that started them, even after a reload.
 try{
  for(const key of GM_listValues().filter(key=>key.startsWith(chatgptActivePrefix))){
   const data=GM_getValue(key,null);
   const lane=chatgptLanes.find(candidate=>candidate.id===data?.laneId);
   if(!lane||!data.token)continue;
   const review={...data,lane};
   chatgptReviews.set(review.token,review);
   if(review.purpose!=='pasted-text')mapGptReviews.set(review.placeId,review);
   if(review.state!=='ready')watchChatgptJob(review);
  }
 }catch(_){}
 const gptStartingOwnKey=WPI_GPT_STARTING_KEY+':'+wpiDiagId;
 // Räknare från stängda eller kraschade WME-flikar rensas vid start.
 try{
  for(const key of GM_listValues()){
   if(key!==WPI_GPT_STARTING_KEY&&!key.startsWith(WPI_GPT_STARTING_KEY+':'))continue;
   const value=GM_getValue(key,null);
   if(!value||Date.now()-Number(value.at)>10*60*1000)GM_deleteValue(key);
  }
 }catch(_){}
 window.addEventListener('pagehide',()=>{try{GM_deleteValue(gptStartingOwnKey);}catch(_){}});
 let gptStartingPublishedCount=0,gptStartingPublishedAt=0;
 const publishGptStartups=()=>{
  let count=0;
  for(const review of chatgptReviews.values()){
   if(!['running','waiting'].includes(review.state)||review.held)continue;
   let job=null;
   try{job=GM_getValue(wpiChatgptJobKey(review.lane.id),null);}catch(_){}
   if(job?.token===review.token&&!job.submittedAt)count++;
  }
  if(count===0&&gptStartingPublishedCount===0)return;
  if(count===gptStartingPublishedCount&&Date.now()-gptStartingPublishedAt<5000)return;
  try{
   if(count)GM_setValue(gptStartingOwnKey,{count,at:Date.now()});
   else GM_deleteValue(gptStartingOwnKey);
  }catch(_){}
  gptStartingPublishedCount=count;
  gptStartingPublishedAt=Date.now();
 };
 const pollChatgptReviews=()=>{
  for(const review of chatgptReviews.values())pollChatgptAnswer(review);
  publishGptStartups();
  // Plats för plats: nästa Gemini-flik öppnas så snart ChatGPT-fliken har skickat.
  if(wpiGptStartMode()==='per-place')launchNextGeminiReview();
  showChatgptReviews();
 };
 setInterval(pollChatgptReviews,500);
 setInterval(updateMapReviewTimes,1000);
 let lastWmeTick=Date.now();
 setInterval(()=>{
  const now=Date.now(),gapMs=now-lastWmeTick;
  lastWmeTick=now;
  const active=[...chatgptReviews.values()].filter(job=>['running','waiting'].includes(job.state));
  const geminiActive=[...geminiReviews.values()].filter(job=>job.state==='running');
  // Bara verkliga stopp loggas, en rad. Tidigare loggades varje normalt 5-sekundersintervall
  // för varje väntande GPT-jobb, och WME-flikens 300 rader tog slut på cirka 5 minuter.
  // En flik utan jobb loggar inte (0.18.3): dolda WME-flikar i andra fönster skrev annars en
  // rad i minuten och tog 600 av loggens 2000 rader.
  if(gapMs>7000&&(active.length||geminiActive.length))
   wpiDiag('wme-timer',{gapMs,activeJobs:active.length,geminiJobs:geminiActive.length},active[0]?.token||geminiActive[0]?.token||'');
 },5000);

 function clearGeminiReview(token,state='done',message=''){
  stopReviewTimer(token);
  const base='wpi-gemini-'+token;
  const review=geminiReviews.get(token);
  for(const listener of review?.listeners||[])try{GM_removeValueChangeListener(listener);}catch(_){}
  for(const suffix of ['job','active','status','answer','source-request','source-reply','wake','startup-retry','send-restart','fresh-reloads','search-retry'])GM_deleteValue(base+'-'+suffix);
  try{review?.tab?.close?.();}catch(_){}
  geminiReviews.delete(token);
  rememberGeminiReviews();
  if(review){
   review.state=state;
   review.message=message;
   review.finishedAt??=Date.now();
   refreshGeminiMap(review);
  }
  // Inklistrad text: har Gemini nått sin gräns tolkar ChatGPT texten i stället (0.18.4).
  if(state==='error'&&review?.purpose==='pasted-text'&&review.pastedText&&String(message).includes(WPI_GEMINI_LIMIT_MESSAGE)){
   setTimeout(()=>{
    if(selectedVenueId()!==review.placeId||String(current?.place?.id||'')!==review.placeId){
     note('Gemini har nått sin användningsgräns. Välj '+review.placeName+' och importera texten igen, så tolkar ChatGPT den.');
     return;
    }
    wpiDiag('pasted-text-fallback-gpt',{},review.token);
    if(startChatgptReview(undefined,false,undefined,null,{pastedText:review.pastedText}))
     note('Gemini har nått sin användningsgräns. ChatGPT tolkar texten i stället…');
   },0);
  }
  if(state==='error'&&review)try{queueAiFallback(review,'gemini','error');}catch(_){}
 }

 // Gemini svarade utan källor (0.18.2). Fliken stängs och jobbet ställs sist i kön. Nästa
 // flik startar då på en nyladdad sida, och övriga platser i kön behöver inte vänta på
 // omstarten. Nyckeln search-retry finns kvar, så ett andra svar utan källor tas emot.
 function requeueGeminiReview(review){
  if(review.queued||geminiReviews.get(review.token)!==review)return;
  const base='wpi-gemini-'+review.token;
  try{review.tab?.close?.();}catch(_){}
  review.tab=null;
  for(const suffix of ['status','answer','source-request','source-reply','wake','startup-retry','send-restart','fresh-reloads'])
   GM_deleteValue(base+'-'+suffix);
  review.queued=true;
  review.searchRetry=true;
  review.requeuedAt=Date.now();
  geminiReviews.delete(review.token);
  geminiReviews.set(review.token,review);
  rememberGeminiReviews();
  saveGeminiReview(review);
  const ahead=[...geminiReviews.values()].filter(job=>job.queued&&job.state==='running'&&job!==review).length;
  wpiDiag('gemini-requeued',{ahead,runMs:Date.now()-(review.openedAt||review.createdAt)},review.token);
  refreshGeminiMap(review);
  launchNextGeminiReview();
 }

 function isGeminiHomepage(url){
  return !!url&&/^\/(?:[a-z]{2}(?:-[a-z]{2})?(?:\/[a-z]{2}-[a-z]{2})?\/?)?$/i.test(url.pathname);
 }

 function matchingGeminiStorePages(pages,address){
  const words=value=>String(value??'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
   .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const street=words(address.street);
  const number=words(address.houseNumber).replace(/^(\d+) (\p{L})$/u,'$1$2');
  const baseNumber=!address.providerHouseNumber&&number.match(/^\d+(?=\p{L}$)/u)?.[0];
  const name=words(address.name);
  const city=words(address.city);
  if(!name||(!street&&!city))return [];

  return pages.filter(page=>{
   const url=new URL(page.url);
   const title=' '+words(page.title)+' ';
   const domainName=words(url.hostname.replace(/^www\./i,'').split('.')[0]).replaceAll(' ','');
   const titleMatches=title.includes(' '+name+' ');
   if(!titleMatches&&(isGeminiHomepage(url)||domainName!==name.replaceAll(' ','')))return false;

   const text=' '+words(page.text).replace(/(\b\d+) (\p{L})(?= |$)/gu,'$1$2')+' ';
   if(!street)return text.includes(' '+city+' ');
   if(text.includes(' '+street+(number?' '+number:'')+' '))return true;
   return !!baseNumber&&text.includes(' '+street+' '+baseNumber+' ');
  });
 }

 function geminiPublicSourceUrl(requested){
  const url=safeUrl(requested);
  const host=url?.hostname||'';
  if(!url||url.port||!/\.[a-z][a-z0-9-]+\.?$/i.test(host)||
     /\.(?:localhost|local|internal|test|invalid)\.?$/i.test(host)){
   throw Error('Ogiltig länk från Gemini.');
  }
  return url;
 }

 function withholdGeminiContactProposals(result,storeCheck=false){
  const fields=new Set(storeCheck?['name','description','website','phone','hours','street','houseNumber','city']:['website','phone','hours']);
  const checks=result.checks.map(check=>fields.has(fieldKey(check.field))
   ?{...check,status:'KAN INTE VERIFIERAS',suggestedValue:'',sources:[],
     explanation:'WPI kunde inte hämta eller verifiera rätt källsida.'}
   :check);
  return {...result,checks,verifiedOpeningHours:null,openingHoursNote:null,
   descriptionSuggestion:storeCheck?null:result.descriptionSuggestion};
 }

 function geminiWebsiteKey(value){
  const url=safeUrl(value);
  return url?url.hostname.replace(/^www\./,'')+url.pathname.replace(/\/+$/,'')+url.search:'';
 }

 // wmeWebsite är jobbets WME-ögonblicksbild, så kontrollen kan köras innan platsen väljs.
 async function validateGeminiWebsite(result,answer,token,wmeWebsite=''){
  const check=result.checks.find(item=>fieldKey(item.field)==='website'&&
   ['AVVIKER','SAKNAS I WME'].includes(item.status)&&has(item.suggestedValue)&&
   geminiWebsiteKey(item.suggestedValue)!==geminiWebsiteKey(wmeWebsite));
  if(!check)return result;
  const key=geminiWebsiteKey(check.suggestedValue);
  if(key&&arr(answer.sourceUrls).some(url=>geminiWebsiteKey(url)===key))return result;

  let reason='Geminis föreslagna länk matchar ingen hämtad butikssida.';
  if(!answer.storeCheck){
   try{
    const url=geminiPublicSourceUrl(check.suggestedValue);
    const page=await fetchGeminiSource(url);
    const finalUrl=geminiPublicSourceUrl(page.url);
    if(geminiWebsiteKey(url.href)!==geminiWebsiteKey(finalUrl.href)){
     throw Error('Geminis länk omdirigerades till en annan sida.');
    }
    if(/^(?:404\b|page not found\b|sidan (?:finns inte|hittades inte)\b)/i.test(page.title.trim())){
     throw Error('Webbplatsen visar en felsida.');
    }
    wpiDiag('gemini-website-check-passed',{},token);
    return result;
   }catch(e){reason=String(e.message||e);}
  }
  wpiDiag('gemini-website-check-failed',{},token);
  const checks=result.checks.map(item=>item===check
   ?{...item,status:'KAN INTE VERIFIERAS',suggestedValue:'',sources:[],explanation:reason}
   :item);
  return {...result,checks};
 }

 function offerVerifiedGeminiWebsite(result,page,wmeWebsite){
  if(has(wmeWebsite)||!page?.url)return result;
  const isWebsite=check=>fieldKey(check.field)==='website';
  const website=result.checks.find(isWebsite);
  if(website&&['AVVIKER','SAKNAS I WME'].includes(website.status)&&has(website.suggestedValue))return result;

  const verified={
   field:'Webbplats',status:'SAKNAS I WME',wmeValue:'',
   suggestedValue:page.url.replace(/^https:\/\//i,'').replace(/^www\./i,''),
   explanation:'WPI verifierade namn och besöksadress på den hämtade sidan.',
   sources:[{title:page.title||'Platsens webbplats',url:page.url}]
  };
  return {...result,checks:website?result.checks.map(check=>isWebsite(check)?verified:check):[...result.checks,verified]};
 }

 function withholdConflictingGeminiHouseNumber(result,verifiedNumber){
  if(!verifiedNumber)return result;
  const checks=result.checks.map(check=>fieldKey(check.field)==='houseNumber'&&has(check.suggestedValue)&&
   norm(check.suggestedValue)!==norm(verifiedNumber)
   ?{...check,status:'MANUELL KONTROLL',suggestedValue:'',sources:[],
     explanation:'Förslaget avviker från husnumret som WPI hittade på källsidan.'}
   :check);
  return {...result,checks};
 }

 function applyGeminiBaseHouseNumber(result,answer,wmeHouseNumber){
  const sources=answer.manualBaseHouseNumberSource?[answer.manualBaseHouseNumberSource]:arr(answer.baseHouseNumberSources);
  if(sources.length){
   const suffix=suffixedHouseNumber(wmeHouseNumber);
   if(!suffix)return;
   const proposal={
    field:'Husnummer',status:'AVVIKER',wmeValue:wmeHouseNumber,suggestedValue:suffix[1],
    explanation:'Källan anger grundnumret utan husbokstav.',sources
   };
   const check=result.checks.find(item=>fieldKey(item.field)==='houseNumber');
   if(check)Object.assign(check,proposal);
   else result.checks.push(proposal);
  }else if(answer.manualHouseNumberUnverified||answer.metadataPartialAddress){
   result.checks=result.checks.map(check=>fieldKey(check.field)==='houseNumber'
    ?{...check,status:'MANUELL KONTROLL',suggestedValue:'',
      explanation:'Källan styrker inte hela husnumret i WME inklusive bokstaven.'}
    :check);
  }
 }

 // Tolka och kontrollera svaret direkt när det kommer, även om platsen inte är vald.
 // Importen vid platsval behöver då inte vänta på webbplatskontrollen.
 function prepareGeminiAnswer(active,answer){
  if(active.prepared?.json===answer.json)return active.prepared.promise;
  const prepared={json:answer.json,done:false};
  prepared.promise=(async()=>{
   try{
    const result=parseAi(String(answer.json),active.placeId,active.wmeValues);
    if(answer.sourceFailure)return withholdGeminiContactProposals(result,answer.storeCheck);
    return await validateGeminiWebsite(result,answer,active.token,active.wmeValues?.Webbplats??'');
   }finally{prepared.done=true;}
  })();
  prepared.promise.catch(()=>{});
  active.prepared=prepared;
  return prepared.promise;
 }

 async function importGeminiAnswer(active,answer){
  active.importing=true;
  const stillActive=()=>geminiReviews.get(active.token)===active;
  try{
   const pending=prepareGeminiAnswer(active,answer);
   if(!active.prepared.done)note('WPI kontrollerar Geminis föreslagna webbplats…');
   // Kopiera, eftersom husnummerkontrollen nedan ändrar resultatet på plats.
   const reviewed=structuredClone(await pending);
   if(!stillActive()||String(current?.place?.id||'')!==active.placeId||
      selectedVenueId()!==active.placeId||writingToWme)return;
   const withWebsite=offerVerifiedGeminiWebsite(reviewed,answer.verifiedStorePage,current.place.url);
   const verified=withholdConflictingGeminiHouseNumber(withWebsite,answer.verifiedHouseNumber);
   const houseNumber=currentAddressText('houseNumber');
   if(!active.wmeValues||norm(active.wmeValues.Husnummer)===norm(houseNumber)){
    applyGeminiBaseHouseNumber(verified,answer,houseNumber);
   }
   const target=active.target||'gemini';
   importAiResultObject(verified,target,{sourceFetchFailed:!!answer.sourceFailure});
   (target==='manual'?manualResults:geminiResults).set(active.placeId,current.ai);
   showChatgptPlaces();
   wpiDiag('gemini-import-completed',{sourceFetchFailed:!!answer.sourceFailure,noSources:!!answer.noSources,
    ...(active.purpose?{purpose:active.purpose}:{}),...wpiAnswerStats(verified)},active.token);
   note(target==='manual'?'Den inklistrade texten är tolkad. Förslagen visas i kolumnen Manuell.':
    answer.sourceFailure?'Gemini: '+answer.sourceFailure+' Kontrollera platsens källa innan du lägger in förslagen.':
    answer.noSources?'Gemini: '+(answer.searchFailed?WPI_GEMINI_NO_SEARCH_MESSAGE:WPI_GEMINI_NO_SOURCES_MESSAGE):'Gemini-svaret importerades.');
   clearGeminiReview(active.token);
  }catch(e){
   if(stillActive()){
    note('Gemini-svaret kunde inte importeras: '+String(e.message||e));
    clearGeminiReview(active.token,'error',String(e.message||e));
   }
  }finally{
   active.importing=false;
  }
 }

 function pollGeminiReview(active){
  if(active.queued)return;
  const selected=String(current?.place?.id||'')===active.placeId&&selectedVenueId()===active.placeId;
  const base='wpi-gemini-'+active.token;
  const status=GM_getValue(base+'-status',null);
  const answer=GM_getValue(base+'-answer',null);

  if(status?.state==='requeue'&&!answer?.json){
   requeueGeminiReview(active);
   if(selected)note('Gemini svarade utan källor för '+active.placeName+'. Frågan ställs igen sist i kön.');
   return;
  }
  if(status?.state==='error'&&!answer?.json){
   const message=String(status.message||'okänt fel');
   clearGeminiReview(active.token,'error',message);
   if(selected)note('Gemini: '+message);
   return;
  }
  if(answer?.json){
   if(active.state!=='ready'){
    stopReviewTimer(active.token);
    active.state='ready';
    active.finishedAt=answer.copiedAt||Date.now();
    try{active.tab?.close?.();}catch(_){}
    active.tab=null;
    saveGeminiReview(active);
    refreshGeminiMap(active);
    if(answer.noSources)mapGptMessage(active.placeName+' – '+(answer.searchFailed?WPI_GEMINI_NO_SEARCH_MESSAGE:WPI_GEMINI_NO_SOURCES_MESSAGE));
    if(active.purpose!=='pasted-text'){
     try{
      let parsed=null;
      try{parsed=parseAi(String(answer.json),active.placeId,active.wmeValues);}catch(_){}
      const flags={noSources:!!answer.noSources,searchFailed:!!answer.searchFailed};
      const weak=parsed?aiWeakAnswerReason(parsed,flags):flags.searchFailed?'search-failed':flags.noSources?'no-sources':'';
      if(weak){wpiDiag('ai-weak-answer',{service:'gemini',reason:weak},active.token);queueAiFallback(active,'gemini',weak);}
     }catch(_){}
    }
   }
   prepareGeminiAnswer(active,answer);
   if(selected&&!writingToWme&&!active.importing)void importGeminiAnswer(active,answer);
   return;
  }
  const correcting=status?.state==='correcting';
  const working=status?.state==='working'||correcting;
  if(working&&selected&&el('status').textContent!==status.message)note(status.message);
  const now=Date.now();
  if(active.transport==='gemini-web-chat'&&working&&now-(active.lastWakeAt||0)>=2500){
   active.lastWakeAt=now;
   GM_setValue(base+'-wake',now);
  }
  const openedAt=active.openedAt||active.createdAt;
  let deadline=openedAt+(working?5*60*1000:45000);
  if(status?.reviewSentAt)deadline=Math.max(deadline,status.reviewSentAt+245000);
  if(correcting)deadline=Math.max(deadline,status.at+65000);
  if(active.tab?.closed||now>deadline){
   wpiDiag('gemini-no-response',{working,tabClosed:!!active.tab?.closed},active.token);
   const message=working?'Gemini-granskningen gav inget svar.':'Gemini-fliken startade inte granskningen. Kontrollera inloggningen och att WPI körs på gemini.google.com.';
   clearGeminiReview(active.token,'error',message);
   if(selected)note(message);
  }
 }
 try{
  for(const token of arr(JSON.parse(sessionStorage.getItem(geminiSessionKey)||'[]'))){
   const active=GM_getValue('wpi-gemini-'+token+'-active',null);
   if(active?.token!==token)continue;
   geminiReviews.set(token,active);
   if(active.purpose!=='pasted-text')mapGeminiReviews.set(active.placeId,active);
   watchGeminiReview(active);
  }
 }catch(_){}
 // Importera ett färdigt Gemini-svar direkt när platsen väljs, utan att vänta på nästa varv.
 function pollSelectedGeminiReview(placeId){
  for(const active of geminiReviews.values())if(active.placeId===placeId)pollGeminiReview(active);
 }
 const pollGeminiAnswer=()=>{
  for(const active of geminiReviews.values())pollGeminiReview(active);
  releaseEligibleGpt();
  launchNextGeminiReview();
  updateMapGeminiStatus();
  syncGeminiFault();
  if(el('gemini-testdata')?.open)showGeminiTestdata();
  // Byten som väntar på en ledig plats (0.18.46). Ett fel här får inte stoppa varvet.
  try{pumpAiFallbacks();}catch(_){}
 };
 setInterval(pollGeminiAnswer,1500);



 let autoImportTimer=0;
 const tryAutoImport=()=>{
  clearTimeout(autoImportTimer);
  autoImportTimer=setTimeout(()=>{
   if(!current)return;
   const raw=String(el('ai-input')?.value||'');
   if(!raw.trim())return;

   try{
    const normalized=normalizeAiPaste(raw);
    // Wait until the pasted content at least looks complete.
    if(!normalized.trim().startsWith('{')||!normalized.trim().endsWith('}'))return;

    const result=parseAi(raw,current.place.id,snapshotWmeValues(current,isChargingStation(current)?currentChargingData():null));
    importAiResultObject(result,'manual');
    manualResults.set(String(current.place.id),current.ai);

    const manualBox=el('manual-import');
    if(manualBox)manualBox.open=false;

    note(raw.trim()!==normalized.trim()
     ?'AI-svaret importerades automatiskt efter reparering av kopieringsformat.'
     :'AI-svaret importerades automatiskt.');
   }catch(_){
    // Silent here: user can still press "Importera svar" to get the explicit error.
   }
  },180);
 };
 el('ai-input').addEventListener('paste',()=>setTimeout(tryAutoImport,0));
 el('ai-input').addEventListener('input',()=>tryAutoImport());


 // Manuell import (0.18.4): WPI-JSON importeras direkt. Annan text tolkas av Gemini, eller av
 // ChatGPT om Gemini nyligen nått sin användningsgräns, utan webbsökning.
 const looksLikeWpiJson=raw=>{
  const text=normalizeAiPaste(String(raw||'')).trim();
  return /^```/.test(text)||text.startsWith('{')||/"schemaVersion"\s*:/.test(text);
 };
 async function startPastedTextReview(raw){
  if(!current)return null;
  const text=String(raw||'').trim();
  if(text.length<3){note('Klistra in text om platsen först.');return null;}
  if(text.length>WPI_PASTED_TEXT_MAX)note('Texten är lång. WPI skickar de första '+WPI_PASTED_TEXT_MAX+' tecknen.');
  const limit=GM_getValue(WPI_GEMINI_LIMIT_KEY,null);
  const useGpt=!!limit&&Date.now()-Number(limit.at)<3*3600*1000;
  wpiDiag('pasted-text-start',{chars:text.length,provider:useGpt?'GPT':'Gemini'});
  const review=useGpt
   ?startChatgptReview(undefined,false,undefined,null,{pastedText:text})
   :await startGeminiReview(false,'',undefined,null,{pastedText:text});
  if(review){
   const box=el('manual-import'); if(box)box.open=false;
   if(useGpt)note('Gemini har nyligen nått sin användningsgräns. ChatGPT tolkar den inklistrade texten…');
  }
  return review||null;
 }
 el('import').onclick=()=>{if(!current)return;try{
  const raw=el('ai-input').value;
  if(!looksLikeWpiJson(raw)){
   startPastedTextReview(raw).catch(e=>note('Kunde inte tolka texten: '+String(e.message||e)));
   return;
  }
  const normalized=normalizeAiPaste(raw);
  const result=parseAi(raw,current.place.id,snapshotWmeValues(current,isChargingStation(current)?currentChargingData():null));
  importAiResultObject(result,'manual');
  manualResults.set(String(current.place.id),current.ai);
  const manualBox=el('manual-import'); if(manualBox)manualBox.open=false;
  note(raw.trim()!==normalized.trim()
   ?'AI-rapport importerad efter automatisk reparering av kopieringsformat. Verifiera källorna innan du redigerar i WME.'
   :'AI-rapport importerad. Verifiera källorna innan du redigerar i WME.');
 }catch(e){note('Importfel: '+String(e.message||e));}};
 const showProfilesStatus=()=>{const n=el('profiles-status');if(n)n.textContent=wpiProfilesStatus();};
 showProfilesStatus();
 el('profiles-refresh').onclick=()=>{
  const n=el('profiles-status');if(n)n.textContent='Hämtar…';
  refreshServiceProfiles(true).then(changed=>{
   showProfilesStatus();
   if(changed)wpiProfilesChanged();
   note(changed?'Servicesprofilerna är hämtade: '+wpiProfilesStatus()+'.':'Servicesprofilerna kunde inte hämtas. WPI använder '+wpiProfilesSourceLabel()+'.');
  });
 };
 // Rensa tömmer bara textrutan och kolumnen Manuell. GPT:s och Geminis svar ligger kvar (0.18.7).
 el('clear').onclick=()=>{
  el('ai-input').value='';
  if(current){
   const id=String(current.place.id);
   manualResults.delete(id);
   if(current.aiResults)delete current.aiResults.manual;
   if(current.activeAiSource==='manual'){
    const next=['chatgpt','gemini','gateway'].find(key=>current.aiResults?.[key]);
    current.activeAiSource=next||null;
    current.ai=next?current.aiResults[next]:null;
   }
   paint();
  }
  buttonState();
  note('Manuell import rensad.');
 };
 panel.querySelectorAll('input[name="wpi-move-mode"]').forEach(input=>input.addEventListener('change',()=>{
  const addressMode=panel.querySelector('input[name="wpi-move-mode"]:checked')?.value==='address';
  el('move-coordinate-fields').hidden=addressMode;
  el('move-address-fields').hidden=!addressMode;
  el('long-move-status').textContent='';
 }));
 ['move-street','move-house','move-city'].forEach(id=>el(id).addEventListener('input',()=>{
  clearMoveAddressMatches();
  el('long-move-status').textContent='Adressen har ändrats – sök igen.';
 }));
 el('search-move-address').onclick=async()=>{
  const moveStatus=el('long-move-status');
  writingToWme=true;buttonState();
  moveStatus.textContent='Söker adress…';
  try{
   const results=await searchMoveAddress();
   moveStatus.textContent=results.length+' träff'+(results.length===1?'':'ar')+' – välj rätt adress i listan.';
  }catch(e){
   clearMoveAddressMatches();
   moveStatus.textContent='Adressökningen misslyckades: '+String(e.message||e);
  }finally{
   writingToWme=false;buttonState();
  }
 };
 el('create-moved-copy').onclick=async()=>{
  const moveStatus=el('long-move-status');
  writingToWme=true;buttonState();
  if(moveStatus)moveStatus.textContent='Skapar flyttkopia…';
  try{
   const result=await createLongMoveCopy();
   if(!result){if(moveStatus)moveStatus.textContent='Avbrutet.';return;}
   if(!result.deleteOld){
    if(moveStatus)moveStatus.textContent='Flyttkopian är skapad och vald. Kontrollera allt och spara i WME.';
    note('Ny osparad flyttkopia skapad. Kontrollera position, adress och uppgifter. Radera den gamla platsen först när den nya är sparad och verifierad.');
   }else if(result.oldDeleted===true){
    if(moveStatus)moveStatus.textContent='Flyttkopian är skapad och vald, och den gamla platsen är raderad. Kontrollera allt och spara i WME.';
    note('Flyttkopian är skapad och den gamla platsen raderad, båda som osparade ändringar. Kontrollera och spara i WME, eller ångra med WME:s ångra-knapp.');
   }else{
    if(moveStatus)moveStatus.textContent='Flyttkopian är skapad, men den gamla platsen kunde inte raderas: '+result.oldDeleted+'. Radera den själv i WME.';
    note(WPI_MOVE_DELETE_FAILED_MESSAGE+' Flyttkopian är skapad ('+result.oldDeleted+'). Radera den gamla platsen själv i WME.');
   }
  }catch(e){
   console.error('[WPI] Kunde inte skapa flyttkopia',e);
   if(moveStatus)moveStatus.textContent='Fel: '+String(e.message||e);
   note('Flyttkopian kunde inte skapas: '+String(e.message||e));
  }finally{
   writingToWme=false;buttonState();
  }
 };
 function setWpiCollapsed(collapsed){
  hidden=collapsed;
  el('body').style.display=hidden?'none':'';
  const toggle=el('toggle');
  toggle.textContent=hidden?'+':'−';
  toggle.title=hidden?'Fäll ut WPI':'Minimera WPI';
  toggle.setAttribute('aria-label',toggle.title);
  toggle.setAttribute('aria-expanded',String(!hidden));
 }
 el('toggle').onclick=()=>setWpiCollapsed(!hidden);
 setWpiCollapsed(false);
 try{
  sdk.Events.trackDataModelEvents({dataModelName:'venues'});
  sdk.Events.on({eventName:'wme-data-model-objects-saved',eventHandler:handleMapGptSave});
  sdk.Events.on({eventName:'wme-data-model-object-state-deleted',eventHandler:handleMapVenueDeleted});
  sdk.Events.on({eventName:'wme-after-undo',eventHandler:()=>setTimeout(renderMapStatusIfOpen,0)});
  // Alla fältändringar på platser, även de som WPI-fliken gör och gör om i WME.
  try{
   sdk.Events.on({eventName:'wme-data-model-objects-changed',eventHandler:({dataModelName}={})=>{
    if(dataModelName==='venues')scheduleMapStatusRefresh(300);
   }});
  }catch(error){wpiDiag('map-status-events-error',{message:String(error?.message||error)});}
 }catch(e){console.warn('[WPI] Kunde inte följa WME-sparningar',e);}
 sdk.Events.on({eventName:'wme-selection-changed',eventHandler:refresh});
 sdk.Events.on({eventName:'wme-selection-changed',eventHandler:()=>setTimeout(()=>highlightMapSelection(true),0)});
 // 0.18.36: positionsmarkeringen gäller den valda stationen och tas bort när valet byts.
 sdk.Events.on({eventName:'wme-selection-changed',eventHandler:()=>{
  if(chargingPositionShown&&String(current?.place?.id||'')!==chargingPositionShown)clearChargingPositionMap();
 }});
 // Saknas providertexten läses den om efter ett klick i WME, till exempel på fliken Allmänt.
 document.addEventListener('click',event=>{
  try{
   if(!current||event.target?.closest?.('#wpi-se-panel'))return;
   const id=String(current.place?.id||'');
   if(!id||providerTextCache.get(id)?.length||!arr(current.place?.externalProviderIds).length)return;
   setTimeout(()=>{if(String(current?.place?.id||'')===id&&!providerTextCache.get(id)?.length)scheduleProviderRefresh(id);},300);
  }catch(_){}
 },true);
 sdk.Events.on({eventName:'wme-map-data-loaded',eventHandler:()=>{
  if(!current)refresh();
  const ov=document.getElementById('wpi-map-status-overlay');
  if(ov)renderMapStatus();
 }});
 let cityPaintTimer=null; let wpiPaintTimer=null;
 const schedulePaint=(delay=120)=>{clearTimeout(wpiPaintTimer);wpiPaintTimer=setTimeout(()=>{if(current)paint();},delay);};
 const cityObserver=new MutationObserver(mutations=>{
  if(!current)return;
  const relevant=mutations.some(m=>{
   const n=m.target?.nodeType===1?m.target:m.target?.parentElement;
   return !!(n?.matches?.('select#__selectCity,select[name="__selectCity"],select[id$="selectCity"],select[name$="selectCity"]') ||
     n?.querySelector?.('select#__selectCity,select[name="__selectCity"],select[id$="selectCity"],select[name$="selectCity"]'));
  });
  if(relevant){clearTimeout(cityPaintTimer);cityPaintTimer=setTimeout(()=>{if(current)paint();},80);}
 });
 cityObserver.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['value','selected']});
 document.addEventListener('change',e=>{
  if(current&&e.target?.matches?.('select#__selectCity,select[name="__selectCity"],select[id$="selectCity"],select[name$="selectCity"]'))paint();
 },true);
 refresh();}
 async function start(){try{
  if(!host)throw Error('WME-sidans window kunde inte nås');
  if(host.SDK_INITIALIZED)await host.SDK_INITIALIZED;
  if(typeof host.getWmeSdk!=='function')throw Error('WME SDK saknas');
  install(host.getWmeSdk({scriptId:'wme-place-inspector-se',scriptName:'WME Place Inspector SE'}));
 }catch(e){console.error('[WPI] Startfel',e);}}
 start();
})();
