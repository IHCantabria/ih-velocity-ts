import Windy, { WindyOptions, MapInterface } from '../core/Windy';
import Vector from '../core/Vector';
import CanvasLayer from './L.CanvasLayer';

declare var L: any;

export default class VelocityLayer implements MapInterface {
  private options: any;
  private _map: any = null;
  private _canvasLayer: any = null;
  private _windy: Windy = null;
  private _context: any = null;
  private _displayTimeout: any = null;
  private _mapEvents: any = null;
  private _mouseControl: any = null;
  private _paneName: string = null;

  constructor() {
    this.options = {
      displayValues: true,
      displayOptions: {
        velocityType: 'Velocity',
        position: 'bottomleft',
        emptyString: 'No velocity data',
        angleConvention: 'bearingCCW',
        speedUnit: 'm/s',
        heightUnit: 'ft',
        heightString: 'Height',
      },
      waveMode: false,
      maxVelocity: 10,
      colorScale: null,
      onAdd: null,
      onRemove: null,
      data: null,
      paneName: "overlayPane",
    };
  }

  initialize(options: any) {
    L.Util.setOptions(this, options);
  }

  setOptions(options: any) {
    this.options = { ...this.options, ...options };
    if (options.displayOptions) {
      this.options.displayOptions = { ...this.options.displayOptions, ...options.displayOptions };
      this.initMouseHandler(true);
    }

    if (options.data) {
      this.options.data = options.data;
    }

    if (this._windy) {
      this._windy.setOptions(options);
      if (options.data) {
        this._windy.setData(options.data);
      }
      this.clearAndRestart();
    }

    (<any>this).fire("load");
  }

  onAdd(map: any) {
    this._paneName = this.options.paneName || "overlayPane";
    let pane = map.getPane ? map.getPane(this._paneName) : map.getPanes().overlayPane;
    if (!pane && map.createPane) {
        pane = map.createPane(this._paneName);
    }

    this._canvasLayer = L.canvasLayer().delegate(this);
    this._canvasLayer.addTo(map);
    this._map = map;

    if (this.options.onAdd) this.options.onAdd();
  }

  onRemove(map: any) {
    this.destroyWind();
    if (this.options.onRemove) this.options.onRemove();
  }

  setData(data: any) {
    this.options.data = data;
    if (this._windy) {
      this._windy.setData(data);
      this.clearAndRestart();
    }
    (<any>this).fire('load');
  }

  onDrawLayer() {
    if (!this._windy) {
      this.initWindy();
      return;
    }

    if (!this.options.data) return;

    if (this._displayTimeout) clearTimeout(this._displayTimeout);
    this._displayTimeout = setTimeout(() => {
      this.startWindy();
    }, 150);
  }

  private toggleEvents(bind: boolean = true) {
    if (this._mapEvents === null) {
      this._mapEvents = {
        'dragstart': () => this._windy.stop(),
        'dragend': () => this.clearAndRestart(),
        'zoomstart': () => this._windy.stop(),
        'zoomend': () => this.clearAndRestart(),
        'resize': () => this.clearWind()
      };
    }

    for (let e in this._mapEvents) {
      this._map[bind ? 'on' : 'off'](e, this._mapEvents[e]);
    }
  }

  private initWindy() {
    this._windy = new Windy({
      ...this.options,
      canvas: this._canvasLayer.getCanvas()
    }, this);

    this._context = this._canvasLayer.getCanvas().getContext('2d');
    this._canvasLayer.getCanvas().classList.add("velocity-overlay");
    this.onDrawLayer();
    this.toggleEvents(true);
    this.initMouseHandler();
  }

  private initMouseHandler(unbind: boolean = false) {
    if (unbind && this._mouseControl) {
      this._map.removeControl(this._mouseControl);
      this._mouseControl = null;
    }

    if (!this._mouseControl && this.options.displayValues) {
      const options = this.options.displayOptions || {};
      this._mouseControl = L.control.velocity({
        ...options,
        waveMode: this.options.waveMode,
      });
      this._mouseControl.setWindy(this);
      this._mouseControl.setOptions(this.options.displayOptions);
      this._mouseControl.addTo(this._map);
    }
  }

  private startWindy() {
    if (this._windy) this._windy.start();
  }

  private clearAndRestart() {
    if (this._context) {
        const size = this._map.getSize();
        this._context.clearRect(0, 0, size.x * 2, size.y * 2); // Overkill clear
    }
    if (this._windy) this.startWindy();
  }

  private clearWind() {
    if (this._windy) this._windy.stop();
    if (this._context) {
        const size = this._map.getSize();
        this._context.clearRect(0, 0, size.x * 2, size.y * 2);
    }
  }

  private destroyWind() {
    if (this._displayTimeout) clearTimeout(this._displayTimeout);
    if (this._windy) this._windy.stop();
    if (this._context) {
        const size = this._map.getSize();
        this._context.clearRect(0, 0, size.x * 2, size.y * 2);
    }
    if (this._mouseControl) this._map.removeControl(this._mouseControl);
    this._mouseControl = null;
    this._windy = null;
    this.toggleEvents(false);
    this._map.removeLayer(this._canvasLayer);
  }

  // MapInterface implementation
  unproject(x: number, y: number): { lng: number; lat: number } {
    const lngLat = this._map.containerPointToLatLng(L.point(x, y));
    return { lng: lngLat.lng, lat: lngLat.lat };
  }

  project(lng: number, lat: number): { x: number; y: number } {
    const point = this._map.latLngToContainerPoint(L.latLng(lat, lng));
    return { x: point.x, y: point.y };
  }

  getAreaAdjustment(): number {
    const bounds = this._map.getBounds();
    return (bounds.getNorth() - bounds.getSouth()) * (bounds.getEast() - bounds.getWest());
  }

  public interpolate(lng: number, lat: number): Vector | null {
    if (!this._windy) return null;
    return this._windy.interpolate(lng, lat);
  }
}
