# OpenWebUI integration artifacts

Optional glue that runs **inside OpenWebUI**, not inside Ladan. These are not part
of the Ladan deployment — they're reference artifacts you paste into your
OpenWebUI instance. Keeping them here keeps Ladan's own MCP/OpenAPI surfaces
spec-pure (no OpenWebUI-proprietary `__files__` handling leaks into Ladan).

For the main integration (adding Ladan as an OpenAPI tool server), see
[`docs/openwebui.md`](../../docs/openwebui.md).

## `ladan_file_bridge.py` — file attachment → Ladan ingest

A native OpenWebUI **Tool** that closes the one gap in the OpenAPI integration:
OpenWebUI does not forward a chat-attached file to an OpenAPI tool server, but it
_does_ hand an attached file to a native tool via the injected `__files__`
parameter. This tool takes the dropped file, stages it to Ladan's
`POST /api/uploads`, and returns the Ladan URL — which the model then passes to
Ladan's own `ingest_urls` OpenAPI tool.

```
user drops file ─▶ stage_attached_files_to_ladan()   (this tool, in OpenWebUI)
                     └─▶ POST {ladan}/api/uploads ─▶ { url }
model ─▶ ingest_urls(urls=[url])    (Ladan OpenAPI tool) ─▶ file_id
model ─▶ qa / summarize(file_id)    (Ladan OpenAPI tool)
```

**Install**

1. OpenWebUI → Workspace → Tools → **+** → paste `ladan_file_bridge.py` → Save.
2. Open the tool's **Valves** and set `ladan_base_url` and `ladan_api_key`
   (an api_key with access to the target Ladan MCP server — the same key on the
   Ladan OpenAPI tool-server connection).
3. Enable **both** this tool and the Ladan OpenAPI tool server for the chat/model.
4. Attach a document and ask the model to ingest/analyze it.

**Status: prototype.** It prefers the original file bytes (best fidelity for
PDF/DOCX/CSV) via OpenWebUI internals, falling back to OpenWebUI's extracted text
if those aren't available on your version — the returned report says which path
it used (`original` vs `extracted-text`), so verify against your instance.
Tested target: OpenWebUI v0.9.6.
