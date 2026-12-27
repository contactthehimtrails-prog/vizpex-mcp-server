import { DEFAULT_CAPTION_STYLE } from '../../adapter/types.js';
import { ALWAYS_ON_TOOL_NAMES, verifyConnection } from '../../safety/connection.js';
import { listPresets, getPreset, safeRectPixels, PRESET_IDS } from '../../presets/presets.js';
import { framesToSeconds, parseFrameRate, parseTimecode, secondsToFrames, secondsToTimecode, formatTimecode, timecodeToSeconds } from '../../media/timecode.js';
import { tool } from '../define.js';
import { obj, s } from '../json-schema.js';
import type { ToolDefinition } from '../types.js';
import { applyAndReadback, appliedResponse } from '../tool-helpers.js';
import { VizpexError } from '../../util/result.js';
import { runProcess } from '../../media/process.js';
import { scriptPath } from '../../paths.js';

const frameRateArgs = {
  fps: s.str('Frame rate as a number or rational string (23.976, "24000/1001", 25, 29.97, 30, 50, 59.94, 60).', { default: '30' }),
  drop_frame: s.bool('Force drop-frame (true) or non-drop (false) timecode. Omit to use the frame-rate default (drop-frame for 29.97/59.94/119.88).'),
};

export const systemTools: ToolDefinition[] = [
  tool('vizpex.system.preview_premiere_edit', {
    title: 'Preview Premiere edit plan',
    summary: 'Preview a bounded insert/remove plan against a saved Premiere project. Read-only; Vizpex cannot apply this preview.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['premiere', 'preview', 'sequence', 'read-only'],
    input_schema: obj({
      expected_project_path: s.str('Absolute path of the saved Premiere project.', { minLength: 1, maxLength: 4096 }),
      sequence_id: s.str('Exact target sequence ID.', { minLength: 1, maxLength: 512 }),
      operations: s.arr('Ordered insert or remove operations.', obj({
        type: s.enum('Operation type.', ['insert_clip', 'remove_clip']),
        item_id: s.str('Project item ID for insert.', { minLength: 1, maxLength: 512 }),
        node_id: s.str('Timeline clip node ID for remove.', { minLength: 1, maxLength: 512 }),
        start_seconds: s.num('Insert time in sequence seconds.', { min: 0 }),
        video_track_index: s.int('Zero-based video track index.', { min: 0 }),
        audio_track_index: s.int('Zero-based audio track index.', { min: 0 }),
        ripple: s.bool('Request ripple removal.'),
        include_linked: s.bool('Include linked clips in a non-ripple removal.'),
      }, ['type']), { minItems: 1, maxItems: 100 }),
    }, ['expected_project_path', 'sequence_id', 'operations']),
    handler: async (args, ctx) => {
      for (const operation of args.operations) {
        if ((operation.type === 'insert_clip' && (!operation.item_id || operation.start_seconds === undefined)) ||
            (operation.type === 'remove_clip' && !operation.node_id)) {
          throw new VizpexError('PREMIERE_PREVIEW_INVALID', 'Insert requires item_id and start_seconds; remove requires node_id.');
        }
      }
      const result = await ctx.getPremierePreviewSession().preview({
        sequence_id: args.sequence_id, operations: args.operations,
      }, args.expected_project_path);
      const data = result.data as Record<string, unknown>;
      const { confirmationToken: _token, ...review } = data;
      return {
        ok: true, scope: 'premiere-read-only-preview', applied: false, can_apply: false,
        warning: 'Preview only. Vizpex cannot apply this plan; the session token is not exposed.',
        review,
      };
    },
  }),

  tool('vizpex.system.inspect_premiere_sequence', {
    title: 'Inspect active Premiere sequence',
    summary: 'Read one bounded page of the active Premiere sequence through the separately installed Premiere MCP connector. This does not enable Vizpex editing.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['premiere', 'sequence', 'read-only', 'connector'],
    input_schema: obj({
      clip_offset: s.int('Zero-based clip page offset. For pages after the first, pass the sequence ID returned by the first page.', { min: 0, max: 999999999, default: 0 }),
      expected_sequence_id: s.str('Sequence ID from the first page; required when clip_offset is greater than zero.', { minLength: 1, maxLength: 512 }),
    }),
    handler: async (args) => {
      const offset = args.clip_offset ?? 0;
      if (offset > 0 && !args.expected_sequence_id) {
        throw new VizpexError('SEQUENCE_ID_REQUIRED', 'Provide expected_sequence_id from the first page before requesting another page.');
      }
      try {
        const command = [scriptPath('premiere-sequence.mjs'), '--offset', String(offset)];
        if (args.expected_sequence_id) command.push('--sequence-id', args.expected_sequence_id);
        const output = await runProcess(process.execPath, command, {
          timeoutMs: 25000,
          maxBufferBytes: 100000,
        });
        const result: unknown = JSON.parse(output.stdout);
        if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('Invalid result');
        const record = result as Record<string, unknown>;
        const sequence = record.sequence as Record<string, unknown> | null;
        const pagination = sequence?.pagination as Record<string, unknown> | null;
        if (record.ok !== true || record.scope !== 'premiere-read-only-sequence-page' ||
            record.editing_bridge !== false || !sequence || typeof sequence !== 'object' ||
            !pagination || typeof pagination !== 'object' || typeof pagination.truncated !== 'boolean') {
          throw new Error('Invalid inspection receipt');
        }
        return {
          ok: true,
          scope: 'premiere-read-only-sequence-page',
          editing_bridge: false,
          warning: 'Read-only bounded page, not a Vizpex editing bridge or a complete edit snapshot.',
          sequence: record.sequence,
        };
      } catch {
        throw new VizpexError('PREMIERE_INSPECTION_FAILED', 'The installed Premiere connector could not return a bounded read-only sequence page.');
      }
    },
  }),

  tool('vizpex.system.info', {
    title: 'Server info',
    summary: 'Report server version, active capability profile, adapter mode, feature flags and registry size.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['info', 'version', 'profile', 'diagnostics'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const counts = ctx.registry.counts();
      return {
        ok: true,
        name: '@vizpex/mcp-server',
        version: ctx.config.version,
        profile: ctx.config.profile,
        allow_admin: ctx.config.allowAdmin,
        adapter: ctx.config.adapter,
        always_on_tools: [...ALWAYS_ON_TOOL_NAMES],
        registry: counts,
        presets: [...PRESET_IDS],
        default_preset: ctx.config.defaultPreset,
        capabilities: {
          local_media: true,
          remotion_studio: Boolean(ctx.config.remotionStudioUrl) || 'local CLI fallback',
          reference_clone_master: 2,
          captions: ['srt', 'vtt', 'ass'],
          streaming_http_oauth: true,
        },
        asset_root: ctx.config.assetRoot,
        state_dir: ctx.config.stateDir,
      };
    },
  }),

  tool('vizpex.system.list_presets', {
    title: 'List delivery presets',
    summary: 'List the six delivery presets (Reels/TikTok/Shorts, YouTube landscape, square feed, Netflix, BBC, DCMP) with safe areas and caption rules.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['presets', 'delivery', 'safe area', 'captions', 'loudness'],
    input_schema: obj({}),
    handler: async () => {
      const presets = listPresets();
      return {
        ok: true,
        count: presets.length,
        presets,
      };
    },
  }),

  tool('vizpex.system.get_preset', {
    title: 'Get delivery preset',
    summary: 'Return one delivery preset by id or alias, including safe-area pixels, caption rules and loudness targets.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['presets', 'safe area', 'loudness'],
    input_schema: obj({ preset: s.str('Preset id or alias (reels, tiktok, shorts, youtube, square, netflix, bbc, dcmp, accessible).', { default: 'social.reels_tiktok_shorts' }) }),
    handler: async (args) => {
      const preset = getPreset(args.preset);
      const safeRect = safeRectPixels(preset);
      return {
        ok: true,
        preset,
        safe_rect_px: safeRect,
        safe_rect_normalized: { x: preset.safe_area.left_pct / 100, y: preset.safe_area.top_pct / 100, width: 1 - (preset.safe_area.left_pct + preset.safe_area.right_pct) / 100, height: 1 - (preset.safe_area.top_pct + preset.safe_area.bottom_pct) / 100 },
      };
    },
  }),

  tool('vizpex.system.list_domains', {
    title: 'List tool domains',
    summary: 'List every tool domain with tool counts and example tool names.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['registry', 'domains', 'search'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const counts = ctx.registry.counts();
      return {
        ok: true,
        total_tools: counts.total,
        domains: counts.by_domain,
        examples: ctx.registry.domainListing?.() ?? [],
        by_profile: counts.by_profile,
        by_side_effect: counts.by_side_effect,
      };
    },
  }),

  tool('vizpex.recovery.status', {
    title: 'Recovery status',
    summary: 'List pending uncertain-outcome recovery records (with single-use acknowledgement tokens) and recent acknowledgements. Mutations stay blocked while any record is pending.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['recovery', 'safety', 'uncertain', 'token'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const pending = await ctx.recovery.getPending();
      const status = await ctx.recovery.status();
      const revision = await ctx.adapter.getRevision().catch(() => null);
      return {
        ok: true,
        blocked: status.blocked,
        pending_count: status.pending_count,
        pending: pending.map((record) => ({
          token: record.token,
          operation_id: record.operation_id,
          tool: record.tool,
          reason: record.reason,
          message: record.message,
          created_at: record.created_at,
          expected_revision: record.expected_revision,
          last_known_revision: record.last_known_revision,
        })),
        recent: status.recent,
        current_revision: revision,
        instruction: status.blocked
          ? 'The last host mutation ended with an uncertain outcome. Inspect the project state (vizpex.get_state_snapshot / vizpex.project.get_graph), reconcile manually if needed, then call vizpex.invoke_tool with vizpex.recovery.acknowledge and the token.'
          : 'No pending recovery records. Project mutations are allowed.',
      };
    },
  }),

  tool('vizpex.recovery.acknowledge', {
    title: 'Acknowledge recovery',
    summary: 'Consume a single-use recovery token after inspecting the editor, unblocking project mutations.',
    profile: 'editor',
    side_effect: 'none',
    tags: ['recovery', 'safety', 'uncertain', 'token', 'unblock'],
    input_schema: obj(
      {
        token: s.str('Single-use recovery token (rcv_...) from the HOST_RECOVERY_REQUIRED response or vizpex.recovery.status.', { minLength: 8 }),
        note: s.str('Operator note describing what was verified in the host.', { maxLength: 500 }),
      },
      ['token'],
    ),
    handler: async (args, ctx) => {
      const currentRevision = await ctx.adapter.getRevision().catch(() => null);
      const { record, remaining_pending } = await ctx.recovery.acknowledge(args.token, args.note, { current_revision: currentRevision });
      return {
        ok: true,
        acknowledged: true,
        operation_id: record.operation_id,
        acknowledged_at: record.acknowledged_at,
        note: record.acknowledgement_note,
        remaining_pending,
        blocked: remaining_pending > 0,
        current_revision: currentRevision,
        instruction: remaining_pending > 0 ? 'More recovery records are pending. Acknowledge them as well.' : 'Recovery complete. Re-read vizpex.get_state_snapshot and retry the edit with the fresh expected_revision.',
      };
    },
  }),

  tool('vizpex.checkpoint.create', {
    title: 'Create checkpoint',
    summary: 'Create a named checkpoint of the project graph that can be restored later.',
    profile: 'editor',
    side_effect: 'filesystem',
    tags: ['checkpoint', 'backup', 'restore'],
    input_schema: obj(
      {
        label: s.str('Human-readable checkpoint label.', { maxLength: 120, default: 'Manual checkpoint' }),
        expected_revision: s.int('Optional optimistic guard; checkpoint creation fails if the revision moved.', { min: 1 }),
      },
      [],
    ),
    handler: async (args, ctx) => {
      if (!ctx.adapter.createCheckpoint) throw new VizpexError('CHECKPOINTS_UNSUPPORTED', 'The connected editor adapter does not support named checkpoints.');
      const checkpoint = await ctx.adapter.createCheckpoint(args.label, args.expected_revision !== undefined ? { expectedRevision: args.expected_revision } : {});
      return { ok: true, checkpoint, checkpoints_supported: true };
    },
  }),

  tool('vizpex.checkpoint.list', {
    title: 'List checkpoints',
    summary: 'List named checkpoints plus automatic undo/redo checkpoints in the connected editor.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['checkpoint', 'undo', 'redo', 'history'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      if (!ctx.adapter.listCheckpoints) throw new VizpexError('CHECKPOINTS_UNSUPPORTED', 'The connected editor adapter does not expose checkpoints.');
      const checkpoints = await ctx.adapter.listCheckpoints();
      const currentRevision = await ctx.adapter.getRevision();
      return {
        ok: true,
        current_revision: currentRevision,
        count: checkpoints.length,
        checkpoints: checkpoints.map((item) => ({ ...item, is_current: item.revision === currentRevision })),
      };
    },
  }),

  tool('vizpex.checkpoint.rollback', {
    title: 'Roll back to checkpoint',
    summary: 'Restore the project graph from a named or automatic checkpoint. Admin profile only; requires expected_revision.',
    profile: 'admin',
    side_effect: 'project',
    tags: ['checkpoint', 'rollback', 'restore', 'undo'],
    input_schema: obj({ checkpoint_id: s.str('Checkpoint id from vizpex.checkpoint.list.', { minLength: 3 }) }, ['checkpoint_id']),
    handler: async (args, ctx) => {
      const expected = ctx.expectedRevision;
      if (expected === undefined) throw new VizpexError('EXPECTED_REVISION_REQUIRED', 'Rollback requires expected_revision.');
      const result = await ctx.adapter.rollback(args.checkpoint_id, { expectedRevision: expected });
      const graph = await ctx.adapter.getProjectGraph();
      return {
        ok: true,
        revision: result.revision,
        restored_from: result.restored_from,
        checkpoint_id: result.checkpoint_id,
        readback: { revision: graph.revision, active_sequence_id: graph.active_sequence_id, sequence_count: graph.sequences.length },
      };
    },
  }),

  tool('vizpex.checkpoint.undo', {
    title: 'Undo last edit',
    summary: 'Undo the most recent project mutation by restoring its automatic checkpoint. Admin profile only; requires expected_revision.',
    profile: 'admin',
    side_effect: 'project',
    tags: ['undo', 'history', 'checkpoint'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      if (!ctx.adapter.undo) throw new VizpexError('UNDO_UNSUPPORTED', 'The connected editor adapter does not support undo.');
      if (ctx.expectedRevision === undefined) throw new VizpexError('EXPECTED_REVISION_REQUIRED', 'Undo requires expected_revision.');
      const result = await ctx.adapter.undo({ expectedRevision: ctx.expectedRevision });
      const graph = await ctx.adapter.getProjectGraph();
      return { ok: true, revision: result.revision, restored_from: result.restored_from, checkpoint_id: result.checkpoint_id, readback: { revision: graph.revision, active_sequence_id: graph.active_sequence_id } };
    },
  }),

  tool('vizpex.checkpoint.redo', {
    title: 'Redo undone edit',
    summary: 'Re-apply the most recently undone edit. Admin profile only; requires expected_revision.',
    profile: 'admin',
    side_effect: 'project',
    tags: ['redo', 'history', 'checkpoint'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      if (!ctx.adapter.redo) throw new VizpexError('REDO_UNSUPPORTED', 'The connected editor adapter does not support redo.');
      if (ctx.expectedRevision === undefined) throw new VizpexError('EXPECTED_REVISION_REQUIRED', 'Redo requires expected_revision.');
      const result = await ctx.adapter.redo({ expectedRevision: ctx.expectedRevision });
      const graph = await ctx.adapter.getProjectGraph();
      return { ok: true, revision: result.revision, restored_from: result.restored_from, checkpoint_id: result.checkpoint_id, readback: { revision: graph.revision, active_sequence_id: graph.active_sequence_id } };
    },
  }),

  tool('vizpex.captions.reset_style', {
    title: 'Reset caption style',
    summary: 'Reset every caption style property to the Vizpex defaults.',
    side_effect: 'project',
    tags: ['captions', 'style', 'reset'],
    input_schema: obj({}),
    handler: async (_args, ctx) => {
      const applied = await applyAndReadback(ctx, [{ op: 'caption.style', changes: { ...DEFAULT_CAPTION_STYLE } }]);
      return appliedResponse(applied, { reset: Object.keys(DEFAULT_CAPTION_STYLE).length });
    },
  }),

  tool('vizpex.timecode.to_frames', {
    title: 'Timecode to frames',
    summary: 'Convert a timecode (HH:MM:SS:FF) to an absolute frame number and seconds, honouring drop-frame for 29.97/59.94/119.88.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['timecode', 'frames', 'drop frame'],
    input_schema: obj({ timecode: s.str('Timecode such as 00:01:23:12 or 00:01:23;12 (drop-frame).'), ...frameRateArgs }, ['timecode']),
    handler: async (args) => {
      const frames = parseTimecode(args.timecode, args.fps, args.drop_frame !== undefined ? { dropFrame: args.drop_frame } : {});
      const seconds = framesToSeconds(frames, args.fps);
      return { ok: true, timecode: args.timecode, frames, seconds: Math.round(seconds * 1e6) / 1e6 };
    },
  }),

  tool('vizpex.timecode.from_frames', {
    title: 'Frames to timecode',
    summary: 'Convert an absolute frame number to timecode and seconds.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['timecode', 'frames', 'drop frame'],
    input_schema: obj({ frames: s.int('Absolute frame number (>= 0).', { min: 0 }), ...frameRateArgs }, ['frames']),
    handler: async (args) => {
      const tc = formatTimecode(args.frames, args.fps, args.drop_frame !== undefined ? { dropFrame: args.drop_frame } : {});
      const seconds = framesToSeconds(args.frames, args.fps);
      return { ok: true, frames: args.frames, timecode: tc, seconds: Math.round(seconds * 1e6) / 1e6 };
    },
  }),

  tool('vizpex.timecode.seconds_to_timecode', {
    title: 'Seconds to timecode',
    summary: 'Convert seconds to a frame-accurate timecode string.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['timecode', 'seconds'],
    input_schema: obj({ seconds: s.num('Time in seconds (>= 0).', { min: 0 }), ...frameRateArgs }, ['seconds']),
    handler: async (args) => {
      const tc = secondsToTimecode(args.seconds, args.fps, args.drop_frame !== undefined ? { dropFrame: args.drop_frame } : {});
      const frames = secondsToFrames(args.seconds, args.fps);
      return { ok: true, seconds: args.seconds, frames, timecode: tc };
    },
  }),

  tool('vizpex.timecode.timecode_to_seconds', {
    title: 'Timecode to seconds',
    summary: 'Convert a timecode to seconds using exact rational frame-rate math.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['timecode', 'seconds'],
    input_schema: obj({ timecode: s.str('Timecode such as 00:00:05:15.'), ...frameRateArgs }, ['timecode']),
    handler: async (args) => {
      const seconds = timecodeToSeconds(args.timecode, args.fps, args.drop_frame !== undefined ? { dropFrame: args.drop_frame } : {});
      const frames = parseTimecode(args.timecode, args.fps, args.drop_frame !== undefined ? { dropFrame: args.drop_frame } : {});
      return { ok: true, timecode: args.timecode, seconds: Math.round(seconds * 1e6) / 1e6, frames };
    },
  }),

  tool('vizpex.timecode.info', {
    title: 'Frame rate info',
    summary: 'Describe a frame rate: nominal fps, exact rational rate, drop-frame default and frame duration.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['timecode', 'fps', 'drop frame', 'info'],
    input_schema: obj({ fps: frameRateArgs.fps }),
    handler: async (args) => {
      const rate = parseFrameRate(args.fps);
      return {
        ok: true,
        frame_rate: rate,
        drop_frame_default: rate.dropFrameDefault,
        timecode_separator: rate.dropFrameDefault ? ';' : ':',
        frames_per_hour: Math.round(3600 * rate.fps),
      };
    },
  }),

  tool('vizpex.timecode.convert', {
    title: 'Convert any time value',
    summary: 'Convert between seconds, frames and timecode in one call. Provide exactly one of seconds, frames, or timecode.',
    profile: 'readonly',
    side_effect: 'none',
    tags: ['timecode', 'convert', 'frames', 'seconds'],
    input_schema: obj(
      {
        seconds: s.num('Time in seconds.', { min: 0 }),
        frames: s.int('Absolute frame number.', { min: 0 }),
        timecode: s.str('Timecode string.'),
        ...frameRateArgs,
      },
      [],
    ),
    handler: async (args) => {
      const provided = [args.seconds !== undefined, args.frames !== undefined, args.timecode !== undefined].filter(Boolean).length;
      if (provided !== 1) throw new VizpexError('INVALID_ARGUMENTS', 'Provide exactly one of seconds, frames, or timecode.');
      const opts = args.drop_frame !== undefined ? { dropFrame: args.drop_frame } : {};
      let frames: number;
      if (args.frames !== undefined) frames = args.frames;
      else if (args.seconds !== undefined) frames = secondsToFrames(args.seconds, args.fps, 'round');
      else frames = parseTimecode(args.timecode, args.fps, opts);
      const seconds = framesToSeconds(frames, args.fps);
      const timecode = formatTimecode(frames, args.fps, opts);
      const rate = parseFrameRate(args.fps);
      return { ok: true, frame_rate: rate, frames, seconds: Math.round(seconds * 1e6) / 1e6, timecode };
    },
  }),
];

// Re-exported so docs/tests can call verifyConnection against the same config helpers.
export { verifyConnection };
