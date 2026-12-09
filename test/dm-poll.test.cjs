'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {relay,desktop,start,day,stamp,id,channel} = require('./dm-fixture.cjs');

test('48-hour root, five-second-old reply, root unknown to this relay', async t => {
  const f = relay(t,{echoParent:true});
  const root = f.root(start-2*day);
  f.reply(root,start-day-1000);
  const fresh = f.reply(root,start-5);
  await f.boot();
  const rows = (await f.messages()).messages;
  assert.deepEqual(rows.map(r => [r.id,r.threadId,r.historical]),[[id(fresh.ts),id(root.ts),true]]);
  assert.ok(f.calls.some(c => c.method === 'conversations.replies' && c.args.ts === root.ts));
});

test('upgrade reuses a pre-existing channel watermark without an archive watermark', async t => {
  const f = relay(t);
  f.seedCursor(start-20);
  const root = f.root(start-2*day,'owner');
  const reply = f.reply(root,start-5);
  await f.boot();
  assert.deepEqual((await f.messages()).messages.map(r => [r.id,r.historical]),[[id(reply.ts),false]]);
});

test('three days offline, top-level message from two days ago', async t => {
  const f = relay(t);
  await f.boot();
  const missed = f.root(start+day);
  await f.poll(3*day);
  assert.deepEqual((await f.messages()).messages.map(r => [r.id,r.historical]),[[id(missed.ts),false]]);
});

test('three days offline, older parent and replies throughout the gap', async t => {
  const f = relay(t);
  const root = f.root(start-7*day,'owner');
  await f.boot();
  const expected = [f.reply(root,start+50),f.reply(root,start+day),f.reply(root,start+2*day)];
  await f.poll(3*day);
  assert.deepEqual((await f.messages()).messages.map(r => r.id),expected.map(r => id(r.ts)));
});

for (const timePages of [false,true]) {
  test('history + replies pagination, relay after/hasMore, overlap and durable IDs ('+(timePages?'time':'cursor')+')', async t => {
    const f = relay(t,{timePages});
    const root = f.root(start-500,'owner');
    const expected = [];
    for (let i=1;i<=7;i++) {
      expected.push(f.reply(root,start-500+i));
      expected.push(f.root(start-300+i));
    }
    f.reply(root,start-10,'owner');
    f.reply(root,start-9,'unrelated');
    // Different IDs with identical text/timestamps in the same millisecond.
    expected.push(f.reply(root,start-6.000002),f.reply(root,start-6.000001));
    await f.boot();
    const all = [];
    let page;
    do {
      page = await f.messages(all.at(-1)?.seq || 0,3);
      assert.ok(!page.hasMore || page.messages.length === 3);
      all.push(...page.messages);
    } while (page.hasMore);
    assert.deepEqual(all.map(r => r.id).sort(),expected.map(r => id(r.ts)).sort());
    assert.ok(all.every((r,i) => !i || r.seq > all[i-1].seq));
    await f.poll();
    await f.boot();
    assert.deepEqual((await f.messages()).messages,all);
  });
}

test('page failure leaves watermark in place, restart fills in missing rows once', async t => {
  const f = relay(t);
  await f.boot();
  const root = f.root(start+1);
  const replies = [2,3,4,5,6].map(s => f.reply(root,start+s));
  f.fail = (method,args) => method === 'conversations.replies' && args.cursor;
  await f.poll();
  assert.equal((await f.state()).slack,'error');
  assert.equal(Number(f.watermark()),start);
  f.fail = null;
  await f.boot();
  assert.equal((await f.state()).slack,'ready');
  assert.deepEqual((await f.messages()).messages.map(r => r.id).sort(),[root,...replies].map(r => id(r.ts)).sort());
});

test('Retry-After on page two retries that page without restarting page one', async t => {
  const f = relay(t);
  for (let i=1;i<=5;i++) f.root(start-i);
  let limited = true;
  f.fail = (method,args) => {
    if (method === 'conversations.history' && args.cursor && limited) { limited = false; return 429; }
  };
  await f.boot();
  assert.equal((await f.state()).slack,'ready');
  assert.deepEqual(f.delays,[4000]);
  assert.deepEqual(f.calls.filter(c => c.method==='conversations.history').map(c => c.args.cursor),[undefined,'2','2','4']);
  assert.equal((await f.messages()).messages.length,5);
});

test('foreground stays incremental, an old first reply survives intervening polls and restart', async t => {
  const f = relay(t);
  const root = f.root(start-5*day,'owner');
  await f.boot();
  f.calls.length = 0;
  const first = f.reply(root,start+1);
  const recent = f.root(start+2);
  await f.poll(15);
  assert.ok(f.calls.filter(c => c.method === 'conversations.history').every(c => Number(c.args.oldest)>0));
  assert.deepEqual((await f.messages()).messages.map(r => r.id),[id(recent.ts)]);
  for (let i=0;i<3;i++) await f.poll(60);
  await f.boot();
  await f.poll(200);
  assert.deepEqual((await f.messages()).messages.map(r => r.id),[id(recent.ts),id(first.ts)]);
});

test('local delete survives overlap and reload, new reply reopens only the new content', async t => {
  const f = relay(t);
  const root = f.root(start-100);
  await f.boot();
  const pet = desktop(f);
  await pet.poll();
  const before = pet.snapshot();
  assert.equal(before.rows.length,1);
  assert.ok(before.rows[0].read);
  pet.run(`selectedThread = data.rows[0].threadId;
    data.drafts[selectedThread] = 'draft';
    data.outgoing.push({threadId:selectedThread,requestId:'test',text:'sent',state:'sent'});
    deleteLocalThread({key:selectedThread,pairId:'test-pair'}); data=load()`);
  await f.poll();
  await pet.poll();
  const deleted = pet.snapshot();
  assert.equal(deleted.cursor,before.cursor);
  assert.deepEqual([deleted.rows,deleted.outgoing,deleted.drafts],[[],[],{}]);
  assert.equal((await f.messages()).messages.length,1);
  const reply = f.reply(root,start+2*day-5);
  await f.poll(2*day);
  await pet.poll();
  assert.deepEqual(pet.snapshot().rows.map(r => [r.id,r.threadId,r.read]),[[id(reply.ts),id(root.ts),false]]);
  assert.deepEqual(f.sends,[]);
});

test('quota is proxied, compose and reply stay top-level with idempotent receipts', async t => {
  const f = relay(t);
  const target = f.root(start-60);
  await f.boot();
  assert.deepEqual((await f.request('GET','/v1/quota')).body.windows,[{remainingPercent:73}]);
  assert.deepEqual([f.proxies[0].hostname,f.proxies[0].port,f.proxies[0].path],['127.0.0.1',18643,'/v1/quota']);
  for (const [i,messageId] of ['',id(target.ts)].entries()) {
    const requestId = '00000000-0000-0000-0000-00000000000'+i;
    const body = {messageId,text:'mock '+i,requestId};
    const pending = await f.request('POST','/v1/replies',body);
    assert.deepEqual([pending.code,pending.body.state],[202,'pending']);
    const receipt = await f.request('GET','/v1/replies/'+requestId);
    assert.deepEqual(receipt.body,{state:'sent',requestId,id:id(stamp(f.now))});
    assert.deepEqual(await f.request('POST','/v1/replies',body),receipt);
    f.now++;
  }
  assert.deepEqual(f.sends,[[channel,'mock 0'],[channel,'mock 1']]);
});

test('failed archive page is retried after restart, even after a newer foreground watermark', async t => {
  const f = relay(t,{pageSize:2});
  const parent = f.root(start-4*day,'owner');
  await f.boot();
  const replies = [5,6,7,8,9].map(s => f.reply(parent,start+s));
  await f.poll(200);
  const before = f.watermark();
  let interrupted = false;
  f.fail = (method,args) => {
    if (method === 'conversations.replies' && args.cursor) { interrupted = true; return true; }
  };
  await f.poll(400);
  assert.ok(interrupted);
  assert.equal((await f.state()).slack,'error');
  assert.equal(f.watermark(),before);
  assert.deepEqual((await f.messages()).messages.map(r => r.id),replies.slice(0,2).map(r => id(r.ts)));
  f.now += day;
  f.fail = null;
  await f.boot();
  assert.deepEqual((await f.messages()).messages.map(r => r.id),replies.map(r => id(r.ts)));
});

test('a reply arriving during an archive scan uses the next window', async t => {
  const f = relay(t);
  const parent = f.root(start-4*day,'owner');
  f.reply(parent,start-2);
  let late;
  f.fail = method => {
    if (method === 'conversations.replies' && !late) {
      f.now += 600;
      late = f.reply(parent,f.now-1);
    }
  };
  await f.boot();
  assert.ok(late);
  assert.deepEqual((await f.messages()).messages.map(r => r.id),[id(stamp(start-2))]);
  f.calls.length = 0;
  await f.poll(15);
  assert.ok(f.calls.filter(c => c.method === 'conversations.history').every(c => Number(c.args.oldest)>0));
  await f.poll(300);
  assert.deepEqual((await f.messages()).messages.map(r => r.id),[id(stamp(start-2)),id(late.ts)]);
});

test('top-level message exactly at the last upper bound survives a slow first scan', async t => {
  const f = relay(t);
  const edge = f.root(start);
  let slow = true;
  f.fail = method => {
    if (method === 'conversations.history' && slow) { slow = false; f.now += 2*day; }
  };
  await f.boot();
  assert.deepEqual((await f.messages()).messages,[]);
  await f.poll(15);
  assert.deepEqual((await f.messages()).messages.map(r => r.id),[id(edge.ts)]);
});
