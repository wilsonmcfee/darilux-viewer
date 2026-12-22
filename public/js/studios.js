// One entry per room. Adding a studio (or swapping a placeholder for the real scan) is an
// edit here only; the labels, the viewer window and the deep link (#studio-b) follow from it.
//
//   src       .ply / .compressed.ply / .sog / lod-meta.json (streamed). Relative paths are
//             served from this site; absolute URLs need CORS enabled on their host.
//   srcMobile optional lighter scan for phones and WebGL2 (e.g. the same splats with
//             --filter-harmonics 0); ?lite=1 / ?full=1 force one or the other for testing.
//   poster    optional still shown in the window before the visitor clicks in.
//   start     where the visitor stands and what they face, in metres, Y-up.
//
//   Author `start` and `heroes` with the pose bench: `npm run dev`, open this page with
//   ?author, enter the room, fly to a framing and press C (Shift+C for `start`). The panel
//   lists what you have captured, re-flies to any of it, edits the copy and the fov, and
//   hands you a block to paste back here. Poses cannot be checked offline — both of Studio
//   B's shipped breakages came from numbers chosen against a render instead of the viewer.
//   fov       field of view in degrees across the wider side of the window (SuperSplat's convention).
//   rotation  optional euler degrees for the splat entity; the default [0, 0, 180] suits scans
//             exported by SuperSplat / splat-transform.
//   mobileFov vertical field of view in the full-screen phone view (default 100), tall enough to
//             keep floor and ceiling in frame. ?fov=NN overrides it for testing on a device.
//   walk      optional walk mode: a fixed eye height and a walkable region (see walk-region.js).
//             { eyeHeight (m above the floor), floorY (world y of the floor), unitsPerMetre,
//               region: { outer: [[x, z], ...], innerRings?, holes?: [{ centre, halfExtent,
//               angleDeg?, pad }], falloff?, spawnMargin? } }. Rings are in world units; pads,
//             falloff and margins in metres. Only a scan with a KNOWN floor and scale gets one.
//   bounds    optional box the visitor can't walk out of, for a studio without a walk region:
//             { min: [x, y, z], max: [x, y, z] }.
//   heroes    optional authored views, shown as numbered buttons (and keys 1–9) that glide the
//             camera there: [{ label?, pose: { position, target, fov? } }]. A hero with a
//             `description` also opens a card on arrival: `label` is its title, plus optional
//             `caption` (the small line under it) and `icon` ('speaker'). A hero's `pose.fov`
//             overrides the studio's `fov` for that framing and eases in along the fly-in —
//             a close subject usually wants a tighter one than the room does. It holds until
//             the next hero or Reset view, and the full-screen phone view keeps its own
//             `mobileFov` (a "wider side" fov does not translate to it).
//   rooms     optional, for a studio with more than one scanned space: [{ id, name, src, start,
//             fov, heroes, ... }]. Each room takes the per-scan fields above; the first is the one
//             "Click to enter" opens, and buttons in the window move between them (one scan in
//             memory at a time). Deep link to a room with #studio-c/booth.

export const STUDIOS = [
    {
        id: 'b',
        letter: 'B',
        name: 'Studio B',
        status: 'Live scan',
        // Will's SuperSplat master ("Studio B Master.ply", 2.92M gaussians, SH3) as a
        // streamed LOD tree (LOD 0-3, 97 files, SOG v2), built with the pipeline's pinned
        // splat-transform 3.10.2. It replaces the first scan (run 20261118-183213, 1.49M),
        // but keeps that scan's frame so `start` and `heroes` still hold: the master is
        // metric, and was moved onto the old frame by a similarity fit on splat centres
        // (scale 0.343, yaw 67°; agrees with a direct fit to the old scan within 0.04°).
        // So this frame is NOT metric (about 1 unit = 2.92 m) and its floor is not at
        // y = 0, which is why there is still no walk block.
        src: 'splats/studio-b/lod-meta.json',
        // phones and WebGL2: Will's lite master (StudioBMobile_lite.ply, 588,467 splats,
        // SH3), the same reconstruction as `src` (fits it to below its own point spacing),
        // moved into the same frame. 10.6 MB.
        srcMobile: 'splats/studio-b/studio-b-mobile.sog',
        poster: 'splats/studio-b/poster.webp',
        // Record for both: pipeline scripts/commands-studio-b.md, 2026-12-18.
        // Authored in the running viewer with the pose bench (?author), replacing a start
        // picked from offline splat-transform renders that put the camera a hand's width
        // behind the back wall — the room was there, the visitor was not in it. The opening
        // shot now stands in the lounge corner, so the whole room reads at once: the Wurli,
        // the seating, the console under its monitors, and the upright across from it.
        start: { position: [-0.49, 0.274, 0.948], target: [-0.123, 0.159, 0.025] },
        fov: 82,
        // Named off the gear as it reads in the scan, not from an equipment list, and the
        // copy says only what the capture shows — no model numbers, no specifications.
        // Studio E's card can quote PMC's driver complement because that copy came from
        // JFTR; inventing the equivalent here would be writing spec sheets for a room we
        // have only looked at. No `icon` on any of them: the set reads without one.
        heroes: [
            {
                label: 'Boston Upright',
                caption: 'An acoustic piano, at the desk',
                description: `An acoustic piano in the control room, not down the hall in the live space. A part can be found, tried and kept without anyone moving rooms or re-patching — which is usually the difference between an idea that makes the record and one that gets talked about and forgotten.`,
                pose: { position: [0.19, 0.26, 0.159], target: [0.261, -0.001, 1.122], fov: 89 }
            },
            {
                label: 'Hazelrigg',
                caption: 'Hand-built outboard, within reach',
                description: `A pair of Hazelrigg Industries units racked at arm's length of the chair, not shut away in a machine room. That placement is the point: gear like this earns its keep when someone reaches over and moves a knob while the take is running, and hears what it did.`,
                pose: { position: [0.42, 0.173, 0.314], target: [1.155, -0.503, 0.254], fov: 89 }
            },
            {
                label: 'Outboard',
                caption: 'The rack beside the chair',
                description: `The rest of the chain, stacked where it can be reached without standing up — dynamics, equalisation and conversion in one rack. Everything here is a decision made on the way in, committed to the take, rather than a plugin reached for a fortnight later.`,
                pose: { position: [0.37, 0.202, 0.164], target: [1.22, -0.207, -0.17], fov: 82 }
            },
            {
                // the only one without its own fov: the soffit pair reads right at the
                // studio's 82, so there is no number here to keep in step with it
                label: 'PMC monitors',
                caption: 'Mains flush to the front wall',
                description: `A pair of PMC mains set into the front wall, the baffle finishing flush with the acoustic treatment so the speaker and the wall read as one surface. The chair sits on the centre line between them — the one position in the room where the stereo image is true, and the position every decision gets made from.`,
                pose: { position: [0.633, 0.333, 0.005], target: [1.63, 0.4, 0.034] }
            },
            {
                label: 'Wurli',
                caption: 'Reeds and pickups, not a sample',
                description: `A Wurlitzer on its legs against the treatment, pedal down, left out where someone can just sit at it. Struck reeds and a pickup rather than a sample library: it drifts a little against itself and bites when you lean on it, which is the whole reason to keep a real one in the room.`,
                pose: { position: [-0.298, 0.173, -0.245], target: [-0.341, -0.066, -1.215], fov: 93 }
            },
            {
                label: 'Lounge',
                caption: 'Where the room gets listened to',
                description: `The far end of the room, away from the desk. Sessions run long, and a good number of the decisions that matter get made by someone sitting back here with their hands nowhere near the faders — the distance is where a mix stops being a set of moves and starts being a record.`,
                pose: { position: [0.092, 0.158, 0.244], target: [-0.883, 0.001, 0.089], fov: 93 }
            }
        ],
        // No walk block on purpose: gauge.txt reports "metric 0", so this scan has no
        // known scale and both eyeHeight and unitsPerMetre would be invented. It gets one
        // when a measured dimension pins the scale.
    },
    {
        id: 'c',
        letter: 'C',
        name: 'Studio C',
        status: 'Live scan',
        rooms: [
            {
                id: 'control',
                name: 'Control room',
                // StudioC_SHARP_master: Spirula, 3M gaussians / 40k steps on the Gen1 dataset
                // (clip _030) with SAM 2.1 shadow/flare/camera-body masks and an unsharp-masked copy
                // of the images; cleaned in SuperSplat. Built with splat-transform 3.10.2, the
                // pipeline's pinned converter (SOG v2 chunks): decimated to 50 / 25 / 10 %, then
                //   full.ply -l 0 lod1.ply -l 1 lod2.ply -l 2 lod3.ply -l 3 lod-meta.json --filter-nan
                // 2.96M gaussians at LOD 0, 108 MB in 97 files. Full record: the pipeline's
                // scenes/jftr/studio-c/scene.json.
                src: 'splats/studio-c/control/lod-meta.json',
                // phones and WebGL2: the separately trained 1M run (StudioC_Mobile_Sharp), cleaned and
                // moved into the desktop build's frame, as one bundled SOG v2. 16.8 MB, SH3.
                srcMobile: 'splats/studio-c/control/studio-c-mobile.sog',
                // rendered from `start` in the 4:3 window at fov 103
                poster: 'splats/studio-c/control/poster.webp',
                // Metric, floor at y = 0, default rotation. Scale set by hand in SuperSplat, not yet
                // checked against the layout drawing, so no walk block yet. DRAFT start (back of the
                // room facing the desk); no heroes until they are picked for this scan (the previous
                // scan's hero poses were in its own frame and no longer apply).
                start: { position: [-1.9, 1.55, 0], target: [2.2, 1.2, 0] },
                fov: 103
            },
            {
                id: 'booth',
                name: 'Vocal booth',
                // mirrored as published from SuperSplat (superspl.at/scene/7c92f7a7): streamed
                // SOG, 2 LODs (1.50M + 0.75M gaussians), 27 MB
                src: 'splats/studio-c/booth/lod-meta.json',
                start: { position: [0.776, 0.994, -3.269], target: [0.562, 0.717, -2.332] },
                fov: 93
            }
        ]
    },
    {
        id: 'd',
        letter: 'D',
        name: 'Studio D',
        status: 'Live scan',
        // Base_combined_3M40k (2026-12-22): Spirula, 3M gaussians / 40k steps, trained on 800 images
        // from the combined clips. Built with splat-transform 3.10.2, the pipeline's pinned converter
        // (SOG v2 chunks): thinned to 2.55M to keep the entry download inside the 30-50 MB budget, then
        // 50 / 25 / 10 % of that:
        //   full.ply -l 0 lod1.ply -l 1 lod2.ply -l 2 lod3.ply -l 3 lod-meta.json --filter-nan
        // 299 stray gaussians outside the room were trimmed. 92.4 MB in 81 files.
        // Full record: the pipeline's scenes/jftr/studio-d/scene.json.
        src: 'splats/studio-d/combined/lod-meta.json',
        // phones and WebGL2: its own 1M training on the same images (Mobile_1M30k), same frame and
        // trim, as one bundled SOG v2. 999,722 gaussians, 17.0 MB, SH3.
        srcMobile: 'splats/studio-d/combined/studio-d-mobile.sog',
        // rendered from `start` in the 4:3 window at fov 100
        poster: 'splats/studio-d/combined/poster.webp',
        // Metric, floor at y = 0, default rotation. The scale comes from the 19-inch rack gear and
        // the Apple keyboard (the solve was 2.397x small); not checked against the layout drawing.
        // No walk block until the walkable area is checked. PROPOSED start and heroes, for Will.
        start: { position: [-2.25, 1.55, 0.75], target: [0.6, 1.0, 0.72] },
        fov: 100,
        // Framed to leave the bottom right clear for the card. As in Studios A and B, the copy names
        // only what can be read off the gear in the scan. DRAFT copy, for Will and JFTR to check.
        heroes: [
            {
                label: 'Monitors',
                caption: 'A PMC pair, on stands',
                icon: 'speaker',
                description: `A pair of PMC monitors on stands, turned in towards the chair with the screen between them. The walls around them are dark and treated from floor to ceiling, so the speakers and the screen are what hold the attention.`,
                pose: { position: [-1.05, 1.45, 0.72], target: [1.0, 1.1, 0.78], fov: 90 }
            },
            {
                label: 'Desk',
                caption: 'Everything within one reach',
                description: `A plain desk with only what a session needs on it: the monitor controller on the left, keyboard and mouse in the middle, and a small set of shortcut keys under the screen. The outboard rack stands at its right-hand edge.`,
                pose: { position: [-0.75, 1.4, 0.6], target: [0.25, 0.55, 0.95], fov: 85 }
            },
            {
                label: 'Outboard',
                caption: 'BAE, Universal Audio, Tube-Tech',
                description: `The analogue chain in one sloped rack beside the chair: a BAE preamp, a Universal Audio 1176LN and a Tube-Tech CL 1B. Each can be set by hand without leaving the listening position.`,
                pose: { position: [-0.85, 1.3, 1.1], target: [0.03, 0.17, 2.07], fov: 74 }
            },
            {
                label: 'Patchbay',
                caption: 'Converters, monitoring and patching',
                description: `The room's connections in one wooden rack: a Grace m905 for monitoring, two Universal Audio Apollo interfaces, an Aviom input module and the patchbays below them. The patch cables wait on top.`,
                pose: { position: [-0.85, 0.95, 0.05], target: [0.15, 0.36, -0.36], fov: 74 }
            },
            {
                label: 'Lounge',
                caption: 'A seat behind the desk',
                description: `A tufted black sofa against the back wall, with a rug and a low stool in front of it. It faces the monitors, so whoever comes to listen can hear the mix from a proper seat.`,
                pose: { position: [-1.0, 1.5, 0.35], target: [-3.0, 0.4, 0.85] }
            }
        ]
    },
    {
        id: 'e',
        letter: 'E',
        name: 'Studio E',
        status: 'Live scan',
        // Gen1_MaskTest: Spirula, 3M gaussians / 40k steps, trained with extra SAM 2.1 shadow,
        // flare and camera-body masks; cleaned in SuperSplat. Built with splat-transform 3.10.2,
        // the pipeline's pinned converter (SOG v2 chunks): decimated to 50 / 25 / 10 %, then
        //   full.ply -l 0 lod1.ply -l 1 lod2.ply -l 2 lod3.ply -l 3 lod-meta.json --filter-nan
        // 2.97M gaussians at LOD 0, 95.7 MB in 97 files. At the engine's default LOD distances
        // the whole room is inside LOD 0, so entering fetches ~46 MB (the six LOD 0 chunks).
        // Full record: the pipeline's scenes/jftr/studio-e/scene.json.
        src: 'splats/studio-e/lod-meta.json',
        // phones and WebGL2: the separately trained 1M run (Gen1_mobileSet), cleaned and turned
        // into the desktop build's frame, as one bundled SOG v2. 15.4 MB, SH3.
        srcMobile: 'splats/studio-e/studio-e-mobile.sog',
        // rendered from `start` in the 4:3 window at fov 103
        poster: 'splats/studio-e/poster.webp',
        // Metric, floor at y = 0, default rotation. The scale was set by hand in SuperSplat and
        // sits within ~5% of the layout drawing, not yet confirmed, so no walk block yet.
        start: { position: [-2.3, 1.55, 0.04], target: [1.5, 1.4, 0.04] },
        fov: 103,
        // The hero poses are the tour's points (below) after Room, as in Studio B. Each leaves
        // the right third of the 4:3 window clear for the tour's rail.
        heroes: [
            {
                // card copy carried over word for word from the original JFTR reel (src/demos.ts)
                label: 'Dolby Atmos Monitors',
                caption: 'PMC 6-2 · Immersive monitoring',
                icon: 'speaker',
                description: `Studio E's Atmos bed runs on PMC 6-2 monitors — a three-way active design PMC released in 2021, purpose-built for rooms where immersive mixes have to translate exactly. Twin 6" woofers, a 2" midrange, and a 1" tweeter are each driven by their own 400W Class-D amplifier, with PMC's ATL bass-loading holding tonal balance steady from quiet reference levels up to 109dB. The result: what you hear at the desk is what ships.`,
                pose: { position: [-0.6, 1.35, 0.8], target: [1.45, 1.2, 0.8] }
            },
            { pose: { position: [-1.1, 1.95, 0.0], target: [0.053, 0.75, 0.483] } },
            { pose: { position: [0.6, 2.0, 0.0], target: [-2.536, 1.1, -1.314] } },
            { pose: { position: [-0.6, 1.5, 0.3], target: [-1.18, 1.3, 1.683] } }
        ],
        // Elegance tour (tour.html) data, ready for when the tour lands. Orbit radii were
        // measured off the splat with the tour's own __tourRadii method (run offline against the
        // source PLY, as a streamed build may keep no centre buffer).
        // THE COPY IS PLACEHOLDER: fill `blurb` and `specs` from the studio's own words.
        tour: {
            title: 'Studio E · Tour',
            points: [
                {
                    label: 'Room',
                    pose: { position: [-2.3, 1.55, 0.04], target: [1.205, 1.4, 1.509] },
                    blurb: 'Placeholder copy — replace with the studio’s own words for this point.',
                    orbit: { arc: [-18, 18], speed: 2.6, radius: 3.421 }
                },
                {
                    label: 'Monitors',
                    pose: { position: [-0.6, 1.35, 0.8], target: [1.45, 1.2, 0.8] },
                    blurb: 'Placeholder copy — replace with the studio’s own words for this point.',
                    // the badge on all three reads PMC
                    specs: [{ label: 'Make', value: 'PMC' }],
                    orbit: { radius: 1.873 }
                },
                {
                    label: 'Desk',
                    pose: { position: [-1.1, 1.95, 0.0], target: [0.053, 0.75, 0.483] },
                    blurb: 'Placeholder copy — replace with the studio’s own words for this point.',
                    orbit: { radius: 1.907 }
                },
                {
                    label: 'Lounge',
                    pose: { position: [0.6, 2.0, 0.0], target: [-2.536, 1.1, -1.314] },
                    blurb: 'Placeholder copy — replace with the studio’s own words for this point.',
                    // measured off only 46 centres: the ray lands on the dark door at the back wall
                    orbit: { arc: [-16, 16], speed: 2.8, radius: 3.595 }
                },
                {
                    label: 'Headphones',
                    pose: { position: [-0.6, 1.5, 0.3], target: [-1.18, 1.3, 1.683] },
                    blurb: 'Placeholder copy — replace with the studio’s own words for this point.',
                    orbit: { radius: 1.384 }
                }
            ]
        }
    }
];
