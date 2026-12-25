import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { toast } from '../../app/store';
import type { ProjectSession } from '../../project/session';
import { closeOperator, operatorWindow } from './state';

let Loaded: ComponentType<{ s: ProjectSession }> | null = null;

/** Where the operator window shows: its code is loaded when one is opened first. */
export function OperatorHost({ s }: { s: ProjectSession }) {
  const wanted = operatorWindow.value !== null;
  const [, setReady] = useState(Loaded !== null);
  useEffect(() => {
    if (!wanted || Loaded) return;
    import('./OperatorWindow').then(
      (m) => {
        Loaded = m.OperatorWindow;
        setReady(true);
      },
      () => {
        closeOperator();
        toast('The operator window could not be loaded. Try again', 'error');
      },
    );
  }, [wanted]);
  // it belongs to the project it was opened in
  useEffect(() => closeOperator, [s]);
  return wanted && Loaded ? <Loaded s={s} /> : null;
}
