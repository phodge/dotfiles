import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

const EMPTY_LABEL_TEXT = 'T';

export class WorkspaceLabelWidget {
    constructor({onEdit}) {
        this._onEdit = onEdit;
        this._label = new St.Label({
            text: EMPTY_LABEL_TEXT,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._label.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        this.button = new St.Button({
            style_class: 'workspace-tweak-label',
            reactive: true,
            can_focus: true,
            track_hover: true,
            child: this._label,
        });
        this.button.connect('clicked', () => this._onEdit());
        this.setLabel('');
    }

    setLabel(text) {
        this._text = text;
        this._label.set_text(text || EMPTY_LABEL_TEXT);

        if (text) {
            this.button.remove_style_class_name('workspace-tweak-label-empty');
            this.button.accessible_name = `Edit workspace label: ${text}`;
        } else {
            this.button.add_style_class_name('workspace-tweak-label-empty');
            this.button.accessible_name = 'Add workspace label';
        }
    }

    fitToWidth(maxWidth) {
        this._label.set_width(-1);
        this._label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._label.set_text(this._text || EMPTY_LABEL_TEXT);

        const [, naturalWidth] = this._label.get_preferred_width(-1);
        if (naturalWidth <= maxWidth)
            return;

        // St.Label only applies ellipsis once it has a bounded width. Using the
        // natural width for short labels keeps the pill compact.
        this._label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this._label.set_width(maxWidth);
    }
}

export class LabelEditor {
    constructor(uiGroup) {
        this._uiGroup = uiGroup;
        this._workspace = null;
        this._entry = null;
        this._catcher = null;
        this._onCommit = null;
    }

    get workspace() {
        return this._workspace;
    }

    open(anchor, {workspace, text, onCommit}) {
        this.cancel();

        this._workspace = workspace;
        this._onCommit = onCommit;

        // Clicks outside the entry commit and are consumed, so dismissing the
        // editor cannot accidentally switch workspaces or close the overview.
        this._catcher = new Clutter.Actor({
            reactive: true,
            x: 0,
            y: 0,
            width: global.screen_width,
            height: global.screen_height,
        });
        this._catcher.connect('button-press-event', () => {
            this.commit();
            return Clutter.EVENT_STOP;
        });
        this._catcher.connect('touch-event', () => {
            this.commit();
            return Clutter.EVENT_STOP;
        });
        this._uiGroup.add_child(this._catcher);

        this._entry = new St.Entry({
            style_class: 'workspace-tweak-label-entry',
            can_focus: true,
            text,
            hint_text: 'Workspace label',
        });
        this._entry.clutter_text.connect('activate', () => this.commit());
        this._entry.clutter_text.connect('key-press-event', (_text, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape) {
                this.cancel();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
        this._uiGroup.add_child(this._entry);
        this._uiGroup.set_child_above_sibling(this._entry, null);

        this._position(anchor);
        this._entry.grab_key_focus();
        this._entry.clutter_text.set_selection(0, -1);
    }

    commit() {
        if (!this._entry)
            return;

        const workspace = this._workspace;
        const text = this._entry.get_text();
        const onCommit = this._onCommit;
        this._destroy();

        onCommit?.(workspace, text);
    }

    cancel() {
        if (!this._entry)
            return;
        this._destroy();
    }

    destroy() {
        this.cancel();
    }

    _position(anchor) {
        const width = 220;
        const [anchorX, anchorY] = anchor.get_transformed_position();
        const [anchorWidth, anchorHeight] = anchor.get_transformed_size();
        const [, entryHeight] = this._entry.get_preferred_height(width);

        const maxX = Math.max(12, global.screen_width - width - 12);
        const x = Math.max(12, Math.min(Math.round(anchorX + anchorWidth / 2 - width / 2), maxX));
        let y = Math.round(anchorY + anchorHeight + 6);
        if (y + entryHeight > global.screen_height - 12)
            y = Math.round(anchorY - entryHeight - 6);

        this._entry.set_size(width, entryHeight);
        this._entry.set_position(x, Math.max(12, y));
    }

    _destroy() {
        const entry = this._entry;
        const catcher = this._catcher;

        this._entry = null;
        this._catcher = null;
        this._workspace = null;
        this._onCommit = null;

        entry?.destroy();
        catcher?.destroy();
    }
}
