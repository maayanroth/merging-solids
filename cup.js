// cup.js — turn a texture-playground texture into a printable textured tumbler.
//
// A parametric profile (outer wall) is expanded into a full cross-section —
// solid bottom (an optional pottery foot: a contact ring at the rim with the
// centre recessed up so only the ring touches the surface, trapping an
// insulating air gap), a rounded outer edge, the textured outer wall, an
// optional square rim, the top opening, and the inner wall — then revolved into
// a watertight solid. The outer wall is displaced along its surface normal by
// the heightmap (arc-length vertical mapping + integer repeat-around → no
// stretch, no seam); displacement fades to zero at the base and the rim so
// those stay clean. Cross-section points that touch the axis (r=0) become poles
// (single shared vertex + a triangle fan), which caps the ends solidly.

const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = t => t * t * (3 - 2 * t);
const FOOT_ARC = 6;   // segments per 90° fillet arc (outer edge, recess shoulder + lip)

function sampleBilinear(data, res, u, v) {
    const fx = u * res - 0.5, fy = v * res - 0.5;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    const w = n => ((n % res) + res) % res;
    const x0w = w(x0), x1w = w(x0 + 1), y0w = w(y0), y1w = w(y0 + 1);
    const a = data[y0w * res + x0w], b = data[y0w * res + x1w];
    const c = data[y1w * res + x0w], d = data[y1w * res + x1w];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

// Parametric tumbler profile: radii in mm, bottom at y=0, top at y=height.
// `belly` mm adds a mid-height bulge (convex) when positive, a waist (concave)
// when negative. Returns [{ r, y }] bottom → top.
export function parametricProfile({ height = 95, rBottom = 30, rTop = 34, belly = 0, steps = 200 } = {}) {
    const prof = [];
    const n = Math.max(8, steps | 0);
    for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const r = rBottom + (rTop - rBottom) * t + belly * Math.sin(Math.PI * t);
        prof.push({ r: Math.max(0.5, r), y: t * height });
    }
    return prof;
}

// Build a watertight textured cup solid from an outer-wall profile + heightmap.
// height: { data, res } (0..1). opts: { segments, wall, depth, around, up, tilt,
//   margin, foot, floor, rim, band, orient }. band [v0,v1] confines the texture
//   to that fraction of the wall arc (bottom → top; default the full wall).
//   orient 'print' outputs Z-up and upside down (rim on the build plate);
//   anything else keeps the natural Y-up view.
// Returns { positions: Float32Array, indices: Uint32Array, warnings: string[] }.
export function buildCupSolid(profile, height, opts = {}) {
    const N = Math.max(3, (opts.segments | 0) || 200);
    const wall = Math.max(0.2, opts.wall ?? 2);
    const depth = opts.depth ?? 0;
    const around = Math.max(1, Math.round(opts.around ?? 6));   // integer → seamless wrap
    const up = opts.up ?? 3;
    const tilt = opts.tilt ?? 0;
    const margin = clamp01(opts.margin ?? 0.04);
    const data = height && height.data, res = height && height.res;
    // Texture band: [v0, v1] fractions of wall arc length (bottom → top) the
    // texture is confined to; the wall outside stays plain. Default full wall.
    let b0 = 0, b1 = 1;
    if (Array.isArray(opts.band)) {
        b0 = clamp01(Math.min(opts.band[0], opts.band[1]));
        b1 = clamp01(Math.max(opts.band[0], opts.band[1]));
        if (b1 - b0 < 1e-3) { b0 = 0; b1 = 1; }
    }

    const M = profile.length;
    const H = profile[M - 1].y;
    const R0 = profile[0].r, Rtop = profile[M - 1].r;
    const edgeR = Math.max(0, Math.min(wall, R0 * 0.3, H * 0.15));   // rounded outer bottom edge
    const footH = Math.max(0, Math.min(opts.foot ?? 0, H * 0.25, R0 * 0.5)); // foot height / centre recess
    const ringW = Math.min(Math.max(wall * 1.5, 3), R0 * 0.5);       // flat contact-ring width
    const footInnerR = Math.max(0.5, R0 - edgeR - ringW);
    const floorT = Math.max(0.2, Math.min(opts.floor ?? wall, H * 0.4));
    const floorY = Math.min(footH + floorT, H * 0.6);               // inner floor sits above the recess
    const rimH = Math.max(0, opts.rim ?? 0);
    const topY = H + rimH;

    // ── Cross-section nodes, bottom → top (pole A underside → pole B floor) ──
    const nodes = [];                                   // { r, y, tex, v, nr, ny }
    const add = (r, y, tex = false, v = 0) => nodes.push({ r, y, tex, v, nr: 0, ny: 0 });
    if (footH > 0) {
        // Fillet both ends of the recess wall (shoulder into the ceiling, lip
        // onto the contact plane) so the sliced mesh matches the smooth-shaded
        // preview — a square recess reads as a sharp vertical edge once sliced.
        const shoulderR = Math.min(footH / 2, footInnerR * 0.6);
        const lipR = Math.min(footH / 2, ringW * 0.5);
        add(0, footH);                                  // pole A: recessed centre (raised)
        add(footInnerR - shoulderR, footH);             // recess ceiling
        for (let k = 1; k <= FOOT_ARC; k++) {           // shoulder: ceiling → recess wall
            const a = (90 - 90 * k / FOOT_ARC) * Math.PI / 180;
            add((footInnerR - shoulderR) + shoulderR * Math.cos(a), (footH - shoulderR) + shoulderR * Math.sin(a));
        }
        for (let k = 0; k <= FOOT_ARC; k++) {           // lip: recess wall → contact plane
            const a = (180 + 90 * k / FOOT_ARC) * Math.PI / 180;
            add((footInnerR + lipR) + lipR * Math.cos(a), lipR + lipR * Math.sin(a));
        }
        add(Math.max(footInnerR + lipR + 0.01, R0 - edgeR), 0); // flat contact ring
    } else {
        add(0, 0);                                      // pole A: flat underside centre
        add(Math.max(0.01, R0 - edgeR), 0);
    }
    for (let k = 1; k <= FOOT_ARC && edgeR > 0; k++) {  // rounded outer edge → (R0, edgeR)
        const a = (270 + 90 * k / FOOT_ARC) * Math.PI / 180;
        add((R0 - edgeR) + edgeR * Math.cos(a), edgeR + edgeR * Math.sin(a));
    }
    // Textured outer wall (skip profile[0]; it coincides with the edge top).
    let wlen = 0; const wl = [];
    for (let i = 1; i < M; i++) wl.push(wlen += Math.hypot(profile[i].r - profile[i - 1].r, profile[i].y - profile[i - 1].y));
    for (let i = 1; i < M; i++) {
        const yy = edgeR + (profile[i].y / H) * (H - edgeR);
        const v = (wl[i - 1]) / (wlen || 1);
        if (v < b0 || v > b1) add(profile[i].r, yy);              // outside the texture band
        else add(profile[i].r, yy, true, (v - b0) / (b1 - b0));   // band-normalised v → margin fades at band edges
    }
    if (rimH > 0) add(Rtop, topY);                      // square outer rim
    add(Math.max(0.3, Rtop - wall), topY);              // top opening (inner corner)
    // Inner wall, top → bottom (its top point sits at y=H, giving the inner rim).
    for (let i = M - 1; i >= 0; i--) {
        const yy = floorY + (profile[i].y / H) * (H - floorY);
        add(Math.max(0.3, profile[i].r - wall), yy);
    }
    add(0, floorY);                                     // pole B: inner floor centre

    // Drop any consecutive coincident nodes (e.g. rim=0 join), keeping the first.
    const cs = [nodes[0]];
    for (let i = 1; i < nodes.length; i++) {
        const p = cs[cs.length - 1];
        if (Math.hypot(nodes[i].r - p.r, nodes[i].y - p.y) > 1e-4) cs.push(nodes[i]);
    }

    // Outward outline normal (in the r-y plane) for displacing the textured wall.
    for (let i = 0; i < cs.length; i++) {
        const a = cs[Math.max(0, i - 1)], b = cs[Math.min(cs.length - 1, i + 1)];
        let tr = b.r - a.r, ty = b.y - a.y;
        const l = Math.hypot(tr, ty) || 1; tr /= l; ty /= l;
        let nr = ty, ny = -tr;
        if (nr < 0) { nr = -nr; ny = -ny; }
        cs[i].nr = nr; cs[i].ny = ny;
    }

    // ── Revolve. Poles (r≈0) collapse to one vertex; others get N. ──
    const isPole = n => n.r < 1e-3;
    const base = new Array(cs.length);
    let vc = 0;
    for (let i = 0; i < cs.length; i++) { base[i] = vc; vc += isPole(cs[i]) ? 1 : N; }
    const positions = new Float32Array(vc * 3);
    const vid = (i, j) => isPole(cs[i]) ? base[i] : base[i] + (j % N);

    let maxIn = 0;
    for (let i = 0; i < cs.length; i++) {
        const nd = cs[i];
        if (isPole(nd)) { positions[base[i] * 3 + 1] = nd.y; continue; }
        const fade = smooth(clamp01(nd.v / margin)) * smooth(clamp01((1 - nd.v) / margin));
        const vTex = nd.v * up;
        for (let j = 0; j < N; j++) {
            let r = nd.r, y = nd.y;
            if (nd.tex && data) {
                const u = (j / N) * around + tilt * vTex;
                const d = (sampleBilinear(data, res, u, vTex) - 0.5) * depth * fade;
                if (-d > maxIn) maxIn = -d;
                r = nd.r + nd.nr * d; y = nd.y + nd.ny * d;
            }
            const ang = (j / N) * Math.PI * 2;
            const b = (base[i] + j) * 3;
            positions[b] = r * Math.cos(ang); positions[b + 1] = y; positions[b + 2] = r * Math.sin(ang);
        }
    }

    const tris = [];
    for (let i = 0; i < cs.length - 1; i++) {
        for (let j = 0; j < N; j++) {
            const jn = (j + 1) % N;
            const a = vid(i, j), b = vid(i + 1, j), c = vid(i, jn), d = vid(i + 1, jn);
            if (a !== b && b !== c && a !== c) tris.push(a, b, c);   // skip degenerate (pole) tris
            if (c !== b && b !== d && c !== d) tris.push(c, b, d);
        }
    }
    const indices = Uint32Array.from(tris);

    // Print orientation: Z up, upside down (rim/opening on the plate at Z=0).
    if (opts.orient === 'print') {
        for (let k = 0; k < positions.length; k += 3) {
            const x = positions[k], y = positions[k + 1], z = positions[k + 2];
            positions[k] = x; positions[k + 1] = z; positions[k + 2] = topY - y;
        }
    }

    const warnings = [];
    if (maxIn > wall * 0.9) warnings.push('Relief depth is close to the wall thickness — reduce Depth or increase Wall so grooves don’t break through.');
    return { positions, indices, warnings };
}

// Filled solid of revolution from an outer profile ([{r,y}], bottom→top): the
// bowl's outer ENVELOPE with no cavity — a solid blob the shape of the bowl's
// outside. The merge stage uses this as the "cutter": trimming a bowl against a
// neighbour's filled envelope removes the bowl's whole wall FACE inside it (the
// broad curved panel), not just the thin doubled-wall sliver you'd get from
// intersecting two hollow bowls.
//
// The envelope must fully CONTAIN the hollow bowl it cuts, or leftover bits
// survive the subtraction. In particular buildCupSolid's rim rises to H+rim
// (above the profile top H), and its outer wall sits a hair out from the raw
// profile — so this envelope extends up past the rim and skirts below the base.
// `inflate` mm adjusts every radius: POSITIVE grows the cutter (cuts a touch more,
// used to guarantee full enclosure); NEGATIVE shrinks it, so a cut stops shy of
// the true seam and leaves that band of wall on the pot — a small overlap to trim
// in the studio. opts: { segments, rim, pad, inflate }. Watertight: cross-section
// from the bottom axis pole, out and up around the (padded, offset) outer profile,
// in to the top axis pole; revolved with the same pole-collapse/degenerate-skip as
// buildCupSolid. Returns { positions, indices }.
export function buildFilledSolid(profile, opts = {}) {
    const N = Math.max(3, (opts.segments | 0) || 64);
    const M = profile.length;
    const H = profile[M - 1].y;
    const rim = Math.max(0, opts.rim ?? 0);      // match buildCupSolid's rim height
    const pad = opts.pad ?? 1.5;                 // extend past the ends so nothing survives
    const eps = opts.inflate ?? 0.75;            // radial offset: + grows, − leaves an overlap band
    const rad = r => Math.max(0.5, r + eps);     // offset radius, clamped positive
    const Rtop = Math.max(0.01, profile[M - 1].r);

    // Cross-section: bottom pole → skirt below the base → up the outer profile →
    // rim top → top pole. Radii offset by eps; ends extended by pad.
    const raw = [{ r: 0, y: -pad }, { r: rad(profile[0].r), y: -pad }];
    for (let i = 0; i < M; i++) raw.push({ r: rad(profile[i].r), y: profile[i].y });
    raw.push({ r: rad(Rtop), y: H + rim });
    raw.push({ r: 0, y: H + rim + pad });
    // Drop consecutive coincident nodes so the revolve stays clean.
    const cs = [raw[0]];
    for (let i = 1; i < raw.length; i++) {
        const p = cs[cs.length - 1];
        if (Math.hypot(raw[i].r - p.r, raw[i].y - p.y) > 1e-4) cs.push(raw[i]);
    }

    const isPole = n => n.r < 1e-3;
    const base = new Array(cs.length);
    let vc = 0;
    for (let i = 0; i < cs.length; i++) { base[i] = vc; vc += isPole(cs[i]) ? 1 : N; }
    const positions = new Float32Array(vc * 3);
    const vid = (i, j) => isPole(cs[i]) ? base[i] : base[i] + (j % N);

    for (let i = 0; i < cs.length; i++) {
        const nd = cs[i];
        if (isPole(nd)) { positions[base[i] * 3 + 1] = nd.y; continue; }
        for (let j = 0; j < N; j++) {
            const ang = (j / N) * Math.PI * 2;
            const b = (base[i] + j) * 3;
            positions[b] = nd.r * Math.cos(ang); positions[b + 1] = nd.y; positions[b + 2] = nd.r * Math.sin(ang);
        }
    }

    const tris = [];
    for (let i = 0; i < cs.length - 1; i++) {
        for (let j = 0; j < N; j++) {
            const jn = (j + 1) % N;
            const a = vid(i, j), b = vid(i + 1, j), c = vid(i, jn), d = vid(i + 1, jn);
            if (a !== b && b !== c && a !== c) tris.push(a, b, c);   // skip degenerate (pole) tris
            if (c !== b && b !== d && c !== d) tris.push(c, b, d);
        }
    }
    return { positions, indices: Uint32Array.from(tris) };
}

// Interior liquid capacity of the cup as modelled, in mm³ (÷1000 = mL). Same
// inner cavity as buildCupSolid: inner radius = outer radius − wall, from the
// inner floor up to the opening (incl. any rim). Exact frustum integration.
export function interiorVolume(profile, opts = {}) {
    const wall = Math.max(0.2, opts.wall ?? 2);
    const M = profile.length;
    const H = profile[M - 1].y;
    const R0 = profile[0].r, Rtop = profile[M - 1].r;
    const footH = Math.max(0, Math.min(opts.foot ?? 0, H * 0.25, R0 * 0.5));
    const floorT = Math.max(0.2, Math.min(opts.floor ?? wall, H * 0.4));
    const floorY = Math.min(footH + floorT, H * 0.6);
    const rimH = Math.max(0, opts.rim ?? 0);
    const pts = [];
    for (let i = 0; i < M; i++) pts.push([floorY + (profile[i].y / H) * (H - floorY), Math.max(0, profile[i].r - wall)]);
    if (rimH > 0) pts.push([H + rimH, Math.max(0, Rtop - wall)]);
    let vol = 0;
    for (let i = 1; i < pts.length; i++) {
        const dy = pts[i][0] - pts[i - 1][0], rA = pts[i - 1][1], rB = pts[i][1];
        vol += Math.PI * dy * (rA * rA + rA * rB + rB * rB) / 3;   // frustum
    }
    return vol;
}
