export const CHECKPOINT_PREVIEW_TIMEOUT_MS = 30_000;
export const CHECKPOINT_RESTORE_TIMEOUT_MS = 5 * 60_000;
/** Replaceable in tests to exercise the preview/restore timeout boundary quickly. */
export const checkpointTimeouts = {
  preview: CHECKPOINT_PREVIEW_TIMEOUT_MS,
  restore: CHECKPOINT_RESTORE_TIMEOUT_MS,
};
