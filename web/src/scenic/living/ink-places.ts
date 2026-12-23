/** Where things are in the ink paintings, how each fits a pane, and which ways its cranes fly. Pure numbers. */

export type Place = readonly [number, number];

/** A place on a crane's way, and how large it looks there. */
export type Waypoint = readonly [number, number, number];

/** One way through the open sky, evenly timed; one that fades ends far off in the haze. */
export interface FlightRoute {
  way: readonly Waypoint[];
  fades?: boolean;
}

/** Places in a painting, 0 to 1 from its top left; sizes are shares of its height. */
export interface InkPlaces {
  tall: boolean;
  /** The moon at night: place and radius. */
  moon: readonly [number, number, number];
  /** The rising sun by day: where its light breaks over the hills and how wide, and where along the river its light lies. */
  sunrise: readonly [number, number, number, number];
  fallsFoot: Place;
  /** Where the painting begins to soak in when you look. */
  valley: Place;
  /** The boat's way down the river, half its length at the way's end, and the height it seems to come from. */
  river: readonly Place[];
  boat: number;
  horizon: number;
  /** The stair from its foot to the temple, and half a climber's height. */
  stair: readonly Place[];
  climber: number;
  /** The cranes' ways: through open sky and behind the stone peaks, never among the trees of the cliff. */
  flights: readonly FlightRoute[];
  /** Plum trees that let petals go. */
  blossoms: readonly Place[];
  /** Which part a pane shorter than the painting keeps: 0 its top, 1 its bottom. */
  keep: number;
}

export const INK_PLACES: Record<"wide" | "tall", InkPlaces> = {
  wide: {
    tall: false,
    moon: [0.705, 0.15, 0.034],
    sunrise: [0.63, 0.365, 0.0315, 0.62],
    fallsFoot: [0.866, 0.845],
    valley: [0.53, 0.8],
    river: [
      [0.69, 0.944],
      [0.64, 0.934],
      [0.57, 0.925],
      [0.49, 0.919],
      [0.42, 0.917],
      [0.35, 0.921],
      [0.28, 0.934],
    ],
    boat: 0.07,
    horizon: 0.78,
    stair: [
      [0.087, 0.766],
      [0.095, 0.738],
      [0.106, 0.716],
      [0.118, 0.702],
      [0.117, 0.686],
      [0.099, 0.664],
      [0.089, 0.646],
      [0.083, 0.624],
      [0.081, 0.604],
      [0.089, 0.588],
      [0.099, 0.572],
      [0.107, 0.555],
    ],
    climber: 0.0135,
    flights: [
      // In from the left over the peaks, up and away before the cliff.
      {
        way: [
          [-0.06, 0.15, 0.95],
          [0.14, 0.105, 0.95],
          [0.34, 0.165, 1],
          [0.54, 0.13, 1.05],
          [0.72, -0.1, 1.1],
        ],
      },
      // Down past the moon, over the peaks and out.
      {
        way: [
          [0.77, -0.1, 1.1],
          [0.62, 0.14, 1.05],
          [0.44, 0.21, 1],
          [0.24, 0.115, 0.95],
          [-0.06, 0.1, 0.95],
        ],
      },
      // Far off over the ranges, smaller and smaller into the haze.
      {
        way: [
          [-0.06, 0.1, 1.05],
          [0.2, 0.11, 0.9],
          [0.42, 0.2, 0.68],
          [0.57, 0.27, 0.46],
          [0.66, 0.33, 0.3],
        ],
        fades: true,
      },
    ],
    blossoms: [
      [0.3, 0.73],
      [0.25, 0.75],
      [0.065, 0.58],
      [0.06, 0.71],
      [0.03, 0.47],
      [0.955, 0.52],
    ],
    keep: 0.6,
  },
  tall: {
    tall: true,
    moon: [0.57, 0.165, 0.019],
    sunrise: [0.581, 0.271, 0.0168, 0.58],
    fallsFoot: [0.825, 0.565],
    valley: [0.5, 0.62],
    river: [
      [1.0, 0.8],
      [0.84, 0.812],
      [0.7, 0.836],
      [0.58, 0.866],
      [0.48, 0.895],
      [0.43, 0.925],
      [0.5, 0.948],
    ],
    boat: 0.058,
    horizon: 0.69,
    stair: [
      [0.067, 0.659],
      [0.092, 0.646],
      [0.114, 0.634],
      [0.138, 0.623],
      [0.111, 0.608],
      [0.089, 0.601],
      [0.057, 0.594],
      [0.059, 0.586],
      [0.077, 0.57],
      [0.098, 0.556],
      [0.125, 0.543],
    ],
    climber: 0.0072,
    flights: [
      {
        way: [
          [-0.14, 0.13, 0.95],
          [0.14, 0.1, 0.95],
          [0.36, 0.13, 1],
          [0.6, 0.06, 1.05],
          [0.78, -0.03, 1.1],
        ],
      },
      {
        way: [
          [0.72, -0.03, 1.1],
          [0.52, 0.06, 1.05],
          [0.36, 0.125, 1],
          [0.14, 0.11, 0.95],
          [-0.14, 0.08, 0.95],
        ],
      },
      {
        way: [
          [-0.14, 0.07, 1.05],
          [0.14, 0.09, 0.9],
          [0.34, 0.14, 0.68],
          [0.46, 0.2, 0.46],
          [0.54, 0.25, 0.32],
        ],
        fades: true,
      },
    ],
    blossoms: [
      [0.2, 0.75],
      [0.34, 0.77],
      [0.5, 0.795],
      [0.7, 0.265],
      [0.04, 0.49],
      [0.08, 0.66],
    ],
    keep: 0.62,
  },
};

export type InkShape = keyof typeof INK_PLACES;

/** The tall scroll is composed for panes taller than wide, the wide painting for all others. */
export function shapeFor(width: number, height: number): InkShape {
  return height > width * 1.15 ? "tall" : "wide";
}

/** The sheet of maps made from a painting, two tiles one above the other; see `ink-landscape`. */
export function inkMaps(shape: InkShape, dark: boolean): string {
  return `/scenic/ink-${shape}-${dark ? "night" : "day"}-maps.v1.webp`;
}

/** A point `part` (0 to 1) of the way along `path`. */
export function along(path: readonly Place[], part: number): Place {
  const lengths = path.slice(1).map((to, index) => Math.hypot(to[0] - path[index]![0], to[1] - path[index]![1]));
  let left = Math.min(1, Math.max(0, part)) * lengths.reduce((sum, length) => sum + length, 0);
  for (const [index, length] of lengths.entries()) {
    if (left <= length) {
      const [from, to] = [path[index]!, path[index + 1]!];
      const share = length > 0 ? left / length : 0;
      return [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share];
    }
    left -= length;
  }
  return path[path.length - 1]!;
}

/** The part of the painting a pane shows, and how much of the painting's middle it leaves out. */
export interface View {
  x: number;
  y: number;
  width: number;
  height: number;
  cut: number;
}

/** The most a pane crops off each side of the wide painting before it gives up some middle instead. */
const SIDE_CROP = 0.055;

/**
 * Fits the painting to a pane of any shape without stretching it. The wide one's two sides carry it,
 * so a pane narrower than the painting keeps them and leaves out the misty middle, where the
 * conversation is. Changes smoothly with the pane, which grows to the whole window when you look.
 */
export function viewOf(places: InkPlaces, aspect: number, width: number, height: number): View {
  const pane = width / height;
  if (pane >= aspect) {
    const shown = aspect / pane;
    return { x: 0, y: (1 - shown) * places.keep, width: 1, height: shown, cut: 0 };
  }
  const shown = pane / aspect;
  if (places.tall) return { x: (1 - shown) / 2, y: 0, width: shown, height: 1, cut: 0 };
  const side = Math.min(SIDE_CROP, (1 - shown) / 2);
  return { x: side, y: 0, width: shown, height: 1, cut: Math.max(0, 1 - shown - 2 * side) };
}

/** A point `part` (0 to 1) of the way along a flight, on a smooth curve through its places. */
export function routeAt(way: readonly Waypoint[], part: number): Waypoint {
  const along = Math.min(1, Math.max(0, part)) * (way.length - 1);
  const index = Math.min(way.length - 2, Math.floor(along));
  const t = along - index;
  const [a, b, c, d] = [
    way[Math.max(0, index - 1)]!,
    way[index]!,
    way[index + 1]!,
    way[Math.min(way.length - 1, index + 2)]!,
  ];
  const curve = (axis: 0 | 1 | 2) =>
    0.5 *
    (2 * b[axis] +
      (c[axis] - a[axis]) * t +
      (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t +
      (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t);
  return [curve(0), curve(1), curve(2)];
}
