#!/usr/bin/env bash
# 按实际发版推进版本号。低于 0.4.1 的旧号直接落到 0.4.1；
# 上一版已成功打出安装包后，再发版则递增修订号（0.4.1 → 0.4.2）。
# 打包失败未记入 shipped-version 时，重跑沿用当前号，不空跳。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
python3 - "$ROOT" <<'PY'
import json, re, sys
from pathlib import Path

root = Path(sys.argv[1])
floor = (0, 4, 1)

def parse(v: str):
    m = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)", v.strip())
    if not m:
        raise SystemExit(f"无法解析版本号: {v}")
    return tuple(int(x) for x in m.groups())

def fmt(t):
    return ".".join(str(x) for x in t)

def replace_version_value(path: Path, old: str, new: str, count: int):
    text = path.read_text()
    updated, n = re.subn(
        rf'("version": "){re.escape(old)}(")',
        rf"\g<1>{new}\2",
        text,
        count=count,
    )
    if n != count:
        raise SystemExit(f"{path} 期望替换 {count} 处版本，实际 {n}")
    path.write_text(updated)

pkg_path = root / "package.json"
pkg = json.loads(pkg_path.read_text())
current = parse(pkg["version"])
shipped_path = root / ".run" / "shipped-version"
shipped = None
if shipped_path.is_file():
    text = shipped_path.read_text().strip()
    if text:
        shipped = parse(text)

if current < floor:
    nxt = floor
elif shipped == current:
    nxt = (current[0], current[1], current[2] + 1)
else:
    nxt = current

version = fmt(nxt)
old = fmt(current)
if version != old:
    replace_version_value(pkg_path, old, version, 1)
    replace_version_value(root / "package-lock.json", old, version, 2)
    replace_version_value(root / "src-tauri" / "tauri.conf.json", old, version, 1)
    replace_version_value(root / "extension" / "manifest.json", old, version, 1)

cargo_path = root / "src-tauri" / "Cargo.toml"
cargo_lines = cargo_path.read_text().splitlines(keepends=True)
seen = False
for i, line in enumerate(cargo_lines):
    if not seen and line.startswith("version = "):
        cargo_lines[i] = f'version = "{version}"\n'
        seen = True
        break
if not seen:
    raise SystemExit("Cargo.toml 缺少 package version")
cargo_path.write_text("".join(cargo_lines))

lock_rs = root / "src-tauri" / "Cargo.lock"
text = lock_rs.read_text()
new_text, n = re.subn(
    r'(\[\[package\]\]\nname = "inspirex"\nversion = ")[^"]+(")',
    rf"\g<1>{version}\2",
    text,
    count=1,
)
if n != 1:
    raise SystemExit("Cargo.lock 未定位到 inspirex 包版本")
lock_rs.write_text(new_text)

def rewrite(path: Path, pattern: str, repl: str):
    raw = path.read_text()
    updated, count = re.subn(pattern, repl, raw, count=1)
    if count != 1:
        raise SystemExit(f"{path} 未更新版本说明")
    path.write_text(updated)

rewrite(
    root / "README.md",
    r"InspireX_\d+\.\d+\.\d+_",
    f"InspireX_{version}_",
)
rewrite(
    root / "extension" / "README.md",
    r"当前 \d+\.\d+\.\d+",
    f"当前 {version}",
)

print(version)
PY
