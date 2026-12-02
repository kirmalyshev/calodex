// Worker half of the share-card renderer (#3876). resvg's rasterisation is synchronous CPU work;
// here it runs off the API event loop. The parent resolves the font paths and owns the SVG; this
// thread only rasterises and answers with PNG bytes.

import { Resvg } from "@resvg/resvg-js";

export interface MealCardWorkerRequest {
  id: number;
  svg: string;
  fontFiles: string[];
}

export type MealCardWorkerResponse =
  | { id: number; png: Uint8Array }
  | { id: number; error: string };

declare var self: Worker;

const answer = (message: MealCardWorkerResponse, transfer?: ArrayBuffer[]): void => {
  (postMessage as unknown as (message: MealCardWorkerResponse, transfer?: ArrayBuffer[]) => void)(message, transfer);
};

self.onmessage = (event: MessageEvent) => {
  const { id, svg, fontFiles } = event.data as MealCardWorkerRequest;
  try {
    const rendered = new Resvg(svg, {
      fitTo: { mode: "original" },
      font: {
        loadSystemFonts: false,
        fontFiles,
        defaultFontFamily: "Montserrat",
        defaultFontSize: 44,
      },
      imageRendering: 0,
      textRendering: 1,
      logLevel: "off",
    }).render();
    const png = new Uint8Array(rendered.asPng());
    answer({ id, png }, [png.buffer]);
  } catch (error) {
    answer({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
