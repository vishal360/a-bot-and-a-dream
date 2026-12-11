// The subset of the pinned 5.2.1 standalone API used by the research chart.
type Time = number;
type Candle = { time: Time; open: number; high: number; low: number; close: number };
type Marker = { time: Time; position: 'aboveBar'; shape: 'circle' | 'square' | 'arrowDown'; color: string; text?: string };
type MouseEvent = { time?: Time };
type CandlestickSeries = { setData(data: (Candle | { time: Time })[]): void };

export const CandlestickSeries: { readonly type: 'Candlestick' };
export const ColorType: { readonly Solid: 'solid' };
export function createChart(container: HTMLElement, options: {
  autoSize: boolean;
  layout: { background: { type: 'solid'; color: string }; textColor: string; attributionLogo: boolean };
  grid: { vertLines: { color: string }; horzLines: { color: string } };
  timeScale: { timeVisible: boolean; secondsVisible: boolean };
  handleScroll: { mouseWheel: boolean; vertTouchDrag: boolean };
}): {
  addSeries(type: typeof CandlestickSeries, options: { upColor: string; downColor: string; wickUpColor: string; wickDownColor: string; borderVisible: boolean }): CandlestickSeries;
  timeScale(): { fitContent(): void };
  subscribeClick(fn: (event: MouseEvent) => void): void;
  subscribeCrosshairMove(fn: (event: MouseEvent) => void): void;
  remove(): void;
};
export function createSeriesMarkers(series: CandlestickSeries, markers: Marker[]): unknown;
