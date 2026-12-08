const {session}=require('./dotconnector.cjs');
async function run(tool,args){return session(async(call,id)=>{
const v=await call('mcpServer/tool/call',{threadId:id,server:'codex_apps',tool:'slack.'+tool,arguments:args});
if(v.isError)throw Error('Slack connector rejected request');
for(const c of v.content||[])if(c.type==='text'){try{return JSON.parse(c.text)}catch{}}
return v.structuredContent||{};
})}
async function send(channel,text){const v=await run('slack_send_message',{channel_id:channel,message:text});if(v.message_context?.channel_id!==channel||!v.message_context?.message_ts)throw Error('No verified delivery receipt');return v.message_context.message_ts}
module.exports={send};
