# Vizpex MCP Premiere panel — work in progress

This CEP panel is a read-only Premiere host-connection diagnostic. It does not
use a localhost page or a localhost health endpoint. It does **not** implement
the editor bridge, provide editing operations, or export video. An optional
read-only check can invoke a separately installed `premiere-pro-mcp` connector;
its successful first-run check does not connect Vizpex editing to Premiere.

The panel also provides text-only OpenAI/Anthropic chat. Enter a model ID and
API key in the panel; sending transmits the conversation to that provider and
may incur charges. Keys are held in memory for the panel session and sent to the
local helper through stdin; Vizpex does not intentionally save them. This chat
cannot invoke tools or edit Premiere. Codex and OpenCode are not integrated.

The **Inspect active sequence** button reads one bounded page through the
separately installed `premiere-pro-mcp` connector. It displays whether the
page is partial; it does not connect Vizpex editing. The registry tool
`vizpex.system.inspect_premiere_sequence` can request subsequent pages using
`clip_offset` and the first page's `expected_sequence_id`. Pages do not form
an atomic timeline snapshot if the project changes between requests.

`vizpex.system.preview_premiere_edit` can request a read-only insert/remove
preview for a saved project in a persistent connector session. The review does
not expose an apply token: Vizpex does not yet implement safe application,
recovery, or real timeline editing.

The manifest targets Premiere Pro 25 and newer. Compatibility with individual
Premiere 25, 26 and 27 builds has not been verified. An actual file-based
bridge and editor adapter integration are still required before
this panel can be used as the requested product.

For diagnostics only, `npm run install:premiere-panel` copies the panel to the
current user's Adobe CEP extensions directory on macOS or Windows. An existing
recognized installation is backed up under `~/.vizpex-mcp/panel-backups/`
before updating; unrecognized directories and symlinks are refused. The panel
is unsigned, so the installer enables `PlayerDebugMode` for CEP 9–13 for the
current user. This setting also allows other unsigned CEP extensions to load.
Pass `-- --skip-debug` to leave the setting unchanged. Restart Premiere and open
**Window > Extensions > Vizpex MCP**.
