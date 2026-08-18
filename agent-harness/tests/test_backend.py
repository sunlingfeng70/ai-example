from __future__ import annotations

from dataclasses import dataclass

import requests

from cli_anything.ai_library.ai_library_backend import AiLibraryBackend


@dataclass
class FakeResponse:
    status_code: int
    payload: object

    def json(self):
        if isinstance(self.payload, Exception):
            raise self.payload
        return self.payload


class FakeTransport:
    def __init__(self, response):
        self.response = response
        self.calls = []

    def post(self, url, *, json, timeout):
        self.calls.append({"url": url, "json": json, "timeout": timeout})
        if isinstance(self.response, Exception):
            raise self.response
        return self.response


def test_borrow_sends_exact_title_and_request_id():
    transport = FakeTransport(FakeResponse(200, {"ok": True, "message": "ok", "changed": True, "bookId": 1}))
    backend = AiLibraryBackend("http://example.test", 30, transport=transport)

    result = backend.borrow("百年孤独", "borrow-001")

    assert result.ok is True
    assert transport.calls[0]["url"] == "http://example.test/api/tools/borrow"
    assert transport.calls[0]["json"] == {"query": "百年孤独", "exactTitle": True, "requestId": "borrow-001"}


def test_search_no_results_maps_to_business_error():
    transport = FakeTransport(FakeResponse(400, {"ok": False, "code": "NO_RESULTS", "message": "没有找到和「量子力学」相关的书。", "books": []}))
    backend = AiLibraryBackend("http://example.test", 30, transport=transport)

    result = backend.search("量子力学")

    assert result.exit_code == 2
    assert result.error == {"code": "NO_RESULTS", "message": "没有找到和「量子力学」相关的书。"}


def test_tool_error_uses_upstream_code_without_message_parsing():
    transport = FakeTransport(
        FakeResponse(400, {"ok": False, "code": "BOOK_NOT_FOUND", "message": "书架上没有找到「百年孤独」这本书。"})
    )
    backend = AiLibraryBackend("http://example.test", 30, transport=transport)

    result = backend.borrow("百年孤独", "borrow-001")

    assert result.exit_code == 2
    assert result.error == {"code": "BOOK_NOT_FOUND", "message": "书架上没有找到「百年孤独」这本书。"}


def test_missing_tool_error_code_is_a_protocol_error():
    transport = FakeTransport(FakeResponse(400, {"ok": False, "message": "《活着》已经被借出了。"}))
    backend = AiLibraryBackend("http://example.test", 30, transport=transport)

    result = backend.borrow("活着", "borrow-001")

    assert result.exit_code == 3
    assert result.error == {"code": "PROTOCOL_ERROR", "message": "工具错误响应缺少 code 字段。"}


def test_timeout_maps_to_service_unreachable():
    backend = AiLibraryBackend("http://example.test", 30, transport=FakeTransport(requests.Timeout()))

    result = backend.chat("你好", "chat-001")

    assert result.exit_code == 3
    assert result.error == {"code": "SERVICE_UNREACHABLE", "message": "请求超时。"}


def test_invalid_json_maps_to_protocol_error():
    transport = FakeTransport(FakeResponse(200, ValueError("bad json")))
    backend = AiLibraryBackend("http://example.test", 30, transport=transport)

    result = backend.chat("你好", "chat-001")

    assert result.exit_code == 3
    assert result.error == {"code": "PROTOCOL_ERROR", "message": "服务返回了无法解析的 JSON。"}


def test_chat_request_conflict_uses_upstream_code():
    transport = FakeTransport(
        FakeResponse(400, {"error": {"code": "REQUEST_ID_CONFLICT", "message": "requestId chat-001 already belongs to a different chat request."}})
    )
    backend = AiLibraryBackend("http://example.test", 30, transport=transport)

    result = backend.chat("你好", "chat-001")

    assert result.exit_code == 2
    assert result.error == {
        "code": "REQUEST_ID_CONFLICT",
        "message": "requestId chat-001 already belongs to a different chat request.",
    }
