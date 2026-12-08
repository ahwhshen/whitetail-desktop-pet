"use strict";
const {contextBridge, ipcRenderer} = require("electron");
const invoke = (name, ...args) => ipcRenderer.invoke("pet:" + name, ...args);
const api = {
  pairing:() => invoke("pairing"),
  importPair:() => invoke("importPair"),
  status:() => invoke("status"),
  quota:() => invoke("quota"),
  messages:(after,limit) => invoke("messages", after, limit),
  replyStatus:id => invoke("replyStatus",id),
  reply:payload => invoke("reply", payload),
  threadMenu:target => invoke("threadMenu",target),
  menu:() => invoke("menu"), minimize:() => invoke("hide"), exit:() => invoke("exit"),
  dragStart:() => ipcRenderer.send("pet:drag", "start"),
  dragMove:() => ipcRenderer.send("pet:drag", "move"),
  dragEnd:() => ipcRenderer.send("pet:drag", "end"),
  onCommand:callback => {
    if (typeof callback !== "function") throw new Error("无效的窗口回调。");
    const listener = (_event, command) => callback(command);
    ipcRenderer.on("pet:command", listener);
    return () => ipcRenderer.removeListener("pet:command", listener);
  }
};
contextBridge.exposeInMainWorld("petAPI", api);

// Keep transparent space click-through while character/card controls stay interactive.
// Native forwarding still reports mouse moves over an ignored transparent window on Windows.
window.addEventListener("DOMContentLoaded", () => {
  ipcRenderer.on("pet:anchor",(_event,anchor)=>{
    document.documentElement.classList.toggle("pet-side-left",anchor.left);
    document.documentElement.classList.toggle("pet-side-top",anchor.top);
  });
  let last='';
  function updateShape(){
    const rectangles=Array.from(document.querySelectorAll('[data-pet-hit]')).map(e=>e.getBoundingClientRect()).filter(r=>r.width&&r.height).map(r=>({x:Math.floor(r.left)-3,y:Math.floor(r.top)-3,width:Math.ceil(r.width)+6,height:Math.ceil(r.height)+6}));
    const key=JSON.stringify(rectangles);
    if(key!==last&&rectangles.length){last=key;ipcRenderer.send('pet:shape',rectangles)}
  }
  const observer=new ResizeObserver(updateShape);
  document.querySelectorAll('[data-pet-hit]').forEach(e=>observer.observe(e));
  new MutationObserver(updateShape).observe(document.body,{subtree:true,attributes:true,childList:true});
  window.addEventListener('resize',updateShape);updateShape();
});
