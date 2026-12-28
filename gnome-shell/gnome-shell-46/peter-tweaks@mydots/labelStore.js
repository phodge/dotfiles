import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const MAX_LABEL_LENGTH = 24;
const LABEL_FILE_VERSION = 1;

export function normalizeLabel(text) {
    if (typeof text !== 'string')
        return '';

    const compact = text.replace(/\s+/g, ' ').trim();
    // Count code points so a multi-unit character (eg an emoji) is never split.
    return [...compact].slice(0, MAX_LABEL_LENGTH).join('').trimEnd();
}

export class LabelBook {
    constructor(workspaces = [], savedLabels = []) {
        this._labels = new Map();
        workspaces.forEach((workspace, index) => {
            const label = normalizeLabel(savedLabels[index] ?? '');
            if (label)
                this._labels.set(workspace, label);
        });
    }

    addWorkspace(workspace) {
        this._labels.delete(workspace);
    }

    removeWorkspace(workspace) {
        this._labels.delete(workspace);
    }

    get(workspace) {
        return this._labels.get(workspace) ?? '';
    }

    set(workspace, text) {
        const label = normalizeLabel(text);
        if (label)
            this._labels.set(workspace, label);
        else
            this._labels.delete(workspace);
        return label;
    }

    snapshot(workspaces) {
        return workspaces.map(workspace => this._labels.get(workspace) ?? '');
    }
}

export function defaultLabelFilePath() {
    return GLib.build_filenamev([
        GLib.get_user_config_dir(),
        'workspace-tweaks',
        'labels.json',
    ]);
}

export class LabelFile {
    constructor(path = defaultLabelFilePath()) {
        this._path = path;
    }

    load() {
        if (!GLib.file_test(this._path, GLib.FileTest.EXISTS))
            return [];

        try {
            const [ok, contents] = GLib.file_get_contents(this._path);
            if (!ok)
                return [];

            const data = JSON.parse(new TextDecoder().decode(contents));
            if (data?.version !== LABEL_FILE_VERSION || !Array.isArray(data.labels)) {
                console.warn(`Workspace Tweaks: ignoring unsupported label file ${this._path}`);
                return [];
            }

            return data.labels.map(label => normalizeLabel(label));
        } catch (error) {
            console.warn(`Workspace Tweaks: could not read label file ${this._path}: ${error.message}`);
            return [];
        }
    }

    save(labels) {
        const parent = GLib.path_get_dirname(this._path);
        try {
            GLib.mkdir_with_parents(parent, 0o700);
            const contents = new TextEncoder().encode(`${JSON.stringify({
                version: LABEL_FILE_VERSION,
                labels,
            })}\n`);
            Gio.File.new_for_path(this._path).replace_contents(
                contents, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        } catch (error) {
            console.warn(`Workspace Tweaks: could not write label file ${this._path}: ${error.message}`);
        }
    }
}
