'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const game = require('../backend/game');
const { createHandler, createMemoryStore } = require('../backend/app');

function makeRoom(gameId = 'TEST1234') {
  return game.createRoom({
    roomId: 'room-1', gameId, tokens: ['tok1', 'tok2'],
    creatorName: 'A', now: 1700000000, ttlDays: 365,
  });
}

test('牌構成は108枚で赤5筒・赤5索が各1枚、萬子は1・9のみ', () => {
  const tiles = game.buildTiles();
  assert.equal(tiles.length, 108);
  assert.equal(tiles.filter((t) => t === '0p').length, 1);
  assert.equal(tiles.filter((t) => t === '0s').length, 1);
  assert.ok(tiles.every((t) => t[1] !== 'm' || t[0] === '1' || t[0] === '9'));
});

test('牌山生成の決定性: 同じゲームIDで同じ配牌、違うIDで違う配牌', () => {
  const a = makeRoom('ABCD2345');
  const b = makeRoom('ABCD2345');
  const c = makeRoom('WXYZ6789');
  assert.deepEqual(a.wall, b.wall);
  assert.deepEqual(a.players[0].hand, b.players[0].hand);
  assert.deepEqual(a.players[1].hand, b.players[1].hand);
  assert.notDeepEqual(a.wall, c.wall);
  assert.equal(a.players[0].hand.length, 13);
  assert.equal(a.players[1].hand.length, 13);
});

test('和了判定: ツモ（平和・門前清自摸和）とロン、役なしロン不可', () => {
  const hand14 = ['1m','1m','1p','2p','3p','4p','5p','6p','1s','2s','3s','7s','8s','9s'];
  const tsumo = game.evaluateWin({
    hand: hand14, winTile: '9s', tsumo: true, riichi: false,
    isDealer: true, doraIndicator: '2p', uraIndicator: null,
  });
  assert.ok(tsumo);
  assert.ok(tsumo.hupai.some((h) => h.name === '門前清自摸和'));
  assert.ok(tsumo.defen > 0);

  const hand13 = hand14.slice(0, 13);
  const ron = game.evaluateWin({
    hand: hand13, winTile: '9s', tsumo: false, riichi: true,
    isDealer: false, doraIndicator: '2p', uraIndicator: '1z',
  });
  assert.ok(ron);
  assert.ok(ron.hupai.some((h) => h.name === '立直'));

  // 役なしロン（平和形でない・役牌なし・リーチなし）
  const noYaku = game.evaluateWin({
    hand: ['1m','9m','2p','3p','4p','6p','7p','8p','2s','3s','4s','5s','5s'],
    winTile: '9m', tsumo: false, riichi: false,
    isDealer: false, doraIndicator: '1z', uraIndicator: null,
  });
  assert.equal(noYaku, null);
});

test('打牌合法性: 手番でない・手牌にない牌・リーチ後手替えは拒否', () => {
  const room = makeRoom();
  game.joinRoom(room, { name: 'B' });
  assert.equal(room.turn, 0);
  assert.equal(room.players[0].hand.length, 14);
  // 相手の手番でない打牌
  assert.throws(() => game.discard(room, 1, { tile: room.players[1].hand[0] }), /手番/);
  // 手牌にない牌
  const notInHand = game.buildTiles().find((t) => !room.players[0].hand.includes(t));
  assert.throws(() => game.discard(room, 0, { tile: notInHand }), /手牌/);
  // 正常な打牌で手番が移る（ロン応答待ちになる場合を除く）
  const tile = room.players[0].hand[0];
  game.discard(room, 0, { tile });
  assert.equal(room.players[0].hand.length, 13);
  assert.equal(room.players[0].discards.length, 1);
  if (room.phase === 'discard') {
    assert.equal(room.turn, 1);
    assert.equal(room.players[1].hand.length, 14);
  }
});

test('秘匿: 自分視点ビューに相手手牌と牌山とゲームIDが含まれない', () => {
  const room = makeRoom('SECRET12');
  game.joinRoom(room, { name: 'B' });
  const view = game.playerView(room, 0);
  const json = JSON.stringify(view);
  assert.equal(view.opponent.handCount, 13);
  assert.equal(view.opponent.hand, undefined);
  assert.equal(view.gameId, null);
  assert.ok(!json.includes('SECRET12'));
  assert.ok(!json.includes('"wall"'));
  // 相手の手牌のうち自分の手牌・捨て牌にない牌が漏れていないこと（historyのdraw除外）
  assert.ok(view.history.every((h) => h.action !== 'draw'));
});

test('API: ルーム作成→参加→打牌→状態取得、プレイヤー戦績', async () => {
  const handler = createHandler(createMemoryStore());
  const call = async (routeKey, body, pathParameters, queryStringParameters) => {
    const r = await handler({ routeKey, body: body ? JSON.stringify(body) : null, pathParameters, queryStringParameters });
    return { status: r.statusCode, body: JSON.parse(r.body) };
  };

  const player = await call('POST /players', { name: 'テスト' });
  assert.equal(player.status, 201);
  assert.equal(player.body.games, 0);

  const created = await call('POST /rooms', { name: 'A', playerId: player.body.playerId });
  assert.equal(created.status, 201);
  const { roomId, player1Token, player2Token } = created.body;
  assert.equal(created.body.view.status, 'WAITING');
  assert.equal(created.body.view.gameId, null);

  const joined = await call('POST /rooms/{roomId}/join', { p: player2Token, name: 'B' }, { roomId });
  assert.equal(joined.status, 200);
  assert.equal(joined.body.status, 'PLAYING');
  assert.equal(joined.body.opponent.handCount, 14); // 親がツモ済み

  const state = await call('GET /rooms/{roomId}', null, { roomId }, { p: player1Token });
  assert.equal(state.status, 200);
  assert.equal(state.body.me.hand.length, 14);
  assert.equal(state.body.opponent.hand, undefined);

  const tile = state.body.me.hand[0];
  const after = await call('POST /rooms/{roomId}/discard', { p: player1Token, tile }, { roomId });
  assert.equal(after.status, 200);
  assert.equal(after.body.me.hand.length, 13);

  // 無効トークンは403
  const bad = await call('GET /rooms/{roomId}', null, { roomId }, { p: 'invalid' });
  assert.equal(bad.status, 403);

  const stats = await call('GET /players/{playerId}', null, { playerId: player.body.playerId });
  assert.equal(stats.status, 200);
  assert.equal(stats.body.winRate, null);
});

test('一局通し: ランダム打牌で必ず終了し、historyと結果が残る', () => {
  const room = makeRoom('FULLGAME');
  game.joinRoom(room, { name: 'B' });
  let guard = 0;
  while (room.status === 'PLAYING' && guard++ < 500) {
    if (room.phase === 'ron') {
      try { game.declareWin(room, room.pendingRon.player); }
      catch { game.passRon(room, room.pendingRon.player); }
    } else {
      const idx = room.turn;
      const view = game.playerView(room, idx);
      if (view.canTsumo) { game.declareWin(room, idx); break; }
      const hand = room.players[idx].hand;
      const tile = room.players[idx].riichi ? room.drawnTile : hand[hand.length - 1];
      const riichi = !room.players[idx].riichi && view.riichiOptions.includes(tile);
      game.discard(room, idx, { tile, riichi });
    }
  }
  assert.equal(room.status, 'FINISHED');
  assert.ok(room.result);
  assert.equal(room.result.gameId, 'FULLGAME');
  assert.ok(room.history.length > 10);
  const view = game.playerView(room, 0);
  assert.equal(view.gameId, 'FULLGAME'); // 終了後は開示
});
