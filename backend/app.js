'use strict';
/**
 * 二人打ち麻雀（一局戦）Lambdaハンドラ。
 * ストアは注入可能にし、テストではインメモリ実装を使う。
 */
const crypto = require('crypto');
const game = require('./game');

const TTL_DAYS = Number(process.env.TTL_DAYS || 365);

function response(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  };
}
function token() { return crypto.randomBytes(24).toString('base64url'); }
function nowSec() { return Math.floor(Date.now() / 1000); }

// ---------- ストア ----------
function createMemoryStore() {
  const rooms = new Map();
  const players = new Map();
  return {
    async getRoom(id) { const r = rooms.get(id); return r ? structuredClone(r) : null; },
    async putRoom(room, expectedVersion) {
      const cur = rooms.get(room.roomId);
      if (cur && expectedVersion !== undefined && cur.version !== expectedVersion) {
        const e = new Error('競合が発生しました。再読み込みしてください'); e.status = 409; throw e;
      }
      rooms.set(room.roomId, structuredClone(room));
    },
    async getPlayer(id) { const p = players.get(id); return p ? structuredClone(p) : null; },
    async putPlayer(p) { players.set(p.playerId, structuredClone(p)); },
  };
}

function createDynamoStore() {
  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const roomsTable = process.env.ROOMS_TABLE;
  const playersTable = process.env.PLAYERS_TABLE;
  return {
    async getRoom(id) {
      const r = await doc.send(new GetCommand({ TableName: roomsTable, Key: { roomId: id } }));
      return r.Item || null;
    },
    async putRoom(room, expectedVersion) {
      const params = { TableName: roomsTable, Item: room };
      if (expectedVersion !== undefined) {
        params.ConditionExpression = 'attribute_not_exists(roomId) OR version = :v';
        params.ExpressionAttributeValues = { ':v': expectedVersion };
      }
      try {
        await doc.send(new PutCommand(params));
      } catch (e) {
        if (e.name === 'ConditionalCheckFailedException') {
          const err = new Error('競合が発生しました。再読み込みしてください'); err.status = 409; throw err;
        }
        throw e;
      }
    },
    async getPlayer(id) {
      const r = await doc.send(new GetCommand({ TableName: playersTable, Key: { playerId: id } }));
      return r.Item || null;
    },
    async putPlayer(p) {
      await doc.send(new PutCommand({ TableName: playersTable, Item: p }));
    },
  };
}

// ---------- 戦績 ----------
async function recordStats(store, room) {
  if (room.status !== 'FINISHED' || room.statsRecorded) return;
  room.statsRecorded = true;
  for (let i = 0; i < 2; i++) {
    const pid = room.players[i].playerId;
    if (!pid) continue; // ゲストは戦績を保存しない
    const p = (await store.getPlayer(pid)) || {
      playerId: pid, name: room.players[i].name, games: 0, wins: 0, losses: 0, draws: 0,
      history: [], createdAt: nowSec(), ttl: nowSec() + TTL_DAYS * 86400,
    };
    p.games += 1;
    const outcome = room.result.winner === null ? 'draw' : room.result.winner === i ? 'win' : 'loss';
    if (outcome === 'win') p.wins += 1;
    else if (outcome === 'loss') p.losses += 1;
    else p.draws += 1;
    p.history = [{ roomId: room.roomId, gameId: room.gameId, outcome, at: nowSec() },
      ...(p.history || [])].slice(0, 50);
    p.lastPlayedAt = nowSec();
    p.ttl = nowSec() + TTL_DAYS * 86400;
    await store.putPlayer(p);
  }
}

function playerStatsView(p) {
  return {
    playerId: p.playerId, name: p.name, games: p.games, wins: p.wins,
    losses: p.losses, draws: p.draws,
    winRate: p.games ? Math.round((p.wins / p.games) * 1000) / 10 : null,
    history: p.history || [],
  };
}

// ---------- ハンドラ ----------
function createHandler(store) {
  async function loadRoom(roomId, playerToken) {
    const room = await store.getRoom(roomId);
    if (!room) { const e = new Error('ルームが見つかりません'); e.status = 404; throw e; }
    const idx = room.players.findIndex((p) => p.token === playerToken);
    if (idx < 0) { const e = new Error('トークンが無効です'); e.status = 403; throw e; }
    return { room, idx };
  }

  async function mutate(roomId, playerToken, fn) {
    const { room, idx } = await loadRoom(roomId, playerToken);
    const expected = room.version;
    fn(room, idx);
    room.version += 1;
    await recordStats(store, room);
    await store.putRoom(room, expected);
    return response(200, game.playerView(room, idx));
  }

  return async function handler(event) {
    const routeKey = event.routeKey || '';
    const params = event.pathParameters || {};
    const query = event.queryStringParameters || {};
    let body = {};
    if (event.body) {
      try { body = JSON.parse(event.body); } catch { return response(400, { error: '不正なJSON形式です' }); }
      if (!body || typeof body !== 'object') return response(400, { error: 'JSONオブジェクト形式で送信してください' });
    }
    try {
      if (routeKey === 'POST /rooms') {
        const gameId = /^[A-Z0-9]{8}$/.test(body.gameId || '') ? body.gameId : game.generateGameId();
        const room = game.createRoom({
          roomId: crypto.randomUUID(),
          gameId,
          tokens: [token(), token()],
          creatorName: body.name ? String(body.name).slice(0, 20) : undefined,
          creatorPlayerId: body.playerId || null,
          invitedBy: body.invitedBy || null,
          now: nowSec(),
          ttlDays: TTL_DAYS,
        });
        await store.putRoom(room);
        return response(201, {
          roomId: room.roomId,
          player1Token: room.players[0].token,
          player2Token: room.players[1].token,
          // ゲームIDは対局中は伏せるため、作成レスポンスにも含めない
          view: game.playerView(room, 0),
        });
      }
      if (routeKey === 'GET /rooms/{roomId}') {
        const { room, idx } = await loadRoom(params.roomId, query.p);
        return response(200, game.playerView(room, idx));
      }
      if (routeKey === 'POST /rooms/{roomId}/join') {
        return await mutate(params.roomId, body.p, (room, idx) => {
          if (idx !== 1) { const e = new Error('参加できるのはプレイヤー2のみです'); e.status = 403; throw e; }
          if (room.status === 'WAITING' && !room.players[1].joined) game.joinRoom(room, { name: body.name, playerId: body.playerId });
        });
      }
      if (routeKey === 'POST /rooms/{roomId}/agree') {
        return await mutate(params.roomId, body.p, (room, idx) => game.agreeRoom(room, idx));
      }
      if (routeKey === 'POST /rooms/{roomId}/discard') {
        return await mutate(params.roomId, body.p, (room, idx) =>
          game.discard(room, idx, { tile: body.tile, riichi: !!body.riichi, fromDrawn: body.fromDrawn }));
      }
      if (routeKey === 'POST /rooms/{roomId}/win') {
        return await mutate(params.roomId, body.p, (room, idx) => game.declareWin(room, idx));
      }
      if (routeKey === 'POST /rooms/{roomId}/pass') {
        return await mutate(params.roomId, body.p, (room, idx) => game.passCall(room, idx));
      }
      if (routeKey === 'POST /rooms/{roomId}/call') {
        return await mutate(params.roomId, body.p, (room, idx) =>
          game.callMeld(room, idx, { type: body.type, tiles: body.tiles }));
      }
      if (routeKey === 'POST /rooms/{roomId}/kan') {
        return await mutate(params.roomId, body.p, (room, idx) =>
          game.declareKan(room, idx, { tile: body.tile }));
      }
      if (routeKey === 'POST /rooms/{roomId}/rematch') {
        return await mutate(params.roomId, body.p, (room, idx) => game.rematchRoom(room, idx));
      }
      if (routeKey === 'POST /players') {
        const p = {
          playerId: token(),
          name: body.name ? String(body.name).slice(0, 20) : 'プレイヤー',
          games: 0, wins: 0, losses: 0, draws: 0, history: [],
          createdAt: nowSec(), ttl: nowSec() + TTL_DAYS * 86400,
        };
        await store.putPlayer(p);
        return response(201, playerStatsView(p));
      }
      if (routeKey === 'GET /players/{playerId}') {
        const p = await store.getPlayer(params.playerId);
        if (!p) return response(404, { error: 'プレイヤーが見つかりません' });
        return response(200, playerStatsView(p));
      }
      return response(404, { error: 'Not Found' });
    } catch (e) {
      if (e.status) return response(e.status, { error: e.message });
      console.error(e);
      return response(500, { error: 'Internal Server Error' });
    }
  };
}

let defaultHandler = null;
exports.handler = async (event) => {
  if (!defaultHandler) defaultHandler = createHandler(createDynamoStore());
  return defaultHandler(event);
};
exports.createHandler = createHandler;
exports.createMemoryStore = createMemoryStore;
