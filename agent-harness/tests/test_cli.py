from __future__ import annotations

import json

from click.testing import CliRunner

from cli_anything.ai_library.ai_library_backend import CommandResult
from cli_anything.ai_library.ai_library_cli import main


class FakeBackend:
    def __init__(self, calls, result):
        self.calls = calls
        self.result = result

    def search(self, query):
        self.calls.append(("search", query))
        return self.result

    def borrow(self, query, request_id):
        self.calls.append(("borrow", query, request_id))
        return self.result

    def return_book(self, query, request_id):
        self.calls.append(("return", query, request_id))
        return self.result

    def add(self, *, title, author, description, request_id):
        self.calls.append(("add", title, author, description, request_id))
        return self.result

    def chat(self, message, request_id):
        self.calls.append(("chat", message, request_id))
        return self.result


def make_obj(result, calls, base_url="http://env.example", request_id_factory=lambda: "generated-id"):
    def backend_factory(resolved_base_url, timeout_seconds):
        calls.append(("factory", resolved_base_url, timeout_seconds))
        return FakeBackend(calls, result)

    return {"backend_factory": backend_factory, "request_id_factory": request_id_factory, "base_url": base_url, "human": False}


def test_base_url_precedence(monkeypatch):
    runner = CliRunner()
    calls = []
    result = CommandResult(ok=True, data={"ok": True, "message": "x"}, human_message="x")
    obj = make_obj(result, calls)
    monkeypatch.setenv("AI_LIBRARY_URL", "http://env.example")

    out = runner.invoke(main, ["--base-url", "http://option.example", "search", "书"], obj=obj)

    assert out.exit_code == 0
    assert calls[0] == ("factory", "http://option.example", 30.0)


def test_search_outputs_json_envelope():
    runner = CliRunner()
    calls = []
    result = CommandResult(ok=True, data={"ok": True, "message": "找到 1 本相关书籍:", "books": []}, human_message="找到 1 本相关书籍:")
    out = runner.invoke(main, ["search", "认知心理学"], obj=make_obj(result, calls))

    assert out.exit_code == 0
    assert json.loads(out.output) == {"ok": True, "data": {"ok": True, "message": "找到 1 本相关书籍:", "books": []}}
    assert calls[1] == ("search", "认知心理学")


def test_borrow_injects_request_id_and_exact_title():
    runner = CliRunner()
    calls = []
    result = CommandResult(ok=True, data={"ok": True, "message": "已帮你借出《百年孤独》,记得按时归还。"}, request_id="generated-id", human_message="已帮你借出《百年孤独》,记得按时归还。")
    out = runner.invoke(main, ["borrow", "百年孤独"], obj=make_obj(result, calls))

    assert out.exit_code == 0
    assert json.loads(out.output) == {
        "ok": True,
        "requestId": "generated-id",
        "data": {"ok": True, "message": "已帮你借出《百年孤独》,记得按时归还。"},
    }
    assert calls[1] == ("borrow", "百年孤独", "generated-id")


def test_human_mode_prints_only_message():
    runner = CliRunner()
    calls = []
    result = CommandResult(ok=False, error={"code": "BOOK_NOT_FOUND", "message": "书架上没有找到「百年孤独」这本书。"}, request_id="generated-id", human_message="书架上没有找到「百年孤独」这本书。", exit_code=2)
    obj = make_obj(result, calls)
    obj["human"] = True

    out = runner.invoke(main, ["--human", "borrow", "百年孤独"], obj=obj)

    assert out.exit_code == 2
    assert out.output.strip() == "书架上没有找到「百年孤独」这本书。"


def test_business_errors_exit_two():
    runner = CliRunner()
    calls = []
    result = CommandResult(ok=False, error={"code": "BOOK_UNAVAILABLE", "message": "《活着》已经被借出了。"}, request_id="generated-id", human_message="《活着》已经被借出了。", exit_code=2)

    out = runner.invoke(main, ["return", "活着"], obj=make_obj(result, calls))

    assert out.exit_code == 2
    assert json.loads(out.output) == {
        "ok": False,
        "requestId": "generated-id",
        "error": {"code": "BOOK_UNAVAILABLE", "message": "《活着》已经被借出了。"},
    }
