import { randomBytes } from "node:crypto";
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync,
  rmdirSync, rmSync, writeFileSync, writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function literal(value: string): string {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

// A zsh builtin runs in the shell's own foreground group. Only ZLE knows
// whether it is reading a new command (as opposed to read, vared or a
// continuation). Keep the signal outside the PTY and the user's dotfiles.
function startup(dir: string, original: string | undefined): string {
  const restore = original === undefined ? "unset ZDOTDIR" : "export ZDOTDIR=" + literal(original);
  const marker = literal(join(dir, "idle-")) + "$$";
  const fifo = literal(join(dir, "probe"));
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
# A key binding can run for minutes between line-init and line-finish.
# Only the top-level key loop may answer, even when a nested read -k or
# recursive-edit inside a widget dispatches file descriptor handlers.
function __ccw_zle_ack {
  emulate -L zsh
  local token
  builtin sysread -i "$1" -s 32 token || return 1
  if [[ $CONTEXT == start && $ZLE_RECURSIVE == 0 && $#funcstack == 2 &&
        $funcstack[2] == __ccw_zle_probe && $#token == 32 && $token != *[^0-9a-f]* ]]; then
    builtin zf_mkdir -- ${literal(join(dir, "check-"))}"$token"/idle-$$ 2>/dev/null || :
  fi
  return 0
}
function __ccw_zle_probe {
  # Don't change LASTWIDGET, input, or the user's key bindings.
  builtin zle __ccw_zle_ack -f nolast -- "$1" 2>/dev/null || builtin zle -F "$1" 2>/dev/null
  return 0
}
function __ccw_install_zle {
  emulate -L zsh
  precmd_functions=(\${precmd_functions:#__ccw_install_zle})
  # Load only prefixed builtins. Don't replace mkdir/rmdir or spawn helpers.
  builtin zmodload -F zsh/files b:zf_mkdir b:zf_rmdir 2>/dev/null || return 0
  builtin zmodload -F zsh/parameter p:funcstack 2>/dev/null || return 0
  builtin zmodload -F zsh/system b:sysopen b:sysread 2>/dev/null || return 0
  local fd
  command /usr/bin/mkfifo -m 600 ${fifo} 2>/dev/null || return 0
  builtin sysopen -rw -o nonblock,cloexec,nofollow -u fd ${fifo} 2>/dev/null || return 0
  if ! builtin zle -N __ccw_zle_ack 2>/dev/null || ! builtin zle -F "$fd" __ccw_zle_probe 2>/dev/null; then
    exec {fd}>&-
    return 0
  fi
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
    // macOS zsh 5.9 sysopen fails on multibyte pathnames. Only the private
    // bootstrap needs an ASCII path. The user's HOME and ZDOTDIR stay intact.
    const temp = resolve(tmpdir());
    dir = mkdtempSync(join(/^[ -~]+$/.test(temp) ? temp : "/tmp", "ccw-zsh-"));
    writeFileSync(join(dir, ".zshenv"), startup(dir, env.ZDOTDIR), { flag: "wx", mode: 0o600 });
    env.ZDOTDIR = dir;
  } catch {
    // Start the unmodified shell and defer expiry if we cannot observe it.
    dispose();
  }
  function isIdle(pid: number): boolean {
    try {
      return !!dir && lstatSync(join(dir, "idle-" + pid), { throwIfNoEntry: false })?.isDirectory() === true;
    } catch {
      return false;
    }
  }
  return {
    dispose,
    isIdle,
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
    async confirmIdle(pid: number): Promise<boolean> {
      if (!dir || !isIdle(pid)) return false;
      // Only probe at expiry. No reader, a full FIFO, or a slow widget all
      // defer cleanup. A late answer cannot recreate a previous check directory.
      const token = randomBytes(16).toString("hex");
      const check = join(dir, "check-" + token);
      let created = false;
      try {
        mkdirSync(check, { mode: 0o700 });
        created = true;
        const fd = openSync(join(dir, "probe"), constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        try {
          if (!fstatSync(fd).isFIFO() || writeSync(fd, token) !== token.length) return false;
        } finally {
          closeSync(fd);
        }
        for (let attempt = 0; attempt < 25; attempt++) {
          await delay(20);
          if (!isIdle(pid)) return false;
          if (lstatSync(join(check, "idle-" + pid), { throwIfNoEntry: false })?.isDirectory()) return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        if (created) {
          try { rmSync(check, { recursive: true, force: true }); }
          catch { /* dispose retries the whole directory at shutdown */ }
        }
      }
    },
  };
}
