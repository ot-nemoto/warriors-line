# リリース PR をマージしたら、タグと GitHub のリリースを作る

- 状態: 採用
- 関連: #112、#110（Cloudflare Pages への公開。`0010-cloudflare-pages.md`）

## 背景

本番（master）には、develop から master への PR（リリース PR）で出す（#110）。どの版をいつ出したかを残すため、warriors-road（`.github/workflows/release-tag.yml`・`tools/version.py`）と同じように、リリースごとにタグとリリースを作りたい（ユーザーの依頼）。

## 判断

- **版はタグ（`vX.Y.Z`）だけで持つ。** `package.json` の version や VERSION ファイルは使わない（書き換えのコミットが要らないように）。
- **版の決め方は warriors-road と同じにする。**
  - 前のリリース（いちばん大きい版のタグ）のあとに develop に取り込んだ PR のラベルで決める。`enhancement` があればマイナー、なければリビジョンを上げる。タグがなければ v0.1.0。
  - リリース PR の本文に「バージョン: vX.Y.Z」があれば、その版にする（前のリリースより大きいことだけ確かめる）。
  - 前のリリースは、対象のコミットの祖先にあるタグから選ぶ（別のブランチに手で付けたタグを拾わない）。
- **取り込んだ PR は、マージされた PR の一覧（API）の `merge_commit_sha` と、範囲のコミットを突き合わせて探す。** warriors-road はコミットの件名（`Merge pull request #N` か `(#N)`）から探すが、Rebase でマージした PR は件名に番号が残らず見落とすので変えた（#113 のレビュー）。マージの方法によらず見つけられ、API の呼び出しも一覧のページ数で済む。
- **版を決める道具は TypeScript（`scripts/version.ts`）にする。** warriors-road は Python（`tools/version.py`）だが、このリポジトリは Node だけで動いているので、Python とそのテストを増やさない。決め方の部分は純粋な関数にして、vitest でテストする（`tests/version.test.ts`）。
- **タグを作るのは、master 宛ての PR のマージコミットへの push だけ。** master を直接直したときや、ブランチを作ったとき（#110 で develop の先端から作った master）は作らない。同じタグが別のコミットに付いていたら止める。
- **リリース PR は、マージコミットでマージする。** Squash・Rebase でマージすると、master の歴史に develop で取り込んだ PR が入らず、版を決められない。release-tag は、マージコミット（親が 2 つ）でなければタグを作らずに失敗する（#113 のレビュー）。
- **リリース PR で版を確かめる（`release-check.yml`）。** 決められなければ失敗する。本文の「バージョン:」を書き換えたときも確かめ直す。
  - 本文の編集（edited）で走るのは release-check だけにするため、`deploy.yml` とは別のワークフローにした。そのため、warriors-road と違い、版を決められなくてもプレビューは公開される（プレビューは版を表示しないので困らない）。

## 画面に版を表示する（#116）

- **warriors-road と同じく、ページの一番下に小さく版を出す。** `index.html` の `#app` の外に置き、設定・戦闘・戦闘の仕様のどの画面でも同じ場所に出す。
- **版は公開のワークフロー（`deploy.yml`）がビルドの前に決め、環境変数 `VITE_APP_VERSION` で渡す。** Vite が `index.html` の `%VITE_APP_VERSION%` に埋め込む。渡されなければ `dev`。決まった形（`v1.2.3`・`v1.2.3-dev`・`dev`）でなければビルドを止める（HTML にそのまま入るため）。
- **表示する版の決め方は warriors-road と同じ。**
  - 本番（master）: コミットにタグがあればその版、なければリリース PR から決めた版。決められなければ最新のタグ（公開は止めない）。
  - develop: 次に出す予定の版に `-dev` を付ける（`--dev`。本番と見分けられるように、いつも付ける）。決められなければ `dev`（公開は止めない）。
  - master 宛ての PR のプレビュー: マージしたときの版。決められなければ止める（Release check と同じ）。
- **`--dev` は、前のリリースをすべてのタグから選ぶ。** リリースのタグは master のマージコミットに付くので、develop の祖先にはならない。ほかの使い方は、対象のコミットの祖先にあるタグから選ぶ。

## 持ってこなかったもの

- master へは PR からしか入れない Ruleset（warriors-road の #317）。

どちらも、要るようになったら Issue を立てて考える。
