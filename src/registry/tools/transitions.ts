import type { EditorPatch, PropertyValue } from '../../adapter/types.js';
import { tool } from '../define.js';
import { obj, s, type JsonSchema } from '../json-schema.js';
import { XFADE_TRANSITIONS } from '../matrices.js';
import type { ToolDefinition } from '../types.js';
import { applyAndReadback, appliedResponse, sequenceById } from '../tool-helpers.js';
import { VizpexError } from '../../util/result.js';

const EXPECTED_REVISION = s.int('Current project revision (from vizpex.get_state_snapshot). Mutations fail with REVISION_CONFLICT if the project moved.', { min: 1 });
const FROM_CLIP = s.str('Clip id that plays first (the outgoing clip).', { minLength: 1 });
const TO_CLIP = s.str('Clip id that plays second (the incoming clip). Omit to use the next clip on the same track.');
const SEQUENCE_ID = s.str('Sequence id (defaults to the active sequence).');
const DURATION = s.num('Transition duration in seconds (0.05–10).', { min: 0.05, max: 10, default: 0.5 });
const START_SEC = s.num('Timeline time where the transition begins (defaults to the incoming clip start).', { min: 0 });
const PARAMS: JsonSchema = { type: 'object', description: 'Optional transition parameters (for example {"direction":"left","softness":0.4}).', additionalProperties: true };

const TRANSITION_NAMES = new Set(XFADE_TRANSITIONS);

function transitionHint(name: string): string {
  return (
    `Cross-dissolve style "${name}" between two adjacent clips. ` +
    'Fails with PATCH_INVALID when the two clips are not on the same track or overlap in a way the transition cannot span.'
  );
}

function findNextClipId(graph: ReturnType<typeof sequenceById>, fromClipId: string): string | null {
  for (const track of graph.tracks) {
    const from = track.clips.find((c) => c.id === fromClipId);
    if (!from) continue;
    const candidates = track.clips
      .filter((c) => c.id !== from.id && c.start_sec >= from.end_sec - 1e-4)
      .sort((a, b) => a.start_sec - b.start_sec);
    return candidates[0]?.id ?? null;
  }
  return null;
}

function buildTransitionToolsMatrix(): ToolDefinition[] {
  const tools: ToolDefinition[] = [];
  for (const name of XFADE_TRANSITIONS) {
    tools.push(
      tool(`vizpex.transition.apply_${name}`, {
        title: `Apply "${name}" transition`,
        summary: `Apply the "${name}" transition between two clips. ${transitionHint(name)}`,
        side_effect: 'project',
        category: 'transition.xfade',
        tags: ['transition', 'xfade', 'apply', name, 'dissolve', 'edit'],
        input_schema: obj(
          {
            from_clip_id: FROM_CLIP,
            to_clip_id: TO_CLIP,
            duration_sec: DURATION,
            start_sec: START_SEC,
            params: PARAMS,
            sequence_id: SEQUENCE_ID,
            expected_revision: EXPECTED_REVISION,
          },
          ['from_clip_id', 'expected_revision'],
        ),
        handler: async (args, ctx) => {
          const applied = await applyAndReadback(ctx, [
            {
              op: 'transition.apply',
              ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
              from_clip_id: args.from_clip_id,
              ...(args.to_clip_id ? { to_clip_id: args.to_clip_id } : {}),
              type: name,
              duration_sec: args.duration_sec ?? 0.5,
              ...(args.start_sec !== undefined ? { start_sec: args.start_sec } : {}),
              ...(args.params ? { params: args.params as Record<string, PropertyValue> } : {}),
            },
          ]);
          const seq = sequenceById(applied.graph, args.sequence_id);
          const transition = seq.transitions[seq.transitions.length - 1] ?? null;
          const transitionId = applied.patchResult.changes[applied.patchResult.changes.length - 1]?.target_id ?? transition?.id ?? null;
          const current = seq.transitions.find((t) => t.id === transitionId) ?? transition;
          return appliedResponse(applied, {
            transition_id: current?.id ?? transitionId,
            transition: current ?? null,
            sequence_id: seq.id,
            transition_count: seq.transitions.length,
          });
        },
      }),
      tool(`vizpex.transition.clear_${name}`, {
        title: `Clear "${name}" transition`,
        summary: `Remove every "${name}" transition starting at from_clip_id (optionally limited to a specific incoming clip).`,
        side_effect: 'project',
        category: 'transition.xfade',
        tags: ['transition', 'xfade', 'remove', 'clear', name],
        input_schema: obj(
          { from_clip_id: FROM_CLIP, to_clip_id: TO_CLIP, sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION },
          ['from_clip_id', 'expected_revision'],
        ),
        handler: async (args, ctx) => {
          const graph = await ctx.adapter.getProjectGraph();
          const seq = sequenceById(graph, args.sequence_id);
          const matches = seq.transitions.filter(
            (t) => t.type === name && t.from_clip_id === args.from_clip_id && (!args.to_clip_id || t.to_clip_id === args.to_clip_id),
          );
          if (matches.length === 0) {
            throw new VizpexError('NOT_FOUND', `No "${name}" transition starts at clip "${args.from_clip_id}"${args.to_clip_id ? ` toward "${args.to_clip_id}"` : ''}.`, {
              details: { type: name, from_clip_id: args.from_clip_id, available: seq.transitions.map((t) => ({ id: t.id, type: t.type, from_clip_id: t.from_clip_id, to_clip_id: t.to_clip_id })) },
            });
          }
          const applied = await applyAndReadback(
            ctx,
            matches.map((t): EditorPatch => ({ op: 'transition.remove', sequence_id: seq.id, transition_id: t.id })),
          );
          return appliedResponse(applied, {
            cleared_type: name,
            removed_transition_ids: matches.map((t) => t.id),
            removed: matches.length,
            transition_count: sequenceById(applied.graph, seq.id).transitions.length,
          });
        },
      }),
    );
  }
  return tools;
}

const transitionCoreTools: ToolDefinition[] = [
  tool('vizpex.transition.apply', {
    title: 'Apply transition (by name)',
    summary: 'Apply any supported xfade transition by name between two clips, replacing an existing transition on the same cut.',
    side_effect: 'project',
    category: 'transition.core',
    tags: ['transition', 'xfade', 'apply', 'dissolve', 'edit'],
    input_schema: obj(
      {
        from_clip_id: FROM_CLIP,
        to_clip_id: TO_CLIP,
        type: s.enum('Transition style name.', XFADE_TRANSITIONS),
        duration_sec: DURATION,
        start_sec: START_SEC,
        params: PARAMS,
        sequence_id: SEQUENCE_ID,
        expected_revision: EXPECTED_REVISION,
      },
      ['from_clip_id', 'type', 'expected_revision'],
    ),
    handler: async (args, ctx) => {
      if (!TRANSITION_NAMES.has(args.type)) throw new VizpexError('INVALID_TRANSITION', `Unsupported transition type "${args.type}".`);
      const applied = await applyAndReadback(ctx, [
        {
          op: 'transition.apply',
          ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}),
          from_clip_id: args.from_clip_id,
          ...(args.to_clip_id ? { to_clip_id: args.to_clip_id } : {}),
          type: args.type,
          duration_sec: args.duration_sec ?? 0.5,
          ...(args.start_sec !== undefined ? { start_sec: args.start_sec } : {}),
          ...(args.params ? { params: args.params as Record<string, PropertyValue> } : {}),
        },
      ]);
      const seq = sequenceById(applied.graph, args.sequence_id);
      const id = applied.patchResult.changes[applied.patchResult.changes.length - 1]?.target_id;
      const transition = seq.transitions.find((t) => t.id === id) ?? null;
      return appliedResponse(applied, { transition_id: id ?? transition?.id ?? null, transition, sequence_id: seq.id });
    },
  }),

  tool('vizpex.transition.list', {
    title: 'List transitions',
    summary: 'List every transition on a sequence with its clip ids, clip names, start time, duration and parameters.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'transition.core',
    tags: ['transition', 'list', 'read', 'timeline'],
    input_schema: obj({ sequence_id: SEQUENCE_ID }),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const clipNames = new Map<string, string>();
      for (const track of seq.tracks) for (const clip of track.clips) clipNames.set(clip.id, clip.name);
      const transitions = seq.transitions.map((t) => ({
        ...t,
        from_clip_name: clipNames.get(t.from_clip_id) ?? null,
        to_clip_name: clipNames.get(t.to_clip_id) ?? null,
      }));
      return { ok: true, revision: graph.revision, sequence_id: seq.id, count: transitions.length, transitions };
    },
  }),

  tool('vizpex.transition.get', {
    title: 'Get transition',
    summary: 'Return one transition by id.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'transition.core',
    tags: ['transition', 'get', 'read'],
    input_schema: obj({ transition_id: s.str('Transition id.', { minLength: 1 }), sequence_id: SEQUENCE_ID }, ['transition_id']),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seqs = args.sequence_id ? [sequenceById(graph, args.sequence_id)] : graph.sequences;
      for (const seq of seqs) {
        const transition = seq.transitions.find((t) => t.id === args.transition_id);
        if (transition) return { ok: true, revision: graph.revision, sequence_id: seq.id, transition };
      }
      throw new VizpexError('NOT_FOUND', `Transition "${args.transition_id}" was not found.`);
    },
  }),

  tool('vizpex.transition.remove', {
    title: 'Remove transition',
    summary: 'Remove a single transition by id.',
    side_effect: 'project',
    category: 'transition.core',
    tags: ['transition', 'remove', 'delete'],
    input_schema: obj({ transition_id: s.str('Transition id to remove.', { minLength: 1 }), sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['transition_id', 'expected_revision']),
    handler: async (args, ctx) => {
      const applied = await applyAndReadback(ctx, [
        { op: 'transition.remove', ...(args.sequence_id ? { sequence_id: args.sequence_id } : {}), transition_id: args.transition_id },
      ]);
      const seq = sequenceById(applied.graph, args.sequence_id);
      return appliedResponse(applied, { removed_transition_id: args.transition_id, transition_count: seq.transitions.length });
    },
  }),

  tool('vizpex.transition.clear_all', {
    title: 'Clear all transitions',
    summary: 'Remove every transition on a sequence in one atomic patch (cuts stay in place).',
    side_effect: 'project',
    category: 'transition.core',
    tags: ['transition', 'clear', 'remove', 'reset'],
    input_schema: obj({ sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['expected_revision']),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      if (seq.transitions.length === 0) {
        const applied = await applyAndReadback(ctx, [{ op: 'sequence.update', sequence_id: seq.id, changes: { name: seq.name } }]);
        return appliedResponse(applied, { sequence_id: seq.id, removed_transition_ids: [], removed: 0, transition_count: 0 });
      }
      const ids = seq.transitions.map((t) => t.id);
      const applied = await applyAndReadback(
        ctx,
        ids.map((id): EditorPatch => ({ op: 'transition.remove', sequence_id: seq.id, transition_id: id })),
      );
      return appliedResponse(applied, { sequence_id: seq.id, removed_transition_ids: ids, removed: ids.length, transition_count: sequenceById(applied.graph, seq.id).transitions.length });
    },
  }),

  tool('vizpex.transition.clear_at_clip', {
    title: 'Clear transitions at a clip boundary',
    summary: 'Remove every transition that starts at from_clip_id, regardless of style.',
    side_effect: 'project',
    category: 'transition.core',
    tags: ['transition', 'clear', 'remove', 'cut'],
    input_schema: obj({ from_clip_id: FROM_CLIP, sequence_id: SEQUENCE_ID, expected_revision: EXPECTED_REVISION }, ['from_clip_id', 'expected_revision']),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const matches = seq.transitions.filter((t) => t.from_clip_id === args.from_clip_id);
      if (matches.length === 0) throw new VizpexError('NOT_FOUND', `No transition starts at clip "${args.from_clip_id}".`);
      const applied = await applyAndReadback(
        ctx,
        matches.map((t): EditorPatch => ({ op: 'transition.remove', sequence_id: seq.id, transition_id: t.id })),
      );
      return appliedResponse(applied, { removed_transition_ids: matches.map((t) => t.id), removed: matches.length });
    },
  }),

  tool('vizpex.transition.transition_at', {
    title: 'Inspect the cut between two clips',
    summary: 'Read the outgoing clip, incoming clip (explicit or next on track) and any existing transition between them.',
    profile: 'readonly',
    side_effect: 'none',
    category: 'transition.core',
    tags: ['transition', 'inspect', 'read', 'cut', 'boundary'],
    input_schema: obj({ from_clip_id: FROM_CLIP, to_clip_id: TO_CLIP, sequence_id: SEQUENCE_ID }, ['from_clip_id']),
    handler: async (args, ctx) => {
      const graph = await ctx.adapter.getProjectGraph();
      const seq = sequenceById(graph, args.sequence_id);
      const toClipId = args.to_clip_id ?? findNextClipId(seq, args.from_clip_id);
      if (!toClipId) throw new VizpexError('NO_FOLLOWING_CLIP', `No clip follows "${args.from_clip_id}" on its track; provide to_clip_id explicitly.`);
      const existing = seq.transitions.find((t) => t.from_clip_id === args.from_clip_id && t.to_clip_id === toClipId) ?? null;
      return {
        ok: true,
        revision: graph.revision,
        sequence_id: seq.id,
        from_clip_id: args.from_clip_id,
        to_clip_id: toClipId,
        existing_transition: existing,
        available_types: [...XFADE_TRANSITIONS],
      };
    },
  }),
];

export function buildTransitionTools(): ToolDefinition[] {
  return [...buildTransitionToolsMatrix(), ...transitionCoreTools];
}

/** Pre-built transition tools (112 matrix tools + 6 core tools). */
export const transitionTools: ToolDefinition[] = [...buildTransitionToolsMatrix(), ...transitionCoreTools];
