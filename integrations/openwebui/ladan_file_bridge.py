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

Why it's needed: OpenWebUI does *not* forward an attached file to an OpenAPI tool
server — the tool only receives the JSON args the model chose. But a native
OpenWebUI tool (this) DOES receive the attached file via the injected `__files__`
parameter. So this tool takes the dropped file, stages it to Ladan's
`POST /api/uploads`, and returns the resulting Ladan URL. The model then calls
Ladan's own `ingest_urls` tool (from the Ladan OpenAPI tool server) with that URL.

This keeps Ladan's MCP/OpenAPI surfaces spec-pure — no proprietary `__files__`
handling leaks into Ladan; the OpenWebUI-specific glue lives here, on the
OpenWebUI side.

    user drops file ─▶ stage_attached_files_to_ladan()  (this tool)
                         └─▶ POST {ladan}/api/uploads ─▶ {url}
    model ─▶ ingest_urls(urls=[url])   (Ladan OpenAPI tool) ─▶ file_id
    model ─▶ qa / summarize(file_id)   (Ladan OpenAPI tool)

SETUP
-----
1. OpenWebUI ▸ Workspace ▸ Tools ▸ "+" ▸ paste this file ▸ Save.
2. Open its Valves and set `ladan_base_url` + `ladan_api_key` (an api_key with
   access to the target Ladan MCP server — the same key you put on the Ladan
   OpenAPI tool-server connection).
3. Enable BOTH this tool and the Ladan OpenAPI tool server for the model/chat.
4. Attach a file and ask the model to ingest/analyze it.

STATUS: prototype. The "original bytes" path uses OpenWebUI internals that vary
by version and falls back to OpenWebUI's extracted text if unavailable — verify
behaviour against your instance (the tool reports which path it used).
"""

from __future__ import annotations

import io
from typing import Any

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
        prefer_original_bytes: bool = Field(
            default=True,
            description="Try to upload the ORIGINAL file bytes (best fidelity for "
            "PDF/DOCX/CSV). Falls back to OpenWebUI's extracted text if the "
            "original can't be read.",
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
        #    NOTE: `Files.get_file_by_id` is an async coroutine on OpenWebUI 0.9.x —
        #    it MUST be awaited; calling it sync yields a coroutine whose `.path` is
        #    None, silently skipping this path (the bug that hid behind the old bare
        #    except). `Storage.get_file` is sync and returns a local path string.
        if self.valves.prefer_original_bytes and file_id:
            try:
                from open_webui.models.files import Files  # type: ignore
                from open_webui.storage.provider import Storage  # type: ignore

                rec = await Files.get_file_by_id(file_id)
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
                        mime = meta.get("content_type") or "application/octet-stream"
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
