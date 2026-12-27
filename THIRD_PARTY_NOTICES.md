# Third-Party Notices

`@vizpex/mcp-server` is an independent, white-label implementation. Its architecture, tool gateway, safety model, media pipeline, workflows, asset library and documentation are original Vizpex work. The projects below are MIT-licensed works whose ideas and/or license terms are acknowledged here. The full copyright and permission notices are retained verbatim as required by the MIT License.

This project is not affiliated with, endorsed by, or sponsored by Adobe, Premiere Pro, or the maintainers of the projects listed below. Upstream names appear only in this notices file and in historical attribution documentation.

---

## 1. leancoderkavy/premiere-pro-mcp

Source: https://github.com/leancoderkavy/premiere-pro-mcp

Concepts adopted (re-implemented for Vizpex): readback-first verification, deterministic local timecode math, timeline health auditing, editorial context packs, capability profiles, recovery-token handling, and broadcast/social safe-area presets.

```text
MIT License

Copyright (c) 2025 Premiere Pro MCP Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. hetpatel-11/Adobe_Premiere_Pro_MCP

Source: https://github.com/hetpatel-11/Adobe_Premiere_Pro_MCP

Concepts adopted (re-implemented for Vizpex): the `search_tools` / `invoke_tool` meta-tool gateway pattern, searchable catalog design, MCP resources and guided prompts, and desktop bundle / Agent Skill / coding-agent plugin packaging.

```text
MIT License

Copyright (c) 2025-2026 hetpatel-11

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 3. Runtime dependencies

Runtime npm dependencies are distributed under their own licenses and are not vendored into this repository. They include `@modelcontextprotocol/sdk`, `express`, `ws`, `zod` and `dotenv`. Optional Python packages (for example `faster-whisper`, `rembg`, `opencv-python-headless`, `numpy`, `Pillow`, `PySceneDetect`) and optional binaries (FFmpeg/ffprobe, Remotion/Chromium, fonts and codecs) are installed separately by the user and remain governed by their respective licenses. FFmpeg builds may include codecs with LGPL/GPL obligations; review your FFmpeg build before redistribution.

Optional asset providers (for example Pexels, Pixabay, Freesound, Unsplash, Wikimedia Commons, NASA, Openverse, Lucide, Kenney, Google Fonts and Fontshare) are opt-in and governed by their own licenses and terms. The bundled catalog stores metadata only and downloads nothing unless the user explicitly runs a fetch command.
