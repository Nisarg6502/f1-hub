# Track geometry build (CP50, CP56)

Bakes the 3D circuit geometry the Elevation Track viewer loads. Runs in two
places, and never at request time in the API:

- **locally**, writing `frontend/public/tracks/<key>.json` — the CP50 workflow,
  unchanged;
- **as the `f1-track-geometry` Cloud Run Job**, writing
  `gs://f1-scratch-assets/tracks/<key>.json` and reporting progress to Mongo —
  see [Running as a Cloud Run Job](#running-as-a-cloud-run-job).

Either way, a written payload is followed by that circuit's real-world scenery
at `<out>/scenery/<key>.json` — see
[Real-world scenery](#real-world-scenery-build_track_scenerypy).

```bash
pip install -r scripts/requirements.txt
python scripts/build_track_geometry.py --terrain --report
```

Useful flags:

| flag | what it does |
|---|---|
| `--report` | full validation table per circuit — the thing to actually read |
| `--dry-run` | print the API-call plan and stop |
| `--list-remote` | dump every circuit id in the upstream GeoJSON |
| `--only spa,americas` | build a subset |
| `--terrain` | include the surrounding DEM terrain grid |
| `--no-write` | build and validate without writing JSON |
| `--out <dir\|gs://bucket/prefix>` | where the payload goes (default `$TRACKGEO_OUT`, else `frontend/public/tracks`) |
| `--no-progress` | never write `track_geometry_builds` documents |
| `--no-scenery` | do not bake real-world scenery after writing a payload |

Environment:

| var | effect |
|---|---|
| `TRACKGEO_OUT` | default for `--out`. Set to the GCS destination in the job image |
| `TRACKGEO_CIRCUIT` | default for `--only`. `--only` wins if both are given |
| `TRACKGEO_CACHE_DIR` | where the HTTP cache lives (default `<repo>/.cache/trackgeo`) |
| `MONGODB_URI` | when set, the daily quota counter and build progress go to Mongo |
| `OPENTOPODATA_BASE_URL` | point at a self-hosted instance to remove the daily limit |

Tests: `python -m unittest discover scripts/tests`

## Data sources

| what | source | licence |
|---|---|---|
| Centrelines | [`bacinger/f1-circuits`](https://github.com/bacinger/f1-circuits) | MIT |
| Elevation | [OpenTopoData](https://www.opentopodata.org/) — `eudem25m`, `ned10m`, `srtm30m` | per-dataset; EU-DEM © European Union, NED public domain (USGS) |
| Track widths + racing line | [`TUMFTM/racetrack-database`](https://github.com/TUMFTM/racetrack-database) | see repo |
| Banking, corner names, blurbs | curated in `trackgeo/curated.py` | — |

## The quota, and why re-running is free

OpenTopoData's public API allows **1000 calls/day, 1 call/sec, 100 locations per
call**. Every response is cached under `.cache/trackgeo/` (gitignored) keyed by a
hash of the coordinates actually sent, so the first run spends quota and every
run after it is free and offline. Exhausting the daily budget (900 of the 1000,
leaving retry headroom) exits cleanly with everything already fetched still on
disk — it is a resumable stop, not a crash.

**Where the daily counter lives matters more than it looks.** It is
`.cache/trackgeo/quota.json` for a local run, and a `track_geometry_quota`
document in Mongo whenever `MONGODB_URI` is set. That is not a preference: a
Cloud Run Job's local disk is created fresh for every execution, so a file-backed
counter would read 0 at the start of every run, each run would believe it had all
900 calls available, and the real published 1000/day limit would be blown
silently — nothing on our side would ever observe the overspend. The Mongo store
increments with a single atomic `$inc`, so two executions racing cannot each read
the same starting value. With no Mongo configured it falls straight back to the
file, which is why the CLI still works with no infrastructure at all.

**The one structural decision that makes iteration free:** the DEM query set is
built from the *deduped raw* polyline resampled by plain linear interpolation at a
fixed 10 m spacing — never from the smoothed spline. So changing a smoothing
window, a filter constant, or anything in the curation table costs **zero API
calls**. Only adding a circuit or changing `DEM_SPACING_M` spends quota.

Current cost: **~23 calls** for the four circuits' centrelines, ~50 more with
terrain grids. All 24 circuits would be roughly 550.

To remove the limit entirely, run OpenTopoData locally and set
`OPENTOPODATA_BASE_URL=http://localhost:5000` — the budget check is skipped for
any non-public host. Note the honest cost: the global SRTM tile set is ~15 GB.

## Running as a Cloud Run Job

`Dockerfile.trackgeo` + `cloudbuild-trackgeo.yaml` package the same pipeline as
`f1-track-geometry`, a Cloud Run Job in `f1-dashboard-493015` / `asia-south1`.
It mirrors the existing `f1-data-sync` job: a batch process that exits, not a
server. Two things about the cloud context are not preferences and are worth
understanding before changing them.

**Output goes to GCS, not to `frontend/public/tracks/`.** That directory is
copied into the frontend Docker image at *build* time. A payload written there
at *run* time lands on the job's own disk, which nothing serves and which is
deleted when the execution ends — the running frontend container still holds the
image's copy. So the job writes `gs://f1-scratch-assets/tracks/<key>.json`, the
bucket that already serves driver, team and flag images through
`NEXT_PUBLIC_ASSET_BASE_URL`. The local directory is still a first-class
destination for CLI use; this is an added sink, not a replacement.

A circuit committed to the local directory and listed in `BUNDLED_GEOMETRY_IDS`
(`frontend/src/lib/circuit-geometry.ts`) is served from there even if the bucket
has a copy, so rebuilding one of those means committing the new file.

**The quota counter goes to Mongo.** See the section above — a per-execution
counter on ephemeral disk silently blows the real daily limit.

### Build and deploy

**A push to `main` that touches this pipeline redeploys the job automatically**
— a Cloud Build trigger runs `cloudbuild-trackgeo.yaml`, same as the frontend
and backend triggers. That file builds the image, pushes it, and runs
`gcloud run jobs update --image ...` itself, so a merge is normally enough.

The job resource itself only needs creating once, and needs a manual step again
only if you are standing it up for the first time or changing something the
trigger doesn't touch (memory, timeout, retries, the secret binding):

```bash
gcloud run jobs create f1-track-geometry \
  --image gcr.io/f1-dashboard-493015/f1-track-geometry \
  --region asia-south1 \
  --set-secrets "MONGODB_URI=MONGODB_URI:latest" \
  --task-timeout 30m \
  --max-retries 0 \
  --memory 1Gi
```

To force a rebuild+redeploy without waiting on a push (e.g. to verify a fix
immediately), run the same two steps the trigger runs:

```bash
gcloud builds submit --config cloudbuild-trackgeo.yaml .
gcloud run jobs update f1-track-geometry --region asia-south1 \
  --image gcr.io/f1-dashboard-493015/f1-track-geometry
```

**Do not assume a push alone is enough to redeploy — call `jobs update`
explicitly, every time.** An execution's logged container spec shows an image
pinned to a resolved digest (`...@sha256:...`), not a bare `:latest` tag, which
is why this file's deploy step exists. (`cloudbuild-sync.yaml` was
build-only until 2026-10-23 and has the same step now, pinned to a per-build
`$BUILD_ID` tag so the question below no longer matters for it.) What is NOT confirmed: whether that resolution happens
once, at `jobs update` time (in which case a push with no update genuinely
never takes effect), or fresh at each execution's start (in which case the
digest in the log is just what got resolved for that run, and a plain push
might have been enough on its own). Only ever tested with build, push and update run together — never in
isolation — so don't remove the update step to find out; it is correct and
sufficient under either theory, whereas skipping it is only safe under one.

`--max-retries 0` is deliberate. A retry would re-spend OpenTopoData quota on a
build that already failed for a reason a retry will not fix (a bad spec, a
missing GeoJSON id), and the shared quota counter makes that cost real rather
than local. `--task-timeout 30m` covers the worst case comfortably: the pipeline
is rate-limited to 1 call/sec, so ~23 calls for a centreline plus ~40 for a
terrain grid is a couple of minutes, not thirty.

### The execution interface

**The circuit key is passed as an argument override at execution time.** The
image's `ENTRYPOINT` is the build script, so `--args` appends flags to it:

```bash
gcloud run jobs execute f1-track-geometry --region asia-south1 \
  --args="--only=monaco,--terrain,--report"
```

Use the `--only=monaco` form, not `--only monaco`: gcloud splits `--args` on
commas, and the two-token form would arrive as two separate arguments in a list
that also uses commas as its separator.

The equivalent env-var override also works, for a caller that finds it easier:

```bash
gcloud run jobs execute f1-track-geometry --region asia-south1 \
  --update-env-vars TRACKGEO_CIRCUIT=monaco
```

An execution with **no** override runs the image's default `CMD`, which is
`--dry-run` — it prints the call plan and exits 0. That default is a fail-safe:
the script's own default is "build every curated spec", which is ~500
OpenTopoData calls, and a forgotten `--args` should not be able to spend over
half the daily limit.

### Progress reporting

While it runs, the job upserts one document per circuit into
`track_geometry_builds`:

```js
{
  circuit_id: "monaco",
  status: "queued" | "running" | "done" | "failed",
  phase: "Sampling elevation",              // shown to the user verbatim
  progress_pct: 30,
  message: "Sampling elevation data…",      // shown to the user verbatim
  started_at: ISODate, updated_at: ISODate,
  error: null
}
```

`phase` and `message` are rendered by the frontend loader as-is, so they are
written as sentences for a person, never as log lines. Percentages are weighted
by wall-clock cost rather than spread evenly across stages — elevation sampling
is ~23 rate-limited HTTP calls and dominates everything else, so it owns 15→55
and is ticked once per real API call. A fully cached rebuild jumps straight to
the top of that range, which is honest: there is genuinely no waiting to report.

The last phase before `done` is `Adding scenery` (94%), the OpenStreetMap bake
described under [Real-world scenery](#real-world-scenery-build_track_scenerypy).
It runs after the payload is published and cannot fail the build: if it errors
or runs out of its 8-minute allowance, the reason goes to the job log and the
row still ends `done`.

The document is keyed `_id: <circuit_id>` as well as carrying `circuit_id` as a
field, so there is exactly one row per circuit and either can be queried. The job
itself only ever writes `running` / `done` / `failed`; `queued` belongs to the
trigger endpoint, which creates the row when it accepts a request and before an
execution actually starts.

A reporting failure never fails a build. Losing a progress row is cosmetic;
aborting a build that has already spent scarce quota is not.

### Service account IAM

The job runs as the default compute service account
(`<project-number>-compute@developer.gserviceaccount.com`) unless
`--service-account` is passed. Whichever identity it uses needs:

| grant | why |
|---|---|
| `roles/storage.objectAdmin` on `gs://f1-scratch-assets` | write `tracks/<key>.json` and `tracks/scenery/<key>.json`. `objectCreator` alone is not enough — rebuilding a circuit **overwrites** an existing object, which needs delete as well as create |
| `roles/secretmanager.secretAccessor` on the `MONGODB_URI` secret | read the connection string at start-up |
| Mongo Atlas network access for the egress IP | Atlas is outside GCP IAM. Either allow `0.0.0.0/0` (as the existing services already do) or attach a VPC connector with a static NAT IP and allowlist that |

```bash
PROJECT_NUMBER=$(gcloud projects describe f1-dashboard-493015 --format='value(projectNumber)')
SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"

gcloud storage buckets add-iam-policy-binding gs://f1-scratch-assets \
  --member="serviceAccount:${SA}" --role="roles/storage.objectAdmin"

gcloud secrets add-iam-policy-binding MONGODB_URI \
  --member="serviceAccount:${SA}" --role="roles/secretmanager.secretAccessor"
```

Objects must also be publicly readable to be served through
`NEXT_PUBLIC_ASSET_BASE_URL`. The bucket already grants `allUsers`
`roles/storage.objectViewer` for the existing image assets, so a newly written
`tracks/` object inherits that and needs no per-object ACL.

**Public-readable is not sufficient — the bucket also needs CORS.** The images
around it are loaded via `<img>`, which is not subject to CORS, but the track
payload is read with `fetch()`, which is. A bucket with no CORS configuration
serves the JSON happily to `curl` and blocks it in every browser, so the symptom
is a viewer that reports "Track geometry unavailable" for circuits whose payload
is verifiably present and 200-ing. Nothing in the repo reveals this — it is
bucket state, not code — and it silently affected every GCS-backed circuit until
it was set:

```bash
cat > cors.json <<'JSON'
[{"origin": ["*"], "method": ["GET", "HEAD"],
  "responseHeader": ["Content-Type"], "maxAgeSeconds": 3600}]
JSON
gcloud storage buckets update gs://f1-scratch-assets --cors-file=cors.json
```

`origin: ["*"]` grants nothing that is not already public — these objects are
world-readable over plain HTTPS regardless — and it keeps working across custom
domains, preview URLs and local dev without another bucket edit. Verify with
`gcloud storage buckets describe gs://f1-scratch-assets --format="value(cors_config)"`;
an empty result means every circuit page is broken in the browser.

CP57's backend service account additionally needs `roles/run.invoker` on this
job to trigger it — that grant belongs with the backend and is documented there.

### Running one build by hand

```bash
# Free and offline against the existing cache — the four CP50 circuits are
# already fully cached, so rebuilding one of those costs zero API calls.
python scripts/build_track_geometry.py --only spa --terrain --report --no-write

# Straight to the bucket from a workstation, using your own gcloud credentials.
MONGODB_URI="mongodb+srv://..." \
  python scripts/build_track_geometry.py --only monaco --terrain \
  --out gs://f1-scratch-assets/tracks
```

## Pipeline

```
GeoJSON LineString
  -> dedupe, close ring, trim stray points          clean.py
  -> [DEM path]  linear resample @10 m -> OpenTopoData
                 fill nulls -> Hampel despike -> bidirectional slope limit
                 -> Savitzky-Golay low-pass -> closure safety net   elevation.py
  -> [geom path] centripetal Catmull-Rom @5 m -> SG plan smooth
                 -> exact uniform re-resample       clean.py
  -> TUMFTM Procrustes fit (rotation+scale+shift+reflection)   align.py
  -> orient: s=0 onto start/finish, winding into racing direction
  -> map DEM profile onto geometry by nearest-point projection
  -> curvature, gradient, segments, highlights, banking
  -> terrain grid (same dataset, blended to track)   terrain.py
  -> quantise to integer decimetres -> JSON          emit.py
```

## Things that are non-obvious, and cost time to rediscover

- **Interlagos is `br-1940`, not `br-1977`.** Interlagos opened 1940, is 4309 m,
  and sits at ~765 m ASL. `br-1977` is Jacarepaguá (Rio) — 5031 m at sea level,
  officially "Autódromo Internacional Nelson Piquet". A DEM returning 3–11 m for a
  track at 765 m is how this was caught.

- **TUMFTM's CSVs start at the start/finish line**, which is how `s=0` is set.
  Verified on all three aligned circuits: the derived point lands 1.5–2.5 m from
  our centreline, and every expected elevation feature then falls where the layout
  says. Hand-guessed coordinates were up to 185 m out, which put `s=0` nearly a
  kilometre from the real line and silently mislabelled every highlight.

- **Two fit gates, for two purposes.** Widths and the racing line need a tight fit
  (< 8 m RMSE) because they are per-metre data for the *current* layout. Locating
  one point needs far less (< 25 m). Zandvoort fits at 11.2 m — TUMFTM predates
  the 2020 renovation that reprofiled Turns 3 and 14 — so it is used for `s=0`
  only and its widths are refused.

- **There is no pit-lane geometry in the source, and no pit-lane defect.** All 40
  features are clean closed rings (0.0 m closure gap). Four carry 1–2 stray points
  after closure, which get trimmed.

- **`properties.altitude` is fine; distrust your circuit mapping instead.**
  Absolute elevation still comes from the DEM.

- **Closure is almost free.** The ring keeps one shared sample at `s=0`, so `s=0`
  and `s=L` are the same coordinate and the DEM returns the same value; and every
  filter uses circular padding. `enforce_closure` is a safety net, not a stage.
  This is also why the profile is *not* derived by integrating a gradient array —
  that design accumulates real drift.

- **Highlights are measured over windows of the feature's physical length**, not
  over whole monotone runs. Spa's climb from the Eau Rouge compression to Les
  Combes is one continuous 64.8 m ascent, so taking the full run reports Eau Rouge
  as "+64.8 m at 5.8%" — true of the climb, wrong about the corner.

- **`MAX_GRADIENT = 0.22` is not a fudge factor.** Spa's −22.5% descent is real
  terrain: the raw DEM falls smoothly 452.1 → 436.0 m over 80 m with zero Hampel
  flags. Lowering the cap to 0.18 *increases* the count of >15% samples from 27 to
  34, because clamping redistributes.

- **Plan-smoothing window 7, not 11.** Window 11 inflates Interlagos' minimum
  corner radius by 18% (22.1 → 25.9 m) — corner flattening.

- **Terrain must use the same DEM dataset as the track.** Different vertical datums
  (EVRS / EGM96 / NAVD88) offset the ribbon from the ground across the whole scene.

## Heights measured by the cars

Satellite datasets are surface models: grandstands, towers and woods count as
ground, and no filter along the lap can tell them from a hill. F1's position feed
carries height too, and ten cars agree on it to within centimetres. So the last
step of every build (`trackgeo/car_heights.py`) replaces the road's height with
the measured one from `trackgeo/car_heights.json`, takes the clutter off the
terrain and moves it to meet the road. Sea level still comes from the survey.
Singapore went from 40 m of hills to 5, Albert Park from 16 m to 2.4 m.

```bash
python scripts/build_car_heights.py                                 # after baking ghost laps at a new circuit
python scripts/build_car_heights.py --apply frontend/public/tracks  # correct existing payloads in place
```

A circuit with no measured lap keeps its satellite heights. Payloads carrying
`elevation.measured` also make the photo view fit its ground to the road
(`frontend/src/lib/settle-dem.ts`).

## Current results

| circuit | dataset | measured Δ | published | ratio | quality |
|---|---|---|---|---|---|
| Spa | cars | 102.3 m | 102.2 m | 1.00 | high |
| Interlagos | cars | 42.9 m | 43 m | 1.00 | high |
| Austin | cars | 30.1 m | 41 m | 0.73 | high data, see below |
| Zandvoort | cars | 8.8 m | unverified | — | high |

`confidence` grades **data quality** — noise, outliers, closure drift, null
coverage, inter-dataset spread. Agreement with a published figure is reported
separately as `published_ratio` and deliberately does not dominate it.

Austin is the case that forced that split: `ned10m` is 10 m bare-earth lidar and
reports 30.9 m, while the 30 m DSM products report 36–37 m because they include
the Turn 1 grandstands and tower. The bare-earth number is the racing surface, so
it is kept — clean data that disagrees with a published scalar is still clean
data, and the UI should show both.

## Real-world scenery (`build_track_scenery.py`)

The viewer's **Real world** mode shows the circuit as it stands: satellite
imagery draped over a DEM, with OpenStreetMap buildings and woodland stood on
top. The technique is [MapNG](https://github.com/nikkiluzader/mapng)'s (MIT);
none of its code is used. Three data sources, and only one of them is baked:

| what | source | when |
|---|---|---|
| Imagery | Esri World Imagery tiles | fetched by the browser |
| Elevation | Terrarium tiles (`elevation-tiles-prod` on AWS) | fetched by the browser |
| Buildings, woods, trees | OpenStreetMap, © contributors, ODbL | **baked by this script** |

```bash
python scripts/build_track_scenery.py --all          # every circuit with a track payload
python scripts/build_track_scenery.py --only spa
python scripts/build_track_scenery.py --only baku --out gs://f1-scratch-assets/tracks/scenery
```

Output is `<out>/<key>.json`, in the track payload's own ENU frame. `--out` is a
directory or a `gs://bucket/prefix` and defaults to
`frontend/public/tracks/scenery`. A circuit needs its track payload first — the
scenery rectangle is the lap's bounding box plus a margin (at least 320 m),
which is what guarantees the whole circuit is always inside it. Raw OSM
responses are cached under `.cache/trackgeo/osm/` (`$TRACKGEO_CACHE_DIR/osm`),
so re-running costs no requests. The rules that decide what appears live in
`trackgeo/scenery.py` and are unit-tested in `tests/test_trackgeo_scenery.py`.

**The track-geometry build bakes scenery itself.** After
`build_track_geometry.py` writes `<out>/<key>.json` it calls this script's
`bake()` with the payload it just built and writes `<out>/scenery/<key>.json`:
`frontend/public/tracks/scenery/` locally,
`gs://f1-scratch-assets/tracks/scenery/` in the Cloud Run Job. So a circuit
generated on demand gets buildings and woodland with no extra step. Pass
`--no-scenery` to skip it. This script is still the way to re-bake one circuit
without rebuilding its geometry, for example after changing a rule in
`trackgeo/scenery.py` or pinning an `IMAGERY_RELEASE`.

Things that are non-obvious:

- **OSM is baked because Overpass cannot be relied on at view time.** Every
  public instance was timing out or returning 502 while this was written. The
  script uses the main OSM API's `map?bbox=` call instead, quartering the box
  when it holds more than the API's 50,000-node limit (Monaco, Albert Park).
- **Most building heights are guesses.** OSM rarely records height, so a
  building gets its `height` tag, else `building:levels`, else a per-kind
  default. Each payload counts which in `height_provenance` — at Silverstone
  220 of 227 are guesses, at Interlagos 109 of 2852.
- **The current imagery is not always the best imagery.** Esri's live mosaic
  over Silverstone has cloud on it from the 2026-04-30 release onwards. Such a
  circuit is pinned to an older "Wayback" release in `IMAGERY_RELEASE`, chosen
  by eye; the other 13 baked circuits were checked on 2026-11-14 and are clear.
  Pick the newest clear release — older ones predate layout changes.
- **A circuit with no baked scenery still works**: photo and terrain, no
  buildings. The frontend looks in `public/tracks/scenery/` first and then in
  `$NEXT_PUBLIC_ASSET_BASE_URL/tracks/scenery/`, which is where the job writes.
- **Scenery can never fail a track build.** In the geometry build the payload is
  published first, then scenery is attempted inside `bake_scenery()`, which
  catches everything: the OSM API being down, a 400 that will not split, an
  unwritable destination. The error goes to stderr (the job log) and the build
  finishes `done`. Rebuild the circuit, or run this script with `--only`, to
  bake it later.
- **The job gives scenery 8 minutes** (`SCENERY_TIME_BUDGET_S`). OSM requests
  retry three times at up to 180 s each, and a city circuit quarters into many
  boxes; without a limit a slow API could run the job into its 30-minute task
  timeout, which kills it before it can mark an already-published track as done.
  The offline CLI has no limit. What the limit cannot cover is memory: the OSM
  XML is parsed in-process, and an out-of-memory kill is not an exception. If a
  dense circuit ever dies in this phase, raise the job's `--memory`.
- **The tile hosts are in the CSP.** `connect-src` in `frontend/next.config.ts`
  lists both Esri tile services and the elevation bucket; a new tile source
  that is not added there fails silently as a blocked request.

## Ghost laps (`build_ghost_laps.py`)

Bakes a season's qualifying laps for `/ghost`. Run it on a laptop after a
qualifying session, then commit what it writes:

```bash
./venv/Scripts/python.exe scripts/build_ghost_laps.py --year 2026 --only 24 --report
cd frontend && npx vitest run src/lib/ghost     # drives a car round every circuit
```

It writes `frontend/public/ghost/<year>/<round>.json` (about 130 KB a round) and
the index `frontend/src/lib/ghost/manifest.json`. Sources are our own backend's
qualifying classification and OpenF1's `/laps`, `/location` and `/car_data`. Laps
and telemetry are cached in `.cache/ghostlap`, so a re-run is quick;
`GHOSTLAP_OFFLINE=1` refuses to touch the network at all.

| step | module |
|---|---|
| fetch and cache, match each driver's classified time to a lap | `ghostlap/fetch.py` |
| fit OpenF1's undocumented frame to our circuit, project cars onto it | `ghostlap/align.py` |
| build or correct the road so that every car is on it | `ghostlap/road.py` |
| fill the places where the feed froze | `ghostlap/repair.py` |
| speed plus GPS to smooth motion, pinned to official sector times | `ghostlap/motion.py` |
| where the sun stood, the weather and the tyres, for lighting the page | `ghostlap/conditions.py` |

Things worth knowing before changing it:

- **Read the report.** `on road` should be 100%, and the sector lines within a few
  metres: they are found separately from each driver's official sector times, so
  agreement means the timing is right. A round that fails a check is rejected, not
  shipped.
- **The feed freezes.** The car data can repeat one reading for seconds. Those
  stretches are filled from another car at the same place and listed in the lap's
  `filled`. If nobody can stand in, the lap is dropped.
- **Our map is sometimes wrong**, by up to a road's width, and at Las Vegas by a
  whole corner. The cars settle it: small errors shift the road, big ones are
  redrawn from GPS (`redrawn` in the report).
- **Suzuka crosses over itself**, so the nearest road to a car on the bridge can
  be the one below. `project(expect=…)` uses distance driven to choose.
- **The light is real, the clouds are not.** The page lights a round from
  `conditions`: the sun's position when the pole lap began, and whether the road
  was wet. Nobody records cloud cover, so the page never claims any.
  `--conditions` rewrites only that part of rounds that are already baked.
- The home page clip is a recording of the real thing:
  `node frontend/scripts/record-ghost-lap.mjs`.

### What stands beside the road (`build_ghost_surroundings.py`)

Lays OpenStreetMap over the road the laps are driven on, so that Luffield has
Luffield's gravel and Monaco has its harbour. **Run it after every bake of the
laps**: it also writes into the payload how far the barrier is from the road,
which is what you hit when you drive.

```bash
./venv/Scripts/python.exe scripts/build_ghost_surroundings.py --only spa --look <folder> --dry   # a map to look at first
./venv/Scripts/python.exe scripts/build_ghost_surroundings.py --only spa
cd frontend && npx vitest run src/lib/ghost     # drives into those barriers
```

Where the map is wrong about a place everybody knows, correct it in
`ghostlap/places.py`: heights, colours and domes of single buildings, stands and
pits put up for the weekend, and barriers that stand closer than the map can
know. A building nobody has measured is as tall as its neighbours.

It needs `pip install -r scripts/requirements-ghost.txt`, takes a minute or so a
circuit and writes `frontend/public/ghost/world/`: a
JSON of things, and two small pictures saying what the ground is made of. Look at
the map it draws (`--look`): red barriers were mapped, yellow ones are a guess,
and stands are orange with a white line along the front.

- **The map is moved to fit the road**, up to seven metres, wherever the cars say
  the road is not where it was drawn. What is beside it was traced from the same
  photograph and is out by the same amount.
- **A barrier is believed up to 34 m away.** Further than that it is drawn at 34.
- **Buildings are cut back, not left out**, where they reach onto the track.
- **Heights come from satellites, which measure roofs.** In a flat city give the
  circuit an entry in `CLUTTER`, or its towers become hills.
- A circuit new to the page wants a line in `moods.ts` too: what grows there,
  the colour of its grass and gravel, and what it paints its kerbs.

### The engines (`build_ghost_engines.py`)

Cuts recordings of real Formula 1 cars into single turns of the crank, which the
page plays at whatever revs each car is doing. Only needed to change a recording
or which part of one is used. It wants `ffmpeg`, takes half a minute, and prints
how well each piece was followed: "each like the next" under about 0.3 means the
note was lost, and a poor "fits" means that piece will not blend with the others.

```bash
python scripts/build_ghost_engines.py --only v10 --out <folder>     # look first
python scripts/build_ghost_engines.py
cd frontend && npx vitest run src/lib/ghost/engines.test.ts src/lib/ghost/sound.test.ts
```

All but one of the recordings are CC BY-SA, so the credit in `RECORDINGS`
(`frontend/src/lib/ghost/engines.ts`, shown on `/ghost`) and
`frontend/public/ghost/engines/LICENCE.txt` have to be kept true. Browsers keep the
files for a long time: change `?v=` in `frontend/src/components/ghost/audio.ts`.

### Surfaces and trees (`build_ghost_art.py`)

Packs scanned materials and trees into `frontend/public/ghost/art/`. Only needed
to change what something is made of. The script's own notes say which files it
wants from Poly Haven and ambientCG (all CC0). Trees are photographed first, from
their 3D models, by `node scripts/ghostart/shoot.mjs <models> <out>`.

### When the wings open (`build_ghost_wings.py`)

2026 has no DRS, and no feed says when a wing moves. The FIA's circuit map for
each event (page 2 of the "Circuit Map" PDF on that event's page at fia.com)
draws the Straight Mode zones on the road. Save each one as `<round>.pdf`, two
digits, in a folder of its own, then:

```bash
pip install pymupdf numpy
python scripts/build_ghost_wings.py --maps <folder> --only 24            # look first
python scripts/build_ghost_wings.py --maps <folder> --only 24 --write
cd frontend && npx vitest run src/lib/ghost/wings.test.ts
```

It should report a fit of a metre or two, and as many zones as the table at the
bottom of the map. The test then checks them against the drivers: everybody
should be flat out where a zone starts. If race control declared low grip before
the laps were set, add the round to `SLIPPERY`. A re-bake of the laps keeps the
zones as long as the road has not changed length.

### The cars' paint (`build_ghost_liveries.py`)

One flat sheet per team, redrawn from the side views the teams page uses. Save
`cars/<Team>-left.webp` for each team from the site's image bucket into a folder
of its own, then:

```bash
pip install pillow numpy scipy
python scripts/build_ghost_liveries.py --pictures <folder> --only McLaren
cd frontend && npx vitest run src/lib/ghost/kits.test.ts
```

`ghostlivery/teams.py` is the paint shop: a function per team, in pixels of its
side view. Big areas of colour are drawn as shapes, so they stay sharp up close.
Badges are lifted off the picture (`logo`), traced where they touch something
dark (`art`), or set in type where the picture hides them (`write`). The noses,
wings and helmets were matched by eye to photographs from the 2026 races. A mid-season
driver only needs a `driver(...)` line; without one the car has no number. A sheet
holds three drivers. The lettering uses fonts that come with Windows (`ariblk.ttf`,
`arialbd.ttf`), so run it there or put them where Pillow looks.

Team and sponsor names and logos are their owners' trademarks. Take this folder
and `liveries.json` entries away and those cars fall back to this site's design.

## Golden-set curation (CP69)

`curate_goldens.py` mines LangSmith thumbs-down feedback (CP69's `POST
/api/feedback`, wired in `backend/agent/main.py`) into human-reviewable
golden-set candidates. It runs in this same root `scripts/` venv as
`build_track_geometry.py` (see its own module docstring for why), not the
backend agent's venv:

```bash
pip install -r scripts/requirements.txt
python scripts/curate_goldens.py --dry-run
python scripts/curate_goldens.py --since 14 --limit 50
```

| flag | what it does |
|---|---|
| `--since N` | lookback window in days (default 7) |
| `--limit N` | max thumbs-down runs to fetch (default 20) |
| `--dry-run` | print the query plan and stop, no LangSmith call |
| `--out FILE` | write proposed candidates to a file instead of stdout |

Environment: `LANGSMITH_API_KEY` (and whatever else `langsmith.Client()`
reads) must be set for anything beyond `--dry-run`.

**It never writes to `agent/golden_set.py`.** It only prints a proposed
`GoldenCase(...)` or `KnownHardCase(...)` Python literal per thumbs-down run,
for a human to read and paste in themselves — see `agent/golden_set.py`'s own
docstring on why hand-curated review matters here, and `curate_goldens.py`'s
module docstring for the exact heuristic used to choose which dataclass to
propose.

Tests: `python -m unittest discover scripts/tests` (covers only the pure
`format_candidate` formatter — the LangSmith query path is I/O, verified by
running the script for real).

## Adding a circuit

1. `--list-remote` to find its GeoJSON id. **Check the length and name**, do not
   assume from the country code.
2. Add a `CircuitSpec` to `trackgeo/curated.py`: ids, `want_ccw` (the shoelace
   sign of the racing direction), `dem_dataset`, published figures, highlights
   with `expect_dz_m` and `expect_len_m`.
3. `--only <key> --report --no-write` and read the table. Highlights outside
   expectation almost always mean a wrong `want_ccw` (sign flipped) or a wrong
   `s=0` (right magnitude, wrong place).
4. Street circuits will fail. A 25 m DEM pixel over Monaco, Singapore or Vegas
   samples buildings, tunnels and overpasses, not tarmac — and Monaco's tunnel is
   topologically unrepresentable in a single-valued heightfield at all. Those need
   a curated profile and must render with an explicit low-confidence badge, never
   silently.
