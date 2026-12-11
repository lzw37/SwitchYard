const FULL_TURN = Math.PI * 2;
const RAD = Math.PI / 180;

function finiteNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
}

function positiveAngle(angle) {
    return ((angle % FULL_TURN) + FULL_TURN) % FULL_TURN;
}

/** Principal axes of an ellipse after scaling along the drawing's X and Y axes. */
export function transformEllipseAxes(radiusX, radiusY, angleDegrees, scaleX, scaleY) {
    if (scaleX === scaleY) return { radiusX: radiusX * scaleX, radiusY: radiusY * scaleY, angle: angleDegrees };
    if (radiusX === radiusY || angleDegrees % 180 === 0) {
        return { radiusX: radiusX * scaleX, radiusY: radiusY * scaleY, angle: 0 };
    }
    const angle = angleDegrees * RAD, cos = Math.cos(angle), sin = Math.sin(angle);
    const a = scaleX * (radiusX * cos), b = scaleX * (-radiusY * sin);
    const c = scaleY * (radiusX * sin), d = scaleY * (radiusY * cos);
    // Eigenvectors of M M^T give the new axes. Normalize before squaring.
    const norm = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
    const ax = a / norm, bx = b / norm, cy = c / norm, dy = d / norm;
    const xx = ax * ax + bx * bx, yy = cy * cy + dy * dy, xy = ax * cy + bx * dy;
    const major = Math.sqrt((xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2);
    return {
        radiusX: norm * major,
        radiusY: norm * (Math.abs(ax * dy - bx * cy) / major),
        angle: Math.atan2(2 * xy, xx - yy) / (2 * RAD),
    };
}

export function curveAxes(curve, fallbackRadius = 100) {
    const radiusX = Math.max(0.001, finiteNumber(curve?.radius) || fallbackRadius);
    const radiusY = Math.max(0.001, finiteNumber(curve?.radiusY) || radiusX);
    return { radiusX, radiusY, angle: finiteNumber(curve?.axisRotation) };
}

// Map the SVG endpoint arc into a unit circle to find its centre and sweep,
// then map back as x = cx + a cos(t) + b sin(t), y = cy + c cos(t) + d sin(t).
function getArcSweep(curve, fallbackRadius, sx, sy, ex, ey) {
    const { radiusX, radiusY, angle } = curveAxes(curve, fallbackRadius);
    const cos = Math.cos(angle * RAD), sin = Math.sin(angle * RAD);
    const dx = sx / 2 - ex / 2, dy = sy / 2 - ey / 2;
    const u = (cos * dx + sin * dy) / radiusX, v = (-sin * dx + cos * dy) / radiusY;
    const halfChord = Math.hypot(u, v);
    if (!Number.isFinite(halfChord) || halfChord === 0) return null;

    const correction = Math.max(1, halfChord); // SVG enlarges axes that cannot span the chord.
    const rx = radiusX * correction, ry = radiusY * correction;
    const a = rx * cos, b = -ry * sin, c = rx * sin, d = ry * cos;
    const chord = Math.min(1, halfChord);
    const large = Number(curve?.largeArcFlag) === 1, sweep = Number(curve?.sweepFlag) === 1;
    const offset = (large === sweep ? -1 : 1) * Math.sqrt((1 - chord) * (1 + chord));
    const cu = (v / halfChord) * offset, cv = -(u / halfChord) * offset;
    const cx = sx / 2 + ex / 2 + a * cu + b * cv, cy = sy / 2 + ey / 2 + c * cu + d * cv;
    const startAngle = Math.atan2(v / correction - cv, u / correction - cu);
    const minor = 2 * Math.asin(chord), span = large ? FULL_TURN - minor : minor;
    const contains = t => positiveAngle(sweep ? t - startAngle : startAngle - t) <= span + 1e-12;
    return { a, b, c, d, cx, cy, startAngle, sweepAngle: sweep ? span : -span, contains };
}

/** Sample the same SVG sweep used by the editor for rail meshes and train paths. */
export function sampleLayoutArc(curve, preferredSegments = 24) {
    const start = { x: finiteNumber(curve?.start?.x), y: finiteNumber(curve?.start?.y) };
    const end = { x: finiteNumber(curve?.end?.x), y: finiteNumber(curve?.end?.y) };
    const arc = getArcSweep(curve, 100, start.x, start.y, end.x, end.y);
    if (!arc) return [start, end];
    const segments = Math.max(8, Math.min(56, Math.ceil(Math.abs(arc.sweepAngle) * preferredSegments / Math.PI)));
    const points = [start];
    for (let i = 1; i < segments; i++) {
        const t = arc.startAngle + arc.sweepAngle * i / segments, cos = Math.cos(t), sin = Math.sin(t);
        points.push({ x: arc.cx + arc.a * cos + arc.b * sin, y: arc.cy + arc.c * cos + arc.d * sin });
    }
    points.push(end);
    return points;
}

export function getCircularArcBounds(curve, fallbackRadius = 100) {
    const sx = finiteNumber(curve?.start?.x), sy = finiteNumber(curve?.start?.y);
    const ex = finiteNumber(curve?.end?.x), ey = finiteNumber(curve?.end?.y);
    const bounds = { minX: Math.min(sx, ex), maxX: Math.max(sx, ex), minY: Math.min(sy, ey), maxY: Math.max(sy, ey) };
    const arc = getArcSweep(curve, fallbackRadius, sx, sy, ex, ey);
    if (!arc) return bounds;
    const { a, b, c, d, cx, cy, contains } = arc;
    const xPeak = Math.atan2(b, a), yPeak = Math.atan2(d, c);
    if (contains(xPeak)) bounds.maxX = Math.max(bounds.maxX, cx + Math.hypot(a, b));
    if (contains(xPeak + Math.PI)) bounds.minX = Math.min(bounds.minX, cx - Math.hypot(a, b));
    if (contains(yPeak)) bounds.maxY = Math.max(bounds.maxY, cy + Math.hypot(c, d));
    if (contains(yPeak + Math.PI)) bounds.minY = Math.min(bounds.minY, cy - Math.hypot(c, d));
    return bounds;
}

export function circularArcIntersectsRect(curve, rect, fallbackRadius = 100) {
    const sx = finiteNumber(curve?.start?.x), sy = finiteNumber(curve?.start?.y);
    const ex = finiteNumber(curve?.end?.x), ey = finiteNumber(curve?.end?.y);
    const arc = getArcSweep(curve, fallbackRadius, sx, sy, ex, ey);
    if (!arc) return false;
    const inRect = (x, y) => x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY;
    if (inRect(sx, sy) || inRect(ex, ey)) return true;
    const { a, b, c, d, cx, cy, contains } = arc;
    // Solve a cos(t) + b sin(t) = offset for each rectangle side.
    function hitsSide(offset, p, q, otherCenter, otherP, otherQ, min, max) {
        const ratio = offset / Math.hypot(p, q);
        if (Math.abs(ratio) > 1) return false;
        const peak = Math.atan2(q, p), delta = Math.acos(ratio);
        return [peak - delta, peak + delta].some(t => {
            const other = otherCenter + otherP * Math.cos(t) + otherQ * Math.sin(t);
            const epsilon = 8 * Number.EPSILON * Math.max(1, Math.abs(otherCenter), Math.abs(otherP), Math.abs(otherQ));
            return contains(t) && other >= min - epsilon && other <= max + epsilon;
        });
    }
    return [rect.minX, rect.maxX].some(x => hitsSide(x - cx, a, b, cy, c, d, rect.minY, rect.maxY)) ||
        [rect.minY, rect.maxY].some(y => hitsSide(y - cy, c, d, cx, a, b, rect.minX, rect.maxX));
}
