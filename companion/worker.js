'use strict';

const HOME = 'https://ai.badawys.com/';
const sites = {
  chatgpt: 'https://chatgpt.com/',
  claude: 'https://claude.ai/new',
  gemini: 'https://gemini.google.com/app'
};
const names = {chatgpt:'ChatGPT', claude:'Claude', gemini:'Gemini'};
const idPattern = /^[0-9a-f-]{36}$/i;
const workLimit = 8 * 60 * 1000;
const installing = new Set();
const roomKey = id => 'room/' + id;
const tabKey = id => 'tab/' + id;
const local = chrome.storage.local;
const session = chrome.storage.session;
let queue = Promise.resolve();

function serial(action) {
  const result = queue.then(action);
  queue = result.catch(() => {});
  return result;
}
function validSite(provider, url) {
  try { return Object.hasOwn(sites, provider) && new URL(url).origin === new URL(sites[provider]).origin; }
  catch { return false; }
}
function threadURL(provider, url) {
  if (!validSite(provider, url)) return '';
  const u = new URL(url);
  const paths = {chatgpt:/^\/c\/[\w-]+\/?$/, claude:/^\/chat\/[\w-]+\/?$/, gemini:/^\/(?:u\/\d+\/)?app\/[\w-]+\/?$/};
  return paths[provider].test(u.pathname) ? u.origin + u.pathname.replace(/\/$/, '') : '';
}
function isNewChat(provider, url) {
  if (!validSite(provider, url)) return false;
  const start = {chatgpt:/^\/$/, claude:/^\/(?:new\/?)?$/, gemini:/^\/(?:u\/\d+\/)?app\/?$/};
  return start[provider].test(new URL(url).pathname);
}
async function readRoom(id) {
  if (!idPattern.test(id)) return null;
  return (await local.get(roomKey(id)))[roomKey(id)] || null;
}
async function saveRoom(room) {
  await local.set({[roomKey(room.id)]:room});
}
async function newRoom() {
  const room = {id:crypto.randomUUID(), title:'New conversation', paths:{}, turns:[]};
  const {roomList=[]} = await local.get('roomList');
  await local.set({roomList:[{id:room.id,title:room.title},...roomList], [roomKey(room.id)]:room});
  return room.id;
}
async function bindings(roomId) {
  return Object.values(await session.get(null)).filter(tab => tab.roomId === roomId);
}
async function bound(tabId) {
  return (await session.get(tabKey(tabId)))[tabKey(tabId)];
}
async function saveTab(tab) {
  await session.set({[tabKey(tab.id)]:tab});
}
function answersPending(turn) { return Object.values(turn.answers).some(a => a.state === 'waiting'); }

async function view(id) {
  let {roomList=[]} = await local.get('roomList');
  if (!roomList.length) {
    await newRoom();
    ({roomList} = await local.get('roomList'));
  }
  const room = (await readRoom(id)) || await readRoom(roomList[0].id);
  const tabs = await bindings(room.id);
  let changed = false;
  for (const turn of room.turns.filter(answersPending)) {
    for (const [provider, answer] of Object.entries(turn.answers)) {
      const tab = tabs.find(t => t.provider === provider && t.job?.requestId === answer.requestId);
      if (answer.state === 'waiting' && (!tab || Date.now()-turn.at > workLimit)) {
        answer.state = 'error';
        answer.text = 'The reply could not be confirmed. Check the provider chat before sending again.';
        changed = true;
      }
    }
  }
  if (changed) await saveRoom(room);
  const states = Object.fromEntries(tabs.map(t => [t.provider,t.ready]));
  return {room,roomList,states};
}

async function attach(tabId) {
  if (installing.has(tabId)) return;
  installing.add(tabId);
  try {
    const binding = await bound(tabId);
    if (!binding) return;
    const tab = await chrome.tabs.get(tabId);
    if (tab.status !== 'complete' || !validSite(binding.provider, tab.url)) return;
    try {
      const reply = await chrome.tabs.sendMessage(tabId,{action:'CHECK_STATUS'}, {frameId:0});
      if (reply?.ok) return;
    } catch {}
    await chrome.scripting.executeScript({target:{tabId},files:['adapters/'+binding.provider+'.js']});
  } catch { /* Tabs can navigate or close during the sign-in flow. */ }
  finally { installing.delete(tabId); }
}

async function openProvider(roomId, provider, windowId) {
  if (!Object.hasOwn(sites,provider)) throw Error('Unknown provider.');
  const room = await readRoom(roomId);
  if (!room) throw Error('Conversation unavailable.');
  const existing = (await bindings(roomId)).find(t => t.provider === provider);
  if (existing) {
    try {
      const tab = await chrome.tabs.update(existing.id,{active:true});
      await chrome.windows.update(tab.windowId,{focused:true});
      void attach(tab.id);
      return;
    } catch { await session.remove(tabKey(existing.id)); }
  }
  const url = threadURL(provider,room.paths[provider]) || sites[provider];
  const tab = await chrome.tabs.create({url,active:true,...(Number.isInteger(windowId)?{windowId}:{})});
  await saveTab({id:tab.id,provider,roomId,ready:'loading'});
  void attach(tab.id);
}

async function reserve(message) {
  const {roomId,turnId} = message;
  const prompt = typeof message.prompt === 'string' ? message.prompt.trim() : '';
  const selected = [...new Set(message.providers || [])];
  if (!prompt || prompt.length>8000 || !idPattern.test(turnId) ||
      !selected.length || selected.some(p=>!Object.hasOwn(sites,p))) throw Error('Choose providers and enter a prompt of up to 8,000 characters.');
  const {room,states} = await view(roomId);
  if (room.id !== roomId) throw Error('Conversation unavailable.');
  if (room.turns.some(turn=>turn.id===turnId)) return [];
  if (room.turns.some(t=>selected.some(p=>t.answers[p]?.state==='waiting'))) throw Error('A selected provider is still replying. Choose another account or check its reply.');
  const missing = selected.filter(p=>states[p]!=='ready');
  if (missing.length) throw Error('Open and sign in to '+missing.map(p=>names[p]).join(', ')+', or deselect them.');
  const tabs = await bindings(roomId);
  const targets = selected.map(p=>tabs.find(t=>t.provider===p));
  for (const target of targets) {
    const tab = await chrome.tabs.get(target.id);
    if (!validSite(target.provider,tab.url) || tab.status!=='complete') throw Error('Wait for the provider tab to finish loading.');
    const expected = room.paths[target.provider];
    if (!expected && !isNewChat(target.provider, tab.url)) throw Error('Start a new chat in the dedicated '+names[target.provider]+' tab, then try again.');
    if (expected && threadURL(target.provider,tab.url)!==expected) throw Error(names[target.provider]+' has changed chats. Close its dedicated tab and choose Open chat to restore this conversation.');
  }
  const turn = {id:turnId,at:Date.now(),prompt,answers:{}};
  for (const target of targets) {
    const requestId = crypto.randomUUID();
    target.job = {turnId,requestId};
    turn.answers[target.provider] = {requestId,state:'waiting',text:''};
  }
  // Reserve all destinations before dispatch. A retry with the same turn ID never sends twice.
  await session.set(Object.fromEntries(targets.map(t=>[tabKey(t.id),t])));
  if (!room.turns.length) room.title=prompt.slice(0,48);
  room.turns.push(turn);
  const {roomList} = await local.get('roomList');
  await local.set({[roomKey(room.id)]:room,roomList:[{id:room.id,title:room.title},...roomList.filter(r=>r.id!==room.id)]});
  return targets;
}

function readableError(raw) {
  const text = String(raw || '');
  if (/send_unconfirmed|send_rejected|send_failed/.test(text)) return 'Submission was not confirmed. Open the provider tab to see whether your question was posted before sending again.';
  if (/input_not_found|input_disappeared|input_injection_failed/.test(text)) return 'The companion could not use the message box. Open the provider tab and check that its composer is available.';
  if (/no_response_text/.test(text)) return 'The companion could not read a reply. Open the provider tab to see its response.';
  if (text.includes('existing_draft')) return 'A draft is open in the provider tab. Save or clear it before sending.';
  if (text.includes('not_ready')) return 'Sign in on the provider tab and return here.';
  if (text.includes('response_in_progress')) return 'This provider already has a reply in progress.';
  return 'The reply could not be confirmed. Check the provider tab before sending again.';
}
async function finish(tabId,turnId,requestId,text,failed,url) {
  const tab=await bound(tabId);
  if (!tab || tab.job?.requestId!==requestId || tab.job?.turnId!==turnId) return;
  const room=await readRoom(tab.roomId);
  const answer=room?.turns.find(t=>t.id===turnId)?.answers[tab.provider];
  if (answer?.state!=='waiting' || answer.requestId!==requestId) return;
  answer.state=failed?'error':'done';
  answer.text=failed?readableError(text):text.slice(0,200000)+(text.length>200000?'\n[Full reply in the provider tab.]':'');
  const path=threadURL(tab.provider,url);
  if(path && !failed) room.paths[tab.provider]=path;
  await saveRoom(room);
  delete tab.job;
  await saveTab(tab);
}
async function dispatch(tab,prompt) {
  const {turnId,requestId}=tab.job;
  try {
    const reply = await chrome.tabs.sendMessage(tab.id,{
      action:'SEND_MESSAGE',provider:tab.provider,workflowId:turnId,requestId,payload:{text:prompt}
    },{frameId:0});
    if (!reply?.ok && !reply?.failureAlreadyReported) throw Error(reply?.error||'Delivery unconfirmed');
  } catch(error) {
    await serial(()=>finish(tab.id,turnId,requestId,error.message,true,''));
  }
}
async function checkReply({roomId,turnId,provider}) {
  const room=await readRoom(roomId);
  const answer=room?.turns.find(t=>t.id===turnId)?.answers[provider];
  if (!answer || !Object.hasOwn(sites,provider)) throw Error('Reply unavailable.');
  if (answer.state==='done') return 'Reply already received.';
  const tab=(await bindings(roomId)).find(t=>t.provider===provider);
  if(!tab) return 'The original provider tab is no longer connected. Check the conversation on the provider website.';
  const current=await chrome.tabs.get(tab.id);
  if(!validSite(provider,current.url) || (room.paths[provider] && room.paths[provider]!==threadURL(provider,current.url))) return 'The provider tab has changed chats. Open its original conversation to check the reply.';
  let state;
  try {
    state=await chrome.tabs.sendMessage(tab.id,{action:'QUERY_PROVIDER_REQUEST_STATE',provider,workflowId:turnId,requestId:answer.requestId},{frameId:0});
  } catch { return 'The provider tab is unavailable. Open it to check whether the question was posted.'; }
  if(state?.state==='response_complete' && typeof state.response==='string' && state.response.trim()) {
    answer.state='done';
    answer.text=state.response.slice(0,200000);
    const path=threadURL(provider,current.url);
    if(path) room.paths[provider]=path;
    await saveRoom(room);
    if(tab.job?.requestId===answer.requestId){delete tab.job;await saveTab(tab);}
    return 'Reply recovered.';
  }
  if(state?.state==='recoverable_failure'||state?.state==='uncertain_submission') {
    answer.state='error';answer.text=readableError(state.response);
    await saveRoom(room);
    return answer.text;
  }
  if(!state || state.state==='idle') return 'No saved reply for this question in the companion. Use View tab to check the original chat before sending again.';
  return names[provider]+' is still processing the question. Keep its tab open.';
}
async function panelCommand(msg,sender) {
  if (msg.type==='check') return serial(()=>checkReply(msg));
  if (msg.type==='view') return serial(()=>view(msg.roomId));
  if (msg.type==='new') return serial(newRoom);
  if (msg.type==='open') return serial(()=>openProvider(msg.roomId,msg.provider,sender.tab?.windowId));
  if (msg.type==='refresh') {
    await Promise.all((await bindings(msg.roomId)).map(t=>attach(t.id)));
    return;
  }
  if (msg.type==='ask') {
    const targets = await serial(()=>reserve(msg));
    await Promise.all(targets.map(t=>dispatch(t,msg.prompt.trim())));
    return;
  }
  throw Error('Unknown command.');
}
async function providerEvent(msg,sender) {
  const id=sender.tab.id;
  const tab=await bound(id);
  if (!tab || tab.provider!==msg.provider || !validSite(tab.provider,sender.url)) return;
  if (msg.action==='STATUS_REPORT') {
    const loggedIn=msg.payload?.loggedIn;
    const state=loggedIn===true?'ready':loggedIn===false?'signin':'loading';
    if (state!==tab.ready) {tab.ready=state;await saveTab(tab);}
  } else if(typeof msg.payload==='string' && msg.action==='RESPONSE_DONE') {
    const current=await chrome.tabs.get(id).catch(()=>null);
    if (!current || !validSite(tab.provider,current.url)) {
      await finish(id,msg.workflowId,msg.requestId,'Provider tab changed',true,'');
      return;
    }
    const currentPath=threadURL(tab.provider,current.url);
    const expectedPath=(await readRoom(tab.roomId))?.paths[tab.provider];
    if (expectedPath && currentPath!==expectedPath) {
      await finish(id,msg.workflowId,msg.requestId,'Provider chat changed',true,'');
      return;
    }
    await finish(id,msg.workflowId,msg.requestId,msg.payload,msg.payload.startsWith('[Error:')||!msg.payload.trim(),current.url);
  }
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if (sender.id!==chrome.runtime.id || !msg) return false;
  let action;
  if(sender.url===chrome.runtime.getURL('panel.html')) action=panelCommand(msg,sender);
  else if(sender.tab && sender.frameId===0 && ['STATUS_REPORT','RESPONSE_DONE'].includes(msg.action)) {
    action=serial(()=>providerEvent(msg,sender));
  } else return false;
  action.then(value=>reply({ok:true,value})).catch(e=>reply({ok:false,error:e.message||'Browser operation failed.'}));
  return true;
});
chrome.tabs.onUpdated.addListener((id,change)=>{
  if(change.status==='loading') void serial(async()=>{
    const tab=await bound(id);
    if(tab){tab.ready='loading';await saveTab(tab);}
  });
  if(change.status==='complete') void attach(id);
});
chrome.tabs.onRemoved.addListener(id=>{void serial(async()=>{
  const tab=await bound(id);
  if(tab?.job) await finish(id,tab.job.turnId,tab.job.requestId,'Tab closed',true,'');
  if(tab) await session.remove(tabKey(id));
});});
chrome.action.onClicked.addListener(()=>chrome.tabs.create({url:HOME}));
