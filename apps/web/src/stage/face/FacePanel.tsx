import { useMemo, useRef, useState } from 'preact/hooks';
import {
  EXPRESSIONS,
  EXPRESSION_NAMES,
  FACE_CONTROLS,
  FACE_CONTROL_NAMES,
  FaceTimeline,
  eventEnd,
  expressionValues,
  faceEvents,
  type ExpressionName,
  type FaceEvent,
} from '@3d-editor/core';
import { run } from '../act';
import { shownFrame } from '../../editor/shown-frame';
import { runTogether } from '../../film/edit/actions';
import { filmRevisionOf, sceneRevisionOf } from '../../project/revisions';
import type { ProjectSession } from '../../project/session';
import { Checkbox, Panel, Row, SelectField } from '../../ui/fields/fields';
import { Icon } from '../../ui/icons';
import type { PanelProps } from '../../ui/panels';
import { followedShot, shotPin } from '../../viewport/follow-shots';
import { actorOf, actorsIn, hasFace, lookOf, type ActorRow } from '../creator/draft';
import { StudioView } from '../studio/StudioPicture';
import { Dial, Tile, inWords } from '../studio/parts';
import type { PersonLook } from '../studio/protocol';
import { FACE_PARTS, FACE_POINTS, dragFace, type FacePoint } from './face-map';
import '../stage.css';
import '../look/look.css';
import '../creator/creator.css';
import './face.css';

/*
 * The Face panel (docs/film-interface.md, "The face"): a character's own face drawn close, to be pulled into
 * shape or given one of the expressions; both are keyed at the current frame. Under it what keeps a face
 * alive, what it says, and the list of what it does.
 */

const names = FACE_CONTROL_NAMES.flatMap((n) => (FACE_CONTROLS[n].sided ? [`${n}.L`, `${n}.R`] : [n]));

export function FacePanel({ s }: PanelProps) {
  void sceneRevisionOf(s).value;
  void filmRevisionOf(s).value;
  const people = actorsIn(s.doc).filter(hasFace);
  const active = actorOf(s.doc, s.state.$activeId.value);
  const last = useRef<string | null>(null);
  if (active && hasFace(active)) last.current = active.id;
  const who = people.find((p) => p.id === last.current) ?? people[0];
  if (!who)
    return (
      <div class="stage-panel" data-testid="face-panel">
        <p class="stage-empty">Nobody here has a face yet: make a character in the Creator tab.</p>
      </div>
    );
  return (
    <div class="stage-panel face-panel" data-testid="face-panel">
      <div class="stage-title">
        <SelectField
          testId="face-who"
          title="Whose face"
          value={who.id}
          options={people.map((p) => ({ value: p.id, label: p.name }))}
          onChange={(id) => {
            last.current = id;
            s.state.selectedIds = [id];
            s.state.activeId = id;
          }}
        />
      </div>
      <Acting key={who.id} s={s} who={who} />
    </div>
  );
}

function Acting({ s, who }: { s: ProjectSession; who: ActorRow }) {
  const look = lookOf(s.doc, who)!;
  // a figure from another program does what its blend shapes and bones are there for
  const lacks = new Set(who.model?.lacks);
  const can = (control: string) => !lacks.has(control.replace(/\.[LR]$/, ''));
  const frame = shownFrame(s);
  const text = s.doc.getObject(who.id)?.custom_props?.film_face;
  const events = useMemo(() => faceEvents(s.doc.getObject(who.id)), [text, who.id]);
  const line = useMemo(() => new FaceTimeline(events), [events]);
  const [strength, setStrength] = useState(1);
  const [tried, setTried] = useState<ExpressionName | null>(null);
  /** What has been pulled and is not keyed yet, and the frame it was pulled at. */
  const [pulled, setPulled] = useState<{ frame: number; values: Record<string, number> } | null>(null);
  const [both, setBoth] = useState(true);
  const mine = pulled?.frame === frame ? pulled.values : null;
  const now = Object.fromEntries(
    names.map((n) => [n, Math.round(line.at(n, frame) * 100) / 100]).filter(([, v]) => v),
  ) as Record<string, number>;
  const shown = tried ? Object.fromEntries(expressionValues(tried, strength)) : { ...now, ...mine };
  const pull = (values: Record<string, number>) => setPulled({ frame, values: { ...mine, ...values } });
  const key = (values = mine) => {
    if (values && run('character.face_key', { character: who.id, controls: values, frame })) setPulled(null);
  };
  const express = (expression: ExpressionName) => {
    setPulled(null);
    setTried(null);
    run('character.expression', { character: who.id, expression, amount: strength, frame });
  };
  return (
    <>
      <FaceMap look={look} can={can} values={shown} both={both} onPull={pull} />
      <div class="face-do">
        <Checkbox value={both} onChange={setBoth} label="Both sides" testId="face-both" />
        <button
          type="button"
          class="btn"
          disabled={!mine}
          data-testid="face-drop"
          onClick={() => setPulled(null)}
        >
          Let go
        </button>
        <button
          type="button"
          class="btn primary"
          disabled={!mine}
          data-testid="face-key"
          title="The face has these values at this frame, and leaves what it did a quarter second before"
          onClick={() => key()}
        >
          Key at {Math.round(frame)}
        </button>
      </div>
      <Panel title="Expressions" id="face-expressions">
        <div class="look-tiles face-tiles" data-testid="face-expressions">
          {EXPRESSION_NAMES.filter((n) => [...expressionValues(n, 1).keys()].some(can)).map((n) => (
            <Tile
              key={n}
              label={inWords(n)}
              title={EXPRESSIONS[n].about}
              testId={`face-expression-${n}`}
              onClick={() => express(n)}
              onPointerEnter={(e) => e.pointerType === 'mouse' && setTried(n)}
              onPointerLeave={() => setTried(null)}
            >
              <StudioView
                wish={{ kind: 'person', ...look, view: 'face', turn: 12, expression: n }}
                width={84}
                height={84}
                label={inWords(n)}
              />
            </Tile>
          ))}
        </div>
        <Dial
          label="Strength"
          title="0.4 a hint, 1 plain, 1.3 overdone"
          value={strength}
          min={0}
          max={1.3}
          testId="face-strength"
          onChange={setStrength}
        />
      </Panel>
      <Life s={s} who={who} frame={frame} />
      {FACE_PARTS.filter((part) => part.controls.some(can)).map((part) => (
        <Panel key={part.title} title={part.title} id={`face-${part.title}`} defaultOpen={false}>
          {part.controls.filter(can).flatMap((c) => {
            const f = FACE_CONTROLS[c];
            const each = f.sided ? (both ? ['.L'] : ['.L', '.R']) : [''];
            return each.map((side) => (
              <Dial
                key={c + side}
                label={`${inWords(c)}${f.sided && !both ? (side === '.L' ? ', its left' : ', its right') : ''}`}
                title={f.about}
                value={shown[c + side] ?? 0}
                min={f.min}
                max={1}
                testId={`face-${c}${side.replace('.', '-')}`}
                onChange={(v) => pull(f.sided && both ? { [`${c}.L`]: v, [`${c}.R`]: v } : { [c + side]: v })}
              />
            ));
          })}
        </Panel>
      ))}
      <Events s={s} who={who} events={events} frame={frame} />
    </>
  );
}

// ------------------------------------------------------------------ the picture to pull at

function FaceMap(p: {
  look: PersonLook;
  can: (control: string) => boolean;
  values: Record<string, number>;
  both: boolean;
  onPull: (values: Record<string, number>) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    point: FacePoint;
    side: 'L' | 'R' | null;
    x: number;
    y: number;
    from: Record<string, number>;
  } | null>(null);
  const [held, setHeld] = useState('');
  const [places, setPlaces] = useState<Record<string, [number, number]>>({});
  const controls = Object.fromEntries(Object.entries(p.values).filter(([, v]) => v));
  const points = FACE_POINTS.filter((x) =>
    [x.up, x.down, x.out, x.into].some((way) => way && p.can(way.control)),
  ).flatMap((point) => (point.sided ? (['L', 'R'] as const) : [null]).map((side) => ({ point, side })));
  return (
    <div class="creator-stays">
      <div class="face-map creator-picture" ref={box} data-testid="face-map">
        <StudioView
          wish={{
            kind: 'person',
            ...p.look,
            view: 'face',
            turn: 0,
            ...(Object.keys(controls).length ? { controls } : { expression: 'neutral' }),
          }}
          width={300}
          height={300}
          first
          label="The face at this frame"
          onDrawn={(d) => d.places && setPlaces(d.places)}
        />
        {points.map(({ point, side }) => {
          const id = side ? `${point.id}.${side}` : point.id;
          const at = places[id];
          if (!at) return null;
          return (
            <button
              key={id}
              type="button"
              class={`face-point ${held === id ? 'held' : ''}`}
              title={point.label}
              aria-label={`${point.label}${side ? (side === 'L' ? ' (its left)' : ' (its right)') : ''}`}
              data-testid={`face-point-${point.id}${side ? `-${side}` : ''}`}
              style={{ left: `${at[0] * 100}%`, top: `${at[1] * 100}%` }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { point, side, x: e.clientX, y: e.clientY, from: { ...p.values } };
                setHeld(id);
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                const width = box.current?.getBoundingClientRect().width;
                if (!d || !width) return;
                p.onPull(
                  dragFace(
                    d.point,
                    d.side,
                    p.both,
                    d.from,
                    (e.clientX - d.x) / width,
                    (e.clientY - d.y) / width,
                  ),
                );
              }}
              onPointerUp={() => {
                drag.current = null;
                setHeld('');
              }}
              onPointerCancel={() => {
                drag.current = null;
                setHeld('');
              }}
              onKeyDown={(e) => {
                const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[
                  e.key
                ];
                if (!step) return;
                e.preventDefault();
                e.stopPropagation();
                p.onPull(dragFace(point, side, p.both, p.values, step[0] * 0.013, step[1] * 0.013));
              }}
            />
          );
        })}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ eyes, life, speech

function Life({ s, who, frame }: { s: ProjectSession; who: ActorRow; frame: number }) {
  const [at, setAt] = useState('');
  const [line, setLine] = useState('');
  const { doc } = s;
  const character = who.id;
  const others = [
    ...actorsIn(doc).filter((a) => a.id !== who.id),
    // what is selected besides, a thing to look at
    ...s.state.$selectedIds.value
      .map((id) => doc.getObject(id))
      .filter((o) => o && !actorOf(doc, o.id))
      .map((o) => ({ id: o!.id, name: o!.name })),
  ];
  const shot = followedShot(doc, frame, shotPin(s.view).value);
  const range = shot ? { from: shot.frame_start, to: shot.frame_end } : {};
  const role = doc.getFilm().cast.find((r) => r.actor === who.id);
  const spoken = doc
    .listStrips()
    .map((strip) => ({ strip, sound: strip.sound ? doc.getSound(strip.sound) : null }))
    .filter((x) => x.sound?.speech)
    .map((x) => ({ id: x.strip.id, speaker: x.sound!.speech!.speaker, text: x.sound!.speech!.text }));
  const own = role ? spoken.filter((x) => x.speaker.toUpperCase() === role.name) : [];
  const lines = own.length ? own : spoken;
  const chosen = lines.find((l) => l.id === line) ?? lines[0];
  return (
    <Panel title="Eyes, life and lines" id="face-life">
      <Row label="Looks at">
        <div class="face-row">
          <SelectField
            value={at}
            testId="face-look-target"
            options={[
              { value: '', label: 'The camera' },
              ...others.map((o) => ({ value: o.id, label: o.name })),
              { value: '-', label: 'Straight ahead' },
            ]}
            onChange={setAt}
          />
          <button
            type="button"
            class="btn"
            data-testid="face-look"
            title="The eyes jump there at this frame, the head follows"
            onClick={() =>
              run('character.look_at', {
                character,
                from: frame,
                ...(at === '-' ? {} : at ? { target: at } : { camera: true }),
              })
            }
          >
            Look
          </button>
        </div>
      </Row>
      <Row label="Lids">
        <div class="stage-buttons">
          <button
            type="button"
            class="btn"
            data-testid="face-blink"
            onClick={() => run('character.blink', { character, frame })}
          >
            Blink
          </button>
          <button
            type="button"
            class="btn"
            onClick={() => run('character.blink', { character, frame, side: 'left', shut: 3 })}
          >
            Wink
          </button>
          <button
            type="button"
            class="btn"
            title="A long, heavy closing"
            onClick={() => run('character.blink', { character, frame, slow: 2.5, shut: 2 })}
          >
            Sleepy
          </button>
        </div>
      </Row>
      <Row label="Alive" title="Blinks, darts of the eyes, breath and a little sway under all else it does">
        <div class="stage-buttons">
          <button
            type="button"
            class="btn"
            data-testid="face-idle"
            onClick={() => run('character.idle', { character })}
          >
            In the whole film
          </button>
          {shot && (
            <button
              type="button"
              class="btn"
              onClick={() =>
                run('character.idle', { character, ...range, breath: 1.4, darts: 1.4, blinks: 22 })
              }
              title="Quicker breath and eyes from the first to the last frame of this shot"
            >
              Uneasy in {shot.name}
            </button>
          )}
        </div>
      </Row>
      <Row label="Says" title="The mouth moves with a line that is spoken in the film">
        {chosen ? (
          <div class="face-row">
            <SelectField
              value={chosen.id}
              testId="face-line"
              options={lines.map((l) => ({ value: l.id, label: `${l.speaker}: ${l.text}`.slice(0, 80) }))}
              onChange={setLine}
            />
            <button
              type="button"
              class="btn"
              data-testid="face-lipsync"
              onClick={() => run('character.lipsync', { character, strip: chosen.id })}
            >
              Say it
            </button>
          </div>
        ) : (
          <span class="hint">No line is spoken yet: Speech, in the Story step</span>
        )}
      </Row>
      {own.length > 1 && (
        <Row label="">
          <button
            type="button"
            class="btn"
            data-testid="face-lipsync-all"
            onClick={() =>
              runTogether(
                s,
                own.map((l) => ['character.lipsync', { character, strip: l.id }] as const),
              )
            }
          >
            All {own.length} lines of {who.name}
          </button>
        </Row>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------------ what the face does

function wordsOf(e: FaceEvent): string {
  switch (e.type) {
    case 'expression':
      return inWords(e.name);
    case 'key':
      return `Pulled: ${Object.keys(e.values)
        .map((k) => inWords(k.replace(/\.[LR]$/, '')))
        .filter((x, i, all) => all.indexOf(x) === i)
        .slice(0, 3)
        .join(', ')}`;
    case 'blink':
      return e.side ? 'Winks' : 'Blinks';
    case 'speech':
      return 'Speaks';
    case 'idle':
      return 'Alive';
  }
}

function Events(p: { s: ProjectSession; who: ActorRow; events: readonly FaceEvent[]; frame: number }) {
  if (!p.events.length) return null;
  const sorted = [...p.events].sort((a, b) => a.frame - b.frame);
  return (
    <Panel title={`What it does (${sorted.length})`} id="face-events">
      <ul class="sets-spots face-events">
        {sorted.slice(0, 200).map((e, i) => {
          const end = Math.round(eventEnd(e));
          return (
            <li key={i} class={p.frame >= e.frame && p.frame <= end ? 'now' : ''}>
              <button
                type="button"
                class="face-event"
                title="Go to its frame"
                onClick={() => (p.s.state.frame = Math.round(e.frame))}
              >
                <b>{Math.round(e.frame)}</b> {wordsOf(e)}
              </button>
              <button
                type="button"
                class="btn icon"
                aria-label={`Take out: ${wordsOf(e)} at ${Math.round(e.frame)}`}
                title="Take it out"
                onClick={() =>
                  run('character.face_clear', {
                    character: p.who.id,
                    from: Math.floor(e.frame),
                    to: Math.ceil(e.frame),
                    kinds: [e.type],
                  })
                }
              >
                <Icon name="close" size={11} />
              </button>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
