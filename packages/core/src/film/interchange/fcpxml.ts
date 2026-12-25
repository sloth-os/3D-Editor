import { fpsRational } from '../../export/timing';
import type { CutList } from './cut-list';

/*
 * FCPXML 1.9, read by Final Cut Pro and DaVinci Resolve. Its times are fractions of a second on the grid of the
 * frame rate; an asset is a file, an asset-clip a piece of it.
 */

const xml = (s: string): string =>
  s
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function writeFcpxml(
  cut: CutList,
  o: { width: number; height: number; start?: number; drop?: boolean },
): string {
  const { num, den } = fpsRational(cut.fps);
  const at = (frame: number): string => (frame ? `${frame * den}/${num}s` : '0s');
  const files = new Map<string, { id: string; frames: number }>();
  for (const p of cut.pieces)
    if (p.file && !files.has(p.file)) files.set(p.file, { id: `r${files.size + 2}`, frames: p.available });
  const tc = o.drop ? 'DF' : 'NDF';
  const zero = o.start ?? 0;
  const spine = cut.pieces.map((p) => {
    const where = `offset="${at(zero + p.start)}" name="${xml(p.name)}"`;
    if (!p.file) return `            <gap ${where} start="0s" duration="${at(p.length)}"/>`;
    const note = p.text ? `<note>${xml(p.text)}</note>` : '';
    return `            <asset-clip ref="${files.get(p.file)!.id}" ${where} start="${at(p.source)}" duration="${at(p.length)}" tcFormat="${tc}">${note}</asset-clip>`;
  });
  const assets = [...files].map(
    ([file, { id, frames }]) =>
      `    <asset id="${id}" name="${xml(file)}" start="0s" duration="${at(frames)}" hasVideo="1" format="r1" hasAudio="1" audioSources="1" audioChannels="2" audioRate="48000">\n` +
      `      <media-rep kind="original-media" src="${xml(encodeURI(`./${file}`))}"/>\n    </asset>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.9">
  <resources>
    <format id="r1" name="${o.width}x${o.height}" frameDuration="${den}/${num}s" width="${o.width}" height="${o.height}"/>
${assets.join('\n')}
  </resources>
  <library>
    <event name="${xml(cut.title)}">
      <project name="${xml(cut.title)}">
        <sequence format="r1" duration="${at(cut.length)}" tcStart="${at(zero)}" tcFormat="${tc}" audioLayout="stereo" audioRate="48k">
          <spine>
${spine.join('\n')}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
}
