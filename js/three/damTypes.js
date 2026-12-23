// Dam construction types. The big ones follow the real structures; the rest use
// the common type for their size and setting. Approximate, for illustration.
export const DAM_TYPES = {
	"gravity-arch": "Concrete gravity-arch",
	arch: "Concrete arch",
	gravity: "Concrete gravity",
	earthfill: "Earthfill embankment",
	rockfill: "Rockfill embankment",
	natural: "Natural lake, outlet regulated by Cache Creek Dam",
};

const LOOKUP = {
	SHA: "gravity-arch", ORO: "earthfill", FOL: "gravity", NML: "rockfill", DNP: "earthfill",
	CLE: "earthfill", PNF: "gravity", BUL: "arch", BER: "arch", PAR: "gravity-arch", MIL: "gravity",
	CLA: "natural", ALM: "earthfill", CMN: "earthfill", NHG: "earthfill", ISB: "earthfill",
	DMV: "earthfill", CAS: "earthfill", PYM: "rockfill", CHV: "rockfill", HHL: "rockfill",
	UNV: "earthfill", WHI: "earthfill", STP: "earthfill", BLB: "earthfill", TRM: "earthfill",
	COY: "earthfill", WRS: "earthfill", INV: "earthfill", SVO: "earthfill", PRA: "earthfill",
	PRR: "earthfill", BCL: "rockfill", SLS: "rockfill", WSN: "rockfill", CTG: "rockfill",
};

export function damTypeOf(r) {
	return LOOKUP[r.id] ?? (r.elev > 3000 ? "rockfill" : "earthfill");
}

// What to build in 3D at the outlet. A natural lake gets its small regulating
// structure (Clear Lake: the concrete Cache Creek Dam) rather than an impounding dam.
export const structureOf = (type) => (type === "natural" ? "gravity" : type);

// How far a curved wall bows upstream at its middle, as a fraction of its half-width.
const BULGE = { arch: 0.38, "gravity-arch": 0.18, gravity: 0.03 };
export const bulgeOf = (r) => BULGE[structureOf(damTypeOf(r))] ?? 0.06;

export const isConcrete = (type) => type === "arch" || type === "gravity" || type === "gravity-arch";

// Crest length over height of the real structures, and what stands out about each: the dam's drawn
// width follows from its drawn height. Others use the usual proportion for their type.
//   spill: "crest" (overflow or gated bays in the wall itself), "chute" (gated headworks and a chute
//   round one end of the dam) or "glory" (morning-glory intake in the lake, tunnel to the toe).
//   side: which side the chute runs, +1 the left bank looking downstream, -1 the right bank;
//   bank: the same for the powerhouse (else it stands across from the chute).
const SPEC = {
	SHA: { ratio: 5.75, bank: -1, spill: "crest", gates: 3, drum: true, penstocks: 5, towers: 2 },
	ORO: { ratio: 9, spill: "chute", side: -1, gates: 8 },
	FOL: { ratio: 4.6, bank: -1, spill: "crest", gates: 8, penstocks: 3 },
	PNF: { ratio: 4.3, spill: "crest", gates: 6, penstocks: 3 },
	MIL: { ratio: 9, spill: "crest", gates: 3, drum: true },
	BUL: { ratio: 3.5, spill: "chute", side: 1, gates: 3, penstocks: 1, slim: true },
	BER: { ratio: 3.4, spill: "glory", penstocks: 2, slim: true },
	PAR: { ratio: 3.8, spill: "crest", gates: 5, penstocks: 2 },
	CLA: { ratio: 6, spill: "crest", gates: 5, small: true },
	NML: { ratio: 3.4, spill: "chute", side: 1, gates: 5, penstocks: 2 },
	DNP: { ratio: 4.4, spill: "chute", side: -1, gates: 3, penstocks: 3 },
	CLE: { ratio: 4.6, spill: "glory", penstocks: 2 },
	WHI: { ratio: 7, spill: "glory" },
};
const USUAL = { arch: 3.5, "gravity-arch": 5, gravity: 5, earthfill: 6.5, rockfill: 4.5 };
export function specOf(r) {
	const type = structureOf(damTypeOf(r));
	return { ratio: USUAL[type], spill: isConcrete(type) ? "crest" : "chute", side: 1, gates: 4, penstocks: 0, ...SPEC[r.id] };
}
