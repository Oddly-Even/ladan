"""
title: Ladan file bridge
author: Oddly Even AB
author_url: https://oddlyeven.se
version: 0.1.0
required_open_webui_version: 0.9.0
requirements: requests
license: MIT

WHAT THIS IS
------------
A small OpenWebUI **Tool** (runs inside OpenWebUI, NOT inside Ladan) that bridges
the one gap between a chat-attached file and Ladan's file-workbench tools.

Why it's needed: OpenWebUI does *not* forward an attached file (or even its
`file_id`) to an OpenAPI tool server — the tool only receives the JSON args the
model chose. But a native OpenWebUI tool (this) DOES receive the attached file
via the injected `__files__` parameter. So this tool surfaces a URL the model
can hand to Ladan's own `ingest_urls` tool (from the Ladan OpenAPI tool server).

Two ways to surface that URL — choose with the `mode` valve:

  • PULL (preferred): return OpenWebUI's official content URL
    `{owui}/api/v1/files/{id}/content`. Ladan fetches the ORIGINAL bytes
    straight from OpenWebUI's stable public API — no reaching into OpenWebUI
    internals, no byte copy through this tool. Requires Ladan to be able to
    reach OpenWebUI (sibling service) and to hold an OpenWebUI connection
    (Ladan ▸ Integrations ▸ OpenWebUI) so it can authenticate the fetch.

  • PUSH (fallback): read the bytes here and POST them to Ladan's
    `POST /api/uploads`, returning the resulting Ladan staging URL. Used when
    Ladan cannot reach OpenWebUI. The original-bytes read uses OpenWebUI
    internals that vary by version; falls back to extracted text.

Either way Ladan's MCP/OpenAPI surfaces stay spec-pure — no proprietary
`__files__` handling leaks into Ladan; the OpenWebUI-specific glue lives here.

    PULL: user drops file ─▶ stage_attached_files_to_ladan()  (this tool)
                              └─▶ {owui}/api/v1/files/{id}/content
          model ─▶ ingest_urls(urls=[url])  (Ladan) ─▶ Ladan pulls original bytes
    PUSH: user drops file ─▶ stage_attached_files_to_ladan()  (this tool)
                              └─▶ POST {ladan}/api/uploads ─▶ {url}
          model ─▶ ingest_urls(urls=[url])  (Ladan OpenAPI tool) ─▶ file_id
          model ─▶ qa / summarize(file_id)   (Ladan OpenAPI tool)

SETUP
-----
1. OpenWebUI ▸ Workspace ▸ Tools ▸ "+" ▸ paste this file ▸ Save.
2. Open its Valves and set `ladan_base_url` + `ladan_api_key` (an api_key with
   access to the target Ladan MCP server — the same key you put on the Ladan
   OpenAPI tool-server connection).
3. For PULL mode: set `owui_files_base_url` to the address Ladan reaches this
   OpenWebUI at (same as the base URL of the matching Ladan ▸ Integrations ▸
   OpenWebUI connection, e.g. `http://open-webui:8080`). Leave `mode=auto`.
4. Enable BOTH this tool and the Ladan OpenAPI tool server for the model/chat.
5. Attach a file and ask the model to ingest/analyze it.

STATUS: prototype. The PUSH "original bytes" path uses OpenWebUI internals that
vary by version and falls back to OpenWebUI's extracted text if unavailable —
verify behaviour against your instance (the tool reports which path it used).
"""

from __future__ import annotations

import inspect
import io
import mimetypes
from typing import Any, Literal

import requests
from pydantic import BaseModel, Field


class Tools:
    class Valves(BaseModel):
        ladan_base_url: str = Field(
            default="https://ladan.example.com",
            description="Base URL of your Ladan deployment (no trailing slash needed).",
        )
        ladan_api_key: str = Field(
            default="",
            description="A Ladan api_key with access to the target MCP server. "
            "Same key used on the Ladan OpenAPI tool-server connection.",
        )
        mode: Literal["auto", "push", "pull"] = Field(
            default="auto",
            description="How to surface the file to Ladan. 'pull' returns "
            "OpenWebUI's /api/v1/files/{id}/content URL for Ladan to fetch the "
            "original bytes itself (needs `owui_files_base_url` + a Ladan "
            "OpenWebUI connection). 'push' reads the bytes here and POSTs them "
            "to Ladan. 'auto' = pull when `owui_files_base_url` is set and the "
            "file has an id, else push.",
        )
        owui_files_base_url: str = Field(
            default="",
            description="PULL mode only: the address LADAN reaches THIS OpenWebUI "
            "at (e.g. http://open-webui:8080). Must equal the base URL of the "
            "matching Ladan ▸ Integrations ▸ OpenWebUI connection. Leave empty to "
            "disable pull (auto then always pushes).",
        )
        prefer_original_bytes: bool = Field(
            default=True,
            description="PUSH mode only: try to upload the ORIGINAL file bytes "
            "(best fidelity for PDF/DOCX/CSV). Falls back to OpenWebUI's extracted "
            "text if the original can't be read.",
        )
        request_timeout_s: int = Field(default=120, description="Per-upload HTTP timeout.")

    def __init__(self) -> None:
        self.valves = self.Valves()

    async def stage_attached_files_to_ladan(
        self,
        __files__: list | None = None,
        __event_emitter__: Any = None,
    ) -> str:
        """
        Upload the file(s) attached to the CURRENT message to Ladan and return their
        URLs. Call this FIRST whenever the user attaches a document and wants to
        ingest / ask about / summarize it, THEN call the Ladan `ingest_urls` tool with
        the returned URL(s). Returns a short report listing one URL per staged file.
        """
        if not self.valves.ladan_base_url or not self.valves.ladan_api_key:
            return (
                "Ladan file bridge is not configured. Set `ladan_base_url` and "
                "`ladan_api_key` in this tool's Valves."
            )

        files = __files__ or []
        if not files:
            return "No files are attached to this message. Ask the user to attach one."

        base = self.valves.ladan_base_url.rstrip("/")
        headers = {"Authorization": f"Bearer {self.valves.ladan_api_key}"}
        lines: list[str] = []
        staged_any = False

        owui_base = self.valves.owui_files_base_url.rstrip("/")
        if self.valves.mode == "pull" and not owui_base:
            return (
                "PULL mode requires `owui_files_base_url` (the address Ladan reaches "
                "this OpenWebUI at, e.g. http://open-webui:8080). Set it, or switch "
                "`mode` to auto/push."
            )
        # Pull when configured; auto falls back to push per-file when a file has no id.
        prefer_pull = bool(owui_base) and self.valves.mode in ("auto", "pull")

        for item in files:
            f = item.get("file", item) if isinstance(item, dict) else {}
            file_id = (f.get("id") if isinstance(f, dict) else None) or (
                item.get("id") if isinstance(item, dict) else None
            )
            filename = (
                (f.get("filename") if isinstance(f, dict) else None)
                or (f.get("name") if isinstance(f, dict) else None)
                or (item.get("name") if isinstance(item, dict) else None)
                or "upload.bin"
            )

            # PULL: hand Ladan OpenWebUI's official content URL and let it fetch the
            # original bytes itself. No byte copy, no OpenWebUI-internals dance.
            if prefer_pull and file_id:
                url = f"{owui_base}/api/v1/files/{file_id}/content"
                staged_any = True
                lines.append(f"- {filename} (pull) → {url}")
                continue

            # PUSH (fallback): read the bytes here and upload them to Ladan.
            data, send_name, mime, how = await self._load_bytes(f, item, file_id, filename)
            if data is None:
                keys = list(item.keys()) if isinstance(item, dict) else type(item).__name__
                lines.append(f"- {filename}: ✗ could not read bytes [{how}] (saw keys: {keys})")
                continue

            await self._emit(__event_emitter__, f"Uploading {send_name} to Ladan…")
            try:
                # Blocking `requests` inside async is fine for this low-frequency
                # action; swap for aiohttp/httpx if you make it hot-path.
                resp = requests.post(
                    f"{base}/api/uploads",
                    headers=headers,
                    files={"file": (send_name, io.BytesIO(data), mime)},
                    timeout=self.valves.request_timeout_s,
                )
            except Exception as exc:  # noqa: BLE001 - surface any transport error to the model
                lines.append(f"- {filename}: ✗ upload failed: {exc}")
                continue

            if resp.status_code not in (200, 202):
                lines.append(f"- {filename}: ✗ Ladan {resp.status_code}: {resp.text[:200]}")
                continue

            try:
                url = resp.json().get("url")
            except Exception:  # noqa: BLE001
                url = None
            if not url:
                lines.append(f"- {filename}: ✗ Ladan response had no `url`")
                continue

            staged_any = True
            lines.append(f"- {send_name} ({how}) → {url}")

        if not staged_any:
            return "Could not stage any attachment to Ladan:\n" + "\n".join(lines)

        await self._emit(__event_emitter__, "Staged to Ladan.", done=True)
        return (
            "Staged the attached file(s) to Ladan. Now call the Ladan `ingest_urls` "
            "tool with the URL(s) below, then use `qa` / `summarize` on the returned "
            "file_id(s):\n" + "\n".join(lines)
        )

    # ----------------------------------------------------------------- helpers

    async def _load_bytes(
        self, f: Any, item: Any, file_id: str | None, filename: str
    ) -> tuple[bytes | None, str, str | None, str]:
        """Return (bytes, send_filename, mime, how) — original bytes if possible, else text.

        `how` carries the failure reason on the "none" path so a future breakage is
        visible in the model-facing report instead of vanishing into a bare except.
        """
        why = ""
        # 1) Best fidelity: the original stored bytes, via OpenWebUI internals.
        #    `Files.get_file_by_id` (the models/ table-layer method) is SYNC on
        #    the OpenWebUI versions we've seen — the async `get_file_by_id` is the
        #    FastAPI *router* handler, a different symbol. Don't bet on either:
        #    call it, and only await if it actually returned an awaitable. (The old
        #    unconditional `await` raised TypeError on the sync method, got swallowed
        #    by the except, and silently forced the extracted-text fallback every
        #    time.) `Storage.get_file` is sync and returns a local path string.
        if self.valves.prefer_original_bytes and file_id:
            try:
                from open_webui.models.files import Files  # type: ignore
                from open_webui.storage.provider import Storage  # type: ignore

                rec = Files.get_file_by_id(file_id)
                if inspect.isawaitable(rec):
                    rec = await rec
                if rec is not None and getattr(rec, "path", None):
                    got = Storage.get_file(rec.path)
                    raw: bytes | None = None
                    if isinstance(got, (bytes, bytearray)):
                        raw = bytes(got)
                    elif isinstance(got, str):  # local path
                        with open(got, "rb") as fh:
                            raw = fh.read()
                    if raw:
                        meta = getattr(rec, "meta", None) or {}
                        mime = (
                            meta.get("content_type")
                            or mimetypes.guess_type(filename)[0]
                            or "application/octet-stream"
                        )
                        return raw, filename, mime, "original"
                    why = "stored file was empty"
                else:
                    why = f"no stored record/path for file_id={file_id}"
            except Exception as exc:  # noqa: BLE001 - record why, then try the text path
                why = f"original-bytes path failed: {exc!r}"

        # 2) Robust fallback: OpenWebUI's already-extracted text, uploaded as .txt.
        data = f.get("data") if isinstance(f, dict) else None
        content = data.get("content") if isinstance(data, dict) else None
        if isinstance(content, str) and content.strip():
            stem = filename.rsplit(".", 1)[0] if "." in filename else filename
            return content.encode("utf-8"), f"{stem}.txt", "text/plain", "extracted-text"

        if not why:
            why = "no original bytes and no extracted text in __files__ item"
        return None, filename, None, f"none ({why})"

    async def _emit(self, emitter: Any, description: str, done: bool = False) -> None:
        """Best-effort status line in the OpenWebUI UI; safe if no emitter is wired."""
        if emitter is None:
            return
        try:
            await emitter({"type": "status", "data": {"description": description, "done": done}})
        except Exception:  # noqa: BLE001 - status is cosmetic
            pass
