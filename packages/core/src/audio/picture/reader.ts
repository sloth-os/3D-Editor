import type { SceneDoc } from '../../doc/scene-doc';
import type { PlaceSoundChoice } from '../../doc/film-types';
import type { ObjectData } from '../../doc/types';
import type { Vec3 } from '../../math/types';
import { DeskScene, type CameraView } from '../../desk/layout';
import { keptFrom, shotSets } from '../../eval/shot-scene';
import { filmBreakdown } from '../../film/breakdown';
import type { ScriptScene } from '../../film/scenes';
import { filmTimeline, type FilmShot, type FilmTimeline } from '../../film/timeline';
import { COVERS, openGround, type LandStuff } from '../../sets/ground-stuff';
import { listSets, type SetRecord } from '../../sets/write';
import type { StepSurface } from '../sfx/steps';
import { isRoomName, placeNamed, type Place, type Weather } from './beds';
import { hear, type HeardPlace } from './hear';
import type { Heard } from './cue';
import { surfaceNamed } from './words';

/*
 * The film as its sound needs it: which shots a scene's frames are seen in, where the camera is, what is
 * under a foot, and what weather a scene has.
 */

/** Shots of one script scene (or of none) that follow one another in the film. */
export interface SceneRun {
  scene: string;
  /** Which of the runs of its scene, from 0: a scene that is cut into another has several. */
  part: number;
  shots: FilmShot[];
  /** Film frames: the first, and the one after the last. */
  from: number;
  to: number;
}

/** What a step on land sounds like, by what the land is made of. */
const STEP_ON: Readonly<Record<LandStuff, StepSurface>> = {
  TURF: 'GRASS',
  LEAVES: 'LEAVES',
  EARTH: 'GRAVEL',
  SAND: 'SAND',
  STONE: 'STONE',
  SNOW: 'SNOW',
  BOARDS: 'WOOD',
};

const CALM: Weather = { rain: 0, wind: 0, snow: 0, thunder: false };
/** What is left of the weather in the next scene when that one says nothing about it. */
const GOES_ON = 0.7;

export class PictureReader {
  readonly film: FilmTimeline;
  readonly fps: number;
  readonly scenes: ReadonlyMap<string, ScriptScene>;
  readonly runs: SceneRun[] = [];
  readonly desk: DeskScene;
  readonly objects: ReadonlyMap<string, ObjectData>;
  private readonly sets: SetRecord[];
  private readonly places = new Map<string, Place>();
  private readonly tokens = new Map<string, string>();

  constructor(readonly doc: SceneDoc) {
    this.film = filmTimeline(doc);
    this.fps = this.film.fps;
    this.scenes = new Map(filmBreakdown(doc).scenes.map((s) => [s.number, s]));
    this.desk = new DeskScene(doc, { physics: false });
    this.objects = new Map(doc.listObjects().map((o) => [o.id, o]));
    this.sets = listSets(doc);
    for (const set of this.sets)
      for (const [token, id] of Object.entries(set.materials)) this.tokens.set(id, token);
    const parts = new Map<string, number>();
    for (const s of this.film.shots) {
      const { scene } = s.film;
      const last = this.runs[this.runs.length - 1];
      // the place of a title card belongs to the scene after it
      if (last && last.scene === scene && !s.gap) {
        last.shots.push(s);
        last.to = s.start + s.length;
        continue;
      }
      const part = parts.get(scene) ?? 0;
      parts.set(scene, part + 1);
      this.runs.push({ scene, part, shots: [s], from: s.start, to: s.start + s.length });
    }
    let before: Place | null = null;
    for (const run of this.runs) {
      if (run.part) continue;
      const place = chosenPlace(this.readPlace(run, before), this.choice(run.scene));
      this.places.set(run.scene, place);
      before = place;
    }
    // what is round a room: the open place told of before it, else the one after it
    const order = [...this.places.values()];
    order.forEach((p, i) => {
      if (!p.inside) return;
      p.outside =
        order.slice(0, i).findLast((x) => !x.inside && x.night === p.night) ??
        order.slice(i + 1).find((x) => !x.inside && x.night === p.night) ??
        null;
    });
  }

  /** What was chosen for the sound of a scene's place. */
  choice(scene: string): PlaceSoundChoice {
    const places = this.doc.getFilm().sound_design?.places;
    return { ...places?.['*'], ...places?.[scene] };
  }

  place(scene: string): Place {
    return this.places.get(scene)!;
  }

  /** The set a shot plays in. */
  setOf(s: FilmShot): SetRecord | null {
    const ids = shotSets(this.doc.getFilm(), s.film);
    return this.sets.find((x) => (ids ? ids.includes(x.collection) : true)) ?? null;
  }

  /** The shots that show a frame of the scene, and the film frame from the shot's start. */
  shownAt(sceneFrame: number, scene?: string): { shot: FilmShot; at: number }[] {
    return this.film.shots.flatMap((shot) => {
      if (scene !== undefined && shot.film.scene !== scene) return [];
      const { frame_start, frame_end } = shot.shot;
      if (sceneFrame < frame_start - 1e-6 || sceneFrame >= frame_end + 1) return [];
      return [{ shot, at: (sceneFrame - frame_start) / shot.speed }];
    });
  }

  view(s: FilmShot, sceneFrame: number): CameraView | null {
    return s.shot.camera ? this.desk.camera(s.shot.camera, Math.round(sceneFrame)) : null;
  }

  /** How something at places by scene frame is heard in a shot, for a cue that begins at `from`. */
  heardAt(s: FilmShot, from: number, places: readonly { frame: number; at: Readonly<Vec3> }[]): Heard {
    return hear(
      places.map((p): HeardPlace => ({
        frame: (p.frame - from) / s.speed,
        at: p.at,
        view: this.view(s, Math.max(s.shot.frame_start, Math.min(s.shot.frame_end, p.frame))),
      })),
    );
  }

  /** Whether an object is there in a scene: not hidden, not kept to other scenes, not of another set. */
  inScene(o: ObjectData, run: SceneRun): boolean {
    if (o.hide_render || keptFrom(this.objects, o.id, run.scene)) return false;
    const others = this.sets.filter(
      (x) => !run.shots.some((s) => this.setOf(s)?.collection === x.collection),
    );
    return !others.some((x) => x.collection === o.collection);
  }

  /** What somebody stands on at a place. */
  surfaceAt(s: FilmShot, at: Readonly<Vec3>, sceneFrame: number): StepSurface {
    const set = this.setOf(s);
    const wet = this.place(s.film.scene).weather;
    const [x, y, z] = at;
    const hit = this.desk
      .setSpace(Math.round(sceneFrame), set ? [set.collection] : [])
      ?.castAll([x, y, z + 0.25], [0, 0, -1], 1.2, 1)[0];
    let found: StepSurface | null = null;
    if (hit) {
      const o = this.objects.get(hit.target.objectId);
      const slot = o?.material_slots?.[hit.target.mesh.faceMaterials[hit.face] ?? 0] ?? null;
      const token = slot ? (this.tokens.get(slot) ?? this.doc.getMaterial(slot)?.name ?? '') : '';
      // (a path of earth is as soft as a meadow when it pours)
      if (token === 'ground_earth' && wet.rain > 0.6) return 'MUD';
      found = this.ofToken(token, set) ?? surfaceNamed(token) ?? surfaceNamed(o?.name ?? '');
    }
    found ??= this.ofToken('ground', set) ?? surfaceNamed(this.scenes.get(s.film.scene)?.heading ?? '');
    found ??= this.place(s.film.scene).inside ? 'WOOD' : 'GRASS';
    if (found === 'GRASS' && wet.rain > 0.6) return 'MUD';
    return found;
  }

  /** What the ground and the floor of a set are, by its kind. */
  private ofToken(token: string, set: SetRecord | null): StepSurface | null {
    if (!set) return null;
    const { kind, variant, params } = set.info;
    if (/^floor/.test(token)) {
      const floor = String(params.floor ?? '');
      if (/TILE|CHECK/.test(floor)) return 'TILE';
      if (/CARPET|RUG/.test(floor)) return 'CARPET';
      if (/STONE|CONCRETE|SLAB/.test(floor)) return 'STONE';
      return kind === 'SPACE' ? 'METAL' : 'WOOD';
    }
    if (/^(?:ground|ground_b|far)$/.test(token)) return STEP_ON[openGround(kind, variant, params.season)];
    const cover = COVERS[token as keyof typeof COVERS];
    return cover ? STEP_ON[cover] : null;
  }

  private readPlace(run: SceneRun, before: Place | null): Place {
    const { doc } = this;
    const scene = this.scenes.get(run.scene);
    const own = doc.getFilm().scenes[run.scene]?.set;
    const set = (own ? this.sets.find((x) => x.collection === own) : null) ?? this.setOf(run.shots[0]);
    const said = scene
      ? [scene.heading, ...scene.action].join('\n')
      : run.shots.map((s) => `${s.shot.name} ${s.film.plan?.text ?? ''}`).join('\n');
    const params = set?.info.params ?? {};
    const light = String(params.light ?? '');
    const inside = scene?.int_ext
      ? scene.int_ext === 'INT'
      : set?.info.kind === 'INTERIOR' || /GREAT_HALL|BRIDGE|LABORATORY/.test(set?.info.variant ?? '');
    const [kind, variant] = set
      ? [set.info.kind, set.info.variant]
      : placeNamed(scene ? `${scene.place} ${scene.area}` : said, inside);
    const night = scene?.daytime ? /NIGHT|DUSK/.test(scene.daytime) : /NIGHT|STORM|DUSK/.test(light);
    const weather = this.weatherOf(run, said, light);
    if (before && before.night === night && !weather.calm && (inside || !set)) {
      // nobody says that it has stopped; outside, a set shows what weather it has
      weather.rain = Math.max(weather.rain, before.weather.rain * GOES_ON);
      weather.wind = Math.max(weather.wind, before.weather.wind * GOES_ON);
      weather.thunder ||= before.weather.thunder && inside !== before.inside;
    }
    const { calm: _calm, ...rest } = weather;
    return {
      kind,
      variant,
      inside,
      night,
      dawn: scene?.daytime === 'DAWN',
      words: said,
      waves: Number(params.waves ?? (rest.wind > 0.6 ? 0.8 : 0.35)),
      beam: params.beam === true,
      season: String(params.season ?? ''),
      weather: rest,
      outside: null,
    };
  }

  /** The weather of a scene: what falls in it, what its words say, and the light of its set. */
  private weatherOf(run: SceneRun, words: string, light: string): Weather & { calm: boolean } {
    const w = { ...CALM, calm: false };
    const more = (p: Partial<Omit<Weather, 'thunder'>> & { thunder?: boolean }) => {
      w.rain = Math.max(w.rain, p.rain ?? 0);
      w.wind = Math.max(w.wind, p.wind ?? 0);
      w.snow = Math.max(w.snow, p.snow ?? 0);
      w.thunder ||= !!p.thunder;
    };
    for (const o of this.objects.values()) {
      const falls = o.effect && WEATHER_EFFECTS[o.effect.preset];
      if (falls && this.inScene(o, run)) more(falls);
    }
    for (const [re, says] of WEATHER_WORDS) if (re.test(words)) more(says);
    if (light === 'STORM') more({ wind: 0.8, rain: 0.6 });
    // a hollow, or a calm that is told of, takes the storm away
    if (/\b(?:calm|still|windless|quiet|silent|shelter\w*)\b/i.test(words)) {
      w.wind = Math.min(w.wind, 0.15);
      w.calm = true;
    }
    return w;
  }
}

/** A place with what was chosen in place of what the film tells. */
function chosenPlace(p: Place, c: PlaceSoundChoice): Place {
  const out: Place = { ...p, weather: { ...p.weather } };
  if (c.inside !== undefined) out.inside = c.inside;
  if (c.night !== undefined) out.night = c.night;
  if (c.place !== undefined) {
    // words for a room lead into it, words for the open lead out
    if (c.inside === undefined) out.inside = isRoomName(c.place);
    [out.kind, out.variant] = placeNamed(c.place, out.inside);
    out.words = c.place;
    out.beam = false;
  }
  for (const k of ['rain', 'wind', 'snow', 'thunder'] as const)
    if (c[k] !== undefined) Object.assign(out.weather, { [k]: c[k] });
  return out;
}

const WEATHER_EFFECTS: Readonly<Record<string, Partial<Weather>>> = {
  rain: { rain: 0.45, wind: 0.25 },
  downpour: { rain: 0.9, wind: 0.5 },
  snow: { snow: 0.5, wind: 0.15 },
  blizzard: { snow: 1, wind: 0.9 },
  sand: { wind: 0.85 },
  leaves: { wind: 0.35 },
};
const WEATHER_WORDS: readonly (readonly [RegExp, Partial<Weather>])[] = [
  [/\bblizzard\b|\bsnow ?storm\b/i, { snow: 1, wind: 0.9 }],
  [/\bsand ?storm\b/i, { wind: 0.95 }],
  [/\b(?<!sand |snow )(?:storm\w*|tempest|hurricane|gale)\b/i, { wind: 0.85, rain: 0.6, thunder: true }],
  [/\bthunder\w*\b|\blightning\b/i, { thunder: true, rain: 0.6, wind: 0.5 }],
  [/\b(?:pouring|heavy|lashing|driving|torrential) rain\b|\bdownpour\b/i, { rain: 0.9, wind: 0.4 }],
  [/\brain(?:s|ing|y|drops?)?\b(?! ?(?:coat|bow|boots))/i, { rain: 0.55 }],
  [/\bdrizzl\w+\b/i, { rain: 0.2 }],
  [/\b(?:windy|wind (?:howls|blows|whips|tears|roars|rushes))\b/i, { wind: 0.6 }],
  [/\b(?:breeze|breezy)\b/i, { wind: 0.25 }],
  [/\bsnow(?:s|ing|fall|flakes?)\b/i, { snow: 0.5 }],
];
