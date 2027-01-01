import { useRef, useState } from 'preact/hooks';
import { EXPRESSION_NAMES } from '@3d-editor/core';
import { EnumButtons, SelectField } from '../../ui/fields/fields';
import { StudioView } from '../studio/StudioPicture';
import { wordOptions } from '../studio/parts';
import type { PersonLook, PersonView, StudioPicture } from '../studio/protocol';
import './creator.css';

/* The picture of the Creator: who is being made or looked at, drawn with the film's renderer. */

const VIEWS: { value: PersonView; label: string }[] = [
  { value: 'body', label: 'Whole' },
  { value: 'bust', label: 'Bust' },
  { value: 'face', label: 'Face' },
];

/** Somebody to be turned round, looked at from near and given a face for a try. */
export function Preview({ look, onDrawn }: { look: PersonLook; onDrawn?: (picture: StudioPicture) => void }) {
  const [view, setView] = useState<PersonView>('body');
  const [turn, setTurn] = useState(20);
  const [feels, setFeels] = useState('neutral');
  const drag = useRef<{ x: number; turn: number } | null>(null);
  return (
    <div class="creator-seen">
      <div
        class="creator-picture"
        data-testid="creator-preview"
        title="Drag to turn"
        style={{ '--aspect': view === 'body' ? 0.86 : 1.08 }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, turn };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          // in steps of 15°: a picture seen once comes back at once
          if (d) setTurn(Math.round((d.turn - (e.clientX - d.x) * 0.9) / 15) * 15 + 5);
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <StudioView
          wish={{
            kind: 'person',
            ...look,
            view,
            turn: ((((turn + 180) % 360) + 360) % 360) - 180,
            ...(feels !== 'neutral' ? { expression: feels } : {}),
          }}
          width={view === 'body' ? 292 : 324}
          height={view === 'body' ? 340 : 300}
          wait={200}
          first
          label="The character as it will be"
          onDrawn={onDrawn}
        />
      </div>
      <div class="creator-view">
        <EnumButtons compact testId="creator-view" value={view} options={VIEWS} onChange={setView} />
        <SelectField
          testId="creator-feels"
          title="Try its face: this is not kept"
          value={feels}
          options={wordOptions(EXPRESSION_NAMES)}
          onChange={(v) => {
            setFeels(v);
            if (view === 'body') setView('face');
          }}
        />
      </div>
    </div>
  );
}
