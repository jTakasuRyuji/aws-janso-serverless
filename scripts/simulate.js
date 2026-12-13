'use strict';
/**
 * シミュレーション: シャンテン最小打牌＋鳴き（ポン/チー/カンを確率で実行）で
 * N局回し、和了率・流局率・鳴き発生率を測る。
 * 使い方: node scripts/simulate.js [局数]
 */
const game = require('../backend/game');

const N = Number(process.argv[2] || 1000);
let tsumo = 0, ron = 0, ryuukyoku = 0, riichiGames = 0, totalTurns = 0;
let callGames = 0, totalCalls = 0, kanGames = 0;

for (let i = 0; i < N; i++) {
  const room = game.createRoom({
    roomId: `sim-${i}`, gameId: `SIM${String(i).padStart(5, '0')}`,
    tokens: ['a', 'b'], now: 1700000000, ttlDays: 365,
  });
  game.joinRoom(room, { name: 'B' });
  game.agreeRoom(room, 0); game.agreeRoom(room, 1);
  const rand = game.mulberry32(game.hashSeed(`sim-rand-${i}`));
  let guard = 0;
  while (room.status === 'PLAYING' && guard++ < 1000) {
    if (room.phase === 'call') {
      const idx = room.pendingCall.player;
      const view = game.playerView(room, idx);
      const co = view.callOptions;
      if (co.canRon) { game.declareWin(room, idx); break; }
      // 鳴き方針: カン・ポンは半々、チーは3割で実行
      if (co.minkan && rand() < 0.5) game.callMeld(room, idx, { type: 'minkan' });
      else if (co.pon && rand() < 0.5) game.callMeld(room, idx, { type: 'pon', tiles: co.pon[0] });
      else if (co.chi.length && rand() < 0.3) {
        game.callMeld(room, idx, { type: 'chi', tiles: co.chi[Math.floor(rand() * co.chi.length)] });
      } else game.passCall(room, idx);
      continue;
    }
    const idx = room.turn;
    const view = game.playerView(room, idx);
    if (view.canTsumo) { game.declareWin(room, idx); break; }
    const p = room.players[idx];
    // 暗槓・加槓は半々で実行（リーチ中は不可、view側で除外済み）
    if (view.kanOptions.length && rand() < 0.5) {
      game.declareKan(room, idx, { tile: view.kanOptions[0] });
      continue;
    }
    let tile, riichi = false;
    if (p.riichi) {
      tile = room.drawnTile;
    } else if (view.riichiOptions.length > 0) {
      tile = view.riichiOptions[Math.floor(rand() * view.riichiOptions.length)];
      riichi = true;
    } else {
      // シャンテン数が最小になる打牌をランダムに選ぶ（食い替え禁止牌は除く）
      let best = Infinity; let candidates = [];
      for (const t of new Set(p.hand)) {
        if ((room.kuikae || []).includes(game.normTile(t))) continue;
        const rest = [...p.hand]; rest.splice(rest.indexOf(t), 1);
        const s = game.shanten(rest, p.melds);
        if (s < best) { best = s; candidates = [t]; }
        else if (s === best) candidates.push(t);
      }
      tile = candidates[Math.floor(rand() * candidates.length)];
    }
    game.discard(room, idx, { tile, riichi });
  }
  if (room.status !== 'FINISHED') throw new Error(`局が終了しませんでした (sim-${i})`);
  totalTurns += room.history.filter((h) => h.action === 'discard' || h.action === 'riichi').length;
  const calls = room.history.filter((h) => ['pon', 'chi', 'minkan'].includes(h.action)).length;
  totalCalls += calls;
  if (calls > 0) callGames++;
  if (room.history.some((h) => ['minkan', 'ankan', 'kakan'].includes(h.action))) kanGames++;
  if (room.players.some((p) => p.riichi)) riichiGames++;
  if (room.result.type === 'tsumo') tsumo++;
  else if (room.result.type === 'ron') ron++;
  else ryuukyoku++;
}

const pct = (n) => `${(n / N * 100).toFixed(1)}%`;
console.log(`局数: ${N}`);
console.log(`ツモ和了: ${tsumo} (${pct(tsumo)})`);
console.log(`ロン和了: ${ron} (${pct(ron)})`);
console.log(`和了率合計: ${pct(tsumo + ron)}`);
console.log(`流局: ${ryuukyoku} (${pct(ryuukyoku)})`);
console.log(`リーチ発生局: ${riichiGames} (${pct(riichiGames)})`);
console.log(`鳴き発生局: ${callGames} (${pct(callGames)}) / 平均鳴き回数: ${(totalCalls / N).toFixed(2)}`);
console.log(`カン発生局: ${kanGames} (${pct(kanGames)})`);
console.log(`平均打牌数: ${(totalTurns / N).toFixed(1)}`);
