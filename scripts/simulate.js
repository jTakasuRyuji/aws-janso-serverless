'use strict';
/**
 * シミュレーション: ランダム打牌（リーチ可能なら宣言、和了可能なら和了）で
 * N局回し、和了率・流局率を測る。
 * 使い方: node scripts/simulate.js [局数]
 */
const game = require('../backend/game');

const N = Number(process.argv[2] || 1000);
let tsumo = 0, ron = 0, ryuukyoku = 0, riichiGames = 0, totalTurns = 0;

for (let i = 0; i < N; i++) {
  const room = game.createRoom({
    roomId: `sim-${i}`, gameId: `SIM${String(i).padStart(5, '0')}`,
    tokens: ['a', 'b'], now: 1700000000, ttlDays: 365,
  });
  game.joinRoom(room, { name: 'B' });
  game.agreeRoom(room, 0); game.agreeRoom(room, 1);
  const rand = game.mulberry32(game.hashSeed(`sim-rand-${i}`));
  let guard = 0;
  while (room.status === 'PLAYING' && guard++ < 500) {
    if (room.phase === 'ron') {
      game.declareWin(room, room.pendingRon.player);
      break;
    }
    const idx = room.turn;
    const view = game.playerView(room, idx);
    if (view.canTsumo) { game.declareWin(room, idx); break; }
    const p = room.players[idx];
    let tile, riichi = false;
    if (p.riichi) {
      tile = room.drawnTile;
    } else if (view.riichiOptions.length > 0) {
      tile = view.riichiOptions[Math.floor(rand() * view.riichiOptions.length)];
      riichi = true;
    } else {
      // シャンテン数が最小になる打牌をランダムに選ぶ（完全ランダムより現実的）
      let best = Infinity; let candidates = [];
      for (const t of new Set(p.hand)) {
        const rest = [...p.hand]; rest.splice(rest.indexOf(t), 1);
        const s = game.shanten(rest);
        if (s < best) { best = s; candidates = [t]; }
        else if (s === best) candidates.push(t);
      }
      tile = candidates[Math.floor(rand() * candidates.length)];
    }
    game.discard(room, idx, { tile, riichi });
  }
  totalTurns += room.history.filter((h) => h.action === 'discard' || h.action === 'riichi').length;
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
console.log(`平均打牌数: ${(totalTurns / N).toFixed(1)}`);
