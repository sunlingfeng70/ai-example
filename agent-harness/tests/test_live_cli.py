from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import requests


ROOT = Path(__file__).resolve().parents[2]
TSX = shutil.which("tsx") or str(ROOT / "node_modules" / ".bin" / "tsx")
CLI = shutil.which("cli-anything-ai-library") or sys.executable


def pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_for_server(base_url: str, process: subprocess.Popen[str]) -> None:
    deadline = time.time() + 30
    last_error = ""
    while time.time() < deadline:
        if process.poll() is not None:
            raise AssertionError(f"server exited early with code {process.returncode}")
        try:
            response = requests.get(f"{base_url}/api/status", timeout=1)
            if response.status_code == 200:
                return
            last_error = f"unexpected status {response.status_code}"
        except requests.RequestException as exc:
            last_error = str(exc)
        time.sleep(0.25)
    raise AssertionError(f"server did not become ready: {last_error}")


def run_cli(*args: str, env: dict[str, str]) -> subprocess.CompletedProcess[str]:
    command = [CLI, "-m", "cli_anything.ai_library.ai_library_cli", *args] if CLI == sys.executable else [CLI, *args]
    return subprocess.run(command, text=True, capture_output=True, env=env, check=False)


def parse_json(stdout: str) -> dict[str, object]:
    return json.loads(stdout.strip())


def test_live_cli_against_real_server() -> None:
    if not Path(TSX).exists():
        raise AssertionError("tsx is required for the live server test")

    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = Path(tmpdir) / "library.db"
        port = pick_free_port()
        base_url = f"http://127.0.0.1:{port}"
        server_env = os.environ.copy()
        server_env.update(
            {
                "PORT": str(port),
                "AI_LIBRARY_DB_PATH": str(db_path),
                "LLM_API_KEY": "",
            }
        )
        server = subprocess.Popen(
            [TSX, "src/server.ts"],
            cwd=ROOT,
            env=server_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        try:
            wait_for_server(base_url, server)

            cli_env = os.environ.copy()
            cli_env.update({"AI_LIBRARY_URL": base_url})

            search = run_cli("search", "认知心理学", env=cli_env)
            assert search.returncode == 0
            search_json = parse_json(search.stdout)
            assert search_json["ok"] is True
            assert isinstance(search_json["data"], dict)
            assert search_json["data"]["ok"] is True
            assert "books" in search_json["data"]

            borrow_partial = run_cli("borrow", "百年", env=cli_env)
            assert borrow_partial.returncode == 2
            borrow_partial_json = parse_json(borrow_partial.stdout)
            assert borrow_partial_json == {
                "ok": False,
                "requestId": borrow_partial_json["requestId"],
                "error": {"code": "BOOK_NOT_FOUND", "message": "书架上没有找到「百年」这本书。"},
            }

            borrow = run_cli("borrow", "百年孤独", "--request-id", "borrow-live-001", env=cli_env)
            assert borrow.returncode == 0
            borrow_json = parse_json(borrow.stdout)
            assert borrow_json == {
                "ok": True,
                "requestId": "borrow-live-001",
                "data": {
                    "ok": True,
                    "message": "已帮你借出《百年孤独》,记得按时归还。",
                    "changed": True,
                    "bookId": borrow_json["data"]["bookId"],
                },
            }

            return_partial = run_cli("return", "百年", env=cli_env)
            assert return_partial.returncode == 2
            return_partial_json = parse_json(return_partial.stdout)
            assert return_partial_json["error"] == {
                "code": "BOOK_NOT_FOUND",
                "message": "书架上没有找到「百年」这本书。",
            }

            return_book = run_cli("return", "百年孤独", "--request-id", "return-live-001", env=cli_env)
            assert return_book.returncode == 0
            return_json = parse_json(return_book.stdout)
            assert return_json["ok"] is True
            assert return_json["requestId"] == "return-live-001"
            assert return_json["data"]["message"] == "《百年孤独》已归还入库。"

            add = run_cli(
                "add",
                "--title",
                "局外人",
                "--author",
                "加缪",
                "--description",
                "荒诞主义小说",
                "--request-id",
                "add-live-001",
                env=cli_env,
            )
            assert add.returncode == 0
            add_json = parse_json(add.stdout)
            assert add_json["data"]["message"] == "已把《局外人》加入书架。"

            chat = run_cli("chat", "推荐一本认知心理学的书", "--request-id", "chat-live-001", env=cli_env)
            assert chat.returncode == 0
            chat_json = parse_json(chat.stdout)
            assert chat_json["ok"] is True
            assert chat_json["requestId"] == "chat-live-001"
            assert isinstance(chat_json["data"], dict)
            assert chat_json["data"]["reply"]["message"]

            chat_replay = run_cli("chat", "推荐一本认知心理学的书", "--request-id", "chat-live-001", env=cli_env)
            assert chat_replay.returncode == 0
            chat_replay_json = parse_json(chat_replay.stdout)
            assert chat_replay_json["data"]["reply"]["replayed"] is True
        finally:
            server.terminate()
            try:
                server.wait(timeout=15)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait(timeout=15)
