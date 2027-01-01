import { useEffect, useState } from 'preact/hooks';
import { backgroundRun } from '../editor/background/run';
import { Icon } from './icons';

/** What is being made in the background: what it is at, for how long, and a way to stop it. */
export function BackgroundCard() {
  const now = backgroundRun.value;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!now) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [!now]);
  if (!now) return null;
  const s = Math.max(0, Math.floor((performance.now() - now.since) / 1000));
  return (
    <div class="background-card" data-testid="background-run">
      <i class="background-bar" aria-hidden="true" />
      <div role="status" aria-live="polite">
        <b>{now.label}</b>
        <span data-testid="background-about">{now.about || 'Begins…'}</span>
      </div>
      <time>{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</time>
      <button
        type="button"
        class="btn"
        title="Nothing of it is kept"
        data-testid="background-stop"
        onClick={() => now.stop()}
      >
        <Icon name="close" size={10} /> Stop
      </button>
    </div>
  );
}
