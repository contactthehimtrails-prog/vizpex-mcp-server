# Vizpex MCP Premiere panel — work in progress

This CEP panel is an initial, read-only Premiere host-connection diagnostic. It
does **not** implement the Vizpex MCP bridge, provide editing operations, or
export video. A successful host check is not an MCP connection.

The manifest targets Premiere Pro 25 and newer. Compatibility with individual
Premiere 25, 26 and 27 builds has not been verified. An actual file-based
bridge and editor adapter integration are still required before
this panel can be used as the requested product.

For diagnostics only, `npm run install:premiere-panel` copies the panel to the
current user's Adobe CEP extensions directory on macOS or Windows, without
overwriting an existing directory. Restart Premiere and open **Window >
Extensions > Vizpex MCP**. The panel is unsigned and might require Adobe's CEP
developer/debug setting; the installer does not change system preferences.
