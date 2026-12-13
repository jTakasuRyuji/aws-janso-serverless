'use strict';
/**
 * 二人打ち麻雀（一局戦・連戦可）ロジック層。
 * DynamoDB等の永続化から分離し、純粋な状態遷移として実装する（テスト可能）。
 * 牌表記: '1m' '9m' '0p'(赤5筒) '5s' '1z'〜'7z' 形式。
 * 鳴き（ポン・チー・明槓・暗槓・加槓）あり、食いタンあり（Issues #4・#5）。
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
/** 赤ドラを通常の5に正規化する（同種判定用） */
function normTile(t) { return t[0] === '0' ? '5' + t[1] : t; }
function tileNum(t) { return t[0] === '0' ? 5 : Number(t[0]); }

/**
 * 副露面子 → majiang-core 文字列。
 * 鳴いた牌の数字の後ろに '-' を付ける（相手＝上家扱い。2人打ちでは方向は一意）。
 * 暗槓は印なし、加槓はポン面子の後ろに追加牌を付ける。
 */
function meldToMajiang(meld) {
  const suit = meld.tiles[0][1];
  const digits = meld.tiles.map((t) => t[0]);
  if (meld.type === 'ankan') return suit + digits.join('');
  if (meld.type === 'minkan') return suit + digits.join('') + '-';
  if (meld.type === 'kakan') {
    const ponTiles = meld.tiles.slice(0, 3);
    const others = [...ponTiles];
    others.splice(others.indexOf(meld.calledTile), 1);
    return suit + others.map((t) => t[0]).join('') + meld.calledTile[0] + '-' + meld.tiles[3][0];
  }
  if (meld.type === 'pon') {
    const others = [...meld.tiles];
    others.splice(others.indexOf(meld.calledTile), 1);
    return suit + others.map((t) => t[0]).join('') + meld.calledTile[0] + '-';
  }
  // chi: 数字順に並べ、鳴いた牌に '-' を付ける
  const sorted = sortHand(meld.tiles);
  let s = suit;
  let marked = false;
  for (const t of sorted) {
    s += t[0];
    if (!marked && t === meld.calledTile) { s += '-'; marked = true; }
  }
  return s;
}

/** '1m'形式の配列＋副露 → majiang-core文字列。lastTileはツモ牌として末尾に付ける */
function toMajiangString(tiles, lastTile = null, melds = []) {
  const groups = { m: '', p: '', s: '', z: '' };
  for (const t of sortHand(tiles)) groups[t[1]] += t[0];
  let s = '';
  for (const suit of ['m', 'p', 's', 'z']) if (groups[suit]) s += suit + groups[suit];
  if (lastTile) s += lastTile[1] + lastTile[0];
  for (const m of melds) s += ',' + meldToMajiang(m);
  return s;
}
function toMajiangTile(t) { return t[1] + t[0]; } // '1m' -> 'm1', '0p' -> 'p0'

function shanten(hand, melds = []) {
  return Majiang.Util.xiangting(Majiang.Shoupai.fromString(toMajiangString(hand, null, melds)));
}
function waitingTiles(hand, melds = []) {
  const sp = Majiang.Shoupai.fromString(toMajiangString(hand, null, melds));
  if (Majiang.Util.xiangting(sp) !== 0) return [];
  // tingpai は 'm1' 形式で返す
  return (Majiang.Util.tingpai(sp) || []).map((t) => t[1] + t[0]);
}
function isMenzen(player) {
  return (player.melds || []).every((m) => m.type === 'ankan');
}

/**
 * 和了判定・点数計算（副露手対応。食いタンあり、門前役は副露で付かない）。
 * hand: 門前部分。和了牌を含まない13-3n枚（ロン）/ 含む14-3n枚（ツモ、winTileはツモ牌）
 * melds: 副露面子の配列
 * 戻り値: null（和了不可 or 役なし）| {hupai, fu, fanshu, defen}
 */
function evaluateWin({ hand, melds = [], winTile, tsumo, riichi, isDealer, doraIndicator, uraIndicator }) {
  let shoupai;
  let rongpai = null;
  if (tsumo) {
    const rest = [...hand];
    const idx = rest.indexOf(winTile);
    if (idx < 0) return null;
    rest.splice(idx, 1);
    shoupai = Majiang.Shoupai.fromString(toMajiangString(rest, winTile, melds));
  } else {
    shoupai = Majiang.Shoupai.fromString(toMajiangString(hand, null, melds));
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

/** リーチ宣言可能な打牌一覧（打牌後に聴牌になる牌。門前のみ） */
function riichiDiscardOptions(hand, melds = []) {
  const opts = new Set();
  for (const t of new Set(hand)) {
    const rest = [...hand];
    rest.splice(rest.indexOf(t), 1);
    if (shanten(rest, melds) === 0) opts.add(t);
  }
  return [...opts];
}

// ---------- ルーム生成 ----------
const DEAD_WALL = 2; // ドラ表示牌・裏ドラ表示牌として末尾2枚を確保

/** 牌山を配り直して1局分をセットアップする（作成時・連戦時共通） */
function setupRound(room, gameId, dealer) {
  const wall = shuffledWall(gameId);
  const hands = [[], []];
  let idx = 0;
  // 4枚×3回＋1枚を、親から交互に配る
  for (let round = 0; round < 3; round++) {
    for (let k = 0; k < 2; k++) {
      const p = (dealer + k) % 2;
      for (let i = 0; i < 4; i++) hands[p].push(wall[idx++]);
    }
  }
  for (let k = 0; k < 2; k++) hands[(dealer + k) % 2].push(wall[idx++]);
  room.gameId = gameId;
  room.dealer = dealer;
  room.turn = dealer;
  room.wall = wall;
  room.wallIndex = idx;
  room.doraIndicator = wall[wall.length - 1];
  room.uraIndicator = wall[wall.length - 2];
  room.drawnTile = null;
  room.lastDiscard = null;
  room.pendingCall = null;
  room.kuikae = [];
  room.result = null;
  room.players.forEach((p, i) => {
    p.hand = sortHand(hands[i]);
    p.discards = [];
    p.melds = [];
    p.riichi = false;
    p.rematch = false;
  });
}

function createRoom({ roomId, gameId, tokens, creatorName, creatorPlayerId, invitedBy, now, ttlDays }) {
  const room = {
    roomId,
    gameId,
    status: 'WAITING', // WAITING | PLAYING | FINISHED
    phase: null, // 'discard' | 'call'（ロン・鳴き判断待ち）
    players: [
      { token: tokens[0], name: creatorName || 'プレイヤー1', playerId: creatorPlayerId || null,
        hand: [], discards: [], melds: [], riichi: false, score: 25000, joined: true, agreed: false, rematch: false },
      { token: tokens[1], name: 'プレイヤー2', playerId: null,
        hand: [], discards: [], melds: [], riichi: false, score: 25000, joined: false, agreed: false, rematch: false },
    ],
    wall: [],
    wallIndex: 0,
    doraIndicator: null,
    uraIndicator: null,
    turn: 0,
    dealer: 0,
    drawnTile: null,
    lastDiscard: null,
    pendingCall: null,
    kuikae: [], // 食い替え禁止牌（正規化済み）
    riichiSticks: 0,
    round: 1, // 第N局（連戦で増える）
    matchWins: [0, 0], // 通算勝敗
    matchDraws: 0,
    result: null,
    history: [],
    invitedBy: invitedBy || null,
    statsRecorded: false,
    version: 0,
    createdAt: now,
    ttl: now + ttlDays * 86400,
  };
  setupRound(room, gameId, 0);
  return room;
}

function remainingWall(room) {
  return room.wall.length - DEAD_WALL - room.wallIndex;
}

function record(room, entry) {
  room.history.push({ seq: room.history.length + 1, round: room.round, ...entry });
}

class GameError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function drawTile(room, playerIdx, action = 'draw') {
  if (remainingWall(room) <= 0) return false;
  const tile = room.wall[room.wallIndex++];
  room.players[playerIdx].hand.push(tile);
  room.drawnTile = tile;
  room.turn = playerIdx;
  room.phase = 'discard';
  record(room, { player: playerIdx, action, tile });
  return true;
}

function finishRyuukyoku(room) {
  const tenpai = room.players.map((p) => {
    if (shanten(p.hand, p.melds) === 0) return true;
    // 14-3n枚のまま終わる場合（通常はない）は打牌後聴牌も見る
    if (p.hand.length + p.melds.length * 3 === 14) {
      return riichiDiscardOptions(p.hand, p.melds).length > 0;
    }
    return false;
  });
  room.status = 'FINISHED';
  room.phase = null;
  room.pendingCall = null;
  room.matchDraws += 1;
  room.result = {
    type: 'ryuukyoku',
    winner: null,
    tenpai,
    hands: room.players.map((p) => sortHand(p.hand)),
    melds: room.players.map((p) => p.melds),
    scores: room.players.map((p) => p.score),
    gameId: room.gameId,
    round: room.round,
    matchWins: [...room.matchWins],
    matchDraws: room.matchDraws,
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
  const waits = waitingTiles(p.hand, p.melds);
  const normalized = normTile(tile);
  if (!waits.some((w) => normTile(w) === normalized)) return null;
  if (p.discards.some((d) => waits.some((w) => normTile(w) === normTile(d.tile)))) return null;
  return evaluateWin({
    hand: p.hand, melds: p.melds, winTile: tile, tsumo: false, riichi: p.riichi,
    isDealer: playerIdx === room.dealer,
    doraIndicator: room.doraIndicator, uraIndicator: room.uraIndicator,
  });
}

/**
 * 相手の捨て牌に対する鳴き選択肢。
 * 戻り値: { pon: 使用牌候補配列|null, chi: [使用牌2枚,...], minkan: 使用牌配列|null }
 * 使用牌は手牌の実牌（赤ドラを含む）。ポンで赤を使うかどうかは候補で選べる。
 */
function callOptions(room, playerIdx, tile) {
  const p = room.players[playerIdx];
  const opts = { pon: null, chi: [], minkan: null };
  if (p.riichi) return opts; // リーチ後は鳴けない
  const same = p.hand.filter((t) => normTile(t) === normTile(tile));
  if (same.length >= 2) {
    // 赤ドラを温存する候補と、赤を使う候補の両方を出す（異なる場合のみ）
    const sorted = sortHand(same);
    const keepRed = sorted.slice(0, 2);
    const useRed = sorted.slice(-2);
    opts.pon = [keepRed];
    if (JSON.stringify(keepRed) !== JSON.stringify(useRed)) opts.pon.push(useRed);
  }
  if (same.length >= 3 && remainingWall(room) > 0) opts.minkan = sortHand(same).slice(0, 3);
  // チー（筒子・索子のみ。萬子は1・9しかなく順子にならない）
  if (tile[1] === 'p' || tile[1] === 's') {
    const n = tileNum(tile);
    const combos = [[n - 2, n - 1], [n - 1, n + 1], [n + 1, n + 2]];
    for (const combo of combos) {
      if (combo.some((x) => x < 1 || x > 9)) continue;
      const used = [];
      let ok = true;
      for (const x of combo) {
        // 赤ドラより通常の5を優先して使う
        const cand = p.hand.filter((t) => t[1] === tile[1] && tileNum(t) === x && !used.includes(t));
        if (cand.length === 0) { ok = false; break; }
        used.push(cand.find((t) => t[0] !== '0') || cand[0]);
      }
      if (ok) opts.chi.push(used);
    }
  }
  return opts;
}

function hasCallOptions(opts) {
  return !!(opts.pon || opts.minkan || opts.chi.length > 0);
}

/** 自分の手番で可能な暗槓・加槓（正規化した牌の配列） */
function kanOptions(room, playerIdx) {
  const p = room.players[playerIdx];
  if (p.riichi || remainingWall(room) <= 0) return [];
  const opts = new Set();
  const counts = {};
  for (const t of p.hand) counts[normTile(t)] = (counts[normTile(t)] || 0) + 1;
  for (const [t, c] of Object.entries(counts)) if (c === 4) opts.add(t); // 暗槓
  for (const m of p.melds) {
    if (m.type === 'pon' && p.hand.some((t) => normTile(t) === normTile(m.calledTile))) {
      opts.add(normTile(m.calledTile)); // 加槓
    }
  }
  return [...opts];
}

function discard(room, playerIdx, { tile, riichi = false, fromDrawn }) {
  if (room.status !== 'PLAYING') throw new GameError(409, '対局中ではありません');
  if (room.phase !== 'discard' || room.turn !== playerIdx) throw new GameError(409, 'あなたの手番ではありません');
  const p = room.players[playerIdx];
  if (!p.hand.includes(tile)) throw new GameError(400, 'その牌は手牌にありません');
  if (p.riichi && tile !== room.drawnTile) throw new GameError(400, 'リーチ後はツモ切り固定です');
  if ((room.kuikae || []).includes(normTile(tile))) throw new GameError(400, '食い替えはできません');
  if (riichi) {
    if (p.riichi) throw new GameError(400, '既にリーチしています');
    if (!isMenzen(p)) throw new GameError(400, '鳴いているとリーチできません');
    if (p.score < 1000) throw new GameError(400, 'リーチ棒が足りません');
    if (!riichiDiscardOptions(p.hand, p.melds).includes(tile)) throw new GameError(400, 'その打牌では聴牌になりません');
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
  const tsumogiri = room.drawnTile !== null && (fromDrawn === true ? tile === room.drawnTile
    : fromDrawn === false ? false
    : tile === room.drawnTile);
  p.discards.push({ tile, riichi: !!riichi, tsumogiri });
  room.lastDiscard = { player: playerIdx, tile, tsumogiri };
  room.drawnTile = null;
  room.kuikae = [];
  record(room, { player: playerIdx, action: riichi ? 'riichi' : 'discard', tile, tsumogiri });

  const opponent = 1 - playerIdx;
  const ron = canRon(room, opponent, tile);
  // 山が尽きた捨て牌はロン判断のみ（鳴いてもツモれないため）
  const calls = remainingWall(room) > 0
    ? callOptions(room, opponent, tile)
    : { pon: null, chi: [], minkan: null };
  if (ron || hasCallOptions(calls)) {
    // ロン > ポン/カン > チーの優先表示はフロント側。判断中は手番が進まない
    room.phase = 'call';
    room.pendingCall = {
      player: opponent, tile, from: playerIdx,
      canRon: !!ron, pon: calls.pon, chi: calls.chi, minkan: calls.minkan,
    };
  } else if (remainingWall(room) <= 0) {
    finishRyuukyoku(room);
  } else {
    advanceAfterDiscard(room, playerIdx);
  }
  return room;
}

/** 鳴き（ポン・チー・明槓）。tiles は手牌から使う牌（チーは必須、ポンは赤の選択用に任意） */
function callMeld(room, playerIdx, { type, tiles }) {
  if (room.status !== 'PLAYING' || room.phase !== 'call' || !room.pendingCall
      || room.pendingCall.player !== playerIdx) {
    throw new GameError(409, '鳴ける状態ではありません');
  }
  const pending = room.pendingCall;
  const p = room.players[playerIdx];
  if (p.riichi) throw new GameError(400, 'リーチ後は鳴けません');
  let used = null;
  if (type === 'pon') {
    if (!pending.pon) throw new GameError(400, 'ポンできません');
    used = tiles && pending.pon.some((c) => JSON.stringify(sortHand(c)) === JSON.stringify(sortHand(tiles)))
      ? tiles : pending.pon[0];
  } else if (type === 'chi') {
    const match = pending.chi.find((c) => tiles
      && JSON.stringify(sortHand(c)) === JSON.stringify(sortHand(tiles)));
    if (!match) throw new GameError(400, 'そのチーはできません');
    used = match;
  } else if (type === 'minkan') {
    if (!pending.minkan) throw new GameError(400, 'カンできません');
    used = pending.minkan;
  } else {
    throw new GameError(400, '不明な鳴きです');
  }
  for (const t of used) {
    const i = p.hand.indexOf(t);
    if (i < 0) throw new GameError(400, 'その牌は手牌にありません');
    p.hand.splice(i, 1);
  }
  p.hand = sortHand(p.hand);
  const meld = { type, tiles: sortHand([...used, pending.tile]), calledTile: pending.tile, from: pending.from };
  p.melds.push(meld);
  // 鳴かれた捨て牌は河に残し、鳴かれた印を付ける（フリテン判定のため消さない）
  const river = room.players[pending.from].discards;
  const last = river[river.length - 1];
  if (last && last.tile === pending.tile) last.called = true;
  record(room, { player: playerIdx, action: type, tile: pending.tile, tiles: meld.tiles });
  room.pendingCall = null;
  room.turn = playerIdx;
  room.phase = 'discard';
  room.drawnTile = null;
  // 食い替え禁止: 鳴いた牌と同種、チーの場合は順子の反対側も切れない
  room.kuikae = [normTile(pending.tile)];
  if (type === 'chi') {
    const n = tileNum(pending.tile);
    const usedNums = used.map(tileNum).sort((a, b) => a - b);
    if (usedNums[0] === n + 1 && n + 3 <= 9) room.kuikae.push(`${n + 3}${pending.tile[1]}`);
    if (usedNums[1] === n - 1 && n - 3 >= 1) room.kuikae.push(`${n - 3}${pending.tile[1]}`);
  }
  if (type === 'minkan') {
    room.kuikae = [];
    drawTile(room, playerIdx, 'rinshan'); // 嶺上牌をツモってから打牌
  }
  return room;
}

/** 自分の手番の暗槓・加槓。tile は正規化牌（例 '5p'）でも実牌でも可 */
function declareKan(room, playerIdx, { tile }) {
  if (room.status !== 'PLAYING' || room.phase !== 'discard' || room.turn !== playerIdx) {
    throw new GameError(409, 'あなたの手番ではありません');
  }
  if (!room.drawnTile) throw new GameError(400, '鳴いた直後はカンできません');
  const p = room.players[playerIdx];
  if (p.riichi) throw new GameError(400, 'リーチ後はカンできません');
  const target = normTile(tile);
  if (!kanOptions(room, playerIdx).includes(target)) throw new GameError(400, 'その牌はカンできません');
  const inHand = p.hand.filter((t) => normTile(t) === target);
  const ponMeld = p.melds.find((m) => m.type === 'pon' && normTile(m.calledTile) === target);
  let action;
  if (inHand.length === 4) {
    for (const t of inHand) p.hand.splice(p.hand.indexOf(t), 1);
    p.melds.push({ type: 'ankan', tiles: sortHand(inHand), calledTile: null, from: null });
    action = 'ankan';
  } else if (ponMeld && inHand.length >= 1) {
    const added = inHand.find((t) => t[0] !== '0') || inHand[0];
    p.hand.splice(p.hand.indexOf(added), 1);
    ponMeld.type = 'kakan';
    ponMeld.tiles = [...ponMeld.tiles, added];
    action = 'kakan';
  } else {
    throw new GameError(400, 'その牌はカンできません');
  }
  p.hand = sortHand(p.hand);
  room.kuikae = [];
  record(room, { player: playerIdx, action, tile: target });
  drawTile(room, playerIdx, 'rinshan'); // 嶺上牌
  return room;
}

function finishWin(room, winnerIdx, winType, winTile, evaluation) {
  const loserIdx = 1 - winnerIdx;
  const stickPoints = room.riichiSticks * 1000;
  room.players[winnerIdx].score += evaluation.defen + stickPoints;
  room.players[loserIdx].score -= evaluation.defen;
  room.status = 'FINISHED';
  room.phase = null;
  room.pendingCall = null;
  room.matchWins[winnerIdx] += 1;
  const winnerHand = winType === 'ron'
    ? sortHand([...room.players[winnerIdx].hand, winTile])
    : sortHand(room.players[winnerIdx].hand);
  room.result = {
    type: winType,
    winner: winnerIdx,
    loser: loserIdx,
    winTile,
    hand: winnerHand,
    melds: room.players.map((p) => p.melds),
    hupai: evaluation.hupai,
    fu: evaluation.fu,
    fanshu: evaluation.fanshu,
    defen: evaluation.defen,
    riichiSticks: room.riichiSticks,
    uraIndicator: room.players[winnerIdx].riichi ? room.uraIndicator : null,
    scores: room.players.map((p) => p.score),
    gameId: room.gameId,
    round: room.round,
    matchWins: [...room.matchWins],
    matchDraws: room.matchDraws,
  };
  record(room, { player: winnerIdx, action: winType, tile: winTile, defen: evaluation.defen });
}

function declareWin(room, playerIdx) {
  if (room.status !== 'PLAYING') throw new GameError(409, '対局中ではありません');
  const p = room.players[playerIdx];
  if (room.phase === 'discard' && room.turn === playerIdx && room.drawnTile) {
    const ev = evaluateWin({
      hand: p.hand, melds: p.melds, winTile: room.drawnTile, tsumo: true, riichi: p.riichi,
      isDealer: playerIdx === room.dealer,
      doraIndicator: room.doraIndicator, uraIndicator: room.uraIndicator,
    });
    if (!ev) throw new GameError(400, '和了できません（役なし、または未完成）');
    finishWin(room, playerIdx, 'tsumo', room.drawnTile, ev);
  } else if (room.phase === 'call' && room.pendingCall && room.pendingCall.player === playerIdx
      && room.pendingCall.canRon) {
    const ev = canRon(room, playerIdx, room.pendingCall.tile);
    if (!ev) throw new GameError(400, 'ロンできません');
    finishWin(room, playerIdx, 'ron', room.pendingCall.tile, ev);
  } else {
    throw new GameError(409, '和了宣言できる状態ではありません');
  }
  return room;
}

/** ロン・鳴きの見送り。通常のツモに進む */
function passCall(room, playerIdx) {
  if (room.status !== 'PLAYING' || room.phase !== 'call' || !room.pendingCall
      || room.pendingCall.player !== playerIdx) {
    throw new GameError(409, 'パスできる状態ではありません');
  }
  const from = room.pendingCall.from;
  room.pendingCall = null;
  record(room, { player: playerIdx, action: 'pass' });
  if (remainingWall(room) <= 0) finishRyuukyoku(room);
  else advanceAfterDiscard(room, from);
  return room;
}

/**
 * 連戦（Issue #4）。局終了後に双方がOKしたら、同じルームで次の局を開始する。
 * 親は交代、点棒と通算勝敗は引き継ぐ、ゲームIDは新規発行。
 */
function rematchRoom(room, playerIdx, newGameId) {
  if (room.status !== 'FINISHED') throw new GameError(409, '局が終了していません');
  if (!room.players[playerIdx].rematch) {
    room.players[playerIdx].rematch = true;
    record(room, { player: playerIdx, action: 'rematch_agree' });
  }
  if (!room.players.every((p) => p.rematch)) return room; // 片方だけでは開始しない
  const carrySticks = room.result && room.result.type === 'ryuukyoku' ? room.riichiSticks : 0;
  room.round += 1;
  room.history = [];
  room.statsRecorded = false;
  room.riichiSticks = carrySticks;
  setupRound(room, newGameId || generateGameId(), 1 - room.dealer);
  room.status = 'PLAYING';
  record(room, { player: null, action: 'rematch_start' });
  drawTile(room, room.dealer);
  return room;
}

// ---------- 自分視点ビュー（秘匿） ----------
function playerView(room, playerIdx) {
  const me = room.players[playerIdx];
  const opp = room.players[1 - playerIdx];
  const finished = room.status === 'FINISHED';
  const myTurn = room.status === 'PLAYING' && room.phase === 'discard' && room.turn === playerIdx;
  const myCall = room.status === 'PLAYING' && room.phase === 'call'
    && room.pendingCall && room.pendingCall.player === playerIdx;
  let canTsumo = false;
  let riichiOptions = [];
  let myKanOptions = [];
  if (myTurn) {
    if (room.drawnTile) {
      canTsumo = !!evaluateWin({
        hand: me.hand, melds: me.melds, winTile: room.drawnTile, tsumo: true, riichi: me.riichi,
        isDealer: playerIdx === room.dealer,
        doraIndicator: room.doraIndicator, uraIndicator: room.uraIndicator,
      });
      myKanOptions = kanOptions(room, playerIdx);
    }
    if (!me.riichi && isMenzen(me) && me.score >= 1000) {
      riichiOptions = riichiDiscardOptions(me.hand, me.melds);
    }
  }
  return {
    roomId: room.roomId,
    status: room.status,
    phase: room.phase,
    you: playerIdx,
    dealer: room.dealer,
    turn: room.turn,
    round: room.round,
    match: {
      round: room.round,
      myWins: room.matchWins[playerIdx],
      opponentWins: room.matchWins[1 - playerIdx],
      draws: room.matchDraws,
    },
    doraIndicator: room.doraIndicator,
    remainingWall: Math.max(0, remainingWall(room)),
    riichiSticks: room.riichiSticks,
    me: {
      name: me.name, hand: sortHand(me.hand), discards: me.discards, melds: me.melds,
      // ツモ牌を除いた理牌済み手牌（フロントはツモ牌を右端に分離表示する）
      sortedHand: myTurn && room.drawnTile
        ? sortHand(me.hand.filter((_, i) => i !== me.hand.lastIndexOf(room.drawnTile)))
        : sortHand(me.hand),
      riichi: me.riichi, score: me.score, joined: me.joined, agreed: !!me.agreed,
      rematch: !!me.rematch,
      drawnTile: myTurn ? room.drawnTile : null,
    },
    opponent: {
      name: opp.name, handCount: opp.hand.length, discards: opp.discards, melds: opp.melds,
      riichi: opp.riichi, score: opp.score, joined: opp.joined, agreed: !!opp.agreed,
      rematch: !!opp.rematch,
    },
    // WAITING中の待ち理由: opponent_join | your_agreement | opponent_agreement
    waitingFor: room.status !== 'WAITING' ? null
      : !opp.joined ? 'opponent_join'
      : !me.agreed ? 'your_agreement'
      : 'opponent_agreement',
    lastDiscard: room.lastDiscard,
    canTsumo,
    canRon: !!(myCall && room.pendingCall.canRon),
    // 鳴き判断の選択肢（自分の判断中のみ。ロン > ポン/カン > チーで表示する）
    callOptions: myCall ? {
      tile: room.pendingCall.tile,
      canRon: room.pendingCall.canRon,
      pon: room.pendingCall.pon,
      chi: room.pendingCall.chi,
      minkan: room.pendingCall.minkan,
    } : null,
    kanOptions: myKanOptions,
    kuikae: myTurn ? (room.kuikae || []) : [],
    riichiOptions,
    // ゲームIDは終了後にのみ開示（牌山再現防止）
    gameId: finished ? room.gameId : null,
    result: finished ? room.result : null,
    history: finished ? room.history
      : room.history.filter((h) => h.action !== 'draw' && h.action !== 'rinshan'),
    version: room.version,
  };
}

module.exports = {
  buildTiles, shuffledWall, generateGameId, hashSeed, mulberry32,
  sortHand, normTile, shanten, waitingTiles, evaluateWin, riichiDiscardOptions, isMenzen,
  createRoom, joinRoom, agreeRoom, discard, declareWin, passCall, passRon: passCall,
  callMeld, declareKan, callOptions, kanOptions, rematchRoom, canRon,
  playerView, remainingWall, GameError,
};
