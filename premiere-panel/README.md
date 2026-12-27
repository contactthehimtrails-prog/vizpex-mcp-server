# Vizpex MCP Premiere panel — work in progress

This CEP panel is a read-only Premiere host-connection diagnostic. It checks
the Premiere host and the Vizpex MCP server (`GET http://127.0.0.1:8787/health`)
and shows each status. It does **not** implement the editor bridge, provide
editing operations, or export video.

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
