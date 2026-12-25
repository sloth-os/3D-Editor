import { useEffect, useRef } from 'preact/hooks';
import { CHARACTER_PRESETS, LOOK_PRESETS, gradePicture, presetLook } from '@3d-editor/core';
import { registerPresetPreview } from './preset-preview';

/*
 * Pictures of the presets the Tools panels offer: a look on a small landscape, a person as a drawing in
 * the colours of the preset.
 */

const W = 112;
const H = 63;

const mix = (a: readonly number[], b: readonly number[], t: number) => a.map((x, i) => x + (b[i] - x) * t);

/** A landscape with what a look changes: a bright sky, a warm sun, greens, skin and a dark place. */
function landscape(): Uint8ClampedArray {
  const px = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const v = y / H;
      let c = mix([92, 142, 196], [236, 214, 182], Math.min(1, v * 1.7));
      const sun = Math.hypot(u - 0.76, (v - 0.27) * (H / W) * 1.0);
      if (sun < 0.045) c = [255, 246, 214];
      else c = mix(c, [255, 226, 170], Math.max(0, 0.55 - sun * 2.6));
      const far = 0.52 + 0.05 * Math.sin(u * 9 + 1);
      if (v > far) c = mix([112, 140, 132], [92, 124, 108], (v - far) * 3);
      const near = 0.7 + 0.06 * Math.sin(u * 5 + 3.4);
      if (v > near) c = mix([104, 142, 62], [38, 60, 34], (v - near) * 3.2);
      // a ball in the colour of skin, lit from the right
      const bx = (u - 0.32) / 0.155;
      const by = ((v - 0.6) * (H / W)) / 0.155;
      const r = bx * bx + by * by;
      if (r < 1) {
        const lit = Math.max(0, bx * 0.55 - by * 0.5 + Math.sqrt(1 - r) * 0.66);
        c = mix([74, 40, 38], [244, 178, 138], Math.min(1, lit * 1.15));
      } else if (v > near && Math.hypot(bx + 0.75, (by - 0.98) * 3.4) < 1.15) c = mix(c, [14, 22, 20], 0.62);
      px.set([c[0], c[1], c[2], 255], (y * W + x) * 4);
    }
  return px;
}

let base: Uint8ClampedArray | null = null;
const drawn = new Map<string, ImageData>();

function LookPicture({ id }: { id: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const g = canvas.current?.getContext('2d');
    if (!g) return;
    let image = drawn.get(id);
    if (!image) {
      const preset = LOOK_PRESETS.find((x) => x.id === id);
      const data = new Uint8ClampedArray((base ??= landscape()));
      if (preset) gradePicture({ width: W, height: H, data }, presetLook(preset), 1, 1);
      image = new ImageData(data, W, H);
      drawn.set(id, image);
    }
    g.putImageData(image, 0, 0);
  }, [id]);
  return <canvas ref={canvas} width={W} height={H} aria-hidden="true" />;
}

function PersonPicture({ id }: { id: string }) {
  const spec = (CHARACTER_PRESETS as Record<string, { spec: Record<string, unknown> }>)[id]?.spec;
  if (!spec) return null;
  const hair = (spec.hair as { color?: string } | undefined)?.color ?? '#5b3423';
  const clothes = (spec.clothes as { color?: string }[] | undefined) ?? [];
  const skin = typeof spec.skin === 'string' ? spec.skin : '#e0a878';
  const child = spec.kind === 'child' || spec.kind === 'toddler';
  const y = child ? 6 : 0;
  return (
    <svg
      viewBox="0 0 80 45"
      width="100%"
      aria-hidden="true"
      style={{ display: 'block', background: '#3b4650' }}
    >
      <path d={`M${child ? 24 : 19} 45c0-9 7-13 21-13s21 4 21 13z`} fill={clothes[0]?.color ?? '#7a8a99'} />
      <rect x="36" y={24 + y / 2} width="8" height="10" rx="3" fill={skin} />
      <ellipse cx="40" cy={15 + y} rx="10.5" ry="11.5" fill={hair} />
      <ellipse cx="40" cy={17.5 + y} rx="8.6" ry="9.6" fill={skin} />
      <path d={`M31 ${14 + y}q4-7 10-6 7 0 8 6-5-1-8-3-4 3-10 3z`} fill={hair} />
      <circle cx="36.6" cy={18 + y} r="1.1" fill="#222" />
      <circle cx="43.4" cy={18 + y} r="1.1" fill="#222" />
      <path
        d={`M37 ${22.5 + y}q3 2 6 0`}
        stroke="#7a3b34"
        stroke-width="1"
        fill="none"
        stroke-linecap="round"
      />
    </svg>
  );
}

registerPresetPreview((op, param, value) => {
  if (param !== 'preset') return null;
  if (op === 'look.apply_preset') return <LookPicture id={value} />;
  if (op === 'character.create' || op === 'character.dress') return <PersonPicture id={value} />;
  return null;
});
