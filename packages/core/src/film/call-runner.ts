import { ApprovedError } from '../doc/approved';
import type { OperatorContext, ReportLevel } from '../operators/context';
import { OperatorError } from '../operators/context';
import { operatorMemoryRefusal } from '../operators/memory';
import type { OperatorRegistry } from '../operators/registry';
import type { FilmCall } from './calls';

export interface RunCall {
  operator: string;
  params: Record<string, unknown>;
  /** What it warned of. */
  warnings: string[];
  /** Why it did not work; the rest goes on without it. */
  failed?: string;
}

/** Runs operators inside of another one: one undo step, and what they say is kept. */
export class CallRunner {
  readonly log: RunCall[] = [];

  constructor(
    private readonly reg: OperatorRegistry,
    private readonly ctx: OperatorContext,
  ) {}

  run(call: FilmCall, must = false): unknown {
    const entry: RunCall = { operator: call.operator, params: call.params, warnings: [] };
    this.log.push(entry);
    const what = this.reg.get(call.operator)?.label ?? call.operator;
    const on = ['scene', 'name', 'shot'].map((k) => call.params[k]).find((v) => typeof v === 'string');
    const about = on ? `${what}: ${call.params.scene === on ? `scene ${on}` : on}` : what;
    this.ctx.progress?.(about);
    const ctx: OperatorContext = {
      ...this.ctx,
      ...(this.ctx.progress ? { progress: (more: string) => this.ctx.progress!(`${what}: ${more}`) } : {}),
      report: (level: ReportLevel, message: string) => {
        if (level !== 'INFO') entry.warnings.push(message);
      },
    };
    try {
      const def = this.reg.get(call.operator);
      if (!def) throw new OperatorError(`There is no operator ${call.operator}`, 'NOT_FOUND');
      const params = this.reg.parseParams(call.operator, call.params);
      const ready = this.reg.poll(ctx, call.operator);
      if (ready !== true) throw new OperatorError(ready, 'POLL_FAILED');
      const refused = operatorMemoryRefusal(call.operator, ctx, params);
      if (refused) throw new OperatorError(refused, 'OUT_OF_MEMORY');
      return def.execute(ctx, params);
    } catch (err) {
      if (must || !(err instanceof OperatorError || err instanceof ApprovedError)) throw err;
      entry.failed = err.message;
      return null;
    }
  }
}
