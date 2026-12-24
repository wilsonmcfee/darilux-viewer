// One entry per room. Adding a studio (or swapping a placeholder for the real scan) is an
// edit here only; the labels, the viewer window and the deep link (#studio-b) follow from it.
//
//   src       .ply / .compressed.ply / .sog / lod-meta.json (streamed). Relative paths are
//             served from this site; absolute URLs need CORS enabled on their host.
//   srcMobile optional lighter scan for phones and WebGL2 (e.g. the same splats with
//             --filter-harmonics 0); ?lite=1 / ?full=1 force one or the other for testing.
//   srcUltralight optional smaller scan still, loaded in srcMobile's place on phones.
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
//             `caption` (the small line under it) and `icon` ('speaker'). `brief` says the same in
//             one sentence, two at most, for the card on a phone, where every line covers some of
//             the view; `name` is what its menu calls a hero with no `label`. A hero's `pose.fov`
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
        id: 'a',
        letter: 'A',
        name: 'Studio A',
        status: 'Live scan',
        rooms: [
            {
                id: 'control',
                name: 'Control room',
                // Base_nomasks_gen1settings_3M40k (2026-12-21): Spirula, 3M gaussians / 40k steps, trained
                // on 800 images from clips 010-013 together (the fixed-exposure ones), no shadow masks.
                // Built with splat-transform 3.10.2, the pipeline's pinned converter (SOG v2 chunks):
                // thinned to 2.55M to keep the entry download inside the 30-50 MB budget, then
                // 50 / 25 / 10 % of that:
                //   full.ply -l 0 lod1.ply -l 1 lod2.ply -l 2 lod3.ply -l 3 lod-meta.json --filter-nan
                // 1,172 stray gaussians outside the room were trimmed, which also takes the window's blue light off
                // the floor, and 88,530 reflections behind the vocal booth glass were cut, so that window is an
                // empty portal like Studio B's (both Will's choice). 93.2 MB in 81 files; entering fetches the four
                // LOD 0 chunks, 47.1 MB.
                // v2 (2026-12-22): screens recoloured to matte black and the false rainbow taken out of the desk on
                // both files, no retrain; adds a few thousand small black splats on the screens. Its own folder, so
                // a cached chunk of the build before can't mix in. Pipeline scripts/commands-recolour.md.
                // Full record: the pipeline's scenes/jftr/studio-a/scene.json.
                src: 'splats/studio-a/combined-v2/lod-meta.json',
                // phones and WebGL2: its own 1M training on the same images (Mobile_1M30k), same frame, trim
                // and window cut, as one bundled SOG v2. 985,443 gaussians, 16.8 MB, SH3.
                srcMobile: 'splats/studio-a/combined-v2/studio-a-mobile.sog',
                srcUltralight: 'splats/studio-a/ultralight-v1/studio-a-ultralight.sog',
                // rendered from `start` in the 4:3 window at fov 103
                poster: 'splats/studio-a/combined-v2/poster.webp',
                // Metric, floor at y = 0, default rotation. The scale comes from the 19-inch rack gear and
                // the Apple keyboard on the desk (the solve was 3.6% small); not checked against the
                // layout drawing. Start picked by Will (the lounge, facing the desk). No walk block until the
                // walkable area is checked.
                start: { position: [-2.1, 1.55, 0.1], target: [1.6, 1.3, 0.05] },
                fov: 103,
                // Framed to leave the bottom right clear for the card. As in Studio B, the copy names only
                // what can be read off the gear in the scan. Copy approved by Will, 2026-12-22.
                heroes: [
                    {
                        label: 'PMC mains',
                        caption: 'Set into the front wall',
                        icon: 'speaker',
                        description: `A pair of PMC mains built into the front wall, angled in towards the chair with the screen between them. Their amplifiers sit in timber-framed bays just below. The desk stays low enough to keep the line from speaker to listener clear.`,
                        brief: 'A pair of PMC mains built into the front wall, angled in towards the chair.',
                        pose: { position: [0.1, 1.62, -0.05], target: [2.4, 1.45, 0.05], fov: 90 }
                    },
                    {
                        label: 'Outboard',
                        caption: 'Tube-Tech, Universal Audio, API',
                        description: `The analogue chain, racked into the desk within reach of the chair: a Tube-Tech CL 1B and a Universal Audio 1176LN for compression, with four channels of API preamp above them. A level can be set by hand while the take is still running.`,
                        brief: 'A Tube-Tech CL 1B, a Universal Audio 1176LN and four channels of API preamp, racked into the desk.',
                        pose: { position: [0.12, 1.3, 0.75], target: [0.8, 0.68, 1.09], fov: 82 }
                    },
                    {
                        label: 'Lounge',
                        caption: 'Room for everyone to listen',
                        description: `A deep sofa runs along the back wall and turns the corner, with three stools on the rug in front. It faces the mains across the whole room, so the people who came to listen hear the mix from a proper seat and stay out of the engineer's way.`,
                        brief: 'A deep sofa along the back wall, facing the mains across the whole room.',
                        pose: { position: [-0.6, 1.5, 0.9], target: [-3.0, 0.35, 0.35] }
                    }
                ]
            },
            {
                id: 'booth',
                name: 'Vocal booth',
                // Desktop_1M30k (2026-12-22): Spirula, 1M gaussians / 30k steps, trained on 400 images from
                // the booth's own clips. Built with splat-transform 3.10.2, the pipeline's pinned converter
                // (SOG v2 chunks), 4 LODs: 999,928 gaussians, then 50 / 25 / 10 % of that. 39.1 MB in 41 files.
                // The window is kept: it is a real view into the control room.
                // booth-v2 (2026-12-22): a brown smudge on the panel under the window, seen only from low down on one
                // side, recoloured in both files. Same gaussians otherwise.
                src: 'splats/studio-a/booth-v2/lod-meta.json',
                // phones and WebGL2: its own 600k training on the same images (Mobile_600k24k), same frame and
                // trim, as one bundled SOG v2. 599,976 gaussians, 11.2 MB, SH3.
                srcMobile: 'splats/studio-a/booth-v2/mobile.sog',
                poster: 'splats/studio-a/booth-v2/poster.webp',
                // Metric, floor at y = 0, default rotation. Scale taken from the connector panel, letter paper and the block courses;
                // not checked against the layout drawing. Full record: the pipeline's
                // scenes/jftr/studio-a-booth/scene.json. `start` is where Free roam and phones begin; the
                // tour opens on the booth's one authored point (tour-points.js).
                start: { position: [-0.8, 1.6, -1.2], target: [0.8, 1.05, 0.9] },
                fov: 103
            }
        ]
    },
    {
        id: 'b',
        letter: 'B',
        name: 'Studio B',
        status: 'Live scan',
        rooms: [
            {
                id: 'control',
                name: 'Control room',
                // The combined solve of all five clips (run Base_combined_3M40k, 3M gaussians / 40k steps),
                // as a streamed LOD tree (LOD 0-3, SOG v2, 81 files, 92.2 MB; LOD 0 is 2.55M gaussians),
                // built with the pipeline's pinned splat-transform 3.10.2. Trimmed to the previous master's
                // bounds, and the vocal booth window is cut to an empty opening, as it was in that master.
                // It keeps the previous scans' frame, so `start` and `heroes` still hold. That frame is
                // NOT metric (about 1 unit = 2.92 m) and its floor is not at y = 0, which is why there is
                // still no walk block.
                // v2 (2026-12-22): screens recoloured to matte black and the false rainbow taken out of the desk on
                // both files, no retrain; adds a few thousand small black splats on the screens. Its own folder, so
                // a cached chunk of the build before can't mix in. Pipeline scripts/commands-recolour.md.
                src: 'splats/studio-b/combined-v2/lod-meta.json',
                // phones and WebGL2: its own 1M training on the same images (Mobile_1M30k), same frame, trim
                // and window cut, as one bundled SOG v2. 994,093 gaussians, 16.7 MB, SH3.
                srcMobile: 'splats/studio-b/combined-v2/studio-b-mobile.sog',
                srcUltralight: 'splats/studio-b/ultralight-v1/studio-b-ultralight.sog',
                // rendered from `start` in the 4:3 window at fov 82
                poster: 'splats/studio-b/combined-v2/poster.webp',
                // Record: pipeline scripts/commands-studio-b.md, 2026-12-22.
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
                        brief: 'An acoustic piano in the control room, so a part can be tried and kept without changing rooms.',
                        pose: { position: [0.19, 0.26, 0.159], target: [0.261, -0.001, 1.122], fov: 89 }
                    },
                    {
                        label: 'Hazelrigg',
                        caption: 'Hand-built outboard, within reach',
                        description: `A pair of Hazelrigg Industries units racked at arm's length of the chair, not shut away in a machine room. That placement is the point: gear like this earns its keep when someone reaches over and moves a knob while the take is running, and hears what it did.`,
                        brief: 'A pair of Hazelrigg Industries units, racked at arm’s length of the chair.',
                        pose: { position: [0.42, 0.173, 0.314], target: [1.155, -0.503, 0.254], fov: 89 }
                    },
                    {
                        label: 'Outboard',
                        caption: 'The rack beside the chair',
                        description: `The rest of the chain, stacked where it can be reached without standing up — dynamics, equalisation and conversion in one rack. Everything here is a decision made on the way in, committed to the take, rather than a plugin reached for a fortnight later.`,
                        brief: 'Dynamics, equalisation and conversion in one rack, reached without standing up.',
                        pose: { position: [0.37, 0.202, 0.164], target: [1.22, -0.207, -0.17], fov: 82 }
                    },
                    {
                        // the only one without its own fov: the soffit pair reads right at the
                        // studio's 82, so there is no number here to keep in step with it
                        label: 'PMC monitors',
                        caption: 'Mains flush to the front wall',
                        description: `A pair of PMC mains set into the front wall, the baffle finishing flush with the acoustic treatment so the speaker and the wall read as one surface. The chair sits on the centre line between them — the one position in the room where the stereo image is true, and the position every decision gets made from.`,
                        brief: 'A pair of PMC mains set flush into the front wall, with the chair on the centre line between them.',
                        pose: { position: [0.633, 0.333, 0.005], target: [1.63, 0.4, 0.034] }
                    },
                    {
                        label: 'Wurli',
                        caption: 'Reeds and pickups, not a sample',
                        description: `A Wurlitzer on its legs against the treatment, pedal down, left out where someone can just sit at it. Struck reeds and a pickup rather than a sample library: it drifts a little against itself and bites when you lean on it, which is the whole reason to keep a real one in the room.`,
                        brief: 'A real Wurlitzer, left out where anyone can sit down at it.',
                        pose: { position: [-0.298, 0.173, -0.245], target: [-0.341, -0.066, -1.215], fov: 93 }
                    },
                    {
                        label: 'Lounge',
                        caption: 'Where the room gets listened to',
                        description: `The far end of the room, away from the desk. Sessions run long, and a good number of the decisions that matter get made by someone sitting back here with their hands nowhere near the faders — the distance is where a mix stops being a set of moves and starts being a record.`,
                        brief: 'The far end of the room, away from the desk, where a mix starts being a record.',
                        pose: { position: [0.092, 0.158, 0.244], target: [-0.883, 0.001, 0.089], fov: 93 }
                    }
                ],
                // ---- Elegance tour: the window's default layout (tour-mode.js) ----------------------
                // The desktop tour view: a rail of points down the right third of the frame, each one
                // a close-up the camera locks onto and arcs slowly around. Data only — tour-mode.js reads
                // this and knows nothing else about Studio B.
                //
                //   title   the name at the head of the rail
                //   points  in the order the play button walks them
                //
                // Per point:
                //   label   the name beside the node on the rail
                //   pose    the framing, authored exactly as a hero pose is (?author, press C). These
                //           seven ARE the hero poses above, plus `start` as "Room", so the tour ships
                //           against framings that have been seen in the viewer rather than guessed.
                //           The tour frame IS the studio window, 4:3 and uncropped, and the rail lies
                //           over the right third of it -- the space these poses already leave clear.
                //           So a framing that reads well in the window reads well in the tour, and a
                //           point whose subject drifts under the rail wants re-authoring, not a knob.
                //   blurb   the paragraph in the card
                //   specs   optional rows under a rule: [{ label, value }]
                //   orbit   the lock that engages when the fly-in lands:
                //     aim     where the subject sits ACROSS the frame, as a fraction of the half-width
                //             from the centre: -1 the left edge, 0 the axis, +1 the right. It moves the
                //             orbit pivot, never the framing. The default, -0.333, is the middle of the
                //             two thirds the rail does not cover, which is where a pose authored for
                //             this layout puts its subject; set it per point when one sits off that.
                //     radius  how far ahead of the camera the subject is along that aim, in world
                //             units. Aim says which way the pivot lies, radius says how far -- and
                //             together they are what makes the idle motion read as the OBJECT turning
                //             rather than the room sliding past it. Every radius below is MEASURED
                //             off the splat, not guessed: a ray from the pose through the aim point,
                //             the splat centres within ~2 degrees of it collected, and the median
                //             distance taken, so the pivot lands just inside the surface the camera
                //             is pointed at. The old default of 1 is the distance the pose bench
                //             happens to write its target at, which for this room put the pivot a
                //             good metre and a half BEHIND the piece -- the object swung across the
                //             frame instead of turning. Re-measure whenever a pose moves:
                //             __tourRadii() in the console prints the whole set, paste-ready.
                //     pivot   [x, y, z] instead of aim and radius, once the subject has a measured
                //             point. It wins over both.
                //     arc     yaw the visitor may drag through, degrees either side of the landing
                //             yaw, and asymmetric is the point: [-30, 6] keeps a piece backed against
                //             a wall off the wall side. Default [-14, 14]. The edges are elastic, not
                //             hard — a drag past one compresses and springs back.
                //     speed   idle sway, degrees per second. Default 3.5, which is slower than it
                //             sounds: at ±14° a full swing takes about eight seconds.
                //     mode    'sway' (default) | 'spin' (full turntable) | 'none' (hold still)
                //     amplitude  idle-sway half-width. Defaults to half the arc, so resting motion is
                //             gentler than what dragging allows.
                //
                // THE COPY IS PLACEHOLDER. Where a line says something about the room it is taken from
                // the notes above in this file; everywhere else it says so. No gear provenance has
                // been invented — fill `blurb` and `specs` from the studio's own equipment list.
                tour: {
                    title: 'Studio B · Tour',
                    // Synthetic recapture (pipeline stage 5a): the lens every point is shot through once
                    // its fly-in lands -- see js/dof.js. Carried over from the lens tool's Studio B heroes
                    // (C:\3dgs-assets\studio-b-dof\public\heroes.json): f/2, isolation 8, focus band 0.2,
                    // at the scale that look was dialled in at, 0.235 units per metre. That is the same
                    // scan's units (this frame IS that scan's), but deliberately not metric: the metric
                    // figure is ~0.342 (1 unit ~ 2.92 m), which would make the blur shallower. Each point's
                    // `lensMm` is the lens tool's for the matching hero: it sizes the pupil, not the framing
                    // (the tour poses are framed wider, ~18 mm). Focus is each point's measured orbit
                    // radius. Monitors has no lens-tool hero, so it takes the default lens (its framing's).
                    // `lens: false` stays all-sharp. PROTOTYPE values: tune with __lens() on a point.
                    lens: { fNumber: 2, isolation: 8, band: 0.2, unitsPerMetre: 0.235 },
                    points: [
                        {
                            label: 'Room',
                            // the studio's own opening shot, so the tour starts where the window does
                            pose: { position: [-0.49, 0.274, 0.948], target: [-0.123, 0.159, 0.025], fov: 82 },
                            blurb: 'The opening framing, from the lounge corner — the one spot where the whole room reads at once: the Wurli, the seating, the console under its monitors, and the upright across from it.',
                            // the overview stays sharp: there is no one subject to pull focus onto
                            lens: false,
                            orbit: { arc: [-18, 18], speed: 2.6, radius: 1.576 }
                        },
                        {
                            label: 'Boston Upright',
                            lens: { lensMm: 31 },   // the lens tool's hero
                            pose: { position: [0.19, 0.26, 0.159], target: [0.261, -0.001, 1.122], fov: 89 },
                            blurb: 'The upright, across the room from the console.',
                            orbit: { radius: 0.413 }
                        },
                        {
                            label: 'Hazelrigg',
                            lens: { lensMm: 61 },   // the lens tool's hero
                            pose: { position: [0.42, 0.173, 0.314], target: [1.155, -0.503, 0.254], fov: 89 },
                            blurb: 'Placeholder copy — replace with the studio’s own words for this point.',
                            orbit: { radius: 0.251 }
                        },
                        {
                            label: 'Outboard',
                            lens: { lensMm: 54 },   // the lens tool's hero
                            pose: { position: [0.37, 0.202, 0.164], target: [1.22, -0.207, -0.17], fov: 82 },
                            blurb: 'Placeholder copy — replace with the studio’s own words for this point.',
                            orbit: { radius: 0.214 }
                        },
                        {
                            label: 'Monitors',
                            pose: { position: [0.633, 0.333, 0.005], target: [1.63, 0.4, 0.034] },
                            blurb: 'Placeholder copy — replace with the studio’s own words for this point.',
                            specs: [
                                // the one pair the scan names: the badge reads PMC, and the tour's own
                                // framing shows them standing on the floor against the corner, not
                                // soffit-mounted as an earlier draft of this block claimed.
                                { label: 'Make', value: 'PMC' },
                                { label: 'Position', value: 'Free-standing' }
                            ],
                            orbit: { radius: 0.34 }
                        },
                        {
                            label: 'Wurli',
                            lens: { lensMm: 57 },   // the lens tool's hero
                            pose: { position: [-0.298, 0.173, -0.245], target: [-0.341, -0.066, -1.215], fov: 93 },
                            // Will's own line from the tour mockup
                            blurb: 'Specialty designed grey Wurlitzer — a quick place to come out with some ideas, or spice up your sound.',
                            specs: [
                                // placeholders, straight off the mockup: fill them from the gear list
                                { label: 'Year', value: '19xx' },
                                { label: 'Make', value: '—' }
                            ],
                            orbit: { radius: 0.35 }
                        },
                        {
                            label: 'Lounge',
                            lens: { lensMm: 27 },   // the lens tool's hero
                            pose: { position: [0.092, 0.158, 0.244], target: [-0.883, 0.001, 0.089], fov: 93 },
                            blurb: 'The seating end of the room, looking back across it.',
                            orbit: { arc: [-16, 16], speed: 2.8, radius: 0.907 }
                        }
                    ]
                },
                // No walk block on purpose: gauge.txt reports "metric 0", so this scan has no
                // known scale and both eyeHeight and unitsPerMetre would be invented. It gets one
                // when a measured dimension pins the scale.
            },
            {
                id: 'booth',
                name: 'Vocal booth',
                // Desktop_1M30k (2026-12-22): Spirula, 1M gaussians / 30k steps, trained on 400 images from
                // the booth's own clips. Built with splat-transform 3.10.2, the pipeline's pinned converter
                // (SOG v2 chunks), 4 LODs: 952,033 gaussians, then 50 / 25 / 10 % of that. 38.0 MB in 41 files.
                // The window held mostly reflections of the booth itself, so it is cut to an empty portal.
                // booth-v2 (2026-12-22): faint dark marks on the panel under the window and in the corner by the door, seen
                // only from low down on one side, recoloured in both files. Same gaussians otherwise.
                src: 'splats/studio-b/booth-v2/lod-meta.json',
                // phones and WebGL2: its own 600k training on the same images (Mobile_600k24k), same frame and
                // trim, as one bundled SOG v2. 570,342 gaussians, 10.9 MB, SH3.
                srcMobile: 'splats/studio-b/booth-v2/mobile.sog',
                poster: 'splats/studio-b/booth-v2/poster.webp',
                // Metric, floor at y = 0, default rotation. Scale taken from the connector panel and the block courses;
                // not checked against the layout drawing. Full record: the pipeline's
                // scenes/jftr/studio-b-booth/scene.json. `start` is where Free roam and phones begin; the
                // tour opens on the booth's one authored point (tour-points.js).
                start: { position: [0.55, 1.55, -1.2], target: [-0.25, 1.05, 1] },
                fov: 103
            }
        ]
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
                // Sharp_combined_3M40k (2026-12-22), Will's choice over the lighter-sharpened run and the
                // scan it replaces (StudioC_SHARP_master). Spirula, 3M gaussians / 40k steps, trained on
                // 800 images from the combined clips. Built with splat-transform 3.10.2, the pipeline's
                // pinned converter (SOG v2 chunks): thinned to 2.55M to keep the entry download inside
                // the 30-50 MB budget, then 50 / 25 / 10 % of that:
                //   full.ply -l 0 lod1.ply -l 1 lod2.ply -l 2 lod3.ply -l 3 lod-meta.json --filter-nan
                // The booth window is cut to an empty portal, as in the scan it replaces. 91.5 MB in 81
                // files. Full record: the pipeline's scenes/jftr/studio-c/scene.json.
                // v2 (2026-12-22): screens recoloured to matte black and the false rainbow taken out of the desk on
                // both files, no retrain; adds a few thousand small black splats on the screens. Its own folder, so
                // a cached chunk of the build before can't mix in. Pipeline scripts/commands-recolour.md.
                src: 'splats/studio-c/control/combined-v2/lod-meta.json',
                // phones and WebGL2: its own 1M training on the same images (Sharp_Mobile_1M30k), same frame,
                // trim and window cut, as one bundled SOG v2. 990,154 gaussians, 16.6 MB, SH3.
                srcMobile: 'splats/studio-c/control/combined-v2/studio-c-mobile.sog',
                srcUltralight: 'splats/studio-c/ultralight-v1/studio-c-ultralight.sog',
                // rendered from `start` in the 4:3 window at fov 103
                poster: 'splats/studio-c/control/combined-v2/poster.webp',
                // Metric, floor at y = 0, default rotation. Same placement as the scan it replaces, raised
                // 6.5 cm because that one's floor sat below zero; `start` is raised with it, so the opening
                // view is unchanged. Scale checked on six 19-inch rack units and the Apple keyboard (within
                // 0.15 %), not against the layout drawing. No walk block until the walkable area is checked.
                start: { position: [-1.9, 1.615, 0], target: [2.2, 1.265, 0] },
                fov: 103,
                // PROPOSED views and DRAFT copy, for Will and JFTR to check. Framed to leave the bottom
                // right clear for the card; the copy names only what can be read off the gear in the scan.
                heroes: [
                    {
                        label: 'Console',
                        caption: 'Two racks and a curved desk',
                        description: `A curved black desk with a sloped rack built into each side: the interfaces and patching on the left, the analogue chain on the right. The chair sits on the centre line, with the screen and both monitors square in front of it.`,
                        brief: 'A curved black desk with a sloped rack built into each side.',
                        pose: { position: [-0.65, 1.5, -0.02], target: [1.1, 0.78, 0.06], fov: 90 }
                    },
                    {
                        label: 'Monitors',
                        caption: 'A PMC pair, over the racks',
                        icon: 'speaker',
                        description: `A pair of PMC monitors on stands behind the racks, turned in towards the chair. Two tall strips of light frame the treated wall between them, so the speakers and the screen hold the attention.`,
                        brief: 'A pair of PMC monitors on stands behind the racks, turned in towards the chair.',
                        pose: { position: [-0.35, 1.42, 0.02], target: [1.6, 1.22, 0.1], fov: 80 }
                    },
                    {
                        label: 'Outboard',
                        caption: 'Universal Audio, Tube-Tech',
                        description: `The analogue chain on the right of the desk, tilted up towards the chair: a Universal Audio 1176LN and a Tube-Tech CL 1B among it. Each can be set by hand without leaving the listening position.`,
                        brief: 'The analogue chain, a Universal Audio 1176LN and a Tube-Tech CL 1B among it, tilted up towards the chair.',
                        pose: { position: [0.02, 1.3, 0.62], target: [0.82, 0.74, 0.9], fov: 66 }
                    },
                    {
                        label: 'Patchbay',
                        caption: 'Interfaces, patching and monitoring',
                        description: `The room's connections on the left of the desk: two Universal Audio Apollo interfaces, the patchbays below them, and a panel of microphone, instrument, USB and headphone sockets. A Grace monitor controller sits beside it, and the patch cables hang at the end.`,
                        brief: 'Two Universal Audio Apollo interfaces and the patchbays, with a Grace monitor controller beside them.',
                        pose: { position: [0.0, 1.3, -0.72], target: [0.82, 0.72, -0.62], fov: 68 }
                    },
                    {
                        label: 'Lounge',
                        caption: 'A seat behind the desk',
                        description: `A brown leather sofa against the back wall, a deep armchair beside it and a glass-topped wicker table between them. Three pairs of headphones hang on the wall, ready for whoever sits down to listen.`,
                        brief: 'A brown leather sofa and a deep armchair behind the desk, with headphones ready on the wall.',
                        pose: { position: [0.1, 1.45, -0.35], target: [-2.4, 0.5, 0.2], fov: 93 }
                    }
                ]
            },
            {
                id: 'booth',
                name: 'Vocal booth',
                // Desktop_1M30k (2026-12-22): Spirula, 1M gaussians / 30k steps, trained on 400 images from
                // the booth's own clips. Built with splat-transform 3.10.2, the pipeline's pinned converter
                // (SOG v2 chunks), 4 LODs: 989,812 gaussians, then 50 / 25 / 10 % of that. 38.6 MB in 41 files.
                // The window held only reflections, so it is cut to an empty portal. Replaces the first booth
                // scan (mirrored from SuperSplat).
                // v3: a shadow on the back wall and the trim below it, stored in the scan and seen only from low down
                // on the slat side, recoloured to the wall on both files; nothing moved, added or removed. Its own
                // folder so a cached chunk of v2, which used the same file names, can't mix in.
                src: 'splats/studio-c/booth-v3/lod-meta.json',
                // phones and WebGL2: its own 600k training on the same images (Mobile_600k24k), same frame and
                // trim, as one bundled SOG v2. 594,376 gaussians, 11.0 MB, SH3.
                srcMobile: 'splats/studio-c/booth-v3/mobile.sog',
                poster: 'splats/studio-c/booth-v3/poster.webp',
                // Metric, floor at y = 0, default rotation. Scale taken from the connector panel, letter paper and the block courses;
                // not checked against the layout drawing. Full record: the pipeline's
                // scenes/jftr/studio-c-booth/scene.json. `start` is where Free roam and phones begin; the
                // tour opens on the booth's one authored point (tour-points.js).
                start: { position: [0.55, 1.55, -1.2], target: [-0.25, 1.05, 1] },
                fov: 103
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
        // 299 stray gaussians outside the room were trimmed. 92.0 MB in 81 files.
        // v2: the operator's shadow, stored under the floor by the rug's back left corner and seen
        // only from the back of the room, recoloured to the wood on both files. It has its own folder
        // so a cached chunk of the first build, which used the same file names, can't mix in.
        // v3 (2026-12-22): screens recoloured to matte black and the false rainbow taken out of the desk on
        // both files, no retrain; adds a few thousand small black splats on the screens. Its own folder, so
        // a cached chunk of the build before can't mix in. Pipeline scripts/commands-recolour.md.
        // Full record: the pipeline's scenes/jftr/studio-d/scene.json.
        src: 'splats/studio-d/combined-v3/lod-meta.json',
        // phones and WebGL2: its own 1M training on the same images (Mobile_1M30k), same frame and
        // trim, as one bundled SOG v2. 1,002,991 gaussians, 16.9 MB, SH3.
        srcMobile: 'splats/studio-d/combined-v3/studio-d-mobile.sog',
        srcUltralight: 'splats/studio-d/ultralight-v1/studio-d-ultralight.sog',
        // rendered from `start` in the 4:3 window at fov 100
        poster: 'splats/studio-d/combined-v3/poster.webp',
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
                brief: 'A pair of PMC monitors on stands, turned in towards the chair with the screen between them.',
                pose: { position: [-1.05, 1.45, 0.72], target: [1.0, 1.1, 0.78], fov: 90 }
            },
            {
                label: 'Desk',
                caption: 'Everything within one reach',
                description: `A plain desk with only what a session needs on it: the monitor controller on the left, keyboard and mouse in the middle, and a small set of shortcut keys under the screen. The outboard rack stands at its right-hand edge.`,
                brief: 'Only what a session needs: the monitor controller, a keyboard and mouse, and a few shortcut keys.',
                pose: { position: [-0.75, 1.4, 0.6], target: [0.25, 0.55, 0.95], fov: 85 }
            },
            {
                label: 'Outboard',
                caption: 'BAE, Universal Audio, Tube-Tech',
                description: `The analogue chain in one sloped rack beside the chair: a BAE preamp, a Universal Audio 1176LN and a Tube-Tech CL 1B. Each can be set by hand without leaving the listening position.`,
                brief: 'A BAE preamp, a Universal Audio 1176LN and a Tube-Tech CL 1B in one sloped rack beside the chair.',
                pose: { position: [-0.85, 1.3, 1.1], target: [0.03, 0.17, 2.07], fov: 74 }
            },
            {
                label: 'Patchbay',
                caption: 'Converters, monitoring and patching',
                description: `The room's connections in one wooden rack: a Grace m905 for monitoring, two Universal Audio Apollo interfaces, an Aviom input module and the patchbays below them. The patch cables wait on top.`,
                brief: 'A Grace m905, two Universal Audio Apollo interfaces and the patchbays, in one wooden rack.',
                pose: { position: [-0.85, 0.95, 0.05], target: [0.15, 0.36, -0.36], fov: 74 }
            },
            {
                label: 'Lounge',
                caption: 'A seat behind the desk',
                description: `A tufted black sofa against the back wall, with a rug and a low stool in front of it. It faces the monitors, so whoever comes to listen can hear the mix from a proper seat.`,
                brief: 'A tufted black sofa against the back wall, facing the monitors.',
                pose: { position: [-1.0, 1.5, 0.35], target: [-3.0, 0.4, 0.85] }
            }
        ]
    },
    {
        id: 'e',
        letter: 'E',
        name: 'Studio E',
        status: 'Live scan',
        // Base_combined_3M40k (2026-12-21): Spirula, 3M gaussians / 40k steps, trained on 800
        // images from clips 020 and 021 together, no shadow masks. Turned into the frame of the
        // master it replaced (Gen1_MaskTest), so the poses below carried over unchanged. Built
        // with splat-transform 3.10.2, the pipeline's pinned converter (SOG v2 chunks): thinned
        // to 2.55M, which kept the entry download at 46 MB and measured the same as all 3M
        // against real photos, then 50 / 25 / 10 % of that:
        //   full.ply -l 0 lod1.ply -l 1 lod2.ply -l 2 lod3.ply -l 3 lod-meta.json --filter-nan
        // 91.3 MB in 81 files. At the engine's default LOD distances the whole room is inside
        // LOD 0, so entering fetches the four LOD 0 chunks. It has its own folder so a cached
        // chunk of the earlier build, which used the same file names, can't mix with these.
        // v2 (2026-12-22): the operator's shadow by the armchair and the right-hand speakers was
        // recoloured, on the desktop and phone files; same frame, trim and splat counts.
        // v3 (2026-12-22): screens recoloured to matte black and the false rainbow taken out of the desk on
        // both files, no retrain; adds a few thousand small black splats on the screens. Its own folder, so
        // a cached chunk of the build before can't mix in. Pipeline scripts/commands-recolour.md.
        // Full record: the pipeline's scenes/jftr/studio-e/scene.json.
        src: 'splats/studio-e/combined-v3/lod-meta.json',
        // phones and WebGL2: its own 1M training on the same images (Mobile_1M30k), same frame and
        // trim, as one bundled SOG v2. 1,004,873 gaussians, 16.8 MB, SH3.
        srcMobile: 'splats/studio-e/combined-v3/studio-e-mobile.sog',
        srcUltralight: 'splats/studio-e/ultralight-v1/studio-e-ultralight.sog',
        // rendered from `start` in the 4:3 window at fov 103
        poster: 'splats/studio-e/combined-v3/poster.webp',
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
                brief: 'Studio E’s Atmos bed runs on PMC 6-2 monitors, built for rooms where immersive mixes have to translate exactly.',
                pose: { position: [-0.6, 1.35, 0.8], target: [1.45, 1.2, 0.8] }
            },
            { name: 'Desk', pose: { position: [-1.1, 1.95, 0.0], target: [0.053, 0.75, 0.483] } },
            { name: 'Lounge', pose: { position: [0.6, 2.0, 0.0], target: [-2.536, 1.1, -1.314] } },
            { name: 'Headphones', pose: { position: [-0.6, 1.5, 0.3], target: [-1.18, 1.3, 1.683] } }
        ],
        // Elegance tour data (tour-mode.js): the window opens on this tour. Orbit radii were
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
