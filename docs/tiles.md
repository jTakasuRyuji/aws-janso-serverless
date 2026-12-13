# 麻雀牌イメージ

雀荘サーバレスでプレイ中に表示される牌そのものの見本です。
生成画像ではなく、`frontend/index.html` の牌SVG描画コードで描いたSVGを
そのままファイル化しています（ファミコン麻雀風の縦長ピクセル調牌。
雰囲気を参考にした新規デザインで、画像素材は使っていません）。

牌の描画を変更したら、リポジトリのルートで次を実行すると
このページのSVGアセットが再生成されます。

```sh
node scripts/generate-tile-svgs.js
```

## 牌構成（108枚）

| 種類 | 牌 | 枚数 |
|---|---|---|
| 萬子 | 1萬・9萬（各4枚） | 8枚 |
| 筒子 | 1筒〜9筒（各4枚。5筒は通常3枚＋赤5筒1枚） | 36枚 |
| 索子 | 1索〜9索（各4枚。5索は通常3枚＋赤5索1枚） | 36枚 |
| 字牌 | 東・南・西・北・白・發・中（各4枚） | 28枚 |
| 合計 | 27種（赤ドラを分けると29ファイル） | **108枚** |

## 見本

### 萬子

| 1萬 | 9萬 |
|---|---|
| <img src="assets/tiles/man1.svg" alt="1萬" width="60"> | <img src="assets/tiles/man9.svg" alt="9萬" width="60"> |

### 筒子

| 1筒 | 2筒 | 3筒 | 4筒 | 5筒 | 赤5筒 | 6筒 | 7筒 | 8筒 | 9筒 |
|---|---|---|---|---|---|---|---|---|---|
| <img src="assets/tiles/pin1.svg" alt="1筒" width="60"> | <img src="assets/tiles/pin2.svg" alt="2筒" width="60"> | <img src="assets/tiles/pin3.svg" alt="3筒" width="60"> | <img src="assets/tiles/pin4.svg" alt="4筒" width="60"> | <img src="assets/tiles/pin5.svg" alt="5筒" width="60"> | <img src="assets/tiles/pin5red.svg" alt="赤5筒" width="60"> | <img src="assets/tiles/pin6.svg" alt="6筒" width="60"> | <img src="assets/tiles/pin7.svg" alt="7筒" width="60"> | <img src="assets/tiles/pin8.svg" alt="8筒" width="60"> | <img src="assets/tiles/pin9.svg" alt="9筒" width="60"> |

### 索子

| 1索 | 2索 | 3索 | 4索 | 5索 | 赤5索 | 6索 | 7索 | 8索 | 9索 |
|---|---|---|---|---|---|---|---|---|---|
| <img src="assets/tiles/sou1.svg" alt="1索" width="60"> | <img src="assets/tiles/sou2.svg" alt="2索" width="60"> | <img src="assets/tiles/sou3.svg" alt="3索" width="60"> | <img src="assets/tiles/sou4.svg" alt="4索" width="60"> | <img src="assets/tiles/sou5.svg" alt="5索" width="60"> | <img src="assets/tiles/sou5red.svg" alt="赤5索" width="60"> | <img src="assets/tiles/sou6.svg" alt="6索" width="60"> | <img src="assets/tiles/sou7.svg" alt="7索" width="60"> | <img src="assets/tiles/sou8.svg" alt="8索" width="60"> | <img src="assets/tiles/sou9.svg" alt="9索" width="60"> |

一索は鳥を抽象化した意匠です。赤5筒・赤5索は赤い模様と薄赤の地で区別します。

### 字牌

| 東 | 南 | 西 | 北 | 白 | 發 | 中 |
|---|---|---|---|---|---|---|
| <img src="assets/tiles/ton.svg" alt="東" width="60"> | <img src="assets/tiles/nan.svg" alt="南" width="60"> | <img src="assets/tiles/sha.svg" alt="西" width="60"> | <img src="assets/tiles/pei.svg" alt="北" width="60"> | <img src="assets/tiles/haku.svg" alt="白" width="60"> | <img src="assets/tiles/hatsu.svg" alt="發" width="60"> | <img src="assets/tiles/chun.svg" alt="中" width="60"> |

白は青枠、發は緑、中は赤で描きます。

## 表示ルール

- **ツモ牌は右端**: ツモ牌は理牌済みの手牌と分離して必ず右端に置き、
  「ツモ」印を付け、少し浮いた表示にします（スマホ縦向きの手牌2段表示では下段右端）。
- **ツモ切りは薄く表示**: 捨て牌のうちツモ切りだった牌は薄く
  （半透明＋グレースケール）表示し、手出しと区別できます。
- **鳴かれた牌は横向き**: ポン・チー・カンで鳴かれた捨て牌は河に
  横向き・薄表示で残ります。
- **副露は明示**: ポン・チー・明槓・暗槓・加槓の副露は、
  自分・相手とも種類ラベル付きで画面に表示します。
- **リーチ宣言牌は赤い線と赤枠**: リーチ宣言で切った牌には赤い線と赤枠を付けます。
- **相手の河は逆向き**: 相手の捨て牌は180度回転して並べ、自分の河と区別します。相手の手牌は裏面の牌で枚数だけ表示します。
- 牌は縦長（60×84）で、スマホ縦向き2段表示でも判別できる大きさです。
