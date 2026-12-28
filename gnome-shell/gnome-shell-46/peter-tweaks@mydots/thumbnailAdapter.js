import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as WorkspaceThumbnail from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';

import {LabelEditor, WorkspaceLabelWidget} from './labels.js';
import {LabelBook, LabelFile} from './labelStore.js';
import {computeDropIndex, computeMarkerX} from './reorder.js';

const {ThumbnailState, ThumbnailsBox, WorkspaceThumbnail: Thumbnail} = WorkspaceThumbnail;

class ReorderSource {
    constructor(controller, thumbnail) {
        this.controller = controller;
        this.thumbnail = thumbnail;
        this.workspace = thumbnail.metaWorkspace;
    }

    getDragActor() {
        const clone = new Clutter.Clone({
            source: this.thumbnail,
            width: this.thumbnail.width,
            height: this.thumbnail.height,
        });
        clone.opacity = 220;
        return clone;
    }

    getDragActorSource() {
        return this.thumbnail;
    }
}

export class ThumbnailController {
    constructor() {
        this._injections = new InjectionManager();
        this._enabled = false;
        this._decorations = new Map();
        this._decorationActors = new WeakSet();

        this._labelFile = new LabelFile();
        this._labels = null;
        this._knownWorkspaces = [];
        this._thumbnailBoxes = new Set();
        this._thumbnailBoxSignals = new Map();
        this._mutterSettings = null;
        this._editor = null;
        this._pendingEditorId = 0;
        this._pendingEditorThumbnail = null;
        this._layoutId = 0;
        this._pendingLayouts = new Set();

        this._uiGroup = null;
        this._marker = null;
        this._dragSource = null;
        this._dropBox = null;
        this._dragMonitor = null;
    }

    enable() {
        if (this._enabled)
            return;

        this._enabled = true;
        this._uiGroup = Main.layoutManager.uiGroup;
        this._knownWorkspaces = this._getWorkspaces();
        this._labels = new LabelBook(this._knownWorkspaces, this._labelFile.load());
        this._editor = new LabelEditor(this._uiGroup);
        this._mutterSettings = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        this._mutterSettings.connectObject(
            'changed::dynamic-workspaces', () => this._syncThumbnailDecorations(),
            this);

        this._marker = new St.Widget({
            style_class: 'workspace-tweak-drop-marker',
            reactive: false,
            visible: false,
        });
        Shell.util_set_hidden_from_pick(this._marker, true);
        this._uiGroup.add_child(this._marker);

        global.workspace_manager.connectObject(
            'workspace-added', () => this._onWorkspaceTopologyChanged(),
            'workspace-removed', () => this._onWorkspaceTopologyChanged(),
            'workspaces-reordered', () => this._onWorkspaceTopologyChanged(),
            this);
        Main.overview.connectObject(
            'hidden', () => this._onOverviewHidden(),
            this);

        this._installPatches();

        for (const box of this._findThumbnailBoxes())
            this._registerThumbnailBox(box);
        this._syncThumbnailDecorations();
    }

    disable() {
        if (!this._enabled)
            return;

        this._enabled = false;
        this._injections.clear();
        global.workspace_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._mutterSettings?.disconnectObject(this);
        this._mutterSettings?.run_dispose();
        this._mutterSettings = null;

        this._cancelPendingEditor();
        this._cancelPendingLayouts();
        this._editor?.destroy();
        this._editor = null;
        this._endReorderDrag();

        for (const thumbnail of [...this._decorations.keys()])
            this._removeDecoration(thumbnail, true);

        for (const [box, signalId] of this._thumbnailBoxSignals) {
            try {
                box.disconnect(signalId);
            } catch {
                // The box was destroyed and its signal already disconnected.
            }
        }
        this._thumbnailBoxSignals.clear();
        this._thumbnailBoxes.clear();

        this._marker?.destroy();
        this._marker = null;
        this._uiGroup = null;
        this._labels = null;
        this._knownWorkspaces = [];
        this._decorationActors = new WeakSet();
    }

    _installPatches() {
        const thumbnailPrototype = Thumbnail?.prototype;
        const boxPrototype = ThumbnailsBox?.prototype;

        if (!thumbnailPrototype || !boxPrototype) {
            console.warn('Workspace Tweaks: overview thumbnail classes were not found');
            return;
        }

        this._patchMethod(thumbnailPrototype, '_isOverviewWindow', original => function (win) {
            const metaWindow = win?.get_meta_window?.();
            if (metaWindow?.is_on_all_workspaces?.())
                return false;
            return original.call(this, win);
        });

        this._patchMethod(boxPrototype, 'addThumbnails', original => {
            const controller = this;
            return function (start, count) {
                const existing = new Set(this._thumbnails ?? []);
                controller._registerThumbnailBox(this);
                const result = original.call(this, start, count);

                for (const thumbnail of this._thumbnails ?? []) {
                    if (!existing.has(thumbnail))
                        controller._decorateThumbnail(thumbnail);
                }
                return result;
            };
        });

        this._patchMethod(boxPrototype, 'handleDragOver', original => {
            const controller = this;
            return function (source, actor, x, y, time) {
                if (source instanceof ReorderSource && source.controller === controller) {
                    return controller._onReorderDragOver(this, source, x)
                        ? DND.DragMotionResult.MOVE_DROP
                        : DND.DragMotionResult.CONTINUE;
                }
                return original.call(this, source, actor, x, y, time);
            };
        });

        this._patchMethod(boxPrototype, 'acceptDrop', original => {
            const controller = this;
            return function (source, actor, x, y, time) {
                if (source instanceof ReorderSource && source.controller === controller)
                    return controller._onReorderDrop(this, source, x);
                return original.call(this, source, actor, x, y, time);
            };
        });

        this._patchMethod(boxPrototype, '_activateThumbnailAtPoint', original => {
            const controller = this;
            return function (stageX, stageY, time) {
                if (controller._isOverlayActorAt(stageX, stageY))
                    return;
                return original.call(this, stageX, stageY, time);
            };
        });
    }

    _patchMethod(prototype, name, createOverride) {
        if (typeof prototype[name] !== 'function') {
            console.warn(`Workspace Tweaks: ${name} was not found on ${prototype.constructor?.name ?? 'prototype'}`);
            return;
        }
        this._injections.overrideMethod(prototype, name, createOverride);
    }

    _findThumbnailsBox() {
        const overview = Main.overview._overview;
        return overview?.controls?._thumbnailsBox ??
            overview?._controls?._thumbnailsBox ??
            null;
    }

    _findThumbnailBoxes() {
        const overview = Main.overview._overview;
        const controls = overview?.controls ?? overview?._controls;
        const boxes = new Set();
        if (controls?._thumbnailsBox)
            boxes.add(controls._thumbnailsBox);

        const views = controls?._workspacesDisplay?._workspacesViews ?? [];
        for (const view of views) {
            if (view?._thumbnails)
                boxes.add(view._thumbnails);
        }
        return [...boxes];
    }

    _registerThumbnailBox(box) {
        if (!box || this._thumbnailBoxes.has(box))
            return;

        this._thumbnailBoxes.add(box);
        const signalId = box.connect('destroy', () => {
            this._thumbnailBoxSignals.delete(box);
            this._thumbnailBoxes.delete(box);
        });
        this._thumbnailBoxSignals.set(box, signalId);
    }

    _isPlaceholderWorkspace(workspace) {
        if (!workspace || !this._mutterSettings?.get_boolean('dynamic-workspaces'))
            return false;

        const manager = global.workspace_manager;
        const lastWorkspace = manager.get_workspace_by_index(manager.n_workspaces - 1);
        return workspace === lastWorkspace;
    }

    _isLiveThumbnail(thumbnail) {
        return thumbnail.metaWorkspace &&
            (thumbnail.state === undefined || thumbnail.state <= ThumbnailState.NORMAL);
    }

    _syncThumbnailDecorations() {
        if (!this._enabled)
            return;

        // In dynamic mode the last workspace is GNOME's empty placeholder for
        // creating another desktop, so it must stay free of our controls.
        for (const [thumbnail, decoration] of [...this._decorations]) {
            if (this._isPlaceholderWorkspace(decoration.workspace))
                this._removeDecoration(thumbnail, true);
        }

        for (const box of this._thumbnailBoxes) {
            for (const thumbnail of box._thumbnails ?? []) {
                if (!this._isLiveThumbnail(thumbnail) ||
                    this._isPlaceholderWorkspace(thumbnail.metaWorkspace))
                    continue;
                this._decorateThumbnail(thumbnail);
            }
        }
    }

    _getWorkspaces() {
        const manager = global.workspace_manager;
        return Array.from({length: manager.n_workspaces},
            (_unused, index) => manager.get_workspace_by_index(index));
    }

    openActiveWorkspaceLabelEditor() {
        if (!this._enabled || !Main.overview.visible)
            return;

        const workspace = global.workspace_manager.get_active_workspace();
        const box = this._findThumbnailsBox();
        const thumbnail = [...(box?._thumbnails ?? [])].find(candidate =>
            candidate.metaWorkspace === workspace && this._decorations.has(candidate));
        if (!thumbnail)
            return;

        this._openLabelEditor(this._decorations.get(thumbnail));
    }

    swapActiveWorkspace(direction) {
        if (!this._enabled || !Main.overview.visible)
            return;

        const manager = global.workspace_manager;
        const workspace = manager.get_active_workspace();
        const indexDelta = direction === 'left' ? -1 : 1;
        const delta = this._isRtl() ? -indexDelta : indexDelta;
        const targetIndex = workspace.index() + delta;
        if (targetIndex < 0 || targetIndex >= manager.n_workspaces)
            return;

        try {
            manager.reorder_workspace(workspace, targetIndex);
        } catch (error) {
            console.warn(`Workspace Tweaks: could not swap workspace: ${error.message}`);
        }
    }

    _saveLabels() {
        if (!this._labels)
            return;
        this._labelFile.save(this._labels.snapshot(this._getWorkspaces()));
    }

    _onWorkspaceTopologyChanged() {
        if (!this._labels)
            return;

        // Meta 46's workspace-added/removed signals carry only an index after the
        // change, so reconcile object identity against our previous list instead.
        const currentWorkspaces = this._getWorkspaces();
        const currentSet = new Set(currentWorkspaces);
        const previousSet = new Set(this._knownWorkspaces);

        for (const workspace of this._knownWorkspaces) {
            if (currentSet.has(workspace))
                continue;

            if (this._editor?.workspace === workspace)
                this._editor.cancel();
            this._cancelPendingEditorForWorkspace(workspace);
            this._labels.removeWorkspace(workspace);
        }

        for (const workspace of currentWorkspaces) {
            if (!previousSet.has(workspace))
                this._labels.addWorkspace(workspace);
        }

        this._knownWorkspaces = currentWorkspaces;
        this._saveLabels();
        this._syncThumbnailDecorations();
    }

    _onOverviewHidden() {
        this._cancelPendingEditor();
        this._editor?.cancel();
        this._clearMarker();
    }

    _decorateThumbnail(thumbnail) {
        if (!this._enabled || !thumbnail.metaWorkspace || this._decorations.has(thumbnail) ||
            this._isPlaceholderWorkspace(thumbnail.metaWorkspace))
            return;

        const labelWidget = new WorkspaceLabelWidget({
            onEdit: () => this._queueLabelEditor(thumbnail),
        });
        labelWidget.setLabel(this._labels.get(thumbnail.metaWorkspace));
        thumbnail.add_child(labelWidget.button);

        const handle = new St.Button({
            style_class: 'workspace-tweak-handle',
            reactive: true,
            can_focus: true,
            track_hover: true,
            accessible_name: 'Drag to reorder workspace',
            child: new St.Icon({
                icon_name: 'list-drag-handle-symbolic',
                icon_size: 12,
            }),
        });
        thumbnail.add_child(handle);

        const source = new ReorderSource(this, thumbnail);
        handle._delegate = source;
        const draggable = DND.makeDraggable(handle);
        draggable.connect('drag-begin', () => this._onReorderDragBegin(source));
        draggable.connect('drag-cancelled', () => this._onReorderDragCancelled(source));
        draggable.connect('drag-end', () => this._onReorderDragEnd(source));

        const decoration = {
            thumbnail,
            workspace: thumbnail.metaWorkspace,
            labelWidget,
            handle,
            source,
            draggable,
            allocationSignalId: 0,
            destroySignalId: 0,
            allocatedWidth: 0,
            allocatedHeight: 0,
        };
        this._decorations.set(thumbnail, decoration);
        this._decorationActors.add(labelWidget.button);
        this._decorationActors.add(handle);

        decoration.allocationSignalId = thumbnail.connect('notify::allocation',
            () => this._onThumbnailAllocationChanged(decoration));
        decoration.destroySignalId = thumbnail.connect('destroy',
            () => this._onThumbnailDestroyed(thumbnail));

        this._queueDecorationLayout(decoration);
    }

    _onThumbnailAllocationChanged(decoration) {
        // A thumbnail's width/height can reflect preferred child sizes before its
        // first allocation, so position the overlays from the actual allocation.
        const allocation = decoration.thumbnail.allocation;
        const width = allocation.get_width();
        const height = allocation.get_height();
        if (width <= 0 || height <= 0 ||
            (width === decoration.allocatedWidth && height === decoration.allocatedHeight))
            return;

        decoration.allocatedWidth = width;
        decoration.allocatedHeight = height;
        this._queueDecorationLayout(decoration);
    }

    _queueDecorationLayout(decoration) {
        this._pendingLayouts.add(decoration);
        if (this._layoutId)
            return;

        // Changing a child's size invalidates the thumbnail's allocation. Do it
        // after the current allocation cycle rather than re-entering it from the
        // thumbnail's notify::allocation handler.
        this._layoutId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._layoutId = 0;
            const pending = this._pendingLayouts;
            this._pendingLayouts = new Set();

            for (const pendingDecoration of pending) {
                if (this._decorations.get(pendingDecoration.thumbnail) === pendingDecoration)
                    this._layoutDecoration(pendingDecoration);
            }
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._layoutId, '[workspace-tweaks] layout thumbnails');
    }

    _cancelPendingLayouts() {
        if (this._layoutId) {
            GLib.source_remove(this._layoutId);
            this._layoutId = 0;
        }
        this._pendingLayouts.clear();
    }

    _layoutDecoration(decoration) {
        const {thumbnail, labelWidget, handle} = decoration;
        const allocation = thumbnail.allocation;
        const width = allocation.get_width();
        const height = allocation.get_height();
        if (width <= 0 || height <= 0)
            return;

        // Leave room for the label's margins and padding.
        labelWidget.fitToWidth(Math.max(12, width - 18));

        // set_size() fixes an actor's preferred size; clear the previous fixed
        // size so changes to the label text are reflected in the new measurement.
        labelWidget.button.set_size(-1, -1);
        const [, labelWidth] = labelWidget.button.get_preferred_width(-1);
        const [, labelHeight] = labelWidget.button.get_preferred_height(labelWidth);
        labelWidget.button.set_size(labelWidth, labelHeight);
        labelWidget.button.set_position(
            Math.round((width - labelWidth) / 2),
            Math.round(height - labelHeight - 3));

        handle.set_size(-1, -1);
        const [, handleWidth] = handle.get_preferred_width(-1);
        const [, handleHeight] = handle.get_preferred_height(handleWidth);
        handle.set_size(handleWidth, handleHeight);
        handle.set_position(3, 3);
    }

    _removeDecoration(thumbnail, destroyActors) {
        const decoration = this._decorations.get(thumbnail);
        if (!decoration)
            return;

        this._decorations.delete(thumbnail);
        this._decorationActors.delete(decoration.labelWidget.button);
        this._decorationActors.delete(decoration.handle);

        if (this._dragSource === decoration.source)
            this._endReorderDrag();
        if (this._editor?.workspace === decoration.workspace)
            this._editor.cancel();

        if (destroyActors) {
            thumbnail.disconnect(decoration.allocationSignalId);
            thumbnail.disconnect(decoration.destroySignalId);
            decoration.labelWidget.button.destroy();
            decoration.handle.destroy();
        }
    }

    _onThumbnailDestroyed(thumbnail) {
        const decoration = this._decorations.get(thumbnail);
        if (!decoration)
            return;

        this._decorations.delete(thumbnail);
        this._decorationActors.delete(decoration.labelWidget.button);
        this._decorationActors.delete(decoration.handle);

        if (this._dragSource === decoration.source)
            this._endReorderDrag();
        if (this._editor?.workspace === decoration.workspace)
            this._editor.cancel();
        if (this._pendingEditorThumbnail === thumbnail)
            this._cancelPendingEditor();
    }

    _queueLabelEditor(thumbnail) {
        if (!this._enabled)
            return;

        this._cancelPendingEditor();
        this._pendingEditorThumbnail = thumbnail;
        this._pendingEditorId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._pendingEditorId = 0;
            this._pendingEditorThumbnail = null;
            const decoration = this._decorations.get(thumbnail);
            if (this._enabled && decoration && Main.overview.visible)
                this._openLabelEditor(decoration);
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._pendingEditorId,
            '[workspace-tweaks] open label editor');
    }

    _cancelPendingEditor() {
        if (!this._pendingEditorId)
            return;
        GLib.source_remove(this._pendingEditorId);
        this._pendingEditorId = 0;
        this._pendingEditorThumbnail = null;
    }

    _cancelPendingEditorForWorkspace(workspace) {
        if (!this._pendingEditorId)
            return;
        const decoration = this._decorations.get(this._pendingEditorThumbnail);
        if (decoration?.workspace === workspace)
            this._cancelPendingEditor();
    }

    _openLabelEditor(decoration) {
        if (!this._editor || !this._labels)
            return;

        this._editor.open(decoration.thumbnail, {
            workspace: decoration.workspace,
            text: this._labels.get(decoration.workspace),
            onCommit: (workspace, text) => this._onLabelCommitted(workspace, text),
        });
    }

    _onLabelCommitted(workspace, text) {
        if (!this._labels)
            return;

        const label = this._labels.set(workspace, text);
        for (const decoration of this._decorations.values()) {
            if (decoration.workspace !== workspace)
                continue;
            decoration.labelWidget.setLabel(label);
            this._queueDecorationLayout(decoration);
        }
        this._saveLabels();
    }

    _isOverlayActorAt(stageX, stageY) {
        let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, stageX, stageY);
        while (actor) {
            if (this._decorationActors.has(actor))
                return true;
            actor = actor.get_parent();
        }
        return false;
    }

    _validThumbnails(box) {
        return (box._thumbnails ?? [])
            .filter(thumbnail => thumbnail.metaWorkspace &&
                (thumbnail.state === undefined || thumbnail.state <= ThumbnailState.NORMAL))
            .sort((a, b) => a.metaWorkspace.index() - b.metaWorkspace.index());
    }

    _isRtl() {
        return Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
    }

    _computeDropTarget(box, source, localX) {
        const thumbnails = this._validThumbnails(box);
        const sourceIndex = thumbnails.findIndex(thumbnail =>
            thumbnail.metaWorkspace === source.workspace);
        if (sourceIndex === -1)
            return null;

        const rects = thumbnails.map(thumbnail => ({
            x: thumbnail.x,
            width: thumbnail.width,
        }));
        return computeDropIndex(rects, localX, sourceIndex, this._isRtl());
    }

    _onReorderDragBegin(source) {
        this._dragSource = source;
        this._dropBox = null;
        this._marker?.hide();

        if (this._dragMonitor)
            return;

        this._dragMonitor = {
            dragMotion: dragEvent => this._onDragMonitorMotion(dragEvent),
        };
        DND.addDragMonitor(this._dragMonitor);
    }

    _onDragMonitorMotion(dragEvent) {
        if (this._dragSource && this._dropBox &&
            (!dragEvent.targetActor || !this._dropBox.contains(dragEvent.targetActor))) {
            this._dropBox = null;
            this._clearMarker();
        }
        return DND.DragMotionResult.CONTINUE;
    }

    _onReorderDragOver(box, source, localX) {
        if (!this._dragSource)
            this._onReorderDragBegin(source);

        const targetIndex = this._computeDropTarget(box, source, localX);
        if (targetIndex === null) {
            this._dropBox = null;
            this._clearMarker();
            return false;
        }

        this._dropBox = box;
        this._updateMarker(box, source, targetIndex);
        return true;
    }

    _updateMarker(box, source, targetIndex) {
        if (!this._marker)
            return;

        const thumbnails = this._validThumbnails(box);
        const sourceIndex = thumbnails.findIndex(thumbnail =>
            thumbnail.metaWorkspace === source.workspace);
        if (sourceIndex === -1) {
            this._clearMarker();
            return;
        }

        const rects = thumbnails.map(thumbnail => {
            const [x, y] = thumbnail.get_transformed_position();
            const [width, height] = thumbnail.get_transformed_size();
            return {x, y, width, height};
        });
        const markerX = computeMarkerX(rects, targetIndex, sourceIndex, this._isRtl(), 4);
        if (markerX === null) {
            this._clearMarker();
            return;
        }

        if (targetIndex === source.workspace.index()) {
            this._clearMarker();
            return;
        }

        const top = Math.min(...rects.map(rect => rect.y));
        const bottom = Math.max(...rects.map(rect => rect.y + rect.height));
        this._marker.set_position(Math.round(markerX - 2), Math.round(top - 2));
        this._marker.set_size(4, Math.round(bottom - top + 4));
        this._marker.show();
        this._uiGroup.set_child_above_sibling(this._marker, null);
    }

    _clearMarker() {
        this._marker?.hide();
    }

    _onReorderDrop(box, source, localX) {
        if (!this._dragSource)
            return false;

        const targetIndex = this._computeDropTarget(box, source, localX);
        const workspace = source.workspace;
        const currentIndex = workspace.index();
        this._endReorderDrag();

        if (targetIndex === null || currentIndex < 0 || targetIndex === currentIndex)
            return true;

        try {
            global.workspace_manager.reorder_workspace(workspace, targetIndex);
        } catch (error) {
            console.warn(`Workspace Tweaks: could not reorder workspace: ${error.message}`);
        }
        return true;
    }

    _onReorderDragCancelled(source) {
        if (this._dragSource === source)
            this._endReorderDrag();
    }

    _onReorderDragEnd(source) {
        if (this._dragSource === source)
            this._endReorderDrag();
    }

    _endReorderDrag() {
        if (this._dragMonitor) {
            DND.removeDragMonitor(this._dragMonitor);
            this._dragMonitor = null;
        }
        this._dragSource = null;
        this._dropBox = null;
        this._clearMarker();
    }
}
