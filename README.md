# interactiveViz

Source code for California Drought Impact http://yoonchunghan.com/portfolio/california-drought-impact.html.

Live: https://tiwari91.github.io/interactiveViz/

California Drought Impact (Cal State Fullerton, 2016) is an interactive multimodal data artwork built from
laser-cut data sculptures, projection mapping and a digital visualization. Concept and visual design by
Yoon Chung Han; development by Shankar Tiwari as student research assistant. Paper: Yoon Chung Han and
Shankar Tiwari, *California Drought Impact: Multimodal Data Representation to Predict the Water Cycle*,
IEEE VISAP 2016.

## What changed (2026 rebuild)

The original 2016 page is kept, unchanged apart from data paths, in [`legacy/`](legacy/).

- **D3 v7** (pinned UMD build from cdnjs) replaces d3 v3, queue.js and jQuery. The code is split into
  small ES modules under `js/`: data loading, scales, 2D map, 3D view, timeline, legend, summary, tooltip and theme.
- **Real time series.** The 2016 data had one storage snapshot (Sep 2014) with many blanks. The page now shows
  monthly storage from October 2011 to the latest complete month from CDEC (refreshed on the 12th of each month by `.github/workflows/refresh-data.yml`),
  fetched by `scripts/fetch_cdec.py`, plus monthly mean river flow for the gauges that report it. See
  [Data](#data) for what the numbers mean.
- **2D map:** fitted, responsive conic projection; glyphs with ring = capacity and disc = storage, coloured
  by % full; animated stream links whose width follows river flow; zoom and pan; tooltips on hover, tap and
  keyboard focus; labels that avoid each other, with the drought path's date tag placed among them.
- **3D view (three.js r147):** real relief from NOAA ETOPO1 elevation (7x vertical exaggeration), coloured from
  valley fields to Sierra rock and snow, browning as statewide storage falls. Each reservoir is a lake carved into
  the terrain: its water level comes from a volume table of the basin, so a low reservoir shrinks and exposes red-brown
  "bathtub ring" banks, with a thin dark damp band just above this month's waterline. Water colour close up follows
  the depth over the lake's own bed (clear shallows over sand, dark blue-green basins, browner when the lake is low). On High quality the hills are mirrored in it, wind patches roughen it, and a low lake shows the steps its shore cut on the way down. Every dam visibly releases water: an animated tailrace runs from the outlet down the canyon into the
  river, with low spray at the base, its width, speed and foam set by the same release value as the dam's sound.
  A dam sits at each outlet, wedged into a rock canyon, with white water when it releases or spills. The largest follow
  their real structures (`js/three/damTypes.js`): crest length for height, wall or embankment, gates over the crest,
  a gated chute round one end or a morning-glory intake, and which bank the powerhouse stands on. The elevation grid is
  too coarse for the gorges real dams stand in, so the lakes are raised a little and hills and a canyon are carved round
  each dam (`js/three/basins.js`); close up, heights are drawn about 2.9x so a dam's proportions match the real one.
  On High quality the ground near the closest dam is a finer mesh with photo textures, and rails, lamps, hoists, yards
  and roads are built for a dam when the camera comes near (`dams.update`). Rivers run downhill on the terrain in a channel with a deep thread, gravel bars on the inside of bends, riffles, pools and stepped rapids where it is steep. The month's release fills that channel, so a drought month leaves a thin stream in a wide gravel bed. Rivers join as one sheet of water where they meet: an inflow into each lake and an outflow below each dam (the water's width still follows the release). Trees grow in groves by the water, on north-facing slopes and in hollows; like the dams they are drawn larger than life so they can be seen, but well below dam size, and they fade out with distance. From the state view the main Central Valley rivers, the Delta's main channels, and the California Aqueduct (with its West and East branches to Pyramid, Castaic and Perris) and Delta-Mendota Canal are drawn as a faint glowing layer from approximate waypoints; it fades out close up. The aqueduct line passes San Luis Reservoir, which is not one of the tracked reservoirs. The 2016 gauge-to-reservoir relationships are data, so they are drawn as dashed arcs (hidden until you hover a reservoir or turn on Gauge links).
  The drought front (sand wash round lakes far below average, teal wash round refilling ones) is a map mark for the wide views: it fades out as you fly in to a lake, so the land there shows its own colours. Land outside California is muted and darker.
  Animated lakes and ocean, sky with Day / Golden hour / Night, fly-to on click with a detail card and
  sparkline, labels that give way with distance (the text keeps full contrast; only its backing plate fades). Names, the
  drought path's date, the "below 40%" tags and the record-low label are placed together (`js/tagPlace.js`,
  `js/three/labels.js`), so none covers another or a button: the date takes the spot that costs the smallest names, the
  other names go largest first, the "below 40%" tags use what is left, and what finds no room is not drawn. There is also a drought
  replay with a camera path (cuts between stops under reduced motion), a compare split
  (e.g. Sep 2014 vs Apr 2017), and a Low/High quality setting (Low by default on phones).
- **% of average.** Each reservoir's storage and the statewide total are also shown as a share of the average
  for the same calendar month over the record on the page (reported values only, at least five years per month),
  the way California's water agencies report reservoir conditions. Shown in the summary, tooltips and detail card.
- **Sound (Web Audio, all procedural, off until you turn it on):** water in wet months, dry wind and cicadas in
  drought months, and a voice per dam whose loudness and character follow its storage, size and estimated
  release (deep rumble for a big full dam, thin hiss for a small low one, a crashing layer when the spillway
  runs above ~90%). In 3D the nearest dams are mixed by distance and direction; the detail card shows each
  dam's sound level and can solo it. A limiter keeps loud months from clipping.
- **State view.** The opening 3D camera, "Reset view" and the 1x zoom are the same view: the closest one that shows the
  whole outline of the state, centred between the toolbar and the bottom buttons, turned so its long side uses the width.
  It is worked out from the stage's size (`fitPose` in `js/three/scene.js`) and follows a window resize. Portrait phones keep
  a fixed view.
- **Then / Now.** Two buttons above the date switch between September 2014, the month of the 2016 work the page opens on,
  and the latest month in the data. They work in 2D, 3D and Wood; a provisional latest month says so. With Compare open,
  they keep the two months side by side.
- Opens in 3D (2D if WebGL is off); `?mode=2d` or a previous choice of 2D is remembered.
- One shared **timeline** (play/pause and scrub over a statewide storage sparkline), legend and summary panel
  for both views. Light/dark theme, works on phones.
- Bugs fixed from 2016: swapped width/height that clipped the map, random stream shapes that changed on every
  redraw, Clear Lake listed twice, one link row with the wrong station name, and the date label showing an array.

### Surveyed land round seven dams

Opening Shasta, Folsom, Oroville, Trinity, New Melones, Don Pedro or Berryessa (Monticello Dam) in 3D swaps the state map
for the real country round that dam: surveyed hills, the real lake, the dam in its valley and the river below it, all at
**one true scale, with no vertical exaggeration**. Zoom out and the state map comes back. The other lakes keep the state
map's drawing. The files load only when the dam is opened (0.3 to 0.6 MB each). If they fail to load, the state map's own
lake stays.

- **Heights**: U.S. Geological Survey, 3D Elevation Program (3DEP), public domain, 10 to 90 m between points. Between the
  points the ground gets small made-up lumps (a few metres).
- **Lake outlines and islands**: USGS National Hydrography Dataset, public domain. For Oroville and New Melones its outline
  is much smaller than the full lake, so there the edge is the full lake's level traced on the surveyed heights.
- **The lake bottoms are estimated.** A height survey shows the water surface, not the bed. Below the water level of the
  survey day the bed's shape is carried on from the slope of the shores, and its depth is set so that the lake covers about
  the area CDEC's readings imply. The full lakes drawn hold 2 to 11% less than the real ones.

  | Lake | Nothing measured below | Full lake here | Volume here / stored when full (km3) |
  |---|---|---|---|
  | Shasta | 311.6 m | 116.3 km2 | about 11% less |
  | Folsom | 121.0 m | 44.6 km2 | about 2% off |
  | Oroville | 205.2 m | 63.1 km2 | 4.06 / 4.36 |
  | Trinity | 714.0 m | 64.1 km2 | 2.78 / 3.02 |
  | New Melones | 281.2 m | 49.6 km2 | 2.81 / 2.97 |
  | Don Pedro | 234.8 m | 45.3 km2 | 2.26 / 2.50 |
  | Berryessa | 131.1 m | 74.0 km2 | 1.83 / 1.91 |

- **Water level**: the month's storage is turned into a level with CDEC's own pairs of level (sensor 6) and storage
  (sensor 15), 2011-2026 (`tools/land/level-storage.json`).
- **Dams**: this page's models at true size. Oroville has its gated spillway and the emergency spillway's weir
  ([DWR](https://cwc.ca.gov/-/media/CWC-Website/Files/Documents/2023/09_September/September2023_Items_7_8_Attach_1_OrovilleHandout.pdf)),
  Don Pedro its ogee weir ([Federal Register 2017-22533](https://www.govinfo.gov/content/pkg/FR-2017-10-18/html/2017-22533.htm)),
  Monticello its thin arch and round "morning glory" intake ([USBR](https://www.usbr.gov/projects/index.php?id=186)).
  Trinity is earthfill ([USBR](https://www.usbr.gov/mp/ncao/trinity-river.html)); the place of its round intake is
  approximate. New Melones is an embankment ([USBR](https://www.usbr.gov/projects/index.php?id=569)); its spillway channel lies
  about 1.5 miles away and is not drawn. The survey shows each embankment as a hill: that is cut away and the valley under
  it is a guess. River width is fixed.
- **Woods** follow slope, height, side of the hill, gullies and distance from water. They are not a map of real trees.
- **Roads, bridges and towns** (`js/three/siteTowns.js`): the road lines are the U.S. Census Bureau's TIGER lines, public
  domain. **The houses are not real single houses.** Each 2020 census block gets marks along its own streets, as many as it
  has housing units, thinned where a town has more than 15,000. Bridge shapes are simple and made by rule.
- **Trees** (`js/three/siteTrees.js`): ponderosa-type pine, grey pine, oak and brush, all made in code for this page. Near
  the camera they are models. Further off each is a picture of its own model from the side, from half above or from above.
- **Skyline** beyond the surveyed square: the same NOAA ETOPO1 heights as the state map, also at true scale.

**Then and now**: on one of these dams the Compare button draws one line across the same view, September 2014 left and
April 2017 right. Both months can be changed; months without a reading are not offered. Arrow keys, Home and End move the
line. Escape or "Close then and now" leaves.

Code: `js/three/site.js` (the scene), `js/three/siteLand.js` (heights and the dam's valley), `js/three/siteTowns.js`,
`js/three/siteTrees.js`. Rebuild the files with `python3 tools/land/build_land.py [folder with the USGS downloads]`, then
`sh tools/land/get_tiger.sh <folder>` and `python3 tools/land/build_towns.py <folder>` (needs numpy and Pillow).

### Homes, and where the water comes from

- The card's homes line uses "One acre-foot of water is enough to serve two families of four for a year"
  ([California DWR](https://cww.water.ca.gov/yearly-summary)), rounded to two digits. Other state pages say one to two
  homes. The shares (farms 42%, rivers and nature 47%, cities 11%) are [DWR's statewide averages](https://cww.water.ca.gov/water-use).
- "Water comes from" (`js/waterFrom.js`, sources in its comments): the river each dam stands on as the National Inventory of
  Dams names it, and the State Water Project, Bureau of Reclamation and Metropolitan Water District for lakes filled by
  aqueduct or tunnel. Clear Lake, Bucks Lake and Courtright have no line, because no source was clear.
- The dashed line from Pyramid Lake to Castaic Lake is the Angeles Tunnel, 7.2 miles underground
  ([Federal Register 2020-02809](https://www.govinfo.gov/content/pkg/FR-2020-02-12/html/2020-02809.htm)). Its path here is
  approximate. Rivers above the lakes on the state map are found from the relief, not surveyed; Perris and Diamond Valley
  have none, above or below, because pipes fill and empty them (sources in `js/waterFrom.js`).

### River bed photos

The stones under the rivers (High quality) are two photo textures from [Poly Haven](https://polyhaven.com), shrunk to
512 pixels, both **CC0** (public domain): `assets/river/pebbles.jpg` from "Ganges River Pebbles" and
`assets/river/gravel.jpg` from "River Small Rocks". Every other water, foam and leaf texture is drawn by the page.

## Data

All counts and date ranges on the page are computed from these files; none is hard-coded.

- `data/reservoir_storage_monthly.csv`: CDEC sensor 15 (reservoir storage, acre-feet), duration `M`. **A monthly
  "M" value is end-of-month storage**: CDEC stamps it with the first day of the month and its observation date is
  the month's last day (e.g. `2026-09` is storage on 30 September 2026). The `flag` column is CDEC's `DATA_FLAG`
  as published: `r` = revised by the operator, `e` = estimated, blank = as reported. CDEC data are provisional until
  revised; the big operators revise once a water year closes, so the page treats every month after the latest
  revised value (currently Oct 2025 onward) as provisional and marks it on the timeline, in the summary and in
  tooltips. Estimated values are noted in the tooltip and detail card.
- **Gaps.** A few months are missing on CDEC (Diamond Valley 2012-11, 2013-06 and 2023-04; Seven Oaks 2017-09;
  Pardee 2026-08; and four reservoirs that had not filed September 2026 yet). `js/data.js` interpolates interior gaps of
  up to 3 months and carries the last value forward for up to 2 months at the end, so the total's denominator does
  not jump. Filled months are named in the summary panel and flagged in the tooltip; longer gaps stay empty.
- `data/river_flow_monthly.csv`: CDEC sensor 41 (daily mean flow, cfs) averaged per month, with the number of days
  behind each mean. Only 5 of the 14 linked gauges report daily flow (BTC, CLV, OBB, PCN, POH); BTC has gaps
  (Feb 2023 back to Oct 2022, and Nov 2024 to Nov 2025). A month without a reading is drawn at a fixed width.
- `data/reservoir_meta.csv`: corrections and roles on top of the 2016 `reservoir_filtered_data.csv` (which the
  legacy page still reads unchanged).
  - **Capacities.** Where reported storage ran well over the 2016 capacity, the capacity is replaced with the
    current value from CDEC's Reservoir Information list (https://cdec.water.ca.gov/reportapp/javareports?name=ResInfo)
    and the station notes on each station's CDEC metadata page:
    Clear Lake 315,000 → 313,000 AF (revised May 2015, Yolo County FC&WCD); Terminus / Lake Kaweah 143,000 → 185,600 AF
    (spillway raised with fuse gates in 2004); Union Valley 230,000 → 266,369 AF (revised April 2015, SMUD); Wishon
    118,000 → 128,300 AF (updated May 2015, USBR); Pardee 197,950 → 203,795 AF (EBMUD's revised table, October 2016,
    at spillway crest). The remaining months over 100% are real: surcharge above a spillway crest in flood years
    (e.g. Berryessa and Whiskeytown in Feb 2019, Pardee in Dec 2022), and Clear Lake in flood.
  - **Clear Lake** is a natural lake, not a reservoir behind a dam. Its capacity is the storage at the full-lake level
    (7.56 ft on the Rumsey gauge), so it reads up to 134% in flood (Feb 2017). The detail card calls it a natural
    lake; in 3D the outlet structure drawn is the small concrete Cache Creek Dam that regulates it.
  - **Flood-control basins.** Seven Oaks and Prado on the Santa Ana River are kept nearly empty by design to catch
    storm runoff. They are drawn with a striped steel-blue mark instead of the drought colours and are left out of
    the % full total and the "below 40% full" count. CDEC has no storage readings for Prado.
  - The totals ("34 tracked reservoirs") therefore cover the storage reservoirs with CDEC data.
- `data/drought_periods.csv`: the drought bands on the timeline, from the governor's proclamations:
  - **2012–2016 drought**: drought state of emergency proclaimed by Gov. Edmund G. Brown Jr. on 17 January 2014
    (https://www.ca.gov/archive/gov39/2014/01/17/news18368/); ended by Executive Order B-40-17 on 7 April 2017, except
    in Fresno, Kings, Tulare and Tuolumne counties (https://www.ca.gov/archive/gov39/2017/04/07/news19747/).
  - **2020–2022 drought**: Gov. Gavin Newsom proclaimed a drought emergency in Mendocino and Sonoma counties on
    21 April 2021 (https://www.gov.ca.gov/2021/04/21/governor-newsom-takes-action-to-respond-to-drought-conditions/), extended it to
    all 58 counties on 19 October 2021, and rolled most drought orders back with Executive Order N-5-23 on 24 March 2023
    (https://www.gov.ca.gov/2023/03/24/governor-newsom-eases-drought-restrictions/). The band ends there,
    although the emergency itself stayed in force: Executive Order N-3-24 ended it in 19 counties on 4 September 2024
    (https://www.gov.ca.gov/wp-content/uploads/2024/09/9.4.24-Drought-EO-N-3-24.pdf), and a proclamation of
    24 March 2026 terminated what remained of it
    (https://www.gov.ca.gov/wp-content/uploads/2026/03/SOE-Termination-Proclamation_For-Print.-FORMATTED-3-23-26.pdf).
    The band uses March 2023, when the drought orders were lifted after the wet winter, as the end of the drought.
- `data/precip_monthly.json` (built by `scripts/fetch_precip.py`): monthly precipitation at DWR's three Sierra
  precipitation indexes, CDEC 8SI (Northern Sierra 8-Station), 5SI (San Joaquin 5-Station) and 6SI (Tulare 6-Station),
  sensor 2, duration `M` (the month's total, inches). The average for each calendar month is the mean over water years
  1991-2020 from the same series (8SI comes to 53.2 in a year, as DWR publishes). **Water year to date** is the sum of
  the months since October against the same months' averages; a missing month makes it unknown from then on, never
  filled in. The page shows the three indexes added together ("Sierra") in the summary and the Analysis charts.
- **Storage outlook** (`js/forecast.js`, computed in the browser): from the latest month, each past year's change in
  statewide % full over the next six months is applied to today's value; years whose water-year-to-date precipitation
  was closest to this year's count more. The page shows the middle path and the 5th-95th percentile band, capped at the
  fullest the state has been in each calendar month. Tested on every past month with at least four earlier years, six
  months ahead the middle line was off by about 9 points of capacity on average and the real value fell inside the band
  about 4 times in 5. It is an outlook from the record, not a weather forecast.
- `data/snowpack_monthly.json` (built by `scripts/fetch_snow.py`): snowpack as **% of the April 1 average**,
  statewide and for CDEC's North / Central / South Sierra sections, one value per month from October 2011 to the last
  storage month. How it is made, mirroring CDEC's *Daily Statewide Summary of Snow Water Content*:
  - **Stations**: the automatic snow pillows CDEC lists under "Stations included" in its DLYSWEQ report
    (https://cdec.water.ca.gov/reportapp/javareports?name=DLYSWEQ): North = Trinity through Feather and Truckee,
    Central = Yuba and Tahoe through Merced and Walker, South = San Joaquin and Mono through Kern. The station IDs used
    are stored in the JSON (`stations`). LVT (Leavitt Lake) is listed under both Central and South and counts in both;
    FLV and LLX have no April 1 average on CDEC and are left out (111 stations in all).
  - **April 1 average** per station: the "Apr 1 Avg (IN)" column of CDEC's Daily Snow Sensor Report
    (https://cdec.water.ca.gov/reportapp/javareports?name=PAGE6), stored in the JSON (`apr1_in`).
  - **Snow water equivalent**: CDEC sensor 3 (SNOW WC, inches), daily (`dur_code=D`), from
    `https://cdec.water.ca.gov/dynamicapp/req/CSVDataServlet?Stations=…&SensorNums=3&dur_code=D`. A month's value is
    the reading on its **1st** (the snow-survey convention: "April" means April 1), or the 2nd or 3rd if the 1st is
    missing. Negative readings count as 0; readings above max(150 in, 4 × the station's April 1 average) are treated
    as sensor errors and dropped.
  - **% of April 1 average** = sum of SWE over the stations reporting that day ÷ sum of those stations' April 1
    averages; statewide uses every station. A section with fewer than half its stations reporting gets no value (null,
    shown as "No data"); nothing is interpolated. The figures can differ by a few points from CDEC's own published
    summary, which uses its station list of the day.
  - On the page: the statewide figure in "Statewide this month", the fourth chart, and timeline flags at the lowest
    April under 15% (April 2015) and the highest month over 150% (April 2023). In 3D the Snowpack layer drapes snow on
    the Sierra Nevada, Cascades and Trinity Alps; the snowline for each section is set from its % (about 1,500 / 1,800 /
    2,150 m at 100% in the north / centre / south, lower in a big year, only the high peaks in a dry one), split by
    latitude at 39.35° and 37.55° N (an approximation of the basin groups). In the melt months (April to July) pale
    pulses run down the mountain reservoirs' inflow rivers, scaled by how much the section's snowpack fell between the
    1st of that month and the 1st of the next. The 2D map washes the mountain counties of each section white by its %
    (a region indication, not the actual snow extent).

- **Water-year charts** (`js/yearCharts.js`, under the Analysis charts, both linked to the timeline; click a month to
  move it there; each has a "Show as a table" view):
  - **Drought years compared**: statewide % full at the end of each month, October to September, for this water year
    against the drought water years 2014, 2015, 2021 and 2022 and the average of every complete water year on the page
    (2012 onward). The other years are drawn faint behind them; each drought year can be hidden with its button.
  - **Snowpack by Sierra section**: North, Central and South % of the April 1 average on the 1st of each month of the
    timeline's water year (from `data/snowpack_monthly.json`), with the statewide figure and the record's median.
- **Data line**: "Data through Nov 2026 · updated 12 Dec 2026" in the top bar and the footer comes from
  `data/data_status.json` (written by `scripts/data_status.py`): the last storage month, and the date the data files last
  changed. The page says so when the refresh is late or an extra file (snowpack, precipitation) did not load; if a file the
  map needs fails, the loading card names it and offers "Try again".

## After the original installation

Yoon Chung Han's *California Drought Impact* (2016–17) was laser-cut wood, projection mapping and MaxMSP
sound played by hand movements ([her project page](http://yoonchunghan.com/portfolio/california-drought-impact.html)).
These parts of the page are made in the spirit of that work. None of her photos, video or patches are copied here.

- **Wood view** (`?mode=wood`, `js/wood/`): the state as stacked birch layers cut along the terrain (300, 800,
  1400, 2100 and 2900 m contours of the ETOPO grid), with walnut where nearby reservoirs are below 80% of their
  usual level for the calendar month and dark walnut below 55%. Between reservoirs the value is spread by
  distance and capacity, so the walnut shapes are drawn, not mapped. A strip of six pieces (September 2012 to 2017)
  jumps to each year.
- **Cut file**: "Download cut file (SVG)" in the wood view saves the month as a laser-cutter file in millimetres:
  one group per sheet (base outline, five birch layers, walnut and dark-walnut inlays), red hairline cuts, black
  engraving for the month.
- **3D print**: "Download 3D print (STL)" in the wood view saves a printable model of the ten largest reservoirs.
  Each reservoir is a round column on a base plate. Column height is % full (60 mm = 100%) and column area is
  capacity, so a column's volume follows the water stored. A back wall carries 25 / 50 / 75 / 100% lines and the
  month, the plate carries each name and %, and the back of the wall carries a caption. The piece is
  196 × 64 × 76 mm with a flat bottom and no overhangs, so it prints without supports on a 200 mm bed.
  There is one model per September (the end of the water year). The link gives the latest one up to the month on
  the timeline and names it.
  - The models are in `assets/print/` (`reservoirs-YYYY-MM.stl`, a PNG preview of each in `preview/`, and the
    list in `index.json`). `scripts/build_print_models.mjs` writes them from the data files. It writes one script
    per month in `assets/print/src/`, then runs [Sculta](https://www.npmjs.com/package/sculta-3d) 0.4.6 to make the
    STL and the preview. After a data refresh, run `node scripts/build_print_models.mjs` (or name months, for example
    `2014-09`) and commit the new files. If Sculta is not at the default path, set `SCULTA` to its `bin/sculta.mjs`.
  - Sculta is GPL-3.0. It is a build tool only: it is not bundled into the page or the repository. Only its output
    (the STL and PNG files) and our own generator and model scripts are committed.
  - Sculta's built-in font has only capital letters, digits and a few signs, so the engraving reads, for example,
    "SHASTA" and "25", and the caption says "PERCENT" in place of "%".
- **Projection mode**: only the map, on black, for projecting onto a cut-out California. Arrows move it
  (Shift for bigger steps), + / − size, &lt; / &gt; turn, PageUp / PageDown step the month, 0 resets, Esc leaves.
  The fit is remembered in the browser.
- **Hand control**: off by default. When turned on it asks for the webcam and loads MediaPipe hand tracking
  (`@mediapipe/tasks-vision` 0.10.14, pinned); moving a hand left or right moves through the months, a pinch holds
  the month. The video is processed in the browser and never sent anywhere.
- **Data melody** (sound menu): one wooden note per month. Pitch follows statewide % full on a pentatonic scale;
  wet months ring like a marimba, dry ones knock like a wood block. If the original MaxMSP patch becomes available,
  Cycling '74's RNBO can export it to Web Audio, and it could replace this synth.

## Run locally

From the repo root:

```sh
python3 -m http.server 8000
```

Then open http://localhost:8000/ (`?mode=2d` opens the 2D map, `?month=2015-09` picks a month, `?quality=low|high`).
The 2016 version is at http://localhost:8000/legacy/.

Refresh the data:

- `python3 scripts/fetch_cdec.py [start] [end]`: CDEC storage (with `DATA_FLAG`) and flow, dates as YYYY-MM-DD.
  The end defaults to the last day of the previous month, and trailing months that fewer than 80% of reservoirs
  have filed are dropped, so the series ends on the latest complete month.
- `python3 scripts/fetch_elevation.py`: NOAA ETOPO1 elevation grids via ERDDAP (public domain).
- `python3 scripts/fetch_precip.py`: CDEC precipitation indexes → `data/precip_monthly.json` (run after `fetch_cdec.py`;
  it ends at the last storage month). Takes under a minute.
- `python3 scripts/fetch_snow.py`: CDEC snow pillows → `data/snowpack_monthly.json` (run after `fetch_cdec.py`; it
  ends at the last storage month). Takes about six minutes.
- `python3 scripts/data_status.py`: writes `data/data_status.json` (run last). Its "updated" date, and the "generated"
  date inside the snowpack and precipitation files, change only when the data itself changes, so the monthly workflow
  commits nothing in a month when CDEC had nothing new.

Dam types for the largest reservoirs follow the real structures; the rest are a reasonable guess by size and
setting. On the state map lake outlines are generated, not surveyed, and so are the canyons round the
dams. Shasta and Folsom, once opened, are the exception (see above).

Rock, rockfill and concrete textures in `assets/textures/` (loaded on High quality only) are from
[Poly Haven](https://polyhaven.com), licence [CC0](https://polyhaven.com/license): `rock_face_03` (`cliff*.jpg`),
`rocks_ground_01` (`rockfill*.jpg`), `aerial_rocks_04` (`slope.jpg`) and `concrete_wall_006` (`concrete.jpg`), resized
and recompressed.

## Tests

`tests/check.mjs` runs headless Chromium with Playwright against a server it starts on a free port. It checks
for console errors, the 2D map, detail card, sound (off by default, builds on click, mute), WebGL terrain,
lake levels over time, 3D hover and click fly-to, time of day, compare, replay and the iPhone 12 layout, and
saves screenshots to `tests/screenshots/`.

```sh
CHROME_BIN=/path/to/chrome-headless-shell node tests/check.mjs
# PLAYWRIGHT_FROM=/path/to/package.json selects which install of playwright to load
# ONLY=zoom (or layers, drought, years) runs one group of checks, in a couple of minutes
# SECTION=base (or 2d, 3d-a, 3d-b, motion, ux, land, phone) runs one part; ux covers the state view, label overlaps and
# Then / Now, land the surveyed country round Shasta and Folsom
```

On a Mac the checks draw with the GPU through Metal, so the full run takes about 8 minutes; elsewhere they use
SwiftShader (software GL, no GPU needed), which is about three times slower. `CHROME_ARGS` overrides the GL flags.
