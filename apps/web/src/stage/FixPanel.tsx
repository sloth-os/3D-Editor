import { useMemo } from 'preact/hooks';
import {
  fixedBones,
  fixesOf,
  fixSpan,
  momentOf,
  partWords,
  strayOf,
  type ArmatureData,
  type ObjectData,
  type PoseFix,
} from '@3d-editor/core';
import { sceneRevisionOf } from '../project/revisions';
import type { ProjectSession } from '../project/session';
import { EnumButtons, NumberField, Panel, Row, SelectField, TextField } from '../ui/fields/fields';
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
import { runPins } from '../ui/time/pins';
import { clearOnTop, fixAtHand, fixesAt, setFixHere } from './on-top';
import { chosenBones, posesOnTop } from './pose-actions';
import { poseStateOf } from './pose-state';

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
  const onTop = posesOnTop(s, rig);
  const { moment } = poseStateOf(s);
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
              ? `Change the pose: it lies on top of the motion in frames ${span.from} to ${span.until}.`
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
      <p class="hint">{`About ${partsInWords(all)}`}</p>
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
