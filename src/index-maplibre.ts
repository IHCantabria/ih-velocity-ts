import MapLibreVelocityLayer from "./maplibre/MapLibreVelocityLayer";
import { checkWebGLSupport } from "./webgl/capabilities";

export { MapLibreVelocityLayer, checkWebGLSupport };
export type {
  MapLibreVelocityOptions,
  RendererPreference,
  RendererKind,
  RendererInfo,
  DisplayOptions,
  WebGLSupport,
  CrestSizeOption,
  CrestColorMode,
} from "./maplibre/MapLibreVelocityLayer";
export default MapLibreVelocityLayer;

if (typeof window !== 'undefined') {
    (window as any).MapLibreVelocityLayer = MapLibreVelocityLayer;
}
