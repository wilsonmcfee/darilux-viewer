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
        // "Horiz Console and Room", run 20261118-183213 (1.49M gaussians, SH3), encoded
        // with splat-transform 3.11.2:
        //   -N -r 90,0,0 -r 0,0,180 -m --sog-version 2 studio-b.sog
        // Two rotations, because the capture arrives Z-up: spirula sfm uprighted it
        // (sparse/0/gauge.txt: "oriented 1 / up ground"), and the 1828 capture centres
        // agree — the operator's spread is 1.68 x 1.68 across two axes and only 0.55
        // across the third. The 90 lays that Z-up frame down; the 180 is the roll the
        // engine's default rotation would otherwise leave inverted. Check an encode by
        // rendering the .sog with no rotation at all (splat-transform --camera-pos):
        // upright there means upright in the viewer. See TEMPLATE.md gotcha 19.
        src: 'splats/studio-b/studio-b.sog',
        // phones and WebGL2: the same 1.49M with base colour only (adds -H 0), so the
        // view-dependent colour re-bake never runs. 18.4 MB.
        srcMobile: 'splats/studio-b/studio-b-mobile.sog',
        // Authored in the running viewer with the pose bench (?author), replacing a start
        // picked from offline splat-transform renders that put the camera a hand's width
        // behind the back wall — the room was there, the visitor was not in it.
        start: { position: [-0.55, 0.42, 0.12], target: [0.44, 0.3, 0.05] },
        fov: 85,
        heroes: [
            {
                label: 'Main Monitoring',
                caption: 'Soffit mains flanking the centre screen',
                icon: 'speaker',
                description: `The front wall carries a matched pair of soffit-mounted main monitors either side of the centre screen, set flush into the acoustic treatment so the baffle and the wall finish as one surface. The console seat sits on the centre line directly in front of them.`,
                pose: { position: [-0.12, 0.42, 0.1], target: [0.738, 0.383, -0.413], fov: 65 }
            },
            {
                label: 'The Console',
                caption: 'Mixing desk and outboard',
                pose: { position: [-0.3, 0.5, -0.05], target: [0.612, 0.095, -0.121], fov: 70 }
            },
            {
                label: 'Into the Live Room',
                caption: 'The control-room glass',
                pose: { position: [-0.3, 0.44, 0], target: [0.617, 0.365, 0.393], fov: 72 }
            },
            {
                label: 'Upright Piano',
                caption: 'Beside the live-room door',
                pose: { position: [-0.25, 0.4, 0.15], target: [0.311, 0.279, 0.969], fov: 70 }
            },
            {
                label: 'The Lounge',
                caption: 'Sofa, low table and the back wall',
                pose: { position: [0.35, 0.45, 0.05], target: [-0.628, 0.329, 0.221], fov: 80 }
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
                // STUDIO_C_DETAIL_v1.ply (1.5M gaussians, SH3) encoded with splat-transform 3.3.0:
                //   --filter-nan -m -i 3 --max-workers 8 studio-c.sog
                src: 'splats/studio-c/studio-c.sog',
                // phones and WebGL2: the same 1.5M with base colour only (adds --filter-harmonics 0),
                // so the view-dependent colour re-bake never runs. 17.5 MB.
                srcMobile: 'splats/studio-c/studio-c-mobile.sog',
                start: { position: [0.262, 0.096, -0.392], target: [0.25, 0.122, 0.608] },
                fov: 90,
                heroes: [
                    { pose: { position: [-1.359, -0.342, 3.771], target: [-1.596, -0.816, 4.619] } },
                    { pose: { position: [0.239, 1.35, 3.16], target: [0.259, 1.041, 4.111] } },
                    { pose: { position: [2.006, -0.502, 2.095], target: [1.363, -0.651, 1.345] } }
                ]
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
        id: 'e',
        letter: 'E',
        name: 'Studio E',
        status: 'Live scan',
        // streamed from the SuperSplat publish (superspl.at/s?id=2e3188e6) until the files are self-hosted
        src: 'https://d28zzqy0iyovbz.cloudfront.net/2e3188e6/v1/lod-meta.json',
        poster: 'https://s3-eu-west-1.amazonaws.com/images.playcanvas.com/splat/2e3188e6/v1/xl.webp',
        start: { position: [0, 2, 0], target: [2, 2, 0] },
        fov: 103,
        heroes: [
            {
                // card copy carried over word for word from the original JFTR reel (src/demos.ts)
                label: 'Dolby Atmos Monitors',
                caption: 'PMC 6-2 · Immersive monitoring',
                icon: 'speaker',
                description: `Studio E's Atmos bed runs on PMC 6-2 monitors — a three-way active design PMC released in 2021, purpose-built for rooms where immersive mixes have to translate exactly. Twin 6" woofers, a 2" midrange, and a 1" tweeter are each driven by their own 400W Class-D amplifier, with PMC's ATL bass-loading holding tonal balance steady from quiet reference levels up to 109dB. The result: what you hear at the desk is what ships.`,
                pose: { position: [-0.481, 2, 0.017], target: [-1.471, 1.859, 0.021] }
            }
        ]
    }
];
