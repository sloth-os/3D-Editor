import { useMemo } from 'preact/hooks';
import {
  fixedBones,
  fixesOf,
  fixSpan,
  momentOf,
  movedMeshes,
  onlyLaid,
  partName,
  partWords,
  shotScene,
  shotShowing,
  strayOf,
  surfacesAsked,
  type ArmatureData,
  type ObjectData,
  type PoseFix,
} from '@3d-editor/core';
import { toast } from '../app/store';
import { backgroundRun } from '../editor/background/run';
import { sceneRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import { Checkbox, EnumButtons, NumberField, Panel, Row, SelectField, TextField } from '../ui/fields/fields';
import { Icon } from '../ui/icons';
import {
  chooseBar,
  chosenFix,
  fixBars,
  isChosen,
  removeBar,
  retimeBar,
  updateFix,
  type FixBar,
} from '../ui/time/fixes';
import { runPins, thingsNear } from '../ui/time/pins';
import { runLong } from './act';
import { partAtHand, partsSeen } from './fix-brush';
import { clearOnTop, fixAtHand, fixesAt, setFixHere } from './on-top';
import { chosenBones, posesOnTop } from './pose-actions';
import { poseStateOf, type SurfaceTool } from './pose-state';

/*
 * The part of the Pose panel for corrections on top of motion (docs/film-interface.md, "Corrections"): where the
 * next change goes, the list of those a figure has, and the numbers of the chosen one.
 */

const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;

/** Parts in words, as many as fit. */
function partsInWords(parts: readonly string[], most = 4): string {
  const words = parts.slice(0, most).map(partWords).join(', ');
  return parts.length > most ? `${words} and ${parts.length - most} more` : words;
}

export function Corrections({
  s,
  rig,
}: {
  s: ProjectSession;
  rig: { object: ObjectData; arm: ArmatureData };
}) {
  const arm = rig.object;
  const revision = sceneRevisionOf(s).value;
  const frame = Math.round(s.state.$frame.value * 1000) / 1000;
  const bars = useMemo(() => fixBars(s.doc, [arm.id]), [s, revision, arm.id]);
  const { moment, brush } = poseStateOf(s);
  const brushing = brush.value !== null;
  const onTop = brushing || posesOnTop(s, rig);
  const into = fixAtHand(s, arm, frame);
  const chosen = bars.find((b) => isChosen(s, b));
  const span = onTop && !into ? (moment.value ? momentOf(s.doc, frame) : fixSpan(s.doc, frame)) : null;
  return (
    <Panel title="Corrections" id="pose-fixes">
      {onTop ? (
        <>
          <Row label="Into" title="Where the next change of the pose goes">
            <SelectField
              value={into?.name ?? ''}
              testId="fix-into"
              options={[
                { value: '', label: 'A new one' },
                ...fixesAt(arm, frame).map((f) => ({ value: f.name, label: f.name })),
              ]}
              onChange={(name) => (chosenFix(s).value = name ? { arm: arm.id, name } : null)}
            />
          </Row>
          {span && (
            <Row label="Holds" title="How long a new one holds">
              <EnumButtons
                compact
                testId="fix-holds"
                value={moment.value ? 'MOMENT' : 'SHOT'}
                options={[
                  { value: 'SHOT', label: 'The shot' },
                  { value: 'MOMENT', label: 'A moment' },
                ]}
                onChange={(v) => (moment.value = v === 'MOMENT')}
              />
            </Row>
          )}
          <p class="hint">
            {span
              ? `${brushing ? 'Draw on the surface: what you do' : 'Change the pose: it'} lies on top of the motion in frames ${span.from} to ${span.until}.`
              : into && into.keys.length > 1
                ? `Set at several frames: a change counts at frame ${frame}, between them it goes over.`
                : 'A change counts at all its frames.'}
          </p>
        </>
      ) : (
        <p class="hint">
          Switch on <b>On top</b> to change finished motion for some frames and leave it as it is under that.
        </p>
      )}
      <Surface s={s} arm={arm} frame={frame} />
      {bars.length > 0 && (
        <div class="pin-list" data-testid="fixes">
          {bars.map((b) => (
            <FixItem key={b.id} s={s} bar={b} frame={frame} />
          ))}
        </div>
      )}
      {chosen && <ChosenFix s={s} rig={rig} bar={chosen} frame={frame} />}
    </Panel>
  );
}

const TOOLS: { value: SurfaceTool | 'NONE'; label: string; title: string }[] = [
  { value: 'NONE', label: 'Bones', title: 'No brush: bones are posed (Esc)' },
  {
    value: 'PUSH',
    label: 'Push',
    title: 'Pushes the surface out (P; with Ctrl in, with Shift it evens out)',
  },
  { value: 'GRAB', label: 'Grab', title: 'Takes the surface along (G)' },
  { value: 'SMOOTH', label: 'Smooth', title: 'Evens the surface out (O)' },
];
/** How far from the hips a thing may be to be one that clothes are laid over too (m). */
const BESIDE = 0.6;

/** Corrections of the surface: clothes laid over what comes through them, and brushes. */
function Surface({ s, arm, frame }: { s: ProjectSession; arm: ObjectData; frame: number }) {
  const { part, brush, brushSize, brushStrength, overThings } = poseStateOf(s);
  const revision = sceneRevisionOf(s).value;
  const seen = useMemo(() => partsSeen(s, arm.id, frame), [s, revision, arm.id, frame]);
  const now = seen.find((o) => o.id === part.value) ?? seen[0];
  if (!now) return null;
  const busy = backgroundRun.value !== null;
  return (
    <div class="fix-surface" data-testid="fix-surface">
      <Row label="Surface of" title="The part of the figure whose surface is corrected">
        <SelectField
          value={now.id}
          testId="fix-part"
          options={seen.map((o) => ({ value: o.id, label: partName(o) }))}
          onChange={(id) => (part.value = id)}
        />
      </Row>
      <div class="fix-frames">
        <button
          type="button"
          class="btn"
          disabled={busy}
          title={`Lays ${partName(now)} over what comes through it, at all frames round this one where something does`}
          data-testid="fix-lay"
          onClick={() => void layOver(s, arm, frame)}
        >
          Lay over the body
        </button>
        <Checkbox
          value={overThings.value}
          label="and things beside it"
          testId="fix-over-things"
          onChange={(v) => (overThings.value = v)}
        />
      </div>
      <Row label="Brush" title="Works on the surface by hand, in the viewport">
        <EnumButtons
          compact
          testId="fix-brush"
          value={brush.value ?? 'NONE'}
          options={TOOLS}
          onChange={(v) => (brush.value = v === 'NONE' ? null : v)}
        />
      </Row>
      {brush.value && (
        <Row label="Size, strength" title="F and Shift+F over the viewport; [ and ] for the size">
          <div class="stage-pair">
            <NumberField
              value={Math.round(brushSize.value)}
              integer
              min={4}
              max={300}
              unit="px"
              testId="fix-brush-size"
              onChange={(v) => (brushSize.value = v)}
            />
            <NumberField
              value={brushStrength.value}
              min={0.01}
              max={1}
              step={0.05}
              precision={2}
              testId="fix-brush-strength"
              onChange={(v) => (brushStrength.value = v)}
            />
          </div>
        </Row>
      )}
    </div>
  );
}

/** Lays the chosen garment over what comes through it round this frame; one laid before is laid anew. */
async function layOver(s: ProjectSession, arm: ObjectData, frame: number): Promise<void> {
  const state = poseStateOf(s);
  const garment = partAtHand(s, arm.id, frame);
  if (!garment) return;
  const had = fixAtHand(s, arm, frame);
  // (what was done to it by hand stays: then it is laid over that, in a correction of its own)
  const again = had && onlyLaid(had, garment);
  // (only what the shot shows)
  const view = shotScene(s.doc, shotShowing(s.doc, frame)?.id);
  const seen = (id: string) => {
    const o = s.doc.getObject(id)!;
    return !(view?.hidden(o) ?? o).hide_render;
  };
  const beside = state.overThings.peek()
    ? thingsNear(s.doc, arm.id, 'hips', frame, BESIDE).filter((t) => seen(t.id))
    : [];
  const r = await runLong(s, 'anim.fix_surface', {
    object: arm.id,
    part: garment.id,
    frame,
    cover: true,
    ...(again ? { name: had.name } : {}),
    ...(beside.length ? { clear_of: beside.map((t) => t.id) } : {}),
  });
  const told = r?.ok ? (r.result as Laid) : null;
  if (!told?.fix || !told.came_through) return;
  chosenFix(s).value = { arm: arm.id, name: told.fix.name };
  const deep = Math.round(told.came_through.most_m * 1000) / 10;
  toast(
    `${told.part} lies over it in frames ${told.fix.from} to ${told.fix.until}: up to ${deep} cm came through`,
  );
}

interface Laid {
  part: string;
  fix: { name: string; from: number; until: number } | null;
  came_through?: { most_m: number };
}

/** The meshes whose surface a correction changes, by name. */
const partsOf = (s: ProjectSession, arm: ObjectData, fix: PoseFix): string[] =>
  movedMeshes(s.doc, arm.id)
    .filter((o) => surfacesAsked([fix], o.surfaces).size)
    .map(partName);

/** One correction in the list: its name, its frames, whether it counts, the cross. */
function FixItem({ s, bar, frame }: { s: ProjectSession; bar: FixBar; frame: number }) {
  const { fix } = bar;
  const off = !!fix.mute;
  return (
    <div
      class={`pin-item fix-item ${isChosen(s, bar) ? 'on' : ''} ${off ? 'off' : ''}`}
      data-testid={`fix-item-${fix.id}`}
    >
      <button
        type="button"
        class="pin-pick"
        title={`${fix.name}: go to it`}
        data-testid={`fix-pick-${fix.id}`}
        onClick={() => {
          chooseBar(s, bar);
          if (frame < bar.from || frame > bar.until) s.state.frame = Math.round(fix.keys[0].frame);
        }}
      >
        {fix.name}
      </button>
      <NumberField
        value={bar.from}
        integer
        max={bar.until}
        testId={`fix-from-${fix.id}`}
        title="From this frame"
        onChange={(v, done) => done && retimeBar(bar, { from: v, until: bar.until })}
      />
      <NumberField
        value={bar.until}
        integer
        min={bar.from}
        testId={`fix-to-${fix.id}`}
        title="To this frame"
        onChange={(v, done) => done && retimeBar(bar, { from: bar.from, until: v })}
      />
      <button
        type="button"
        class="btn flat icon"
        aria-pressed={!off}
        aria-label={`Show ${fix.name}`}
        title={off ? 'Left out: click to see it again' : 'Leave it out, to see the motion without it'}
        data-testid={`fix-mute-${fix.id}`}
        onClick={() => updateFix(bar, { mute: !off })}
      >
        <Icon name={off ? 'eyeOff' : 'eye'} size={13} />
      </button>
      <button
        type="button"
        class="btn flat icon"
        aria-label={`Take out ${fix.name}`}
        title="Take it out"
        data-testid={`fix-drop-${fix.id}`}
        onClick={() => removeBar(s, bar)}
      >
        <Icon name="close" size={12} />
      </button>
    </div>
  );
}

/** The chosen correction in numbers. */
function ChosenFix(p: {
  s: ProjectSession;
  rig: { object: ObjectData; arm: ArmatureData };
  bar: FixBar;
  frame: number;
}) {
  const { s, rig, bar, frame } = p;
  const { fix } = bar;
  const arm = rig.object;
  const { trying, bones } = poseStateOf(s);
  const revision = sceneRevisionOf(s).value;
  const stray = useMemo(() => strayOf(s.doc, s.doc.getObject(arm.id)!, fix), [s, revision, arm.id, fix]);
  const all = fixedBones(fix);
  const about = [...partsOf(s, arm, fix), ...(all.length ? [partsInWords(all)] : [])];
  const some = bones.value.length ? chosenBones(s, rig).filter((b) => all.includes(b)) : [];
  const here = fix.keys.some((k) => near(k.frame, frame));
  const holds = fixAtHand(s, arm, frame) !== null;
  const shownAs = (amount: number): readonly PoseFix[] =>
    fixesOf(arm).map((f) => (f.id === fix.id ? { ...f, amount } : f));
  return (
    <div class="fix-chosen" data-testid="fix-chosen">
      <Row label="Amount" title="How much of it counts">
        <NumberField
          value={fix.amount ?? 1}
          min={0}
          max={2}
          step={0.05}
          precision={2}
          slider
          testId="fix-amount"
          onChange={(v, done) => {
            trying.value = done ? null : { object: arm.id, fixes: shownAs(v) };
            if (done && v !== (fix.amount ?? 1)) updateFix(bar, { amount: v });
          }}
        />
      </Row>
      <Row
        label="Comes, goes"
        title="Frames it takes to come before its first and to go after its last frame"
      >
        <div class="stage-pair">
          <NumberField
            value={fix.ease_in}
            integer
            min={0}
            max={1000}
            testId="fix-ease-in"
            onChange={(v, done) => done && updateFix(bar, { ease_in: v })}
          />
          <NumberField
            value={fix.ease_out}
            integer
            min={0}
            max={1000}
            testId="fix-ease-out"
            onChange={(v, done) => done && updateFix(bar, { ease_out: v })}
          />
        </div>
      </Row>
      <Row label="Name">
        <TextField
          value={fix.name}
          testId="fix-name"
          onChange={(v) => {
            const name = v.trim();
            if (name && name !== fix.name && updateFix(bar, { rename: name }))
              chosenFix(s).value = { arm: arm.id, name };
          }}
        />
      </Row>
      <Row
        label="Set at"
        title="The frames at which it was set: between them it goes over from one to the next"
      >
        <div class="fix-frames">
          {fix.keys.slice(0, 24).map((k) => (
            <button
              key={k.frame}
              type="button"
              class={`btn ${near(k.frame, frame) ? 'active' : ''}`}
              title="Go to this frame"
              data-testid={`fix-set-${k.frame}`}
              onClick={() => (s.state.frame = k.frame)}
            >
              {k.frame}
            </button>
          ))}
          {here && fix.keys.length > 1 ? (
            <button
              type="button"
              class="btn flat icon"
              aria-label={`Not set at frame ${frame} any more`}
              title="Not here any more (Alt+I)"
              data-testid="fix-unset"
              onClick={() => runPins('anim.fix_remove', { object: arm.id, fixes: [fix.name], frame })}
            >
              <Icon name="close" size={12} />
            </button>
          ) : (
            <button
              type="button"
              class="btn"
              disabled={here || !holds}
              title={
                here
                  ? 'Go to another frame to set it there too'
                  : 'From here on it can be changed at this frame alone (I)'
              }
              data-testid="fix-set-here"
              onClick={() => setFixHere(s, arm, frame)}
            >
              <Icon name="key" size={12} /> Set here
            </button>
          )}
        </div>
      </Row>
      {about.length > 0 && <p class="hint">{`About ${about.join(', ')}`}</p>}
      {some.length > 0 && some.length < all.length && (
        <button
          type="button"
          class="btn"
          data-testid="fix-clear-bones"
          disabled={!holds}
          title="Takes back what it does to the chosen bones, and leaves the others"
          onClick={() => clearOnTop(s, arm, some, 'all', frame)}
        >
          Without {partsInWords(some, 2)}
        </button>
      )}
      {stray && (
        <p class="hint warn" data-testid="fix-astray">
          {`The motion under it is another one than when it was made: at frame ${stray.frame} ${partWords(
            stray.bone,
          )} is turned ${Math.round(stray.degrees)}° from how it was. Look whether it still fits.`}
        </p>
      )}
    </div>
  );
}
