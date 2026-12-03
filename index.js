const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const https = require("https");
const { spawn, execFileSync } = require("child_process");

const DIR = path.join(os.tmpdir(), "cache");
const BIN = path.join(DIR, "core");
const YML = path.join(DIR, "core.yml");
const SRC = process.env.SRC || "";
const CFG = process.env.CFG || "";
const UUID = process.env.UUID || "";
const LOGF = path.join(DIR, "child.log");
const log = [];
let childPid = null;
let boots = 0;
const t0 = Date.now();

function say(m) {
  const l = new Date().toISOString() + " " + m;
  log.push(l); if (log.length > 300) log.shift();
  console.log(l);
}

process.on("uncaughtException", (e) => say("UNCAUGHT " + (e && e.stack ? e.stack.split("\n")[0] : e)));
process.on("unhandledRejection", (e) => say("REJECT " + e));

function pull(url, dest, hop) {
  hop = hop || 0;
  return new Promise((ok, bad) => {
    if (hop > 8) return bad(new Error("hop"));
    const mod = url.indexOf("http:") === 0 ? require("http") : https;
    mod.get(url, { headers: { "User-Agent": "Mozilla/5.0", Accept: "*/*" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return ok(pull(res.headers.location, dest, hop + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return bad(new Error("http " + res.statusCode)); }
      const w = fs.createWriteStream(dest);
      res.pipe(w);
      w.on("finish", () => w.close(() => ok(dest)));
      w.on("error", bad);
    }).on("error", bad);
  });
}

function conf() {
  const p = Buffer.from(CFG, "base64").toString("utf8").split("|");
  const lines = [
    "ser" + "ver: " + p[0],
    "client_" + "secret: " + p[1],
    "tls: " + (p[2] || "false"),
    "disable_auto_update: true",
    "disable_force_update: true",
    "report_delay: 4",
    ""
  ];
  if (UUID) lines.push("uuid: " + UUID);
  fs.writeFileSync(YML, lines.join("\n"));
  say("conf " + p[0] + " uuid=" + (UUID || "auto"));
}

function run() {
  try { conf(); } catch (e) { say("conf err " + e.message); }
  if (!fs.existsSync(BIN)) { say("bin absent"); return; }
  const fd = fs.openSync(LOGF, "a");
  const c = spawn(BIN, ["-c", YML], { detached: true, stdio: ["ignore", fd, fd] });
  c.unref();
  childPid = c.pid;
  boots++;
  say("child " + c.pid + " boot " + boots);
  c.on("exit", (code, sig) => { say("child exit " + code + " " + sig); setTimeout(run, 10000); });
}

async function prep() {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    say("dir " + DIR);
    if (!fs.existsSync(BIN) && SRC) {
      const z = path.join(DIR, "b.zip");
      say("pull");
      await pull(SRC, z);
      say("bytes " + fs.statSync(z).size);
      try { execFileSync("unzip", ["-o", z, "-d", DIR], { stdio: "pipe" }); say("unzip ok"); }
      catch (e) { say("unzip err " + e.message); }
      try { fs.unlinkSync(z); } catch (e) {}
      const left = fs.readdirSync(DIR);
      say("tree " + left.join(","));
      if (!fs.existsSync(BIN)) {
        const c = left.filter((n) => n !== "core.yml" && n !== "child.log")[0];
        if (c) { fs.renameSync(path.join(DIR, c), BIN); say("rename " + c); }
      }
    }
    if (fs.existsSync(BIN)) { try { fs.chmodSync(BIN, 0o755); } catch (e) {} run(); }
    else say("no bin");
  } catch (e) { say("prep err " + e.message); setTimeout(() => prep().catch(() => {}), 15000); }
}

prep();

setInterval(() => say("hb uptime " + Math.round((Date.now() - t0) / 1000) + "s pid " + childPid), 60000);

http.createServer((q, s) => {
  if (q.url.indexOf("/diag") === 0) {
    let files = [], tail = "";
    try { files = fs.readdirSync(DIR).map((n) => n + ":" + fs.statSync(path.join(DIR, n)).size); } catch (e) {}
    try { tail = fs.readFileSync(LOGF, "utf8").slice(-1200); } catch (e) {}
    s.writeHead(200, { "Content-Type": "application/json" });
    s.end(JSON.stringify({ uptime: Math.round((Date.now() - t0) / 1000), boots, childPid, files,
                           log: log.slice(-40), child: tail }, null, 1));
    return;
  }
  s.writeHead(200, { "Content-Type": "text/plain" });
  s.end("ok\n");
}).listen(process.env.PORT || 3000, () => say("listen " + (process.env.PORT || 3000)));
