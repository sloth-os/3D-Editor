import type { SceneDoc } from '../doc/scene-doc';
import type { ActionChannel, ObjectData } from '../doc/types';
import { poseBoneOfPath } from '../armature/edit';
import { livesOn, channelKey } from './action';
import { listChannels, objectCurves, type ObjectCurve } from './channels';
import { actionSource, playingStrips, type PlayingStrip } from './strips';

/*
 * Keys over strips (docs/film-animation.md): an object's own curve has a value at every frame, so it
 * hides whatever strips play on its channel, at all times.
 */

export interface HiddenChannels {
  /** The object's own curves that hide a strip. */
  curves: ObjectCurve[];
  /** The strips they hide, and which of their channels. */
  strips: { playing: PlayingStrip; channels: ActionChannel[] }[];
}

/** Which channels of an object's strips its own keys hide. `only`: ids of the strips that matter. */
export function hiddenChannels(doc: SceneDoc, o: ObjectData, only?: ReadonlySet<string>): HiddenChannels {
  const playing = playingStrips(o.nla_tracks, actionSource(doc)).filter((p) => !only || only.has(p.strip.id));
  if (!playing.length) return { curves: [], strips: [] };
  const live = new Map(
    objectCurves(doc, o)
      .filter(livesOn)
      .map((c) => [channelKey(c), c]),
  );
  const curves = new Set<ObjectCurve>();
  const strips: HiddenChannels['strips'] = [];
  for (const p of playing) {
    const channels = p.action.channels.filter((c) => {
      const over = live.get(channelKey(c));
      if (over) curves.add(over);
      return over !== undefined;
    });
    if (channels.length) strips.push({ playing: p, channels });
  }
  return { curves: [...curves], strips };
}

/** The bones clips move: a pose set there shows only as a key, and keys there hide the clips at every frame. */
export function bonesOfClips(doc: SceneDoc, o: ObjectData): Set<string> {
  const playing = playingStrips(o.nla_tracks, actionSource(doc));
  if (!playing.length) return new Set();
  const own = new Set(objectCurves(doc, o).filter(livesOn).map(channelKey));
  return new Set(
    playing.flatMap((p) =>
      p.action.channels.flatMap((c) => (own.has(channelKey(c)) ? [] : (poseBoneOfPath(c.path) ?? []))),
    ),
  );
}

/** What to tell who added strips that keys hide; null when nothing is hidden. */
export function hiddenWarning(o: Pick<ObjectData, 'name'>, hidden: HiddenChannels): string | null {
  if (!hidden.curves.length) return null;
  const names = [...new Set(hidden.strips.map((s) => `'${s.playing.strip.name}'`))];
  const whole = hidden.strips.every((s) => s.channels.length === s.playing.action.channels.length);
  return (
    `Keys of '${o.name}' on ${listChannels(hidden.curves)} hide ${names.slice(0, 4).join(', ')} there at every frame` +
    `${whole ? ', so nothing of it shows' : ''}. nla.push_down {"object": ${JSON.stringify(o.name)}, "index": 0} turns ` +
    `them into a clip below the strips; own_keys of nla.strip_add does it, or removes them, for a new strip`
  );
}
