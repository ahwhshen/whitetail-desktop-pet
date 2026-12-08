'use strict';

const el = id => document.getElementById(id);
const tabs = [...document.querySelectorAll('[data-tab]')];
const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit',
  minute: '2-digit', hour12: false
});
const names = {sending:'发送中', pending:'正在处理', sent:'已送达 Slack', failed:'未发送', uncertain:'送达待确认'};
const NEW_THREAD = '@new';
const freshStore = () => ({initialized:false, cursor:0, rows:[], outgoing:[], drafts:{}, quota:null});

let api, pairId = '', generation = 0, data = freshStore();
let activeTab = 'quota', selectedThread = '', slackState = '', connectionError = '', inboxError = '';
let pollInProgress = false, quotaInProgress = false, booting = false, booted = false, pairingBusy = false;
const inFlight = new Set();
let brokenStorage = false;

function node(tag, className, text) {
  const output = document.createElement(tag);
  if (className) output.className = className;
  if (text !== undefined) output.textContent = text;
  return output;
}
function when(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? beijing.format(date) : '';
}
function detail(error) {
  return String(error?.message || error || '暂时无法连接').replace(/^Error:\s*/, '').slice(0, 220);
}
function setNote(id, msg) {
  el(id).textContent = msg || '';
}
let dotChannel = '';
function visibleDot(row) { return [row.id,row.threadId,row.messageId].every(k=>typeof k!=='string'||!k.startsWith('dm:')||(dotChannel && k.startsWith('dm:'+dotChannel+':'))); }
function threadKey(row) { return row.threadId || row.id; }
function storeKey() { return 'white-tail.pet.desktop.v1:' + pairId; }

function load() {
  const out = freshStore();
  if (!pairId) return out;
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey()) || 'null');
    if (!saved || !Number.isSafeInteger(saved.cursor) || saved.cursor < 0) return out;
    out.cursor = saved.cursor;
    out.initialized = saved.initialized === true;
    out.rows = Array.isArray(saved.rows) ? saved.rows.filter(v => v && typeof v.id === 'string' && typeof v.text === 'string') : [];
    out.outgoing = Array.isArray(saved.outgoing) ? saved.outgoing.filter(v => v && typeof v.requestId === 'string' && typeof v.text === 'string') : [];
    // A closed app may have lost the HTTP acknowledgement after Slack accepted the reply.
    for (const row of out.outgoing) if (row.state === 'sending') row.state = 'uncertain';

    out.quota = saved.quota && Array.isArray(saved.quota.windows) ? saved.quota : null;
    out.drafts = saved.drafts && typeof saved.drafts === 'object' ? saved.drafts : {};
    return out;
  } catch {
    return out;
  }
}
function save() {
  if (!pairId) return;
  try {
    localStorage.setItem(storeKey(), JSON.stringify(data));
    brokenStorage = false;
  } catch {
    brokenStorage = true;
    setNote('inbox-note','本机暂时无法保存消息，关闭后会从上次记录的位置重读。');
  }
}
function trimHistory() {
  const recent = new Set(data.rows.slice(-200).map(r => r.id));
  const keepOut = new Set(data.outgoing.slice(-120).map(r => r.requestId));
  data.outgoing = data.outgoing.filter(r => keepOut.has(r.requestId) || r.state !== 'sent');
  const conversations = new Set(data.outgoing.map(r => r.threadId).concat(Object.keys(data.drafts)));
  data.rows = data.rows.filter(r => !r.read || recent.has(r.id) || conversations.has(threadKey(r)));
}
function switchPair(next) {
  if (next === pairId) return;
  generation++;
  pairId = next;
  selectedThread = '';
  dotChannel = '';
  slackState = connectionError = inboxError = '';
  data = load();
  pollInProgress = quotaInProgress = false;
  inFlight.clear();
  brokenStorage = false;
  el('draft').value = '';
  setNote('reply-note','');
  setNote('connect-error','');
  redraw();
}

function redraw() {
  for (const button of tabs) button.setAttribute('aria-pressed', String(button.dataset.tab === activeTab));
  for (const tab of ['quota','messages','connection']) el(tab+'-page').hidden = activeTab !== tab;
  drawBadge();
  if (activeTab === 'quota') drawQuota();
  if (activeTab === 'messages') drawMessages();
  if (activeTab === 'connection') drawConnection();
}
function openTab(tab) {
  activeTab = tab;
  el('panel').hidden = false;
  if (tab === 'messages') selectedThread = '';
  redraw();
  if (tab === 'quota') void refreshQuota();
  if (tab === 'messages' || tab === 'connection') void poll();
}
function collapse() {
  el('panel').hidden = true;
  drawBadge();
}
function drawBadge() {
  const unread = data.rows.filter(r => visibleDot(r) && !r.read);
  const count = unread.length;
  el('unread').hidden = !count;
  el('unread').textContent = count > 99 ? '99+' : String(count);
  const visible = count > 0 || !pairId;
  el('notice-area').hidden = !visible || (!el('panel').hidden && activeTab === 'messages');
  el('notice-title').textContent = count ? 'Dot 来信 · '+count : '连接服务器';
  el('notice-text').textContent = count ? unread[count-1].text : '导入配对文件';
}
function drawConnection() {
  el('pair').disabled = !api || pairingBusy;
  el('pair').textContent = pairId ? '更换配对文件' : '导入配对文件';
  if (!api) {
    el('pair-status').textContent = '请从 Windows 桌宠程序打开';
    el('pair-hint').textContent = '';
    return;
  }
  if (!pairId) {
    el('pair-status').textContent = '尚未配对';
    el('pair-hint').textContent = '选择服务器生成的 client-pairing.json。';
    return;
  }
  el('pair-status').textContent = connectionError ? '服务器连接异常' : slackState === 'ready' ? '已配对 · Dot 私信已连接' : '已配对';
  el('pair-hint').textContent = connectionError || (slackState === 'ready' ? '额度和私信均通过已配对的服务器收发。' : '正在等待服务器同步 Dot 私信。');
}
async function pair() {
  if (!api || pairingBusy) return;
  pairingBusy = true;
  drawConnection();
  const previous = pairId;
  try {
    const result = await api.importPair();
    if (!result || result.cancelled || !result.paired) return;
    const next = result.pairId || (await api.pairing()).pairId;
    if (!next) throw Error('未获得配对标识');
    switchPair(String(next));
    setNote('connect-error','配对文件已导入。');
    if (previous === next) void poll();
    else { openTab('quota'); void poll(); }
  } catch (error) {
    setNote('connect-error',detail(error));
  } finally {
    pairingBusy = false;
    drawConnection();
  }
}
function drawQuota() {
  const root = el('quota-windows');
  root.replaceChildren();
  const quota = data.quota;
  const windows = Array.isArray(quota?.windows) ? quota.windows : [];
  for (const w of windows) {
    if (typeof w.remainingPercent !== 'number' || !Number.isFinite(w.remainingPercent)) continue;
    const pct = Math.min(100,Math.max(0,w.remainingPercent));
    const box = node('div','quota-row');
    const line = node('div','quota-head');
    line.append(node('span','',w.label || DesktopPlayQuota.windowLabel(w.windowMinutes)),
      node('strong','quota-number', DesktopPlayQuota.remainingLabel(pct)));
    const progress = node('progress'); progress.max = 100; progress.value = pct;
    progress.setAttribute('aria-label','剩余额度');
    const reset = node('small','',w.resetsAt && when(w.resetsAt) ? '重置 '+when(w.resetsAt)+'（北京）' : '重置时间暂未提供');
    reset.title = DesktopPlayQuota.resetCountdown(w.resetsAt);
    box.append(line,progress,reset);
    root.append(box);
  }
  if (!root.children.length) root.append(node('p','empty',!pairId ? '配对后可查看服务器账号的额度。' : quotaInProgress ? '正在获取额度…' : '暂未取得额度。'));
  const extra = [];
  if (quota?.planType) extra.push('套餐 '+quota.planType);
  if (Number.isInteger(quota?.resetCredits)) extra.push('可用重置卡 '+quota.resetCredits+' 张');
  if (extra.length) root.append(node('small','muted',extra.join('　')));
  el('refresh').disabled = !pairId || quotaInProgress;
  let note = '';
  if (quota?.updatedAt) note = (quota.stale ? '上次成功更新 ' : '更新于 ')+when(quota.updatedAt)+'（北京）';
  if (quota?.error) note += (note ? ' · ' : '')+quota.error;
  setNote('quota-note',note);
}
async function refreshQuota() {
  if (!pairId || quotaInProgress || !api) return;
  const current = generation;
  quotaInProgress = true;
  drawQuota();
  try {
    const result = await api.quota();
    if (generation !== current) return;
    if (!result || !Array.isArray(result.windows)) throw Error('服务器未返回有效额度');
    if (result.stale && !result.windows.length && data.quota?.windows?.length) {
      data.quota = {...data.quota,stale:true,error:result.error || '暂时无法刷新'};
    } else data.quota = result;
    save();
  } catch (error) {
    if (generation !== current) return;
    data.quota = {...(data.quota || {windows:[]}),stale:true,error:detail(error)};
    save();
  } finally {
    if (generation === current) { quotaInProgress = false; drawQuota(); }
  }
}
function threads() {
  const byKey = new Map();
  const items = [...data.rows.filter(visibleDot).map(row => ({...row,incoming:true})), ...data.outgoing.filter(visibleDot)];
  for (const row of items) {
    const key = threadKey(row);
    if (!byKey.has(key)) byKey.set(key,{key,last:row,unread:0});
    const group = byKey.get(key);
    if (Date.parse(row.timestamp) >= Date.parse(group.last.timestamp)) group.last = row;
    if (row.incoming && !row.read) group.unread++;
  }
  return [...byKey.values()].sort((a,b) => Date.parse(b.last.timestamp)-Date.parse(a.last.timestamp));
}
function showThreadMenu(event,key) {
  if (!key || key === NEW_THREAD || !api || !pairId) return;
  event.preventDefault();
  const outgoing = data.outgoing.find(row => row.threadId === key);
  void api.threadMenu({key,pairId,requestId:outgoing?.requestId});
}
function deleteLocalThread(target) {
  if (!target || target.pairId !== pairId) return;
  const sent = target.requestId && data.outgoing.find(row => row.requestId === target.requestId);
  const keys = new Set([target.key, sent?.threadId].filter(Boolean));
  data.rows = data.rows.filter(row => !keys.has(threadKey(row)));
  data.outgoing = data.outgoing.filter(row => !keys.has(row.threadId));
  for (const key of keys) delete data.drafts[key];
  if (keys.has(selectedThread)) {
    selectedThread = '';
    el('draft').value = '';
  }
  save();
  redraw();
}
function drawMessages() {
  el('compose-new').disabled = !pairId || !api;
  el('inbox').hidden = !!selectedThread;
  el('conversation').hidden = !selectedThread;
  setNote('inbox-note',brokenStorage ? '本机暂时无法持久保存消息。' : inboxError);
  if (selectedThread) { drawThread(); return; }
  const list = el('threads');
  list.replaceChildren();
  for (const thread of threads()) {
    const b = node('button','thread');
    b.type = 'button';
    const meta = node('span','thread-meta');
    if (thread.unread) meta.append(node('span','thread-dot',thread.unread+' 未读'));
    meta.append(node('strong','',thread.last.incoming ? (thread.last.sender || 'Dot') : '我'),node('time','',when(thread.last.timestamp)));
    b.append(meta,node('span','thread-text',thread.last.text));
    b.addEventListener('click',() => openThread(thread.key));
    b.addEventListener('contextmenu',event => showThreadMenu(event,thread.key));
    list.append(b);
  }
  if (!list.children.length) list.append(node('p','empty',!pairId ? '配对后可接收 Dot 私信。' : !data.initialized ? '正在读取已有来信…' : '还没有收到 Dot 私信。'));
}
function openThread(key) {
  if (key !== NEW_THREAD && !threads().some(t => t.key === key)) { openTab('messages'); return; }
  activeTab = 'messages';
  selectedThread = key;
  for (const row of data.rows) if (threadKey(row) === key) row.read = true;
  el('panel').hidden = false;
  el('draft').value = data.drafts[key] || '';
  setNote('reply-note','');
  save();
  redraw();
  el('timeline').scrollTop = el('timeline').scrollHeight;
}
function drawThread() {
  const incoming = data.rows.filter(row => threadKey(row) === selectedThread);
  const outgoing = data.outgoing.filter(row => row.threadId === selectedThread);
  const rows = [...incoming.map(row => ({...row,incoming:true})),...outgoing];
  rows.sort((a,b) => Date.parse(a.timestamp)-Date.parse(b.timestamp));
  const timeline = el('timeline');
  const nearEnd = timeline.scrollHeight-timeline.scrollTop-timeline.clientHeight < 20;
  const priorScroll = timeline.scrollTop;
  timeline.replaceChildren();
  if (selectedThread === NEW_THREAD) timeline.append(node('p','empty','新消息将发到你与 Dot 的固定私聊。'));
  for (const row of rows) {
    const box = node('div',row.incoming ? 'message' : 'message outgoing');
    const label = row.incoming ? (row.sender || 'Dot') : '我 · '+(names[row.state] || '状态未知');
    box.append(node('span','message-meta',label+'　'+when(row.timestamp)),node('p','',row.text));
    if (!row.incoming && row.error) box.append(node('small','message-meta',row.error));
    if (!row.incoming && ['failed','pending','uncertain'].includes(row.state)) {
      const btn = node('button','retry',row.state === 'failed' || row.missing ? '重新发送' : '核对送达状态');
      btn.disabled = inFlight.has(row.requestId);
      btn.title = row.state === 'failed' || row.missing ? '再次提交这条消息。' : '只查询服务器，核对这条消息是否已送出。';
      btn.addEventListener('click',() => void retry(row.requestId));
      box.append(btn);
    }
    timeline.append(box);
  }
  timeline.scrollTop = nearEnd ? timeline.scrollHeight : priorScroll;
  el('thread-date').textContent = incoming.length ? '北京时间' : '';
  updateSendButton();
}
function updateSendButton() {
  const canWrite = selectedThread === NEW_THREAD || data.rows.some(row => threadKey(row) === selectedThread) || (selectedThread?.startsWith('dm:') && data.outgoing.some(row=>row.threadId===selectedThread&&row.state==='sent'));
  el('draft').disabled = !canWrite;
  el('send').disabled = !canWrite || !api || !pairId || !el('draft').value.trim();
}
function mergePage(result) {
  if (!Array.isArray(result?.messages) || typeof result.hasMore !== 'boolean') throw Error('服务器消息格式不正确');
  const seen = new Set(data.rows.map(r => r.id));
  const sorted = [...result.messages].sort((a,b) => a.seq-b.seq);
  const cursor = data.cursor;
  for (const row of sorted) {
    if (!Number.isSafeInteger(row.seq) || row.seq <= cursor || typeof row.id !== 'string' || !row.id || typeof row.text !== 'string')
      throw Error('服务器消息序号或内容异常');
    if (!seen.has(row.id)) {
      const reading = !el('panel').hidden && activeTab === 'messages' && selectedThread === threadKey(row) && document.hasFocus();
      data.rows.push({...row,read:!data.initialized || row.historical === true || reading});
      seen.add(row.id);
    }
    data.cursor = Math.max(data.cursor, row.seq);
  }
  if (result.hasMore && cursor === data.cursor) throw Error('服务器分页未前进');
}
async function poll() {
  if (!pairId || !api || pollInProgress) return;
  const current = generation;
  pollInProgress = true;
  try {
    const status = await api.status();
    if (generation !== current) return;
    dotChannel = String(status?.dotChannel || '');
    if (dotChannel) for (const row of data.outgoing) {
      if (!row.messageId && row.state === 'sent' && /^\d+\.\d+$/.test(row.threadId)) row.threadId = 'dm:'+dotChannel+':'+row.threadId;
    }
    slackState = String(status?.slack || '');
    connectionError = slackState === 'error' ? String(status.slackDetail || 'Slack 暂时未连接') : '';
    // An initial empty server store while it is bootstrapping is not a complete inbox.
    let hasMore = true;
    let changed = false;
    while (hasMore) {
      const result = await api.messages(data.cursor,100);
      if (generation !== current) return;
      const last = data.cursor;
      mergePage(result);
      changed ||= last !== data.cursor;
      hasMore = result.hasMore;
      if (!hasMore && !data.initialized && slackState === 'ready') { data.initialized = true; changed = true; }
      if (changed) { trimHistory(); save(); }
    }
    inboxError = connectionError;
  } catch (error) {
    if (generation !== current) return;
    inboxError = connectionError = detail(error);
  } finally {
    if (generation === current) {
      pollInProgress = false;
      drawBadge();
      if (activeTab === 'messages') drawMessages();
      if (activeTab === 'connection') drawConnection();
    }
  }
}
function recordResult(row,res) {
  if (!res || !['sent','pending','uncertain','failed'].includes(res.state)) throw Error('未收到有效投递回执');
  row.state = res.state;
  row.error = String(res.error || '');
  row.missing = false;
  if (row.state === 'sent' && typeof res.id === 'string' && res.id) {
    // The Slack timestamp of our top-level post is the thread identifier for Dot's reply.
    if (selectedThread === row.threadId) selectedThread = /^\d+\.\d+$/.test(res.id) ? 'dm:'+dotChannel+':'+res.id : res.id;
    row.threadId = /^\d+\.\d+$/.test(res.id) ? 'dm:'+dotChannel+':'+res.id : res.id;
  }
}
async function transmit(row) {
  if (inFlight.has(row.requestId)) return;
  const current = generation;
  inFlight.add(row.requestId);
  row.state = 'sending'; row.error = ''; row.missing = false;
  save(); drawThread();
  try {
    const res = await api.reply({requestId:row.requestId,messageId:row.messageId,text:row.text});
    if (generation !== current) return;
    recordResult(row,res);
  } catch(error) {
    if (generation !== current) return;
    row.state = 'uncertain';
    row.error = detail(error);
  } finally {
    if (generation === current) {
      inFlight.delete(row.requestId); save();
      if (activeTab === 'messages') drawMessages();
    }
  }
}
async function retry(requestId, automatic = false) {
  const row = data.outgoing.find(x => x.requestId === requestId);
  if (!row || inFlight.has(requestId)) return;
  if (!automatic && (row.state === 'failed' || row.missing)) {
    // Only a definitive rejection warrants a new request ID. A missing request uses its original ID.
    if (row.state === 'failed') row.requestId = crypto.randomUUID();
    await transmit(row);
    return;
  }
  const current = generation;
  inFlight.add(requestId);
  if(!automatic) drawThread();
  try {
    const result = await api.replyStatus(requestId);
    if (generation !== current || !data.outgoing.includes(row)) return;
    if (!result || result.state === 'missing') {
      // Replay only a fresh, explicitly requested send with its original id.
      if (!automatic || (row.autoCheck && !row.replayed && Date.now()-Date.parse(row.timestamp)<120000)) {
        row.replayed = true; save(); inFlight.delete(requestId);
        await transmit(row); return;
      }
      row.missing = true; row.state = 'uncertain';
      row.error = '服务器未记录这条请求，可点重新发送。';
    } else recordResult(row,result);
  } catch (error) {
    if (generation !== current) return;
    row.error = detail(error);
  } finally {
    if (generation === current) {
      inFlight.delete(requestId); save(); if(activeTab==='messages') drawMessages();
    }
  }
}
async function submit() {
  const text = el('draft').value.trim();
  if (Array.from(text).length > 3000) { setNote('reply-note','一条消息最多 3000 字，请缩短后发送。'); return; }
  const target = data.rows.filter(row => threadKey(row) === selectedThread).at(-1) || (selectedThread?.startsWith('dm:') && data.outgoing.some(row=>row.threadId===selectedThread&&row.state==='sent') ? {id:selectedThread} : null);
  const isNew = selectedThread === NEW_THREAD;
  if ((!target && !isNew) || !text || !pairId) return;
  const pendingDuplicate = data.outgoing.find(row => (row.threadId === selectedThread || (isNew && !row.messageId)) && row.text === text && ['sending','pending','uncertain'].includes(row.state));
  if (pendingDuplicate) {
    if (isNew) openThread(pendingDuplicate.threadId);
    setNote('reply-note','这条消息的送达状态尚未确定，请在原消息上核对。');
    return;
  }
  const requestId = crypto.randomUUID();
  const row = {autoCheck:true,threadId:isNew ? 'local:'+requestId : selectedThread, messageId:isNew ? '' : target.id, text,requestId,state:'sending',timestamp:new Date().toISOString()};
  delete data.drafts[selectedThread]; data.outgoing.push(row);
  selectedThread = row.threadId;
  el('draft').value = ''; setNote('reply-note',''); updateSendButton();
  await transmit(row);
}
function setupMotion() {
  const vid = el('motion');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let playing = '', bad = new Set();
  function play(mode) {
    if (reduced.matches || bad.has(mode)) { vid.hidden = true; vid.pause(); return; }
    if (playing === mode && !vid.paused) return;
    playing = mode;
    vid.hidden = true; vid.loop = mode === 'idle'; vid.src = './assets/'+mode+'.webm';
    vid.play().catch(() => { if (playing === mode) vid.hidden = true; });
  }
  vid.addEventListener('playing',() => { vid.hidden = false; el('portrait').hidden = true; });
  vid.addEventListener('loadstart',() => { el('portrait').hidden = false; });
  vid.addEventListener('error',() => {
    if (playing) bad.add(playing);
    vid.hidden = true; el('portrait').hidden = false;
    if (playing === 'wave') play('idle');
  });
  vid.addEventListener('ended',() => play('idle'));
  reduced.addEventListener('change',() => { el('portrait').hidden = false; play('idle'); });
  play('idle');
  return () => { if (!bad.has('wave')) play('wave'); };
}
const wave = setupMotion();
function wireDrag(element, allowClick) {
  let start = null, dragged = false;
  element.addEventListener('pointerdown',event => {
    if (event.button !== 0) return;
    dragged = false;
    start = [event.screenX,event.screenY];
    element.setPointerCapture(event.pointerId);
    api?.dragStart();
  });
  element.addEventListener('pointermove',event => {
    if (!start || !event.buttons) return;
    if (Math.hypot(event.screenX-start[0],event.screenY-start[1]) < 4 && !dragged) return;
    dragged = true; api?.dragMove();
  });
  function end() { if (start) api?.dragEnd(); start = null; }
  element.addEventListener('pointerup',end);
  element.addEventListener('pointercancel',end);
  element.addEventListener('click',() => {
    if (!dragged && allowClick) { wave(); openTab(pairId ? 'quota' : 'connection'); }
    dragged = false;
  });
}

async function start() {
  if (booted || booting || !window.petAPI) { redraw(); return; }
  booting = true; api = window.petAPI;
  try {
    const state = await api.pairing();
    switchPair(state?.paired ? String(state.pairId || '') : '');
    api.onCommand?.(command => {
      if (command?.type === 'deleteThread') { deleteLocalThread(command.target); return; }
      if (command === 'pair') { openTab('connection'); void pair(); }
      if (command === 'quota' || command === 'messages') openTab(command);
      if (command === 'show') { drawBadge(); void poll(); }
    });
    booted = true;
    if (!pairId) openTab('connection');
    else { redraw(); void poll(); }
    setInterval(() => { void poll(); },5000);
    setInterval(() => {
      for (const row of data.outgoing) {
        if (!inFlight.has(row.requestId) && (row.state==='pending' || row.state==='uncertain') &&
            Date.now()-Date.parse(row.timestamp)<600000) void retry(row.requestId,true);
      }
    },2000);
  } catch(error) {
    openTab('connection'); setNote('connect-error',detail(error));
    window.setTimeout(start,5000);
  } finally { booting = false; }
}
for (const button of tabs) button.addEventListener('click',() => openTab(button.dataset.tab));
el('collapse').addEventListener('click',collapse);
el('refresh').addEventListener('click',() => void refreshQuota());
el('pair').addEventListener('click',() => void pair());
el('hide-app').addEventListener('click',() => api?.minimize());
el('quit-app').addEventListener('click',() => api?.exit());
el('compose-new').addEventListener('click',() => { openThread(NEW_THREAD); el('draft').focus(); });
el('timeline').addEventListener('contextmenu',event => showThreadMenu(event,selectedThread));
el('back').addEventListener('click',() => openTab('messages'));
el('notice').addEventListener('click',() => {
  const row = data.rows.filter(r => visibleDot(r) && !r.read).at(-1);
  if (row) openThread(threadKey(row)); else openTab('connection');
});
el('draft').addEventListener('input',() => {
  if (selectedThread) {
    if (el('draft').value) data.drafts[selectedThread] = el('draft').value;
    else delete data.drafts[selectedThread];
    save();
  }
  updateSendButton();
});
el('draft').addEventListener('keydown',event => {
  if (!event.isComposing && event.keyCode !== 229 && event.key === 'Enter' && !event.shiftKey && !event.altKey) {
    event.preventDefault(); if (!event.repeat) void submit();
  }
});
el('composer').addEventListener('submit',event => { event.preventDefault(); if (!event.repeat) void submit(); });
document.addEventListener('keydown',event => { if (event.key === 'Escape' && !event.isComposing) collapse(); });
el('character').addEventListener('contextmenu',event => { event.preventDefault(); api?.menu(); });
wireDrag(el('character'),true);
wireDrag(document.querySelector('.bubble-top h1'),false);
window.addEventListener('pet-api-ready',() => void start());
window.addEventListener('online',() => void poll());
void start();

document.addEventListener('keydown',event=>{
  if (!['ArrowUp','ArrowDown'].includes(event.key)||event.defaultPrevented||event.isComposing||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey||el('panel').hidden) return;
  if (event.target.closest('textarea,input,[contenteditable=true]')) return;
  const area=[...el('panel').querySelectorAll('.scroll')].find(e=>e.getClientRects().length&&e.scrollHeight>e.clientHeight);
  if(area){event.preventDefault();area.scrollBy(0,event.key==='ArrowDown'?40:-40)}
});
