import { Fragment } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { searchSounds, type SoundBus, type SoundGenerator } from '@3d-editor/core';
import { toast } from '../../app/store';
import { importMedia } from '../../io/media';
import { transportOf } from '../../playback/transport';
import type { ProjectSession } from '../../project/session';
import { Icon } from '../../ui/icons';
import { make, pickFiles } from './actions';

/*
 * Finds a sound by a word, lets it be heard, and lays it into the film at the playhead. With a bus the
 * list begins with the sounds that go there; a word searches them all.
 */

export function SoundPicker(p: { s: ProjectSession; bus?: SoundBus; onClose: () => void }) {
  const { s, bus, onClose } = p;
  const t = transportOf(s);
  const [search, setSearch] = useState('');
  const [heard, setHeard] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const turn = useRef(0);
  const found = useMemo(() => {
    const all = searchSounds(search);
    const there = all.filter((g) => g.bus === bus);
    return search || !there.length ? all : there;
  }, [search, bus]);
  const own = useMemo(() => {
    const words = search.toLowerCase().trim();
    return s.doc.listSounds().filter((x) => !words || x.name.toLowerCase().includes(words));
  }, [s, search]);
  useEffect(() => {
    if (!matchMedia('(pointer: coarse)').matches) input.current?.focus({ preventScroll: true });
    const away = (e: Event) => !root.current?.contains(e.target as Node) && onClose();
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', escape, true);
      turn.current++;
      t.player.playOnce();
    };
  }, []);
  const listen = async (g: SoundGenerator) => {
    const mine = ++turn.current;
    if (heard === g.id) {
      t.player.playOnce();
      return setHeard(null);
    }
    setHeard(g.id);
    try {
      const seconds = await t.listen({ generator: g.id, seed: 1, params: {} });
      setTimeout(() => turn.current === mine && setHeard(null), seconds * 1000);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
      setHeard(null);
    }
  };
  const lay = (what: Record<string, unknown>) => {
    if (make(s, 'sound.place', { ...what, frame: t.frame.peek() })) onClose();
  };
  let group = '';
  return (
    <div
      class="sound-picker"
      ref={root}
      role="dialog"
      aria-label="Add a sound"
      data-testid="sound-picker"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') onClose();
      }}
    >
      <div class="sound-search">
        <input
          ref={input}
          class="input"
          type="search"
          placeholder="Door, rain, whoosh …"
          aria-label="Search the sounds"
          data-testid="sound-search"
          value={search}
          onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
        />
        <button
          type="button"
          class="btn"
          title="A sound file from this computer (WAV, MP3, Ogg, FLAC, M4A)"
          onClick={() =>
            pickFiles('audio/*', (f) => {
              void importMedia(f, { frame: t.frame.peek() });
              onClose();
            })
          }
        >
          File…
        </button>
        <button type="button" class="btn flat icon" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div class="sound-list" role="list">
        {own.length > 0 && <h4>In this film</h4>}
        {own.slice(0, 40).map((x) => (
          <div key={x.id} class="sound-row" role="listitem">
            <button type="button" class="sound-name" onClick={() => lay({ sound: x.id })}>
              <b>{x.name}</b>
              <span>{x.duration.toFixed(1)} s</span>
            </button>
          </div>
        ))}
        {found.map((g) => {
          const head = !search && g.group !== group ? (group = g.group) : null;
          return (
            <Fragment key={g.id}>
              {head && <h4>{head}</h4>}
              <div class="sound-row" role="listitem">
                <button
                  type="button"
                  class={`btn icon ${heard === g.id ? 'active' : ''}`}
                  aria-label={`Listen to ${g.label}`}
                  title="Listen"
                  onClick={() => void listen(g)}
                >
                  <Icon name={heard === g.id ? 'pause' : 'play'} />
                </button>
                <button
                  type="button"
                  class="sound-name"
                  title={g.about}
                  data-testid={`sound-${g.id}`}
                  onClick={() => lay({ generator: g.id })}
                >
                  <b>{g.label}</b>
                  <span>{g.about}</span>
                </button>
              </div>
            </Fragment>
          );
        })}
        {!found.length && !own.length && <p class="hint">No sound like that. Try another word.</p>}
      </div>
    </div>
  );
}
