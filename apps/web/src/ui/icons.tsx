import type { JSX } from 'preact';

/** Small original line icons (16px grid). */
const P = (d: string) => (props: JSX.SVGAttributes<SVGSVGElement>) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.3"
    stroke-linecap="round"
    stroke-linejoin="round"
    {...props}
  >
    <path d={d} />
  </svg>
);

export const Icons = {
  eraser: P('M5.5 13 2 9.5 9 2.5 13.5 7l-6 6zM5.5 6 10 10.5M7 13h7'),
  bucket: P('M3 7.5 8 2.5l5.5 5.5L8 13zM3 7.5h10M6 1.5 9 4.5M14 11c.8 1.2.8 2.3 0 2.5-.8-.2-.8-1.3 0-2.5z'),
  pipette: P('M9 4.5 11.5 7M10.2 5.7 13 3a1.4 1.4 0 0 0-2-2L8.3 3.8M8.5 5 3 10.5 2 14l3.5-1L11 7.5'),
  smear: P('M2 11c2-6 4 3 6-2s4 2 6-4M2 14h8'),
  soften: P('M8 1.8c3 3.6 4.2 5.4 4.2 7.4a4.2 4.2 0 0 1-8.4 0c0-2 1.2-3.8 4.2-7.4z'),
  through: P('M8 1.5v3M8 6.5v3M8 11.5v3M2.5 5.5h11v5h-11z'),
  locked: P('M3.5 7.5h9v6h-9zM5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5'),
  unlocked: P('M3.5 7.5h9v6h-9zM5.5 7.5V4.5a2.5 2.5 0 0 1 4.8-1'),
  mirror: P('M8 1.5v13M6 4 1.5 12H6zM10 4l4.5 8H10z'),
  swap: P('M3 5h9M9.5 2.5 12 5 9.5 7.5M13 11H4M6.5 8.5 4 11l2.5 2.5'),
  pen: P('M2 14l1-3.5L11 2.5l2.5 2.5-8 8zM9.5 4 12 6.5'),
  cube: P('M8 1.5 14 4.8v6.4L8 14.5 2 11.2V4.8zM2 4.8 8 8l6-3.2M8 8v6.5'),
  mesh: P('M2 3h12v10H2zM2 8h12M8 3v10M5 3v10M11 3v10'),
  empty: P('M8 2v12M2 8h12M4 4l8 8M12 4l-8 8'),
  camera: P('M2 5h8v6H2zM10 7l4-2v6l-4-2'),
  light: P(
    'M8 2a4 4 0 0 1 2.4 7.2c-.5.4-.9 1-.9 1.8H6.5c0-.8-.4-1.4-.9-1.8A4 4 0 0 1 8 2zM6.5 13h3M7 14.5h2',
  ),
  collection: P('M2 4h5l1 1.5h6V13H2z'),
  eye: P('M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4z'),
  eyeOff: P(
    'M2 2l12 12M6.4 4A6.8 6.8 0 0 1 8 3.5C12 3.5 14.5 8 14.5 8a12 12 0 0 1-2 2.6M9.6 12.1c-.5.2-1 .4-1.6.4C4 12.5 1.5 8 1.5 8A12 12 0 0 1 4 5',
  ),
  loop: P('M10.5 2 13 4.5 10.5 7M13 4.5H5.5a3 3 0 0 0-3 3M5.5 14 3 11.5 5.5 9M3 11.5h7.5a3 3 0 0 0 3-3'),
  knife: P('M2 13.5 11.5 2.5c1.8 1.2 2 3.4.6 5.2L7.5 12zM2 13.5l3-3.5'),
  bisect: P('M3 4h10v9H3zM1 11 15 5.5'),
  loopCut: P('M2 3h12v10H2zM8 1.5v13M5 3v10M11 3v10'),
  slide: P('M3 2v12M13 2v12M8 2v12M10 8h-4M7 6.3 5.3 8 7 9.7M9 6.3 10.7 8 9 9.7'),
  bevel: P('M2.5 13.5v-6l5-5h6v11zM7.5 2.5v0M2.5 7.5l5-5'),
  inset: P('M2 2h12v12H2zM5.5 5.5h5v5h-5zM2 2l3.5 3.5M14 2l-3.5 3.5M2 14l3.5-3.5M14 14l-3.5-3.5'),
  extrude: P('M3 9h10v4.5H3zM8 9V2M5.5 4.5 8 2l2.5 2.5'),
  cut: P('M4 3l7 8M12 3l-7 8M4.5 11a1.7 1.7 0 1 0 .1 0zM11.5 11a1.7 1.7 0 1 0 .1 0z'),
  sound: P('M2 6h2.5L8 3v10l-3.5-3H2zM10.5 6a3 3 0 0 1 0 4M12.3 4a6 6 0 0 1 0 8'),
  soundOff: P('M2 6h2.5L8 3v10l-3.5-3H2zM10.5 6.5l3 3M13.5 6.5l-3 3'),
  magnet: P('M3 3h3v5a2 2 0 0 0 4 0V3h3v5a5 5 0 0 1-10 0zM3 5.5h3M10 5.5h3'),
  fit: P('M2 3v10M14 3v10M4.5 8h7M6.5 6l-2 2 2 2M9.5 6l2 2-2 2'),
  select: P('M3 2l9 5-4 1 3 5-2 1-3-5-3 3z'),
  cursor: P('M8 1v4M8 11v4M1 8h4M11 8h4M8 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6z'),
  move: P('M8 1v14M1 8h14M8 1 6 3M8 1l2 2M8 15l-2-2M8 15l2-2M1 8l2-2M1 8l2 2M15 8l-2-2M15 8l-2 2'),
  rotate: P('M13 8a5 5 0 1 1-1.5-3.5M13 2v3h-3'),
  scale: P('M2 14 14 2M9 2h5v5M2 9v5h5'),
  brush: P('M10 2l4 4-6 6-4-4zM4 8l-2 6 6-2'),
  render: P('M2 3h12v9H2zM5 15h6M8 12v3M6 6l4 1.5L6 9z'),
  scene: P('M2 13l4-6 3 4 2-3 3 5zM11 3a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3z'),
  world: P(
    'M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM1.5 8h13M8 1.5c2 2 2.5 4.3 2.5 6.5S10 12.5 8 14.5M8 1.5C6 3.5 5.5 5.8 5.5 8S6 12.5 8 14.5',
  ),
  object: P('M3 3h10v10H3zM6 6h4v4H6z'),
  wrench: P('M10.5 2a3 3 0 0 0-2.8 4L2.5 11.2a1.4 1.4 0 0 0 2 2L9.8 8a3 3 0 0 0 4-2.8l-1.8 1.8-2-.5-.5-2z'),
  data: P('M3 3l5-1.5L13 3v10l-5 1.5L3 13zM3 3l5 1.5L13 3M8 4.5v10'),
  material: P('M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM4.5 6a4 4 0 0 1 3-2.5'),
  output: P('M2 4h12v8H2zM5 2v2M11 2v2M2 7h12'),
  play: P('M5 3l8 5-8 5z'),
  pause: P('M5 3v10M11 3v10'),
  first: P('M3 3v10M13 3 6 8l7 5z'),
  last: P('M13 3v10M3 3l7 5-7 5z'),
  prev: P('M11 3 5 8l6 5z'),
  next: P('M5 3l6 5-6 5z'),
  key: P('M8 2l5 6-5 6-5-6z'),
  plus: P('M8 3v10M3 8h10'),
  minus: P('M3 8h10'),
  close: P('M3 3l10 10M13 3 3 13'),
  up: P('M4 10l4-4 4 4'),
  down: P('M4 6l4 4 4-4'),
  chevronRight: P('M6 3l5 5-5 5'),
  chevronDown: P('M3 6l5 5 5-5'),
  trash: P('M3 4h10M6 4V2.5h4V4M4.5 4l.5 9.5h6l.5-9.5'),
  copy: P('M5 5h8v8H5zM3 11V3h8'),
  check: P('M3 8.5l3 3 7-7'),
  link: P('M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1'),
  cloud: P('M4.5 12.5h7a3 3 0 0 0 .4-6 4 4 0 0 0-7.8 1 2.5 2.5 0 0 0 .4 5z'),
  offline: P('M2 2l12 12M4.5 12.5h7M11.9 6.5a4 4 0 0 0-6-2.6M4.1 7.5a2.5 2.5 0 0 0 .4 5'),
  user: P('M8 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM2.5 14.5c.8-2.6 3-4 5.5-4s4.7 1.4 5.5 4'),
  bot: P('M3 6h10v7H3zM8 3v3M6 9v1M10 9v1M1.5 9v2M14.5 9v2'),
  wire: P('M2 2h12v12H2zM2 2l12 12M14 2 2 14'),
  solid: P('M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13z'),
  matPreview: P('M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM4 8a4 4 0 0 0 4 4'),
  rendered: P('M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM8 1.5v13M8 4.5l3.5 1.5M8 8l5.5.5M8 11.5l4 1'),
  xray: P('M2 4h8v8H2zM6 2h8v8'),
  overlay: P('M2 6l6-3 6 3-6 3zM2 10l6 3 6-3'),
  vert: P('M3 13l10-10M3 13a1 1 0 1 1 0 .01M13 3a1 1 0 1 1 0 .01'),
  edge: P('M3 13 13 3'),
  face: P('M3 3h10v10H3z'),
  search: P('M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM10.5 10.5 14 14'),
  menu: P('M2 4h12M2 8h12M2 12h12'),
  share: P(
    'M11 2.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM5 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM11 9.5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM6.8 7l2.4-1.3M6.8 9l2.4 1.3',
  ),
  grid: P('M2 2h12v12H2zM6 2v12M10 2v12M2 6h12M2 10h12'),
  home: P('M2 8l6-5.5L14 8M4 6.5V14h8V6.5'),
  zoom: P('M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM10.5 10.5 14 14M5 7h4M7 5v4'),
  hand: P(
    'M5 8V3.5a1 1 0 0 1 2 0V7M7 6.5V2.5a1 1 0 0 1 2 0V7M9 6.5V3.5a1 1 0 0 1 2 0V8M11 7a1 1 0 0 1 2 0v3a4.5 4.5 0 0 1-4.5 4.5H8A4 4 0 0 1 4.6 12.6L2.8 9.6a1 1 0 0 1 1.7-1L5 9.5',
  ),
  info: P('M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13zM8 7v4.5M8 4.5v.5'),
  /** Curve object (Bezier with handles). */
  curve: P(
    `M2.5 13C3.5 5 12.5 11 13.5 3M1.5 9.5l2 1M11.5 2.5l3 1${circle(2.5, 13, 0.8)}${circle(13.5, 3, 0.8)}`,
  ),
  /** Text (FONT) object. */
  font: P('M3 4.5V3h10v1.5M8 3v10M6 13h4'),
  /** Armature object (rig). */
  armature: P(`${circle(8, 3.5, 1.5)}M8 5v4.5M4.5 7h7M8 9.5 5.5 14M8 9.5l2.5 4.5`),
  /** Bone (octahedral). */
  grow: P('M2 14 3.2 9.8 8 5.5 5.8 11.4zM11.5 1.5v6M8.5 4.5h6'),
  letters: P('M2 13 6 3l4 10M3.4 9.6h5.2M11.5 13V8.5M11.5 6v.2M14 13V6'),
  divide: P('M2 14 14 2M5.5 6.5l4 4M8.5 3.5l4 4'),
  bone: P('M3 13 4.2 8.8 13 3 7.2 11.8zM4.2 8.8l3 3'),
  /** Object constraint. */
  constraint: P('M2.5 8.5h5v5h-5zM8.5 2.5h5v5h-5zM7.5 8.5l1-1'),
  /** Particle system. */
  particles: P(
    circle(4, 4.5, 1.2) +
      circle(11.5, 3.5, 1.2) +
      circle(7.5, 8, 1.2) +
      circle(3.5, 12, 1.2) +
      circle(12, 11.5, 1.2),
  ),
  /** Physics (rigid body). */
  physics: P(`${circle(10, 8.5, 3.5)}M1.5 6h4M1 8.5h4M1.5 11h4`),
  /** Driver (function of other properties). */
  driver: P('M10.5 2.5c-2 0-2.6 1.4-2.8 3L6.4 12.6c-.2 1.3-1 1.9-2.4 1.9M5 6.5h5.5'),
  /** Empty instancing a collection. */
  collectionInstance: P('M2 4h5l1 1.5h6V13H2zM6 11l4-4M7.5 7H10v2.5'),
  /** F-curve modifier. */
  fmodifier: P('M1.5 9c1.5-5 3-5 4.5 0s3 5 4.5 0 2.5-4 4-3'),
  /** Warning (evaluation problem). */
  warning: P('M8 2 14.5 13.5h-13zM8 6.5V10M8 12v.3'),
  /** Director desk: a film strip (shots, Follow Shots). */
  film: P('M2 3h12v10H2zM5 3v10M11 3v10M2 6h3M2 10h3M11 6h3M11 10h3'),
  /** Director desk: rule-of-thirds guides in a frame. */
  guides: P('M2 3h12v10H2zM6 3v10M10 3v10M2 6.3h12M2 9.7h12'),
  /** Director desk: a camera with a plus (add a shot). */
  cameraAdd: P('M2 5h8v6H2zM10 7l4-2v6l-4-2M6 6.5v3M4.5 8h3'),
  /** Director desk: solve (a wand). */
  solve: P('M3 13l7-7M11 2v2.5M13.5 4.5H11M12.8 2.2l-1.3 1.3M8.5 4l1 1'),
};

/** SVG path data of a circle (two arcs), for composing icons. */
function circle(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
}

export type IconName = keyof typeof Icons;

export function Icon({
  name,
  size = 16,
  ...rest
}: { name: IconName; size?: number } & JSX.SVGAttributes<SVGSVGElement>) {
  const C = Icons[name];
  return <C width={size} height={size} {...rest} />;
}
