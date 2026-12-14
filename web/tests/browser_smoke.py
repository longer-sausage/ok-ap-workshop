"""Browser smoke test of the built SPA. Uses local fixtures and never contacts GitHub.

Run npm run build, then run this file with Python, playwright, cryptography and
a Playwright Chromium installation. Set PLAYWRIGHT_EXECUTABLE_PATH to select a
local Chromium binary and WORKSHOP_SCREENSHOTS to keep screenshots.
"""

import base64
import hashlib
import io
import json
import mimetypes
import os
import pathlib
import urllib.parse as up
import zipfile
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from playwright.sync_api import expect, sync_playwright

key = Ed25519PrivateKey.generate()
web = pathlib.Path(__file__).resolve().parents[1]


class Static(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(web / "dist"), **kwargs)

    def do_GET(self):
        if (
            not up.urlparse(self.path).path.startswith("/assets/")
            and not pathlib.Path(self.translate_path(self.path)).is_file()
        ):
            self.path = "/index.html"
        super().do_GET()

    def end_headers(self):
        self.send_header(
            "Content-Security-Policy",
            (web / "dist/_headers")
            .read_text()
            .split("Content-Security-Policy: ")[1]
            .splitlines()[0],
        )
        super().end_headers()

    def log_message(self, *args):
        pass


@contextmanager
def preview():
    mimetypes.add_type("text/javascript", ".js")
    assert (web / "dist/index.html").is_file(), "Run npm run build first"
    with ThreadingHTTPServer(("127.0.0.1", 0), Static) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield "http://127.0.0.1:" + str(server.server_port)
        finally:
            server.shutdown()
            thread.join()


def b64(x):
    return base64.b64encode(x).decode()


me = dict(id=1, login="Tester", avatar_url="/mascot.webp", admin=True)
manifest = dict(
    schema_version=1,
    api_version=1,
    type="combat",
    name="星临自动轮换",
    version="1.1.0",
    tags=["日常"],
    description="适合日常探索的三人队伍",
    requires=dict(characters=["Starborn"]),
)


def pack(m, code='print("v2")', meta=True, multi=False, extra=None):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(m))
        if meta:
            z.writestr("meta.py", code)
        z.writestr("src/info.md", "<b>plain</b>")
        if m["type"] == "patrol":
            if multi:
                z.writestr("patrol.json", json.dumps(dict(
                    version=1,
                    name="跨区巡游",
                    subroutes=[
                        dict(name="南岸", area=200000, waypoint=2000001, points=[dict(x=0, z=0, height=-6)]),
                        dict(name="北坡", area=200001, waypoint=2000011, points=[dict(x=10, z=20, height=5)]),
                    ],
                )))
            else:
                z.writestr("patrol.json", json.dumps(dict(
                    version=1, name="巡游", area=200000, waypoint=2000001, points=[dict(x=0, z=0, height=-6)]
                )))
        if m["type"] == "route":
            if multi:
                z.writestr(
                    "route.json",
                    json.dumps(dict(
                        version=3,
                        type="daily",
                        name="联程路线",
                        subroutes=[
                            dict(id="0001", name="晨曦村", area=1, waypoint=1),
                            dict(id="0002", name="风岬灯塔", area=2, waypoint=2),
                        ],
                    )),
                )
                z.writestr("subroutes/0001/0001.jsonl", "{}")
                z.writestr("subroutes/0002/0001.jsonl", "{}")
            else:
                z.writestr(
                    "route.json",
                    json.dumps(dict(version=3, type="daily", area=1, waypoint=1)),
                )
                z.writestr("0001.jsonl", "{}")
        for name, data in (extra or {}).items():
            z.writestr(name, data)
    return buf.getvalue()


old = {**manifest, "version": "1.0.0"}
files = {2: pack(manifest), 1: pack(old, 'print("v1")')}
versions = [
    dict(
        id=i,
        work_id=1,
        version=m["version"],
        status="pending" if i == 2 else "published",
        manifest=m,
        sha256=hashlib.sha256(files[i]).hexdigest(),
        file_size=len(files[i]),
        created_at="2026-12-01",
        reason="",
        cover_url=None,
        author="Tester",
        author_id=1,
        name=m["name"],
        type="combat",
    )
    for i, m in [(2, manifest), (1, old)]
]
work = {
    **versions[0],
    **manifest,
    "id": 1,
    "version_id": 2,
    "downloads": 120,
    "likes": 15,
    "rating": 4.8,
    "ratings": 11,
    "updated_at": "2026-12-01",
    "avatar_url": "/mascot.webp",
    "liked": False,
    "favorited": False,
    "subscribed": False,
    "my_rating": 0,
}
multi_route_manifest = {
    **manifest,
    "type": "route",
    "name": "风岬晨曦 · 沿岸采集",
    "version": "1.0.0",
    "description": "沿海岸线收集常用材料",
    "route": dict(
        area=1,
        area_name="夏露露村、风岬",
        waypoint=1,
        waypoint_name="南门传送点",
        segments=2,
        length_m=320,
        flying=False,
        subroutes=[
            dict(name="晨曦村", area=1, area_name="夏露露村", waypoint=1, waypoint_name="南门传送点", segments=1, length_m=120),
            dict(name="风岬灯塔", area=2, area_name="风岬", waypoint=2, waypoint_name="灯塔传送点", segments=1, length_m=200),
        ],
    ),
}
original_cover = (web / "dist/valley.webp").read_bytes()
other_zip = files[3] = pack(multi_route_manifest, multi=True, extra={"cover.webp": original_cover})
other_version = dict(
    id=3,
    work_id=2,
    version="1.0.0",
    status="published",
    manifest=multi_route_manifest,
    sha256=hashlib.sha256(other_zip).hexdigest(),
    file_size=len(other_zip),
    created_at="2026-12-01",
    reason="",
    cover_url="/valley.webp",
    author="Tester",
    author_id=1,
    name=multi_route_manifest["name"],
    type="route",
)
other = {
    **work,
    "id": 2,
    "version_id": 3,
    "version": multi_route_manifest["version"],
    "manifest": multi_route_manifest,
    "name": "风岬晨曦 · 沿岸采集",
    "status": "published",
    "type": "route",
    "cover_url": "/valley.webp",
    "description": "沿海岸线收集常用材料",
}


def pageitems(items):
    return dict(items=items, total=len(items), page=1, limit=24)


guest = True
empty = False
bad_signature = False
actions = []
errors = []
comments = []
reads = []
many_covers = False
cover_batches = []
review_report = dict(state="retry_wait", model="gemini/test", can_retry=0, files=1,
                     updated_at="2026-12-01", summary="HTTP 503", attempts=1, max_attempts=3,
                     retry_at=1796083260)
ai_settings = dict(revision=1, provider="gemini", base_url="https://example.org/v1beta",
                   model="test-model", prompt="审核所有 Python 源码", default_prompt="默认审核提示词",
                   updated_at=None, has_key=True, service_enabled=True, encryption_ready=True,
                   defaults=dict(gemini="https://example.org/v1beta", claude="https://example.org/v1",
                                 openai="https://example.org/v1", responses="https://example.org/v1"))


def route(r):
    req = r.request
    url = up.urlparse(req.url)
    p = url.path.removeprefix("/api/v1")
    if req.method == "GET":
        reads.append(p)
    if req.method != "GET":
        actions.append(p)
        if req.headers.get("content-type") == "application/zip":
            with zipfile.ZipFile(io.BytesIO(req.post_data_buffer)) as z:
                assert "meta.py" in z.namelist()
                m = json.loads(z.read("manifest.json"))
                print("Posted", m["type"], m["version"])
            return r.fulfill(json=other_version if p == "/works/2/versions" else versions[0])
        body = req.post_data_json or {}
        if p == "/me/rejections/2/read":
            me.pop("rejection")
            return r.fulfill(json=me)
        if p == "/admin/ai-settings":
            assert body["api_key"] == "new-test-key"
            assert body["provider"] == "claude" and body["prompt"] == "默认审核提示词"
            ai_settings.update({k: body[k] for k in ("base_url", "provider", "model", "prompt")}, revision=2)
            return r.fulfill(json=ai_settings)
        if p.endswith("/comments"):
            comments.insert(
                0,
                dict(
                    id=9,
                    author="Tester",
                    author_id=1,
                    body=body["body"],
                    created_at="2026-12-01",
                ),
            )
        if p.endswith("/approve") and p.startswith("/admin"):
            assert body["sha256"] == versions[0]["sha256"]
        if p.endswith("/like"):
            work["liked"] = True
        return r.fulfill(json={"ok": True, "reaction": {"liked": work["liked"]}})
    if p == "/me":
        data = {"user": None} if guest else me
    elif p == "/config":
        data = {
            "api_version": 1,
            "public_key": b64(key.public_key().public_bytes_raw()),
        }
    elif p == "/works":
        data = pageitems(
            []
            if empty
            else [
                work,
                other,
                {**work, "id": 3, "name": "星原日常 · 快速轮换", "status": "published"},
            ]
        )
        data.update(viewer=None if guest else me, tags=["日常", "采集"])
        if many_covers:
            data.update(items=[dict(other, id=i, version_id=i, cover_url=f"/api/v1/versions/{i}/cover")
                               for i in range(10, 34)], total=24)
    elif p == "/covers":
        ids = [int(x) for x in up.parse_qs(url.query)["ids"][0].split(",")]
        cover_batches.append(ids)
        data = {"items": [dict(id=i, type="image/webp", data=b64((web / "dist/mascot.webp").read_bytes()))
                          for i in ids]}
    elif p.endswith("/cover"):
        cover_batches.append([int(p.split("/")[2])])
        return r.fulfill(body=(web / "dist/mascot.webp").read_bytes(), content_type="image/webp",
                         headers={"Cache-Control": "public, max-age=31536000, immutable"})
    elif p == "/tags":
        data = {"items": ["日常", "采集"]}
    elif p == "/works/1":
        data = dict(work, viewer=None if guest else me, versions=versions,
                    public_key=b64(key.public_key().public_bytes_raw()))
    elif p == "/works/2":
        data = dict(other, viewer=None if guest else me, versions=[other_version],
                    public_key=b64(key.public_key().public_bytes_raw()))
    elif p == "/works/1/versions":
        data = {"items": versions}
    elif p == "/works/1/comments":
        data = pageitems(comments)
    elif p == "/works/1/download":
        v = versions[1]
        msg = "\n".join(
            str(x)
            for x in [
                "ok-ap-v1",
                1,
                1,
                "combat",
                v["version"],
                v["sha256"],
                v["file_size"],
            ]
        )
        data = {
            **v,
            "version_id": 1,
            "url": "/api/v1/versions/1/file",
            "signature": b64(key.sign(b"invalid" if bad_signature else msg.encode())),
        }
        assert up.parse_qs(url.query)["format"] == ["zip"]
        data["public_key"] = b64(key.public_key().public_bytes_raw())
        return r.fulfill(body=files[1], content_type="application/zip",
                         headers={"X-Workshop-Release": json.dumps(data)})
    elif p.endswith("/file"):
        return r.fulfill(
            body=files[int(p.split("/")[2])], content_type="application/zip"
        )
    elif p == "/admin/ai-settings":
        data = ai_settings
    elif p == "/admin/reviews":
        data = pageitems([{**v, "ai_state": review_report["state"]} for v in versions[:1]])
    elif p == "/admin/ai-reviews/2":
        data = dict(enabled=True, report=review_report)
    elif p == "/admin/reports":
        data = pageitems(
            [
                dict(
                    id=1,
                    work_id=1,
                    comment_id=9,
                    comment_author="Tester",
                    comment_author_id=1,
                    comment_body="测试讨论",
                    comment_deleted=False,
                    author="Tester",
                    reason="测试",
                    status="open",
                    created_at="2026-12-01",
                )
            ]
        )
    elif p == "/admin/audit":
        data = pageitems(
            [
                dict(
                    id=1,
                    actor="Tester",
                    action="approve",
                    target="v1",
                    reason="测试",
                    created_at="2026-12-01",
                )
            ]
        )
    else:
        raise ValueError(p)
    r.fulfill(json=data)


with preview() as base, sync_playwright() as pw:
    b = pw.chromium.launch(executable_path=os.getenv("PLAYWRIGHT_EXECUTABLE_PATH"))
    page = b.new_page(viewport={"width": 1440, "height": 960})
    page.set_default_timeout(4500)
    page.route(
        "**/*",
        lambda r: r.continue_() if r.request.url.startswith(base + "/") else r.abort(),
    )
    page.route("**/api/v1/**", route)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

    def go(path):
        page.goto(base + path)

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def link(name):
        return page.get_by_role("link", name=name, exact=True)

    def snap(name):
        if os.getenv("WORKSHOP_SCREENSHOTS"):
            page.screenshot(
                path=os.path.join(
                    os.environ["WORKSHOP_SCREENSHOTS"], "okap-" + name + ".png"
                ),
                full_page=True,
            )
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), name

    go("/")
    page.locator(".work-card").first.wait_for()
    assert reads == ["/works"], reads
    snap("home")
    print("guest OK")
    page.set_viewport_size({"width": 390, "height": 844})
    snap("phone")
    page.get_by_role("searchbox").fill("AP-1")
    button("搜索").click()
    page.wait_for_url("**/w/1")
    empty = True
    go("/")
    page.locator(".empty").wait_for()
    snap("empty")
    go("/publish")
    expect(link("使用 GitHub 登录")).to_have_attribute(
        "href", "/api/v1/auth/github?next=%2Fpublish"
    )
    guest = False
    empty = False
    go("/device?code=ABCD1234")
    expect(button("确认授权")).to_be_disabled()
    page.get_by_role("checkbox").check()
    button("确认授权").click()
    page.get_by_text("设备已授权").wait_for()
    print("device OK")
    go("/w/1")
    button("点赞 15").click()
    expect(button("已点赞 15")).to_be_visible()
    button("收藏").click()
    button("订阅").click()
    button("4 星").click()
    button("举报").click()
    page.locator("dialog textarea").fill("测试")
    button("提交举报").click()
    link("讨论").click()
    page.locator("main textarea").fill("测试讨论")
    button("发表评论").click()
    page.get_by_text("测试讨论").wait_for()
    link("历史版本").click()
    bad_signature = True
    button("下载").click()
    expect(page.locator(".toast")).to_contain_text("签名验证失败")
    bad_signature = False
    with page.expect_download() as dl:
        button("下载").click()
    assert pathlib.Path(dl.value.path()).read_bytes() == files[1]
    snap("detail")
    go("/w/2")
    expect(page.locator(".facts")).to_contain_text("2 条")
    expect(page.locator(".subroutes")).to_contain_text("晨曦村")
    expect(page.locator(".subroutes")).to_contain_text("风岬灯塔")
    print("interact + signed download + subroutes detail OK")
    go("/admin")
    expect(page.get_by_text("临时故障，等待自动重试")).to_be_visible()
    link("查看与审核").click()
    expect(page.get_by_text("本轮已尝试 1 / 3 次")).to_contain_text("起可自动重试")
    expect(page.get_by_text("HTTP 503")).to_be_visible()
    expect(button("按当前规则重新审核")).to_have_count(0)
    snap("review-retry-mobile")
    reason = "meta.py 第 2 行涉及受限操作，请移除后再提交。"
    review_report.update(state="high", model="未调用模型", can_retry=0, attempts=2,
                         retry_at=None, summary="静态检查未通过。管理员报告。")
    versions[0].update(status="rejected", reason=reason)
    work.update(status="rejected", reason=reason)
    expect(page.locator(".detail-heading")).to_contain_text("已退回", timeout=15000)
    expect(page.get_by_text("静态检查未通过。管理员报告。")).to_be_visible()
    expect(button("通过审核")).to_have_count(0)
    expect(button("按当前规则重新审核")).to_have_count(0)
    me.update(admin=False)
    versions[0].update(status="pending", reason="")
    work.update(status="pending", reason="")
    go("/w/1?v=2")
    expect(page.locator(".detail-heading")).to_contain_text("待审核")
    versions[0].update(status="rejected", reason=reason)
    work.update(status="rejected", reason=reason)
    me.update(rejection={k: versions[0][k] for k in ("id", "work_id", "name", "version", "reason")})
    expect(page.locator(".detail-heading")).to_contain_text("已退回", timeout=20000)
    expect(page.locator(".rejection-notice")).to_contain_text(reason)
    go("/library/mine")
    expect(page.locator(".rejection-notice")).to_contain_text(reason)
    expect(page.locator(".card-reason")).to_contain_text(reason)
    snap("author-rejection-mobile")
    link("查看版本").click()
    page.wait_for_url("**/w/1?v=2")
    expect(page.locator(".detail-heading")).to_contain_text("已退回")
    expect(page.get_by_text("静态检查未通过。管理员报告。")).to_have_count(0)
    button("标记已读").click()
    expect(page.locator(".rejection-notice")).to_have_count(0)
    expect(page.get_by_text(reason, exact=False)).to_be_visible()
    snap("author-reason-mobile")
    print("automatic rejection + private author notice OK")
    me.update(admin=True)
    versions[0].update(status="pending", reason="")
    work.update(status="pending", reason="")
    review_report.update(state="error", can_retry=1, summary="模型调用失败（HTTP 503）。")
    go("/admin/review/1/2")
    button("按当前规则重新审核").click()
    expect(page.locator("dialog")).to_contain_text("自动签名并公开发布")
    expect(page.locator("dialog")).to_contain_text("直接退回并告知作者原因")
    button("取消").click()
    page.locator(".source-text .added").wait_for()
    snap("review-mobile")
    page.set_viewport_size({"width": 1440, "height": 960})
    snap("review")
    expect(button("通过审核")).to_be_disabled()
    page.get_by_role("checkbox").check()
    button("通过审核").click()
    page.locator("dialog .primary").click()
    link("举报处理").click()
    expect(button("删除评论")).to_be_visible()
    button("标记已处理").click()
    page.locator("dialog textarea").fill("已处理")
    page.locator("dialog .primary").click()
    link("操作记录").click()
    page.get_by_text("Tester · approve").wait_for()
    link("AI 审核设置").click()
    expect(page.get_by_label("API 密钥", exact=True)).to_have_value("")
    snap("ai-settings")
    page.get_by_label("接口格式").select_option("claude")
    expect(page.get_by_label("API 基础地址")).to_have_value("https://example.org/v1")
    page.get_by_label("模型名称").fill("new-test-model")
    page.get_by_label("API 密钥", exact=True).fill("new-test-key")
    button("恢复默认提示词").click()
    button("保存并生效").click()
    expect(page.get_by_label("API 密钥", exact=True)).to_have_value("")
    page.reload()
    expect(page.get_by_label("模型名称")).to_have_value("new-test-model")
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    snap("ai-settings-mobile")
    page.set_viewport_size({"width": 1440, "height": 960})
    print("admin review + diff + report OK")
    go("/publish/1")
    expect(page.get_by_placeholder("1.0.0")).to_have_value("1.1.1")
    with page.expect_download() as dl:
        button("保存为 ZIP").click()
    with zipfile.ZipFile(dl.value.path()) as z:
        assert json.loads(z.read("manifest.json"))["version"] == "1.1.1"
    button("提交审核").click()
    page.wait_for_url("**/w/1?v=2")

    def choose(data):
        page.locator("input[type=file]").first.set_input_files(
            {"name": "test.zip", "mimeType": "application/zip", "buffer": data}
        )

    go("/publish/2")
    expect(page.get_by_placeholder("1.0.0")).to_have_value("1.0.1")
    update = {**multi_route_manifest, "version": "1.1.0"}
    choose(pack(update, multi=True))
    expect(page.get_by_placeholder("1.0.0")).to_have_value("1.1.0")
    with page.expect_download() as dl:
        button("保存为 ZIP").click()
    with zipfile.ZipFile(dl.value.path()) as z:
        assert z.read("cover.webp") == original_cover
    auto = {**update, "version": "1.2.0", "route": {**update["route"], "auto_cover": True}}
    map_cover = (web / "dist/mascot.webp").read_bytes()
    choose(pack(auto, multi=True, extra={"cover.webp": map_cover}))
    expect(page.get_by_placeholder("1.0.0")).to_have_value("1.2.0")
    with page.expect_download() as dl:
        button("保存为 ZIP").click()
    with zipfile.ZipFile(dl.value.path()) as z:
        assert z.read("cover.webp") == original_cover
        assert "auto_cover" not in json.loads(z.read("manifest.json"))["route"]
    button("使用包内封面").click()
    with page.expect_download() as dl:
        button("保存为 ZIP").click()
    with zipfile.ZipFile(dl.value.path()) as z:
        assert z.read("cover.webp") == map_cover
        assert json.loads(z.read("manifest.json"))["route"]["auto_cover"] is True
    button("移除").click()
    with page.expect_download() as dl:
        button("保存为 ZIP").click()
    with zipfile.ZipFile(dl.value.path()) as z:
        assert "cover.webp" not in z.namelist()
        assert "auto_cover" not in json.loads(z.read("manifest.json"))["route"]
    page.locator('input[accept="image/png,image/webp"]').set_input_files(
        {"name": "custom.webp", "mimeType": "image/webp", "buffer": original_cover}
    )
    expect(page.get_by_alt_text("作品封面预览")).to_be_visible()
    with page.expect_request("**/api/v1/works/2/versions") as post:
        button("提交审核").click()
    with zipfile.ZipFile(io.BytesIO(post.value.post_data_buffer)) as z:
        assert z.read("cover.webp") == original_cover
        assert "auto_cover" not in json.loads(z.read("manifest.json"))["route"]
    page.wait_for_url("**/w/2?v=3")
    print("custom cover retention, map selection, removal and replacement submission OK")
    go("/publish")
    choose(pack(manifest, meta=False))
    expect(page.locator(".error")).to_contain_text("meta.py")
    choose(pack({**manifest, "type": "patrol"}))
    expect(page.locator(".drop")).to_contain_text("巡游")
    with page.expect_download() as dl:
        button("保存为 ZIP").click()
    with zipfile.ZipFile(dl.value.path()) as z:
        assert json.loads(z.read("manifest.json"))["type"] == "patrol"
        assert json.loads(z.read("patrol.json"))["points"][0]["height"] == -6
    choose(pack({**manifest, "type": "patrol"}, multi=True))
    expect(page.locator(".drop")).to_contain_text("巡游")
    with page.expect_download() as dl:
        button("保存为 ZIP").click()
    with zipfile.ZipFile(dl.value.path()) as z:
        assert len(json.loads(z.read("patrol.json"))["subroutes"]) == 2
    choose(pack({**manifest, "type": "route"}, multi=True, extra={"0001.jsonl": "{}"}))
    expect(page.locator(".error")).to_contain_text("未登记的路线分段文件")
    choose(pack({**manifest, "type": "route"}, multi=True))
    expect(page.locator(".drop")).to_contain_text("路线")
    with page.expect_download() as dl:
        button("保存为 ZIP").click()
    with zipfile.ZipFile(dl.value.path()) as z:
        assert "subroutes/0002/0001.jsonl" in z.namelist()
    choose(pack({**manifest, "type": "route"}))
    expect(page.locator(".drop")).to_contain_text("路线")
    button("提交审核").wait_for()
    snap("editor")
    button("提交审核").click()
    page.wait_for_url("**/w/1?v=2")
    print("upload + edit + missing meta validation OK")
    assert set(actions) == {
        "/auth/device/approve",
        "/me/rejections/2/read",
        "/works/1/like",
        "/works/1/favorite",
        "/works/1/subscribe",
        "/works/1/rating",
        "/works/1/report",
        "/works/1/comments",
        "/admin/versions/2/approve",
        "/admin/reports/1/resolve",
        "/admin/ai-settings",
        "/works/1/versions",
        "/works/2/versions",
        "/works",
    }
    many_covers = True
    page.set_viewport_size({"width": 1440, "height": 840})
    go("/")
    page.locator(".cover img").first.wait_for()
    page.wait_for_load_state("networkidle")
    assert page.evaluate("document.querySelector('.cover img').naturalWidth > 0")
    assert page.evaluate("async () => (await (await caches.open('workshop-public-covers-v1')).keys()).length >= 3")
    assert any(len(group) > 1 for group in cover_batches), cover_batches
    assert not any(33 in group for group in cover_batches)
    page.locator(".work-card").last.scroll_into_view_if_needed()
    page.locator(".work-card").last.locator(".cover img").wait_for()
    assert any(33 in group for group in cover_batches)
    page.evaluate("window.scrollTo(0,0)")
    page.wait_for_load_state("networkidle")
    cover_batches.clear()
    reads.clear()
    go("/")
    page.locator(".cover img").first.wait_for()
    page.wait_for_load_state("networkidle")
    assert page.evaluate("document.querySelector('.cover img').naturalWidth > 0")
    assert reads == ["/works"], reads
    assert not cover_batches
    print("visible cover batching, scrolling and persistent cache OK")
    assert not errors, errors
    b.close()
