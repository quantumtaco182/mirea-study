#!/usr/bin/env fish
set -l script_dir (path dirname (status filename))
if test (count $argv) -eq 1; and test "$argv[1]" = --help
    exec node "$script_dir/cli.mjs" $argv
end

# Hold the OS lock through every interactive command and Firefox shutdown.
set -l lock_dir "$HOME/.local/state/mirea-study"
if not command -q flock; or not mkdir -p -m 700 -- "$lock_dir" 2>/dev/null
    echo '{"ok":false,"error":{"code":"SETUP_REQUIRED","message":"MIREA needs flock and access to ~/.local/state/mirea-study for its browser lock."}}'
    exit 1
end
exec flock --exclusive --no-fork -- "$lock_dir" node "$script_dir/cli.mjs" $argv
