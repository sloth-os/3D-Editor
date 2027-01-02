import {
  filmFramePlan,
  renderFilmFrame,
  renderFilmOverlay,
  type ExportRenderDocument,
  type FilmFramePlan,
  type FilmView,
  type RenderedImage,
  type SceneDoc,
} from '@3d-editor/core';
import type { ShownPicture } from '../editor/state';
import type { InsideFrames } from './movies/inside-frames';

/*
 * What lies over the viewport while it shows the film: titles, subtitles, fades and bars on a clear
 * ground, or the whole picture where the shots themselves are mixed (a transition), changed (a look laid
 * over the edit) or absent (a gap, a storyboard). The core draws both, as for the finished film; the
 * shots' pictures are read from the viewport's canvas.
 */

/** The shot as the viewport drew it. */
export interface Drawn {
  shot: string;
  sceneFrame: number;
  /** The scene's revision it was drawn at. */
  revision: number;
}

export interface Composed {
  /** Null: nothing lies over the shot. */
  image: { width: number; height: number; data: Uint8ClampedArray } | null;
  /** Whether it covers the viewport's picture. */
  whole: boolean;
  /** The side of the transition that has to be drawn for a true picture; null when all are there. */
  wants: 'FROM' | 'TO' | null;
}

interface Grabbed extends Drawn {
  image: RenderedImage;
}

/** Reads the viewport's picture of a shot at a size. */
export type Grab = (width: number, height: number) => RenderedImage | null;

const same = (a: Drawn, v: FilmView, revision: number): boolean =>
  a.shot === v.shot.shot.id && Math.abs(a.sceneFrame - v.sceneFrame) < 1e-6 && a.revision === revision;

/** Whether strips show other shots inside of the picture: the viewport has one camera and cannot. */
export const showsInside = (plan: Pick<FilmFramePlan, 'inside'>): boolean =>
  !!plan.inside?.some((s) => s.source === 'SHOT');

/** Whether the look of a shot goes over the light of its finished pictures: the page has not their light. */
const inLight = (doc: SceneDoc, plan: FilmFramePlan): boolean =>
  plan.shots.some((s) => {
    const plate = s.source === 'PLATE' ? doc.getShotFilm(s.shot).plate : null;
    return plate?.look === 'APPLY' && !!doc.getMovie(plate.movie)?.light;
  });

/** What a composer needs beside the document for moving pictures and for shots inside of others. */
export interface ComposerParts {
  /** The page's moving pictures (movies/page-files.ts). */
  movies: { readonly revision: { peek(): number }; missed: boolean };
  /** Frames the workers draw (movies/inside-frames.ts). */
  inside: Pick<InsideFrames, 'get' | 'leave'>;
}

/**
 * Whether a frame is more than a shot with something laid over it: shots are mixed, changed by a strip (a
 * look, a blend other than OVER), seen through an iris, or there is none.
 */
export function wholePicture(doc: SceneDoc, plan: FilmFramePlan): boolean {
  if (plan.shots.length !== 1 || plan.shots[0].source !== 'SHOT' || plan.key.includes('|mix ')) return true;
  if (showsInside(plan)) return true;
  if (plan.key.includes('|fade ') && doc.getFilm().fade_shape === 'IRIS') return true;
  return plan.strips.some((id) => {
    const s = doc.getStrip(id);
    return !!s && (s.type === 'ADJUSTMENT' || s.blend !== 'OVER');
  });
}

export class FilmComposer {
  private readonly sides: { FROM: Grabbed | null; TO: Grabbed | null } = { FROM: null, TO: null };
  private lastKey = '';
  private last: Composed | null = null;

  constructor(
    private readonly doc: SceneDoc,
    private readonly parts: ComposerParts | null = null,
  ) {}

  /**
   * What lies over the viewport for `picture`. `drawn` is what the canvas shows now. While the film plays,
   * a transition takes the latest picture of either side; at rest it waits for the right ones.
   */
  compose(
    picture: ShownPicture,
    o: {
      width: number;
      height: number;
      drawn: Drawn | null;
      /** Revisions of the scene and of the film. */
      revision: number;
      film: number;
      grab: Grab;
      playing: boolean;
    },
  ): Composed {
    const { doc } = this;
    const { frame, view, mix } = picture;
    if (picture.edge) {
      this.sides.FROM = this.sides.TO = null;
      return this.keep('edge', { image: null, whole: false, wants: null });
    }
    const plan = filmFramePlan(doc, frame, { subtitles: true });
    const shots = plan.shots.filter((s) => s.source === 'SHOT');
    const whole = wholePicture(doc, plan);
    const movies = this.parts?.movies;
    // (a picture that came draws the same frame anew)
    const came = doc.hasMovies() && movies ? ` ${movies.revision.peek()}` : '';
    const several = showsInside(plan);
    if (this.parts && (several || (!o.playing && inLight(doc, plan)))) {
      const key = `inside ${o.width}x${o.height} ${o.film} ${o.revision} ${plan.key}`;
      const image = this.parts.inside.get(key, frame, o.width, o.height);
      // (finished pictures have small copies to show meanwhile, which lack the look of the shot)
      if (image || several) return { image, whole: true, wants: null };
    } else this.parts?.inside.leave();
    if (!whole) {
      this.sides.FROM = this.sides.TO = null;
      // the same titles over another frame of the shot
      const over = plan.key.split('|').filter((p) => !p.startsWith(`${shots[0].shot}:`));
      const key = `over ${o.width}x${o.height} ${o.film}${came} ${over.join('|')}`;
      if (key === this.lastKey && this.last) return this.last;
      if (movies) movies.missed = false;
      const image = over.every((p) => p === '.')
        ? this.bars(frame, o.width, o.height)
        : (renderFilmOverlay(doc, frame, { width: o.width, height: o.height, subtitles: true })?.image ??
          null);
      if (movies?.missed) return { image: this.last?.image ?? null, whole: false, wants: null };
      return this.keep(key, { image, whole: false, wants: null });
    }

    // the canvas's picture goes to the side it is of
    const { drawn } = o;
    const wantFrom = shots.some((s) => s.shot === view?.shot.shot.id) ? view : null;
    const wantTo = mix?.to && shots.some((s) => s.shot === mix.to!.shot.shot.id) ? mix.to : null;
    if (drawn)
      for (const [side, v] of [
        ['FROM', wantFrom],
        ['TO', wantTo],
      ] as const) {
        if (!v || drawn.shot !== v.shot.shot.id) continue;
        const had = this.sides[side];
        if (
          had &&
          same(had, { ...v, sceneFrame: drawn.sceneFrame }, drawn.revision) &&
          had.image.width === o.width
        )
          continue;
        const image = o.grab(o.width, o.height);
        if (image) this.sides[side] = { ...drawn, image };
      }
    const at = (side: 'FROM' | 'TO', v: FilmView | null): 'NONE' | 'TRUE' | 'NEAR' | 'MISSING' => {
      if (!v) return 'NONE';
      const g = this.sides[side];
      if (!g || g.shot !== v.shot.shot.id || g.image.width !== o.width) return 'MISSING';
      return same(g, v, o.revision) ? 'TRUE' : 'NEAR';
    };
    const from = at('FROM', wantFrom);
    const to = at('TO', wantTo);
    const good = (x: string) => x === 'NONE' || x === 'TRUE';
    let wants: Composed['wants'] = !good(from) ? 'FROM' : !good(to) ? 'TO' : null;
    // playing: both sides in turn, each as new as it can be
    if (o.playing && wantFrom && wantTo)
      wants = drawn?.shot === wantFrom.shot.shot.id && this.sides.FROM ? 'TO' : 'FROM';
    if (from === 'MISSING' || to === 'MISSING' || (!o.playing && wants))
      // until both are there: the last picture, or the canvas as it is
      return { ...(o.playing && this.last?.whole ? this.last : { image: null, whole: false }), wants };
    const key = `whole ${o.width}x${o.height} ${o.film}${came} ${plan.key} ${[this.sides.FROM, this.sides.TO]
      .map((g) => (g ? `${g.shot}:${g.sceneFrame}:${g.revision}` : '-'))
      .join(' ')}`;
    if (key === this.lastKey && this.last) return (this.last = { ...this.last, wants });
    if (movies) movies.missed = false;
    const entry = { doc, physics: null } as unknown as ExportRenderDocument;
    const image = renderFilmFrame(entry, frame, {
      width: o.width,
      height: o.height,
      quality: 'draft',
      plain: o.playing,
      subtitles: true,
      shotPicture: ({ shot, sceneFrame }) => {
        const sides = [this.sides.FROM, this.sides.TO].filter((g) => g?.shot === shot.id) as Grabbed[];
        // two sides can show one shot's camera; each takes the nearer frame
        sides.sort((a, b) => Math.abs(a.sceneFrame - sceneFrame) - Math.abs(b.sceneFrame - sceneFrame));
        const g = sides[0].image;
        return { ...g, data: new Uint8ClampedArray(g.data) };
      },
    });
    // until its moving pictures are here the one before stands
    if (movies?.missed) return { image: this.last?.whole ? this.last.image : null, whole: true, wants };
    return this.keep(key, { image, whole: true, wants });
  }

  private keep(key: string, c: Composed): Composed {
    this.lastKey = key;
    return (this.last = c);
  }

  private bars(frame: number, width: number, height: number): Composed['image'] {
    return renderFilmOverlay(this.doc, frame, { width, height, subtitles: true })?.image ?? null;
  }
}
