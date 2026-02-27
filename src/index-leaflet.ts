import CanvasLayer from "./leaflet/L.CanvasLayer";
import VelocityLayer from "./leaflet/L.VelocityLayer";
import ControlVelocity from './leaflet/L.Control.Velocity';

declare var L: any;

if (typeof L !== 'undefined') {
    L.CanvasLayer = (L.Layer ? L.Layer : L.Class).extend(new CanvasLayer());
    L.canvasLayer = function () {
        return new L.CanvasLayer();
    };

    L.Control.Velocity = (L.Control).extend(new ControlVelocity());
    L.control.velocity = function (options: any) {
        return new L.Control.Velocity(options);
    };

    L.VelocityLayer = (L.Layer ? L.Layer : L.Class).extend(new VelocityLayer());
    L.velocityLayer = function (options: any) {
        return new L.VelocityLayer(options);
    };
}

export { CanvasLayer, VelocityLayer, ControlVelocity };
