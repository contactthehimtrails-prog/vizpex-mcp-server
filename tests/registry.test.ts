import { describe, expect, it } from 'vitest';
import {
  AUDIO_TRACK_PROPERTIES,
  CAPTION_STYLE_NUMERIC_PROPERTIES,
  ENUM_CLIP_PROPERTIES,
  KEYFRAME_PROPERTIES,
  NUMERIC_CLIP_PROPERTIES,
  PRESET_TOOL_SLUGS,
  XFADE_TRANSITIONS,
} from '../src/registry/matrices.js';
import { MIN_REGISTRY_TOOLS, ToolRegistry, buildAllTools, buildRegistry, registryDigest } from '../src/registry/index.js';
import { PROMPT_CATALOG } from '../src/prompts/prompts.js';
import { RESOURCE_CATALOG, RESOURCE_TEMPLATES, STATIC_RESOURCE_URIS } from '../src/prompts/resources.js';
import { ALWAYS_ON_TOOL_NAMES } from '../src/safety/connection.js';
import { tool } from '../src/registry/define.js';

const registry = buildRegistry();

describe('tool registry', () => {
  it('exposes at least 700 deduplicated domain tools', () => {
    const tools = registry.list({ includeHidden: true });
    const counts = registry.counts();
    expect(counts.total).toBeGreaterThanOrEqual(MIN_REGISTRY_TOOLS);
    expect(counts.total).toBe(857);
    expect(counts.searchable).toBe(857);
    expect(counts.always_on_excluded).toBe(5);
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
    expect(Object.keys(counts.by_domain)).toHaveLength(18);
    expect(registry.domains()).toHaveLength(18);
  });

  it('keeps the exact domain, profile and side-effect distribution', () => {
    const counts = registry.counts();
    expect(counts.by_domain).toEqual({
      clip: 290,
      keyframe: 170,
      transition: 119,
      captions: 82,
      audio: 79,
      presets: 22,
      media: 21,
      assets: 12,
      workflows: 11,
      track: 8,
      project: 7,
      admin: 7,
      sequence: 6,
      timecode: 6,
      checkpoint: 5,
      marker: 4,
      system: 6,
      recovery: 2,
    });
    expect(counts.by_profile).toEqual({ readonly: 73, editor: 773, admin: 11 });
    expect(counts.by_side_effect).toEqual({ none: 74, filesystem: 34, project: 749 });
    expect(registryDigest(registry)).toMatchObject({
      total: 857,
      searchable: 857,
      always_on_excluded: 5,
      domains: 18,
    });
  });

  it('names every tool vizpex.<domain>.<action> with matching domain metadata', () => {
    for (const item of registry.list({ includeHidden: true })) {
      expect(item.name).toMatch(/^vizpex\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/);
      expect(item.name.split('.')[1]).toBe(item.domain);
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.summary.length).toBeGreaterThan(0);
      expect(item.description.length).toBeGreaterThan(0);
      expect(['readonly', 'editor', 'admin']).toContain(item.profile);
      expect(['none', 'filesystem', 'project']).toContain(item.side_effect);
      expect(item.input_schema.type).toBe('object');
      expect(typeof item.handler).toBe('function');
    }
  });

  it('includes the curated matrices and preset slugs', () => {
    expect(NUMERIC_CLIP_PROPERTIES).toHaveLength(74);
    expect(KEYFRAME_PROPERTIES).toHaveLength(27);
    expect(ENUM_CLIP_PROPERTIES).toHaveLength(22);
    expect(XFADE_TRANSITIONS).toHaveLength(56);
    expect(AUDIO_TRACK_PROPERTIES).toHaveLength(20);
    expect(CAPTION_STYLE_NUMERIC_PROPERTIES).toHaveLength(20);
    expect(PRESET_TOOL_SLUGS).toHaveLength(6);

    for (const prop of NUMERIC_CLIP_PROPERTIES) {
      expect(registry.has(`vizpex.clip.set_${prop.key}`), `clip.set_${prop.key}`).toBe(true);
      expect(registry.has(`vizpex.clip.nudge_${prop.key}`), `clip.nudge_${prop.key}`).toBe(true);
      expect(registry.has(`vizpex.clip.reset_${prop.key}`), `clip.reset_${prop.key}`).toBe(true);
    }
    for (const prop of KEYFRAME_PROPERTIES) {
      for (const action of ['set', 'remove', 'clear', 'shift', 'scale_values', 'ease']) {
        expect(registry.has(`vizpex.keyframe.${action}_${prop.key}`), `keyframe.${action}_${prop.key}`).toBe(true);
      }
    }
    for (const prop of ENUM_CLIP_PROPERTIES) {
      expect(registry.has(`vizpex.clip.set_${prop.key}`), `clip.set_${prop.key}`).toBe(true);
    }
    for (const type of XFADE_TRANSITIONS) {
      expect(registry.has(`vizpex.transition.apply_${type}`), `transition.apply_${type}`).toBe(true);
      expect(registry.has(`vizpex.transition.clear_${type}`), `transition.clear_${type}`).toBe(true);
    }
    for (const prop of AUDIO_TRACK_PROPERTIES) {
      expect(registry.has(`vizpex.audio.set_${prop.key}`), `audio.set_${prop.key}`).toBe(true);
      expect(registry.has(`vizpex.audio.nudge_${prop.key}`), `audio.nudge_${prop.key}`).toBe(true);
      expect(registry.has(`vizpex.audio.reset_${prop.key}`), `audio.reset_${prop.key}`).toBe(true);
    }
    for (const prop of CAPTION_STYLE_NUMERIC_PROPERTIES) {
      expect(registry.has(`vizpex.captions.set_${prop.key}`), `captions.set_${prop.key}`).toBe(true);
      expect(registry.has(`vizpex.captions.nudge_${prop.key}`), `captions.nudge_${prop.key}`).toBe(true);
      expect(registry.has(`vizpex.captions.reset_${prop.key}`), `captions.reset_${prop.key}`).toBe(true);
    }
    for (const slug of PRESET_TOOL_SLUGS) {
      expect(registry.has(`vizpex.presets.export_${slug.slug}`), `presets.export_${slug.slug}`).toBe(true);
      expect(registry.has(`vizpex.presets.check_captions_${slug.slug}`), `presets.check_captions_${slug.slug}`).toBe(true);
      expect(registry.has(`vizpex.presets.audit_${slug.slug}`), `presets.audit_${slug.slug}`).toBe(true);
      expect(slug.presetId).toMatch(/^(social|broadcast|access)\./);
    }
  });

  it('declares the expected key tools and their side effects', () => {
    const required: Record<string, { profile: string; side_effect: string }> = {
      'vizpex.project.get_graph': { profile: 'readonly', side_effect: 'none' },
      'vizpex.project.get_revision': { profile: 'readonly', side_effect: 'none' },
      'vizpex.sequence.create': { profile: 'editor', side_effect: 'project' },
      'vizpex.sequence.delete': { profile: 'admin', side_effect: 'project' },
      'vizpex.track.add': { profile: 'editor', side_effect: 'project' },
      'vizpex.clip.add': { profile: 'editor', side_effect: 'project' },
      'vizpex.clip.ripple_delete': { profile: 'editor', side_effect: 'project' },
      'vizpex.clip.add_audio': { profile: 'editor', side_effect: 'project' },
      'vizpex.clip.add_title': { profile: 'editor', side_effect: 'project' },
      'vizpex.keyframe.set': { profile: 'editor', side_effect: 'project' },
      'vizpex.transition.apply': { profile: 'editor', side_effect: 'project' },
      'vizpex.transition.apply_fade': { profile: 'editor', side_effect: 'project' },
      'vizpex.audio.apply_voice_preset': { profile: 'editor', side_effect: 'project' },
      'vizpex.captions.replace_cues': { profile: 'editor', side_effect: 'project' },
      'vizpex.captions.lint': { profile: 'readonly', side_effect: 'none' },
      'vizpex.captions.transcribe': { profile: 'editor', side_effect: 'filesystem' },
      'vizpex.media.export_preset': { profile: 'editor', side_effect: 'filesystem' },
      'vizpex.media.probe': { profile: 'readonly', side_effect: 'none' },
      'vizpex.presets.recommend': { profile: 'readonly', side_effect: 'none' },
      'vizpex.assets.search': { profile: 'readonly', side_effect: 'none' },
      'vizpex.assets.ingest': { profile: 'editor', side_effect: 'filesystem' },
      'vizpex.workflows.refclone.start': { profile: 'editor', side_effect: 'filesystem' },
      'vizpex.workflows.refclone.apply_plan': { profile: 'editor', side_effect: 'project' },
      'vizpex.workflows.refclone.diff_pass': { profile: 'editor', side_effect: 'filesystem' },
      'vizpex.workflows.export_for_preset': { profile: 'editor', side_effect: 'filesystem' },
      'vizpex.recovery.status': { profile: 'readonly', side_effect: 'none' },
      'vizpex.recovery.acknowledge': { profile: 'editor', side_effect: 'none' },
      'vizpex.checkpoint.rollback': { profile: 'admin', side_effect: 'project' },
      'vizpex.checkpoint.undo': { profile: 'admin', side_effect: 'project' },
      'vizpex.checkpoint.redo': { profile: 'admin', side_effect: 'project' },
      'vizpex.admin.factory_reset': { profile: 'admin', side_effect: 'project' },
      'vizpex.system.info': { profile: 'readonly', side_effect: 'none' },
      'vizpex.timecode.convert': { profile: 'readonly', side_effect: 'none' },
      'vizpex.timecode.info': { profile: 'readonly', side_effect: 'none' },
    };
    for (const [name, expected] of Object.entries(required)) {
      const item = registry.get(name);
      expect(item, name).toBeDefined();
      expect({ profile: item?.profile, side_effect: item?.side_effect }, name).toEqual(expected);
    }
    const adminTools = registry.list().filter((t) => t.profile === 'admin');
    expect(adminTools).toHaveLength(11);
    expect(adminTools.filter((t) => t.domain === 'admin')).toHaveLength(7);
    expect(adminTools.filter((t) => t.domain === 'checkpoint').map((t) => t.name).sort()).toEqual([
      'vizpex.checkpoint.redo',
      'vizpex.checkpoint.rollback',
      'vizpex.checkpoint.undo',
    ]);
  });

  it('requires expected_revision on every project tool and only on project tools', () => {
    for (const item of registry.list({ includeHidden: true })) {
      const schema = item.input_schema;
      const props = schema.properties ?? {};
      const required = schema.required ?? [];
      if (item.side_effect === 'project') {
        expect(props.expected_revision, `${item.name} declares expected_revision`).toBeDefined();
        expect(required, `${item.name} requires expected_revision`).toContain('expected_revision');
      } else {
        expect(required, `${item.name} must not require expected_revision`).not.toContain('expected_revision');
      }
    }
  });

  it('documents the public schema of the core meta-adjacent tools', () => {
    const clipAdd = registry.get('vizpex.clip.add')!.input_schema;
    expect(clipAdd.required).toEqual(expect.arrayContaining(['name', 'start_sec', 'end_sec', 'expected_revision']));
    expect(Object.keys(clipAdd.properties ?? {})).toEqual(
      expect.arrayContaining(['sequence_id', 'track_id', 'clip_id', 'name', 'media_path', 'media_kind', 'start_sec', 'end_sec', 'source_in_sec', 'source_out_sec', 'enabled', 'properties', 'expected_revision']),
    );
    const transition = registry.get('vizpex.transition.apply_fade')!.input_schema;
    expect(transition.required).toEqual(expect.arrayContaining(['from_clip_id', 'expected_revision']));
    const lint = registry.get('vizpex.captions.lint')!.input_schema;
    expect(lint.required).toContain('preset');
    const transcribe = registry.get('vizpex.captions.transcribe')!.input_schema;
    expect(transcribe.required).toEqual(expect.arrayContaining(['media_path']));
    const exportPreset = registry.get('vizpex.media.export_preset')!.input_schema;
    expect(exportPreset.required).toEqual(expect.arrayContaining(['input_path', 'output_path', 'preset']));
    const refStart = registry.get('vizpex.workflows.refclone.start')!.input_schema;
    expect(refStart.required).toContain('reference_path');
    const refApply = registry.get('vizpex.workflows.refclone.apply_plan')!.input_schema;
    expect(refApply.required).toEqual(expect.arrayContaining(['session_id', 'expected_revision', 'confirm_reference_assembly']));
  });

  it('rejects duplicate and malformed tool registrations', () => {
    const local = new ToolRegistry();
    const definition = tool('vizpex.demo.ping', {
      title: 'Ping',
      summary: 'Demo ping',
      input_schema: { type: 'object', properties: {} },
      handler: async () => ({ ok: true }),
    });
    local.register(definition);
    expect(() => local.register(definition)).toThrow(/Duplicate/);
    expect(() => tool('demo.ping', { title: 'x', summary: 'x', input_schema: { type: 'object' }, handler: async () => ({ ok: true }) })).toThrow(/Invalid tool name/);
    expect(() => tool('vizpex.Demo.Ping', { title: 'x', summary: 'x', input_schema: { type: 'object' }, handler: async () => ({ ok: true }) })).toThrow(/Invalid tool name/);
  });

  it('declares the five always-on meta tools and never registers them as domain tools', () => {
    expect([...ALWAYS_ON_TOOL_NAMES]).toEqual([
      'vizpex.verify_connection',
      'vizpex.get_state_snapshot',
      'vizpex.audit_timeline',
      'vizpex.search_tools',
      'vizpex.invoke_tool',
    ]);
    for (const name of ALWAYS_ON_TOOL_NAMES) expect(registry.has(name)).toBe(false);
    expect(buildAllTools().length).toBe(registry.list({ includeHidden: true }).length);
  });
});

describe('registry search', () => {
  it('ranks exact names first and matches keywords across domains', () => {
    const exact = registry.search({ query: 'vizpex.clip.add' });
    expect(exact.tools[0]?.name).toBe('vizpex.clip.add');
    expect(exact.tools[0]?.input_schema).toBeUndefined();

    const xfade = registry.search({ query: 'xfade', limit: 100 });
    expect(xfade.ok).toBe(true);
    expect(xfade.total).toBeGreaterThan(50);
    expect(xfade.tools.some((t) => t.name.startsWith('vizpex.transition.apply_'))).toBe(true);
    expect(xfade.hint).toContain('vizpex.invoke_tool');

    const withSchema = registry.search({ query: 'vizpex.captions.lint', include_schema: true });
    expect(withSchema.tools[0]?.input_schema?.properties?.preset).toBeDefined();
    expect(withSchema.tools[0]?.required_args).toContain('preset');

    const missing = registry.search({ query: 'zzzznotarealtoolterm' });
    expect(missing.total).toBe(0);
    expect(missing.returned).toBe(0);
    expect(missing.hint).toMatch(/No tools matched/);
  });

  it('filters by domain, category, profile and side effect and clamps limit', () => {
    const readonlyPresets = registry.search({ domain: 'presets', profile: 'readonly', limit: 100 });
    expect(readonlyPresets.tools.length).toBeGreaterThan(0);
    expect(readonlyPresets.tools.every((t) => t.domain === 'presets' && t.profile === 'readonly')).toBe(true);

    const filesystem = registry.search({ side_effect: 'filesystem', limit: 100 });
    expect(filesystem.total).toBe(34);
    expect(filesystem.tools.every((t) => t.side_effect === 'filesystem')).toBe(true);

    const admin = registry.search({ domain: 'admin' });
    expect(admin.total).toBe(7);
    expect(admin.tools.every((t) => t.profile === 'admin')).toBe(true);

    const capped = registry.search({ limit: 5000 });
    expect(capped.returned).toBe(100);
    expect(capped.tools).toHaveLength(100);

    const floor = registry.search({ query: 'caption', limit: 0 });
    expect(floor.returned).toBe(1);

    const none = registry.search({ domain: 'presets', side_effect: 'project' });
    expect(none.total).toBe(0);
  });

  it('resolves full names and un-prefixed aliases', () => {
    expect(registry.resolve('vizpex.clip.add')?.name).toBe('vizpex.clip.add');
    expect(registry.resolve('clip.add')?.name).toBe('vizpex.clip.add');
    expect(registry.resolve('  vizpex.clip.add  ')?.name).toBe('vizpex.clip.add');
    expect(registry.resolve('clip.nope')).toBeUndefined();
  });

  it('lists domains with counts and example tools', () => {
    const listing = registry.domainListing();
    expect(listing).toHaveLength(18);
    expect(listing[0]).toMatchObject({ domain: 'clip', count: 290 });
    expect(listing[0]?.example_tools.length).toBe(3);
    for (const entry of listing) {
      expect(entry.count).toBeGreaterThan(0);
      expect(entry.example_tools.every((name) => name.startsWith(`vizpex.${entry.domain}.`))).toBe(true);
    }
  });

  it('limits host-specific branding to the explicit Premiere inspection tool', () => {
    const banned = /\b(adobe|premiere|cep|uxp|extendscript)\b/i;
    for (const item of registry.list({ includeHidden: true })) {
      if (['vizpex.system.inspect_premiere_sequence', 'vizpex.system.preview_premiere_edit'].includes(item.name)) continue;
      const publicText = [item.name, item.title, item.summary, item.description, item.category, ...item.tags].join(' ');
      const normalized = publicText.replace(/premiere_plugins_registry/gi, '').replace(/11_Premiere_FX_Templates/gi, '');
      expect(normalized, item.name).not.toMatch(banned);
    }
  });
});

describe('prompt and resource catalogs', () => {
  it('registers 14 guided prompts', () => {
    expect(PROMPT_CATALOG).toHaveLength(14);
    expect(new Set(PROMPT_CATALOG.map((p) => p.name)).size).toBe(14);
    expect(PROMPT_CATALOG.map((p) => p.name)).toEqual([
      'reference-clone-master',
      'reels-short-from-brief',
      'kinetic-captions-pass',
      'color-match-shot',
      'cutout-subject-composite',
      'audio-finishing-mix',
      'deliver-netflix',
      'deliver-bbc',
      'dcmp-accessible-captions',
      'remotion-motion-graphics',
      'setup-asset-library',
      'timeline-qa-and-fix',
      'recover-uncertain-operation',
      'new-project-from-scratch',
    ]);
    for (const prompt of PROMPT_CATALOG) {
      expect(prompt.title.length).toBeGreaterThan(0);
      expect(prompt.description.length).toBeGreaterThan(20);
    }
  });

  it('declares 13 static resources plus 4 templates', () => {
    expect(STATIC_RESOURCE_URIS).toHaveLength(13);
    expect(RESOURCE_TEMPLATES).toHaveLength(4);
    expect(RESOURCE_CATALOG).toHaveLength(17);
    expect(new Set(RESOURCE_CATALOG.map((r) => r.uri)).size).toBe(17);
    expect(new Set(RESOURCE_CATALOG.map((r) => r.name)).size).toBe(17);
    for (const uri of STATIC_RESOURCE_URIS) expect(RESOURCE_CATALOG.some((r) => r.uri === uri)).toBe(true);
    for (const uri of RESOURCE_TEMPLATES) expect(RESOURCE_CATALOG.some((r) => r.uri === uri)).toBe(true);
    expect(STATIC_RESOURCE_URIS).toEqual(
      expect.arrayContaining([
        'vizpex://server/info',
        'vizpex://server/capabilities',
        'vizpex://safety/rules',
        'vizpex://project/state',
        'vizpex://project/graph',
        'vizpex://presets',
        'vizpex://captions/style-defaults',
        'vizpex://assets/layout',
        'vizpex://assets/catalog',
        'vizpex://registry/domains',
        'vizpex://workflows/reference-clone-master',
        'vizpex://remotion/compositions',
        'vizpex://integrations/editor-bridge',
      ]),
    );
    for (const uri of STATIC_RESOURCE_URIS) expect(uri).toMatch(/^vizpex:\/\//);
    for (const uri of RESOURCE_TEMPLATES) expect(uri).toContain('{');
  });
});
