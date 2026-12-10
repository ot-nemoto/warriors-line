import { describe, expect, it } from 'vitest';
import {
  bump,
  decide,
  displayVersion,
  latest,
  parse,
  mergedIn,
  releaseVersion,
  show,
  specified,
  VersionError,
  type PullRequest,
} from '../scripts/version';

const pr = (number: number, base: string, labels: string[], body: string | null = null): PullRequest => ({
  number,
  base,
  labels,
  body,
  merge_commit_sha: `sha${number}`,
});

describe('リリースの版（scripts/version.ts）', () => {
  it('vX.Y.Z の形のタグだけを版として読む', () => {
    expect(parse('v1.2.3')).toEqual([1, 2, 3]);
    expect(parse('v0.10.0')).toEqual([0, 10, 0]);
    for (const tag of ['1.2.3', 'v1.2', 'v01.2.3', 'v1.2.3-rc', 'v1.2.3.4', 'release']) {
      expect(parse(tag)).toBeUndefined();
    }
  });

  it('いちばん大きい版を前のリリースとする（文字列の順ではなく数の順）', () => {
    expect(latest(['v0.9.0', 'v0.10.0', 'v0.2.5', 'v1.0.0-rc', 'note'])).toEqual([0, 10, 0]);
    expect(latest([])).toBeUndefined();
  });

  it('enhancement の PR があればマイナー、なければリビジョンを上げる。タグがなければ v0.1.0', () => {
    expect(show(bump([0, 1, 5], [['fix'], ['enhancement', 'ci']]))).toBe('v0.2.0');
    expect(show(bump([0, 1, 5], [['fix'], ['documentation']]))).toBe('v0.1.6');
    expect(show(bump(undefined, [['fix']]))).toBe('v0.1.0');
  });

  it('本文の「バージョン:」を、箇条書き・太字・全角のコロン・CRLF でも読む', () => {
    expect(specified('リリースです\nバージョン: v1.0.0\n')).toBe('v1.0.0');
    expect(specified('- **バージョン:** `v1.0.0`')).toBe('v1.0.0');
    expect(specified('バージョン：v2.0.0\r\nほか')).toBe('v2.0.0');
    expect(specified('版の指定なし')).toBeUndefined();
    expect(specified(null)).toBeUndefined();
  });

  it('値が空の「バージョン:」は、指定なしとして扱う', () => {
    expect(specified('バージョン: \nほか')).toBeUndefined();
    expect(specified('バージョン:\nバージョン: v1.0.0')).toBe('v1.0.0');
  });

  it('「バージョン:」が 2 行あれば止める', () => {
    expect(() => specified('バージョン: v1.0.0\nバージョン: v1.1.0')).toThrow(VersionError);
  });

  it('「バージョン:」の版を使う。形式が違う・前のリリース以下なら止める', () => {
    expect(show(decide([0, 1, 0], [['fix']], 'v1.0.0'))).toBe('v1.0.0');
    expect(show(decide([0, 1, 0], [], 'v0.1.1'))).toBe('v0.1.1');
    expect(() => decide([0, 1, 0], [['fix']], '1.0')).toThrow(/v1\.2\.3 の形/);
    expect(() => decide([0, 2, 0], [['fix']], 'v0.2.0')).toThrow(/より大きくありません/);
  });

  it('取り込んだ PR も版の指定もなければ止める', () => {
    expect(() => decide([0, 1, 0], [], undefined)).toThrow(/取り込んだ PR がありません/);
  });

  it('範囲のコミットを merge_commit_sha に持つ PR を選ぶ（マージの方法によらない）', () => {
    const closed = [pr(12, 'develop', ['fix']), pr(34, 'develop', ['enhancement']), pr(56, 'develop', ['ci'])];
    // sha12 はマージコミット、sha34 は Squash や Rebase のコミット（件名に PR の番号がなくてもよい）。sha56 は範囲の外
    expect(mergedIn(['sha12', 'other', 'sha34'], closed).map((p) => p.number)).toEqual([12, 34]);
    expect(mergedIn(['sha12'], [...closed, { ...pr(78, 'develop', []), merge_commit_sha: null }]).map((p) => p.number)).toEqual([12]);
  });

  it('リリース PR と master 宛ての PR のラベルは数えない', () => {
    const release = pr(20, 'master', ['enhancement'], 'バージョン は書かない');
    const prs = [pr(10, 'develop', ['fix']), pr(11, 'master', ['enhancement']), release];
    expect(show(releaseVersion([0, 1, 0], prs, release))).toBe('v0.1.1');
    expect(show(releaseVersion([0, 1, 0], [...prs, pr(12, 'develop', ['enhancement'])], release))).toBe('v0.2.0');
  });

  it('リリース PR の本文の「バージョン:」が、ラベルより優先される', () => {
    const release = pr(20, 'master', [], '- バージョン: v1.0.0');
    expect(show(releaseVersion([0, 1, 0], [pr(10, 'develop', ['fix'])], release))).toBe('v1.0.0');
  });

  it('表示する版: develop は次に出す予定の版に -dev を付け、「バージョン:」は見ない', () => {
    const release = pr(20, 'master', [], 'バージョン: v1.0.0');
    expect(displayVersion([0, 1, 0], [pr(10, 'develop', ['enhancement'])], undefined, true)).toBe('v0.2.0-dev');
    expect(displayVersion([0, 1, 0], [pr(10, 'develop', ['fix'])], release, true)).toBe('v0.1.1-dev');
    expect(displayVersion([0, 1, 0], [], undefined, true)).toBe('v0.1.1-dev');
    expect(displayVersion(undefined, [], undefined, true)).toBe('v0.1.0-dev');
  });

  it('表示する版: 本番・プレビューはリリースの版。取り込んだ PR も指定もなければ前のリリースの版', () => {
    expect(displayVersion([0, 1, 0], [pr(10, 'develop', ['enhancement'])], undefined, false)).toBe('v0.2.0');
    expect(displayVersion([0, 1, 0], [pr(10, 'develop', ['fix'])], pr(20, 'master', [], 'バージョン: v1.0.0'), false)).toBe('v1.0.0');
    expect(displayVersion([0, 1, 0], [], undefined, false)).toBe('v0.1.0');
    expect(displayVersion(undefined, [], undefined, false)).toBe('v0.0.0');
  });
});
