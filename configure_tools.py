"""Make qwen-free the default in opencode and Qwen Code, keeping all other settings."""
import json, shutil, time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def update(path, change):
    old = path.read_text(encoding="utf-8-sig") if path.exists() else "{}"
    try:
        data = json.loads(old)
    except ValueError:
        return print(f"SKIPPED {path}: it contains comments or is not plain JSON, edit it by hand")
    before = json.dumps(data)
    change(data)
    if json.dumps(data) == before:
        return print("already set:", path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        shutil.copy2(path, f"{path}.backup-{time.strftime('%Y%m%d-%H%M%S')}")
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print("updated:", path)


def opencode(d):
    ours = json.loads((HERE / "opencode.json").read_text(encoding="utf-8"))
    d.setdefault("provider", {}).update(ours["provider"])
    d["model"] = ours["model"]


def qwen(d):
    ours = json.loads((HERE / ".qwen" / "settings.json").read_text(encoding="utf-8"))
    d.setdefault("env", {}).update(ours["env"])
    models = d.setdefault("modelProviders", {}).setdefault("openai", [])
    models[:] = ours["modelProviders"]["openai"] + [m for m in models if m.get("id") != "qwen-free"]
    d.setdefault("security", {}).setdefault("auth", {})["selectedType"] = "openai"
    d.setdefault("model", {})["name"] = "qwen-free"


update(Path.home() / ".config/opencode/opencode.jsonc", opencode)
update(Path.home() / ".qwen/settings.json", qwen)
