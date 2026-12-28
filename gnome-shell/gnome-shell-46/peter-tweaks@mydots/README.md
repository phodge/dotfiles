# Workspace Tweaks

A GNOME Shell extension for the workspace preview strip in the overview.

## Features

- **Reorder workspaces:** Drag the grip in the top-left corner of a workspace
  preview. Clicking previews, dragging windows within previews, and dragging
  windows from the main workspace view onto previews keep GNOME's normal
  behavior.
- **Workspace labels:** Click a label, or the faint serif `T` on an
  unlabelled preview, to edit it. Enter or clicking away saves; Escape cancels. Clearing
  the text removes the label. Labels are limited to 24 characters and may be
  ellipsized on narrow previews. They follow workspaces through reorders and
  are restored by position after a Shell restart. In dynamic-workspace mode,
  the empty trailing workspace used to create another desktop is left
  undecorated.
- **Hide sticky windows:** Windows set to "Always on Visible Workspace" are
  omitted from every overview thumbnail. They remain visible in the main
  workspace view.
- **Keyboard shortcuts:** Optional shortcuts to edit the active workspace's
  label or swap the active workspace left/right. They only work while the
  overview is open and are unbound by default.

## Keyboard shortcuts

Bind shortcuts with `dconf`, using an empty list to unbind an action:

```sh
dconf write /org/gnome/shell/extensions/peter-tweaks/add-workspace-label "['<Super><Alt>l']"
dconf write /org/gnome/shell/extensions/peter-tweaks/swap-workspace-left "['<Super><Shift>Left']"
dconf write /org/gnome/shell/extensions/peter-tweaks/swap-workspace-right "['<Super><Shift>Right']"
```

Each key accepts multiple accelerator strings. Changes take effect immediately
while the extension is enabled.

Avoid accelerators already used by GNOME or Mutter. In particular,
`<Super>Left` and `<Super>Right` are normally window-tiling shortcuts, and
Mutter cannot reliably dispatch the same accelerator to both tiling and an
extension action. Rebinding or disabling the conflicting system shortcut is
required before using it for a workspace action.

## Enabling

The dotfiles `ubuntu/HOMELY.py` links this directory to
`~/.local/share/gnome-shell/extensions/peter-tweaks@mydots`. After logging
out and back in, enable it with:

```sh
gnome-extensions enable peter-tweaks@mydots
```

## Files and state

Labels are stored in `$XDG_CONFIG_HOME/workspace-tweaks/labels.json` (usually
`~/.config/workspace-tweaks/labels.json`).

The extension targets GNOME Shell 46. It patches a small number of methods in
GNOME Shell's workspace thumbnail implementation; those patches are isolated in
`thumbnailAdapter.js` and restored when the extension is disabled.

## Development

Pure logic tests can be run without a GNOME session:

```sh
gjs -m gnome-shell/gnome-shell-46/tests/run.js
```

After editing the GSettings schema, recompile and commit `gschemas.compiled`:

```sh
glib-compile-schemas --strict gnome-shell/gnome-shell-46/peter-tweaks@mydots/schemas
```

To try changes in a nested GNOME Shell, symlink the extension directory into
the nested session's `~/.local/share/gnome-shell/extensions/` and restart that
session. Under Wayland, the main session only discovers the extension after
logging out and back in.
