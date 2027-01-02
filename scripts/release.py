"""Build a reproducible .cindy. Only --publish and a confirmed --next upload anything."""
from pathlib import Path, PurePosixPath
import argparse
import base64
import csv
import hashlib
import io
import json
import os
import re
import stat
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
REPO = "sokouu87/cindy-ssh-files"
OWNER = REPO.split("/")[0]
URL = "https://github.com/" + REPO + ".git"
PLUGIN = "personal-ssh-files"
PREFIX = "plugins/" + PLUGIN + "/"
MANIFEST = PREFIX + "ghost.json"
MARKET = ".agents/plugins/marketplace.json"
FILES = "scripts/plugin-files.txt"
DS = "ds-workbench"
DS_PREFIX = "plugins/" + DS + "/"
DS_FILES = "scripts/ds-files.txt"
DS_MANIFEST = DS_PREFIX + "ghost.json"
DS_TAG = DS + "-v"
PUBLIC = {MARKET, FILES, DS_FILES, "scripts/release.py", "Publish.cmd", "New-PC.cmd",
          "PUBLISH.md", "README.md", "LICENSE", "LICENSE-GPL-3.0",
          ".gitattributes", ".gitignore", "tests/folder-usage.test.mjs", "tests/access.test.mjs"}
GIT = ["git", "-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"]
VERSION = re.compile(r"(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})", re.ASCII)
PRIVATE = re.compile(
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY|(?:ssh-ed25519|ssh-rsa)\s+AAAA[\w+/]{15,}"
    r"|[A-Z]:[\\/]+Users[\\/]+|(?:[A-Z]:[\\/]+AI[\\/]+)|\bcindy-[a-f0-9]{8}\b"
    r"|(?<![\w.])(?!127\.0\.0\.1\b)\d{1,3}(?:\.\d{1,3}){3}(?![\w.])"
    r"|\b[\w.+-]+@[\w.-]+\.[a-z]{2,10}\b|SHA256:[a-z0-9+/]{43}"
    r"|github_pat_[a-z0-9_]{20,}|gh[pousr]_[a-z0-9]{24,}|sk-(?:ant-)?[a-z0-9_-]{24,}"
    r"|https?://[^\s/]+:[^\s/]+@|https?://\S+/oauth/authorize\?", re.I)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def run(*cmd, data=None, binary=False):
    env = dict(os.environ, GH_HOST="github.com", GIT_TERMINAL_PROMPT="0")
    p = subprocess.run(cmd, cwd=ROOT, input=data, stdout=subprocess.PIPE, env=env, timeout=240)
    require(p.returncode == 0, f"{cmd[0]} 操作未完成，退出码 {p.returncode}")
    return p.stdout if binary else p.stdout.decode("utf-8").strip()


def git(*args, **kw):
    return run(*GIT, *args, **kw)


def gh(*args):
    return run("gh", *args)


def safe_file(name):
    p = ROOT / name
    require(p.resolve() == p.absolute() and p.resolve().is_relative_to(ROOT), "路径异常 " + name)
    for parent in (p, *p.parents):
        if parent == ROOT:
            break
        st = parent.lstat()
        require(not stat.S_ISLNK(st.st_mode) and not getattr(st, "st_file_attributes", 0) & 1024,
                "不能发布链接或重解析点 " + name)
    require(p.is_file() and p.stat().st_nlink == 1, "只发布普通文件 " + name)
    return p.read_bytes()


def audit(name, data):
    body = data.decode("utf-8-sig")
    require("\0" not in body and not PRIVATE.search(body), "疑似个人数据或非文本内容，请本地检查 " + name)


def listed_plugin(prefix, inventory):
    plugin_files = safe_file(inventory).decode("utf-8").splitlines()
    require(0 < len(plugin_files) == len(set(s.casefold() for s in plugin_files)) <= 2048,
            "插件文件数或文件重名异常")
    for name in plugin_files:
        require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_./-]*", name) and
                all(not part.startswith(".") and part and part != "node_modules" for part in name.split("/"))
                and name == str(PurePosixPath(name)), "请检查发布清单中的路径")
        require(not re.search(r"(?:^|/)(?:active|owner|connection|link|credentials|secrets?)\.json$"
                              r"|\.(?:pem|key|p12|pfx|pub|exe|zip|log|bak|cindy)$", name, re.I),
                "不能发布配置或私人文件 " + name)
    declared = {prefix + name for name in plugin_files}
    actual = {p.relative_to(ROOT).as_posix() for p in (ROOT / prefix).rglob("*") if p.is_file()}
    require(actual == declared, "插件目录和清单不一致，请人工检查新增、遗漏或多余文件。")
    return declared


def expected_names():
    declared = PUBLIC | listed_plugin(PREFIX, FILES) | listed_plugin(DS_PREFIX, DS_FILES)
    visible = set(git("ls-files", "--cached", "--others", "--exclude-standard", "-z").rstrip("\0").split("\0"))
    require(visible == declared, "Git 文件和发布清单不一致，请运行 git status --short --untracked-files=all。")
    return declared


def verify_deps(files):
    locks = {}
    for name in ["acp", "deps"]:
        data = files[PREFIX + "bridge/" + name + "/package-lock.json"]
        for key, item in json.loads(data)["packages"].items():
            if not key or item.get("dev") or (item.get("optional") and
                    (name == "acp" or key != "node_modules/@fastctx/win32-x64")):
                continue
            require(item["resolved"].startswith("https://registry.npmjs.org/"), "出现非官方 npm 地址")
            locks[item["integrity"]] = item["resolved"]
    rows = list(csv.DictReader(io.StringIO(files[PREFIX+"packages.tsv"].decode("utf-8-sig")), delimiter="\t"))
    require(len(rows) == len(locks) == 106, "依赖数不匹配")
    order = sorted(locks, key=lambda s: base64.b64decode(s.removeprefix("sha512-"), validate=True))
    bundles = set()
    for i, row in enumerate(rows, 1):
        sri = row["sri"]
        require(sri == order[i-1] and row["registry"] == locks[sri], "依赖索引与锁不匹配")
        if row["name"] == "@anthropic-ai/claude-agent-sdk":
            require(row["archive"] == "npm-on-first-install", "SDK 必须由用户自行获取")
            continue
        name = "offline/%03d.tgz" % i
        require(row["archive"] == name, "归档名称不匹配")
        blob = files[PREFIX + name]
        require(sri == "sha512-" + base64.b64encode(hashlib.sha512(blob).digest()).decode(),
                "依赖包校验失败 " + name)
        bundles.add(PREFIX + name)
    require(len(bundles) == 105 and {p for p in files if p.endswith(".tgz")} == bundles, "发现额外压缩包")


def check(files, ds=False):
    for p, b in files.items():
        if not p.endswith(".tgz"):
            audit(p, b)
    entry = json.loads(files[MANIFEST])
    require(entry["id"] == PLUGIN and entry["githubRelease"] == REPO and VERSION.fullmatch(entry["version"]),
            "插件 ID、版本或发布仓库不匹配")
    require(entry.get("settingsHtml") and entry.get("pick") is True and entry["releaseNotes"].strip(),
            "缺少设置页、目录选择声明或更新说明")
    for name in [entry["entry"], entry["settingsHtml"], entry["node"]["entry"], entry["panel"]["html"],
                 *entry["node"]["entries"], *(h["entry"] for h in entry["harnesses"])]:
        require(PREFIX + name in files, "缺少插件入口 " + name)
    other = json.loads(files[DS_MANIFEST])
    require(other["id"] == DS and VERSION.fullmatch(other["version"]) and other.get("pick") is True
            and other["releaseNotes"].strip() and "githubRelease" not in other,
            "DS 插件身份、版本、目录授权或更新源错误")
    for name in [other["entry"], other["settingsHtml"], other["node"]["entry"], other["panel"]["html"],
                 *other["node"]["entries"], *(h["entry"] for h in other["harnesses"])]:
        require(DS_PREFIX + name in files, "缺少 DS 入口 " + name)
    market = json.loads(files[MARKET])
    require(market["name"] == REPO.split("/")[-1] and market["plugins"] ==
            [{"name": p, "source": {"source": "local", "path": "./plugins/" + p}} for p in (PLUGIN, DS)],
            "市场插件路径发生变化")
    verify_deps(files)
    return other if ds else entry


def archive(files, ds=False):
    buf = io.BytesIO()
    prefix = DS_PREFIX if ds else PREFIX
    if ds:
        names = [prefix + p for p in files[DS_FILES].decode("utf-8").splitlines()]
        require(names[0] == DS_MANIFEST and set(names) == {p for p in files if p.startswith(prefix)},
                "DS 安装包与清单不匹配")
    else:
        names = sorted([p for p in files if p.startswith(prefix)], key=lambda p: (p != MANIFEST, p))
    require(sum(len(files[n]) for n in names) < 256*1024*1024, "插件解包体积超出上限")
    with zipfile.ZipFile(buf, "w") as out:
        for path in names:
            name = path[len(prefix):]
            z = zipfile.ZipInfo(name, (2020, 1, 1, 0, 0, 0))
            z.create_system = 3
            z.external_attr = 0o100644 << 16
            z.compress_type = zipfile.ZIP_STORED if name.endswith(".tgz") else zipfile.ZIP_DEFLATED
            out.writestr(z, files[path])
    require(buf.tell() < 128*1024*1024, "压缩包超出 Cindy 上限")
    with zipfile.ZipFile(buf) as result:
        require(len(result.namelist()) == len(names) and
                all(result.read(n[len(prefix):]) == files[n] for n in names), "压缩包回读不匹配")
    return buf.getvalue()


def write_artifact(blob, version, ds=False):
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    require(dist.resolve() == dist and not dist.is_symlink(), "输出目录异常")
    target = dist / f"{DS if ds else PLUGIN}-{version}.cindy"
    if target.exists():
        require(safe_file("dist/" + target.name) == blob, "已有同版本的不同构建，请保留旧包并改用新版本。")
    else:
        with target.open("xb") as f:
            f.write(blob)
    require(target.read_bytes() == blob, "安装包落盘校验失败")
    return target


def committed(files):
    require(not git("status", "--porcelain") and git("branch", "--show-current") == "main",
            "需要干净的 main 分支")
    head = git("rev-parse", "HEAD")
    require(git("write-tree") == git("rev-parse", "HEAD^{tree}"), "提交树与暂存区不同")
    for row in git("ls-files", "--stage", "-z").rstrip("\0").split("\0"):
        info, name = row.split("\t", 1)
        mode, obj, stage = info.split()
        data = files[name]
        digest = hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()
        require(mode in {"100644", "100755"} and stage == "0" and obj == digest,
                "Git 快照与打包内容不一致 " + name)
    return head


def destination():
    require(gh("api", "user", "--jq", ".login") == OWNER, "GitHub 当前用户不匹配")
    require(gh("api", "repos/" + REPO, "--jq", '.full_name + " " + .visibility') == REPO + " public",
            "目标公开仓库不匹配")
    require(git("branch", "--show-current") == "main" and
            git("remote", "get-url", "--push", "--all", "origin") == URL and
            git("remote", "get-url", "--all", "origin") == URL, "请核对分支和 Git 远端地址")
    return {line.split()[1]: line.split()[0] for line in git("ls-remote", "--refs", "origin").splitlines()}


def number(v):
    require(VERSION.fullmatch(v), "请使用三段数字版本号")
    return tuple(map(int, v.split(".")))


def verify_history(head, refs, version, ds=False):
    branch = refs.get("refs/heads/main")
    tag_base = "refs/tags/" + (DS_TAG if ds else "v")
    tag = refs.get(tag_base + version)
    require(not tag or tag == head, "已有不同的同名发布标签")
    for ref in refs:
        if ref.startswith(tag_base) and VERSION.fullmatch(ref[len(tag_base):]):
            require(number(ref[len(tag_base):]) <= number(version), "不能发布旧版本")
    if not branch:
        require(not refs and git("rev-list", "--count", head) == "1", "首次发布仅允许一个脱敏提交")
    elif branch != head:
        require(git("rev-list", "--parents", "-n", "1", head) == head + " " + branch,
                "只允许在远端主分支之上发布一个已检查的提交")
        other = PREFIX if ds else DS_PREFIX
        require(not git("diff", "--name-only", branch, head, "--", other),
                "单次发布不能同时修改另一个插件")
        manifest = DS_MANIFEST if ds else MANIFEST
        if git("ls-tree", "--name-only", branch, "--", manifest):
            old = json.loads(git("show", branch + ":" + manifest))
            require(number(old["version"]) < number(version), "发布版本必须递增")
        else:
            require(ds and not any(r.startswith(tag_base) for r in refs), "缺少上一版清单")


def publish(files, asset, sha, entry, ds=False):
    head = committed(files)
    refs = destination()
    version = entry["version"]
    verify_history(head, refs, version, ds)
    tag = (DS_TAG if ds else "v") + version
    require(asset.read_bytes() == archive(files, ds), "发布前包内容有变化")
    git("push", "--atomic", "origin", head + ":refs/heads/main", head + ":refs/tags/" + tag)
    ref = "repos/" + REPO
    require(gh("api", ref + "/commits/main", "--jq", ".sha") == head, "请复核远端主分支")
    require(gh("api", ref + "/git/ref/tags/" + tag, "--jq", ".object.sha") == head, "请复核版本标签")
    releases = json.loads(gh("api", ref + "/releases?per_page=100"))
    release = next((r for r in releases if r["tag_name"] == tag), None)
    notes = entry["releaseNotes"] + "\n\n自动更新请在 Cindy 的「添加插件市场」填入 " + REPO
    notes += "。以下文件供手动安装。\n\nSHA-256  " + sha
    if release is None:
        gh("release", "create", tag, str(asset), "--repo", REPO, "--verify-tag",
           "--title", entry["name"] + " " + version, "--notes", notes,
           *(["--prerelease", "--latest=false"] if ds else []))
    elif not release["assets"] and not release["draft"]:
        gh("release", "upload", tag, str(asset), "--repo", REPO)
    r = json.loads(gh("api", ref + "/releases/tags/" + tag))
    require(not r["draft"] and r["prerelease"] is ds and len(r["assets"]) == 1, "请核对 Release 的状态与附件")
    a = r["assets"][0]
    require(a["name"] == asset.name and a["size"] == asset.stat().st_size, "远端附件名或长度不匹配")
    if a.get("digest"):
        require(a["digest"] == "sha256:" + sha, "远端附件摘要不匹配")
    else:
        returned = run("gh", "release", "download", tag, "--repo", REPO, "--pattern", asset.name,
                       "--output", "-", binary=True)
        require(hashlib.sha256(returned).hexdigest() == sha, "回读远端附件失败")
    print("PASS", r["html_url"], head, sha)


def propose(files, new_version, notes):
    entry = json.loads(files[MANIFEST])
    require(number(new_version) > number(entry["version"]), "新版本号必须更高")
    require(1 <= len(notes.strip()) <= 260 and "\n" not in notes and "\r" not in notes,
            "请写一行 1 至 260 字的公开更新说明")
    entry.update(version=new_version, releaseNotes=notes.strip())
    updated = dict(files)
    updated[MANIFEST] = (json.dumps(entry, ensure_ascii=False, indent=2) + "\n").encode()
    path = PREFIX + "CHANGES.md"
    first, rest = files[path].decode().split("\n", 1)
    updated[path] = (first + "\n\n## " + new_version + "\n\n" + notes.strip() + "\n" + rest).encode()
    return updated


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--ds", action="store_true", help="打包或发布 Claude 远程（原 DS 智能协作）")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--publish", action="store_true", help="发布当前已提交版本或核对同版发布")
    group.add_argument("--next", action="store_true", help="交互式检查、升级版本、提交并发布")
    args = parser.parse_args()
    require(not (args.ds and args.next), "DS 请单独修改版本、测试并提交，再用 --ds --publish 发布")
    current = {p: safe_file(p) for p in sorted(expected_names())}
    entry = check(current, args.ds)
    files = current
    if args.next:
        require(destination().get("refs/heads/main") == git("rev-parse", "HEAD"), "请先核对远端与本机主分支")
        require(not git("diff", "--cached", "--name-only"), "请先处理已暂存的修改")
        major, minor, patch = number(entry["version"])
        default = f"{major}.{minor}.{patch+1}"
        new = input(f"新版本号（回车采用 {default}）  ").strip() or default
        notes = input("一行公开更新说明  ").strip()
        files = propose(current, new, notes)
        entry = check(files)
        print(git("status", "--short", "--untracked-files=all") or "没有其他文件改动")
        print("将同时更新 ghost.json 和 CHANGES.md。")
    blob = archive(files, args.ds)
    sha = hashlib.sha256(blob).hexdigest()
    print(f"PASS  {len(files)} 个公开文件，105 个随包依赖校验通过。版本 {entry['version']}，包长 {len(blob)}。")
    print("SHA-256", sha)
    if args.next:
        print("公开发布至", URL, entry["releaseNotes"])
        if input("核对改动后输入 YES 发布，其他输入取消  ").strip() != "YES":
            print("已取消。")
            return
        require(set(current) == expected_names() and all(safe_file(p) == b for p, b in current.items()),
                "预览期间有文件变化，已停止")
        for name in (MANIFEST, PREFIX + "CHANGES.md"):
            (ROOT / name).write_bytes(files[name])
        git("add", "--pathspec-from-file=-", "--pathspec-file-nul",
            data=b"\0".join(name.encode() for name in files) + b"\0")
        git("-c", "core.whitespace=cr-at-eol", "diff", "--cached", "--check")
        git("-c", "user.name=" + OWNER, "-c", "user.email=" + OWNER + "@users.noreply.github.com",
            "commit", "-m", "Release " + entry["version"])
    asset = write_artifact(blob, entry["version"], args.ds)
    print(asset, flush=True)
    if args.next or args.publish:
        publish(files, asset, sha, entry, args.ds)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, EOFError, subprocess.SubprocessError) as error:
        print("发布检查未通过。", error, file=sys.stderr)
        sys.exit(1)
