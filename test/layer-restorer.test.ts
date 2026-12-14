import { test } from "node:test";
import assert from "node:assert/strict";
import LayerRestorer from "../src/maplibre/LayerRestorer";

// A map with just what LayerRestorer uses: events, layer order and a style
// that can be destroyed (context loss) or still loading (restored style).
class FakeMap {
  layers: string[] = [];
  styleLoaded = true;
  destroyed = false;
  private listeners: { [type: string]: Array<(...args: any[]) => void> } = {};
  private added = new Map<string, any>();

  on(type: string, listener: (...args: any[]) => void) {
    (this.listeners[type] = this.listeners[type] || []).push(listener);
    return this;
  }
  off(type: string, listener: (...args: any[]) => void) {
    this.listeners[type] = (this.listeners[type] || []).filter((each) => each !== listener);
    return this;
  }
  once(type: string, listener: (...args: any[]) => void) {
    const wrapper = (...args: any[]) => {
      this.off(type, wrapper);
      listener(...args);
    };
    return this.on(type, wrapper);
  }
  fire(type: string) {
    (this.listeners[type] || []).slice().forEach((listener) => listener());
  }
  listenerCount(type: string) {
    return (this.listeners[type] || []).length;
  }
  getLayer(id: string) {
    if (this.destroyed) throw new TypeError("no style");
    return this.layers.includes(id) ? { id } : undefined;
  }
  getLayersOrder() {
    if (this.destroyed) throw new TypeError("no style");
    return this.layers.slice();
  }
  addLayer(layer: { id: string; onAdd?: () => void }, beforeId?: string) {
    if (!this.styleLoaded) throw new Error("Style is not done loading.");
    const index = beforeId ? this.layers.indexOf(beforeId) : -1;
    if (index >= 0) this.layers.splice(index, 0, layer.id);
    else this.layers.push(layer.id);
    this.added.set(layer.id, layer);
    if (layer.onAdd) layer.onAdd();
  }
  removeLayer(id: string, onRemove?: () => void) {
    if (onRemove) onRemove();
    this.layers = this.layers.filter((each) => each !== id);
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// The layer under test: a custom layer that reports to its restorer.
const setup = () => {
  const map = new FakeMap();
  map.layers = ["water", "labels"];
  const layer: any = { id: "waves", adds: 0 };
  const restorer = new LayerRestorer(layer);
  layer.onAdd = () => {
    layer.adds++;
    restorer.onAdd(map as any);
  };
  layer.onRemove = () => restorer.onRemove(map as any);
  map.addLayer(layer, "labels");
  return { map, layer, restorer };
};

test("a real context loss: the layer comes back under the same layer", async () => {
  const { map, layer } = setup();
  // MapLibre destroys the style (onRemove for every layer), then fires the event.
  layer.onRemove();
  map.destroyed = true;
  map.layers = [];
  map.fire("webglcontextlost");
  await tick();
  assert.equal(map.listenerCount("webglcontextrestored"), 1);

  // Restored: the style is rebuilt (without custom layers) and loads later.
  map.destroyed = false;
  map.styleLoaded = false;
  map.layers = ["water", "labels"];
  map.fire("webglcontextrestored");
  assert.equal(layer.adds, 1);
  map.styleLoaded = true;
  map.fire("style.load");
  assert.equal(layer.adds, 2);
  assert.deepEqual(map.layers, ["water", "waves", "labels"]);
});

test("a worker restart: event first, style swapped without onRemove", async () => {
  const { map, layer } = setup();
  map.fire("webglcontextlost");
  map.layers = ["water", "labels"];
  map.styleLoaded = false;
  map.fire("webglcontextrestored");
  await tick();
  map.styleLoaded = true;
  map.fire("style.load");
  assert.equal(layer.adds, 2);
  assert.deepEqual(map.layers, ["water", "waves", "labels"]);
});

test("a plain removal lets the map go and never comes back", async () => {
  const { map, layer } = setup();
  map.removeLayer("waves", layer.onRemove);
  await tick();
  assert.equal(map.listenerCount("webglcontextlost"), 0);
  map.fire("webglcontextlost");
  map.fire("webglcontextrestored");
  assert.equal(layer.adds, 1);
});

test("a layer dropped by a style change is not brought back by a later loss", async () => {
  const { map, layer } = setup();
  // setStyle drops custom layers without onRemove.
  map.layers = ["other-style"];
  map.fire("webglcontextlost");
  map.fire("webglcontextrestored");
  await tick();
  assert.equal(layer.adds, 1);
  assert.deepEqual(map.layers, ["other-style"]);
});

test("removed and added again in the same tick (basemap switch) stays attached", async () => {
  const { map, layer } = setup();
  map.removeLayer("waves", layer.onRemove);
  map.addLayer(layer);
  await tick();
  assert.equal(map.listenerCount("webglcontextlost"), 1);
});
