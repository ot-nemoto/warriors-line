# このリポジトリの開発ルール

## 開発手順

@WORKFLOW.md

## このプロジェクトの注意

- TypeScript（Vite・Vitest）のブラウザゲーム。遊び方・仕様・構成は `README.md`、判断の記録は `docs/decisions/` にある。
- PR を出す前に、CI と同じ `npm run typecheck`・`npm test`・`npm run build` を通す。
- デフォルトブランチは `develop`（ふだんの PR の向き先）。`master` は本番で、`develop` からのリリース PR だけを向ける。どちらもマージすると Cloudflare Pages に公開される。
- PR の Label `enhancement` は、次のリリースの版をマイナーで上げる（ほかの Label はリビジョン。`docs/decisions/0011-release-tags.md`）。
- `.claude/` の `WORKFLOW.md`・`settings.json`・`hooks/`・`skills/`・`RULES_VERSION` は、別のリポジトリ（開発の土台）から配布している。このリポジトリでは書き換えない。合わない点は、Issue に「## 土台に持ち帰る知識」として書き、ユーザーに伝える。
- この `CLAUDE.md` は、このリポジトリのもの。自由に書き換えてよい。
