// Placing the tags that float over the 2D and 3D maps (the drought path's date, "below 40%", a record
// low) among the reservoir names. Both views use the same rules: a tag never covers a button, and it
// takes the spot round its lake that costs the least in names and lakes covered.

// Boxes are [x0, y0, x1, y1] in pixels.
export const hit = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
export const inside = (a, b) => a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];

// What a name is worth when something has to give way: more for a bigger reservoir.
export const nameWorth = (r, maxCap) => 3 + 9 * r.capacity / maxCap;
export const LAKE_COST = 1.2; // covering a lake's dot
const FAR_COST = 0.06; // each pixel between the tag and its lake
const ORDER_COST = 0.03; // each step down the list of spots, to settle ties
const STAY = 2.5; // a tag moves only for a spot at least this much better

// The straight line from a lake at x, y to the nearest point of its tag's box.
export function leader(box, x, y) {
	const dx = Math.min(box[2], Math.max(box[0], x)) - x;
	const dy = Math.min(box[3], Math.max(box[1], y)) - y;
	return { dx, dy, length: Math.hypot(dx, dy) };
}
export const LEADER_FROM = 18; // a tag further from its lake than this is joined to it by a line

// That line as a row of small boxes, for keeping names off it. It counts from just outside the lake's
// mark; ring: the radius of the mark.
export function leaderBoxes(box, x, y, ring = 0) {
	const { dx, dy, length } = leader(box, x, y);
	const boxes = [];
	if (length > LEADER_FROM + ring) for (let d = ring + 12; d < length; d += 5) {
		const [ px, py ] = [ x + dx * d / length, y + dy * d / length ];
		boxes.push([ px - 3, py - 3, px + 3, py + 3 ]);
	}
	return boxes;
}

// Top left corners, relative to the lake, for a tag of w x h: beside, below, above, then the corners,
// close in first.
function spotsFor(w, h, gap) {
	return [ gap, gap + 14, gap + 32, gap + 54 ].flatMap((g) => [
		[ g, -h / 2 ], [ -g - w, -h / 2 ], [ -w / 2, g ], [ -w / 2, -g - h ],
		[ g, g * 0.7 ], [ -g - w, -g * 0.7 - h ], [ g, -g * 0.7 - h ], [ -g - w, g * 0.7 ],
	]);
}

// The best box for tag { x, y, w, h, gap, worth, mem, ring }, or null when every spot is off the view, under a
// button or costs more than the tag is worth. hard: boxes it may not touch; soft: { box, cost }.
// ring is set for a tag that gets a line to its lake: the line keeps clear of the same boxes.
// mem.k remembers the spot, so a tag stays put while the map moves or the months play.
export function pickSpot(tag, { bounds, hard, soft }) {
	const cost = (k, [ dx, dy ]) => {
		const box = [ tag.x + dx, tag.y + dy, tag.x + dx + tag.w, tag.y + dy + tag.h ];
		const wide = [ box[0] - 2, box[1] - 2, box[2] + 2, box[3] + 2 ];
		const parts = [ wide, ...(tag.ring === undefined ? [] : leaderBoxes(box, tag.x, tag.y, tag.ring)) ];
		const covers = (b) => parts.some((p) => hit(p, b));
		if (!inside(box, bounds) || hard.some(covers)) return null;
		return { k, box, cost: k * ORDER_COST + leader(box, tag.x, tag.y).length * FAR_COST + soft.reduce((sum, s) => sum + (covers(s.box) ? s.cost : 0), 0) };
	};
	const all = spotsFor(tag.w, tag.h, tag.gap ?? 12).map((s, k) => cost(k, s)).filter((c) => c && c.cost <= tag.worth);
	const best = all.reduce((m, c) => (!m || c.cost < m.cost ? c : m), null);
	const same = all.find((c) => c.k === tag.mem.k);
	const pick = same && same.cost <= best.cost + STAY ? same : best;
	tag.mem.k = pick ? pick.k : -1;
	return pick ? pick.box : null;
}
