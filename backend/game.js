'use strict';
/**
 * 二人打ち麻雀（一局戦）ロジック層。
 * DynamoDB等の永続化から分離し、純粋な状態遷移として実装する（テスト可能）。
 * 牌表記: '1m' '9m' '0p'(赤5筒) '5s' '1z'〜'7z' 形式。
 */
const Majiang = require('@kobalab/majiang-core');

// ---------- 牌構成 ----------
function buildTiles() {
  const tiles = [];
  for (const n of [1, 9]) for (let i = 0; i < 4; i++) tiles.push(`${n}m`);
  for (const suit of ['p', 's']) {
    for (let n = 1; n <= 9; n++) {
      for (let i = 0; i < 4; i++) {
        // 赤5筒・赤5索 各1枚
        tiles.push(n === 5 && i === 0 ? `0${suit}` : `${n}${suit}`);
      }
    }
  }
  for (let n = 1; n <= 7; n++) for (let i = 0; i < 4; i++) tiles.push(`${n}z`);
  return tiles; // 108枚
}

// ---------- 決定的PRNG ----------
function hashSeed(str) {
  // FNV-1a 32bit
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffledWall(gameId) {
  const rand = mulberry32(hashSeed(String(gameId)));
  const wall = buildTiles();
  for (let i = wall.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [wall[i], wall[j]] = [wall[j], wall[i]];
  }
  return wall;
}

const GAME_ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateGameId(rand = Math.random) {
  let id = '';
  for (let i = 0; i < 8; i++) id += GAME_ID_CHARS[Math.floor(rand() * GAME_ID_CHARS.length)];
  return id;
}

// ---------- majiang-core 変換 ----------
const SUIT_ORDER = { m: 0, p: 1, s: 2, z: 3 };
function tileSortKey(t) {
  const n = t[0] === '0' ? 5 : Number(t[0]);
  return SUIT_ORDER[t[1]] * 10 + n + (t[0] === '0' ? 0.5 : 0);
}
function sortHand(hand) {
  return [...hand].sort((a, b) => tileSortKey(a) - tileSortKey(b));
}
/** '1m'形式の配列 → majiang-core文字列 'm1...'。lastTileはツモ牌として末尾に付ける */
function toMajiangString(tiles, lastTile = null) {
  const groups = { m: '', p: '', s: '', z: '' };
  for (const t of sortHand(tiles)) groups[t[1]] += t[0];
  let s = '';
  for (const suit of ['m', 'p', 's', 'z']) if (groups[suit]) s += suit + groups[suit];
  if (lastTile) s += lastTile[1] + lastTile[0];
  return s;
}
function toMajiangTile(t) { return t[1] + t[0]; } // '1m' -> 'm1', '0p' -> 'p0'

function shanten(hand13) {
  return Majiang.Util.xiangting(Majiang.Shoupai.fromString(toMajiangString(hand13)));
}
function waitingTiles(hand13) {
  const sp = Majiang.Shoupai.fromString(toMajiangString(hand13));
  if (Majiang.Util.xiangting(sp) !== 0) return [];
  // tingpai は 'm1' 形式で返す
  return (Majiang.Util.tingpai(sp) || []).map((t) => t[1] + t[0]);
}

/**
 * 和了判定・点数計算。
 * hand: 和了牌を含まない13枚（ロン）/ 含む14枚（ツモ、winTileはツモ牌）
 * 戻り値: null（和了不可 or 役なし）| {hupai, fu, fanshu, defen}
 */
function evaluateWin({ hand, winTile, tsumo, riichi, isDealer, doraIndicator, uraIndicator }) {
  let shoupai;
  let rongpai = null;
  if (tsumo) {
    const rest = [...hand];
    const idx = rest.indexOf(winTile);
    if (idx < 0) return null;
    rest.splice(idx, 1);
    shoupai = Majiang.Shoupai.fromString(toMajiangString(rest, winTile));
  } else {
    shoupai = Majiang.Shoupai.fromString(toMajiangString(hand));
    rongpai = toMajiangTile(winTile) + '-';
  }
  if (Majiang.Util.xiangting(shoupai) !== -1 && !rongpai) return null;
  const param = Majiang.Util.hule_param({
    zhuangfeng: 0, // 東場
    menfeng: isDealer ? 0 : 1,
    lizhi: riichi ? 1 : 0,
    baopai: doraIndicator ? [toMajiangTile(doraIndicator)] : [],
    fubaopai: riichi && uraIndicator ? [toMajiangTile(uraIndicator)] : null,
  });
  const rv = Majiang.Util.hule(shoupai, rongpai, param);
  if (!rv || !rv.hupai || rv.hupai.length === 0) return null;
  return { hupai: rv.hupai, fu: rv.fu, fanshu: rv.fanshu, defen: rv.defen };
}

/** リーチ宣言可能な打牌一覧（打牌後に聴牌になる牌） */
function riichiDiscardOptions(hand14) {
  const opts = new Set();
  for (const t of new Set(hand14)) {
    const rest = [...hand14];
    rest.splice(rest.indexOf(t), 1);
    if (shanten(rest) === 0) opts.add(t);
  }
  return [...opts];
}

// ---------- ルーム生成 ----------
const DEAD_WALL = 2; // ドラ表示牌・裏ドラ表示牌として末尾2枚を確保
function createRoom({ roomId, gameId, tokens, creatorName, creatorPlayerId, invitedBy, now, ttlDays }) {
  const wall = shuffledWall(gameId);
  const hands = [[], []];
  let idx = 0;
  // 4枚×3回＋1枚を交互に配る
  for (let round = 0; round < 3; round++) {
    for (let p = 0; p < 2; p++) for (let i = 0; i < 4; i++) hands[p].push(wall[idx++]);
  }
  for (let p = 0; p < 2; p++) hands[p].push(wall[idx++]);
  return {
    roomId,
    gameId,
    status: 'WAITING', // WAITING | PLAYING | FINISHED
    phase: null, // 'discard' | 'ron'
    players: [
      { token: tokens[0], name: creatorName || 'プレイヤー1', playerId: creatorPlayerId || null,
        hand: sortHand(hands[0]), discards: [], riichi: false, score: 25000, joined: true, agreed: false },
      { token: tokens[1], name: 'プレイヤー2', playerId: null,
        hand: sortHand(hands[1]), discards: [], riichi: false, score: 25000, joined: false, agreed: false },
    ],
    wall,
    wallIndex: idx,
    doraIndicator: wall[wall.length - 1],
    uraIndicator: wall[wall.length - 2],
    turn: 0,
    dealer: 0,
    drawnTile: null,
    lastDiscard: null,
    pendingRon: null,
    riichiSticks: 0,
    result: null,
    history: [],
    invitedBy: invitedBy || null,
    statsRecorded: false,
    version: 0,
    createdAt: now,
    ttl: now + ttlDays * 86400,
  };
}

function remainingWall(room) {
  return room.wall.length - DEAD_WALL - room.wallIndex;
}

function record(room, entry) {
  room.history.push({ seq: room.history.length + 1, ...entry });
}

class GameError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function drawTile(room, playerIdx) {
  if (remainingWall(room) <= 0) return false;
  const tile = room.wall[room.wallIndex++];
  room.players[playerIdx].hand.push(tile);
  room.drawnTile = tile;
  room.turn = playerIdx;
  room.phase = 'discard';
  record(room, { player: playerIdx, action: 'draw', tile });
  return true;
}

function finishRyuukyoku(room) {
  const tenpai = room.players.map((p) => shanten(p.hand.slice(0, 13)) === 0);
  room.status = 'FINISHED';
  room.phase = null;
  room.result = {
    type: 'ryuukyoku',
    winner: null,
    tenpai,
    hands: room.players.map((p) => sortHand(p.hand)),
    scores: room.players.map((p) => p.score),
    gameId: room.gameId,
  };
  record(room, { player: null, action: 'ryuukyoku', tenpai });
}

function advanceAfterDiscard(room, discarderIdx) {
  const next = 1 - discarderIdx;
  if (!drawTile(room, next)) finishRyuukyoku(room);
}

// ---------- アクション ----------
function joinRoom(room, { name, playerId }) {
  if (room.status !== 'WAITING') throw new GameError(409, '対局は既に開始しています');
  if (room.players[1].joined) return room; // 再参加は冪等
  room.players[1].joined = true;
  if (name) room.players[1].name = String(name).slice(0, 20);
  if (playerId) room.players[1].playerId = playerId;
  record(room, { player: 1, action: 'join' });
  maybeStart(room);
  return room;
}

/** ルール同意。双方が参加済みかつ同意済みになった時点で配牌・開始する */
function agreeRoom(room, playerIdx) {
  if (room.status === 'FINISHED') throw new GameError(409, '対局は終了しています');
  if (room.status === 'PLAYING') return room; // 開始後は冪等
  if (!room.players[playerIdx].joined) throw new GameError(409, '先に参加してください');
  if (!room.players[playerIdx].agreed) {
    room.players[playerIdx].agreed = true;
    record(room, { player: playerIdx, action: 'agree' });
  }
  maybeStart(room);
  return room;
}

function maybeStart(room) {
  if (room.status !== 'WAITING') return;
  if (!room.players.every((p) => p.joined && p.agreed)) return;
  room.status = 'PLAYING';
  record(room, { player: null, action: 'start' });
  drawTile(room, room.dealer); // 親が14枚目をツモ
}

function canRon(room, playerIdx, tile) {
  const p = room.players[playerIdx];
  // 捨て牌フリテン（簡易）: 自分の捨て牌に待ち牌があればロン不可
  const waits = waitingTiles(p.hand);
  const normalized = tile[0] === '0' ? '5' + tile[1] : tile;
  if (!waits.some((w) => (w[0] === '0' ? '5' + w[1] : w) === normalized)) return null;
  if (p.discards.some((d) => {
    const dt = d.tile[0] === '0' ? '5' + d.tile[1] : d.tile;
    return waits.some((w) => (w[0] === '0' ? '5' + w[1] : w) === dt);
  })) return null;
  return evaluateWin({
    hand: p.hand, winTile: tile, tsumo: false, riichi: p.riichi,
    isDealer: playerIdx === room.dealer,
    doraIndicator: room.doraIndicator, uraIndicator: room.uraIndicator,
  });
}

function discard(room, playerIdx, { tile, riichi = false, fromDrawn }) {
  if (room.status !== 'PLAYING') throw new GameError(409, '対局中ではありません');
  if (room.phase !== 'discard' || room.turn !== playerIdx) throw new GameError(409, 'あなたの手番ではありません');
  const p = room.players[playerIdx];
  if (!p.hand.includes(tile)) throw new GameError(400, 'その牌は手牌にありません');
  if (p.riichi && tile !== room.drawnTile) throw new GameError(400, 'リーチ後はツモ切り固定です');
  if (riichi) {
    if (p.riichi) throw new GameError(400, '既にリーチしています');
    if (p.score < 1000) throw new GameError(400, 'リーチ棒が足りません');
    if (!riichiDiscardOptions(p.hand).includes(tile)) throw new GameError(400, 'その打牌では聴牌になりません');
  }
  p.hand.splice(p.hand.indexOf(tile), 1);
  p.hand = sortHand(p.hand);
  if (riichi) {
    p.riichi = true;
    p.score -= 1000;
    room.riichiSticks += 1;
  }
  // ツモ切り判定: クライアントが「ツモ牌スロットから切った」と明示すればそれを正とし、
  // 明示がなければツモ牌と同種の打牌をツモ切りとみなす（同種牌が手牌にある場合の手出しと区別するため）
  const tsumogiri = fromDrawn === true ? tile === room.drawnTile
    : fromDrawn === false ? false
    : tile === room.drawnTile;
  p.discards.push({ tile, riichi: !!riichi, tsumogiri });
  room.lastDiscard = { player: playerIdx, tile, tsumogiri };
  room.drawnTile = null;
  record(room, { player: playerIdx, action: riichi ? 'riichi' : 'discard', tile, tsumogiri });

  const opponent = 1 - playerIdx;
  if (canRon(room, opponent, tile)) {
    room.phase = 'ron';
    room.pendingRon = { player: opponent, tile, from: playerIdx };
  } else if (remainingWall(room) <= 0) {
    finishRyuukyoku(room);
  } else {
    advanceAfterDiscard(room, playerIdx);
  }
  return room;
}

function finishWin(room, winnerIdx, winType, winTile, evaluation) {
  const loserIdx = 1 - winnerIdx;
  const stickPoints = room.riichiSticks * 1000;
  room.players[winnerIdx].score += evaluation.defen + stickPoints;
  room.players[loserIdx].score -= evaluation.defen;
  room.status = 'FINISHED';
  room.phase = null;
  room.pendingRon = null;
  const winnerHand = winType === 'ron'
    ? sortHand([...room.players[winnerIdx].hand, winTile])
    : sortHand(room.players[winnerIdx].hand);
  room.result = {
    type: winType,
    winner: winnerIdx,
    loser: loserIdx,
    winTile,
    hand: winnerHand,
    hupai: evaluation.hupai,
    fu: evaluation.fu,
    fanshu: evaluation.fanshu,
    defen: evaluation.defen,
    riichiSticks: room.riichiSticks,
    uraIndicator: room.players[winnerIdx].riichi ? room.uraIndicator : null,
    scores: room.players.map((p) => p.score),
    gameId: room.gameId,
  };
  record(room, { player: winnerIdx, action: winType, tile: winTile, defen: evaluation.defen });
}

function declareWin(room, playerIdx) {
  if (room.status !== 'PLAYING') throw new GameError(409, '対局中ではありません');
  const p = room.players[playerIdx];
  if (room.phase === 'discard' && room.turn === playerIdx) {
    const ev = evaluateWin({
      hand: p.hand, winTile: room.drawnTile, tsumo: true, riichi: p.riichi,
      isDealer: playerIdx === room.dealer,
      doraIndicator: room.doraIndicator, uraIndicator: room.uraIndicator,
    });
    if (!ev) throw new GameError(400, '和了できません（役なし、または未完成）');
    finishWin(room, playerIdx, 'tsumo', room.drawnTile, ev);
  } else if (room.phase === 'ron' && room.pendingRon && room.pendingRon.player === playerIdx) {
    const ev = canRon(room, playerIdx, room.pendingRon.tile);
    if (!ev) throw new GameError(400, 'ロンできません');
    finishWin(room, playerIdx, 'ron', room.pendingRon.tile, ev);
  } else {
    throw new GameError(409, '和了宣言できる状態ではありません');
  }
  return room;
}

function passRon(room, playerIdx) {
  if (room.status !== 'PLAYING' || room.phase !== 'ron' || !room.pendingRon
      || room.pendingRon.player !== playerIdx) {
    throw new GameError(409, 'パスできる状態ではありません');
  }
  const from = room.pendingRon.from;
  room.pendingRon = null;
  record(room, { player: playerIdx, action: 'pass' });
  if (remainingWall(room) <= 0) finishRyuukyoku(room);
  else advanceAfterDiscard(room, from);
  return room;
}

// ---------- 自分視点ビュー（秘匿） ----------
function playerView(room, playerIdx) {
  const me = room.players[playerIdx];
  const opp = room.players[1 - playerIdx];
  const finished = room.status === 'FINISHED';
  const myTurn = room.status === 'PLAYING' && room.phase === 'discard' && room.turn === playerIdx;
  let canTsumo = false;
  let riichiOptions = [];
  if (myTurn) {
    canTsumo = !!evaluateWin({
      hand: me.hand, winTile: room.drawnTile, tsumo: true, riichi: me.riichi,
      isDealer: playerIdx === room.dealer,
      doraIndicator: room.doraIndicator, uraIndicator: room.uraIndicator,
    });
    if (!me.riichi && me.score >= 1000) riichiOptions = riichiDiscardOptions(me.hand);
  }
  return {
    roomId: room.roomId,
    status: room.status,
    phase: room.phase,
    you: playerIdx,
    dealer: room.dealer,
    turn: room.turn,
    doraIndicator: room.doraIndicator,
    remainingWall: Math.max(0, remainingWall(room)),
    riichiSticks: room.riichiSticks,
    me: {
      name: me.name, hand: sortHand(me.hand), discards: me.discards,
      // ツモ牌を除いた理牌済み手牌（フロントはツモ牌を右端に分離表示する）
      sortedHand: myTurn ? sortHand(me.hand.filter((_, i) => i !== me.hand.lastIndexOf(room.drawnTile))) : sortHand(me.hand),
      riichi: me.riichi, score: me.score, joined: me.joined, agreed: !!me.agreed,
      drawnTile: myTurn ? room.drawnTile : null,
    },
    opponent: {
      name: opp.name, handCount: opp.hand.length, discards: opp.discards,
      riichi: opp.riichi, score: opp.score, joined: opp.joined, agreed: !!opp.agreed,
    },
    // WAITING中の待ち理由: opponent_join | your_agreement | opponent_agreement
    waitingFor: room.status !== 'WAITING' ? null
      : !opp.joined ? 'opponent_join'
      : !me.agreed ? 'your_agreement'
      : 'opponent_agreement',
    lastDiscard: room.lastDiscard,
    canTsumo,
    canRon: room.phase === 'ron' && room.pendingRon && room.pendingRon.player === playerIdx,
    riichiOptions,
    // ゲームIDは終了後にのみ開示（牌山再現防止）
    gameId: finished ? room.gameId : null,
    result: finished ? room.result : null,
    history: finished ? room.history : room.history.filter((h) => h.action !== 'draw'),
    version: room.version,
  };
}

module.exports = {
  buildTiles, shuffledWall, generateGameId, hashSeed, mulberry32,
  sortHand, shanten, waitingTiles, evaluateWin, riichiDiscardOptions,
  createRoom, joinRoom, agreeRoom, discard, declareWin, passRon, canRon,
  playerView, remainingWall, GameError,
};
