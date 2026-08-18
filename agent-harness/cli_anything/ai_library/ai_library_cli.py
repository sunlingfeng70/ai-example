from __future__ import annotations

import json
import os
from typing import Any, Callable

import click

from .utils.ai_library_backend import AiLibraryBackend, CommandResult, DEFAULT_BASE_URL, generate_request_id


def _backend_factory(base_url: str, timeout_seconds: float) -> AiLibraryBackend:
    return AiLibraryBackend(base_url=base_url, timeout_seconds=timeout_seconds)


def _resolve_base_url(explicit: str | None) -> str:
    if explicit:
        return explicit
    env = os.environ.get("AI_LIBRARY_URL")
    if env:
        return env
    return DEFAULT_BASE_URL


def _get_backend(ctx: click.Context, timeout_seconds: float) -> AiLibraryBackend:
    obj = ctx.obj or {}
    backend_factory: Callable[[str, float], AiLibraryBackend] = obj.get("backend_factory", _backend_factory)
    return backend_factory(obj["base_url"], timeout_seconds)


def _request_id(ctx: click.Context, supplied: str | None) -> str:
    if supplied:
        return supplied
    factory: Callable[[], str] = (ctx.obj or {}).get("request_id_factory", generate_request_id)
    return factory()


def _emit(result: CommandResult, human: bool) -> None:
    if human:
        click.echo(result.human_message)
        return
    envelope: dict[str, Any] = {"ok": result.ok}
    if result.request_id is not None:
        envelope["requestId"] = result.request_id
    if result.ok:
        envelope["data"] = result.data
    else:
        envelope["error"] = result.error
    click.echo(json.dumps(envelope, ensure_ascii=False, separators=(",", ":")))


def _execute(ctx: click.Context, result: CommandResult) -> None:
    human = bool((ctx.obj or {}).get("human", False))
    _emit(result, human)
    ctx.exit(result.exit_code)


@click.group(context_settings={"help_option_names": ["-h", "--help"]})
@click.option("--base-url", default=None, help="AI Library server base URL.")
@click.option("--human", is_flag=True, help="Print only the server message.")
@click.pass_context
def main(ctx: click.Context, base_url: str | None, human: bool) -> None:
    ctx.ensure_object(dict)
    ctx.obj["base_url"] = _resolve_base_url(base_url)
    ctx.obj["human"] = human


@main.command()
@click.argument("query")
@click.option("--timeout-seconds", default=30.0, show_default=True, type=float)
@click.pass_context
def search(ctx: click.Context, query: str, timeout_seconds: float) -> None:
    backend = _get_backend(ctx, timeout_seconds)
    _execute(ctx, backend.search(query))


@main.command(name="borrow")
@click.argument("query")
@click.option("--request-id", default=None)
@click.option("--timeout-seconds", default=30.0, show_default=True, type=float)
@click.pass_context
def borrow_command(ctx: click.Context, query: str, request_id: str | None, timeout_seconds: float) -> None:
    backend = _get_backend(ctx, timeout_seconds)
    resolved_request_id = _request_id(ctx, request_id)
    _execute(ctx, backend.borrow(query, resolved_request_id))


@main.command(name="return")
@click.argument("query")
@click.option("--request-id", default=None)
@click.option("--timeout-seconds", default=30.0, show_default=True, type=float)
@click.pass_context
def return_command(ctx: click.Context, query: str, request_id: str | None, timeout_seconds: float) -> None:
    backend = _get_backend(ctx, timeout_seconds)
    resolved_request_id = _request_id(ctx, request_id)
    _execute(ctx, backend.return_book(query, resolved_request_id))


@main.command(name="add")
@click.option("--title", required=True)
@click.option("--author", required=True)
@click.option("--description", required=True)
@click.option("--request-id", default=None)
@click.option("--timeout-seconds", default=30.0, show_default=True, type=float)
@click.pass_context
def add_command(
    ctx: click.Context,
    title: str,
    author: str,
    description: str,
    request_id: str | None,
    timeout_seconds: float,
) -> None:
    backend = _get_backend(ctx, timeout_seconds)
    resolved_request_id = _request_id(ctx, request_id)
    _execute(
        ctx,
        backend.add(
            title=title,
            author=author,
            description=description,
            request_id=resolved_request_id,
        ),
    )


@main.command(name="chat")
@click.argument("message")
@click.option("--request-id", default=None)
@click.option("--timeout-seconds", default=180.0, show_default=True, type=float)
@click.pass_context
def chat_command(ctx: click.Context, message: str, request_id: str | None, timeout_seconds: float) -> None:
    backend = _get_backend(ctx, timeout_seconds)
    resolved_request_id = _request_id(ctx, request_id)
    _execute(ctx, backend.chat(message, resolved_request_id))


if __name__ == "__main__":
    main()
