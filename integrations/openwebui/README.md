# OpenWebUI integration artifacts

Optional glue that runs **inside OpenWebUI**, not inside Ladan. These are not part
of the Ladan deployment — they're reference artifacts you paste into your
OpenWebUI instance. Keeping them here keeps Ladan's own MCP/OpenAPI surfaces
spec-pure (no OpenWebUI-proprietary `__files__` handling leaks into Ladan).

For the main integration (adding Ladan as an OpenAPI tool server), see
[`docs/openwebui.md`](../../docs/openwebui.md).

## `ladan_file_bridge.py` — file attachment → Ladan ingest

A native OpenWebUI **Tool** that closes the one gap in the OpenAPI integration:
OpenWebUI does not forward a chat-attached file (or its `file_id`) to an OpenAPI
tool server, but it _does_ hand an attached file to a native tool via the
injected `__files__` parameter. This tool surfaces a URL the model passes to
Ladan's own `ingest_urls` OpenAPI tool. Two modes (the `mode` valve):

**Pull (preferred)** — return OpenWebUI's official content URL and let Ladan
fetch the original bytes itself, via OpenWebUI's stable public API:

```
user drops file ─▶ stage_attached_files_to_ladan()   (this tool, in OpenWebUI)
                     └─▶ {owui}/api/v1/files/{id}/content
model ─▶ ingest_urls(urls=[url])    (Ladan OpenAPI tool) ─▶ Ladan pulls original bytes
model ─▶ qa / summarize(file_id)    (Ladan OpenAPI tool)
```

**Push (fallback)** — read the bytes here and POST them to Ladan when Ladan
cannot reach OpenWebUI:

```
user drops file ─▶ stage_attached_files_to_ladan()   (this tool, in OpenWebUI)
                     └─▶ POST {ladan}/api/uploads ─▶ { url }
model ─▶ ingest_urls(urls=[url])    (Ladan OpenAPI tool) ─▶ file_id
model ─▶ qa / summarize(file_id)    (Ladan OpenAPI tool)
```

**Install**

Two ways to get the tool in:

- **One-click import (recommended):** OpenWebUI → Workspace → Tools → **Import** →
  pick [`ladan_file_bridge.owui-tool.json`](./ladan_file_bridge.owui-tool.json).
  Users without the repo can import straight from the raw GitHub URL's downloaded
  file:
  `https://raw.githubusercontent.com/oddly-even/ladan/main/integrations/openwebui/ladan_file_bridge.owui-tool.json`
- **Paste the source:** Workspace → Tools → **+ New Tool** → paste
  `ladan_file_bridge.py` → Save.

Then, regardless of how you added it:

1. Open the tool's **Valves** and set `ladan_base_url` and `ladan_api_key` (an
   api_key with access to the target Ladan MCP server — the same key on the Ladan
   OpenAPI tool-server connection). Valves and access **do not** travel in the
   import file (they're per-instance), so set them now.
2. **For pull mode** (recommended): set `owui_files_base_url` to the address Ladan
   reaches this OpenWebUI at (e.g. `http://open-webui:8080`), and add a matching
   **OpenWebUI connection** in Ladan ▸ Integrations ▸ OpenWebUI so Ladan can
   authenticate the fetch. Leave `mode=auto`. If Ladan can't reach OpenWebUI,
   leave `owui_files_base_url` empty (or set `mode=push`) to use the push
   fallback. Full setup + the `URL_INGEST_ALLOW_PRIVATE_IPS` requirement for
   in-cluster siblings: [`docs/openwebui.md` ▸ Pull mode](../../docs/openwebui.md#pull-mode-ladan-fetches-the-original-from-openwebui).
3. Set the tool's **Access** to **Public** if you want every user to have it.
4. Enable **both** this tool and the Ladan OpenAPI tool server for the chat/model
   (see the default-on setup in [`docs/openwebui.md`](../../docs/openwebui.md)).
5. Attach a document and ask the model to ingest/analyze it.

**Regenerating the import file.** `ladan_file_bridge.owui-tool.json` is generated
from `ladan_file_bridge.py` — after editing the `.py`, regenerate so they stay in
sync (`specs` are re-derived by OpenWebUI on import, so the generator leaves them
empty):

```sh
bun integrations/openwebui/gen-tool-json.mjs
```

**Status: prototype.** Pull mode hands Ladan OpenWebUI's `/api/v1/files/{id}/content`
URL — the original bytes, via OpenWebUI's stable public API, no internals. The
push fallback prefers the original bytes via OpenWebUI internals
(`Files.get_file_by_id`, called and awaited only if awaitable so it works on sync
or async versions), falling back to OpenWebUI's extracted text if those aren't
available — the returned report says which path it used (`pull` / `original` /
`extracted-text`), so verify against your instance. Tested target: OpenWebUI v0.9.6.
