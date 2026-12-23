import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/preact';
import { TextDraft, mergeText, useTextDraft } from '../src/ui/text-draft';

/* Typing a long text: committed in batches, merged with what others write meanwhile. */

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('merging two edits of a text', () => {
  const base = 'INT. LIGHTHOUSE - NIGHT\n\nMara climbs.\n\nThe lamp dies.';
  it('keeps both, wherever they are, and the caret at its words', () => {
    const mine = base.replace('climbs', 'climbs the stairs');
    const theirs = base.replace('LIGHTHOUSE', 'OLD LIGHTHOUSE');
    const caret = mine.indexOf(' stairs');
    const r = mergeText(base, mine, theirs, [caret]);
    expect(r.text).toBe(theirs.replace('climbs', 'climbs the stairs'));
    expect(r.text.slice(r.at[0], r.at[0] + 7)).toBe(' stairs');
    const after = mergeText(base, mine, base.replace('dies', 'goes out'), [caret]);
    expect(after.text).toBe(mine.replace('dies', 'goes out'));
    expect(after.at).toEqual([caret]);
  });

  it('loses nobody’s words where both rewrote the same place', () => {
    const r = mergeText('Mara climbs.', 'Mara runs.', 'Mara crawls.');
    expect(r.text).toContain('runs');
    expect(r.text).toContain('crawls');
  });

  it('takes theirs when nothing was typed, and leaves equal edits alone', () => {
    expect(mergeText('a', 'a', 'abc', [1])).toEqual({ text: 'abc', at: [1] });
    expect(mergeText('a', 'ab', 'ab', [2])).toEqual({ text: 'ab', at: [2] });
  });

  it('never cuts a character in two', () => {
    const r = mergeText('x🎬y', 'x🎥y', 'x🎬y!');
    expect(r.text).toBe('x🎥y!');
  });
});

describe('a draft', () => {
  it('is stored at a pause, and at the latest after its longest wait', () => {
    const stored: string[] = [];
    const d = new TextDraft('', (t) => void stored.push(t), { pause: 500, longest: 2000 });
    let now = 0;
    const type = (text: string, after: number) => {
      vi.advanceTimersByTime(after);
      d.type(text, (now += after));
    };
    type('M', 100);
    type('Ma', 100);
    vi.advanceTimersByTime(499);
    expect(stored).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(stored).toEqual(['Ma']);
    now += 500;
    for (let i = 0; i < 10; i++) type(`Ma${'x'.repeat(i + 1)}`, 300);
    expect(stored).toHaveLength(2);
    d.dispose();
    expect(stored.at(-1)).toBe(`Ma${'x'.repeat(10)}`);
  });

  it('shows the document’s text again when it is refused', () => {
    const d = new TextDraft('old', () => false);
    d.type('new');
    d.flush();
    expect(d.text).toBe('old');
    expect(d.dirty).toBe(false);
  });
});

describe('a text area on a draft', () => {
  function Field(p: { value: string; commit: (t: string) => void }) {
    const { props } = useTextDraft(p.value, p.commit);
    return <textarea data-testid="t" {...props} />;
  }
  it('stores on leaving and on going away, and takes in what others write', () => {
    const commit = vi.fn();
    const r = render(<Field value="one two" commit={commit} />);
    const area = r.getByTestId('t') as HTMLTextAreaElement;
    fireEvent.input(area, { target: { value: 'one two three' } });
    expect(commit).not.toHaveBeenCalled();
    r.rerender(<Field value="zero one two" commit={commit} />);
    expect(area.value).toBe('zero one two three');
    fireEvent.blur(area);
    expect(commit).toHaveBeenLastCalledWith('zero one two three');
    r.rerender(<Field value="zero one two three" commit={commit} />);
    fireEvent.input(area, { target: { value: 'zero one two three four' } });
    act(() => r.unmount());
    expect(commit).toHaveBeenLastCalledWith('zero one two three four');
    expect(commit).toHaveBeenCalledTimes(2);
  });
});
