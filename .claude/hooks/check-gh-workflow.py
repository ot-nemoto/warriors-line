#!/usr/bin/env python3
"""PreToolUse フック: gh の Issue / PR 操作が開発手順に沿っているかを確認する。

Claude Code から呼ばれる。標準入力の JSON の tool_input.command を読み、
ルール違反があれば理由を標準エラーに出して終了コード 2 で終わる（= コマンドをブロック）。

チェック対象:
- gh issue create / gh pr create: 決められた Label が必須、--web は禁止
- gh pr create: 本文に Closes #<番号> が必須、--fill は禁止
- gh issue edit / gh pr edit: --add-label は決められた Label のみ
- gh api（REST。クラウドのセッションでは gh issue / gh pr が使えないため、こちらを使う）
  - POST repos/{owner}/{repo}/issues: 決められた Label が必須
  - POST repos/{owner}/{repo}/pulls: 本文に Closes #<番号> が必須（Label は作成後に付ける）
  - POST / PUT repos/{owner}/{repo}/issues/<番号>/labels、PATCH repos/{owner}/{repo}/issues/<番号>:
    Label は決められたものだけ
  - 中身を確認できない --input -（標準入力）で上の操作をするのは禁止
"""

import json
import re
import shlex
import sys
from pathlib import Path

ALLOWED_LABELS = {"enhancement", "fix", "testing", "documentation", "ci"}
SEPARATORS = {";", "&&", "||", "|", "&", "(", ")", "\n"}
CLOSES_RE = re.compile(r"\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\s+#\d+", re.IGNORECASE)


def get_command(payload):
    cmd = (payload.get("tool_input") or {}).get("command")
    if isinstance(cmd, list):
        # 例: ["bash", "-lc", "gh pr create ..."]
        return " ".join(cmd)
    return cmd if isinstance(cmd, str) else ""


def split_segments(command):
    """コマンド文字列を、区切り記号（; && || | & 改行など）ごとのトークン列に分ける。"""
    # 行末の \ による行の継続は、コマンドの区切りではないので、改行ごと取り除く
    command = re.sub(r"\\\r?\n", " ", command)
    lexer = shlex.shlex(command, posix=True, punctuation_chars=";&|()\n")
    lexer.whitespace = " \t\r"  # 改行は区切りとして扱う
    lexer.whitespace_split = True
    lexer.commenters = ""  # Fix#12 のような語の途中の # をコメント扱いしない
    segment = []
    for token in lexer:
        if token in SEPARATORS or set(token) <= set(";&|()\n"):
            if segment:
                yield segment
            segment = []
        else:
            segment.append(token)
    if segment:
        yield segment


def find_gh_calls(tokens):
    """tokens 内の gh 呼び出しをすべて探し、(サブコマンド, 動詞, 以降の引数) を返す。

    gh api の場合は ("api", None, 以降の引数) を返す。
    """
    calls = []
    for i, token in enumerate(tokens):
        if Path(token).name != "gh":
            continue
        rest = tokens[i + 1:]
        words = [
            t for j, t in enumerate(rest)
            if not t.startswith("-") and not (j > 0 and rest[j - 1] in ("-R", "--repo"))
        ]
        if len(words) >= 2 and words[0] in ("issue", "pr"):
            calls.append((words[0], words[1], rest))
        elif words and words[0] == "api":
            calls.append(("api", None, rest[rest.index("api") + 1:]))
    return calls


def option_values(args, long_name, short_name=None):
    values = []
    for j, arg in enumerate(args):
        if arg in (long_name, short_name) and j + 1 < len(args):
            values.append(args[j + 1])
        elif arg.startswith(long_name + "="):
            values.append(arg.split("=", 1)[1])
    return values


def split_labels(values):
    return [l.strip() for v in values for l in v.split(",") if l.strip()]


def unknown_label_error(labels):
    unknown = sorted(set(labels) - ALLOWED_LABELS)
    if unknown:
        return (
            "使えない Label があります: " + ", ".join(unknown)
            + "。次から選んでください: " + ", ".join(sorted(ALLOWED_LABELS))
        )
    return None


def has_closes(args, command, cwd):
    """PR 本文に Closes #N があるか。本文を確認できない場合は None を返す。"""
    bodies = option_values(args, "--body", "-b")
    unknown = False
    for path in option_values(args, "--body-file", "-F"):
        if path == "-":
            # 標準入力（ヒアドキュメントなど）は、コマンド全体の中から探す
            bodies.append(command)
            continue
        p = Path(path)
        if not p.is_absolute() and cwd:
            p = Path(cwd) / p
        try:
            bodies.append(p.read_text(encoding="utf-8"))
        except OSError:
            # 同じコマンド内の cd などで場所が変わる場合があるため、読めなければ判断しない
            unknown = True
    if any(CLOSES_RE.search(b) for b in bodies):
        return True
    return None if unknown else False


def check_create(kind, args, command, cwd):
    errors = []

    if "--web" in args or "-w" in args:
        errors.append("--web は使わず、コマンドラインで作成してください。")

    labels = split_labels(option_values(args, "--label", "-l"))
    if not labels:
        errors.append(
            "--label がありません。次から 1 つ以上付けてください: " + ", ".join(sorted(ALLOWED_LABELS))
        )
    elif err := unknown_label_error(labels):
        errors.append(err)

    if kind == "pr":
        if any(a in args for a in ("--fill", "-f", "--fill-first", "--fill-verbose")):
            errors.append("--fill は使わず、--body で Closes #<Issue番号> を含む本文を指定してください。")
        if has_closes(args, command, cwd) is False:
            errors.append("PR の本文に Closes #<Issue番号> がありません。Issue に紐づけてください。")

    return errors


def check_edit(args):
    err = unknown_label_error(split_labels(option_values(args, "--add-label")))
    return [err] if err else []


# gh api のオプションのうち、値を 1 つ取るもの
API_VALUE_OPTIONS = {
    "-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header",
    "--input", "-q", "--jq", "-t", "--template", "--hostname", "-p", "--preview", "--cache",
}
API_FIELD_OPTIONS = {"-f", "--raw-field", "-F", "--field"}
REPO_PATH = r"repos/[^/]+/[^/]+"
ISSUE_CREATE_RE = re.compile(rf"^{REPO_PATH}/issues$")
PULL_CREATE_RE = re.compile(rf"^{REPO_PATH}/pulls$")
ISSUE_LABELS_RE = re.compile(rf"^{REPO_PATH}/issues/\d+/labels$")
ISSUE_UPDATE_RE = re.compile(rf"^{REPO_PATH}/issues/\d+$")


def resolve_path(path, cwd):
    p = Path(path)
    if not p.is_absolute() and cwd:
        p = Path(cwd) / p
    return p


def parse_api_call(args, cwd):
    """gh api の引数から、メソッド・エンドポイント・フィールドを取り出す。

    戻り値の fields は {キー: [値, ...]}。値を確認できないものは None を入れる。
    input は --input の指定（"-"、ファイルの中身の dict、読めなければ None、指定なしなら False）。
    stdin は、標準入力から値を読む指定（--input - か -F <キー>=@-）があるか。
    """
    method = None
    endpoint = None
    fields = {}
    input_spec = False
    has_field = False
    stdin = False
    j = 0
    while j < len(args):
        arg = args[j]
        name, value = arg, None
        if arg.startswith("--") and "=" in arg:
            name, value = arg.split("=", 1)
        elif len(arg) > 2 and arg[0] == "-" and arg[1] != "-" and arg[:2] in API_VALUE_OPTIONS:
            # -XPOST や -fkey=value のように、短いオプションと値を続けて書いた場合
            name, value = arg[:2], arg[2:]
        if name in API_VALUE_OPTIONS:
            if value is None:
                if j + 1 >= len(args):
                    break
                value = args[j + 1]
                j += 1
            if name in ("-X", "--method"):
                method = value.upper()
            elif name in API_FIELD_OPTIONS:
                has_field = True
                key, _, raw = value.partition("=")
                if name in ("-F", "--field") and raw.startswith("@"):
                    # -F key=@file はファイルの中身を値にする（@- は標準入力）
                    src = raw[1:]
                    if src == "-":
                        stdin = True
                    try:
                        raw = None if src == "-" else resolve_path(src, cwd).read_text(encoding="utf-8")
                    except OSError:
                        raw = None
                fields.setdefault(key, []).append(raw)
            elif name == "--input":
                if value == "-":
                    input_spec = "-"
                    stdin = True
                else:
                    try:
                        input_spec = json.loads(resolve_path(value, cwd).read_text(encoding="utf-8"))
                    except (OSError, ValueError):
                        input_spec = None
        elif not arg.startswith("-") and endpoint is None:
            endpoint = arg
        j += 1

    if method is None:
        method = "POST" if has_field or input_spec is not False else "GET"
    endpoint = (endpoint or "").split("?", 1)[0]
    # https://api.github.com/repos/... のように URL で書いた場合は、ホストまでを取り除く
    endpoint = re.sub(r"^https?://[^/]+", "", endpoint).strip("/")
    return method, endpoint, fields, input_spec, stdin


def api_labels(fields, input_spec):
    """付けようとしている Label の一覧。確認できない場合は None。"""
    labels = []
    unknown = False
    for key in ("labels[]", "labels"):
        for v in fields.get(key, []):
            if v is None:
                unknown = True
            else:
                labels += split_labels([v])
    if isinstance(input_spec, dict):
        value = input_spec.get("labels")
        if isinstance(value, list):
            labels += [l if isinstance(l, str) else (l or {}).get("name", "") for l in value]
        elif isinstance(value, str):
            labels += split_labels([value])
    elif input_spec is None:
        unknown = True
    return None if unknown and not labels else labels


def api_body(fields, input_spec):
    """本文。確認できない場合は None。"""
    for v in fields.get("body", []):
        return v
    if isinstance(input_spec, dict):
        return input_spec.get("body") or ""
    if input_spec is None:
        return None
    return ""


def check_api(args, cwd):
    method, endpoint, fields, input_spec, stdin = parse_api_call(args, cwd)
    kind = None
    if method == "POST" and ISSUE_CREATE_RE.match(endpoint):
        kind = "issue"
    elif method == "POST" and PULL_CREATE_RE.match(endpoint):
        kind = "pr"
    elif method in ("POST", "PUT") and ISSUE_LABELS_RE.match(endpoint):
        kind = "labels"
    elif method == "PATCH" and ISSUE_UPDATE_RE.match(endpoint):
        kind = "update"
    if kind is None:
        return []

    if stdin:
        return [
            f"{method} {endpoint}: 標準入力（--input - や -F <キー>=@-）では中身を確認できません。"
            "本文などを先にファイルに書き、--input <ファイル> か -F body=@<ファイル> で渡してください。"
        ]

    errors = []
    labels = api_labels(fields, input_spec)
    if kind == "issue":
        if labels == []:
            errors.append(
                "Label がありません。-f 'labels[]=<label>' で次から 1 つ以上付けてください: "
                + ", ".join(sorted(ALLOWED_LABELS))
            )
        elif labels and (err := unknown_label_error(labels)):
            errors.append(err)
    elif kind in ("labels", "update"):
        if labels and (err := unknown_label_error(labels)):
            errors.append(err)
    elif kind == "pr":
        body = api_body(fields, input_spec)
        if body is not None and not CLOSES_RE.search(body):
            errors.append("PR の本文に Closes #<Issue番号> がありません。Issue に紐づけてください。")
    return [f"{method} {endpoint}: {e}" for e in errors]


def main():
    try:
        payload = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0

    command = get_command(payload)
    if "gh" not in command:
        return 0

    try:
        segments = list(split_segments(command))
    except ValueError:
        # 引用符の対応が取れないなど、解析できないコマンドはここでは判断しない
        return 0

    cwd = payload.get("cwd") or ""
    errors = []
    for tokens in segments:
        for kind, verb, args in find_gh_calls(tokens):
            if kind == "api":
                errors += [f"gh api {e}" for e in check_api(args, cwd)]
                continue
            if verb == "create":
                found = check_create(kind, args, command, cwd)
            elif verb == "edit":
                found = check_edit(args)
            else:
                continue
            errors += [f"gh {kind} {verb}: {e}" for e in found]

    if errors:
        print("開発手順（WORKFLOW）に沿っていないためブロックしました。", file=sys.stderr)
        for e in errors:
            print(f"- {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
