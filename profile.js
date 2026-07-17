// profile.js — pure geometry for cup-playground: the sketched chain of
// line/curve segments → a faired (corner-free) outer-wall profile in mm.
// No DOM, no three.js; unit-tested in tests/unit/profile.test.js.
//
// Chain model (one open chain, mirrored across the revolve axis by the UI):
//   nodes: [{ r, y }]         anchors — r mm from the axis, y mm above the base
//   ctrls: [{ cr, cy }|null]  per-segment quadratic control; null = straight
// Segment i runs nodes[i] → nodes[i+1]; a control on the segment midpoint
// renders straight, exactly like icon-sketch. Corners can only form AT nodes,
// so the outline is sampled densely, arc-length resampled, then moving-average
// faired with pinned endpoints — node corners round into fillets, and because
// the editor renders the faired curve, the sketch never shows a corner.

export const R_MAX   = 7.5 * 25.4;   // max radius (mm) = 7.5 in → 15 in max diameter
export const H_MAX   = 200;    // max height (mm)
export const MIN_R   = 1;      // keep the wall off the revolve axis
export const GRID    = 25.4 / 4;   // snap step: ¼ inch (geometry is still in mm)
export const SAMPLES = 160;    // outline points after arc-length resampling
export const FAIR_W  = 4;      // fairing half-window (samples) ≈ arc/40 fillet

export const snapToGrid = (v, step) => (step > 0 ? Math.round(v / step) * step : v);
export const midpoint = (a, b) => ({ cr: (a.r + b.r) / 2, cy: (a.y + b.y) / 2 });

// Is a control effectively on its segment midpoint (→ straight line)?
export function isStraight(ctrl, a, b, eps = 0.5) {
    if (!ctrl) return true;
    const m = midpoint(a, b);
    return Math.hypot(ctrl.cr - m.cr, ctrl.cy - m.cy) <= eps;
}

// Densely sample the chain. One code path: the midpoint-control default IS the
// straight line, so every segment is a quadratic bezier.
export function sampleChain(nodes, ctrls, perSeg = 32) {
    if (!nodes || nodes.length < 2) return [];
    const out = [{ r: nodes[0].r, y: nodes[0].y }];
    for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i], b = nodes[i + 1];
        const c = ctrls[i] || midpoint(a, b);
        for (let k = 1; k <= perSeg; k++) {
            const t = k / perSeg, u = 1 - t;
            out.push({
                r: u * u * a.r + 2 * u * t * c.cr + t * t * b.r,
                y: u * u * a.y + 2 * u * t * c.cy + t * t * b.y,
            });
        }
    }
    return out;
}

// Arc-length resample to n evenly spaced points (keeps both endpoints).
export function resamplePoints(pts, n) {
    const lengths = [0];
    for (let i = 1; i < pts.length; i++) {
        lengths.push(lengths[i - 1] + Math.hypot(pts[i].r - pts[i - 1].r, pts[i].y - pts[i - 1].y));
    }
    const total = lengths[lengths.length - 1];
    const result = [];
    let j = 0;
    for (let i = 0; i < n; i++) {
        const target = (i / (n - 1)) * total;
        while (j < lengths.length - 2 && lengths[j + 1] < target) j++;
        const t = (target - lengths[j]) / (lengths[j + 1] - lengths[j] || 1);
        result.push({
            r: pts[j].r + t * (pts[j + 1].r - pts[j].r),
            y: pts[j].y + t * (pts[j + 1].y - pts[j].y),
        });
    }
    return result;
}

// Moving-average fairing with pinned endpoints: a node's corner rounds into a
// fillet ~w samples wide either side, while the bottom edge and the rim stay
// exactly where they were placed.
export function fairPoints(pts, w) {
    if (w <= 0 || pts.length < 3) return pts.map(p => ({ r: p.r, y: p.y }));
    return pts.map((p, i) => {
        if (i === 0 || i === pts.length - 1) return { r: p.r, y: p.y };
        let sr = 0, sy = 0, cnt = 0;
        for (let k = -w; k <= w; k++) {
            const j = Math.max(0, Math.min(pts.length - 1, i + k));
            sr += pts[j].r; sy += pts[j].y; cnt++;
        }
        return { r: sr / cnt, y: sy / cnt };
    });
}

// Chain → faired outline: exactly what the editor draws and the revolve eats.
export function chainOutline(nodes, ctrls, { samples = SAMPLES, fair = FAIR_W } = {}) {
    const dense = sampleChain(nodes, ctrls);
    if (dense.length < 2) return [];
    const faired = fairPoints(resamplePoints(dense, samples), fair);
    return faired.map(p => ({ r: Math.min(R_MAX, Math.max(MIN_R, p.r)), y: p.y }));
}

// Outline → revolve profile: bottom-first regardless of draw direction, and
// re-based so the wall starts at y=0 (the solid builder assumes profile[0] is
// the base of the outer wall and profile[last] the rim). Dips below the base
// clamp to 0 so the wall never undercuts the floor. Null if degenerate.
export function toProfile(nodes, ctrls, opts) {
    let pts = chainOutline(nodes, ctrls, opts);
    if (pts.length < 2) return null;
    if (pts[0].y > pts[pts.length - 1].y) pts = pts.slice().reverse();
    const y0 = pts[0].y;
    const prof = pts.map(p => ({ r: p.r, y: Math.max(0, p.y - y0) }));
    if (prof[prof.length - 1].y < 5 || Math.max(...prof.map(p => p.r)) < 2) return null;
    return prof;
}

// Widest diameter, rim diameter, and height of an outline (for readouts).
export function dims(pts) {
    if (!pts || pts.length < 2) return null;
    const ys = pts.map(p => p.y);
    const top = pts[0].y > pts[pts.length - 1].y ? pts[0] : pts[pts.length - 1];
    return {
        maxD: 2 * Math.max(...pts.map(p => p.r)),
        topD: 2 * top.r,
        height: Math.max(...ys) - Math.min(...ys),
    };
}

// Starter tumbler so the page opens with something to poke at.
export function defaultChain() {
    return {
        nodes: [{ r: 30, y: 0 }, { r: 40, y: 45 }, { r: 35, y: 95 }],
        ctrls: [{ cr: 40, cy: 20 }, { cr: 35, cy: 75 }],
    };
}

// ── design transfer (cup ↔ texture ↔ mold playground) ─────
// A design travels between the tools as base64url JSON in the URL hash
// (#cup=…): the chain itself rather than the sampled outline, so the receiving
// page reproduces the exact faired curve through this same module, plus the
// texture band (fractions of wall arc length, bottom → top, consumed by
// buildCupSolid's `band` option) and the solid options. Optional blocks let the
// link carry a whole pipeline stage: `p` a parametric cup (texture playground's
// alternative to a chain), `tx` the texture layer stack + wrap params, `s` the
// clay shrinkage % (mold playground scales the cast up by it).

const round2 = n => Math.round(n * 100) / 100;

export function encodeDesign({ nodes, ctrls, parametric, band = [0, 1], wall = 2.5, foot = 3, rim = 5, shrink, tx }) {
    const j = {
        v: 1,
        b: [round2(band[0]), round2(band[1])],
        w: wall, f: foot, m: rim,
    };
    if (nodes && nodes.length >= 2) {
        j.n = nodes.map(p => [round2(p.r), round2(p.y)]);
        j.c = (ctrls || []).map(c => (c ? [round2(c.cr), round2(c.cy)] : 0));
    } else if (parametric) {
        j.p = [round2(parametric.height), round2(parametric.rBottom), round2(parametric.rTop), round2(parametric.belly)];
    }
    if (Number.isFinite(shrink)) j.s = round2(shrink);
    if (tx && Array.isArray(tx.layers)) {
        j.tx = {
            l: tx.layers, sm: tx.smooth ?? 0, d: tx.depth ?? 3,
            a: tx.around ?? 6, u: tx.up ?? 3, t: tx.tilt ?? 0,
        };
    }
    return btoa(JSON.stringify(j)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Returns { nodes?, ctrls?, parametric?, band, wall, foot, rim, shrink?, tx? }
// or null. Every numeric field is clamped, so a mangled link can't produce
// wild geometry. Texture layers pass through structurally sanitised; the
// consumer must still filter layer types against its engine's SIGNALS.
export function decodeDesign(str) {
    try {
        const j = JSON.parse(atob(String(str).replace(/-/g, '+').replace(/_/g, '/')));
        if (j.v !== 1) return null;
        const num = (x, lo, hi, dflt) => (Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : dflt);
        const out = {};
        if (Array.isArray(j.n) && j.n.length >= 2) {
            out.nodes = j.n.map(p => ({ r: num(p?.[0], MIN_R, R_MAX, MIN_R), y: num(p?.[1], 0, H_MAX, 0) }));
            out.ctrls = [];
            for (let i = 0; i < out.nodes.length - 1; i++) {
                const c = Array.isArray(j.c) ? j.c[i] : null;
                out.ctrls.push(Array.isArray(c) ? { cr: num(c[0], MIN_R, R_MAX, MIN_R), cy: num(c[1], 0, H_MAX, 0) } : null);
            }
        } else if (Array.isArray(j.p)) {
            out.parametric = {
                height: num(j.p[0], 20, H_MAX, 95), rBottom: num(j.p[1], 5, R_MAX, 30),
                rTop: num(j.p[2], 5, R_MAX, 34), belly: num(j.p[3], -20, 20, 0),
            };
        } else return null;
        const b0 = num(j.b?.[0], 0, 1, 0), b1 = num(j.b?.[1], 0, 1, 1);
        out.band = b0 <= b1 ? [b0, b1] : [b1, b0];
        out.wall = num(j.w, 1, 6, 2.5); out.foot = num(j.f, 0, 20, 3); out.rim = num(j.m, 0, 40, 5);
        if (Number.isFinite(j.s)) out.shrink = num(j.s, 0, 20, 12);
        if (j.tx && Array.isArray(j.tx.l)) {
            out.tx = {
                layers: j.tx.l.slice(0, 32).filter(l => l && typeof l.type === 'string' && typeof l.params === 'object'),
                smooth: num(j.tx.sm, 0, 0.05, 0), depth: num(j.tx.d, 0, 50, 3),
                around: Math.round(num(j.tx.a, 1, 24, 6)), up: num(j.tx.u, 0.5, 12, 3), tilt: num(j.tx.t, -1, 1, 0),
            };
        }
        return out;
    } catch { return null; }
}
