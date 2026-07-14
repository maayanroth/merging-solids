// arrange.js — pure geometry for the arrange stage: where copies of a bowl
// start on the table, and how a posed bowl's vertices map into world space.
// No DOM, no three.js (the 4×4 math is inlined, column-major to match
// THREE.Matrix4.elements), so it unit-tests under node --test like profile.js
// and cup.js. app.js does the three.js/DOM wiring on top of these.

// Largest radius in a revolve profile (mm) — the bowl's half-width, used for
// table spacing and camera framing.
export function profileMaxRadius(profile) {
    let m = 0;
    for (const p of profile) if (p.r > m) m = p.r;
    return m;
}

// Starting positions for `count` bowls, spread along X and centred on the
// origin so the group sits balanced in front of the camera. y=0 keeps them on
// the table; z=0 keeps the row facing forward. `spacing` is centre-to-centre
// (mm); pick ≈ 1.3× the bowl radius so neighbours start gently overlapping.
export function initialLayout(count, spacing) {
    const out = [];
    for (let i = 0; i < count; i++) {
        out.push({ x: (i - (count - 1) / 2) * spacing, y: 0, z: 0 });
    }
    return out;
}

// Map a flat [x,y,z, x,y,z, …] vertex buffer through a 4×4 affine transform,
// returning a new Float32Array of world-space vertices. `m` is column-major
// (THREE.Matrix4.elements): column c, row r lives at m[c*4 + r]. Points are
// treated as w=1; the perspective row is ignored (bowl poses are affine).
// This is the primitive Phase 3 feeds to the boolean-cut engine so overlapping
// posed bowls are compared in a common frame.
export function applyMatrixToPositions(positions, m) {
    const out = new Float32Array(positions.length);
    for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i], y = positions[i + 1], z = positions[i + 2];
        out[i]     = m[0] * x + m[4] * y + m[8]  * z + m[12];
        out[i + 1] = m[1] * x + m[5] * y + m[9]  * z + m[13];
        out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    }
    return out;
}
