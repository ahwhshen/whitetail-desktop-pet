"use strict";

const https = require("node:https");
const net = require("node:net");
const tls = require("node:tls");
const crypto = require("node:crypto");

function validatePair(value) {
  if (!value || typeof value !== "object") throw new Error("配对文件格式不正确。");
  const {serverUrl, certSha256, token} = value;
  let url;
  try { url = new URL(serverUrl); } catch { throw new Error("配对文件中的服务器地址不正确。"); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password ||
      url.search || url.hash || url.pathname !== "/") throw new Error("服务器地址须为 HTTPS 主机地址。");
  const fingerprint = typeof certSha256 === "string" ? certSha256.replace(/:/g, "").toLowerCase() : "";
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error("配对文件缺少有效的 SHA-256 证书指纹。");
  if (typeof token !== "string" || !/^[\x21-\x7e]{20,1024}$/.test(token)) throw new Error("配对文件缺少有效的设备密钥。");
  return {serverUrl:url.origin, certSha256:fingerprint, token};
}

function publicPair(pair) {
  return pair ? {
    paired:true, pairId:crypto.createHash("sha256").update(pair.serverUrl + "\n" + pair.certSha256 + "\n" + pair.token).digest("hex")
  } : {paired:false, pairId:null};
}

// The HTTP agent receives the socket only after the exact paired certificate has been
// verified. Consequently an unpaired server cannot receive the bearer header or body.
class PinnedAgent extends https.Agent {
  constructor(pair) { super({keepAlive:false}); this.pair = pair; }
  createConnection(options, callback) {
    const hostname = new URL(this.pair.serverUrl).hostname.replace(/^\[|\]$/g, "");
    const socket = tls.connect({
      host:hostname, port:options.port || 443, servername:net.isIP(hostname) ? undefined : hostname,
      rejectUnauthorized:false, minVersion:"TLSv1.2", ALPNProtocols:["http/1.1"]
    });
    let done = false;
    function finish(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err) { socket.destroy(); callback(err); }
      else { callback(null, socket); }
    }
    const timer = setTimeout(() => finish(new Error("服务器 TLS 握手超时。")), 6000);
    socket.once("error", finish);
    socket.once("secureConnect", () => {
      const der = socket.getPeerCertificate().raw;
      const digest = der && crypto.createHash("sha256").update(der).digest("hex");
      if (digest !== this.pair.certSha256) return finish(new Error("服务器证书与配对信息不符。"));
      finish();
    });
  }
}

function request(pair, pathname, body, timeoutMs = 15000) {
  if (!pair) return Promise.reject(new Error("请先导入服务器生成的配对文件。"));
  const agent = new PinnedAgent(pair);
  return new Promise((resolve,reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = {Authorization:"Bearer " + pair.token, Accept:"application/json"};
    if (payload) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = payload.length;
    }
    const req = https.request(new URL(pathname, pair.serverUrl), {
      method:payload ? "POST" : "GET", headers, agent
    }, res => {
      let length = 0;
      const buffers = [];
      res.on("data", chunk => {
        length += chunk.length;
        if (length > 4 * 1024 * 1024) {
          res.destroy(new Error("服务器返回的数据过大。"));
        } else {
          buffers.push(chunk);
        }
      });
      res.once("error", reject);
      res.once("aborted", () => reject(new Error("服务器在数据接收完成前中断了连接。")));
      res.once("end", () => {
        let json;
        try { json = JSON.parse(Buffer.concat(buffers).toString("utf8")); }
        catch { reject(new Error("服务器响应不是有效的 JSON。")); return; }
        if (res.statusCode >= 200 && res.statusCode < 300) { resolve(json); return; }
        const isReplyState = pathname === "/v1/replies" && ["failed","uncertain","pending"].includes(json?.state);
        if (isReplyState) { resolve(json); return; }
        if (res.statusCode === 401 || res.statusCode === 403) {
          reject(new Error("服务器拒绝了设备凭据，请重新导入配对文件。")); return;
        }
        const failure=new Error(typeof json?.error === "string" ? json.error.slice(0,240) : "服务器返回 HTTP " + res.statusCode);
        failure.statusCode=res.statusCode;
        reject(failure);
      });
    });
    const timer = setTimeout(() => req.destroy(new Error("服务器请求超时。")), timeoutMs);
    req.once("close", () => { clearTimeout(timer); agent.destroy(); });
    req.once("error", e => {
      const pretty = {ECONNREFUSED:"服务器拒绝连接，请确认后台已启动。",ENOTFOUND:"无法解析服务器地址。",EHOSTUNREACH:"服务器当前不可达。",ECONNRESET:"服务器中断了连接。"};
      reject(pretty[e.code] ? new Error(pretty[e.code]) : e);
    });
    req.end(payload || undefined);
  });
}

module.exports = {validatePair, publicPair, request};
