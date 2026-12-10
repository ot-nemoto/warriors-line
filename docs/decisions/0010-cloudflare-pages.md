# develop と master を Cloudflare Pages に公開する

- 状態: 採用
- 関連: #110

## 背景

試作をブラウザで触れるように、develop と master を公開したい（ユーザーの依頼）。公開の仕組みは、warriors-road（`.github/workflows/pages.yml`）にならう。

このアプリは `npm run build` で `dist/` に静的なファイルを書き出すだけで、サーバーもゲームの状態もない。

## 判断

- **GitHub Actions でビルドし、`wrangler pages deploy` で Cloudflare Pages に公開する**（Cloudflare 側の Git 連携は使わない。warriors-road と同じ）。
  - master は本番、develop は `develop.<プロジェクト>.pages.dev`、同じリポジトリから master 宛ての PR は `pr-<番号>.<プロジェクト>.pages.dev` に公開する。
  - develop 宛ての PR は、型チェック・テスト・ビルドだけ行い、公開しない（develop にマージすれば公開されるため）。
- **ビルドと公開のジョブを分ける。** 公開のジョブは PR のコードをチェックアウトせず、ビルド済みのファイルだけを受け取る。Cloudflare のトークンを PR のコードに渡さないため。
- **古いビルドを公開しない。** 公開する前に、ブランチ（PR は head）の先端がビルドしたコミットのままかを確かめ、進んでいたら公開を省く。PR を merge commit で比べないのは、master が進むたびに作り直され、PR に変更がなくても公開が省かれることがあるため（warriors-road とはここが違う。#111 のレビュー）。同じ公開先の公開は順番に行い、途中で取り消さない（取り消すのは ci ジョブだけ）。
- **Cloudflare Pages のプロジェクトの本番ブランチが master でなければ止める。** 設定の間違いで develop が本番に出るのを防ぐ。
- **Variable `CLOUDFLARE_PAGES_PROJECT` がない、または Secret `CLOUDFLARE_API_TOKEN` を受け取れない（Dependabot の PR など）ときは、公開を飛ばす。** 設定する前やフォークでも、型チェック・テスト・ビルドは失敗させずに走らせる。
- wrangler の版は warriors-road と同じ 4.168.0 に固定する。

## warriors-road から持ってこなかったもの

ゲームの状態（毎日進む冒険）を扱うための仕組みは、このアプリにはないので持ってこない。

- R2 に置いた状態の読み込みと、状態が新しくなったかの確かめ
- GitHub Pages への公開と、移転先への案内
- 表示する版の決め方（tools/version.py）と、リリースのタグ付け（release-tag.yml）
- 毎日の実行（scheduler）と、そのあとの公開の引き継ぎ（handoff）

版の表示やタグ付けが要るようになったら、そのときに Issue を立てて考える（タグ付けは #112 で入れた。`0011-release-tags.md`）。
