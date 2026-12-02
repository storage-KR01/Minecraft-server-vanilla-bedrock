import { CHUNK } from './raster.js';
// Relative priorities depend only on the subchunk position, viewport and quantized velocity.
// Bound immutable templates: consecutive focuses no longer sort the same swept rectangle.
/** @typedef {{cx:number,cz:number,priority:number,urgent:boolean,visible:boolean,near:boolean,reveal:boolean}} Offset */
/** @type {Map<string,Offset[]>} */
const queuePlans = new Map();
/** @param {number} x @param {number} z @param {number} radius @param {number} half @param {number} leadX @param {number} leadZ @param {number} stepSize @param {boolean} [paintLead] stage the full entering edge for the tiled HUD during fast travel */
export function queuePlan(x, z, radius, half, leadX, leadZ, stepSize, paintLead = false) {
    const tag = [x,z,radius,half,leadX,leadZ,stepSize,paintLead].join('|'), hit = queuePlans.get(tag);
    if (hit !== undefined) return hit;
    /** @type {Map<string,Offset>} */
    const candidates = new Map();
    const length2 = leadX ** 2 + leadZ ** 2;
    const length = Math.sqrt(length2);
    const nextX = x + (length ? leadX / length * 8 : 0);
    const nextZ = z + (length ? leadZ / length * 8 : 0);
    const add = (/** @type {number} */ cx, /** @type {number} */ cz) => {
        const key = cx + "," + cz;
        if (candidates.has(key)) return;
        const dx = cx * CHUNK + 8 - x, dz = cz * CHUNK + 8 - z;
        const near = dx * dx + dz * dz;
        const visible = cx * CHUNK < x + half && (cx + 1) * CHUNK > x - half
            && cz * CHUNK < z + half && (cz + 1) * CHUNK > z - half;
        // A continuous swept viewport, not a disconnected distant box.
        const along = length2 ? Math.max(0, Math.min(1, (dx * leadX + dz * leadZ) / length2)) : 0;
        const future = Math.abs(dx - along * leadX) < half + 8 && Math.abs(dz - along * leadZ) < half + 8;
        // Under slow native queries, spending every ray on rear corners
        // can leave the player chasing the reveal frontier. Protect
        // immediate ground and a short forward lane before those corners.
        const immediate = Math.abs(dx) <= 16 && Math.abs(dz) <= 16;
        const forward = length ? (dx * leadX + dz * leadZ) / length : 0;
        const lateral = length ? Math.abs(dx * leadZ - dz * leadX) / length : Infinity;
        const lane = length > 0 && forward >= 0 && forward <= half + 16 && lateral < 16;
        // Cover the next short movement strip, including the four-block
        // focus quantization. This small margin prevents edge holes;
        // it does not force full detail over the distant reserve.
        const approaching = length > 0 && cx * CHUNK < nextX + half + stepSize && (cx + 1) * CHUNK > nextX - half
            && cz * CHUNK < nextZ + half + stepSize && (cz + 1) * CHUNK > nextZ - half;
        // A tile is 32 blocks across. The narrow centre lane and the next 8 blocks leave
        // most of an entering tile unread when the painter snapshots it. Stage its grid
        // (not 256-column detail) across the swept viewport before the player gets there.
        const paintAlong = paintLead && length ? Math.min(along, 48 / length) : 0;
        const entering = paintAlong > 0 && Math.abs(dx - paintAlong * leadX) < half + 8
            && Math.abs(dz - paintAlong * leadZ) < half + 8;
        const priority = (immediate ? 0 : lane ? 1 : visible ? 2 : future ? 3 : 4) * 1000000 + near;
        const isUrgent = Math.abs(dx) <= half + 16 && Math.abs(dz) <= half + 16;
        candidates.set(key, { cx, cz, priority, urgent: isUrgent, visible, near: visible || approaching, reveal: visible || lane || approaching || entering });
    };
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    for (let dz = -radius; dz <= radius; dz++) for (let dx = -radius; dx <= radius; dx++) add(cx + dx, cz + dz);
    if (leadX || leadZ) {
        // The future viewport's exposed band must be queued before a
        // chunk boundary is crossed. A tiny patch around the predicted
        // player position would sit inside the current viewport and
        // do nothing for its advancing edge. Dedup keeps the overla
        const aheadRadius = Math.ceil(half / CHUNK);
        const steps = Math.ceil(length / CHUNK);
        for (let step = 1; step <= steps; step++) {
            const ax = Math.floor((x + leadX * step / steps) / CHUNK);
            const az = Math.floor((z + leadZ * step / steps) / CHUNK);
            for (let dz = -aheadRadius; dz <= aheadRadius; dz++) for (let dx = -aheadRadius; dx <= aheadRadius; dx++) add(ax + dx, az + dz);
        }
    }
    const plan = [...candidates.values()].sort((a,b) => a.priority-b.priority || a.cz-b.cz || a.cx-b.cx);
    if (queuePlans.size >= 64) queuePlans.delete(/** @type {string} */ (queuePlans.keys().next().value));
    queuePlans.set(tag,plan);
    return plan;
}
