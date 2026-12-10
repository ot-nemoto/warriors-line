/**
 * リリースの版を決める（#112。warriors-road の tools/version.py を TypeScript にしたもの）。
 *
 * 版はタグ（vX.Y.Z）だけで持つ（VERSION ファイルは使わない）。次の版は、前のリリース
 * （いちばん大きい版のタグ）のあとに取り込んだ PR のラベルで決める。
 *
 * - enhancement の PR が 1 つでもあればマイナーを上げ、なければリビジョンを上げる。タグがなければ v0.1.0
 * - リリース PR（master 宛て）の本文に「バージョン: vX.Y.Z」の 1 行があれば、その版にする。
 *   確かめるのは形式と、前のリリースより大きいことだけ（ラベルとの整合性は見ない）
 *
 * 使い方（結果の版を「v0.1.5」の形で出力する）:
 * - npx tsx scripts/version.ts --release [--pr N] [--rev REV]
 *   リリースの版。取り込んだ PR も版の指定もなければ止める。
 *   すでにタグの付いたコミット（REV）なら、その版を出す
 * - npx tsx scripts/version.ts [--pr N] [--rev REV]
 *   本番・master 宛ての PR のプレビューに表示する版（#116）。本番は、取り込んだ PR も版の指定もなければ前のリリースの版。
 *   --pr（プレビュー）は --release と同じく、決められなければ止める（マージしてもタグを作れない PR に、版を出さない）
 * - npx tsx scripts/version.ts --dev [--rev REV]
 *   develop に表示する版（#116）。次に出す予定の版に -dev を付ける（v0.1.5-dev）。本番と見分けられるように、いつも付ける
 *
 * --pr はリリース PR の番号（master 宛ての PR の release-check で使う）。省くと、REV までのコミットのうち
 * master 宛ての PR のマージコミットを、リリース PR とする。PR の情報は gh api で取る（GH_TOKEN が要る）。
 *
 * 取り込んだ PR は、閉じた PR の一覧（API）の merge_commit_sha と、範囲のコミットを突き合わせて探す。
 * マージの方法（マージコミット・Squash・Rebase）によらず見つけられ、API の呼び出しも一覧のページ数で済む
 * （warriors-road はコミットの件名から探すが、Rebase でマージした PR を見落とすため変えた。#113 のレビュー）。
 * 前のリリースは、REV の祖先にあるタグのうち、いちばん大きい版（手で別のブランチに付けたタグを拾わない）。
 * ただし --dev は、すべてのタグから選ぶ。リリースのタグは master のマージコミットに付くので、develop の祖先にはならないため。
 */

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export type Version = readonly [number, number, number];

export interface PullRequest {
  number: number;
  base: string;
  labels: string[];
  body: string | null;
  merge_commit_sha: string | null;
}

export class VersionError extends Error {}

const TAG = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
// 「バージョン:」の行。箇条書き（- ）や太字（**）が付いていても読む
const SPEC = /^[ \t]*(?:[-*+][ \t]+)?(?:\*\*|__)?バージョン[ \t]*(?:\*\*|__)?[ \t]*[:：][ \t]*(?:\*\*|__)?/;
export const RELEASE_BASE = 'master';

export function parse(tag: string): Version | undefined {
  const m = TAG.exec(tag.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

export function show(v: Version): string {
  return `v${v[0]}.${v[1]}.${v[2]}`;
}

export function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function latest(tags: string[]): Version | undefined {
  let best: Version | undefined;
  for (const tag of tags) {
    const v = parse(tag);
    if (v && (!best || compare(v, best) > 0)) best = v;
  }
  return best;
}

export function bump(last: Version | undefined, labels: string[][]): Version {
  if (!last) return [0, 1, 0];
  const [major, minor, patch] = last;
  if (labels.some((names) => names.includes('enhancement'))) return [major, minor + 1, 0];
  return [major, minor, patch + 1];
}

/**
 * リリース PR の本文の「バージョン: vX.Y.Z」。書いていなければ undefined。
 * 行の頭が「バージョン:」なら、その後ろを版として読む（形式が違えば decide で止まる。書き方の違いで黙って無視しない）。
 */
export function specified(body: string | null | undefined): string | undefined {
  const found: string[] = [];
  // Web で書いた本文は改行が CRLF になる
  for (const line of (body ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const m = SPEC.exec(line);
    if (m) found.push(line.slice(m[0].length).trim().replace(/^[*_`]+|[*_`]+$/g, '').trim());
  }
  // 値が空の行（テンプレートの「バージョン: 」など）は、指定なしとして扱う
  const values = found.filter((v) => v !== '');
  if (values.length > 1) throw new VersionError('本文に「バージョン:」の行が 2 つ以上あります。1 つにしてください');
  return values[0];
}

/** リリースの版。labels は前のリリースのあとに取り込んだ PR ごとのラベル。 */
export function decide(last: Version | undefined, labels: string[][], spec: string | undefined): Version {
  if (spec !== undefined) {
    const v = parse(spec);
    if (!v) throw new VersionError(`「バージョン:」の版は v1.2.3 の形で書いてください: ${spec}`);
    if (last && compare(v, last) <= 0) {
      throw new VersionError(`「バージョン:」の版 ${spec} が、前のリリース ${show(last)} より大きくありません`);
    }
    return v;
  }
  if (labels.length === 0) throw new VersionError('前のリリースのあとに取り込んだ PR がありません（公開する変更がありません）');
  return bump(last, labels);
}

/** 範囲のコミット（shas）を merge_commit_sha に持つ PR。閉じた PR の一覧（closed）から選ぶ。 */
export function mergedIn(shas: string[], closed: PullRequest[]): PullRequest[] {
  const inRange = new Set(shas);
  const found: PullRequest[] = [];
  for (const p of closed) {
    if (p.merge_commit_sha && inRange.has(p.merge_commit_sha) && !found.some((f) => f.number === p.number)) found.push(p);
  }
  return found;
}

/**
 * 取り込んだ PR（prs）とリリース PR（release）から版を決める。
 * ラベルを数えるのは、master 宛てでない PR のうちリリース PR 以外のもの。
 */
export function releaseVersion(last: Version | undefined, prs: PullRequest[], release: PullRequest | undefined): Version {
  const labels = prs
    .filter((p) => p.base !== RELEASE_BASE && (!release || p.number !== release.number))
    .map((p) => p.labels);
  return decide(last, labels, specified(release?.body));
}

/**
 * 画面に表示する版。dev は、次に出す予定の版に -dev を付ける（「バージョン:」は見ない）。
 * dev でなく、取り込んだ PR も版の指定もなければ、前のリリースの版（なければ v0.0.0）。
 */
export function displayVersion(
  last: Version | undefined,
  prs: PullRequest[],
  release: PullRequest | undefined,
  dev: boolean,
): string {
  const labels = prs
    .filter((p) => p.base !== RELEASE_BASE && (!release || p.number !== release.number))
    .map((p) => p.labels);
  if (dev) return `${show(bump(last, labels))}-dev`;
  const spec = specified(release?.body);
  if (spec === undefined && labels.length === 0) return show(last ?? [0, 0, 0]);
  return show(decide(last, labels, spec));
}

function run(cmd: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function git(...args: string[]): string {
  const r = run('git', args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} が失敗しました: ${r.stderr.trim()}`);
  return r.stdout;
}

/** PR の情報。その番号の PR がなければ（Issue の番号など）undefined。 */
function fetchPr(number: number): PullRequest | undefined {
  const r = run('gh', [
    'api',
    `repos/{owner}/{repo}/pulls/${number}`,
    '--jq',
    '{number, base: .base.ref, labels: [.labels[].name], body, merge_commit_sha}',
  ]);
  if (r.status !== 0) {
    if (r.stderr.includes('HTTP 404')) return undefined;
    throw new Error(`PR #${number} を取得できませんでした: ${r.stderr.trim()}`);
  }
  return JSON.parse(r.stdout) as PullRequest;
}

/** マージされた PR の一覧（閉じた PR のうち merged_at があるもの）。 */
function fetchMergedPrs(): PullRequest[] {
  const r = run('gh', [
    'api',
    '--paginate',
    'repos/{owner}/{repo}/pulls?state=closed&per_page=100',
    '--jq',
    '.[] | select(.merged_at != null) | {number, base: .base.ref, labels: [.labels[].name], body, merge_commit_sha}',
  ]);
  if (r.status !== 0) throw new Error(`マージされた PR の一覧を取得できませんでした: ${r.stderr.trim()}`);
  return lines(r.stdout).map((l) => JSON.parse(l) as PullRequest);
}

function lines(text: string): string[] {
  return text.split('\n').filter((l) => l.trim() !== '');
}

function main(argv: string[]): number {
  let release = false;
  let dev = false;
  let pr: number | undefined;
  let rev = 'HEAD';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--release') release = true;
    else if (a === '--dev') dev = true;
    else if (a === '--pr') pr = Number(argv[++i]);
    else if (a === '--rev') rev = argv[++i] ?? '';
    else {
      console.error(`知らない引数です: ${a}`);
      return 2;
    }
  }
  if (release && dev) {
    console.error('--release と --dev は一緒に使えません');
    return 2;
  }
  if (pr !== undefined && !(Number.isInteger(pr) && pr > 0)) {
    console.error('--pr には PR の番号を書いてください');
    return 2;
  }
  if (!rev) {
    console.error('--rev にはコミットを書いてください');
    return 2;
  }

  const last = latest(lines(git('tag', '--list', 'v*', ...(dev ? [] : ['--merged', rev]))));
  // すでにリリースした（タグの付いた）コミットは、その版
  const own = dev ? undefined : latest(lines(git('tag', '--list', 'v*', '--points-at', rev)));
  if (own) {
    console.log(show(own));
    return 0;
  }

  const span = last ? `${show(last)}..${rev}` : rev;
  const prs = mergedIn(lines(git('log', '--format=%H', span)), fetchMergedPrs());
  const releasePr = pr !== undefined ? fetchPr(pr) : prs.find((p) => p.base === RELEASE_BASE);
  if (pr !== undefined && !releasePr) {
    console.error(`::error::PR #${pr} が見つかりません`);
    return 1;
  }
  try {
    const strict = release || (pr !== undefined && !dev);
    console.log(strict ? show(releaseVersion(last, prs, releasePr)) : displayVersion(last, prs, releasePr, dev));
  } catch (e) {
    if (e instanceof VersionError) {
      console.error(release ? `::error::${e.message}` : e.message);
      return 1;
    }
    throw e;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
