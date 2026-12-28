import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {LabelBook, LabelFile, MAX_LABEL_LENGTH, normalizeLabel} from '../peter-tweaks@mydots/labelStore.js';
import {computeDropIndex, computeMarkerX} from '../peter-tweaks@mydots/reorder.js';

let failures = 0;
let passes = 0;

function assertEqual(actual, expected, message = '') {
    if (Object.is(actual, expected))
        return;
    throw new Error(`${message}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
}

function test(name, fn) {
    try {
        fn();
        passes++;
        print(`ok - ${name}`);
    } catch (error) {
        failures++;
        print(`not ok - ${name}\n${error.message}`);
    }
}

function rects(positions, width) {
    return positions.map(x => ({x, width}));
}

function centers(positions, width) {
    return positions.map(x => x + width / 2);
}

test('normalizeLabel collapses surrounding and repeated whitespace', () => {
    assertEqual(normalizeLabel('  Work    stuff \n'), 'Work stuff');
});

test('normalizeLabel limits length without splitting an emoji', () => {
    const result = normalizeLabel('😀'.repeat(MAX_LABEL_LENGTH + 2));
    assertEqual([...result].length, MAX_LABEL_LENGTH);
    assertEqual(result, '😀'.repeat(MAX_LABEL_LENGTH));
});

test('normalizeLabel treats non-strings and whitespace as empty', () => {
    assertEqual(normalizeLabel(undefined), '');
    assertEqual(normalizeLabel('   '), '');
});

test('normalizeLabel trims a trailing space exposed by truncation', () => {
    const prefix = 'a'.repeat(MAX_LABEL_LENGTH - 1);
    assertEqual(normalizeLabel(`${prefix} b`), prefix);
});

test('LabelBook restores labels by workspace index and skips empty entries', () => {
    const workspaces = ['a', 'b', 'c'];
    const book = new LabelBook(workspaces, ['Code', '', 'Music']);
    assertEqual(book.get('a'), 'Code');
    assertEqual(book.get('b'), '');
    assertEqual(book.get('c'), 'Music');
});

test('LabelBook labels follow workspace objects when their order changes', () => {
    const a = {name: 'a'};
    const b = {name: 'b'};
    const book = new LabelBook([a, b], ['Code', 'Music']);
    assertEqual(book.snapshot([b, a]).join('|'), 'Music|Code');
});

test('LabelBook set normalizes values and clears empty labels', () => {
    const workspace = {};
    const book = new LabelBook([workspace], []);
    assertEqual(book.set(workspace, '  New   name  '), 'New name');
    assertEqual(book.get(workspace), 'New name');
    assertEqual(book.set(workspace, '   '), '');
    assertEqual(book.snapshot([workspace]).join('|'), '');
});

test('LabelBook addWorkspace and removeWorkspace update snapshots', () => {
    const a = {};
    const b = {};
    const book = new LabelBook([a], ['Code']);
    book.addWorkspace(b);
    book.set(b, 'Music');
    assertEqual(book.snapshot([a, b]).join('|'), 'Code|Music');
    book.removeWorkspace(a);
    assertEqual(book.snapshot([b]).join('|'), 'Music');
    book.addWorkspace(a);
    assertEqual(book.snapshot([b, a]).join('|'), 'Music|');
});

test('LabelFile loads an empty list when no file exists', () => {
    const dir = GLib.dir_make_tmp('workspace-tweaks-test-XXXXXX');
    const file = new LabelFile(GLib.build_filenamev([dir, 'missing.json']));
    assertEqual(file.load().length, 0);
    GLib.rmdir(dir);
});

test('LabelFile save and load round trip labels', () => {
    const dir = GLib.dir_make_tmp('workspace-tweaks-test-XXXXXX');
    const path = GLib.build_filenamev([dir, 'labels.json']);
    try {
        const file = new LabelFile(path);
        file.save(['Code', '', 'Music']);
        assertEqual(JSON.stringify(file.load()), JSON.stringify(['Code', '', 'Music']));
    } finally {
        Gio.File.new_for_path(path).delete(null);
        GLib.rmdir(dir);
    }
});

test('computeDropIndex drags the first workspace to the end', () => {
    const width = 100;
    const positions = [0, 110, 220];
    const allCenters = centers(positions, width);
    const target = computeDropIndex(rects(positions, width), allCenters[2] + 1, 0);
    assertEqual(target, 2);
});

test('computeDropIndex drags the last workspace to the start', () => {
    const width = 80;
    const positions = [0, 90, 180, 270];
    const allCenters = centers(positions, width);
    const target = computeDropIndex(rects(positions, width), allCenters[0] - 1, 3);
    assertEqual(target, 0);
});

test('computeDropIndex uses the remaining thumbnail centers when dragging right', () => {
    const width = 100;
    const positions = [0, 110, 220];
    const allCenters = centers(positions, width);
    const target = computeDropIndex(rects(positions, width), allCenters[2] + 1, 1);
    assertEqual(target, 2);
});

test('computeDropIndex mirrors pointer comparisons for RTL layouts', () => {
    const width = 100;
    // Workspace-index order is right-to-left in RTL.
    const positions = [220, 110, 0];
    const allCenters = centers(positions, width);
    assertEqual(computeDropIndex(rects(positions, width), allCenters[2] - 1, 0, true), 2);
    assertEqual(computeDropIndex(rects(positions, width), allCenters[0] + 1, 2, true), 0);
});

test('computeMarkerX inserts an LTR marker after the last remaining thumbnail', () => {
    const width = 100;
    const positions = [0, 110, 220];
    const spacing = 10;
    const marker = computeMarkerX(rects(positions, width), 2, 1, false, spacing);
    assertEqual(marker, positions[2] + width + spacing / 2);
});

test('computeMarkerX inserts an LTR marker between remaining thumbnails', () => {
    const width = 100;
    const positions = [0, 110, 220];
    const spacing = 10;
    const marker = computeMarkerX(rects(positions, width), 1, 0, false, spacing);
    assertEqual(marker, (positions[1] + width + positions[2]) / 2);
});

test('computeMarkerX mirrors target indices for RTL layouts', () => {
    const width = 100;
    const spacing = 10;
    const positions = [220, 110, 0];
    const marker = computeMarkerX(rects(positions, width), 0, 2, true, spacing);
    assertEqual(marker, positions[0] + width + spacing / 2);
});

print(`\n${passes} passed, ${failures} failed`);
if (failures > 0)
    imports.system.exit(1);
