/**
 * Compute the final workspace index after dragging a thumbnail over a strip.
 *
 * @param {Array<{x: number, width: number}>} rects Thumbnails in workspace-index order.
 * @param {number} pointerX Pointer position in the same coordinate space as rects.
 * @param {number} sourceIndex Index of the dragged workspace in rects.
 * @param {boolean} rtl Whether workspace index zero is displayed on the right.
 * @returns {number} The final index passed to Meta.WorkspaceManager.reorder_workspace().
 */
export function computeDropIndex(rects, pointerX, sourceIndex, rtl = false) {
    if (rects.length === 0)
        return 0;

    let targetIndex = 0;
    rects.forEach((rect, index) => {
        if (index === sourceIndex)
            return;

        const center = rect.x + rect.width / 2;
        if (rtl ? center > pointerX : center < pointerX)
            targetIndex++;
    });

    return Math.max(0, Math.min(rects.length - 1, targetIndex));
}

/**
 * Compute where to draw the insertion marker for a workspace reorder.
 *
 * @param {Array<{x: number, width: number}>} rects Thumbnails in workspace-index order.
 * @param {number} targetIndex Final workspace index for the dragged workspace.
 * @param {number} sourceIndex Index of the dragged workspace in rects.
 * @param {boolean} rtl Whether workspace index zero is displayed on the right.
 * @param {number} spacing Gap between adjacent thumbnails.
 * @returns {number|null} An x coordinate, or null when there are no thumbnails.
 */
export function computeMarkerX(rects, targetIndex, sourceIndex, rtl = false, spacing = 0) {
    if (rects.length === 0)
        return null;

    const visualRects = rects
        .map((rect, index) => ({...rect, index}))
        .filter(rect => rect.index !== sourceIndex)
        .sort((a, b) => rtl ? b.index - a.index : a.index - b.index);

    if (visualRects.length === 0)
        return rects[0].x + rects[0].width / 2;

    const insertionPosition = rtl ? visualRects.length - targetIndex : targetIndex;
    const clampedPosition = Math.max(0, Math.min(visualRects.length, insertionPosition));

    if (clampedPosition === 0)
        return visualRects[0].x - spacing / 2;

    if (clampedPosition === visualRects.length) {
        const last = visualRects[visualRects.length - 1];
        return last.x + last.width + spacing / 2;
    }

    const left = visualRects[clampedPosition - 1];
    const right = visualRects[clampedPosition];
    return (left.x + left.width + right.x) / 2;
}
