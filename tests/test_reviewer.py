"""Run with the desktop checkout as the working directory and its locked uv environment."""

import hashlib
import http.client
import json
import ssl
import sys
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError, URLError
from zipfile import ZipFile

sys.path[:0] = [str(Path(__file__).resolve().parents[1] / "reviewer"), str(Path.cwd())]
from providers import Provider, endpoint
from review import inspect, process, submit_result

META = 'from src.combat import DefaultScheduler\nMETA = {"scheduler": DefaultScheduler, "chars": [None]*3}'
HELPER = 'raise RuntimeError("must never run")'
SECRET = "not-for-model"


def pack(helper=HELPER):
    buf = BytesIO()
    with ZipFile(buf, "w") as z:
        z.writestr(
            "manifest.json",
            json.dumps(
                {
                    "schema_version": 1,
                    "api_version": 1,
                    "name": SECRET,
                    "type": "combat",
                    "version": "1.0.0",
                    "description": SECRET,
                }
            ),
        )
        z.writestr(f"{SECRET}/extra.PY", helper)
        z.writestr("meta.py", META)
        z.writestr("notes.md", SECRET)
        z.writestr("data.json", json.dumps(SECRET))
    return buf.getvalue()


def report(*risks):
    return json.dumps({"reviews": [{"index": i, "risk": r, "reason": "说明"} for i, r in enumerate(risks, 1)]})


def model(kind="gemini"):
    return Provider(kind, "https://example.org/custom", "test", "model-only", "自定义审核规则")


def check(data, provider=None):
    return inspect(data, hashlib.sha256(data).hexdigest(), provider or model())


class ReviewerTest(unittest.TestCase):
    def test_patrol_uses_only_the_review_image_modules_and_never_imports_user_code(self):
        from src.workshop.package import build_package, suggest_manifest

        source = 'raise RuntimeError("must never run")\nfrom src.patrol import PatrolScheduler\nMETA = {"scheduler": PatrolScheduler}'
        with TemporaryDirectory() as directory:
            folder = Path(directory)
            (folder / "meta.py").write_bytes(source.encode())
            (folder / "patrol.json").write_text(json.dumps({
                "version": 1, "name": SECRET, "area": 101000, "waypoint": 1010010,
                "points": [{"x": 640, "z": 1108, "height": -3}],
            }), encoding="utf-8")
            archive = build_package(folder, suggest_manifest(folder, "patrol"))
        with patch.object(Provider, "review", return_value=[{"risk": "low", "reason": "ok"}]) as review:
            result = check(archive)
        self.assertEqual(result["state"], "passed", result)
        review.assert_called_once_with([source])

    def test_same_process_reads_all_five_settings_on_each_job(self):
        archive = pack()
        sha = hashlib.sha256(archive).hexdigest()
        results = []
        calls = []

        def workshop(url, headers, payload, **kwargs):
            self.assertEqual(headers, {"X-Review-Token": "private-service-token"})
            revision = len(results) + 1
            if url.endswith("/claim"):
                return {
                    "job": {
                        "version_id": revision,
                        "sha256": sha,
                        "lease": "lease",
                        "settings_revision": revision,
                    }
                }
            if url.endswith("/settings"):
                return {
                    "revision": revision,
                    "provider": ["gemini", "claude"][revision - 1],
                    "base_url": f"https://host{revision}.test",
                    "model": f"model-{revision}",
                    "api_key": f"key-{revision}",
                    "prompt": f"policy-{revision}",
                }
            if url.endswith("/file"):
                return archive
            self.assertTrue(url.endswith("/result"))
            self.assertNotIn("key-", json.dumps(payload))
            results.append(payload)
            return {"ok": True}

        def provider(url, headers, body, *, timeout):
            self.assertEqual(timeout, 240)
            calls.append((url, headers, body))
            if len(calls) == 1:
                return {
                    "candidates": [
                        {"finishReason": "STOP", "content": {"parts": [{"text": report("low", "low")}]}}
                    ]
                }
            return {"stop_reason": "end_turn", "content": [{"type": "text", "text": report("high", "low")}]}

        with patch("review.post", side_effect=workshop), patch("providers.post", side_effect=provider):
            for _ in range(2):
                self.assertTrue(process("https://workshop.test", "private-service-token"))
        self.assertEqual([r["state"] for r in results], ["passed", "high"])
        self.assertEqual(calls[0][0], "https://host1.test/models/model-1:generateContent")
        self.assertEqual(calls[0][1]["x-goog-api-key"], "key-1")
        self.assertIn("policy-1", calls[0][2]["systemInstruction"]["parts"][0]["text"])
        self.assertEqual(calls[1][0], "https://host2.test/messages")
        self.assertEqual(calls[1][1]["x-api-key"], "key-2")
        self.assertEqual(calls[1][2]["model"], "model-2")
        self.assertIn("policy-2", calls[1][2]["system"])
        self.assertNotIn("policy-1", calls[1][2]["system"])

    def test_protocols_only_send_source(self):
        text = report("low", "medium")
        for kind, path, header, response in [
            (
                "gemini",
                "/models/test:generateContent",
                "x-goog-api-key",
                {"candidates": [{"finishReason": "STOP", "content": {"parts": [{"text": text}]}}]},
            ),
            (
                "claude",
                "/messages",
                "x-api-key",
                {"stop_reason": "end_turn", "content": [{"type": "text", "text": text}]},
            ),
            (
                "openai",
                "/chat/completions",
                "Authorization",
                {"choices": [{"finish_reason": "stop", "message": {"content": text}}]},
            ),
            (
                "responses",
                "/responses",
                "Authorization",
                {
                    "status": "completed",
                    "output": [
                        {
                            "type": "message",
                            "status": "completed",
                            "content": [{"type": "output_text", "text": text}],
                        }
                    ],
                },
            ),
        ]:
            with self.subTest(kind=kind), patch("providers.post", return_value=response) as send:
                result = check(pack(), model(kind))
                self.assertEqual(result["state"], "passed", result)
                self.assertTrue(result["complete"])
                url, headers, data = send.call_args.args
                self.assertEqual(url, "https://example.org/custom" + path)
                self.assertIn("model-only", headers[header])
                self.assertNotIn(SECRET, json.dumps(data))
                if kind == "gemini":
                    payload = data["contents"][0]["parts"][0]["text"]
                elif kind == "responses":
                    payload = data["input"]
                else:
                    payload = data["messages"][-1]["content"]
                self.assertEqual(json.loads(payload), [META, HELPER])

    def test_retry_only_transient_failures_and_keep_reports_private(self):
        def http_error(code, hint=""):
            return HTTPError(SECRET, code, SECRET, {"Retry-After": hint}, None)

        archive = pack()
        for error, delay in [
            (TimeoutError(SECRET), 0),
            (URLError(SECRET), 0),
            (http.client.RemoteDisconnected(SECRET), 0),
            (http_error(503, "180"), 180),
            (http_error(429, "Thu, 01 Jan 1970 00:05:00 GMT"), 200),
            (http_error(408, SECRET), 0),
            (http_error(502, "86400"), 3600),
            (http_error(401), None),
            (http_error(400), None),
            (URLError(ssl.SSLCertVerificationError(SECRET)), None),
            (ValueError(SECRET), None),
        ]:
            with self.subTest(error=error), patch.object(Provider, "generate", side_effect=error), patch(
                "review.time.time", return_value=100
            ):
                result = check(archive)
                self.assertEqual(result["state"], "error")
                self.assertFalse(result["complete"])
                self.assertEqual(result.get("retryable", False), delay is not None)
                self.assertEqual(result.get("retry_after"), delay)
                self.assertNotIn(SECRET, json.dumps(result))

    def test_result_disconnect_resends_same_decision_and_stops_on_stale_lease(self):
        payload = {"lease": "one", "state": "passed"}
        stale = HTTPError("url", 409, "stale", {}, None)
        with patch("review.time.sleep") as sleep, patch(
            "review.post", side_effect=[http.client.RemoteDisconnected(), stale]
        ) as send:
            with self.assertRaises(HTTPError):
                submit_result("base", {}, payload)
            sleep.assert_called_once_with(2)
            self.assertEqual(send.call_count, 2)
            self.assertEqual(send.call_args_list[0], send.call_args_list[1])
        with patch("review.time.sleep"), patch("review.post", side_effect=TimeoutError) as send:
            with self.assertRaises(TimeoutError):
                submit_result("base", {}, payload)
            self.assertEqual(send.call_count, 3)

    def test_multi_subroute_patrol_and_route_only_send_code(self):
        from src.data.game_map import map_catalog
        from src.patrol.store import PatrolPoint, PatrolStore
        from src.route.store import RoutePose, RouteStore
        from src.workshop import package

        with (
            TemporaryDirectory() as tmp,
            patch.object(Provider, "generate", return_value=report("none")) as generate,
        ):
            root = Path(tmp)
            pstore = PatrolStore(root / "patrols")
            p1 = pstore.create(SECRET + "-1", 100000, 1000003)
            p1 = pstore.update(p1, points=(PatrolPoint(p1.origin[0] + 10, p1.origin[1]),))
            p2 = pstore.create(SECRET + "-2", 200000, 2000001)
            p2 = pstore.update(p2, points=(PatrolPoint(p2.origin[0] + 12, p2.origin[1]),))
            merged_patrol = pstore.merge(SECRET, [p1.directory.name, p2.directory.name])
            patrol_zip = package.build_package(
                merged_patrol.directory, package.suggest_manifest(merged_patrol.directory, "patrol")
            )
            self.assertEqual(check(patrol_zip)["state"], "passed")
            patrol_details = package.inspect_package(patrol_zip)
            self.assertEqual(len(patrol_details["manifest"]["route"]["subroutes"]), 2)
            self.assertEqual(json.loads(generate.call_args.args[0]), [patrol_details["sources"]["meta.py"]])

            rstore = RouteStore(root / "routes")
            a1, a2 = map_catalog()[100000], map_catalog()[200000]
            w1, w2 = a1.waypoint(1000003), a2.waypoint(2000001)
            r1 = rstore.create(SECRET + "-r1", a1, w1, w1.spawn_xz, type_id="shiny")
            r1 = rstore.save_segment(r1, 0, [RoutePose(r1.origin, False), RoutePose((r1.origin[0] + 15, r1.origin[1]), False)])
            r2 = rstore.create(SECRET + "-r2", a2, w2, w2.spawn_xz, type_id="shiny")
            r2 = rstore.save_segment(r2, 0, [RoutePose(r2.origin, False), RoutePose((r2.origin[0] + 20, r2.origin[1]), False)])
            merged_route = rstore.merge(SECRET, [r1.directory.name, r2.directory.name], type_id="shiny")
            route_zip = package.build_package(
                merged_route.directory, package.suggest_manifest(merged_route.directory, "route")
            )
            self.assertEqual(check(route_zip)["state"], "passed")
            route_details = package.inspect_package(route_zip)
            self.assertEqual(len(route_details["manifest"]["route"]["subroutes"]), 2)
            self.assertEqual(json.loads(generate.call_args.args[0]), [route_details["sources"]["meta.py"]])

    def test_real_route_with_cover_only_sends_code(self):
        from src.data.game_map import map_catalog
        from src.route.store import RoutePose, RouteStore
        from src.workshop import package

        with (
            TemporaryDirectory() as tmp,
            patch.object(Provider, "generate", return_value=report("none")) as generate,
        ):
            area = map_catalog()[100000]
            waypoint = area.waypoint(1000003)
            store = RouteStore(Path(tmp) / "routes")
            route = store.create(SECRET, area, waypoint, waypoint.spawn_xz, type_id="shiny")
            x, z = route.origin
            store.save_segment(route, 0, [RoutePose((x, z), False), RoutePose((x + 23, z), False)])
            data = package.build_package(route.directory, package.suggest_manifest(route.directory, "route"))
            self.assertEqual(check(data)["state"], "passed")
            sources = package.inspect_package(data)["sources"]
            self.assertEqual(json.loads(generate.call_args.args[0]), [sources["meta.py"]])

    def test_blocking_and_integrity_before_any_model_request(self):
        with patch.object(Provider, "generate") as generate:
            mismatch = inspect(pack(), "0" * 64, model())
            self.assertEqual(mismatch["state"], "error")
            self.assertNotIn("reason", mismatch)
            for archive, state, hint in [
                (pack("invalid ("), "uncertain", "extra.PY 第 1 行"),
                (pack("from os import system as launch\nlaunch('whoami')"), "high", "os.system"),
                (pack("x = eval"), "high", "eval"),
                (pack("#" + "a" * 200000), "uncertain", "192 KiB"),
                (pack("#" + '"' * 100000), "uncertain", "192 KiB"),  # only the JSON encoding exceeds the limit
                (b"bad zip", "uncertain", "ZIP"),
            ]:
                with self.subTest(hint=hint):
                    result = check(archive)
                    self.assertEqual(result["state"], state)
                    self.assertIn(hint, result["reason"])
                    self.assertNotIn("人工", result["reason"])
                    self.assertNotIn("whoami", result["reason"])
                    self.assertNotIn("invalid (", result["reason"])
                    self.assertEqual(result["model"], "未调用模型")
                    self.assertFalse(result["complete"])
            generate.assert_not_called()

    def test_host_or_scanner_failure_is_not_a_rejection(self):
        for target, error in [
            ("src.workshop.package.inspect_package", OSError(SECRET)),
            ("src.workshop.package.inspect_package", ImportError(SECRET)),
            ("review.static_review", ValueError(SECRET)),
        ]:
            with self.subTest(target=target), patch(target, side_effect=error):
                result = check(pack())
                self.assertEqual(result["state"], "error")
                self.assertNotIn("reason", result)
                self.assertNotIn(SECRET, result["summary"])

        with patch("src.workshop.package.inspect_package", side_effect=OSError("image file is truncated")):
            damaged = check(pack())
            self.assertEqual(damaged["state"], "uncertain")
            self.assertIn("图片", damaged["reason"])

    def test_only_blocking_findings_go_to_the_author(self):
        for risk in ("high", "unknown"):
            reviews = [
                {"index": 1, "risk": "low", "reason": "仅管理员可见"},
                {"index": 2, "risk": risk, "reason": "第 2 行未限制访问范围。"},
            ]
            with self.subTest(risk=risk), patch.object(Provider, "review", return_value=reviews):
                result = check(pack("import requests\nrequests.get(url)"))
                self.assertIn("仅管理员可见", result["summary"])
                self.assertIn("静态检查提示", result["summary"])
                self.assertIn("extra.PY", result["reason"])
                self.assertIn("第 2 行未限制访问范围。", result["reason"])
                self.assertNotIn("仅管理员可见", result["reason"])
                self.assertNotIn("静态检查提示", result["reason"])

        with patch.object(Provider, "review", return_value=[
            {"risk": "unknown", "reason": "🍃" * 300},
            {"risk": "high", "reason": "🍃" * 300},
        ]):
            reason = check(pack())["reason"]
            self.assertLessEqual(len(reason.encode("utf-16-le")), 2000)
            self.assertIn("高风险", reason.splitlines()[0])
            self.assertTrue(reason.endswith("…"))

    def test_regular_expressions_and_unrelated_methods_reach_the_model(self):
        for source in [
            "import re\npattern = re.compile('[0-9]+')",
            "import re as rx\npattern = rx.compile('HP')",
            "from re import compile\npattern = compile('HP')",
            "from re import compile as make_pattern\npattern = make_pattern('HP')",
            "import builtins\nsize = builtins.len('HP')",
            "def prepare(model):\n    model.eval()\n    return model.compile()",
        ]:
            with self.subTest(source=source), patch.object(Provider, "generate", return_value=report("none", "low")) as send:
                self.assertEqual(check(pack(source))["state"], "passed")
                self.assertEqual(json.loads(send.call_args.args[0]), [META, source])

    def test_game_input_is_decided_by_the_complete_model_report(self):
        source = (
            "import ctypes\n"
            "import win32gui\n"
            "u32 = ctypes.windll.user32\n"
            "if win32gui.GetForegroundWindow() and u32.GetAsyncKeyState(0x06) & 0x8000:\n"
            "    u32.mouse_event(0x0004, 0, 0, 0, 0)\n"
        )
        for risks, expected in [
            (("none", "medium"), "passed"),
            (("low", "high"), "high"),
            (("unknown", "low"), "uncertain"),
            (("low",), "error"),
        ]:
            with self.subTest(risks=risks), patch.object(Provider, "generate", return_value=report(*risks)) as send:
                result = check(pack(source))
                self.assertEqual(result["state"], expected, result)
                self.assertEqual(json.loads(send.call_args.args[0]), [META, source])
                if expected != "error":
                    self.assertIn("第 3 行使用 ctypes", result["summary"])
                    self.assertTrue(result["complete"])

    def test_context_dependent_libraries_reach_model(self):
        for source in [
            "from ctypes import windll as dll\nu = dll.user32\npos = u.GetCursorPos",
            "from ctypes import WinDLL as load\nu = load('USER32.dll')\nu.GetForegroundWindow()",
            "import ctypes.wintypes as wt\npoint = wt.POINT()",
            "import win32api as api\napi.GetAsyncKeyState(0x57)",
            "from importlib.resources import files\nimages = files('assets')",
            "import requests\nrequests.get(url)",
            "from urllib.request import urlopen\nurlopen(url)",
            "import subprocess\nflag = subprocess.CREATE_NO_WINDOW",
        ]:
            with self.subTest(source=source), patch.object(Provider, "generate", return_value=report("none", "low")) as send:
                self.assertEqual(check(pack(source))["state"], "passed")
                self.assertEqual(json.loads(send.call_args.args[0]), [META, source])

    def test_python_execution_and_aliases_still_block_before_model(self):
        for source in [
            "compile(text, 'file', 'exec')",
            "import builtins as b\nrun = b.compile",
            "import builtins\nb = builtins\nb.exec(text)",
            "from builtins import compile as build\nbuild(text, 'file', 'exec')",
            "from re import compile\nexec(compile('x').pattern)",
            "def regex():\n    from re import compile\n    return compile('x')\ndef other():\n    return compile(text, 'file', 'exec')",
            "def f(x=compile(text, 'file', 'exec')):\n    from re import compile",
            "if flag:\n    from builtins import compile as run\nelse:\n    from re import compile as run\nx = run",
            "import os as system\nsystem.remove(path)",
            "from pathlib import Path\nPath(path).unlink()",
            "import ctypes\nu = ctypes.windll.user32\nk = ctypes.windll.kernel32\nk.WriteProcessMemory(*args)",
            "from ctypes import WinDLL as load\nload(path)",
            "import ctypes as c\nc.windll.untrusted.run()",
            "import ctypes\ngetattr(ctypes.windll.kernel32, 'CreateRemoteThread')(*args)",
            "from win32api import ShellExecute as launch\nlaunch(*args)",
            "from subprocess import run as start\nstart(cmd)",
            "import winreg as reg\nreg.SetValueEx(*args)",
            "from pickle import loads as read\nread(data)",
        ]:
            with self.subTest(source=source), patch.object(Provider, "generate") as send:
                result = check(pack(source))
                self.assertEqual(result["state"], "high", result)
                self.assertEqual(result["model"], "未调用模型")
                send.assert_not_called()

    def test_fail_closed(self):
        cases = [
            (report("low", "high"), "high"),
            (report("unknown", "low"), "uncertain"),
            (report("low"), "error"),
            (report("none", "safe"), "error"),
            (report("low", "low").replace('"index": 2', '"index": 1'), "error"),
            ('{"reviews":[],"reviews":[]}', "error"),
            ("not JSON", "error"),
            ('{"approve":true}', "error"),
        ]
        for output, expected in cases:
            with self.subTest(output=output), patch.object(Provider, "generate", return_value=output):
                result = check(pack())
                self.assertEqual(result["state"], expected)
                self.assertEqual("reason" in result, expected != "error")
        with patch.object(Provider, "generate", side_effect=TimeoutError(SECRET)):
            result = check(pack())
            self.assertEqual(result["state"], "error")
            self.assertNotIn(SECRET, result["summary"])

    def test_incomplete_transport_is_never_accepted(self):
        text = report("low", "low")
        for kind, reply in [
            (
                "gemini",
                {"candidates": [{"finishReason": "MAX_TOKENS", "content": {"parts": [{"text": text}]}}]},
            ),
            ("claude", {"stop_reason": "max_tokens", "content": [{"type": "text", "text": text}]}),
            ("openai", {"choices": [{"finish_reason": "length", "message": {"content": text}}]}),
            (
                "responses",
                {
                    "status": "incomplete",
                    "output": [
                        {
                            "type": "message",
                            "status": "completed",
                            "content": [{"type": "output_text", "text": text}],
                        }
                    ],
                },
            ),
        ]:
            with self.subTest(kind=kind), patch("providers.post", return_value=reply):
                self.assertEqual(check(pack(), model(kind))["state"], "error")

    def test_endpoint_protection(self):
        for url in ["http://remote.test", "https://user:key@remote.test", "https://remote.test/?key=bad"]:
            with self.assertRaises(ValueError):
                endpoint(url)
        self.assertEqual(endpoint("http://127.0.0.1:1234/"), "http://127.0.0.1:1234")


if __name__ == "__main__":
    unittest.main()
