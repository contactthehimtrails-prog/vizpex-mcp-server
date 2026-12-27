# Vizpex Remotion Studio

Local, procedural motion-graphics studio for Vizpex MCP Server. Everything renders
on your machine with Remotion + Chromium + FFmpeg — no cloud render service and no
paid API.

## Compositions

| Composition id | Component | Purpose | Default stage |
| --- | --- | --- | --- |
| `HookAndCTACard` | `src/components/HookAndCTACard.tsx` | Opening hook (`variant: "hook"`) and end CTA (`variant: "cta"`) cards with spring typography, kicker chips, pulsing follow badge and handle pill. | 1080×1920 · 30 fps · 4 s |
| `KineticCaptions` | `src/components/KineticCaptions.tsx` | Word-by-word kinetic captions (1–3 words per page by default, top 14% / bottom 22% / right 15% safe areas). | 1080×1920 · 30 fps · 9 s |
| `LayeredSubjectScene` | `src/components/LayeredSubjectScene.tsx` | Parallax subject hero using `SpringCameraRig` + `ParallaxLayer`: orbit rings, dot grid, floating glass chips, palette swatches and a cutout PNG (`subjectImage`) or procedural fallback portrait. | 1080×1920 · 30 fps · 5 s |
| `SpringCameraShowcase` | `src/compositions/SpringCameraShowcase.tsx` | Demo of the 2.5D spring camera: hold → push in on card 01 → whip pan to card 03 → settle, with parallax plates and a beat HUD. | 1920×1080 · 30 fps · 5 s |

All four components live in `src/components/` with a shared `SpringCameraRig` +
`ParallaxLayer` (exported from `SpringCameraRig.tsx`). Stage size, fps and duration
are driven by `width`, `height`, `fps` and `durationInFrames` props via
`calculateMetadata`, so the same props the reference-clone Phase B routing plan emits
(`composition.props`) can be passed straight through as `--props`.

## Reference-clone integration

`buildRoutingPlan()` in `../src/workflows/refclone.ts` produces a
`remotion_render_queue`; each entry's `composition.id` matches a composition here:

- `HookAndCTACard` with `{ variant: "hook" | "cta", headline, subline, accentColor, secondaryColor, width, height, fps, durationInFrames }`
- `KineticCaptions` with `{ cues: [{start_sec, end_sec, text}], accentColor, secondaryColor, wordsPerPage, width, height, fps, durationInFrames }`
- `LayeredSubjectScene` with `{ palette: ["#.."], title, caption, width, height, fps, durationInFrames }`

Example:

```bash
node scripts/render.mjs \
  --composition KineticCaptions \
  --props /tmp/kinetic_captions.props.json \
  --output out/kinetic_captions.mov
```

## Commands

```bash
cd remotion-studio
npm install

npm run compositions          # list compositions
npm run studio                # interactive Remotion Studio (local browser)
npm run typecheck             # tsc --noEmit

# Render from the command line
node scripts/render.mjs --list
node scripts/render.mjs --composition KineticCaptions --output out/captions.mp4 --frames 0-89
node scripts/render.mjs --composition HookAndCTACard --still --frame 45 --output out/hook.png
node scripts/render.mjs --composition HookAndCTACard \
  --props '{"variant":"cta","headline":"FOLLOW FOR MORE","subline":"@vizpex","width":1080,"height":1920,"fps":30,"durationInFrames":90}' \
  --output out/cta.mp4
node scripts/render.mjs --composition LayeredSubjectScene --output out/subject.mp4
node scripts/render.mjs --composition SpringCameraShowcase --output out/showcase.mp4
```

The `render.mjs` script prints one JSON summary on stdout
(`ok`, `composition`, `output`, `codec`, `width`, `height`, `fps`,
`durationInFrames`, `bytes`, `duration_ms`) and exits non-zero on failure.

### Codec selection

`render.mjs` infers the codec from the output extension:

- `.mp4` → `h264` (`yuv420p`, CRF 18)
- `.mov` → `prores` 4444 with alpha (`yuva444p10le`) — ideal for overlays in the editor
- `.webm` → `vp9` with alpha (`yuva420p`)

Override with `--codec`, `--crf`, `--pixel-format`, `--scale`, `--frames a-b` and
`--concurrency`.

### Reusing a local Chromium

Resolution order for the browser binary:

1. `--browser-executable <path>`
2. `VIZPEX_BROWSER_EXECUTABLE`
3. `REMOTION_BROWSER_EXECUTABLE`
4. Remotion's own managed headless browser (downloaded on first use)

A `chrome-headless-shell` binary (for example from a Chrome for Testing download)
works offline and avoids any download.

### Rendering from the MCP server

`vizpex.render.*` tools in the registry shell out to this studio with argument
arrays and timeouts (`VIZPEX_REMOTION_STUDIO` selects the studio directory,
`VIZPEX_BROWSER_EXECUTABLE` selects the browser). Set `VIZPEX_REMOTION_STUDIO` when
the studio folder lives outside the package root.

## Layout

```
remotion-studio/
  package.json
  remotion.config.ts        # jpeg frames, overwrite, local browser override env
  tsconfig.json
  scripts/render.mjs        # CLI renderer (bundle → selectComposition → renderMedia/renderStill)
  src/
    index.ts                # registerRoot(RemotionRoot)
    Root.tsx                # composition registry + defaultProps
    lib/
      types.ts              # shared prop contracts (matches refclone routing props)
      theme.ts              # palette, contrast, safe-area insets (14/22/15 portrait)
      anim.ts               # springs, word timing, caption pagination, deterministic random
      stage.ts              # calculateMetadata stage resolver
      image.ts              # resolveImageSrc (http/data/blob or public/)
    components/
      SpringCameraRig.tsx   # SpringCameraRig, ParallaxLayer, computeCameraState
      KineticCaptions.tsx
      LayeredSubjectScene.tsx
      HookAndCTACard.tsx
    compositions/
      SpringCameraShowcase.tsx
    public/                 # drop subject cutouts here (e.g. subject.png)
```

## Safe areas & typography

`safeInsets()` encodes the delivery presets:

- **Portrait** (Reels / TikTok / Shorts): 14% top, 22% bottom, 15% right, 7% left.
- **Landscape** (YouTube / broadcast): ~8% top, 10% bottom, 7% left/right.
- **Square** (feed): 9% top, 10% bottom, 7% left/right.

`KineticCaptions` defaults to 3 words per page (1–3 words per line) and fits the
font size to the widest page line so long words never clip. `HookAndCTACard` and
`LayeredSubjectScene` centre their lockups inside the safe area and scale type from
the stage's short edge.

## Notes

- No composition uses `Math.random()`; all motion derives from `useCurrentFrame()`
  and deterministic seeds so renders are reproducible frame-for-frame.
- Compositions without an audio track still produce valid `.mp4`/`.mov` files;
  passing `--muted` is not required.
- `LayeredSubjectScene` accepts `subjectImage` as an `http(s)`/`data:` URL or a file
  name inside `public/` (for example run `scripts/cutout_subject.py` and save the
  PNG to `remotion-studio/public/subject.png`).
