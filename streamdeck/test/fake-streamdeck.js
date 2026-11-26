// End-to-end test without hardware: pretends to be the Stream Deck app, launches the built plugin,
// puts the five timer keys on a page, presses them, and checks the plugin drew them and the app reacted.
// Needs the WTF Deadlock app running with the Stream Deck add-on on.   node streamdeck/test/fake-streamdeck.js

const { spawn } = require("child_process");
const path = require("path");
const WebSocket = require("../node_modules/ws");

const PLUGIN = path.join(__dirname, "..", "com.deadlocktrainer.remote.sdPlugin");
const KINDS = ["small", "medium", "large", "midboss", "rift"];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const APP = "http://127.0.0.1:8770";
const H = { headers: { "X-Deadlock-Trainer": "1" } };
const appState = () => fetch(APP + "/state", H).then(r => r.json());
const appAction = (name, arg) => fetch(`${APP}/action/${name}${arg ? "?arg=" + arg : ""}`, { method: "POST", ...H }).then(r => r.json());

(async () => {
  const server = new WebSocket.Server({ port: 0 });
  const port = server.address().port;
  const images = {}, alerts = [];
  let plugin;
  const registered = new Promise(resolve => server.on("connection", sock => {
    plugin = sock;
    sock.on("message", raw => {
      const m = JSON.parse(raw);
      if (m.event === "registerPlugin") resolve();
      if (m.event === "setImage") images[m.context] = Buffer.from(m.payload.image.split(",")[1], "base64").toString();
      if (m.event === "showAlert") alerts.push(m.context);
    });
  }));
  const proc = spawn(process.execPath, [path.join(PLUGIN, "bin", "plugin.js"), "-port", String(port), "-pluginUUID", "TESTUUID",
    "-registerEvent", "registerPlugin", "-info", JSON.stringify({ devices: [{ id: "DEV1", type: 0 }] })], { stdio: "inherit" });
  await registered;

  const send = obj => plugin.send(JSON.stringify(obj));
  const act = kind => `com.deadlocktrainer.remote.${kind}`;
  const text = k => [...(images[k] || "").matchAll(/>([^<]+)<\/text>/g)].map(m => m[1]).join(" | ");
  const results = [];
  const check = (name, ok, detail = "") => results.push(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " -> " + detail : ""}`);
  const press = async k => {
    send({ event: "keyDown", action: act(k), context: k, device: "DEV1", payload: {} });
    send({ event: "keyUp", action: act(k), context: k, device: "DEV1", payload: {} });
    await sleep(800);
  };

  // Start from a clean timer that's running past every first spawn.
  if ((await appState()).clock > 0) await appAction("reset");
  KINDS.forEach(k => send({ event: "willAppear", action: act(k), context: k, device: "DEV1", payload: {} }));
  await sleep(1200);
  check("all 5 keys drawn", KINDS.every(k => images[k]), `${Object.keys(images).length} drawn`);
  check("keys carry their picture", ["small", "medium", "large", "midboss"].every(k => images[k].includes("data:image/png")) && images.rift.includes("polygon"));
  check("midboss ready before start", /READY/.test(text("midboss")), text("midboss"));

  await press("small");
  check("press before the match clock runs is refused", alerts.includes("small"));

  await appAction("toggle");
  await appAction("nudge", 600);                 // jump to 10:00 so every camp has spawned
  await sleep(800);
  check("small camp ready at 10:00", /READY/.test(text("small")), text("small"));

  await press("medium");
  check("press medium starts its countdown", (await appState()).camps.medium_camp.waiting === 1 && /4:[45]\d/.test(text("medium")), text("medium"));
  await press("medium");
  check("press medium again resets it", (await appState()).camps.medium_camp.waiting === 0 && /READY/.test(text("medium")), text("medium"));

  await press("midboss");
  check("press midboss starts 7:00", (await appState()).midboss.alive === false && /[67]:\d\d/.test(text("midboss")), text("midboss"));
  await press("midboss");
  check("press midboss again resets it", (await appState()).midboss.alive === true, text("midboss"));

  await press("rift");
  check("press rift starts 7:00", (await appState()).rift.respawn_in > 400 && /[67]:\d\d/.test(text("rift")), text("rift"));
  check("counting key fills from the bottom", /fill="#dd6638" opacity/.test(images.rift));
  await press("rift");
  check("press rift again resets it", (await appState()).rift.respawn_in === null && /READY/.test(text("rift")), text("rift"));

  await appAction("reset");
  console.log(results.join("\n"));
  proc.kill();
  server.close();
  process.exit(results.some(r => r.startsWith("FAIL")) ? 1 : 0);
})();
