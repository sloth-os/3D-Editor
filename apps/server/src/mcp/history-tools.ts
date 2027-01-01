import { z } from 'zod';
import type { BackDone, StateView } from '../history/service';
import { ToolError, type AgentProject } from './agent';
import { working } from './film-tools';
import { EDIT, baseUrl, projectArg, type ToolContext, type ToolRegistrar } from './tool-kit';

/*
 * The tool of earlier versions (docs/storage-and-sync.md "Versions"): what the project was, and bringing all or some of
 * it back. What goes back is written by the agent itself, one step that `undo` takes back.
 */

/** Lines an answer tells of what is otherwise. */
const LINES = 80;

const line = (s: StateView) => ({
  state: s.id,
  time: s.time,
  ...(s.name ? { name: s.name } : {}),
  why: s.why,
  ...(s.who.length ? { who: s.who } : {}),
  shots: s.shots,
  seconds: s.seconds,
  objects: s.objects,
});

const done = (r: BackDone) => ({
  from: line(r.state),
  ...(r.taken.length ? { taken_back: r.taken } : {}),
  ...(r.removed.length ? { replaced: r.removed } : {}),
  ...(r.left.length ? { still_otherwise: r.left } : {}),
  ...(r.approved.length ? { approvals_gone: r.approved } : {}),
  changed: r.changed.written + r.changed.removed > 0,
  ...(r.before ? { before: r.before } : {}),
  next:
    r.changed.written + r.changed.removed
      ? `Look at it: film_frames. \`undo\` takes it back${r.before ? `, and so does restore of state '${r.before}'` : ''}`
      : 'Nothing was otherwise: the project is as it was',
});

const need = (v: string | undefined, what: string): string => {
  if (v === undefined)
    throw new ToolError(
      `'${what}' needs \`state\`: an id or a name of the list, or 'last'`,
      'INVALID_PARAMS',
    );
  return v;
};

export function registerHistoryTools(tool: ToolRegistrar, ctx: ToolContext): void {
  tool(
    'project_history',
    {
      title: 'Earlier versions of a project',
      description:
        'What the project was before: states are kept by themselves while it is worked on, before anything that replaces much, at approvals and publishings. list them; compare one with now (or `with` another): which shots look, sound or last otherwise, who is gone. take brings back `things` (people with their acting, sets, props) or `shots` (camera, acting, sound in their frames; neighbours stay) without touching the rest: the way out when something good was replaced. restore goes back to all of it, open makes a project of it beside this one, save keeps the present one under a name. See one with film_frames {state}.',
      annotations: EDIT,
    },
    {
      project: projectArg,
      do: z.enum(['list', 'save', 'compare', 'take', 'restore', 'open']).default('list'),
      state: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe("Which one: id or name from the list, or 'last'"),
      with: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe('compare: a later state instead of the project as it is'),
      name: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .optional()
        .describe('save: its name; open: the name of the new project'),
      things: z
        .array(z.string().trim().min(1).max(400))
        .min(1)
        .max(50)
        .optional()
        .describe('take: names, ids or KIND:name of that state'),
      shots: z
        .array(z.string().trim().min(1).max(200))
        .min(1)
        .max(100)
        .optional()
        .describe('take: shots of that state; with `things`: only what these do in them'),
      approved: z
        .boolean()
        .optional()
        .describe('restore: also where approved shots were otherwise; their approval goes'),
      query: z.string().max(200).optional().describe('list: words in the name, the reason or who'),
      limit: z.number().int().min(1).max(500).default(30).describe('list: most entries'),
    },
    async (a, extra) => {
      const p = await ctx.agent.project(a.project);
      const who = p.presenceState().user.name;
      const write = (patch: Parameters<AgentProject['applyPatch']>[0]) => p.applyPatch(patch);
      switch (a.do) {
        case 'list': {
          const { states, total } = await ctx.history.list(p.id, { limit: a.limit, query: a.query });
          return {
            states: states.map(line),
            ...(total > states.length ? { more: total - states.length } : {}),
            next: states.length
              ? 'compare {state} says what is otherwise now; take {state, things or shots} brings some of it back; restore {state} all of it'
              : 'None is kept yet: one is before an agent changes something, and every 15 minutes of work. save {name} keeps one now',
          };
        }
        case 'save': {
          if (!a.name) throw new ToolError("'save' needs a `name`", 'INVALID_PARAMS');
          return { kept: line(await ctx.history.save(p.room, { name: a.name, who })) };
        }
        case 'compare': {
          const state = need(a.state, a.do);
          const c = await working(extra, 'Comparing the versions', (call) =>
            ctx.history.compare(p, state, a.with, call.signal),
          );
          const words = c.words.slice(0, LINES);
          return {
            from: line(c.from),
            to: c.to ? line(c.to) : 'now',
            differences: words,
            ...(c.words.length > words.length ? { more: c.words.length - words.length } : {}),
            otherwise: c.changed.map((s) => s.shot),
            gone: c.gone,
            added: c.added,
            things_gone: c.things.gone,
          };
        }
        case 'open': {
          const state = need(a.state, a.do);
          const { room, state: s } = await working(extra, 'Opening the version', (call) =>
            ctx.history.open(p.id, state, a.name, call.signal),
          );
          return {
            project: room.id,
            name: room.scene.name,
            of: line(s),
            url: `${baseUrl(extra, ctx.config)}/?project=${room.id}`,
            next: 'A project of its own: delete_project removes it without a trace in this one',
          };
        }
        case 'restore': {
          const state = need(a.state, a.do);
          return done(
            await working(extra, 'Going back to the version', (call) =>
              ctx.history.goBack(p.room, state, { restore: { approved: a.approved } }, write, {
                who,
                signal: call.signal,
              }),
            ),
          );
        }
        case 'take': {
          const state = need(a.state, a.do);
          return done(
            await working(extra, 'Taking it from the version', (call) =>
              ctx.history.goBack(p.room, state, { take: { things: a.things, shots: a.shots } }, write, {
                who,
                signal: call.signal,
              }),
            ),
          );
        }
      }
    },
  );
}
