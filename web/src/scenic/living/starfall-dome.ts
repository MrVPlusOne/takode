/**
 * The observatory's dome as the round body it is, with the telescope inside. The dome's sheet
 * (`starfall-look-<painting>-dome`) holds it unrolled, so every column is an angle and turning it only
 * shifts what is looked up. The side the painting hides, or shows so narrowly that turning would
 * stretch it, was painted on from panels in full view. A second small sheet holds the broad light on it:
 * that stays where it is while the copper turns under it. The telescope is a solid drawn from its
 * measures, so it can turn and rise with the dome and still look out through the opening.
 */
import type { Dome } from "./starfall-places.js";

const RADIANS = Math.PI / 180;

/** How the sheet lies: the unrolled dome from -110 to 110 degrees, in steps of 0.2, at twice the painting's rows. */
const COLUMNS = 1100;
const GAP = 4;

/** What about a dome never changes, as its shader wants it. */
export function domeFacts({ box, axis, tilt, top, crown, bottom, finial, radii, telescope }: Dome) {
  const [left, upper, right, lower] = box;
  const [width, height, rows] = [(right - left) * 2, (lower - upper) * 2, (bottom - top) * 2];
  const below = rows + GAP;
  const beside = width + GAP;
  return {
    uDomeBox: [left, upper, right - left, lower - upper],
    uDomeBody: [axis, tilt, top, bottom],
    uDomeStill: [...(finial ?? [0, 0, 0]), 0],
    uDomeCrown: [...crown, 0, 0],
    uDomeRadii: radii.split(" ").map(Number),
    uDomeBehind: [0, below, width, height],
    uDomeOutline: [beside, below, width / 2, height / 2],
    uDomeOpening: [beside, below + height / 2 + GAP, COLUMNS / 2, rows / 2],
    uDomeTube: [beside + width / 2 + GAP, below, 200, 96],
    uTelescope: [telescope.out, telescope.row, telescope.length, telescope.aim * RADIANS],
  };
}

export const DOME = `
uniform sampler2D uDome;
uniform sampler2D uDomeLight;
uniform vec4 uDomeBox;     // the part of the painting its sheet covers: left, top, width, height
uniform vec4 uDomeBody;    // axis, tilt, top, bottom
uniform vec4 uDomeStill;   // the spire: left, right, lowest row; and unused
uniform vec4 uDomeCrown;   // the rows between which it goes from turning its outline to keeping it
uniform vec4 uDomeRadii[8];
uniform vec4 uDomeBehind;  // where the sheet holds what is behind it, its outline and the opening
uniform vec4 uDomeOutline;
uniform vec4 uDomeOpening;
uniform vec4 uDomeTube;    // and the telescope's tube: columns along it, rows across
uniform vec4 uTelescope;   // how far from the axis it stands, its row, its length, where it aims unturned
uniform vec4 uDomeNow;     // turned by, how high the telescope points, the lamp inside, and unused
float pixel;               // a pixel's width in the painting
float open_ = -1.0;        // where the crown turns: how much of the sky shows there now

float domeRadius(float row) {
  float at = clamp((row - uDomeBody.z) / (uDomeBody.w - uDomeBody.z), 0.0, 1.0) * 31.0;
  int i = int(min(at, 30.0)), j = i + 1;
  return mix(uDomeRadii[i >> 2][i & 3], uDomeRadii[j >> 2][j & 3], at - float(i));
}
/** The sheet at a place, 0 to 1, in one of its parts. */
vec3 domePart(vec4 part, vec2 at) {
  return textureLod(uDome, (part.xy + clamp(at * part.zw, vec2(0.6), part.zw - 0.6)) / vec2(textureSize(uDome, 0)), 0.0).rgb;
}
vec2 inDome(vec2 P) { return (P - uDomeBox.xy) / uDomeBox.zw; }
vec2 unrolled(float angle, float row) {
  return vec2((degrees(angle) + 110.0) / 220.0, (row - uDomeBody.z) / (uDomeBody.w - uDomeBody.z));
}
vec3 domeCopper(vec2 at) { return domePart(vec4(0.0, 0.0, ${COLUMNS}.0, (uDomeBody.w - uDomeBody.z) * 2.0), at); }
vec3 domeLight(vec2 at) { return textureLod(uDomeLight, at, 0.0).rgb; }

/** One round part of the telescope, seen along \`D\` from \`O\`: keeps what is nearest to the eye. */
void part(vec3 O, vec3 D, vec2 middle, float r, float from, float to, float kind, inout vec4 hit, inout vec4 what) {
  vec2 o = O.xy - middle;
  float a = dot(D.xy, D.xy), b = dot(o, D.xy), c = dot(o, o) - r * r, h = b * b - a * c;
  if (h > 0.0) {
    float t = (-b + sqrt(h)) / a, z = O.z + t * D.z;
    if (z > from && z < to && t > hit.w) { hit = vec4((o + t * D.xy) / r, 0.0, t); what = vec4(kind, z, r, 0.0); }
  }
  float end = D.z > 0.0 ? to : from, t = (end - O.z) / D.z;
  vec2 q = o + t * D.xy;
  if (dot(q, q) < r * r && t > hit.w) { hit = vec4(0.0, 0.0, sign(D.z), t); what = vec4(kind, end, r, length(q) / r); }
}

/** The telescope at a place of the painting: colour, and whether it is there. */
vec4 telescope(vec2 P, float lamp) {
  float aim = uTelescope.w + uDomeNow.x, up = uDomeNow.y, size = uTelescope.z, tilt = uDomeBody.y;
  vec2 to = P - vec2(uDomeBody.x + uTelescope.x * sin(aim), uTelescope.y + tilt * uTelescope.x * cos(aim));
  vec3 eye = vec3(0.0, tilt, sqrt(1.0 - tilt * tilt)), o = vec3(to.x, -to.y * eye.z, to.y * tilt);
  vec3 along = vec3(cos(up) * sin(aim), sin(up), cos(up) * cos(aim));
  vec3 side = vec3(cos(aim), 0.0, -sin(aim)), over = cross(along, side);
  mat3 own = mat3(side, over, along);
  vec3 O = o * own / size, D = eye * own;
  vec4 hit = vec4(0.0, 0.0, 0.0, -1e3), what = vec4(0.0);
  part(O, D, vec2(0.0), 0.150, 0.66, 1.0, 1.0, hit, what);
  part(O, D, vec2(0.0), 0.126, -0.26, 0.7, 2.0, hit, what);
  part(O, D, vec2(0.0), 0.142, -0.14, -0.09, 3.0, hit, what);
  part(O, D, vec2(0.0), 0.075, -0.36, -0.26, 2.0, hit, what);
  part(O, D, vec2(0.0, 0.196), 0.036, -0.34, 0.30, 2.0, hit, what);
  part(O, D, vec2(0.0, 0.196), 0.046, 0.26, 0.32, 3.0, hit, what);
  vec3 n = own * hit.xyz;
  // The pier it stands on.
  vec4 was = hit;
  vec3 Ov = vec3(o.x, o.z, o.y) / size, Dv = vec3(eye.x, eye.z, eye.y);
  part(Ov, Dv, vec2(0.0), 0.120, -3.0, -0.12, 4.0, hit, what);
  part(Ov, Dv, vec2(0.0), 0.165, -0.20, -0.12, 4.0, hit, what);
  if (hit.w != was.w) n = hit.xzy;
  if (hit.w < -100.0) return vec4(0.0);

  // The painted telescope's own bronze, by how far along and how far across it is; the lamp warms it
  // from below.
  vec3 axis = what.x > 3.5 ? vec3(0.0, 1.0, 0.0) : along, across = normalize(cross(axis, eye));
  float wide = dot(n, across) * sign(-across.x);
  vec3 c = domePart(uDomeTube, vec2((what.y + 0.42) / 1.42, 0.5 + 0.5 * wide));
  c *= mix(vec3(1.3, 1.04, 0.84), vec3(1.0), uDark);
  float low = max(dot(n, normalize(vec3(0.75, -0.35, 0.55))), 0.0);
  c += lamp * vec3(0.42, 0.2, 0.075) * (0.12 + 0.9 * low * low) * (0.4 + 2.0 * dot(c, vec3(0.34))) * smoothstep(1.2, -0.4, what.y);
  vec3 bright = vec3(0.80, 0.57, 0.41) + lamp * vec3(0.12, 0.05, 0.0);
  if (what.x > 2.5 && what.x < 3.5) c = c * 1.5 + 0.03;
  // The pier is dark iron, or it would look like the telescope's own tube, bent.
  if (what.x > 3.5) c = mix(vec3(dot(c, vec3(0.3, 0.59, 0.11))), c, 0.35) * 0.42;
  if (what.x < 1.5 && what.w > 0.0) {
    // The mouth: a bright rim, and the glass some way inside.
    vec2 q = (O.xy + hit.w * D.xy) - D.xy / D.z * 0.10;
    float glass = length(q) / 0.128;
    vec3 inside = bright * (0.10 + 0.24 * smoothstep(0.1, -0.12, q.y));
    vec3 lens = mix(vec3(0.05, 0.05, 0.09), bright * 0.30, smoothstep(0.35, 1.0, dot(q, vec2(-0.45, 0.9)) / 0.128)) + bright * 0.5 * smoothstep(0.3, 0.05, length(q / 0.128 - vec2(-0.38, 0.42)));
    c = mix(inside, lens, smoothstep(1.03, 0.95, glass));
    float worn = noise(vec2(atan(O.y + hit.w * D.y, O.x + hit.w * D.x) * 3.0 + 9.0, 4.0));
    c = mix(c, bright * (0.55 + 0.75 * worn), smoothstep(0.84, 0.90, what.w));
  }
  return vec4(c, 1.0);
}

/** The dome over what is there without it, \`c\`. */
vec3 withDome(vec2 P, vec3 c) {
  vec2 in_ = inDome(P);
  if (min(in_.x, in_.y) < 0.0 || max(in_.x, in_.y) > 1.0) return c;
  if (P.x > uDomeStill.x && P.x < uDomeStill.y && P.y < uDomeStill.z) return c;
  float row = P.y, angle = 0.0, radius = 1.0, across = P.x - uDomeBody.x;
  for (int i = 0; i < 4; i++) {
    radius = domeRadius(row);
    angle = asin(clamp(across / radius, -1.0, 1.0));
    row = P.y - uDomeBody.y * radius * cos(angle);
  }
  if (row < uDomeBody.z || row > uDomeBody.w) return c;
  // Railings that stick out past the round body stay as painted.
  if (row > uDomeCrown.y && abs(across) > radius + 2.5) return c;
  float body = smoothstep(uDomeCrown.x, uDomeCrown.y, row), turned = uDomeNow.x;

  // Towards its edge a pixel spans ever more of the dome, so it is looked up in several places.
  vec3 copper = vec3(0.0);
  float opening = 0.0;
  for (int i = 0; i < 4; i++) {
    float there = asin(clamp((across + (float(i) - 1.5) * 0.25 * pixel) / radius, -1.0, 1.0)) - turned;
    vec2 at = unrolled(there, row + (mod(float(i), 2.0) - 0.5) * 0.4 * pixel);
    copper += 0.25 * domeCopper(at);
    opening += 0.25 * domePart(uDomeOpening, at).r;
  }
  vec3 relit = exp(4.5 * (domeLight(unrolled(angle, row)) - domeLight(unrolled(angle - turned, row))));
  relit = clamp(mix(vec3(dot(relit, vec3(0.3, 0.59, 0.11))), relit, 0.6), 0.4, 2.6);
  copper *= mix(vec3(1.0), relit, body);
  float from = clamp(angle - turned, -1.57, 1.57);
  vec2 was = vec2(uDomeBody.x + radius * sin(from), row + uDomeBody.y * radius * cos(from));
  // The body keeps its outline as it turns; the crown takes its own along.
  float still = was.x > uDomeStill.x && was.x < uDomeStill.y && was.y < uDomeStill.z - 3.0 ? 0.0 : 1.0;
  float painted = domePart(uDomeOutline, in_).r;
  float outline = mix(still * domePart(uDomeOutline, inDome(was)).r * smoothstep(radius + 1.0, radius, abs(across)), painted, body);
  // The painted dome's own rim goes too, a little past its outline.
  float rim = painted;
  for (int i = 0; i < 4; i++) rim = max(rim, domePart(uDomeOutline, inDome(P + vec2(i < 2 ? 3.0 : -3.0, (i & 1) * 6 - 3))).r);
  vec3 behind = mix(c, domePart(uDomeBehind, in_), smoothstep(0.0, 0.1, rim));
  c = mix(c, mix(behind, copper, outline), smoothstep(0.0, 0.05, abs(turned)));
  if (row < uDomeCrown.y) open_ = 1.0 - outline;
  if (opening < 0.004) return c;

  float lamp = uDomeNow.z, low = smoothstep(uDomeBody.z, uDomeBody.w, row);
  vec3 within = domeCopper(unrolled(angle - turned, row));
  within += lamp * vec3(1.0, 0.5, 0.2) * (0.015 + 0.17 * low * low * low) * (0.4 + 3.0 * dot(within, vec3(0.34)));
  vec4 there = vec4(0.0);
  for (int i = 0; i < 8; i++) {
    vec2 aside = fract(vec2(0.7549, 0.5698) * float(i + 1)) - 0.5;
    vec4 one = telescope(P + aside * 1.2 * pixel, lamp);
    there += 0.125 * vec4(one.rgb * one.a, one.a);
  }
  return mix(c, within * (1.0 - there.a) + there.rgb, opening);
}
`;
