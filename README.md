# 二人打ち麻雀（一局戦）

URLをLINEで共有して二人で遊ぶ、サーバレス二人打ち麻雀アプリ。
aws-quickpollと同じ構成（CloudFront + S3 + API Gateway HTTP API + Lambda + DynamoDB）で、
LambdaはNode.js 22、ルール判定は `@kobalab/majiang-core` を使用する。

設計書: `~/workspace/your_files/mahjong-2p-basic-design.md`（第15節「実装確定仕様」が正）

## ルール（MVP）

- 純粋な二人打ち、一局戦（東1局のみ）。親はルーム作成者。
- 牌構成108枚: 萬子は1・9のみ（2〜8を抜く）、筒子・索子・字牌は全部、赤5筒・赤5索各1枚。
- 配牌13枚、鳴きなし（ポン・チー・カンなし）。リーチ・ツモ・ロンあり。
- リーチ後はツモ切り固定。流局時は聴牌判定のみ表示し、点棒移動なし。
- 点数は25,000点持ち、majiang-coreの標準計算。ツモ和了は相手が全額負担。
- ゲームID（英数字8文字）をシードに牌山を決定的に生成。同じIDで同じ牌山を再現できる。
  対局中はゲームIDを伏せ、結果画面で開示する。
- 牌譜は全行動を記録し、結果画面で再生・テキスト書き出しができる。
- プレイヤーID（localStorage保存）で戦績（対局数・勝敗・勝率）を追える。
  未登録者はゲストとして即プレイ可能（戦績は保存しない）。
- ルーム・牌譜・戦績のTTLは1年（365日）。
- 画面向き: 横向き/PCは手牌を横一列、スマホ縦向きは手牌を7列×2段に折り返して大きく表示する（ツモ牌は枠付き）。

## 構成

```
[スマホ/PCブラウザ] --HTTPS--> [CloudFront] --> [S3: frontend/index.html]
        |
        +--HTTPS--> [API Gateway HTTP API] --> [Lambda Node.js 22 arm64]
                                                    |
                                              [DynamoDB: MahjongRooms / MahjongPlayers]
```

| パス | 内容 |
|---|---|
| `template.yaml` | SAMテンプレート（QuickPoll基盤を書き換え） |
| `backend/game.js` | 対局ロジック層（牌山生成・状態遷移・秘匿ビュー。永続化から分離） |
| `backend/app.js` | Lambdaハンドラ（ストア注入可能、テストではインメモリ） |
| `frontend/index.html` | 単一ページUI（作成・対局・結果・牌譜再生、ポーリング2秒） |
| `tests/game.test.js` | node:test 単体テスト |
| `scripts/simulate.js` | 和了率・流局率シミュレーション |
| `scripts/deploy.sh` | デプロイスクリプト（本人が実行する） |

API:

| メソッド | パス | 説明 |
|---|---|---|
| POST | `/rooms` | ルーム作成（両プレイヤーのトークン返却。gameId指定で再戦可） |
| GET | `/rooms/{roomId}?p={token}` | 自分視点の状態（相手手牌は枚数のみ） |
| POST | `/rooms/{roomId}/join` | プレイヤー2の参加確定 |
| POST | `/rooms/{roomId}/discard` | 打牌（`riichi: true` でリーチ宣言） |
| POST | `/rooms/{roomId}/win` | 和了宣言（ツモ／ロン自動判定） |
| POST | `/rooms/{roomId}/pass` | ロン見送り |
| POST | `/players` | プレイヤーID発行 |
| GET | `/players/{playerId}` | 戦績取得 |

## ローカルテスト

```sh
cd backend && npm install && cd ..
npm test              # node:test 7件
npm run simulate      # 1000局シミュレーション（引数で局数変更可）
```

## シミュレーション結果（2026-12-13、1000局）

打牌方針: シャンテン最小の打牌をランダム選択、リーチ可能なら宣言、和了可能なら和了。

| 指標 | 結果 |
|---|---|
| ツモ和了 | 517局（51.7%） |
| ロン和了 | 439局（43.9%） |
| 和了率合計 | **95.6%** |
| 流局 | 44局（4.4%） |
| リーチ発生局 | 999局（99.9%） |
| 平均打牌数 | 39.1手 |

「上がりやすい」という方針は十分に満たしている。むしろ和了率95.6%は高く、
山が長い（最大80ツモ）ためほぼ必ず誰かが上がる。1ゲーム3分の想定に対して
平均39手はやや長め。短くしたい場合は、王牌を増やしてツモ回数を減らす、
または牌構成をさらに絞る調整が候補（要テストプレイでの体感確認）。

## デプロイ手順（本人が実行）

前提: AWS CLI / SAM CLI 認証済み。同じスタックへの更新デプロイではURLは変わらない。

```sh
cd ~/workspace/mahjong-2p
bash scripts/deploy.sh mahjong-2p
# 任意: ALERT_EMAIL=you@example.com TTL_DAYS=365 bash scripts/deploy.sh mahjong-2p
```

スクリプトは `sam build` → `sam deploy` → Outputsから `frontend/config.js` 生成 →
S3へアップロード → CloudFrontキャッシュ無効化、まで行う。

## テストプレイ手順（スマホ＋PC）

1. PCブラウザでCloudFront URLを開き、名前を入れて「対局を作る」。
2. 相手用URLをコピーし、スマホ（LINE経由でも可）で開く。自動で参加し対局開始。
3. 交互に打牌し、リーチ・ツモ・ロン・パスが動作するか確認する。
4. 結果画面で役・点数・ゲームID開示・牌譜再生・勝率反映を確認する。
5. 「同じゲームIDで再戦」で同じ配牌になることを確認する。
6. PC同士の場合は通常ウィンドウ＋シークレットウィンドウで自分対自分も可能。

確認項目は設計書15節のテストプレイ計画8点を参照。

## 未実装・注意点

- メール連携（マジックリンクログイン、SES）は第二段階。現状はlocalStorageの
  プレイヤーIDのみで、端末を変えると戦績は引き継がれない。
- 鳴き・連荘・本場・供託・観戦・CPU対戦・WebSocket同期はMVP外。
- フリテンは捨て牌フリテンの簡易判定のみ（同巡フリテン・リーチ後フリテンは未対応）。
- 一発・海底・河底・嶺上・槍槓・天和などの特殊役は未対応（majiang-coreの
  パラメータで将来追加可能）。
- 牌表示はテキスト（1萬、赤5筒など）。画像素材は未導入。
- ゲームIDを知っている人は牌山を再現できるため、対局中のID共有は避ける運用。
