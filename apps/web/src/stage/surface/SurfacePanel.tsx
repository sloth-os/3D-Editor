import { useEffect, useState } from 'preact/hooks';
import {
  DECAL_SHAPES,
  DECAL_STAINS,
  listSets,
  makeTextureSet,
  shotSets,
  TEXTURE_KINDS,
  TEXTURE_LIBRARY,
  type DecalStain,
  type TextureKind,
  type TextureStyle,
} from '@3d-editor/core';
import { toast } from '../../app/store';
import { viewport } from '../../editor/editor';
import { sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import {
  Checkbox,
  EnumButtons,
  NumberField,
  Panel,
  Row,
  SelectField,
  TextField,
} from '../../ui/fields/fields';
import type { PanelProps } from '../../ui/panels';
import { followedShot, shotPin } from '../../viewport/follow-shots';
import { pickSurface } from '../../viewport/picking';
import { runLong } from '../act';
import '../look/look.css';
import './surface.css';

/*
 * What things are made of (docs/film-interface.md, "Surfaces"): the materials of the library with small
 * pictures, laid on the chosen object or on a whole place at once, and marks put on with a click.
 */

const GROUPS = [
  ['WOOD', 'Wood'],
  ['MASONRY', 'Walls and roofs'],
  ['GROUND', 'Ground'],
  ['CLOTH', 'Cloth'],
  ['METAL', 'Metal'],
  ['OTHER', 'Other'],
] as const;

const EVERYTHING = 'ALL';
const words = (id: string): string => id[0] + id.slice(1).toLowerCase().replace(/_/g, ' ');

// ------------------------------------------------------------------ small pictures

const SWATCH = 96;
const swatches = new Map<string, string>();

/** A small picture of a material as a data URL, drawn once. */
function swatch(kind: TextureKind, style: TextureStyle): string {
  const key = `${kind} ${style}`;
  let url = swatches.get(key);
  if (url === undefined) {
    const { color } = makeTextureSet(TEXTURE_LIBRARY[kind], { style, seed: 1, resolution: SWATCH });
    const c = document.createElement('canvas');
    c.width = c.height = SWATCH;
    c.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(color.data), SWATCH, SWATCH), 0, 0);
    swatches.set(key, (url = c.toDataURL()));
  }
  return url;
}

/** The small pictures of a style, one after the other between the frames of the page. */
function useSwatches(style: TextureStyle): (kind: TextureKind) => string | undefined {
  const [, drawn] = useState(0);
  useEffect(() => {
    let next = 0;
    let timer = 0;
    const step = () => {
      while (next < TEXTURE_KINDS.length && swatches.has(`${TEXTURE_KINDS[next]} ${style}`)) next++;
      if (next >= TEXTURE_KINDS.length) return;
      swatch(TEXTURE_KINDS[next++], style);
      drawn((n) => n + 1);
      timer = window.setTimeout(step, 4);
    };
    timer = window.setTimeout(step, 4);
    return () => clearTimeout(timer);
  }, [style]);
  return (kind) => swatches.get(`${kind} ${style}`);
}

// ------------------------------------------------------------------ the panel

export function SurfacePanel({ s }: PanelProps) {
  void sceneRevisionOf(s).value;
  const [style, setStyle] = useState<TextureStyle>('PAINTED');
  const [wear, setWear] = useState(0.3);
  return (
    <div class="stage-panel surface-panel" data-testid="surface-panel">
      <div class="surface-style">
        <Row label="Style" title="Brush strokes and clear forms, or fine grain as photographed">
          <EnumButtons
            value={style}
            testId="surface-style"
            options={[
              { value: 'PAINTED', label: 'Painted' },
              { value: 'NATURAL', label: 'Natural' },
            ]}
            onChange={setStyle}
          />
        </Row>
        <Row label="Wear" title="Chipped paint, rust, moss, stains">
          <NumberField value={wear} min={0} max={1} step={0.05} slider onChange={setWear} />
        </Row>
      </div>
      <OneMaterial s={s} style={style} wear={wear} />
      <WholePlace s={s} style={style} wear={wear} />
      <Marks s={s} />
    </div>
  );
}

interface Made {
  s: ProjectSession;
  style: TextureStyle;
  wear: number;
}

/** A material of the library on one material of the chosen object. */
function OneMaterial({ s, style, wear }: Made) {
  const [kind, setKind] = useState<TextureKind>('PLANKS');
  const [color, setColor] = useState<string | null>(null);
  const [slot, setSlot] = useState(0);
  const picture = useSwatches(style);
  const active = s.state.$activeId.value;
  const o = active ? s.doc.getObject(active) : null;
  const mesh = o?.type === 'MESH' ? o : null;
  const slots = mesh?.material_slots ?? [];
  const at = Math.min(slot, Math.max(0, slots.length - 1));
  const recipe = TEXTURE_LIBRARY[kind];
  const own = style === 'PAINTED' ? recipe.colors[0].painted : recipe.colors[0].natural;
  const lay = (k: TextureKind) => {
    if (!mesh) return;
    void runLong(s, 'texture.generate', {
      kind: k,
      ...(slots[at] ? { material: slots[at] } : { object: mesh.id }),
      style,
      wear,
      ...(color && k === kind ? { colors: [color] } : {}),
    });
  };
  return (
    <Panel title="Made of" id="surface-one">
      <div class="look-tiles surface-kinds">
        {GROUPS.map(([group, label]) => [
          <b key={`group ${group}`}>{label}</b>,
          ...TEXTURE_KINDS.filter((k) => TEXTURE_LIBRARY[k].group === group).map((k) => (
            <button
              key={k}
              type="button"
              class={k === kind ? 'on' : ''}
              aria-pressed={k === kind}
              title={`${TEXTURE_LIBRARY[k].note} Double click lays it on`}
              data-testid={`surface-${k}`}
              onClick={() => {
                if (k !== kind) setColor(null);
                setKind(k);
              }}
              onDblClick={() => lay(k)}
            >
              <span class="surface-swatch" style={{ backgroundImage: picture(k) && `url(${picture(k)})` }} />
              <span>{TEXTURE_LIBRARY[k].label}</span>
            </button>
          )),
        ])}
      </div>
      <Row label="Colour" title={recipe.colors[0].name}>
        <input
          type="color"
          value={color ?? own}
          aria-label={`Colour of ${recipe.label}`}
          onInput={(e) => setColor(e.currentTarget.value)}
        />
      </Row>
      {slots.length > 1 && (
        <Row label="In place of">
          <SelectField
            value={String(at)}
            options={slots.map((id, i) => ({
              value: String(i),
              label: s.doc.getMaterial(id ?? '')?.name ?? `Slot ${i + 1}`,
            }))}
            onChange={(v) => setSlot(Number(v))}
          />
        </Row>
      )}
      <div class="film-buttons">
        <button
          type="button"
          class="btn primary"
          data-testid="surface-lay"
          disabled={!mesh}
          onClick={() => lay(kind)}
        >
          {mesh ? `Make ${mesh.name} of ${recipe.label.toLowerCase()}` : 'Choose an object'}
        </button>
      </div>
    </Panel>
  );
}

/** Everything of a place, or all there is, made of what suits it. */
function WholePlace({ s, style, wear }: Made) {
  const sets = listSets(s.doc);
  const active = s.state.$activeId.value;
  const o = active ? s.doc.getObject(active) : null;
  const options = [
    ...sets.map((x) => ({ value: x.root, label: x.name })),
    { value: EVERYTHING, label: 'Everything' },
    ...(o ? [{ value: o.id, label: `${o.name}, with its parts` }] : []),
  ];
  const [chosen, choose] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  // the place that is seen now, until another one is chosen
  const shot = followedShot(s.doc, s.state.$frame.value, shotPin(s.view).value);
  const here = shot && shotSets(s.doc.getFilm(), s.doc.getShotFilm(shot.id))?.[0];
  const on = options.find((x) => x.value === chosen) ?? options.find((x) => x.value === here) ?? options[0];
  return (
    <Panel title="A whole place" id="surface-all">
      <p class="hint">
        Every material gets what suits it: boards on floors, plaster on walls, knitting on sweaters. The
        colours stay.
      </p>
      <Row label="Dress">
        <SelectField value={on.value} testId="surface-on" options={options} onChange={choose} />
      </Row>
      <Row full>
        <Checkbox value={again} label="Also what has pictures already" onChange={setAgain} />
      </Row>
      <div class="film-buttons">
        <button
          type="button"
          class="btn"
          data-testid="surface-dress"
          onClick={() => void runLong(s, 'texture.dress', { on: on.value, style, wear, replace: again })}
        >
          Dress it
        </button>
      </div>
    </Panel>
  );
}

// ------------------------------------------------------------------ marks

const MARKS = ['TEXT', ...DECAL_SHAPES, ...(Object.keys(DECAL_STAINS) as DecalStain[])] as const;
type Mark = (typeof MARKS)[number];
const isStain = (m: Mark): m is DecalStain => m in DECAL_STAINS;

/** Letters, shapes, and what time leaves, put where the picture is clicked. */
function Marks({ s }: { s: ProjectSession }) {
  const [mark, setMark] = useState<Mark>('TEXT');
  const [text, setText] = useState('');
  const [color, setColor] = useState<string | null>(null);
  const [size, setSize] = useState(0.4);
  const [amount, setAmount] = useState(0.5);
  const [placing, setPlacing] = useState(false);
  const stain = isStain(mark) ? DECAL_STAINS[mark] : null;
  /** What lies on the whole object needs no place. */
  const all = !!stain && stain.where !== 'PATCH';
  const ready = mark !== 'TEXT' || !!text.trim();
  const put = (on: string, at?: number[]) =>
    void runLong(s, 'texture.decal', {
      on,
      mark,
      ...(at ? { at, size } : {}),
      ...(mark === 'TEXT' ? { text } : {}),
      ...(color ? { color } : {}),
      ...(stain ? { amount } : {}),
    });

  useEffect(() => {
    const engine = viewport.engine;
    if (!placing || !engine) return;
    const { canvas } = engine;
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const r = canvas.getBoundingClientRect();
      const hit = pickSurface(engine, e.clientX - r.left, e.clientY - r.top);
      if (!hit?.solid) return toast('There is no surface here');
      setPlacing(false);
      put(hit.id, hit.point.toArray());
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setPlacing(false);
    const host = canvas.parentElement ?? canvas;
    host.classList.add('surface-placing');
    host.addEventListener('pointerdown', down, { capture: true });
    window.addEventListener('keydown', key);
    return () => {
      host.classList.remove('surface-placing');
      host.removeEventListener('pointerdown', down, { capture: true });
      window.removeEventListener('keydown', key);
    };
  });

  const active = s.state.$activeId.value;
  const o = active ? s.doc.getObject(active) : null;
  return (
    <Panel title="Marks and wear" id="surface-marks" defaultOpen={false}>
      <Row label="Mark" title={stain?.note}>
        <SelectField
          value={mark}
          testId="surface-mark"
          options={MARKS.map((value) => ({ value, label: value === 'TEXT' ? 'Letters' : words(value) }))}
          onChange={(v) => {
            setMark(v);
            setColor(null);
          }}
        />
      </Row>
      {mark === 'TEXT' && (
        <Row label="Words">
          <TextField value={text} placeholder="The name of a boat" testId="surface-text" onChange={setText} />
        </Row>
      )}
      <Row label="Colour">
        <input
          type="color"
          value={color ?? stain?.color ?? '#ffffff'}
          aria-label="Colour of the mark"
          onInput={(e) => setColor(e.currentTarget.value)}
        />
      </Row>
      {!all && (
        <Row label="Height">
          <NumberField value={size} min={0.01} max={50} step={0.05} unit=" m" onChange={setSize} />
        </Row>
      )}
      {stain && (
        <Row label="How much">
          <NumberField value={amount} min={0} max={1} step={0.05} slider onChange={setAmount} />
        </Row>
      )}
      {stain && <p class="hint">{words(stain.note)}.</p>}
      <div class="film-buttons">
        {all ? (
          <button
            type="button"
            class="btn"
            disabled={!o}
            data-testid="surface-put"
            onClick={() => o && put(o.id)}
          >
            {o ? `Put it on ${o.name}` : 'Choose an object'}
          </button>
        ) : (
          <button
            type="button"
            class={`btn ${placing ? 'active' : ''}`}
            aria-pressed={placing}
            disabled={!ready}
            data-testid="surface-put"
            onClick={() => setPlacing(!placing)}
          >
            {placing ? 'Click where it goes' : 'Put it on with a click'}
          </button>
        )}
      </div>
    </Panel>
  );
}
