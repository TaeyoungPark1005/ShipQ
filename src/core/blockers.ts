import type { Platform, ReleaseType, Slot } from '../types.js';

interface Input {
  globalPaused: boolean;
  appPaused: boolean;
  slot: Slot;
  active: boolean;
  autoSubmit: boolean;
  headUnapproved: boolean;
  hasApproved: boolean;
  preflightFailed?: boolean;
  notesMissing: boolean;
  writeEnabled: boolean;
  platform: Platform;
  releaseType: ReleaseType;
}

export function blockers(input: Input): string[] {
  const codes: string[] = [];
  if (input.globalPaused) codes.push('global_paused');
  if (input.appPaused) codes.push('app_paused');
  if (input.slot === 'OCCUPIED') codes.push('slot_occupied');
  if (input.slot === 'REJECTED') codes.push('slot_rejected');
  if (input.slot === 'UNKNOWN') codes.push('slot_unknown');
  if (input.active) codes.push('active_submission');
  if (input.autoSubmit && input.headUnapproved) codes.push('head_unapproved');
  if (!input.hasApproved) codes.push('no_approved_item');
  if (input.notesMissing) codes.push('notes_missing');
  if (input.preflightFailed) codes.push('preflight_failed');
  if (!input.autoSubmit) codes.push('auto_submit_off');
  if (!input.writeEnabled) codes.push('write_approval_missing');
  if (input.platform === 'android' && input.releaseType === 'MANUAL') codes.push('play_manual_unsupported');
  return codes;
}
