/**
 * Red-crowned cranes for the ink painting, each joined from a painted body and one painted wing. The
 * wings are bent and turned in space for every frame, so they beat as smoothly as the screen refreshes
 * and show their upper and under sides as a real bird's do.
 */
import { type GlKit, loadImage, type Program } from "./gl-kit.js";
import { type FlightRoute, type InkPlaces, routeAt, type View } from "./ink-places.js";

/** Pieces each wing is bent into. */
const PIECES = 12;
const MOST = 8;
/** Values per bird: middle, body length and heading; wingbeat, its strength, roll and pitch; yaw, haze, opacity, lift of both wings; its pose. */
const STRIDE = 16;

const VERTEX = `
in vec2 aCorner;
uniform vec2 uPane;
uniform vec4 uBird[${MOST * 4}];
out vec2 cell;
out float top;       // how much of the wing's upper side faces us
out float across;    // from the leading edge of a wing to its trailing edge
flat out vec3 veil;  // haze, opacity, how far the neck bends
const int PIECES = ${PIECES};

/** The wing's angle above the body at a share of its length: the tip follows the shoulder a little late. */
float raised(float along, vec4 beat, float side, float lift, float bent) {
  // A bent wing rises to the wrist and levels out beyond it.
  return 0.02 + lift + 0.08 * along + bent * (0.3 - 0.62 * along) + side * beat.z + beat.y * (0.12 + 0.74 * cos(beat.x - 0.85 * along));
}

void main() {
  int bird = gl_InstanceID / (2 * PIECES + 1);
  int part = gl_InstanceID - bird * (2 * PIECES + 1);
  vec4 at = uBird[bird * 4];
  vec4 beat = uBird[bird * 4 + 1];
  vec4 more = uBird[bird * 4 + 2];
  vec4 pose = uBird[bird * 4 + 3];   // seen from how high up, wings bent and swept, neck, -
  veil = vec3(more.yz, part == PIECES ? pose.z : 0.0);
  // The far wing first, then the body, then the near wing. x runs forward, y up, z towards us.
  float side = part < PIECES ? -1.0 : 1.0;
  float above = pose.x;
  across = part == PIECES ? 0.5 : aCorner.y;
  vec3 p;
  if (part == PIECES) {
    top = 1.0;
    cell = vec2(0.0117 + aCorner.x * 0.9766, 0.0256 + aCorner.y * 0.3034);
    p = vec3(0.47 - aCorner.x, (0.5 - aCorner.y) * 0.142, 0.0);
  } else {
    int piece = part < PIECES ? part : part - PIECES - 1;
    float along = (float(piece) + aCorner.x) / float(PIECES);
    cell = vec2(0.0117 + along * 0.9766, 0.3547 + aCorner.y * 0.6154);
    // Lifting, it folds a little: the hand is drawn back and the wing is shorter.
    float fold = beat.y * max(0.0, -sin(beat.x - 0.5));
    p = vec3(0.14 - aCorner.y * 0.262, 0.03, side * 0.02);
    float turned = 0.0;
    for (int i = 0; i < 8; i++) {
      float here = along * (float(i) + 0.5) / 8.0;
      turned = raised(here, beat, side, more.w, pose.y);
      p.yz += vec2(sin(turned), side * cos(turned)) * along * (0.76 - 0.2 * fold * here) / 8.0;
    }
    // Its trailing edge hangs a little, more towards the tip, so no wing is ever a bare line.
    p.y -= (aCorner.y - 0.25) * 0.262 * (0.2 + 0.34 * along + pose.y * (0.42 - 0.2 * along));
    p.x += along * along * (0.05 * beat.y * sin(beat.x) - 0.2 * fold - 0.03);
    // The arm reaches forward to the wrist, and the hand sweeps back from it.
    p.x += pose.y * (0.2 * smoothstep(0.0, 0.42, along) - 0.52 * pow(max(0.0, along - 0.3), 1.4));
    top = smoothstep(-0.12, 0.2, side > 0.0 ? above - turned : turned + above);
  }
  float c = cos(more.x), s = sin(more.x);
  p = vec3(p.x * c + p.z * s, p.y, p.z * c - p.x * s);
  vec2 flat2 = vec2(p.x, p.y * cos(above) - p.z * sin(above));
  float a = cos(beat.w), b = sin(beat.w);
  flat2 = vec2(a * flat2.x - b * flat2.y, b * flat2.x + a * flat2.y);
  vec2 pixel = at.xy + vec2(at.w * flat2.x, -flat2.y) * at.z;
  gl_Position = vec4(pixel.x / uPane.x * 2.0 - 1.0, 1.0 - pixel.y / uPane.y * 2.0, 0.0, 1.0);
}
`;

const FRAGMENT = `
in vec2 cell;
in float top;
in float across;
flat in vec3 veil;
out vec4 outColor;
uniform sampler2D uCrane;
uniform sampler2D uMaps;
uniform vec4 uView;
uniform float uCut;
uniform vec2 uPixels;
uniform float uDark;
void main() {
  // Neck and legs give a little: they hang or lift away from the straight line of the body.
  vec2 at = cell;
  at.y += veil.z * (pow(max(0.0, 0.34 - cell.x), 2.0) - 0.4 * pow(max(0.0, cell.x - 0.72), 2.0));
  if (veil.z != 0.0) at.y = clamp(at.y, 0.004, 0.34);
  vec4 seen = texture(uCrane, at);
  float edge = 1.0;
  vec3 c = seen.a > 0.01 ? seen.rgb / seen.a : vec3(0.0);
  float light = dot(c, vec3(0.3, 0.55, 0.15));
  float red = smoothstep(0.12, 0.3, c.r - max(c.g, c.b));
  if (uDark > 0.5) {
    // Moonlight on white feathers; ink black, a shade above the sky so neck and legs still show.
    vec3 moon = mix(vec3(0.3, 0.3, 0.31), vec3(0.86, 0.855, 0.835), pow(light, 1.7));
    c = mix(moon, c * vec3(0.72, 0.5, 0.5), red) * mix(0.76, 1.0, top);
  } else {
    // A wing seen nearly edge-on thins out instead of breaking into steps.
    edge = clamp(min(across, 1.0 - across) / max(fwidth(across), 1e-4) + 0.35, 0.0, 1.0);
    // Against the morning light: feathers are a grey wash with the sun coming through them, bright on
    // the side turned up to the sky, and a dry line of ink holds their edge.
    bool wing = cell.y > 0.35;
    float black = 1.0 - smoothstep(0.16, 0.42, light);
    // A red-crowned crane's long outer feathers are white; only those near its body are black.
    float outer = wing ? smoothstep(0.36, 0.46, cell.x) : 0.0;
    light = mix(light, 0.62, black * outer);
    black *= 1.0 - outer;
    float lit = wing ? top * (1.0 - 0.35 * smoothstep(0.5, 0.96, cell.y)) : 1.0 - smoothstep(0.1, 0.27, cell.y);
    // Turned away from the sky the long feathers still let the sun through.
    if (wing) lit = max(lit, 0.6 * smoothstep(0.2, 0.9, cell.x) * smoothstep(0.42, 0.8, cell.y));
    vec3 white = mix(vec3(0.64, 0.6, 0.56), vec3(0.985, 0.945, 0.865), lit) * mix(0.72, 1.04, smoothstep(0.35, 0.86, light));
    float inside = textureLod(uCrane, at, max(0.0, log2(max(fwidth(at.x) * 1536.0, 1.0))) + 1.6).a;
    white = mix(white, vec3(0.36, 0.33, 0.31), (1.0 - smoothstep(0.5, 0.92, inside)) * 0.62);
    c = mix(mix(white, vec3(0.23, 0.21, 0.2), black * 0.86), c * vec3(0.95, 0.85, 0.8), red);
  }
  c = mix(c, mix(vec3(0.93, 0.86, 0.75), vec3(0.32), uDark), veil.x);
  // They pass behind the stone peaks, and in front of the pale ranges far off.
  vec2 screen = vec2(gl_FragCoord.x, uPixels.y - gl_FragCoord.y) / uPixels;
  vec2 place = uView.xy + screen * uView.zw + vec2(uCut * step(0.5, screen.x), 0.0);
  float near = texture(uMaps, vec2(place.x, clamp(place.y, 0.001, 0.999) * 0.5)).r;
  float shown = seen.a * edge * veil.y * (1.0 - smoothstep(0.17, 0.27, near));
  outColor = vec4(c * shown, shown);
}
`;

export const CRANE_PARTS = () => loadImage("/scenic/ink-crane-parts.v1.webp");

interface Bird {
  /** Body lengths behind the first, and beside its way. */
  behind: number;
  beside: number;
  scale: number;
  seed: number;
  pose: Pose;
}

/** How a bird holds itself: seen from how high up (radians), how bent and swept its wings, how its neck hangs, and how far it banks and turns. */
interface Pose {
  above: number;
  bent: number;
  neck: number;
  bank: number;
  turn: number;
  /** How large it is beside the others, and how far it has fallen back, in body lengths. */
  size: number;
  late: number;
}

/** By night they are pale shapes far up, all seen alike. */
const NIGHT_POSE: Pose = { above: 0.46, bent: 0, neck: 0, bank: 0, turn: 0.22, size: 1, late: 0 };

/** By day each is drawn as a painter would tell them apart: one from the side, one from above, one leaning into its turn. */
const DAY_POSES: readonly Pose[] = [
  { above: 0.36, bent: 0.8, neck: 0.35, bank: 0.05, turn: 0.42, size: 1.06, late: 0 },
  { above: 0.62, bent: 1, neck: -0.3, bank: -0.22, turn: 0.16, size: 0.84, late: 0.5 },
  { above: 0.3, bent: 0.9, neck: 0.6, bank: 0.14, turn: 0.55, size: 0.98, late: 0.15 },
  { above: 0.52, bent: 1.1, neck: 0.1, bank: 0.3, turn: -0.2, size: 0.76, late: 0.7 },
  { above: 0.44, bent: 0.75, neck: 0.45, bank: -0.12, turn: 0.32, size: 0.9, late: 0.2 },
];

interface Flight {
  start: number;
  route: FlightRoute;
  crossing: number;
  birds: Bird[];
}

/** One bird's wings: where the beat is, and how strongly it beats (0 while it glides). */
export function wingbeat(time: number, seed: number): { beat: number; strength: number } {
  const slow = 1 + 0.06 * Math.sin(seed * 7);
  // A few slow beats, then a long glide; each bird in its own turn.
  const wave = Math.sin(time * 0.52 + seed * 2.3) + 0.35 * Math.sin(time * 0.31 + seed * 5.1);
  const strength = smooth((wave + 0.45) / 0.8);
  // The downstroke is quicker than the lift.
  const turn = (time * slow) / 1.55 + seed;
  const phase = turn * Math.PI * 2;
  return { beat: phase - 0.3 * Math.sin(phase), strength };
}

export class InkCranes {
  private readonly program: Program;
  private readonly picture: WebGLTexture;
  private readonly values = new Float32Array(MOST * STRIDE);
  private flights: Flight[] = [];
  private next: number;
  private last = -1;

  constructor(
    private readonly kit: GlKit,
    parts: HTMLImageElement,
    private readonly dark: boolean,
    private readonly random: () => number,
  ) {
    this.program = kit.quads(VERTEX, FRAGMENT);
    const { gl } = kit;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.picture = kit.texture(parts);
    // A wing seen edge-on is squeezed one way only.
    const sharper = gl.getExtension("EXT_texture_filter_anisotropic");
    if (sharper) gl.texParameterf(gl.TEXTURE_2D, sharper.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    this.next = 60 + random() * 60;
  }

  /** Someone came to look: a flight sets out soon. */
  hurry() {
    this.next = Math.min(this.next, 0.8);
  }

  /**
   * Draws the flights under way: now and then one behind the conversation, soon and again while you
   * look. `toPane` turns a place in the painting into CSS pixels.
   */
  draw(
    frame: { time: number; dt: number; busy: boolean; look: number },
    places: InkPlaces,
    maps: WebGLTexture,
    view: View,
    pane: { width: number; height: number },
    toPane: (x: number, y: number) => { x: number; y: number },
  ) {
    const { time, dt, busy, look } = frame;
    if (!busy || look > 0) this.next -= dt;
    if (this.next <= 0) this.setOut(time, places, look > 0);
    this.flights = this.flights.filter((flight) => time - flight.start < flight.crossing * 2);
    let count = 0;
    const size = Math.min(84, Math.max(46, pane.width * 0.036)) * (places.tall ? 1 : 1 + 0.12 * look);
    for (const flight of this.flights) {
      const { way } = flight.route;
      const from = toPane(way[0]![0], way[0]![1]);
      const to = toPane(way[way.length - 1]![0], way[way.length - 1]![1]);
      const far = Math.hypot(to.x - from.x, to.y - from.y);
      // Those behind are drawn first.
      for (const bird of [...flight.birds].reverse()) {
        const part = (time - flight.start) / flight.crossing - ((bird.behind + bird.pose.late) * size) / far;
        if (part <= 0 || part >= 1 || count === MOST) continue;
        this.write(count, flight, bird, part, time, size, toPane);
        count += 1;
      }
    }
    if (count === 0) return;
    const { kit, program } = this;
    const { gl } = kit;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    program.use();
    program.sampler("uCrane", 0, this.picture);
    program.sampler("uMaps", 1, maps);
    program.vec4("uView", [view.x, view.y, view.width, view.height]);
    program.float("uCut", view.cut);
    program.vec2("uPane", pane.width, pane.height);
    program.vec2("uPixels", gl.canvas.width, gl.canvas.height);
    program.vec4("uBird", this.values);
    program.float("uDark", this.dark ? 1 : 0);
    kit.drawQuads(count * (2 * PIECES + 1));
    gl.disable(gl.BLEND);
  }

  private setOut(time: number, places: InkPlaces, looked: boolean) {
    const { random } = this;
    const routes = places.flights;
    // Never the same way twice in a row.
    let index = Math.floor(random() * routes.length);
    if (index === this.last) index = (index + 1) % routes.length;
    this.last = index;
    const amount = looked ? 3 + Math.floor(random() * 3) : 1 + Math.floor(random() * 3);
    const route = routes[index]!;
    const crossing = 34 + random() * 6;
    const own = random() * 10;
    const first = Math.floor(own * 7);
    this.flights.push({
      // The first bird is at the picture's edge right away; its way begins well outside.
      start: time - entering(route) * crossing,
      route,
      crossing,
      birds: Array.from({ length: amount }, (_, rank) => ({
        pose: this.dark ? NIGHT_POSE : DAY_POSES[(first + rank) % DAY_POSES.length]!,
        behind: rank * 1.35 + (rank > 0 ? random() * 0.3 : 0),
        beside: rank === 0 ? 0 : (rank % 2 ? 1 : -0.6) * (0.55 + 0.24 * rank) + (random() - 0.5) * 0.24,
        scale: rank === 0 ? 1 : 0.84 + random() * 0.14,
        // Far enough apart that no two beat or glide together.
        seed: own + rank * 1.4,
      })),
    });
    this.next = looked ? 34 + random() * 16 : 180 + random() * 240;
  }

  private write(
    count: number,
    flight: Flight,
    bird: Bird,
    part: number,
    time: number,
    size: number,
    toPane: (x: number, y: number) => { x: number; y: number },
  ) {
    const here = routeAt(flight.route.way, part);
    const soon = routeAt(flight.route.way, Math.min(1, part + 0.02));
    const before = routeAt(flight.route.way, Math.max(0, part - 0.02));
    const at = toPane(here[0], here[1]);
    const ahead = toPane(soon[0], soon[1]);
    const past = toPane(before[0], before[1]);
    const long = size * here[2] * bird.scale * bird.pose.size;
    const direction = ahead.x >= past.x ? 1 : -1;
    const slope = Math.atan2(past.y - ahead.y, Math.abs(ahead.x - past.x) + 0.01);
    const { beat, strength } = wingbeat(time, bird.seed);
    const { pose } = bird;
    // Each downstroke lifts the body a little; between beats it sinks.
    const heave = strength * 0.035 * Math.sin(beat) + 0.05 * Math.sin(time * 0.37 + bird.seed * 3);
    const drift = 0.14 * Math.sin(time * 0.23 + bird.seed * 5);
    const haze = 0.04 + 0.5 * smooth((0.62 - here[2]) / 0.4);
    const fade = flight.route.fades ? smooth((1 - part) / 0.16) : 1;
    this.values.set(
      [
        at.x + direction * drift * long,
        at.y + (bird.beside * 0.9 - heave) * long,
        long,
        direction,
        beat,
        strength,
        pose.bank + 0.05 * Math.sin(time * 0.33 + bird.seed * 4),
        slope * 0.6 + 0.05 + strength * 0.02 * Math.cos(beat),
        pose.turn + 0.2 * Math.sin(time * 0.19 + bird.seed * 2.1),
        haze,
        fade,
        0.05 * Math.sin(time * 0.41 + bird.seed * 3.3),
        pose.above,
        pose.bent,
        pose.neck,
        0,
      ],
      count * STRIDE,
    );
  }
}

/** How far along its way a flight comes into the picture. */
function entering(route: FlightRoute): number {
  for (let part = 0; part < 1; part += 0.005) {
    const [x, y] = routeAt(route.way, part);
    if (x > -0.03 && x < 1.03 && y > -0.03) return part;
  }
  return 0;
}

function smooth(x: number) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}
