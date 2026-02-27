import MapLibreVelocityLayer from "./maplibre/MapLibreVelocityLayer";

export { MapLibreVelocityLayer };
export default MapLibreVelocityLayer;

if (typeof window !== 'undefined') {
    (window as any).MapLibreVelocityLayer = MapLibreVelocityLayer;
}
