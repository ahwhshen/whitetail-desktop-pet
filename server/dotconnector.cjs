const {spawn}=require('node:child_process'),readline=require('node:readline');
const cfg=JSON.parse(require('fs').readFileSync(process.env.LOCALAPPDATA+'/WhiteTailRelay/server.json','utf8').replace(/^\uFEFF/,''));
async function session(fn){
const child=spawn(cfg.codexPath,['app-server'],{stdio:['pipe','pipe','ignore'],windowsHide:true});const pending=new Map();let n=0;
const write=x=>child.stdin.write(JSON.stringify(x)+'\n');
readline.createInterface({input:child.stdout}).on('line',l=>{try{const m=JSON.parse(l);if(m.method&&m.id!=null)write({id:m.id,error:{code:-32601,message:'unsupported'}});else if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}}catch{}});
const call=(method,params)=>new Promise((res,rej)=>{const id=++n,t=setTimeout(()=>{pending.delete(id);rej(Error(method+' timed out'))},45000);pending.set(id,m=>{clearTimeout(t);m.error?rej(Error(method+': '+String(m.error.message).slice(0,160))):res(m.result)});write({id,method,params})});
try{await call('initialize',{clientInfo:{name:'whitetail',title:'WhiteTail',version:'1'},capabilities:{experimentalApi:true}});write({method:'initialized'});const r=await call('thread/start',{ephemeral:true,cwd:process.env.TEMP,approvalPolicy:'never',sandbox:'read-only'});return await fn(call,r.thread.id)}finally{child.kill()}}
async function inventory(call,id){let cursor=null;const result=[];do{const v=await call('mcpServerStatus/list',{threadId:id,cursor,limit:50});for(const s of v.data)result.push({name:s.name,tools:Object.keys(s.tools||{}).filter(k=>k.includes('slack_send_message'))});cursor=v.nextCursor}while(cursor);return result}
module.exports={session,inventory};if(require.main===module)session(inventory).then(v=>console.log(JSON.stringify(v))).catch(e=>{console.log(e.message);process.exitCode=1});
