import { lstatSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function literal(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

// A zsh builtin runs in the shell's own foreground group. Only ZLE knows
// whether it is reading a new command (as opposed to read, vared or a
// continuation). Keep the signal outside the PTY and the user's dotfiles.
function startup(dir: string, original: string | undefined): string {
  const restore = original === undefined ? "unset ZDOTDIR" : "export ZDOTDIR=" + literal(original);
  const marker = literal(join(dir, "idle-")) + "$$";
  return `${restore}
function __ccw_zle_busy {
  builtin zf_rmdir -- ${marker} 2>/dev/null || :
}
function __ccw_zle_idle {
  if [[ $CONTEXT == start ]]; then
    builtin zf_mkdir -- ${marker} 2>/dev/null || :
  else
    __ccw_zle_busy
  fi
  return 0
}
function __ccw_install_zle {
  emulate -L zsh
  precmd_functions=(\${precmd_functions:#__ccw_install_zle})
  # Load only prefixed builtins. Don't replace mkdir/rmdir or spawn helpers.
  builtin zmodload -F zsh/files b:zf_mkdir b:zf_rmdir 2>/dev/null || return 0
  builtin autoload -Uz add-zle-hook-widget
  # Chain the profile's existing widgets. Never install the idle signal
  # without its inverse. preexec also covers a skipped finish widget.
  if add-zle-hook-widget line-finish __ccw_zle_busy 2>/dev/null; then
    preexec_functions+=(__ccw_zle_busy)
    add-zle-hook-widget line-init __ccw_zle_idle 2>/dev/null
  fi
  return 0
}
precmd_functions+=(__ccw_install_zle)
if [[ -r "\${ZDOTDIR-$HOME}/.zshenv" ]]; then
  builtin source "\${ZDOTDIR-$HOME}/.zshenv"
fi
`;
}

// Bootstrap through the first startup file only. Restore ZDOTDIR before
// reading the user's .zshenv so zsh loads the remaining login files normally.
export function prepareZshPrompt(env: Record<string, string>) {
  let dir: string | undefined;
  function dispose() {
    if (!dir) return;
    try {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    } catch {
      // A failed temporary directory cleanup must never block PTY shutdown.
    }
  }
  try {
    dir = mkdtempSync(resolve(tmpdir(), "ccw-zsh-"));
    writeFileSync(join(dir, ".zshenv"), startup(dir, env.ZDOTDIR), { flag: "wx", mode: 0o600 });
    env.ZDOTDIR = dir;
  } catch {
    // Start the unmodified shell and defer expiry if we cannot observe it.
    dispose();
  }
  return {
    dispose,
    // A plugin can short-circuit the finish widget or replace preexec.
    // Revoke the previous prompt before submitting a line, never after
    // writing to the PTY (a fast command may already have a new prompt).
    beforeInput(pid: number, data: string) {
      if (!dir || !/[\r\n]/.test(data)) return;
      try {
        rmdirSync(join(dir, "idle-" + pid));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") dispose();
      }
    },
    isIdle(pid: number): boolean {
      try {
        return !!dir && lstatSync(join(dir, "idle-" + pid), { throwIfNoEntry: false })?.isDirectory() === true;
      } catch {
        return false;
      }
    },
  };
}
