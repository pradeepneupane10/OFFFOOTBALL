import express from 'express';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import { FootballEngine } from '../shared/FootballEngine.js';
import { PenaltyEngine } from '../shared/PenaltyEngine.js';
import { FORMAT_CONFIGS, sanitizeTeam, DEFAULT_TEAMS } from '../shared/presets.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const PORT = Number(process.env.PORT) || 3000;
const app = express();

// Serve frontend static assets + shared engine + local Three.js & addons (works 100% offline!)
app.use(express.static(path.join(ROOT_DIR, 'public')));
app.use('/shared', express.static(path.join(ROOT_DIR, 'shared')));
app.use('/vendor/three', express.static(path.join(ROOT_DIR, 'node_modules', 'three', 'build')));
app.use('/vendor/three-addons', express.static(path.join(ROOT_DIR, 'node_modules', 'three', 'examples', 'jsm')));

function getLanUrls(port) {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        urls.push({
          interface: name,
          ip: net.address,
          url: `http://${net.address}:${port}`,
        });
      }
    }
  }
  return urls;
}

app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true, rooms: rooms.size });
});

app.get('/api/network', (_req, res) => {
  res.json({
    port: PORT,
    isCloud: Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL),
    publicUrl: process.env.RENDER_EXTERNAL_URL || null,
    lanUrls: getLanUrls(PORT),
  });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 32 * 1024 });

// Keep WebSocket connections alive behind Render / cloud load balancers + prune stale rooms
const wsHeartbeat = setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) {
      client.terminate();
      continue;
    }
    client.isAlive = false;
    client.ping();
  }
  // Prune any stale abandoned rooms (>2 hours old)
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (now - (room.lastActive || now) > 2 * 60 * 60 * 1000) {
      stopRoomMatch(room);
      rooms.delete(code);
    }
  }
}, 25000);

wss.on('close', () => clearInterval(wsHeartbeat));

// === MULTIPLAYER OFFICE ROOM MANAGER ===
const rooms = new Map();

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function safeSend(ws, msg) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcastRoom(room, msg) {
  for (const slot of room.slots) {
    if (slot && slot.ws) {
      safeSend(slot.ws, msg);
    }
  }
}

function buildLobbyPayload(room) {
  return {
    type: 'room_state',
    code: room.code,
    status: room.status,
    settings: room.settings,
    slots: room.slots.map((s, idx) =>
      s
        ? {
            connected: true,
            slotIndex: idx,
            playerName: s.playerName,
            ready: s.ready,
            team: s.team,
          }
        : null
    ),
  };
}

function stopRoomMatch(room) {
  if (room.tickInterval) {
    clearInterval(room.tickInterval);
    room.tickInterval = null;
  }
  room.engine = null;
  room.status = 'LOBBY';
  for (const s of room.slots) {
    if (s) s.ready = false;
  }
}

function broadcastEngineSnapshot(room, msgType, includeEvents = true) {
  if (!room.engine) return;
  const events = includeEvents ? room.engine.consumeEvents() : [];

  for (let idx = 0; idx < room.slots.length; idx++) {
    const slot = room.slots[idx];
    if (!slot || !slot.ws) continue;
    // PenaltyEngine supports per-player privacy (hiding kicker aim from GK & GK dive from kicker!)
    const snap =
      typeof room.engine.getSnapshot === 'function' && room.settings.gameMode === 'penalty'
        ? room.engine.getSnapshot(false, idx)
        : room.engine.getSnapshot(false);
    snap.events = events;

    if (msgType === 'match_started') {
      safeSend(slot.ws, {
        type: 'match_started',
        code: room.code,
        settings: room.settings,
        snapshot: snap,
      });
    } else {
      safeSend(slot.ws, {
        type: 'match_snapshot',
        snapshot: snap,
      });
    }
  }
}

function startRoomMatch(room) {
  stopRoomMatch(room);
  room.status = 'PLAYING';

  const homeTeam = room.slots[0]?.team || DEFAULT_TEAMS[0];
  const awayTeam = room.slots[1]?.team || DEFAULT_TEAMS[1];
  const humanTeams = [];
  if (room.slots[0]) humanTeams.push(0);
  if (room.slots[1]) humanTeams.push(1);

  if (room.settings.gameMode === 'penalty') {
    room.engine = new PenaltyEngine({
      difficulty: room.settings.difficulty,
      humanTeams,
      homeTeam,
      awayTeam,
    });
  } else {
    room.engine = new FootballEngine({
      format: room.settings.format,
      halfDurationSec: room.settings.halfDurationSec,
      difficulty: room.settings.difficulty,
      humanTeams,
      homeTeam,
      awayTeam,
    });
  }

  broadcastEngineSnapshot(room, 'match_started', true);

  // Authoritative 60Hz physics tick, 30Hz state snapshot broadcast (ultra-low bandwidth!)
  let lastTs = Date.now();
  let frame = 0;
  room.tickInterval = setInterval(() => {
    const now = Date.now();
    const dt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;

    if (!room.engine) return;
    room.engine.step(dt);
    frame++;

    if (frame % 2 === 0 || room.engine.events.length > 0) {
      broadcastEngineSnapshot(room, 'match_snapshot', true);
    }
  }, 1000 / 60);
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  let currentRoom = null;
  let mySlot = -1;

  const detachCurrentRoom = () => {
    if (!currentRoom || mySlot === -1) return;
    currentRoom.slots[mySlot] = null;
    const remaining = currentRoom.slots.filter(Boolean);
    if (remaining.length === 0) {
      stopRoomMatch(currentRoom);
      rooms.delete(currentRoom.code);
    } else {
      if (mySlot === 0 && currentRoom.slots[1]) {
        currentRoom.slots[0] = currentRoom.slots[1];
        currentRoom.slots[1] = null;
        safeSend(currentRoom.slots[0].ws, { type: 'room_joined', code: currentRoom.code, slotIndex: 0 });
      }
      stopRoomMatch(currentRoom);
      broadcastRoom(currentRoom, { type: 'peer_left', message: 'Opponent disconnected. Returned to lobby.' });
      broadcastRoom(currentRoom, buildLobbyPayload(currentRoom));
    }
    currentRoom = null;
    mySlot = -1;
  };

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'create_room') {
      detachCurrentRoom(); // Prevent zombie rooms if client re-hosts on same socket!
      const code = generateRoomCode();
      const team = sanitizeTeam(msg.team, 0);
      const validDiff = ['easy', 'medium', 'pro'].includes(msg.difficulty) ? msg.difficulty : 'medium';
      const safeHalfSec = Math.max(45, Math.min(360, Number(msg.halfDurationSec) || 120));
      const room = {
        code,
        status: 'LOBBY',
        lastActive: Date.now(),
        settings: {
          gameMode: msg.gameMode === 'penalty' ? 'penalty' : 'match',
          format: FORMAT_CONFIGS[msg.format] ? msg.format : '11v11',
          halfDurationSec: safeHalfSec,
          difficulty: validDiff,
          stadiumTime: msg.stadiumTime === 'day' ? 'day' : 'night',
        },
        slots: [
          {
            ws,
            playerName: String(msg.playerName || 'Host').slice(0, 18),
            ready: false,
            team,
          },
          null,
        ],
        engine: null,
        tickInterval: null,
      };
      rooms.set(code, room);
      currentRoom = room;
      mySlot = 0;

      safeSend(ws, { type: 'room_joined', code, slotIndex: 0 });
      broadcastRoom(room, buildLobbyPayload(room));
      return;
    }

    if (msg.type === 'join_room') {
      detachCurrentRoom();
      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        safeSend(ws, { type: 'error', message: `Room "${code}" not found. Check the 4-letter code.` });
        return;
      }
      if (room.status === 'PLAYING') {
        safeSend(ws, { type: 'error', message: 'Match already in progress in this room.' });
        return;
      }
      const openIdx = room.slots.findIndex((s) => s === null);
      if (openIdx === -1) {
        safeSend(ws, { type: 'error', message: 'This room already has 2 players.' });
        return;
      }

      room.lastActive = Date.now();
      room.slots[openIdx] = {
        ws,
        playerName: String(msg.playerName || 'Colleague').slice(0, 18),
        ready: false,
        team: sanitizeTeam(msg.team, openIdx),
      };
      currentRoom = room;
      mySlot = openIdx;

      safeSend(ws, { type: 'room_joined', code, slotIndex: openIdx });
      broadcastRoom(room, buildLobbyPayload(room));
      return;
    }

    if (!currentRoom || mySlot === -1) return;
    currentRoom.lastActive = Date.now();

    if (msg.type === 'update_slot') {
      const slot = currentRoom.slots[mySlot];
      if (!slot) return;
      if (msg.team) slot.team = sanitizeTeam(msg.team, mySlot);
      if (typeof msg.ready === 'boolean') slot.ready = msg.ready;
      if (typeof msg.playerName === 'string') slot.playerName = msg.playerName.slice(0, 18);
      broadcastRoom(currentRoom, buildLobbyPayload(currentRoom));
      return;
    }

    if (msg.type === 'update_settings' && mySlot === 0) {
      if (msg.gameMode === 'penalty' || msg.gameMode === 'match') currentRoom.settings.gameMode = msg.gameMode;
      if (msg.format && FORMAT_CONFIGS[msg.format]) currentRoom.settings.format = msg.format;
      if (msg.halfDurationSec) currentRoom.settings.halfDurationSec = Math.max(45, Math.min(360, Number(msg.halfDurationSec) || 120));
      if (['easy', 'medium', 'pro'].includes(msg.difficulty)) currentRoom.settings.difficulty = msg.difficulty;
      if (msg.stadiumTime === 'day' || msg.stadiumTime === 'night') currentRoom.settings.stadiumTime = msg.stadiumTime;
      broadcastRoom(currentRoom, buildLobbyPayload(currentRoom));
      return;
    }

    if (msg.type === 'start_match' && mySlot === 0) {
      startRoomMatch(currentRoom);
      return;
    }

    if (msg.type === 'input' && currentRoom.engine && msg.input && typeof msg.input === 'object') {
      currentRoom.engine.setTeamInput(mySlot, msg.input);
      return;
    }

    if (msg.type === 'toggle_pause' && currentRoom.engine) {
      if (currentRoom.engine.phase === 'FULLTIME' || currentRoom.engine.phase === 'HALFTIME') return;
      currentRoom.engine.setPaused(!currentRoom.engine.paused);
      broadcastEngineSnapshot(currentRoom, 'match_snapshot', false);
      return;
    }

    if (msg.type === 'rematch' && mySlot === 0) {
      startRoomMatch(currentRoom);
      return;
    }

    if (msg.type === 'return_lobby') {
      stopRoomMatch(currentRoom);
      broadcastRoom(currentRoom, buildLobbyPayload(currentRoom));
      return;
    }
  });

  ws.on('close', detachCurrentRoom);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n==================================================');
  console.log('   OFFICE FC — 3D Broadcast Football Server');
  console.log('==================================================');
  console.log(`   Local:   http://localhost:${PORT}`);
  const lans = getLanUrls(PORT);
  for (const l of lans) {
    console.log(`   ${l.interface.padEnd(8)} ${l.url}   <-- Share with Office Colleagues!`);
  }
  console.log('==================================================\n');
});
