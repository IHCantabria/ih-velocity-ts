
# IH-Velocity-TS

A **TypeScript fork** of [leaflet-velocity-ts](https://github.com/0nza1101/leaflet-velocity-ts) that draws animated velocity fields on **Leaflet** and **MapLibre** maps. It shows wind and ocean currents as particle trails, and waves in two styles: dashes or crests.

On MapLibre the layer can simulate and draw everything on the **GPU (WebGL2)**, inside the map. When the device cannot, it falls back by itself to the classic **Canvas 2D** engine, with the same options and the same look.

![Screenshot](/screenshots/velocity.gif?raw=true)

---

## Contents

- [What's new in this fork](#-whats-new-in-this-fork)
- [Install and entry points](#-install-and-entry-points)
- [Quick start](#-quick-start)
- [Data](#-data)
- [Styles: trails, wave dashes, crests](#-styles-trails-wave-dashes-crests)
- [Engines: what runs where](#-engines-what-runs-where)
- [Options](#-options)
- [Public methods](#-public-methods)
- [MapLibre: WebGL and Canvas renderers](#-maplibre-webgl-and-canvas-renderers)
- [Recipes](#-recipes)
- [How the WebGL renderer works](#-how-the-webgl-renderer-works)
- [Development and testing](#-development-and-testing)
- [License and credits](#-license-and-credits)

---

## 🔄 What's new in this fork

- **MapLibre support** with its own entry point (`ih-velocity-ts/maplibre`), alongside Leaflet.
- **Wave mode** (`waveMode`): two styles, parallel **dashes** (the original one) and shaped
  **crests**, sized by wave height.
- **GPU renderer for MapLibre** (WebGL2) for every style: trails, wave dashes and crests. It
  keeps animating while the map moves, stays under the labels, works on the globe and
  keeps its precision at any zoom. It falls back to Canvas automatically.
- **Time blending** on MapLibre: give two time steps and animate between them
  (`setData(current, next, blend)` and `setBlend`).
- **Even density at every zoom**: trails cover about the same share of the screen zoomed in
  or out, on both engines. On WebGL, zooming out leaves no denser square where the old
  view was.
- **Shared rules**: both engines read the same options and follow the same rules
  (`src/core/trails.ts`, `src/core/crests.ts`), so switching engine does not change the
  look.

![Screenshot](/screenshots/waves-velocity.gif?raw=true)

---

## 📦 Install and entry points

```bash
npm install ih-velocity-ts
```

| Entry point | For | Exports |
| --- | --- | --- |
| `ih-velocity-ts/maplibre` | MapLibre GL JS | `MapLibreVelocityLayer` (also the default export), `checkWebGLSupport` |
| `ih-velocity-ts/leaflet` | Leaflet 1.9 | registers `L.velocityLayer` |

The WebGL renderer works with MapLibre 4 and later; the globe needs MapLibre 5 or later.
On older versions, or with `renderer: "canvas"`, the layer uses Canvas.

---

## ✨ Quick start

### MapLibre

```js
import { MapLibreVelocityLayer } from "ih-velocity-ts/maplibre";

const layer = new MapLibreVelocityLayer({
  data,                       // grib2json records (see Data)
  maxVelocity: 15,
  // renderer: "auto" (default): WebGL when the device can, Canvas otherwise
  onRendererChange: ({ renderer, reason }) => console.info(renderer, reason),
});
map.addLayer(layer, firstSymbolLayerId); // under the labels (WebGL)
```

### Leaflet

```js
import "ih-velocity-ts/leaflet";

const layer = L.velocityLayer({
  data,
  maxVelocity: 15,
}).addTo(map);
```

Leaflet always draws with Canvas.

---

## 🗂️ Data

`data` is an array of [grib2json](https://github.com/cambecc/grib2json) records on a
regular longitude/latitude grid (see `demo/*.js`):

- **u** and **v**: the records with `parameterNumber` 2 and 3 (categories 1 or 2), in
  m/s or any unit you like. `minVelocity`/`maxVelocity` and the speed options are read
  in that unit.
- **wave height** (optional): any other record of the same grid, in metres. Waves use it
  for the number of dashes, the size of crests and the colour.

Cells with `null` (or non-finite values) have no data: nothing is drawn there. On WebGL,
and for crests on Canvas, particles are only born over cells with data. A grid covering
360° of longitude wraps at the antimeridian.

For waves, a common approach is to build u/v from the wave direction with a constant
length. The vector then gives the direction only: crests take their speed from
`crestSpeed`, and dashes from that length times `velocityScale`.

---

## 🎨 Styles: trails, wave dashes, crests

| Style | Options | What you see |
| --- | --- | --- |
| **Trails** (wind, currents) | `waveMode: false` (default) | Particles flowing with the field, each leaving a fading trail, coloured by speed. |
| **Wave dashes** | `waveMode: true` (`waveStyle: "dashes"` is the default) | Each wave is a row of short parallel trails, bowed forward in the middle. The taller the wave, the more trails it has (4 to 14). |
| **Crests** | `waveMode: true, waveStyle: "crests"` | One shaped crest per wave, with no trail. It bows back at the ends; bigger crests add the back of the wave, a fainter next crest and whitecaps. Crests fade in and out over their life. Their size and speed follow the wave height. |

The three styles look the same on the Canvas and on the WebGL renderer. The WebGL
renderer adds the behaviour described in [Differences](#differences-webgl-vs-canvas).

### Density by zoom

- **Trails**: `particleMultiplier` is the density with the whole data in view. Zoomed in,
  each trail gets longer on screen: the speed grows with the view area to the power 0.35,
  the screen scale to 0.5. So both engines draw fewer trails, scaled by
  `(view area / data area)^0.15`, and the trails cover about the same share of the screen
  at every zoom.
- **Wave dashes**: their speed keeps its pace on screen (view area to the power 0.5), so
  their density stays at `particleMultiplier` at every zoom.
- **Crests**: one crest per `(crest size × crestSpacing)²` of sea at every zoom. With
  `crestSize` as a function of the zoom, crests can grow as you zoom in.

---

## 🧭 Engines: what runs where

| | Leaflet | MapLibre, Canvas renderer | MapLibre, WebGL renderer |
| --- | --- | --- | --- |
| Trails, wave dashes, crests | ✅ | ✅ | ✅ |
| Drawn on | CPU, canvas over the map | CPU, canvas over the map | GPU, inside the map |
| While the map pans or zooms | stops, then clears and restarts 150 ms after | stops, then clears and restarts 100 ms after | keeps animating; particles stay on their spot of the map |
| Layer order | its pane (`paneName`) | always on top of the map | honours `beforeId` (e.g. under the labels) |
| Globe projection | — | as far as `map.project` goes | ✅ |
| Time blending (`next`, `setBlend`) | — | ✅ | ✅ (on the GPU) |
| Pause (`setPlaying`) | — | ✅ | ✅ |
| `crestSize` as a function of zoom | — (number) | ✅ | ✅ |
| Zooming out | restarts | restarts | rebalances at once: no denser square |
| Needs | Canvas 2D | Canvas 2D | WebGL2 + `EXT_color_buffer_float` |

---

## ⚙️ Options

Every option is optional except `data`. The **Engines** column says where it applies:
**L** Leaflet, **MC** MapLibre Canvas, **MW** MapLibre WebGL.

### Common

| Option | Type | Default | Engines | Description |
| --- | --- | --- | --- | --- |
| `data` | `object[]` | — | all | grib2json records (see Data). |
| `minVelocity` | `number` | `0` | all | Value of the first colour of `colorScale`. |
| `maxVelocity` | `number` | `10` | all | Value of the last colour. Left at 0–10, the range comes from the data. |
| `colorScale` | `string[]` | 15 colours, blue → red | all | Colours, split into equal classes between `minVelocity` and `maxVelocity`. Trails and dashes are coloured by wave height when the data has one, else by speed. |
| `opacity` | `number` | `0.97` | all | Opacity of the layer. For wave dashes, also how fast trails fade (see `fadeOpacity`). |
| `waveMode` | `boolean` | `false` | all | Draw waves instead of trails. |
| `waveStyle` | `"dashes"` \| `"crests"` | `"dashes"` | all | Wave style (see Styles). |
| `displayValues` | `boolean` | `true` | all | Control that shows the value under the mouse. |
| `displayOptions` | `object` | see below | all | Texts and units of that control. |

### Trails and wave dashes

The time options count **Canvas frames** at `frameRate` per second. The WebGL renderer runs
at the display rate and turns frames into seconds with `frameRate`, so both engines show
the same speed, life and trail length.

| Option | Type | Default: trails / dashes | Engines | Description |
| --- | --- | --- | --- | --- |
| `velocityScale` | `number` | `0.01` / `0.0045` | all | Speed: degrees per frame per unit of the data, times the view area in deg² to 0.35 (trails) or 0.5 (dashes). |
| `particleAge` | `number` | `64` / `200` | all | Frames a particle lives. |
| `particleMultiplier` | `number` | `1/300` / `1/7000` | all | Particles per px² (for trails, with the whole data in view; see Density by zoom). |
| `particleLineWidth` | `number` | `1` | all | Line width in px. |
| `frameRate` | `number` | `15` | all | Canvas frames per second: the time unit of the options above. |
| `fadeOpacity` | `number` | `0.97` / `0.95` | all | Share of opacity a trail keeps per frame. Trails keep `fadeOpacity × 0.95` and dashes `fadeOpacity × opacity`, because the Canvas fades with its stroke alpha still set. The WebGL renderer reproduces it, with trails cut at 5 s at most. |
| `wavesParticlesSeparation` | `number` | `3.5` | all | Dashes: px between the parallel trails of a wave. |

### Crests

Only with `waveMode: true, waveStyle: "crests"`. The trail options above do not apply,
except `frameRate`, which sets the Canvas animation rate (default 60 for crests).

| Option | Type | Default | Engines | Description |
| --- | --- | --- | --- | --- |
| `crestSize` | `number` \| `(zoom) => number` | `18` | all (function: MC, MW) | Width in px of a mid-height crest. A function of the zoom only on MapLibre; Leaflet takes a number. |
| `crestSpacing` | `number` | `1.9` | all | Distance between crests in crest widths: smaller means denser. |
| `crestSpeed` | `number` | `1.5` | all | Crest widths travelled per second; bigger crests go faster. |
| `crestLife` | `number` | `7` | all | Mean life in seconds; each crest lives 0.5–1.5 times this. |
| `crestHeightRange` | `number[]` | `[0, 3]` | all | Wave heights (m) mapped from the smallest to the biggest crest. Without height data, sizes vary at random. |
| `crestColorMode` | `"scale"` \| `"direction"` | `"scale"` | all | `"scale"`: `colorScale` by height, else speed. `"direction"`: a pastel hue per direction of travel. |
| `crestFoam` | `boolean` | `true` | all | Whitecaps on big crests and a lighter crest edge. Meant for light crests on dark maps; turn it off for dark crests. |
| `crestThickness` | `number` | `0.085` | all | Thickness of the crest line at its middle, as a share of the crest width (never under 1.3 px). It thins towards the ends; the next crest is 0.7 times this. |

### Value control (`displayOptions`)

| Option | Default | Description |
| --- | --- | --- |
| `velocityType` | `"Velocity"` | Title of the control. |
| `position` | `"bottomleft"` | `"topleft"`, `"topright"`, `"bottomleft"` or `"bottomright"`. |
| `emptyString` | `"No velocity data"` | Text where there is no data. |
| `angleConvention` | `"bearingCCW"` | How the direction is shown: `"bearingCW"`, `"bearingCCW"`, `"meteoCW"` or `"meteoCCW"`. |
| `showCardinal` | `false` | Add the cardinal point (N, NE…). |
| `speedUnit` | `"m/s"` | `"m/s"`, `"k/h"`, `"kt"` or `"mph"`. |
| `directionString`, `speedString` | `"Direction"`, `"Speed"` | Labels. |
| `heightString`, `heightUnit` | `"Height"`, `"ft"` | Wave height label and unit (`"ft"` or `"m"`), shown in wave mode when the data has heights. |

### Leaflet only

| Option | Default | Description |
| --- | --- | --- |
| `paneName` | `"overlayPane"` | Leaflet pane of the canvas (created if missing). |
| `onAdd`, `onRemove` | — | Called when the layer is added to or removed from the map. |

### MapLibre only

| Option | Default | Description |
| --- | --- | --- |
| `id` | random | Layer id. |
| `renderer` | `"auto"` | `"auto"`: WebGL when the device can, Canvas otherwise. `"webgl"`: the same, but says that WebGL was asked for. `"canvas"`: always Canvas. |
| `onRendererChange` | — | `({ renderer, reason }) => …`, called whenever the renderer in use changes, fallbacks included. |
| `interactive` | `false` | Canvas renderer: whether its canvas takes mouse events. |

---

## 📦 Public methods

| Method | Leaflet | MapLibre | Description |
| --- | --- | --- | --- |
| `setData(data)` | ✅ | ✅ | New data. |
| `setData(data, next, blend)` | — | ✅ | `next` (same grid) is blended in by `blend`, 0..1. On WebGL the blend runs on the GPU. |
| `setBlend(blend)` | — | ✅ | Blend between the data and `next`. Animate it 0 → 1 for smooth time steps. |
| `setOptions(options)` | ✅ | ✅ | Change options. On MapLibre, changing `renderer`, `waveMode` or `waveStyle` rebuilds the renderer; the rest applies at once. |
| `setPlaying(on)` | — | ✅ | Pause (`false`) or resume. Paused, particles keep their place. |
| `interpolate(lng, lat)` | ✅ | ✅ | Data at a point (`u`, `v`, speed, wave height), or null. |
| `getParticleCount()` | — | ✅ | Particles or crests in use now. `getCrestCount()` is the same. |
| `rendererInfo` | — | ✅ | Getter: `{ renderer: "webgl" \| "canvas", reason }`, or null before the layer is on a map. |
| `checkWebGLSupport()` | — | ✅ | Also a static method of `MapLibreVelocityLayer`: `{ supported, reason }` for this browser, without a map. |

---

## 🖥️ MapLibre: WebGL and Canvas renderers

`MapLibreVelocityLayer` has two renderers behind the same options and methods. With the
default `renderer: "auto"` the layer uses WebGL when it can and tells you which one it
picked:

```js
const layer = new MapLibreVelocityLayer({
  data,
  onRendererChange: ({ renderer, reason }) => {
    // renderer: "webgl" | "canvas"; reason: why not WebGL, or null
  },
});
map.addLayer(layer, firstSymbolLayerId);
layer.rendererInfo; // the same, once the layer is on the map
```

### Fallback: when the GPU cannot be used

With `renderer: "auto"` or `"webgl"` the layer draws with Canvas, and says why in
`reason`, when:

- the browser has no WebGL2, or WebGL is disabled or blocked;
- it cannot render to float textures (`EXT_color_buffer_float`), or its textures are too
  small;
- a shader or framebuffer fails on this device, at start or later while drawing (the
  switch then happens mid-way, without breaking the map);
- the data grid is larger than the device's textures.

Nothing else changes: the same options, data and methods keep working, and the Canvas
shows the same style. `renderer: "canvas"` always uses Canvas, with `reason` null.

To check a browser without a map (a support page, device testing):

```js
import { checkWebGLSupport } from "ih-velocity-ts/maplibre";
const { supported, reason } = checkWebGLSupport();
```

### Differences: WebGL vs Canvas

The look is the same by design: speed, life, density, trail fade and colour classes
follow the same rules, checked side by side. What the WebGL renderer adds:

- **Moving the map**: animation goes on while you pan, zoom, rotate or tilt, and
  particles stay on their spot of the map. The Canvas clears and restarts after the move.
- **Zooming out**: the particles of the previous view that the wider view does not need
  leave at once, and as many are born in the area just revealed, so the density is even
  straight away. Trails go with their trail; crests fade out in a quarter of a second and
  the new ones fade in as fast.
- **Layer order and globe**: the layer is drawn inside the map, under the layer you give
  as `beforeId`, and on the globe.
- **Only over data**: particles are only born over cells with data, so none are wasted on
  land.
- **Clean fades**: the Canvas leaves a faint haze of old strokes, because its 8-bit fade
  never quite clears them. The WebGL renderer fades trails to nothing, and cuts them at
  5 s at most.
- **Zoom 16 and beyond**: positions keep their precision at any zoom, with no jitter.
- **Lighter on the CPU**: JavaScript only works out the view and how many particles fit.

### WebGL context loss

Mobile browsers and background tabs can lose the WebGL context. MapLibre rebuilds its
style afterwards but cannot restore custom layers. This layer adds itself back, under the
same layer as before and with its data (`src/maplibre/LayerRestorer.ts`).

---

## 🧪 Recipes

The values below are starting points: tune them to your data and map.

**Wind** (u/v in m/s):

```js
new MapLibreVelocityLayer({
  data,
  velocityScale: 0.00044,
  particleAge: 90,
  particleMultiplier: 1 / 700,
  particleLineWidth: 1.5,
  fadeOpacity: 0.99,
  frameRate: 30,
  minVelocity: 0,
  maxVelocity: 20,
  colorScale: ["#ffffff", "#ffff00", "#ffa500", "#ff0000", "#8b0000", "#8a2be2"],
});
```

**Ocean currents**: the same, with `velocityScale: 0.011`, `particleMultiplier: 1 / 400`
and `maxVelocity: 0.35`.

**Wave dashes** (u/v from the direction, with a constant length of 0.09):

```js
new MapLibreVelocityLayer({
  data,
  waveMode: true,             // waveStyle "dashes" is the default
  velocityScale: 0.004,
  particleAge: 64,
  particleMultiplier: 0.0004,
  wavesParticlesSeparation: 3,
  frameRate: 60,
  colorScale: ["black"],
  opacity: 1,
});
```

**Crests**:

```js
new MapLibreVelocityLayer({
  data,
  waveMode: true,
  waveStyle: "crests",
  crestSize: (zoom) => 8 + 3 * zoom, // px of a mid-height crest (or a number)
  crestSpacing: 1.9,
  crestSpeed: 1.5,
  crestLife: 7,
  crestHeightRange: [0, 3],
  crestThickness: 0.085,
  crestFoam: true,            // off for dark crests on light maps
  colorScale: ["#cdf7ff"],
});
```

**Time steps** (MapLibre): `layer.setData(hourA, hourB, 0)`, then animate
`layer.setBlend(t)` from 0 to 1, and go on with `setData(hourB, hourC, 0)`.

---

## 🔬 How the WebGL renderer works

No extra dependency: plain WebGL2 from the browser, through a MapLibre custom layer, with
the shaders written in GLSL as strings in TypeScript. The particles live on the GPU
("GPGPU"): their state is stored in float textures, and fragment shaders update them each
frame. In `src/webgl/` (see the comments in each file):

- `WebGLCrestsRenderer.ts`: the crest simulation. Each crest (position, age, seed) is a
  texel of a 256² float texture, updated with ping-pong framebuffers. Positions are in
  view units and re-expressed in each new view, so crests stay on their spot of the sea
  and keep their precision at any zoom. The count follows the visible sea area, and a
  10 × 10 density grid counted on the GPU evens it out where the flow converges. On
  zooming out, the crests the wider view does not need fade out quickly and as many fade
  in where the view grew (`GLSL_REBALANCE`, `viewRebalance`). One instanced quad per
  crest.
- `WebGLTrailsRenderer.ts`: the same simulation for trails and wave dashes (128² state
  texture). A trail is not a fading screen image, as on the Canvas, but the last 32
  positions of each particle in a texture array (a ring buffer, one layer per write). Each
  layer remembers its view, so trails follow the map as it moves or turns into a globe.
  Consecutive points join only within one life: each life has its own number (integer
  part of the seed channel), so a reborn particle is never joined to its old position.
  One instanced, mitred and antialiased quad per trail segment, and per parallel copy for
  wave dashes. On zooming out, the dropped particles take their trail with them: the
  update pass writes, as a second output, how long ago each one was dropped, and older
  points are not drawn.
- `shaders.ts`, `trailShaders.ts`: the GLSL. Drawing is relative to the view centre
  (RTC): the centre is projected on the CPU in double precision and each point adds a
  small offset, so nothing snaps at zoom 16+. Far zoomed out it switches to the exact
  Mercator formula, and on the globe it uses MapLibre's `projectTile`. Random numbers come
  from an integer hash (PCG) with 24 random bits.
- `camera.ts`, `FieldTextures.ts`, `DensityGrid.ts`: what both renderers share: camera
  uniforms, the data textures with time blending, the density grid.
- `projection.ts`, `field.ts`: geometry and data packing, pure functions with tests.
- `capabilities.ts`: what the device needs.

The rules both engines share are in `src/core/trails.ts` and `src/core/crests.ts`; the
Canvas engine is `src/core/Windy.ts`.

---

## 🛠️ Development and testing

```bash
npm install
npm run watch   # development build
npm run build   # production build into dist/
npm test        # unit tests (Node 22+): geometry, precision, data, trails, crests, renderer choice, context loss
```

The unit tests cover everything but the shaders, which need a browser. On each target
device (desktop Chrome, Edge, Firefox and Safari, iOS Safari, a modest Android), open a
page with the layer and check `rendererInfo`: WebGL where expected, and a clear `reason`
where it falls back. Also check that trails and crests stay smooth at zoom 16–19, follow
the map while panning, leave no denser area after zooming out, and come back after
switching tabs for a while.

---

## 📚 License and credits

This project is a fork of [leaflet-velocity-ts](https://github.com/0nza1101/leaflet-velocity-ts), which itself is a fork of [leaflet-velocity](https://github.com/onaci/leaflet-velocity), originally developed by CSIRO.

### Project lineage

- 📦 **[leaflet-velocity](https://github.com/onaci/leaflet-velocity)**: the original plugin, developed under the CSIRO license.
- 🧪 **[leaflet-velocity-ts](https://github.com/0nza1101/leaflet-velocity-ts)**: TypeScript rewrite with performance and compatibility improvements.
- 🌊 **ih-velocity-ts**: this fork adds waves, MapLibre support and a WebGL renderer on a modular architecture.

### License summary

**ih-velocity-ts** is released under the **CSIRO License**.

### Original license notice from CSIRO

> Redistribution and use in source and binary forms, with or without modification, are permitted under specific terms. See the full [CSIRO License](https://github.com/onaci/leaflet-velocity/blob/master/LICENSE.md) for details.

---

## 🤝 Contributions

This fork is open to contributions. Feel free to open an issue or submit a pull request if you'd like to suggest improvements or report bugs.
