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
 *
 * --pr はリリース PR の番号（master 宛ての PR の release-check で使う）。省くと、REV までのコミットのうち
 * master 宛ての PR のマージコミットを、リリース PR とする。PR の情報は gh api で取る（GH_TOKEN が要る）。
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
// マージコミット（Merge pull request #N from …）と、Squash のコミット（… (#N)）から PR の番号を取る。
// 件名だけでは Issue の番号や PR の中のコミットも拾うので、PR のマージコミットがそのコミットかを API で確かめる
const PR_SUBJECT = /^Merge pull request #([0-9]+) |\(#([0-9]+)\)$/;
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
  if (found.length > 1) throw new VersionError('本文に「バージョン:」の行が 2 つ以上あります。1 つにしてください');
  return found[0];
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

/** 「<sha> <件名>」の行から、PR のマージコミットらしいものを [sha, 番号] で返す。 */
export function prCandidates(log: string[]): [string, number][] {
  const found: [string, number][] = [];
  for (const line of log) {
    const space = line.indexOf(' ');
    if (space < 0) continue;
    const m = PR_SUBJECT.exec(line.slice(space + 1));
    if (m) found.push([line.slice(0, space), Number(m[1] ?? m[2])]);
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

/** 範囲のコミットのうち、PR のマージコミットであるもの。 */
function mergedPrs(log: string[]): PullRequest[] {
  const prs: PullRequest[] = [];
  for (const [sha, number] of prCandidates(log)) {
    if (prs.some((p) => p.number === number)) continue;
    const pr = fetchPr(number);
    if (pr && pr.merge_commit_sha === sha) prs.push(pr);
  }
  return prs;
}

function lines(text: string): string[] {
  return text.split('\n').filter((l) => l.trim() !== '');
}

function main(argv: string[]): number {
  let release = false;
  let pr: number | undefined;
  let rev = 'HEAD';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--release') release = true;
    else if (a === '--pr') pr = Number(argv[++i]);
    else if (a === '--rev') rev = argv[++i] ?? '';
    else {
      console.error(`知らない引数です: ${a}`);
      return 2;
    }
  }
  if (!release) {
    console.error('--release を付けてください（今はリリースの版を決めることだけができます）');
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

  const last = latest(lines(git('tag', '--list', 'v*')));
  // すでにリリースした（タグの付いた）コミットは、その版
  const own = latest(lines(git('tag', '--list', 'v*', '--points-at', rev)));
  if (own) {
    console.log(show(own));
    return 0;
  }

  const span = last ? `${show(last)}..${rev}` : rev;
  const prs = mergedPrs(lines(git('log', '--format=%H %s', span)));
  const releasePr = pr !== undefined ? fetchPr(pr) : prs.find((p) => p.base === RELEASE_BASE);
  if (pr !== undefined && !releasePr) {
    console.error(`::error::PR #${pr} が見つかりません`);
    return 1;
  }
  try {
    console.log(show(releaseVersion(last, prs, releasePr)));
  } catch (e) {
    if (e instanceof VersionError) {
      console.error(`::error::${e.message}`);
      return 1;
    }
    throw e;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
