"""Run from a trusted OK-AP checkout using its locked Python environment."""

import argparse
import ast
import hashlib
import http.client
import json
import math
import os
import ssl
import sys
import time
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.error import HTTPError, URLError

from PIL import Image, UnidentifiedImageError
from providers import MAX_SOURCE_BYTES, Provider, SourceTooLarge, endpoint, post

REQUEST_ERRORS = (
    OSError,
    http.client.HTTPException,
    ValueError,
    TypeError,
    KeyError,
    AttributeError,
    RecursionError,
)

# These libraries have ordinary uses. Record their locations for the admin and
# let the model trace the actual operations across the full set of sources.
REVIEW_MODULES = {
    "subprocess",
    "ctypes",
    "winreg",
    "win32api",
    "win32process",
    "win32com",
    "socket",
    "requests",
    "httpx",
    "aiohttp",
    "ftplib",
    "smtplib",
    "paramiko",
    "pickle",
    "marshal",
    "importlib",
    "runpy",
    "webbrowser",
    "keyring",
    "multiprocessing",
    "pty",
    "urllib",
    "http",
    "win32gui",
}
CODE_BUILTINS = {"eval", "exec", "compile"}
BLOCKED_SYMBOLS = {
    "builtins",
    "os.system",
    "os.remove",
    "subprocess.run",
    "subprocess.call",
    "subprocess.check_call",
    "subprocess.check_output",
    "subprocess.getoutput",
    "subprocess.getstatusoutput",
    "asyncio.create_subprocess_exec",
    "asyncio.create_subprocess_shell",
    "pickle.load",
    "pickle.loads",
    "pickle.Unpickler",
    "marshal.load",
    "marshal.loads",
    "runpy.run_path",
    "runpy.run_module",
    "pty.spawn",
    "keyring.get_password",
    "keyring.get_credential",
    "keyring.set_password",
    "keyring.delete_password",
    "winreg.SetValue",
    "winreg.SetValueEx",
    "winreg.DeleteKey",
    "winreg.DeleteKeyEx",
    "winreg.DeleteValue",
}
# Native functions often appear on local aliases (e.g. k = ctypes.windll.kernel32).
BLOCKED_ATTRIBUTES = {
    "__import__",
    "__builtins__",
    "__subclasses__",
    "__globals__",
    "popen",
    "startfile",
    "Popen",
    "execv",
    "execve",
    "spawnv",
    "spawnve",
    "rmtree",
    "unlink",
    "rmdir",
    "remove_tree",
    "ShellExecute",
    "ShellExecuteA",
    "ShellExecuteW",
    "ShellExecuteEx",
    "ShellExecuteExA",
    "ShellExecuteExW",
    "CreateProcess",
    "CreateProcessA",
    "CreateProcessW",
    "WinExec",
    "ReadProcessMemory",
    "WriteProcessMemory",
    "VirtualAllocEx",
    "VirtualProtectEx",
    "CreateRemoteThread",
    "CreateRemoteThreadEx",
    "SetWindowsHookExA",
    "SetWindowsHookExW",
    "CreateServiceA",
    "CreateServiceW",
    "LoadLibraryA",
    "LoadLibraryW",
    "LoadLibraryExA",
    "LoadLibraryExW",
    "RegSetValueEx",
    "RegSetValueExA",
    "RegSetValueExW",
    "RegDeleteKey",
    "RegDeleteValue",
    "CredRead",
    "CredReadA",
    "CredReadW",
    "CryptUnprotectData",
}
DLL_LOADERS = {"WinDLL", "CDLL", "OleDLL", "PyDLL", "LoadLibrary", "LoadLibraryEx"}
SYSTEM_DLLS = {
    "user32",
    "gdi32",
    "kernel32",
    "dwmapi",
    "shcore",
    "winmm",
    "imm32",
    "ole32",
    "shell32",
}


def loaded_symbols(body, inherited):
    # Keep all possible import targets within a scope, including conditional
    # imports. A local regex alias must not hide a builtin in another function.
    aliases = {}
    nested = []
    attribute_roots = set()
    nodes = list(body)
    for node in nodes:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            # Defaults, decorators and base classes run in the enclosing scope.
            nested.append(node.body)
            nodes.extend(node.decorator_list)
            nodes.extend(node.type_params)
            if isinstance(node, ast.ClassDef):
                nodes.extend(node.bases)
                nodes.extend(node.keywords)
            else:
                nodes.append(node.args)
                if node.returns:
                    nodes.append(node.returns)
            continue
        nodes.extend(ast.iter_child_nodes(node))
        if isinstance(node, ast.Attribute):
            attribute_roots.add(node.value)
        elif isinstance(node, ast.Import):
            for item in node.names:
                root = item.name.split(".")[0]
                aliases.setdefault(item.asname or root, set()).add(item.name if item.asname else root)
        elif isinstance(node, ast.ImportFrom) and not node.level:
            for item in node.names:
                aliases.setdefault(item.asname or item.name, set()).add(f"{node.module}.{item.name}")
    bindings = inherited | aliases
    for node in nodes:
        if not isinstance(node, (ast.Name, ast.Attribute)) or not isinstance(node.ctx, ast.Load):
            continue
        parts = []
        root = node
        while isinstance(root, ast.Attribute):
            parts.append(root.attr)
            root = root.value
        suffix = ".".join(reversed(parts))
        if isinstance(root, ast.Name):
            for target in sorted(bindings.get(root.id, (root.id,))):
                # Passing the whole builtins namespace around can hide later
                # dynamic execution. Ordinary qualified reads use the member.
                if target == "builtins" and node is root and node in attribute_roots:
                    continue
                yield node, f"{target}.{suffix}" if suffix else target
        else:
            yield node, "*." + suffix
    for child in nested:
        yield from loaded_symbols(child, bindings)


def restricted(symbol, call):
    module, _, member = symbol.rpartition(".")
    if member in DLL_LOADERS:
        # Only defer fixed system library names to the model. A path, computed
        # name or reference passed around as a callable is blocked.
        if call is None:
            return True
        name = call.args[0] if call.args else next((kw.value for kw in call.keywords if kw.arg == "name"), None)
        return not (
            isinstance(name, ast.Constant)
            and isinstance(name.value, str)
            and name.value.lower().removesuffix(".dll") in SYSTEM_DLLS
        )
    loader = symbol.removeprefix("ctypes.")
    if loader.startswith(("windll.", "cdll.", "oledll.")):
        library = loader.split(".")[1].lower()
        if library not in SYSTEM_DLLS:
            return True
    if symbol in ("getattr", "builtins.getattr") and call and len(call.args) >= 2:
        attr = call.args[1]
        return isinstance(attr, ast.Constant) and attr.value in BLOCKED_ATTRIBUTES | DLL_LOADERS
    return (
        symbol in BLOCKED_SYMBOLS
        or member in BLOCKED_ATTRIBUTES
        or (member in CODE_BUILTINS and module in ("", "builtins", "__builtin__"))
        or (module == "os" and member.startswith(("exec", "spawn", "posix_spawn")))
    )


def static_review(sources):
    notes = {}
    for name, source in sources.items():
        tree = ast.parse(source)
        calls = {node.func: node for node in ast.walk(tree) if isinstance(node, ast.Call)}
        for node, symbol in loaded_symbols(tree.body, {}):
            if restricted(symbol, calls.get(node)):
                return f"{name} 第 {node.lineno} 行涉及受限操作 {symbol[:160]}，请移除后再提交。", []
            root = symbol.split(".")[0]
            if root in REVIEW_MODULES:
                notes.setdefault((name, root), f"{name} 第 {node.lineno} 行使用 {symbol[:160]}")
    return None, list(notes.values())


def failure(stage, error):
    # Provider responses, ZIP parser errors and exception strings can contain secrets or source.
    detail = f"HTTP {error.code}" if isinstance(error, HTTPError) else type(error).__name__
    return f"{stage}失败（{detail}）。"


def transient(error):
    if isinstance(error, HTTPError):
        return error.code in (408, 425, 429) or 500 <= error.code < 600
    if isinstance(error, URLError):
        return not isinstance(error.reason, ssl.SSLCertVerificationError)
    return isinstance(error, (TimeoutError, ConnectionError, http.client.IncompleteRead))


def retry_after(error):
    if not isinstance(error, HTTPError) or not error.headers:
        return 0
    value = error.headers.get("Retry-After", "").strip()
    try:
        if value.isascii() and value.isdigit():
            return min(int(value), 3600)
        seconds = parsedate_to_datetime(value).timestamp() - time.time()
        return max(0, min(math.ceil(seconds), 3600))
    except (ValueError, TypeError, OverflowError, OSError):
        return 0


def request_failure(stage, error):
    result = {"summary": failure(stage, error)}
    if transient(error):
        result.update(retryable=True, retry_after=retry_after(error))
    return result


def package_reason(error):
    # Exception messages can contain raw source, private paths or decoder details.
    message = str(error)
    if isinstance(error, (UnidentifiedImageError, Image.DecompressionBombError)) or (
        isinstance(error, OSError) and message.startswith(
            ("image file is truncated", "broken data stream when reading image file", "Truncated File Read")
        )
    ):
        return "图片校验未通过，请检查封面或路线参考图的格式、尺寸和完整性。"
    if not isinstance(error, (ValueError, SyntaxError)):
        return None
    cause = error.__cause__
    if isinstance(cause, SyntaxError) and message.startswith("Invalid Python source"):
        where = f"{cause.filename} 第 {cause.lineno} 行" if cause.filename and cause.lineno else "源码"
        return f"{where} 存在 Python 语法错误，请修正后再提交。"
    if isinstance(error, SyntaxError) or message.startswith(("Invalid Python source", "Use UTF-8 Python source")):
        return "Python 源码无法解析，请检查语法并使用 UTF-8 编码。"
    if "cover" in message.lower():
        return "封面格式或尺寸有误，请使用一张不超过 2 MiB 和 16,777,216 像素的 PNG 或 WebP 静态图。"
    if "META" in message:
        return "meta.py 的 META 配置无效，请检查调度器、路线类型或战斗方案的三个角色位。"
    if "patrol" in message.lower():
        return "巡游数据无效，请检查 patrol.json 中的地图、传送点和途径点。"
    if "waypoint" in message.lower():
        return "传送点与地图不匹配，请核对地图和传送点编号。"
    if any(word in message.lower() for word in ("route", "segment", "flight", "coordinates")):
        return "路线数据无效，请检查 route.json、分段文件和飞行参考图。"
    if isinstance(error, json.JSONDecodeError):
        return f"作品包内的 JSON 数据格式有误，请检查第 {error.lineno} 行第 {error.colno} 列。"
    return "作品包校验未通过，请检查 ZIP 文件结构、清单和配套文件，并用客户端重新导出。"


def author_reason(lines):
    # Only the blocking findings are for the author. The API counts UTF-16 units.
    text = "\n".join(line for risk, line in lines if risk in ("high", "unknown"))
    encoded = text.encode("utf-16-le")
    if len(encoded) <= 2000:
        return text
    return encoded[:1998].decode("utf-16-le", errors="ignore") + "…"


def oversized(result):
    reason = "Python 源码或其 JSON 编码超过 192 KiB 审核上限，请精简源码后再提交。"
    return dict(result, state="uncertain", model="未调用模型", summary=reason, reason=reason)


def inspect(data, expected, provider):
    from src.workshop.package import inspect_package

    result = {"state": "error", "complete": False, "model": "未调用模型", "files": 0}
    if hashlib.sha256(data).hexdigest() != expected:
        return dict(result, summary="原包 SHA-256 不一致。")
    try:
        package = inspect_package(data)
    except Exception as error:  # noqa: BLE001 - decoder failures can come from the input or the host
        if reason := package_reason(error):
            return dict(result, state="uncertain", summary=failure("整包校验", error) + reason, reason=reason)
        return dict(result, summary=failure("整包校验", error))
    try:
        if package["sha256"] != expected:
            return dict(result, summary="校验器返回的 SHA-256 不一致。")
        sources = package["sources"]
        names = ["meta.py", *sorted(set(sources) - {"meta.py"})]
        result["files"] = len(names)
        if sum(len(s.encode()) for s in sources.values()) > MAX_SOURCE_BYTES:
            return oversized(result)
        finding, notes = static_review(sources)
        if finding:
            return dict(result, state="high", summary="静态检查未通过。" + finding, reason=finding)
    except Exception as error:  # noqa: BLE001 - isolate unexpected scanner failures
        return dict(result, summary=failure("静态检查", error))
    try:
        result["model"] = f"{provider.kind}/{provider.model}"
        reviews = provider.review([sources[name] for name in names])
        risks = {item["risk"] for item in reviews}
        state = "high" if "high" in risks else "uncertain" if "unknown" in risks else "passed"
        labels = {"none": "未发现风险", "low": "低", "medium": "中", "high": "高风险", "unknown": "无法确认安全性"}
        lines = [
            (item["risk"], f"{name}（{labels[item['risk']]}）{item['reason'].strip()}")
            for name, item in zip(names, reviews, strict=True)
        ]
        lines.sort(key=lambda row: ["high", "unknown", "medium", "low", "none"].index(row[0]))
        summary = "\n".join(line for _, line in lines)
        if notes:
            summary += "\n静态检查提示（已交模型判断）\n" + "\n".join(notes)
        # Only the displayed summary is bounded. Every decision above used every source.
        if len(summary.encode("utf-16-le")) > 7900:
            summary = summary[:1900] + "\n…报告过长，仅展示部分内容。"
        if state != "passed":
            result["reason"] = author_reason(lines)
        return dict(result, state=state, complete=True, summary=summary)
    except SourceTooLarge:
        return oversized(result)
    except REQUEST_ERRORS as error:
        return dict(result, **request_failure("模型调用或逐文件结果校验", error))


def submit_result(base, headers, payload):
    # Resend the same decision on a brief disconnect. The lease guards against
    # duplicate publication if the first response was lost after commit.
    delays = (2, 5)
    for attempt in range(len(delays) + 1):
        try:
            return post(base + "/result", headers, payload)
        except REQUEST_ERRORS as error:
            if attempt == len(delays) or not transient(error):
                raise
            delay = max(delays[attempt], retry_after(error))
            if delay > 15:
                raise  # Leave longer outages to lease recovery.
            time.sleep(delay)


def process(base, token):
    headers = {"X-Review-Token": token}
    job = post(base + "/claim", headers, {"protocol": 2})["job"]
    if job is None:
        return False
    stage = "读取后台审核配置"
    try:
        settings = post(base + "/settings", headers, {})
        if settings["revision"] != job["settings_revision"]:
            # The settings transaction has already requeued this lease.
            return True
        provider = Provider.from_settings(settings)
        stage = "读取或检查原包"
        archive = post(base + "/file", headers, job, binary=True)
        result = inspect(archive, job["sha256"], provider)
    except REQUEST_ERRORS as error:
        result = {
            "state": "error",
            "complete": False,
            "files": 0,
            "model": "未调用模型",
            **request_failure(stage, error),
        }
    saved = submit_result(base, headers, {**job, **result})
    status = result["state"]
    if saved.get("retry_at"):
        status = "等待重试 " + time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(saved["retry_at"]))
    detail = " · " + result["summary"] if result["state"] == "error" else ""
    print(f"版本 #{job['version_id']} · {status} · {result['files']} 个 Python 文件{detail}", flush=True)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true", help="处理至多一个任务后退出")
    parser.add_argument("--check", action="store_true", help="使用一行测试代码检查后台模型配置，不领取投稿")
    args = parser.parse_args()
    # uv --directory selects the trusted desktop checkout. No upload path is on sys.path.
    sys.path.insert(0, str(Path.cwd()))
    from src.workshop.package import (
        inspect_package,  # noqa: F401 - fail before taking a lease
    )

    if path := os.getenv("REVIEW_CONFIG"):
        config = json.loads(Path(path).read_text(encoding="utf-8-sig"))
        for key in ("WORKSHOP_URL", "REVIEW_TOKEN"):
            if key in config:
                os.environ[key] = config[key]
    token = os.environ.get("REVIEW_TOKEN", "")
    if len(token) < 32:
        parser.error("需要至少 32 位的 REVIEW_TOKEN")
    try:
        base = endpoint(os.environ["WORKSHOP_URL"]) + "/api/v1/reviewer"
    except (KeyError, ValueError) as error:
        parser.error(str(error))
    if args.check:
        try:
            settings = post(base + "/settings", {"X-Review-Token": token}, {})
            provider = Provider.from_settings(settings)
            provider.review(["value = 1\n"])
            print(f"配置版本 {settings['revision']} · {provider.kind}/{provider.model} · 响应校验通过")
            return 0
        except REQUEST_ERRORS as error:
            print(failure("模型连通性检查", error), file=sys.stderr)
            return 1
    print(f"审核服务 · {base} · 每次从管理中心读取模型配置", flush=True)
    while True:
        try:
            worked = process(base, token)
            if heartbeat := os.getenv("REVIEW_HEARTBEAT"):
                Path(heartbeat).touch()
        except REQUEST_ERRORS as error:
            print(failure("领取或提交任务", error), file=sys.stderr, flush=True)
            if args.once:
                return 1
            worked = False
        if args.once:
            return 0
        if not worked:
            time.sleep(30)


if __name__ == "__main__":
    raise SystemExit(main())
