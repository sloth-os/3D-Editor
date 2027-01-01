import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  Holdings,
  listSets,
  listThings,
  parseFountain,
  readProjectCard,
  scriptScenes,
  THING_KINDS,
  thingsAround,
  thingsOf,
  type LibraryItem,
  type Thing,
  type ThingKind,
} from '@3d-editor/core';
import { closeDialog, openDialog, session, toast } from '../app/store';
import { listProjects, type ProjectListEntry } from '../project/manager';
import type { ProjectSession } from '../project/session';
import { Modal } from '../ui/dialogs/Dialogs';
import { Checkbox, SelectField } from '../ui/fields/fields';
import { Icon } from '../ui/icons';
import { append, openFileAsProject, painted } from './bring';
import { dayOf, KIND_ICONS, KIND_LABELS, splitTags } from './labels';
import { changeShelf, refreshShelf, shelf, shelfState } from './shelf';
import { fileSource, projectSource, type Source } from './sources';
import './library.css';

/*
 * The windows of the library: Save to Library, Append, what to do with a project file, and an item's name and tags.
 */

export type LibraryDialogProps =
  | { view: 'save'; replace?: LibraryItem }
  | { view: 'append'; file?: File }
  | { view: 'open'; file: File }
  | { view: 'item'; item: LibraryItem };

export function LibraryDialog(p: LibraryDialogProps) {
  const s = session.value;
  switch (p.view) {
    case 'save':
      return s && <SaveDialog s={s} replace={p.replace} />;
    case 'append':
      return s && <AppendDialog s={s} file={p.file} />;
    case 'open':
      return <OpenDialog key={p.file.name} file={p.file} />;
    case 'item':
      return <ItemDialog item={p.item} />;
  }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What a window is doing, and what came in its way. */
function useWork(): {
  doing: string | null;
  error: string | null;
  work: (what: string, run: () => Promise<void>) => void;
} {
  const [doing, setDoing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = useRef(true);
  useEffect(() => () => void (open.current = false), []);
  return {
    doing,
    error,
    work: (what, run) => {
      setDoing(what);
      setError(null);
      run()
        .catch((err: unknown) => {
          // (a window that was closed meanwhile says it all the same)
          if (open.current) setError(messageOf(err));
          else toast(messageOf(err), 'error', 6000);
        })
        .finally(() => open.current && setDoing(null));
    },
  };
}

function Field(p: { label: string; children: ComponentChildren }) {
  return (
    <label class="field">
      {p.label}
      {p.children}
    </label>
  );
}

const ErrorLine = ({ text }: { text: string | null }) =>
  text ? (
    <div class="error-text" role="alert" data-testid="library-dialog-error">
      {text}
    </div>
  ) : null;

const label = (t: Thing): string => `${KIND_LABELS[t.kind][0]}: ${t.name}`;
const alike = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

// ------------------------------------------------------------------ save to library

const ALL = '*';

function SaveDialog({ s, replace }: { s: ProjectSession; replace?: LibraryItem }) {
  const holdings = useMemo(() => new Holdings(s.doc), []);
  const near = useMemo(() => {
    const id = s.state.activeId ?? s.state.selectedIds[0];
    return id ? thingsAround(s.doc, id, holdings) : [];
  }, []);
  const [every, setEvery] = useState<Thing[] | null>(null);
  const things = every ?? near;
  const [id, setId] = useState((near.find((t) => t.kind === replace?.kind) ?? near[0])?.id ?? '');
  const thing = things.find((t) => t.id === id);
  const [name, setName] = useState(replace?.name ?? thing?.name ?? '');
  const [named, setNamed] = useState(!!replace);
  const [tags, setTags] = useState(replace?.tags.join(', ') ?? '');
  const [over, setOver] = useState(!!replace);
  const [kept, setKept] = useState<{ item: LibraryItem; picture: string | null } | null>(null);
  const { doing, error, work } = useWork();
  useEffect(() => void refreshShelf(3000), []);
  const was = shelfState.value.items?.find((i) => i.kind === thing?.kind && alike(i.name, name));

  const choose = (next: string) => {
    let list = things;
    if (next === ALL) {
      list = listThings(s.doc, holdings);
      setEvery(list);
      next = list.some((t) => t.id === id) ? id : (list[0]?.id ?? '');
    }
    setId(next);
    if (!named) setName(list.find((t) => t.id === next)?.name ?? '');
  };
  const save = () =>
    work('Saving…', async () => {
      const { item, warnings } = await changeShelf((l) =>
        l.save(s, { thing: id, name: name.trim(), tags: splitTags(tags), replace: !!was && over }),
      );
      for (const w of warnings) toast(w, 'warning');
      setKept({ item, picture: await shelf().picture(item) });
    });

  if (kept)
    return (
      <Modal
        title="Save to Library"
        width="min(420px, 96vw)"
        testId="library-saved"
        footer={
          <button class="btn primary" data-testid="library-saved-close" onClick={closeDialog}>
            Done
          </button>
        }
      >
        <div class="library-form">
          <div class="library-picture">
            {kept.picture ? (
              <img src={kept.picture} alt={`Picture of ${kept.item.name}`} />
            ) : (
              <Icon name={KIND_ICONS[kept.item.kind]} size={48} />
            )}
          </div>
          <div>
            <b>{kept.item.name}</b> is in the library ({shelf().where}): {kept.item.about}. Every project can
            bring it in from Assets, My library.
          </div>
        </div>
      </Modal>
    );
  return (
    <Modal
      title={replace ? `Replace ${replace.name}` : 'Save to Library'}
      width="min(420px, 96vw)"
      testId="library-save"
      dismissible={!doing}
      footer={
        <>
          <button class="btn" disabled={!!doing} onClick={closeDialog}>
            Cancel
          </button>
          <button
            class="btn primary"
            data-testid="library-save-run"
            disabled={!!doing || !thing || !name.trim() || (!!was && !over)}
            onClick={save}
          >
            {doing ?? (was && over ? 'Replace' : 'Save')}
          </button>
        </>
      }
    >
      <div class="library-form">
        <Field label="What">
          <SelectField
            value={id}
            testId="library-save-thing"
            options={[
              ...things.map((t) => ({ value: t.id, label: label(t) })),
              ...(every ? [] : [{ value: ALL, label: 'Something else of this project…' }]),
            ]}
            onChange={choose}
          />
        </Field>
        {thing && <div class="hint">{thing.about}</div>}
        {!near.length && !every && (
          <div class="hint">Nothing is selected that can be kept. Choose something of the project above.</div>
        )}
        <Field label="Name">
          <input
            class="textfield"
            value={name}
            maxLength={200}
            data-testid="library-save-name"
            onInput={(e) => {
              setNamed(true);
              setName(e.currentTarget.value);
            }}
          />
        </Field>
        <Field label="Tags, with commas between them">
          <input
            class="textfield"
            value={tags}
            placeholder="people, village"
            data-testid="library-save-tags"
            onInput={(e) => setTags(e.currentTarget.value)}
          />
        </Field>
        {was && (
          <div>
            <div class="hint">
              The library has {was.name} already, saved {dayOf(was.saved_at)}
              {was.from ? ` from ‘${was.from}’` : ''}.
            </div>
            <Checkbox
              value={over}
              label="Replace it: projects that have it can then bring theirs up to date"
              testId="library-save-replace"
              onChange={setOver}
            />
          </div>
        )}
        <ErrorLine text={error} />
        {doing && <div class="hint">Its picture is drawn too, which takes some seconds for a whole set.</div>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ append

const AUTO = '';
const NONE = '-';

function AppendDialog({ s, file }: { s: ProjectSession; file?: File }) {
  const [projects, setProjects] = useState<ProjectListEntry[] | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [chosen, setChosen] = useState('');
  const [things, setThings] = useState<Thing[] | null>(null);
  const [kind, setKind] = useState<ThingKind | null>(null);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [motion, setMotion] = useState(false);
  const [set, setSet] = useState(AUTO);
  const [scene, setScene] = useState(AUTO);
  const { doing, error, work } = useWork();
  const asked = useRef<Source | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const sets = useMemo(() => listSets(s.doc), []);
  const scenes = useMemo(() => scriptScenes(parseFountain(s.doc.getScript())), []);

  const read = (from: Source) => {
    asked.current = from;
    setSource(from);
    setThings(null);
    setPicked(new Set());
    setKind(null);
    work('Reading…', async () => {
      const list = await from.things();
      if (asked.current === from) setThings(list);
    });
  };
  const readFile = (f: File) => {
    setChosen('file');
    read(fileSource(f));
  };
  useEffect(() => {
    if (file) readFile(file);
    void listProjects().then((r) => setProjects(r.projects.filter((p) => p.id !== s.id)));
  }, []);

  const found = thingsOf(things ?? [], { kinds: kind ? [kind] : undefined, query, limit: 500 });
  const groups = THING_KINDS.map((k) => ({ kind: k, list: found.things.filter((t) => t.kind === k) })).filter(
    (g) => g.list.length,
  );
  const quiet = things && !kind && !query.trim() ? things.length - found.things.length - found.more : 0;
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };
  const add = () =>
    work('Adding…', async () => {
      await painted();
      const taken = await source!.take([...picked], motion);
      const res = await append(s, taken.file, {
        from: source!.name,
        ...(motion ? { motion } : {}),
        ...(set === AUTO ? {} : { set: set === NONE ? null : set }),
        ...(scene === AUTO ? {} : { scene }),
      });
      if (!res?.ok) throw new Error(res?.error ?? 'nothing was added');
      for (const w of taken.warnings) toast(w, 'warning');
      closeDialog();
    });

  return (
    <Modal
      title="Append"
      width="min(620px, 96vw)"
      testId="library-append"
      dismissible={doing !== 'Adding…'}
      footer={
        <>
          <span class="hint" style={{ marginRight: 'auto' }} data-testid="append-count">
            {picked.size ? `${picked.size} chosen` : ''}
          </span>
          <button class="btn" onClick={closeDialog}>
            Cancel
          </button>
          <button
            class="btn primary"
            data-testid="append-run"
            disabled={!!doing || !picked.size}
            onClick={add}
          >
            {doing === 'Adding…' ? doing : 'Add'}
          </button>
        </>
      }
    >
      <div class="library-form">
        <div class="library-source">
          <select
            class="select"
            aria-label="Project to take from"
            data-testid="append-project"
            value={chosen}
            onChange={(e) => {
              const id = e.currentTarget.value;
              const p = projects?.find((x) => x.id === id);
              setChosen(id);
              if (p) read(projectSource(p));
            }}
          >
            <option value="" disabled>
              {projects
                ? projects.length
                  ? 'Choose a project…'
                  : 'No other projects'
                : 'Reading the projects…'}
            </option>
            {chosen === 'file' && <option value="file">{source?.name}</option>}
            {projects?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button class="btn" data-testid="append-file" onClick={() => input.current?.click()}>
            From a File…
          </button>
          <input
            ref={input}
            type="file"
            accept=".3dproject"
            hidden
            data-testid="append-file-input"
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (f) readFile(f);
            }}
          />
        </div>
        {things && (
          <div class="asset-chips" role="toolbar" aria-label="Kinds">
            <button class="asset-chip" aria-pressed={!kind} onClick={() => setKind(null)}>
              All
            </button>
            {THING_KINDS.filter((k) => found.counts[k]).map((k) => (
              <button
                key={k}
                class="asset-chip"
                aria-pressed={kind === k}
                data-testid={`append-kind-${k}`}
                onClick={() => setKind(kind === k ? null : k)}
              >
                {KIND_LABELS[k][1]} {found.counts[k]}
              </button>
            ))}
          </div>
        )}
        <input
          class="textfield"
          type="search"
          value={query}
          placeholder="Search"
          aria-label="Search the things"
          data-testid="append-search"
          disabled={!things}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
        <div class="library-things" data-testid="append-things" aria-busy={doing === 'Reading…'}>
          {groups.map((g) => (
            <div key={g.kind} role="group" aria-label={KIND_LABELS[g.kind][1]}>
              <div class="library-group">{KIND_LABELS[g.kind][1]}</div>
              {g.list.map((t) => (
                <label key={t.id} class="library-thing" data-testid={`append-thing-${t.name}`}>
                  <input type="checkbox" checked={picked.has(t.id)} onChange={() => toggle(t.id)} />
                  <span class="name">{t.name}</span>
                  <span class="about">{t.about}</span>
                </label>
              ))}
            </div>
          ))}
          {!things && (
            <div class="empty-note">
              {doing ?? 'Choose another project, or a project file, to take from.'}
            </div>
          )}
          {things && !groups.length && <div class="empty-note">Nothing matches.</div>}
          {(quiet > 0 || found.more > 0) && (
            <div class="empty-note">
              {quiet > 0
                ? `And ${quiet} materials, clips and sounds: choose their kind, or search.`
                : `And ${found.more} more: search for what you look for.`}
            </div>
          )}
        </div>
        <div class="library-options">
          <Checkbox value={motion} label="With their acting" testId="append-motion" onChange={setMotion} />
          {sets.length > 0 && (
            <SelectField
              value={set}
              testId="append-set"
              title="The set it is seen with"
              options={[
                { value: AUTO, label: 'Into the set it stands in' },
                { value: NONE, label: 'Into no set' },
                ...sets.map((x) => ({ value: x.name, label: `Into ${x.name}` })),
              ]}
              onChange={setSet}
            />
          )}
          {scenes.length > 0 && (
            <SelectField
              value={scene}
              testId="append-scene"
              title="The script scene it is seen in"
              options={[
                { value: AUTO, label: 'In every scene' },
                ...scenes.map((x) => ({ value: x.number, label: `Scene ${x.number}: ${x.heading}` })),
              ]}
              onChange={setScene}
            />
          )}
        </div>
        <ErrorLine text={error} />
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ a project file

function OpenDialog({ file }: { file: File }) {
  const [card, setCard] = useState<{ name: string; things: Thing[] | null; picture: string | null } | null>(
    null,
  );
  const { doing, error, work } = useWork();
  useEffect(() => {
    let url: string | null = null;
    work('Reading…', async () => {
      const r = readProjectCard(new Uint8Array(await file.arrayBuffer()));
      if (r.picture) url = URL.createObjectURL(new Blob([r.picture as BlobPart], { type: 'image/png' }));
      setCard({ name: r.card.name, things: r.card.things ?? null, picture: url });
    });
    return () => void (url && URL.revokeObjectURL(url));
  }, []);
  return (
    <Modal
      title={file.name}
      width="min(460px, 96vw)"
      testId="library-open"
      dismissible={doing !== 'Opening…'}
      footer={
        <>
          <button
            class="btn"
            data-testid="open-file-take"
            disabled={!card || !!doing || !session.value}
            title={session.value ? undefined : 'Open a project first to bring things into it'}
            onClick={() => openDialog('library', { view: 'append', file })}
          >
            Take Things from It…
          </button>
          <button
            class="btn primary"
            data-testid="open-file-project"
            disabled={!card || !!doing}
            onClick={() =>
              work('Opening…', async () => {
                await openFileAsProject(file);
                closeDialog();
              })
            }
          >
            {doing === 'Opening…' ? doing : 'Open as Project'}
          </button>
        </>
      }
    >
      <div class="library-form">
        {card?.picture && (
          <div class="library-picture">
            <img src={card.picture} alt={`Picture of ${card.name}`} />
          </div>
        )}
        {card && (
          <div>
            <b>{card.name}</b>
            {card.things
              ? `: ${card.things.map(label).slice(0, 8).join(', ')}${card.things.length > 8 ? ' and more' : ''}.`
              : ': a whole project.'}{' '}
            Open it as a project of its own, or take things from it into the one that is open.
          </div>
        )}
        {doing === 'Reading…' && <div class="hint">{doing}</div>}
        <ErrorLine text={error} />
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ an item

function ItemDialog({ item }: { item: LibraryItem }) {
  const [name, setName] = useState(item.name);
  const [tags, setTags] = useState(item.tags.join(', '));
  const { doing, error, work } = useWork();
  const save = () =>
    work('Saving…', async () => {
      await changeShelf((l) => l.change(item.id, { name: name.trim(), tags: splitTags(tags) }));
      closeDialog();
    });
  return (
    <Modal
      title={`${KIND_LABELS[item.kind][0]} ${item.name}`}
      width="min(420px, 96vw)"
      testId="library-item"
      footer={
        <button
          class="btn primary"
          data-testid="library-item-save"
          disabled={!!doing || !name.trim()}
          onClick={save}
        >
          {doing ?? 'Save'}
        </button>
      }
    >
      <div class="library-form">
        <Field label="Name">
          <input
            class="textfield"
            value={name}
            maxLength={200}
            data-testid="library-item-name"
            onInput={(e) => setName(e.currentTarget.value)}
          />
        </Field>
        <Field label="Tags, with commas between them">
          <input
            class="textfield"
            value={tags}
            data-testid="library-item-tags"
            onInput={(e) => setTags(e.currentTarget.value)}
          />
        </Field>
        <div class="hint">
          {item.about}
          {item.from ? `, from ‘${item.from}’` : ''}, saved {dayOf(item.saved_at)},{' '}
          {(item.bytes / 1e6).toFixed(1)} MB
        </div>
        <ErrorLine text={error} />
      </div>
    </Modal>
  );
}
