/**
 * OfficeFC 26 — Live 2-Client WebSocket Multiplayer Integration & Protocol Fuzz Audit
 * Spawns an isolated ephemeral server instance (PORT=3099) so it tests real Express + WS networking!
 * Run: node tools/multiplayer_audit.mjs
 */

import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import WebSocket from 'ws';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dir, '..');
const TEST_PORT = 3099;
const HTTP_URL = `http://127.0.0.1:${TEST_PORT}`;
const WS_URL = `ws://127.0.0.1:${TEST_PORT}`;

let passed = 0;
let failed = 0;
const failures = [];

function check(name, cond, detail = '') {
  if (cond) passed++;
  else {
    failed++;
    failures.push(`FAIL [MP-${passed + failed}]: ${name}${detail ? ' -> ' + detail : ''}`);
  }
}

function connectClient() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const queue = [];
    const waiters = [];
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      for (let i = 0; i < waiters.length; i++) {
        if (waiters[i].pred(msg)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
      queue.push(msg);
    });
    const waitFor = (pred, timeoutMs = 4000) =>
      new Promise((res, rej) => {
        const idx = queue.findIndex(pred);
        if (idx !== -1) return res(queue.splice(idx, 1)[0]);
        const timer = setTimeout(() => {
          const wi = waiters.findIndex((w) => w.resolve === res);
          if (wi !== -1) waiters.splice(wi, 1);
          rej(new Error('Timeout waiting for WS message'));
        }, timeoutMs);
        waiters.push({ pred, resolve: res, reject: rej, timer });
      });
    const send = (obj) => ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj));
    ws.on('open', () => resolve({ ws, send, waitFor, queue }));
    ws.on('error', reject);
  });
}

async function waitForHealth(timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${HTTP_URL}/healthz`);
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Test server failed to start');
}

const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
  env: { ...process.env, PORT: String(TEST_PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});

try {
  // 1. HTTP Health, Network API, Static & Local Three.js Postprocessing Endpoints
  const health = await waitForHealth();
  check('HTTP /healthz returns ok:true', health.ok === true && health.rooms === 0);

  const netRes = await (await fetch(`${HTTP_URL}/api/network`)).json();
  check('HTTP /api/network returns valid port & lanUrls array', netRes.port === TEST_PORT && Array.isArray(netRes.lanUrls));

  for (const assetPath of [
    '/',
    '/styles.css',
    '/js/renderer3d.js',
    '/assets/models/footballer.glb',
    '/vendor/three/three.module.min.js',
    '/vendor/three-addons/postprocessing/EffectComposer.js',
    '/vendor/three-addons/postprocessing/RenderPass.js',
    '/vendor/three-addons/postprocessing/UnrealBloomPass.js',
    '/vendor/three-addons/postprocessing/OutputPass.js',
    '/vendor/three-addons/shaders/LuminosityHighPassShader.js',
    '/vendor/three-addons/shaders/OutputShader.js',
  ]) {
    const r = await fetch(`${HTTP_URL}${assetPath}`);
    check(`HTTP Static Asset 200 OK: ${assetPath}`, r.status === 200, `status=${r.status}`);
  }

  // 2. Create Room, Invalid Join Error, Valid 2-Player Join & Sanitization
  const host = await connectClient();
  const guest = await connectClient();

  host.send({ type: 'create_room', playerName: '   ', format: '5v5', halfDurationSec: 90, difficulty: 'pro' });
  const joinedHost = await host.waitFor((m) => m.type === 'room_joined');
  const lobby0 = await host.waitFor((m) => m.type === 'room_state');
  check('WS Create Room: assigns slot 0 & valid 4-char code', joinedHost.slotIndex === 0 && /^[A-Z0-9]{4}$/.test(joinedHost.code));
  check('WS Create Room: whitespace-only playerName falls back cleanly to "Host"', lobby0.slots[0]?.playerName === 'Host', `got=${lobby0.slots[0]?.playerName}`);

  // Guest attempts invalid room code
  guest.send({ type: 'join_room', code: 'ZZZZ', playerName: 'Rival' });
  const errMsg = await guest.waitFor((m) => m.type === 'error');
  check('WS Invalid Room Join: returns helpful error message', /not found/i.test(errMsg.message));

  // Guest joins real room
  guest.send({ type: 'join_room', code: joinedHost.code, playerName: 'Colleague' });
  const joinedGuest = await guest.waitFor((m) => m.type === 'room_joined');
  const lobby1 = await guest.waitFor((m) => m.type === 'room_state');
  check('WS Join Room: assigns guest slot 1 cleanly', joinedGuest.slotIndex === 1 && joinedGuest.code === joinedHost.code);
  check('WS Join Room: lobby shows both connected colleagues', Boolean(lobby1.slots[0] && lobby1.slots[1]));

  // Guest cannot overwrite blank name or hijack host settings
  guest.send({ type: 'update_slot', playerName: '   ', ready: true });
  const lobbyAfterSlot = await guest.waitFor((m) => m.type === 'room_state' && m.slots[1]?.ready === true);
  check('WS Slot Update: blank name rejected & ready synced', lobbyAfterSlot.slots[1].playerName === 'Colleague' && lobbyAfterSlot.slots[1].ready === true);

  // Guest cannot start match (only slot 0 host!)
  guest.send({ type: 'start_match' });
  await new Promise((r) => setTimeout(r, 120));
  check('WS Security: non-host guest cannot force start_match', !guest.queue.some((m) => m.type === 'match_started'));

  // Host starts 1v1 Full Match
  host.send({ type: 'start_match' });
  const startedH = await host.waitFor((m) => m.type === 'match_started');
  const startedG = await guest.waitFor((m) => m.type === 'match_started');
  check('WS 1v1 Match Start: both Host & Guest receive match_started snapshot', startedH.snapshot?.format === '5v5' && startedG.snapshot?.format === '5v5');

  // Third player cannot join an active match
  const third = await connectClient();
  third.send({ type: 'join_room', code: joinedHost.code, playerName: 'Latecomer' });
  const thirdErr = await third.waitFor((m) => m.type === 'error');
  check('WS Active Match Guard: 3rd client rejected cleanly while match in progress', /in progress/i.test(thirdErr.message));
  third.ws.close();

  // Stream live inputs + malicious NaN/corrupted payloads & pause/unpause
  host.send('not-valid-json{{{');
  host.send({ type: 'input', input: { mx: NaN, mz: Infinity, passBtn: true, sprint: true } });
  guest.send({ type: 'input', input: { mx: -1, mz: 0.4, shootBtn: false } });
  const snapLive = await host.waitFor((m) => m.type === 'match_snapshot');
  check('WS Live Match Fuzz: server survives malformed JSON & NaN inputs with finite snapshot',
    Number.isFinite(snapLive.snapshot?.ball?.x) && Number.isFinite(snapLive.snapshot?.ball?.z)
  );

  // Pause & Unpause sync
  host.send({ type: 'toggle_pause' });
  const snapPaused = await guest.waitFor((m) => m.type === 'match_snapshot' && m.snapshot?.paused === true);
  check('WS Pause Sync: guest immediately receives paused=true', snapPaused.snapshot.paused === true);
  guest.send({ type: 'toggle_pause' });
  const snapResumed = await host.waitFor((m) => m.type === 'match_snapshot' && m.snapshot?.paused === false);
  check('WS Unpause Sync: host immediately receives paused=false', snapResumed.snapshot.paused === false);

  // Rematch blocked mid-match (only allowed at FULLTIME!)
  host.send({ type: 'rematch' });
  await new Promise((r) => setTimeout(r, 100));
  check('WS Rematch Guard: ignored before FULLTIME', !host.queue.some((m) => m.type === 'match_started'));

  // Return to lobby -> switch to 1v1 PENALTY SHOOTOUT -> verify Aim/GK Privacy over WebSocket!
  host.send({ type: 'return_lobby' });
  await host.waitFor((m) => m.type === 'room_state' && m.status === 'LOBBY');
  await guest.waitFor((m) => m.type === 'room_state' && m.status === 'LOBBY');

  host.send({ type: 'update_settings', gameMode: 'penalty', stadiumTime: 'day' });
  const penLobby = await guest.waitFor((m) => m.type === 'room_state' && m.settings.gameMode === 'penalty');
  check('WS Settings Sync: switches room cleanly to 1v1 Penalty Shootout + Day mode', penLobby.settings.gameMode === 'penalty' && penLobby.settings.stadiumTime === 'day');

  host.send({ type: 'start_match' });
  const penStartH = await host.waitFor((m) => m.type === 'match_started');
  const penStartG = await guest.waitFor((m) => m.type === 'match_started');
  check('WS 1v1 Penalty Privacy (Host Kicker): sees own Aim Reticle & CANNOT see Guest GK dive',
    penStartH.snapshot.penalty?.aim !== null && penStartH.snapshot.penalty?.gkDive === null
  );
  check('WS 1v1 Penalty Privacy (Guest GK): CANNOT see Host Aim Reticle & sees own GK dive',
    penStartG.snapshot.penalty?.aim === null && penStartG.snapshot.penalty?.gkDive !== null
  );

  // CRITICAL REGRESSION TEST: Host disconnects -> Guest promoted to slot 0 Host -> MUST be able to update settings & start new match!
  host.ws.close();
  const promoted = await guest.waitFor((m) => m.type === 'room_joined' && m.slotIndex === 0);
  const peerLeft = await guest.waitFor((m) => m.type === 'peer_left');
  check('WS Host Promotion: Guest promoted to slotIndex=0 when original host disconnects', promoted.slotIndex === 0 && Boolean(peerLeft.message));

  guest.send({ type: 'update_settings', gameMode: 'match', format: '7v7' });
  const promotedSettings = await guest.waitFor((m) => m.type === 'room_state' && m.settings.format === '7v7');
  check('WS Host Promotion Authority: promoted host can update settings (not soft-locked!)', promotedSettings.settings.format === '7v7');

  guest.send({ type: 'start_match' });
  const promotedStart = await guest.waitFor((m) => m.type === 'match_started');
  check('WS Host Promotion Start: promoted host can launch match cleanly', promotedStart.snapshot?.format === '7v7');

  // Final disconnect cleans up room count back to 0!
  guest.ws.close();
  await new Promise((r) => setTimeout(r, 150));
  const finalHealth = await (await fetch(`${HTTP_URL}/healthz`)).json();
  check('WS Cleanup: rooms Map returns cleanly to 0 after all clients disconnect', finalHealth.rooms === 0, `rooms=${finalHealth.rooms}`);
} catch (err) {
  failed++;
  failures.push(`UNCAUGHT ERROR: ${err.stack || err.message}`);
} finally {
  child.kill();
}

console.log('\n======================================================');
console.log(`  OFFICE FC 26 MULTIPLAYER AUDIT: ${passed} PASSED / ${failed} FAILED (Total: ${passed + failed})`);
console.log('======================================================');
if (failures.length > 0) {
  for (const f of failures) console.error(f);
  process.exit(1);
}
