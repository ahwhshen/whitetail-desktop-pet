"use strict";

const {app,BrowserWindow,dialog,ipcMain,Menu,nativeImage,net,protocol,safeStorage,screen,session,Tray} = require("electron");
const {promises:fs} = require("node:fs");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {clampToArea,snapToArea} = require("./upstream-geometry.cjs");
const {validatePair,publicPair,request} = require("./connection.cjs");

const NAME = "ChatGPT";
const ORIGIN = "whitetail://ui";
const HOME = ORIGIN + "/pet.html";
const appRoot = __dirname;
app.setName(NAME);
app.setPath("userData",path.join(app.getPath("appData"),"WhiteTailDotCompanion"));
if (process.platform === "win32") app.setAppUserModelId("WhiteTail.DotCompanion");
protocol.registerSchemesAsPrivileged([{scheme:"whitetail", privileges:{
  standard:true, secure:true, supportFetchAPI:true, stream:true
}}]);

let win, tray, pair = null, drag = null, quitting = false, restoring = false;
let anchor = {left:false,top:false};
function drawAnchor() { win.webContents.send("pet:anchor",anchor); }
const dataFile = name => path.join(app.getPath("userData"),name);

async function atomicWrite(destination,data) {
  await fs.mkdir(path.dirname(destination),{recursive:true});
  const temp = destination + ".tmp-" + require("node:crypto").randomUUID();
  try {
    await fs.writeFile(temp,data,{flag:"wx",mode:0o600});
    await fs.rename(temp,destination);
  } finally { await fs.rm(temp,{force:true}).catch(()=>{}); }
}
async function pairingFiles() {
  const names = await fs.readdir(app.getPath("userData"));
  return names.filter(name => /^pairing-[0-9]{16}\.bin$/.test(name)).sort().reverse();
}
function decodePair(bytes) {
  return validatePair(JSON.parse(safeStorage.decryptString(bytes)));
}
async function readPair() {
  const names = [...await pairingFiles(), "pairing.bin"];
  let damaged = false;
  for (const name of names) {
    try { return decodePair(await fs.readFile(dataFile(name))); }
    catch (error) { if (error.code !== "ENOENT") damaged = true; }
  }
  if (damaged) dialog.showErrorBox(NAME,"配对信息无法读取，请重新导入配对文件。");
  return null;
}
async function savePair(next) {
  const names = await pairingFiles();
  const generation = names.length ? Number(names[0].slice(8,24)) + 1 : 1;
  const dest = dataFile("pairing-" + String(generation).padStart(16,"0") + ".bin");
  const encrypted = safeStorage.encryptString(JSON.stringify(next));
  const handle = await fs.open(dest,"wx",0o600);
  try {
    try { await handle.writeFile(encrypted); await handle.sync(); }
    finally { await handle.close(); }
    const restored = decodePair(await fs.readFile(dest));
    if (publicPair(restored).pairId !== publicPair(next).pairId) throw new Error("配对保存校验失败。");
  } catch (error) {
    await fs.rm(dest,{force:true}).catch(()=>{});
    throw error;
  }
  for (const name of [...names,"pairing.bin"]) await fs.rm(dataFile(name),{force:true}).catch(()=>{});
}
let pairingDialog;
function importPair() {
  if (pairingDialog) return pairingDialog;
  pairingDialog = (async () => {
    const picked = await dialog.showOpenDialog(win,{
      title:"选择服务器生成的 client-pairing.json",properties:["openFile"],
      filters:[{name:"配对文件",extensions:["json"]}]
    });
    if (picked.canceled) return {...publicPair(pair),cancelled:true};
    if (!safeStorage.isEncryptionAvailable()) throw new Error("本机安全存储尚不可用。");
    if (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")
      throw new Error("请先启用系统密钥环。");
    const file = picked.filePaths[0], stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 16384) throw new Error("配对文件大小不正确。");
    const next = validatePair(JSON.parse((await fs.readFile(file,"utf8")).replace(/^\uFEFF/,"")));
    await savePair(next);
    pair = next;
    return publicPair(pair);
  })().finally(() => {pairingDialog = null;});
  return pairingDialog;
}

function trusted(event) {
  return Boolean(win && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame && event.senderFrame.url === HOME);
}
function handle(name,callback) {
  ipcMain.handle("pet:"+name,(event,...args) => {
    if (!trusted(event)) throw new Error("未知窗口。");
    return callback(...args);
  });
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function registerIPC() {
  handle("pairing",() => publicPair(pair));
  handle("importPair",importPair);
  handle("status",() => request(pair,"/v1/status"));
  handle("quota",() => request(pair,"/v1/quota",undefined,25000));
  handle("messages",(after=0,limit=50) => {
    if (!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>100)
      throw new Error("无效的收件请求。");
    return request(pair,"/v1/messages?after="+after+"&limit="+limit);
  });
  handle("replyStatus",async requestId => {
    if (typeof requestId!=="string" || !UUID.test(requestId)) throw new Error("无效的请求编号。");
    try { return await request(pair,"/v1/replies/"+requestId); }
    catch(error) { if(error.statusCode===404) return {state:"missing"}; throw error; }
  });
  handle("reply",value => {
    if (!value || typeof value.requestId !== "string" ||
        !UUID.test(value.requestId) ||
        typeof value.messageId!=="string" || value.messageId.length>160 ||
        typeof value.text!=="string" || !value.text.trim() || Array.from(value.text).length>3000)
      throw new Error("请检查消息内容，回复最多 3000 字。");
    return request(pair,"/v1/replies",{requestId:value.requestId,messageId:value.messageId,text:value.text},25000);
  });
  handle("threadMenu", target => {
    if (!target || typeof target.key !== "string" || typeof target.pairId !== "string") return;
    Menu.buildFromTemplate([{label:"删除该对话",click:() => {
      win.webContents.send("pet:command",{type:"deleteThread",target});
    }}]).popup({window:win});
  });
  handle("menu",() => {buildMenu().popup({window:win});});
  handle("hide",() => win.hide());
  handle("exit",() => {quitting = true; app.quit();});
  ipcMain.on("pet:shape",(event,rects)=>{
    if(trusted(event)&&Array.isArray(rects)&&rects.length>0&&rects.length<=8&&rects.every(r=>r&&['x','y','width','height'].every(k=>Number.isInteger(r[k])&&Math.abs(r[k])<8192)&&r.width>0&&r.height>0))win.setShape(rects);
  });
  ipcMain.on("pet:drag",(event,phase) => {
    if (!trusted(event)) return;
    if (phase==="start") {
      const pointer=screen.getCursorScreenPoint(), b=win.getBounds(), inset=petInset(b.width);
      const centerX=b.x+(anchor.left ? inset.x : b.width-inset.x);
      const centerY=b.y+(anchor.top ? inset.y : b.height-inset.y);
      drag={dx:centerX-pointer.x,dy:centerY-pointer.y};
    } else if (phase==="move"&&drag) {
      const pointer=screen.getCursorScreenPoint(), area=screen.getDisplayNearestPoint(pointer).workArea;
      const centerX=pointer.x+drag.dx, centerY=pointer.y+drag.dy;
      const size=windowBounds(area), inset=petInset(size.width);
      const left=centerX < area.x+area.width/2, top=centerY < area.y+area.height/2;
      if (anchor.left!==left || anchor.top!==top) { anchor={left,top};drawAnchor(); }
      const x=centerX-(left?inset.x:size.width-inset.x);
      const y=centerY-(top?inset.y:size.height-inset.y);
      win.setBounds(windowBounds(area,x,y));
    } else if(phase==="end"&&drag) {
      drag=null;
      const b=win.getBounds(),area=screen.getDisplayMatching(b).workArea;
      win.setBounds(snapToArea(b,area,true,anchor.left).bounds);
      savePosition();
    }
  });
}
function petInset(width) { return width<=520 ? {x:69,y:83} : {x:94,y:103}; }
function windowBounds(area,x,y) {
  const width=Math.min(620,area.width),height=Math.min(510,area.height);
  return clampToArea({width,height,
    x:Number.isFinite(x)?x:area.x+area.width-width-10,
    y:Number.isFinite(y)?y:area.y+area.height-height-10},area);
}
function savePosition() {
  if (!win||win.isDestroyed()) return;
  const {x,y}=win.getBounds();
  atomicWrite(dataFile("position.json"),JSON.stringify({x,y,anchor})).catch(()=>{});
}
async function initialBounds() {
  const primary=screen.getPrimaryDisplay().workArea;
  try {
    const {x,y,anchor:saved}=JSON.parse(await fs.readFile(dataFile("position.json"),"utf8"));
    if(Number.isSafeInteger(x)&&Number.isSafeInteger(y)) {
      anchor={left:saved?.left===true,top:saved?.top===true};
      const nearest=screen.getDisplayMatching({x,y,width:620,height:510});
      return windowBounds(nearest.workArea,x,y);
    }
  } catch {}
  return windowBounds(primary);
}
function wake(action) {
  if (!win||win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  if(action) win.webContents.send("pet:command",action);
}
function buildMenu(){
  return Menu.buildFromTemplate([
    {label:"显示龙娘",click:()=>wake("show")},
    {label:"查看额度",click:()=>wake("quota")},
    {label:"查看 Dot 来信",click:()=>wake("messages")},
    {label:"导入配对文件…",click:()=>wake("pair")},
    {type:"separator"},
    {label:"重置位置",click:()=>{anchor={left:false,top:false};drawAnchor();win.setBounds(windowBounds(screen.getPrimaryDisplay().workArea));savePosition();wake("show");}},
    {label:"隐藏到托盘",click:()=>win.hide()},
    {label:"退出",click:()=>{quitting=true;app.quit();}}
  ]);
}
function allowedResource(relative) {
  if (["pet.html","pet.css","pet.js","upstream-quota.js"].includes(relative)) return true;
  return /^(?:assets|upstream)\/[a-zA-Z0-9._/-]+\.(?:png|css|webm|gif|webp|svg|woff2)$/.test(relative) &&
    !relative.split("/").some(x=>x==="."||x===".."||!x);
}
async function start() {
  pair = await readPair();
  protocol.handle("whitetail",req => {
    const url=new URL(req.url);
    if(url.protocol!=="whitetail:" || url.hostname!=="ui" || req.method!=="GET") return new Response(null,{status:403});
    let relative;
    try {relative=decodeURIComponent(url.pathname.slice(1));} catch {return new Response(null,{status:400});}
    if(!allowedResource(relative)) return new Response(null,{status:404});
    const headers = {};
    const range = req.headers.get("range");
    if (range) headers.Range = range;
    return net.fetch(pathToFileURL(path.join(appRoot,relative)).href,{headers});
  });
  session.defaultSession.setPermissionRequestHandler((_wc,_perm,cb)=>cb(false));
  session.defaultSession.setPermissionCheckHandler(()=>false);
  // Only packaged frontend resources are fetched by the renderer. The authenticated
  // fixed-route requests above run independently in the main process.
  session.defaultSession.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*","ws://*/*","wss://*/*"]},
    (_details,cb)=>cb({cancel:true}));
  registerIPC();
  const icon=nativeImage.createFromPath(path.join(appRoot,"assets","dragon.png"));
  win=new BrowserWindow({...await initialBounds(),transparent:true,frame:false,resizable:false,
    alwaysOnTop:true,skipTaskbar:true,show:false,backgroundColor:"#00000000",hasShadow:false,
    title:NAME,icon:icon.isEmpty()?undefined:icon,
    webPreferences:{preload:path.join(appRoot,"preload.cjs"),sandbox:true,contextIsolation:true,
      nodeIntegration:false,backgroundThrottling:false,devTools:false,webSecurity:true,webviewTag:false}});
  Menu.setApplicationMenu(null);
  win.setIgnoreMouseEvents(false);
  win.on("blur",()=>{if(drag){drag=null;savePosition();}});
  win.on("close",e=>{if(!quitting){e.preventDefault();win.hide();}});
  win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
  win.webContents.on("will-navigate",(e,u)=>{if(u!==HOME)e.preventDefault();});
  win.webContents.on("will-attach-webview",e=>e.preventDefault());
  win.webContents.on("render-process-gone",(_e,details)=>{
    if (!quitting && !restoring && details.reason!=="clean-exit") {
      restoring=true;win.webContents.reload();setTimeout(()=>{restoring=false;},5000);
    }
  });
  let trayIcon = icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({width:32,height:32});
  tray=new Tray(trayIcon);tray.setToolTip(NAME);tray.setContextMenu(buildMenu());
  tray.on("click",()=>wake("show"));tray.on("double-click",()=>wake("messages"));
  win.webContents.on("did-finish-load",drawAnchor);
  win.once("ready-to-show",()=>win.showInactive());
  await win.loadURL(HOME);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance",()=>wake("show"));
  app.on("before-quit",()=>{quitting=true;});
  app.whenReady().then(start).catch(e=>{dialog.showErrorBox(NAME,e.message);quitting=true;app.quit();});
}
