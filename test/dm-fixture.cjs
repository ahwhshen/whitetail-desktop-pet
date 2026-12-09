'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');

const channel = 'D_TEST';
const config = { slackOwner:'owner', slackDot:'dot', slackTeam:'team', slackChannel:channel, pairToken:'local' };
const start = 1800000000;
const day = 86400;
const stamp = t => t.toFixed(6);
const id = ts => 'dm:' + channel + ':' + ts;
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function relay(t, {pageSize = 2, timePages = false, echoParent = false} = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const f = { now:start, calls:[], roots:[], sends:[], proxies:[], delays:[] };
  let handle, nextPoll;
  f.root = (time, user = 'dot') => {
    const root = { ts:stamp(time), user, text:'root', replies:[] };
    f.roots.push(root);
    return root;
  };
  f.reply = (root,time,user = 'dot') => {
    const message = { ts:stamp(time), thread_ts:root.ts, user, text:'reply' };
    root.replies.push(message);
    return message;
  };
  function simulate(method, args) {
    if (method === 'auth.test') return {team_id:'team',user_id:'owner'};
    if (method === 'users.info') return {user:{profile:{display_name:'Dot'}}};
    assert.equal(args.channel, channel);
    const after = Number(args.oldest || 0), before = Number(args.latest || Infinity);
    const inRange = m => Number(m.ts) > after && Number(m.ts) < before;
    let rows;
    if (method === 'conversations.history') {
      rows = f.roots.filter(inRange).map(({replies,...m}) => ({
        ...m, reply_count:replies.length, latest_reply:replies.map(r => r.ts).sort().at(-1)
      })).sort((a,b) => b.ts.localeCompare(a.ts));
    } else {
      assert.equal(method,'conversations.replies');
      const root = f.roots.find(r => r.ts === args.ts);
      assert.ok(root);
      rows = [root,...root.replies].filter(inRange).sort((a,b) => a.ts.localeCompare(b.ts));
      if (echoParent && !inRange(root)) rows.unshift(root);
    }
    const offset = Number(args.cursor || 0);
    const limit = Math.min(pageSize, Number(args.limit));
    const messages = rows.slice(offset, offset+limit);
    const more = offset + limit < rows.length;
    return {messages, has_more:more, response_metadata:{next_cursor:more && !timePages ? String(offset+limit) : ''}};
  }
  const modules = {
    'node:fs':{readFileSync:file => Buffer.from(file.endsWith('server.json') ? JSON.stringify(config) : 'fixture')},
    'node:sqlite':{DatabaseSync:class { constructor() { return db; } }},
    'node:path':path, 'node:crypto':require('node:crypto'),
    'node:https':{
      createServer:(_,cb) => { handle = cb; return {listen(){}}; },
      request:(options,cb) => ({on(){}, end(){
        f.proxies.push(options);
        cb({statusCode:200,pipe:res => res.end(JSON.stringify({windows:[{remainingPercent:73}]}))});
      }})
    },
    './dot-send.cjs':{send:async (...args) => { f.sends.push(args); return stamp(f.now); }}
  };
  f.boot = async () => {
    const context = {
      process:{env:{LOCALAPPDATA:'/fixture',WHITETAIL_SLACK_TOKEN:'fake'}},
      require:name => { assert.ok(Object.hasOwn(modules,name),name); return modules[name]; },
      Buffer, URL, URLSearchParams, AbortSignal,
      Date:class extends Date { static now() { return f.now*1000; } },
      setTimeout:(fn,delay) => {
        if (fn.name === 'poll') nextPoll = fn;
        else { f.delays.push(delay); queueMicrotask(fn); }
      },
      fetch:async (url,options) => {
        const method = url.split('/').pop(), args = Object.fromEntries(options.body);
        f.calls.push({method,args});
        const failure = f.fail?.(method,args);
        if (failure === 429) return {status:429,headers:{get:() => '4'}};
        const result = failure ? {ok:false,error:'temporary_error'} : {ok:true,...simulate(method,args)};
        return {status:200,json:async () => result};
      }
    };
    await vm.runInNewContext(read('server/dm.cjs'),context,{filename:'dm.cjs'});
  };
  f.poll = async (seconds = 15) => { f.now += seconds; await nextPoll(); };
  f.request = async (method,url,body) => {
    const req = {method,url,headers:{authorization:'Bearer local'}, async *[Symbol.asyncIterator](){ yield JSON.stringify(body); }};
    const result = {};
    await handle(req,{writeHead:code => {result.code = code;},end:text => {result.body = JSON.parse(text);}});
    return result;
  };
  f.messages = async (after = 0,limit = 100) => (await f.request('GET','/v1/messages?after='+after+'&limit='+limit)).body;
  f.state = async () => (await f.request('GET','/v1/status')).body;
  f.seedCursor = seconds => {
    db.exec('CREATE TABLE cursor(k TEXT PRIMARY KEY,v TEXT)');
    db.prepare('INSERT INTO cursor VALUES(?,?)').run(channel,String(seconds));
  };
  f.watermark = () => db.prepare('SELECT v FROM cursor WHERE k=?').get(channel)?.v;
  return f;
}

// Exercise pet.js with its own localStorage, merge, delete, save, load and poll.
function desktop(f) {
  const values = new Map(), elements = new Map();
  const element = () => ({
    hidden:true, value:'', children:[], addEventListener(){}, setAttribute(){}, pause(){},
    replaceChildren(){ this.children = []; }, append(...children){ this.children.push(...children); }
  });
  function get(id) { if (!elements.has(id)) elements.set(id,element()); return elements.get(id); }
  const context = vm.createContext({
    document:{getElementById:get,createElement:element,querySelector:get,querySelectorAll:() => [],addEventListener(){},hasFocus:() => false},
    window:{addEventListener(){}},matchMedia:() => ({matches:true,addEventListener(){}}),
    localStorage:{getItem:k => values.get(k),setItem:(k,v) => values.set(k,v)},
    bridge:{status:f.state,messages:f.messages}
  });
  vm.runInContext(read('client/pet.js'),context);
  const run = code => vm.runInContext(code,context);
  run("api=bridge; switchPair('test-pair')");
  return { run, poll:() => run('poll()'), snapshot:() => JSON.parse(run('JSON.stringify(data)')) };
}
module.exports = {relay,desktop,start,day,stamp,id,channel};
