'use strict';

const providers = {
  chatgpt:{name:'ChatGPT',tone:'#b0e8ce'}, claude:{name:'Claude',tone:'#ffc3a8'}, gemini:{name:'Gemini',tone:'#b3caff'}
};
const get=id=>document.getElementById(id);
const chosen=new Set(Object.keys(providers));
// Some profiles restrict storage in embedded documents. The transcript lives in chrome.storage.
const drafts=new Map();
function draftGet(key) {
  try { return sessionStorage.getItem(key) ?? drafts.get(key); }
  catch { return drafts.get(key); }
}
function draftSet(key,value) {
  drafts.set(key,value);
  try { if(value) sessionStorage.setItem(key,value); else sessionStorage.removeItem(key); } catch {}
}
let roomId=draftGet('currentRoom')||'';
let snapshot=null, sending=false, feedback='', refreshing=false, queued=false;
let draftKey='';
const cards={};

function element(tag,text,className) {
  const node=document.createElement(tag);
  if(text) node.textContent=text;
  if(className) node.className=className;
  return node;
}
async function rpc(type,data={}) {
  const response=await chrome.runtime.sendMessage({type,roomId,...data});
  if(!response?.ok) throw Error(response?.error||'Reload Badawys AI to reconnect the companion.');
  return response.value;
}
function problem(e){feedback=e.message||String(e);get('status').textContent=feedback;get('status').className='problem';}
function initCards(){
  for(const [key,p] of Object.entries(providers)){
    const card=element('article',null,'provider');
    card.style.setProperty('--tone',p.tone);
    const box=element('input');box.type='checkbox';box.checked=true;
    box.onchange=()=>{if(box.checked)chosen.add(key);else chosen.delete(key);feedback='';controls();};
    const label=element('label');label.append(box,document.createTextNode(p.name));
    const state=element('small','Closed');
    const open=element('button','Open chat');open.type='button';open.disabled=true;
    open.onclick=async()=>{try{feedback='';await rpc('open',{provider:key});await refresh();}catch(e){problem(e);}};
    card.append(label,state,open);get('providers').append(card);cards[key]={state,open,box};
  }
}
function controls(){
  if(!snapshot)return;
  const picker=get('reply-with');
  picker.disabled=false;
  const custom=picker.querySelector('[value="custom"]');
  custom.textContent=chosen.size?[...chosen].map(p=>providers[p].name).join(' + '):'No accounts selected';
  picker.value=chosen.size===3?'all':chosen.size===1?[...chosen][0]:'custom';
  const pending=snapshot.room.turns.some(t=>[...chosen].some(p=>t.answers[p]?.state==='waiting'));
  const missing=[...chosen].filter(p=>snapshot.states[p]!=='ready');
  for(const [p,card] of Object.entries(cards)){
    const state=snapshot.states[p]||'closed';
    card.box.checked=chosen.has(p);
    card.open.disabled=false;
    card.state.dataset.state=state;
    card.state.textContent=({ready:'Chat ready',loading:'Checking chat…',signin:'Sign in on provider',closed:'Not open'})[state];
    card.open.textContent=state==='closed'?'Open chat':'View tab';
  }
  get('send').disabled=sending||pending||!chosen.size||Boolean(missing.length);
  get('status').className=feedback?'problem':'';
  get('status').textContent=feedback||(pending?'A selected provider is still replying. Check its reply below or choose another account.':!chosen.size?'Select at least one provider.':missing.length?'Open or sign in to '+missing.map(p=>providers[p].name).join(', ')+', or deselect them.':'Ready. Your prompt goes to '+[...chosen].map(p=>providers[p].name).join(', ')+'.');
}
let renderedTurns='', renderedList='';
function draw(next){
  snapshot=next;
  roomId=next.room.id;
  draftSet('currentRoom',roomId);
  if(draftKey!==roomId){draftKey=roomId;get('prompt').value=draftGet('draft/'+roomId)||'';}
  const listKey=JSON.stringify(next.roomList);
  if(listKey!==renderedList){
    get('rooms').replaceChildren(...next.roomList.map(r=>{const o=element('option',r.title);o.value=r.id;return o;}));
    renderedList=listKey;
  }
  get('rooms').value=roomId;
  const turnsKey=JSON.stringify([roomId,next.room.turns]);
  if(turnsKey!==renderedTurns){
    const scroller=document.querySelector('main');
    const nearEnd=scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<130;
    get('thread').replaceChildren(...next.room.turns.map(turn=>{
      const section=element('article',null,'turn');
      const prompt=element('p',turn.prompt);prompt.dir='auto';
      section.append(element('span','You','who'),prompt);
      for(const [p,a] of Object.entries(turn.answers)){
        const row=element('div',null,'answer');row.style.setProperty('--tone',providers[p].tone);
        const content=element('p',a.state==='waiting'?'Waiting for reply…':a.text,a.state);
        content.dir='auto';row.append(element('span',providers[p].name,'who'),content);
        if(a.state!=='done'){
          const check=element('button','Check reply');check.type='button';
          const result=element('small');result.setAttribute('role','status');
          check.onclick=async()=>{
            check.disabled=true;
            try{result.textContent=await rpc('check',{roomId:next.room.id,provider:p,turnId:turn.id});await refresh();}
            catch(e){result.textContent=e.message;}
            finally{check.disabled=false;}
          };
          row.append(check,document.createTextNode(' '),result);
        }
        section.append(row);
      }
      return section;
    }));
    renderedTurns=turnsKey;
    if(nearEnd)scroller.scrollTop=scroller.scrollHeight;
  }
  controls();
}
async function refresh(){
  if(refreshing){queued=true;return;}
  refreshing=true;
  try{
    do{
      queued=false;
      const requested=roomId;
      const next=await rpc('view');
      if(roomId===requested)draw(next);
    }while(queued);
  }catch(e){problem(e);}
  finally{refreshing=false;}
}
get('reply-with').onchange=()=>{
  const target=get('reply-with').value;
  if(target!=='all'&&!Object.hasOwn(providers,target))return;
  chosen.clear();
  for(const p of target==='all'?Object.keys(providers):[target])chosen.add(p);
  feedback='';controls();
};
get('new').onclick=async()=>{try{roomId=await rpc('new');feedback='';await refresh();}catch(e){problem(e);}};
get('rooms').onchange=()=>{roomId=get('rooms').value;feedback='';void refresh();};
get('prompt').oninput=()=>draftSet('draft/'+roomId,get('prompt').value);
get('form').onsubmit=async event=>{
  event.preventDefault();
  const prompt=get('prompt').value.trim(), source=roomId;
  if(!prompt||get('send').disabled||snapshot?.room.id!==source)return;
  sending=true;feedback='';controls();
  try{
    await rpc('ask',{prompt,turnId:crypto.randomUUID(),providers:[...chosen]});
    if(source===roomId && get('prompt').value.trim()===prompt){get('prompt').value='';draftSet('draft/'+source,'');}
  }catch(e){problem(e);}
  finally{sending=false;await refresh();}
};
get('prompt').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!get('send').disabled)get('form').requestSubmit();}};
document.addEventListener('visibilitychange',()=>{if(!document.hidden){rpc('refresh').catch(problem);void refresh();}});
chrome.storage.onChanged.addListener(()=>{if(!document.hidden)void refresh();});
initCards();void refresh();
setInterval(()=>{if(!document.hidden)void refresh();},5000);
