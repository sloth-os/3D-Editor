import { useState } from 'preact/hooks';
import type { CutMedia, FilmTextKind } from '@3d-editor/core';
import { runResult } from '../../editor/editor';
import { downloadBytes } from '../../io/import-export';
import { Checkbox, EnumButtons, Panel, Row, SelectField } from '../../ui/fields/fields';

/* The film as the text of a file for other programs and for people (`film.export_text`). */

const KINDS: readonly { value: FilmTextKind; label: string }[] = [
  { value: 'EDL', label: 'Cut list (EDL), every program' },
  { value: 'OTIO', label: 'Cut (OpenTimelineIO)' },
  { value: 'FCPXML', label: 'Cut (Final Cut Pro, Resolve)' },
  { value: 'SHOT_LIST', label: 'Shot list to read' },
  { value: 'SHOT_LIST_CSV', label: 'Shot list as a table (CSV)' },
  { value: 'BREAKDOWN', label: 'Breakdown to read' },
  { value: 'BREAKDOWN_CSV', label: 'Breakdown as a table (CSV)' },
  { value: 'FOUNTAIN', label: 'Script (Fountain)' },
  { value: 'SRT', label: 'Subtitles (SRT)' },
  { value: 'VTT', label: 'Subtitles (VTT)' },
  { value: 'CREDITS', label: 'Credits' },
];
const isCut = (k: FilmTextKind): boolean => k === 'EDL' || k === 'OTIO' || k === 'FCPXML';

export function TextFiles() {
  const [what, setWhat] = useState<FilmTextKind>('EDL');
  const [media, setMedia] = useState<CutMedia>('FILM');
  const [sounds, setSounds] = useState(true);
  const save = () => {
    const r = runResult(
      'film.export_text',
      { what, ...(isCut(what) ? { media } : {}), ...(what === 'OTIO' ? { sounds } : {}) },
      'ui',
    );
    if (!r?.ok) return;
    const { name, text } = r.result as { name: string; text: string };
    downloadBytes(new TextEncoder().encode(text), name, 'text/plain;charset=utf-8');
  };
  return (
    <Panel title="For other programs" id="deliver-text" defaultOpen={false}>
      <Row label="File">
        <SelectField value={what} testId="film-text-kind" options={[...KINDS]} onChange={setWhat} />
      </Row>
      {isCut(what) && (
        <Row label="Pictures" title="What the clips of the cut are">
          <EnumButtons
            value={media}
            testId="film-text-media"
            options={[
              { value: 'FILM', label: 'The film file' },
              { value: 'SHOTS', label: 'A file a shot' },
            ]}
            onChange={setMedia}
            compact
          />
        </Row>
      )}
      {what === 'OTIO' && (
        <Row full>
          <Checkbox value={sounds} label="With every sound as a clip" onChange={setSounds} />
        </Row>
      )}
      <div class="film-buttons">
        <button type="button" class="btn" data-testid="film-text-save" onClick={save}>
          Save the file
        </button>
      </div>
    </Panel>
  );
}
