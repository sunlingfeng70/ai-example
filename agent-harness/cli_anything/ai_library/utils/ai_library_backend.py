from __future__ import annotations

from dataclasses import dataclass
import json
from typing import Any, Protocol
from uuid import uuid4

import requests

DEFAULT_BASE_URL = "http://127.0.0.1:3100"


class Transport(Protocol):
    def post(self, url: str, *, json: Any, timeout: float) -> Any:  # pragma: no cover - protocol
        ...


@dataclass(slots=True)
class CommandResult:
    ok: bool
    data: Any | None = None
    error: dict[str, str] | None = None
    request_id: str | None = None
    human_message: str = ""
    exit_code: int = 0


@dataclass(slots=True)
class AiLibraryBackend:
    base_url: str
    timeout_seconds: float
    transport: Transport | None = None

    def __post_init__(self) -> None:
        if self.transport is None:
            self.transport = requests.Session()

    def search(self, query: str) -> CommandResult:
        return self._request("search", "/api/tools/search", {"query": query}, request_id=None)

    def borrow(self, query: str, request_id: str | None) -> CommandResult:
        payload = {"query": query, "exactTitle": True}
        if request_id is not None:
            payload["requestId"] = request_id
        return self._request("borrow", "/api/tools/borrow", payload, request_id=request_id)

    def return_book(self, query: str, request_id: str | None) -> CommandResult:
        payload = {"query": query, "exactTitle": True}
        if request_id is not None:
            payload["requestId"] = request_id
        return self._request("return", "/api/tools/return", payload, request_id=request_id)

    def add(
        self,
        *,
        title: str,
        author: str,
        description: str,
        request_id: str | None,
    ) -> CommandResult:
        payload: dict[str, Any] = {
            "title": title,
            "author": author,
            "description": description,
        }
        if request_id is not None:
            payload["requestId"] = request_id
        return self._request("add", "/api/tools/add", payload, request_id=request_id)

    def chat(self, message: str, request_id: str | None) -> CommandResult:
        payload: dict[str, Any] = {"message": message}
        if request_id is not None:
            payload["requestId"] = request_id
        return self._request("chat", "/api/chat", payload, request_id=request_id)

    def _request(
        self,
        command: str,
        path: str,
        payload: dict[str, Any],
        request_id: str | None,
    ) -> CommandResult:
        try:
            response = self.transport.post(
                self._join(path),
                json=payload,
                timeout=self.timeout_seconds,
            )
        except requests.Timeout:
            return self._service_unreachable(request_id, "请求超时。")
        except requests.RequestException as exc:
            return self._service_unreachable(request_id, f"无法连接到服务: {exc}")

        if response.status_code >= 500:
            return self._service_unreachable(request_id, f"服务返回 HTTP {response.status_code}。")

        body = self._parse_json(response)
        if body is None:
            return self._protocol_error(request_id, "服务返回了无法解析的 JSON。")

        if command == "chat":
            return self._parse_chat(body, response.status_code, request_id)
        return self._parse_tool(command, body, response.status_code, request_id)

    def _join(self, path: str) -> str:
        return f"{self.base_url.rstrip('/')}{path}"

    def _parse_json(self, response: Any) -> dict[str, Any] | None:
        try:
            body = response.json()
        except (ValueError, json.JSONDecodeError):
            return None
        return body if isinstance(body, dict) else None

    def _parse_tool(
        self,
        command: str,
        body: dict[str, Any],
        status_code: int,
        request_id: str | None,
    ) -> CommandResult:
        if body.get("ok") is True:
            message = body.get("message")
            if not isinstance(message, str):
                return self._protocol_error(request_id, "工具响应缺少 message 字段。")
            return CommandResult(
                ok=True,
                data=body,
                request_id=request_id,
                human_message=message,
                exit_code=0,
            )

        message = self._message_from_body(body) or "请求失败。"
        if status_code not in {200, 400}:
            return self._protocol_error(request_id, message)
        code = body.get("code")
        if not isinstance(code, str) or not code:
            return self._protocol_error(request_id, "工具错误响应缺少 code 字段。")
        return CommandResult(
            ok=False,
            error={"code": code, "message": message},
            request_id=request_id,
            human_message=message,
            exit_code=2,
        )

    def _parse_chat(
        self,
        body: dict[str, Any],
        status_code: int,
        request_id: str | None,
    ) -> CommandResult:
        reply = body.get("reply")
        if isinstance(reply, dict) and status_code == 200:
            message = reply.get("message")
            if not isinstance(message, str):
                return self._protocol_error(request_id, "聊天响应缺少 reply.message 字段。")
            return CommandResult(
                ok=True,
                data=body,
                request_id=request_id,
                human_message=message,
                exit_code=0,
            )

        if isinstance(body.get("error"), dict):
            error = body["error"]
            code = str(error.get("code") or "PROTOCOL_ERROR")
            message = str(error.get("message") or "请求失败。")
            return CommandResult(
                ok=False,
                error={"code": code, "message": message},
                request_id=request_id,
                human_message=message,
                exit_code=2,
            )

        if isinstance(reply, dict) and status_code == 400:
            message = reply.get("message")
            if not isinstance(message, str):
                return self._protocol_error(request_id, "聊天错误响应缺少 reply.message 字段。")
            return CommandResult(
                ok=False,
                error={"code": "VALIDATION_ERROR", "message": message},
                request_id=request_id,
                human_message=message,
                exit_code=2,
            )

        message = self._message_from_body(body) or "请求失败。"
        if status_code not in {200, 400}:
            return self._protocol_error(request_id, message)
        return CommandResult(
            ok=False,
            error={"code": "PROTOCOL_ERROR", "message": message},
            request_id=request_id,
            human_message=message,
            exit_code=3,
        )

    def _message_from_body(self, body: dict[str, Any]) -> str:
        if isinstance(body.get("message"), str):
            return body["message"]
        error = body.get("error")
        if isinstance(error, dict) and isinstance(error.get("message"), str):
            return error["message"]
        reply = body.get("reply")
        if isinstance(reply, dict) and isinstance(reply.get("message"), str):
            return reply["message"]
        return ""

    def _service_unreachable(self, request_id: str | None, message: str) -> CommandResult:
        return CommandResult(
            ok=False,
            error={"code": "SERVICE_UNREACHABLE", "message": message},
            request_id=request_id,
            human_message=message,
            exit_code=3,
        )

    def _protocol_error(self, request_id: str | None, message: str) -> CommandResult:
        return CommandResult(
            ok=False,
            error={"code": "PROTOCOL_ERROR", "message": message},
            request_id=request_id,
            human_message=message,
            exit_code=3,
        )


def generate_request_id() -> str:
    return str(uuid4())
