'use strict';
/**
 * 牌SVGアセット生成スクリプト。
 * frontend/index.html の牌描画コード（HONOR〜tileSvg）をそのまま抽出して実行し、
 * プレイ中とまったく同じ描画のSVGを docs/assets/tiles/ に書き出す。
 * 描画を変更したら、このスクリプトを再実行してアセットを更新すること。
 *
 * 使い方: node scripts/generate-tile-svgs.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'frontend', 'index.html'), 'utf8');

const start = html.indexOf('const HONOR');
const end = html.indexOf('function tileHtml');
if (start < 0 || end < 0 || end <= start) {
  throw new Error('frontend/index.html から牌描画コードを抽出できませんでした');
}
const drawingCode = html.slice(start, end);

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(drawingCode + '\nthis.tileSvg = tileSvg; this.tileLabel = tileLabel;', sandbox);
if (typeof sandbox.tileSvg !== 'function') {
  throw new Error('tileSvg を取得できませんでした');
}

// 牌コード -> ファイル名（108枚構成の全種類。赤ドラは別ファイル）
const TILES = [
  ['1m', 'man1'], ['9m', 'man9'],
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`${n}p`, `pin${n}`]),
  ['0p', 'pin5red'],
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`${n}s`, `sou${n}`]),
  ['0s', 'sou5red'],
  ['1z', 'ton'], ['2z', 'nan'], ['3z', 'sha'], ['4z', 'pei'],
  ['5z', 'haku'], ['6z', 'hatsu'], ['7z', 'chun'],
];

const outDir = path.join(root, 'docs', 'assets', 'tiles');
fs.mkdirSync(outDir, { recursive: true });

for (const [code, name] of TILES) {
  const inline = sandbox.tileSvg(code);
  // 単体ファイルとして開けるよう xmlns と表示サイズだけを足す（描画内容はプレイ中と同一）。
  // style属性内のフォント名の引用符は、HTMLでは許容されてもXMLとしては不正なため
  // 単一引用符に置き換える（描画結果は同じ）。
  const standalone = inline
    .replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="84" ')
    .replaceAll('style="font-family:"Hiragino Mincho ProN","Yu Mincho",serif;font-weight:900;"',
      `style="font-family:'Hiragino Mincho ProN','Yu Mincho',serif;font-weight:900;"`);
  if (standalone === inline || !standalone.startsWith('<svg xmlns=')) {
    throw new Error(`${code} のSVG変換に失敗しました`);
  }
  const file = path.join(outDir, `${name}.svg`);
  fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n${standalone}\n`);
  console.log(`${name}.svg (${sandbox.tileLabel(code)})`);
}
console.log(`generated ${TILES.length} tile SVGs in docs/assets/tiles/`);
