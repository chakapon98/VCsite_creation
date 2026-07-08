const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3001;

// Health check (Railway/Render/Fly.io用)
app.get('/', (req, res) => res.json({ status: 'ok', service: 'VoiceChat Server', uptime: process.uptime() }));
app.get('/health', (req, res) => res.json({ status: 'ok' }));

// ─── State ───
const rooms = new Map();

const DEFAULT_CHANNELS = [
  { id: 'general',  name: '# 一般',    isVoice: false },
  { id: 'gaming',   name: '# ゲーム',  isVoice: false },
  { id: 'random',   name: '# 雑談',    isVoice: false },
  { id: 'voice-1',  name: '🔊 ボイス1', isVoice: true  },
  { id: 'voice-2',  name: '🔊 ボイス2', isVoice: true  },
];

DEFAULT_CHANNELS.forEach(ch => {
  rooms.set(ch.id, { ...ch, users: new Map(), messages: [] });
});

// ─── Helpers ───
function broadcast(roomId, data, excludeId = null) {
  const room = rooms.get(roomId);
  if (!room) return;
  const msg = JSON.stringify(data);
  room.users.forEach((u, uid) => {
    if (uid !== excludeId && u.ws.readyState === WebSocket.OPEN) u.ws.send(msg);
  });
}

function getChannelList() {
  return DEFAULT_CHANNELS.map(ch => {
    const room = rooms.get(ch.id);
    return { ...ch, userCount: room?.users.size ?? 0 };
  });
}

function getUsersInRoom(roomId) {
  const room = rooms.get(roomId);
  if (!room) return [];
  return Array.from(room.users.values()).map(({ ws: _ws, ...u }) => u);
}

// ─── WebSocket ───
wss.on('connection', (ws, req) => {
  const userId = uuidv4();
  let currentRoom = null;
  let username = 'ゲスト';

  const send = (data) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
  };

  ws.on('message', (raw) => {
    let data;
    try { data = JSON.parse(raw); } catch { return; }

    switch (data.type) {

      case 'join': {
        username = (data.username || 'ゲスト').slice(0, 24);
        send({ type: 'welcome', userId, channels: getChannelList() });
        break;
      }

      case 'join_room': {
        const { roomId } = data;
        // Leave current room
        if (currentRoom) {
          const old = rooms.get(currentRoom);
          if (old) {
            old.users.delete(userId);
            broadcast(currentRoom, { type: 'user_left', userId, users: getUsersInRoom(currentRoom), channels: getChannelList() });
          }
        }
        // Join new room
        if (!rooms.has(roomId)) break;
        const room = rooms.get(roomId);
        room.users.set(userId, { ws, id: userId, username, muted: false });
        currentRoom = roomId;

        send({
          type: 'room_joined',
          roomId,
          users: getUsersInRoom(roomId),
          messages: room.messages.slice(-60),
          channels: getChannelList(),
        });

        broadcast(roomId, {
          type: 'user_joined',
          userId,
          username,
          users: getUsersInRoom(roomId),
          channels: getChannelList(),
        }, userId);
        break;
      }

      case 'chat': {
        if (!currentRoom) break;
        const room = rooms.get(currentRoom);
        const msg = { id: uuidv4(), userId, username, text: String(data.text || '').slice(0, 2000), ts: Date.now() };
        room.messages.push(msg);
        if (room.messages.length > 200) room.messages.shift();
        broadcast(currentRoom, { type: 'chat', msg });
        send({ type: 'chat', msg });
        break;
      }

      // WebRTC signaling – relay only
      case 'offer':
      case 'answer':
      case 'ice_candidate': {
        if (!currentRoom) break;
        const room = rooms.get(currentRoom);
        const target = room?.users.get(data.targetId);
        if (target?.ws.readyState === WebSocket.OPEN) {
          target.ws.send(JSON.stringify({ ...data, fromId: userId, fromName: username }));
        }
        break;
      }

      case 'mute_toggle': {
        if (!currentRoom) break;
        const room = rooms.get(currentRoom);
        const user = room?.users.get(userId);
        if (user) {
          user.muted = !!data.muted;
          broadcast(currentRoom, { type: 'user_muted', userId, muted: user.muted });
        }
        break;
      }

      case 'leave_voice': {
        if (currentRoom) broadcast(currentRoom, { type: 'peer_disconnected', userId }, userId);
        break;
      }
    }
  });

  ws.on('close', () => {
    if (currentRoom) {
      const room = rooms.get(currentRoom);
      if (room) {
        room.users.delete(userId);
        broadcast(currentRoom, { type: 'user_left', userId, users: getUsersInRoom(currentRoom), channels: getChannelList() });
      }
    }
  });

  ws.on('error', () => {});
});

server.listen(PORT, () => {
  console.log(`✅ VoiceChat サーバー起動: http://localhost:${PORT}`);
  console.log(`📡 WebSocket: ws://localhost:${PORT}`);
});
