'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const game = require('../backend/game');
const { createHandler, createMemoryStore } = require('../backend/app');

function startRoom(room) {
  game.joinRoom(room, { name: 'B' });
  game.agreeRoom(room, 0);
  game.agreeRoom(room, 1);
  return room;
}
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
  const room = startRoom(makeRoom());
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
  const room = startRoom(makeRoom('SECRET12'));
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
  assert.equal(joined.body.status, 'WAITING'); // 参加だけでは開始しない
  assert.equal(joined.body.waitingFor, 'your_agreement');

  const agreed2 = await call('POST /rooms/{roomId}/agree', { p: player2Token }, { roomId });
  assert.equal(agreed2.status, 200);
  assert.equal(agreed2.body.status, 'WAITING'); // 片方の同意だけでは開始しない
  assert.equal(agreed2.body.waitingFor, 'opponent_agreement');
  assert.equal(agreed2.body.me.agreed, true);
  assert.equal(agreed2.body.opponent.agreed, false);

  const agreed1 = await call('POST /rooms/{roomId}/agree', { p: player1Token }, { roomId });
  assert.equal(agreed1.status, 200);
  assert.equal(agreed1.body.status, 'PLAYING'); // 双方同意で開始
  assert.equal(agreed1.body.me.hand.length, 14); // 親がツモ済み
  assert.equal(agreed1.body.me.sortedHand.length, 13); // ツモ牌を除いた理牌
  assert.ok(agreed1.body.me.drawnTile);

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
  const room = startRoom(makeRoom('FULLGAME'));
  let guard = 0;
  while (room.status === 'PLAYING' && guard++ < 500) {
    if (room.phase === 'call') {
      if (room.pendingCall.canRon) game.declareWin(room, room.pendingCall.player);
      else game.passCall(room, room.pendingCall.player);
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

test('同意フロー: 参加・片方同意では開始せず、双方同意で開始する', () => {
  const room = makeRoom('AGREE123');
  // 未参加者は同意できない
  assert.throws(() => game.agreeRoom(room, 1), /参加/);
  // 作成者が先に同意しても、相手未参加では開始しない
  game.agreeRoom(room, 0);
  assert.equal(room.status, 'WAITING');
  assert.equal(game.playerView(room, 0).waitingFor, 'opponent_join');
  // 相手が参加しても、相手未同意では開始しない
  game.joinRoom(room, { name: 'B' });
  assert.equal(room.status, 'WAITING');
  assert.equal(game.playerView(room, 0).waitingFor, 'opponent_agreement');
  assert.equal(game.playerView(room, 1).waitingFor, 'your_agreement');
  assert.equal(room.players[0].hand.length, 13); // まだツモしていない
  // 双方同意で開始し、親がツモする
  game.agreeRoom(room, 1);
  assert.equal(room.status, 'PLAYING');
  assert.equal(room.players[0].hand.length, 14);
  assert.ok(room.drawnTile);
  // 開始後の同意は冪等
  game.agreeRoom(room, 1);
  assert.equal(room.status, 'PLAYING');
  // historyに同意と開始が残る
  assert.equal(room.history.filter((h) => h.action === 'agree').length, 2);
  assert.equal(room.history.filter((h) => h.action === 'start').length, 1);
});

test('ツモ切り記録: ツモ牌を切るとdiscardsとhistoryにtsumogiriが付く', () => {
  const room = startRoom(makeRoom('TSUMO123'));
  const drawn = room.drawnTile;
  game.discard(room, 0, { tile: drawn, fromDrawn: true });
  assert.equal(room.players[0].discards[0].tsumogiri, true);
  const hist = room.history.find((h) => h.action === 'discard');
  assert.equal(hist.tsumogiri, true);
  assert.equal(room.lastDiscard.tsumogiri, true);
});

test('ツモ切り記録: 手出しはtsumogiriにならない（同種牌でもfromDrawnで区別）', () => {
  const room = startRoom(makeRoom('TEDASHI1'));
  const drawn = room.drawnTile;
  const handTile = room.players[0].hand.find((t) => t !== drawn);
  game.discard(room, 0, { tile: handTile, fromDrawn: false });
  assert.equal(room.players[0].discards[0].tsumogiri, false);

  // ツモ牌と同種の牌を手牌から切った場合も、手出しとして記録される
  const room2 = startRoom(makeRoom('TEDASHI2'));
  game.discard(room2, 0, { tile: room2.drawnTile, fromDrawn: false });
  assert.equal(room2.players[0].discards[0].tsumogiri, false);

  // fromDrawn未指定ならツモ牌と同種の打牌をツモ切りとみなす（後方互換）
  const room3 = startRoom(makeRoom('TEDASHI3'));
  game.discard(room3, 0, { tile: room3.drawnTile });
  assert.equal(room3.players[0].discards[0].tsumogiri, true);
});

// ---------- Issues #4・#5: 鳴き・連戦 ----------
/** 対局中ルームの手牌等を差し替えて鳴きシナリオを作る */
function scenarioRoom({ hands, turn = 0, drawnTile = null, riichi = [false, false] }) {
  const room = startRoom(makeRoom('SCENARIO'));
  room.players[0].hand = game.sortHand(hands[0]);
  room.players[1].hand = game.sortHand(hands[1]);
  room.players[0].riichi = riichi[0];
  room.players[1].riichi = riichi[1];
  room.turn = turn;
  room.phase = 'discard';
  room.drawnTile = drawnTile;
  room.pendingCall = null;
  room.kuikae = [];
  return room;
}

test('鳴き: ポンして食いタンでロン和了できる（門前役は付かない）', () => {
  // 副露手の和了判定: 234p 345s 67s 55s + ポン888p、8sロン → 断幺九のみ
  const ev = game.evaluateWin({
    hand: ['2p','3p','4p','3s','4s','5s','6s','7s','5s','5s'],
    melds: [{ type: 'pon', tiles: ['8p','8p','8p'], calledTile: '8p', from: 0 }],
    winTile: '8s', tsumo: false, riichi: false, isDealer: false,
    doraIndicator: '1z', uraIndicator: null,
  });
  assert.ok(ev);
  assert.ok(ev.hupai.some((h) => h.name === '断幺九'));
  assert.ok(!ev.hupai.some((h) => h.name === '門前清自摸和' || h.name === '平和' || h.name === '立直'));
});

test('鳴き: ポン→打牌で手番が進み、食い替えは拒否、副露がビューに出る', () => {
  const room = scenarioRoom({
    hands: [
      ['1m','2p','3p','4p','6p','7p','8p','2s','3s','4s','6s','7s','9s','5p'],
      ['5p','5p','1p','1p','9p','9p','1s','9s','1z','2z','3z','4z','9m'],
    ],
    drawnTile: '5p',
  });
  game.discard(room, 0, { tile: '5p', fromDrawn: true });
  assert.equal(room.phase, 'call');
  const view1 = game.playerView(room, 1);
  assert.ok(view1.callOptions.pon);
  assert.equal(view1.callOptions.tile, '5p');
  // 判断中は相手（捨てた側）の手番が進まない
  assert.throws(() => game.discard(room, 0, { tile: '1m' }), /手番/);
  game.callMeld(room, 1, { type: 'pon', tiles: ['5p','5p'] });
  assert.equal(room.turn, 1);
  assert.equal(room.phase, 'discard');
  assert.equal(room.players[1].melds.length, 1);
  assert.equal(room.players[1].hand.length, 11);
  assert.equal(room.players[0].discards[0].called, true);
  // 食い替え（ポンした5pと同種）は切れない。手牌に5pはないので別シナリオで確認する
  const viewAfter = game.playerView(room, 1);
  assert.equal(viewAfter.me.melds[0].type, 'pon');
  assert.equal(game.playerView(room, 0).opponent.melds[0].type, 'pon');
  assert.ok(room.history.some((h) => h.action === 'pon'));
  game.discard(room, 1, { tile: '9m' });
  // 相手に鳴き・ロンがなければ通常ツモへ
  if (room.phase === 'discard') assert.equal(room.turn, 0);
});

test('鳴き: チーの選択肢と食い替え禁止（順子の反対側）', () => {
  const room = scenarioRoom({
    hands: [
      ['1m','9m','1p','9p','1s','9s','1z','2z','3z','4z','5z','6z','7z','3p'],
      ['4p','5p','6p','1p','9p','1s','9s','1z','2z','3z','4z','5z','6z'],
    ],
    drawnTile: '3p',
  });
  game.discard(room, 0, { tile: '3p', fromDrawn: true });
  assert.equal(room.phase, 'call');
  const co = game.playerView(room, 1).callOptions;
  assert.deepEqual(co.chi, [['4p','5p']]);
  game.callMeld(room, 1, { type: 'chi', tiles: ['4p','5p'] });
  // 3pを45pでチーした直後は6p（反対側）を切れない
  assert.throws(() => game.discard(room, 1, { tile: '6p' }), /食い替え/);
  game.discard(room, 1, { tile: '1z' });
});

test('鳴き: 明槓は嶺上牌をツモってから打牌、暗槓・加槓も可能', () => {
  const room = scenarioRoom({
    hands: [
      ['1m','9m','1p','9p','1s','9s','1z','2z','3z','4z','5z','6z','7z','8p'],
      ['8p','8p','8p','1p','9p','1s','9s','1z','2z','3z','4z','5z','6z'],
    ],
    drawnTile: '8p',
  });
  const wallBefore = game.remainingWall(room);
  game.discard(room, 0, { tile: '8p', fromDrawn: true });
  assert.ok(game.playerView(room, 1).callOptions.minkan);
  game.callMeld(room, 1, { type: 'minkan' });
  assert.equal(room.players[1].melds[0].type, 'minkan');
  assert.equal(room.players[1].melds[0].tiles.length, 4);
  assert.ok(room.drawnTile); // 嶺上牌
  assert.equal(game.remainingWall(room), wallBefore - 1);
  assert.ok(room.history.some((h) => h.action === 'rinshan'));

  // 暗槓
  const room2 = scenarioRoom({
    hands: [
      ['7z','7z','7z','7z','2p','3p','4p','6p','7p','8p','2s','3s','4s','9s'],
      ['1m','9m','1p','9p','1s','9s','1z','2z','3z','4z','5z','6z','7z'],
    ],
    drawnTile: '9s',
  });
  assert.deepEqual(game.playerView(room2, 0).kanOptions, ['7z']);
  game.declareKan(room2, 0, { tile: '7z' });
  assert.equal(room2.players[0].melds[0].type, 'ankan');
  assert.ok(room2.drawnTile);

  // 加槓（ポン済み＋4枚目）
  const room3 = scenarioRoom({
    hands: [
      ['8p','2p','3p','4p','6p','7p','9p','2s','3s','4s','6s','7s','9s','1m'],
      ['1m','9m','1p','9p','1s','9s','1z','2z','3z','4z','5z','6z','7z'],
    ],
    drawnTile: '1m',
  });
  room3.players[0].melds = [{ type: 'pon', tiles: ['8p','8p','8p'], calledTile: '8p', from: 1 }];
  room3.players[0].hand = room3.players[0].hand.slice(0, 11);
  assert.deepEqual(game.playerView(room3, 0).kanOptions, ['8p']);
  game.declareKan(room3, 0, { tile: '8p' });
  assert.equal(room3.players[0].melds[0].type, 'kakan');
  assert.equal(room3.players[0].melds[0].tiles.length, 4);
});

test('鳴き: リーチ後は鳴けず、パスで通常ツモに進む。ロン優先表示', () => {
  const room = scenarioRoom({
    hands: [
      ['1m','9m','1p','9p','1s','9s','1z','2z','3z','4z','5z','6z','7z','5p'],
      ['5p','5p','1p','1p','9p','9p','1s','9s','1z','2z','3z','4z','9m'],
    ],
    drawnTile: '5p',
    riichi: [false, true],
  });
  game.discard(room, 0, { tile: '5p', fromDrawn: true });
  // リーチ中の相手はポンできない（ロンも不可な手なので判断フェーズにならない）
  assert.equal(room.phase, 'discard');
  assert.equal(room.turn, 1);

  // ロン可能＋ポン可能な場合は両方提示され、ロンが選べる
  const room2 = scenarioRoom({
    hands: [
      ['1m','9m','1p','9p','1s','9s','1z','2z','3z','4z','5z','6z','7z','8p'],
      ['2p','3p','4p','3s','4s','5s','6s','7s','8s','5s','5s','8p','8p'],
    ],
    drawnTile: '8p',
  });
  game.discard(room2, 0, { tile: '8p', fromDrawn: true });
  const co = game.playerView(room2, 1).callOptions;
  assert.equal(co.canRon, true);
  assert.ok(co.pon); // 8pポンも可能だがロン優先
  game.passCall(room2, 1);
  assert.equal(room2.phase, 'discard');
  assert.equal(room2.turn, 1); // パス後は捨てた側の次＝判断した側がツモ
  assert.equal(room2.players[1].hand.length, 14);
});

test('連戦: 双方OKで親交代・点棒引き継ぎ・第2局開始、片方だけでは開始しない', () => {
  const room = startRoom(makeRoom('REMATCH1'));
  // 局を強制終了させる（流局）
  room.players[0].score = 31000;
  room.players[1].score = 19000;
  room.status = 'FINISHED';
  room.phase = null;
  room.result = { type: 'tsumo', winner: 0, scores: [31000, 19000], gameId: 'REMATCH1' };
  room.matchWins = [1, 0];

  game.rematchRoom(room, 0, 'NEXT1234');
  assert.equal(room.status, 'FINISHED'); // 片方だけでは開始しない
  assert.equal(game.playerView(room, 1).opponent.rematch, true);

  game.rematchRoom(room, 1, 'NEXT1234');
  assert.equal(room.status, 'PLAYING');
  assert.equal(room.round, 2);
  assert.equal(room.dealer, 1); // 親交代
  assert.equal(room.turn, 1);
  assert.equal(room.players[1].hand.length, 14); // 新しい親がツモ済み
  assert.equal(room.players[0].hand.length, 13);
  assert.equal(room.players[0].score, 31000); // 点棒引き継ぎ
  assert.equal(room.players[1].score, 19000);
  assert.deepEqual(room.matchWins, [1, 0]); // 通算勝敗引き継ぎ
  assert.equal(room.gameId, 'NEXT1234'); // ゲームID新規
  assert.equal(game.playerView(room, 0).gameId, null); // 対局中は伏せる
  assert.equal(game.playerView(room, 0).match.round, 2);
  assert.ok(room.history.some((h) => h.action === 'rematch_start'));
  // 対局中の連戦は不可
  assert.throws(() => game.rematchRoom(room, 0), /終了/);
});

test('API: 鳴き・連戦ルート', async () => {
  const handler = createHandler(createMemoryStore());
  const call = async (routeKey, body, pathParameters, queryStringParameters) => {
    const r = await handler({ routeKey, body: body ? JSON.stringify(body) : null, pathParameters, queryStringParameters });
    return { status: r.statusCode, body: JSON.parse(r.body) };
  };
  const created = await call('POST /rooms', { name: 'A' });
  const { roomId, player1Token, player2Token } = created.body;
  await call('POST /rooms/{roomId}/join', { p: player2Token, name: 'B' }, { roomId });
  await call('POST /rooms/{roomId}/agree', { p: player1Token }, { roomId });
  const started = await call('POST /rooms/{roomId}/agree', { p: player2Token }, { roomId });
  assert.equal(started.body.round, 1);
  assert.ok(typeof started.body.remainingWall === 'number');
  // 対局中の連戦は409、鳴けない状態の鳴きも409
  const badRematch = await call('POST /rooms/{roomId}/rematch', { p: player1Token }, { roomId });
  assert.equal(badRematch.status, 409);
  const badCall = await call('POST /rooms/{roomId}/call', { p: player2Token, type: 'pon' }, { roomId });
  assert.equal(badCall.status, 409);
  const badKan = await call('POST /rooms/{roomId}/kan', { p: player1Token, tile: '1z' }, { roomId });
  assert.equal(badKan.status, 400);
});
