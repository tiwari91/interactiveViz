// Where each lake's water comes from: one line for the detail card, and how much of a river the 3D view may draw
// above the lake (js/three/outflow.js).
//
// Rivers: the river each dam stands on, as the National Inventory of Dams (US Army Corps of Engineers) names it:
// https://nid.sec.usace.army.mil/api/dams/<NID ID>/inventory, field riverName (read December 2026).
// Left out, because that name does not say what fills the lake: Clear Lake (Cache Creek flows OUT of it), Bucks
// Lake and Courtright (the inventory's stream could not be matched to a second source).
const NID = {
	ALM: "the North Fork Feather River", BER: "Putah Creek", BLB: "Stony Creek", BUL: "the North Yuba River",
	CHV: "Cherry Creek", CLE: "the Trinity River", DNP: "the Tuolumne River", FOL: "the American River",
	HHL: "the Rubicon River", INV: "the North Fork Cache Creek", ISB: "the Kern River", MIL: "the San Joaquin River",
	NHG: "the Calaveras River", NML: "the Stanislaus River", ORO: "the Feather River", PAR: "the Mokelumne River",
	PNF: "the Kings River", PRA: "the Santa Ana River", SHA: "the Sacramento River", SLS: "the North Fork Mokelumne River",
	STP: "the Little Truckee River", SVO: "the Santa Ana River", TRM: "the Kaweah River", UNV: "Silver Creek",
	WRS: "Dry Creek", WSN: "the North Fork Kings River",
};
const OTHER = {
	// Same river as Pardee, the dam just above it (inventory: Mokelumne River for both).
	CMN: "the Mokelumne River, let go from Pardee above it",
	// Draft Environmental Assessment for the Lake Mendocino water control manual, US Army Corps of Engineers, July 2025:
	// https://www.spn.usace.army.mil/Portals/68/docs/Environmental/Draft_EA_Lake_Mendocino_WCM_Update_250714.pdf
	COY: "the East Fork Russian River, with some water brought over from the Eel River",
	// Bureau of Reclamation: Clear Creek Tunnel, 10.7 miles, Lewiston to the Carr powerhouse on Whiskeytown Lake
	// https://www.usbr.gov/mp/ncao/trinity-river.html ; Clear Creek: National Inventory of Dams.
	WHI: "the Trinity River, through the Clear Creek Tunnel (10.7 miles), and Clear Creek",
	// California DWR, State Water Project facilities, southern: https://water.ca.gov/Programs/State-Water-Project/SWP-Facilities/Southern
	// Natural water about 3 percent of the inflow: FERC meeting for project 2426, 26 October 2016
	// https://www.ferc.gov/sites/default/files/2020-10/P-2426-227-10-26-16.pdf ; Piru Creek: National Inventory of Dams.
	PYM: "Northern California, by the California Aqueduct; Piru Creek adds a little",
	// Federal Register 2020-02809 (tunnel 7.2 miles, 30 feet wide; the plant can pump water back to Pyramid Lake):
	// https://www.govinfo.gov/content/pkg/FR-2020-02-12/html/2020-02809.htm ; Castaic Creek small: the FERC meeting above.
	CAS: "Northern California, by aqueduct and the underground Angeles Tunnel (7.2 miles) from Pyramid Lake; Castaic Creek adds a little",
	// California DWR: end of the State Water Project's East Branch, https://water.ca.gov/lakeperris
	PRR: "Northern California, by the California Aqueduct and a buried pipeline",
	// Metropolitan Water District: https://www.mwdh2o.com/environmental-commitment/diamond-valley-lake/
	DMV: "Northern California, by the California Aqueduct and pipelines",
};
export const waterFrom = (id) => OTHER[id] ?? NID[id] ?? null;

// How wide the river above a lake is drawn, beside a lake that a river fills (1). Lakes filled by pipe have none.
const RIVER_SHARE = { PRR: 0, DMV: 0, CAS: 0.5, PYM: 0.4, WHI: 0.5 };
export const riverShare = (id) => RIVER_SHARE[id] ?? 1;

// Dams with no river below them: their water leaves by pipe, so none is drawn and no water runs over their spillways.
//  - Diamond Valley: "drawn through the inlet/outlet tower and then a 2,300-foot-long pressure tunnel" to the pumping
//    plant at its foot, then to the San Diego Canal and by pipe. Metropolitan Water District, Wadsworth plant fact sheet:
//    https://d1q0afiq12ywwq.cloudfront.net/media/18654/642_facilities_hiram_wadsworth.pdf
//    No source found has it feeding Warm Springs Creek, which rises in the valley west of it.
//  - Perris: "the terminus of the East Branch"; only Metropolitan takes water from it. State Water Project watershed
//    sanitary survey, 2016 update: https://scwa2.com/wp-content/uploads/2020/01/N21e.2017-SWP-Sanitary-Survey-Update_reduced_version-ID-253435.pdf
//    That water leaves by tunnel and pipeline: https://www.southlandholdings.com/featured-projects/perris-dam-outlet-works/
//    Only an emergency release would run over the ground, to the Perris Valley Channel:
//    https://californiawaternewsdaily.com/infrastructure/perris-dam-draft-environmental-impact-report-released-by-dwr/
const NO_RIVER_BELOW = new Set([ "PRR", "DMV" ]);
export const riverBelow = (id) => !NO_RIVER_BELOW.has(id);
