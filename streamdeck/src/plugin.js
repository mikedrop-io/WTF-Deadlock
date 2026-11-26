// WTF Deadlock Stream Deck plugin.
// Talks to the Stream Deck app over its WebSocket and to the Trainer app over 127.0.0.1:8770
// (see app/remote.py). Key presses never become keystrokes, so the game can't see them.

const fs = require("fs");
const path = require("path");
const WebSocket = require("ws");
const { render, isCounting, toDataUrl } = require("./keys");

const APP = "http://127.0.0.1:8770";
const PREFIX = "com.deadlocktrainer.remote.";
const PROFILE = "WTF Deadlock";
const POLL_MS = 500;

// What a timer key does when pressed: [start action, reset action] as [app action, argument].
// A key that's counting down resets on the next press; otherwise the press starts it.
const PRESS = {
  small: [["clear", "small_camp"], ["undo", "small_camp"]],
  medium: [["clear", "medium_camp"], ["undo", "medium_camp"]],
  large: [["clear", "large_camp"], ["undo", "large_camp"]],
  midboss: [["midboss"], ["undo", "midboss"]],
  rift: [["rift"], ["rift_reset"]],
};

// ---------- logging (Stream Deck doesn't show plugin console output) ----------
const LOG = path.join(__dirname, "..", "logs", "wtf-deadlock.log");
fs.mkdirSync(path.dirname(LOG), { recursive: true });
const log = (...a) => fs.appendFileSync(LOG, `${new Date().toISOString()} ${a.join(" ")}\n`);

// ---------- Stream Deck connection ----------
const args = {};
for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^-/, "")] = process.argv[i + 1];
const info = JSON.parse(args.info || "{}");
const devices = new Set((info.devices || []).map(d => d.id));
const keys = new Map();          // context -> { kind, image }
let state = null;

const ws = new WebSocket(`ws://127.0.0.1:${args.port}`);
const send = obj => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(obj));

ws.on("open", () => {
  send({ event: args.registerEvent, uuid: args.pluginUUID });
  log("registered", args.pluginUUID);
});
ws.on("close", () => process.exit(0));
ws.on("error", e => log("websocket error", e.message));

ws.on("message", raw => {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  const { event, context, action, device } = msg;
  const kind = action && action.startsWith(PREFIX) ? action.slice(PREFIX.length) : null;

  switch (event) {
    case "willAppear":
      keys.set(context, { kind, image: null });
      send({ event: "setTitle", context, payload: { title: "", target: 0 } });
      draw(context);
      break;
    case "willDisappear":
      keys.delete(context);
      break;
    case "keyDown":
      press(context, kind);
      break;
    case "deviceDidConnect":
      devices.add(device);
      break;
    case "deviceDidDisconnect":
      devices.delete(device);
      break;
    case "applicationDidLaunch":
      log("game started, switching profile");
      for (const d of devices) send({ event: "switchToProfile", context: args.pluginUUID, device: d, payload: { profile: PROFILE } });
      break;
    case "applicationDidTerminate":
      for (const d of devices) send({ event: "switchToProfile", context: args.pluginUUID, device: d, payload: {} });
      break;
  }
});

// ---------- Trainer app ----------
async function call(method, url) {
  const res = await fetch(APP + url, { method, headers: { "X-Deadlock-Trainer": "1" }, signal: AbortSignal.timeout(2000) });
  return res.json();
}

async function press(context, kind) {
  if (!PRESS[kind]) return;
  const [actionName, arg] = PRESS[kind][isCounting(kind, state) ? 1 : 0];
  try {
    const q = arg === undefined ? "" : `?arg=${encodeURIComponent(arg)}`;
    const res = await call("POST", `/action/${actionName}${q}`);
    if (!res.ok) {
      send({ event: "showAlert", context });
      log("action refused", kind, res.error);
      return;
    }
    state = res.state;
    drawAll();
  } catch (e) {
    send({ event: "showAlert", context });
    log("action failed", kind, e.message);
  }
}

async function poll() {
  try {
    state = await call("GET", "/state");
  } catch {
    state = null;     // app closed: keys show "app closed"
  }
  drawAll();
}

// ---------- drawing ----------
function draw(context) {
  const k = keys.get(context);
  if (!k || !k.kind) return;
  const svg = render(k.kind, state);
  if (!svg) return;
  const image = toDataUrl(svg);
  if (image === k.image) return;   // only send changed keys
  k.image = image;
  send({ event: "setImage", context, payload: { image, target: 0 } });
}
const drawAll = () => { for (const ctx of keys.keys()) draw(ctx); };

setInterval(poll, POLL_MS);
poll();
