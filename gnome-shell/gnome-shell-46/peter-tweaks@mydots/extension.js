import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ThumbnailController} from './thumbnailAdapter.js';

export default class WorkspaceTweaksExtension extends Extension {
    enable() {
        this._controller = new ThumbnailController();
        this._controller.enable();

        this._settings = this.getSettings();
        this._keybindings = [
            ['add-workspace-label',
                () => this._controller?.openActiveWorkspaceLabelEditor()],
            ['swap-workspace-left',
                () => this._controller?.swapActiveWorkspace('left')],
            ['swap-workspace-right',
                () => this._controller?.swapActiveWorkspace('right')],
        ];

        for (const [name, handler] of this._keybindings) {
            Main.wm.addKeybinding(
                name,
                this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.OVERVIEW,
                handler);
        }
    }

    disable() {
        for (const [name] of this._keybindings ?? [])
            Main.wm.removeKeybinding(name);

        this._keybindings = [];
        this._settings = null;
        this._controller?.disable();
        this._controller = null;
    }
}
