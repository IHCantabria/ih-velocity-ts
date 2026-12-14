// MapLibre cannot restore custom layers after a WebGL context loss: it
// rebuilds the style without them ("Custom layer ... cannot be restored after
// WebGL context loss"). This puts the layer back where it was once the
// context is restored.
//
// Two paths reach here:
// - A real context loss: MapLibre destroys the style (removing every layer,
//   so onRemove runs) and then fires "webglcontextlost".
// - A worker restart: MapLibre fires "webglcontextlost" first and then swaps
//   the style without calling onRemove.
// Either way "webglcontextrestored" follows, with a style that may still be
// loading.

export interface MapEvents {
  on(type: string, listener: (...args: any[]) => void): any;
  off(type: string, listener: (...args: any[]) => void): any;
  once(type: string, listener: (...args: any[]) => void): any;
  getLayer(id: string): any;
  addLayer(layer: any, beforeId?: string): any;
  getLayersOrder?(): string[];
}

const hasLayer = (map: MapEvents, id: string): boolean => {
  try {
    return !!map.getLayer(id);
  } catch (error) {
    // No style at all (destroyed by the context loss).
    return false;
  }
};

const nextLayerId = (map: MapEvents, id: string): string | undefined => {
  try {
    const order = map.getLayersOrder ? map.getLayersOrder() : [];
    const index = order.indexOf(id);
    return index >= 0 ? order[index + 1] : undefined;
  } catch (error) {
    return undefined;
  }
};

export default class LayerRestorer {
  private map: MapEvents | null = null;
  private added = false;
  // onRemove ran in this call stack (a context loss may follow).
  private justRemoved = false;
  // The layer was on the map when the context was lost: add it back.
  private restoring = false;
  private beforeId: string | undefined;

  constructor(private readonly layer: { id: string }) {}

  /** Call from the layer's onAdd. */
  onAdd(map: MapEvents) {
    this.added = true;
    this.restoring = false;
    if (this.map === map) return;
    this.detach();
    this.map = map;
    map.on("webglcontextlost", this.handleLost);
    map.on("webglcontextrestored", this.handleRestored);
  }

  /** Call from the layer's onRemove. */
  onRemove(map: MapEvents) {
    this.added = false;
    this.justRemoved = true;
    this.beforeId = nextLayerId(map, this.layer.id);
    // A plain removal lets the map go once the call stack unwinds; a context
    // loss announces itself before that.
    Promise.resolve().then(() => {
      this.justRemoved = false;
      if (!this.restoring && !this.added) this.detach();
    });
  }

  /** Stops listening to the map. */
  detach() {
    if (this.map) {
      this.map.off("webglcontextlost", this.handleLost);
      this.map.off("webglcontextrestored", this.handleRestored);
      this.map.off("style.load", this.restore);
    }
    this.map = null;
    this.restoring = false;
  }

  private readonly handleLost = () => {
    const map = this.map;
    if (!map) return;
    const onMap = !this.justRemoved && hasLayer(map, this.layer.id);
    // Worker restart: the old style is still there, so is the layer order.
    if (onMap) this.beforeId = nextLayerId(map, this.layer.id);
    this.restoring = this.justRemoved || onMap;
  };

  private readonly handleRestored = () => {
    if (this.restoring) this.restore();
  };

  private readonly restore = () => {
    const map = this.map;
    if (!map || !this.restoring) return;
    if (hasLayer(map, this.layer.id)) {
      this.restoring = false;
      return;
    }
    const beforeId = this.beforeId && hasLayer(map, this.beforeId) ? this.beforeId : undefined;
    try {
      map.addLayer(this.layer, beforeId);
      this.restoring = false;
    } catch (error) {
      // The restored style is still loading.
      map.off("style.load", this.restore);
      map.once("style.load", this.restore);
    }
  };
}
