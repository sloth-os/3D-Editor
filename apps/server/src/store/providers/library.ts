import type { LibraryItem, StoreCategory, ThingKind } from '@3d-editor/core';
import type { LibraryService } from '../../library/service';
import { relevance } from '../relevance';
import { ToolError } from '../../mcp/agent';
import type {
  DownloadPlan,
  ModelProvider,
  ProviderDetails,
  ProviderModel,
  ProviderPage,
  ProviderQuery,
} from './types';
import { pageOf } from './types';

/*
 * The items of the library (docs/library.md) beside the other models: what somebody made and kept comes before what
 * the net has. They are brought in with the operator library.append, whatever kind they are, and nothing is
 * downloaded.
 */

const KIND_CATEGORY: Readonly<Partial<Record<ThingKind, StoreCategory>>> = {
  CHARACTER: 'people',
  OBJECT: 'props',
};

/** An item made by somebody here has no licence to ask about; what its parts came with is recorded on them. */
const OWN = { spdx: 'LicenseRef-own', url: null, attribution: null };

const modelOf = (i: LibraryItem): ProviderModel => ({
  id: `library:${i.id}`,
  provider: 'library',
  name: i.name,
  category: KIND_CATEGORY[i.kind] ?? null,
  tags: [i.kind.toLowerCase(), ...i.tags],
  thumbnail_url: i.picture ? 'picture' : null,
  license: OWN,
  author: null,
  source_url: null,
  dimensions_m: null,
  triangles: null,
  formats: ['3dproject'],
  downloadable: true,
});

export class LibraryProvider implements ModelProvider {
  readonly id = 'library' as const;
  readonly name = 'My library';

  constructor(private readonly library: () => LibraryService) {}

  missingKey(): null {
    return null;
  }

  searchesWithoutKey(): boolean {
    return true;
  }

  /** An empty library is not spoken of: most projects have none. */
  async silent(): Promise<boolean> {
    return !(await this.library().all()).length;
  }

  async search(q: ProviderQuery): Promise<ProviderPage> {
    const ranked = (await this.library().all())
      .map((i) => {
        const model = modelOf(i);
        const score = relevance(q.words, {
          name: i.name,
          tags: model.tags,
          category: model.category,
          description: i.about,
        });
        return {
          model,
          score,
          fits: !q.category || model.category === q.category || i.tags.includes(q.category),
        };
      })
      .filter((r) => r.fits && (!q.words.length || r.score > 0))
      .sort((a, b) => b.score - a.score);
    return pageOf(ranked, q);
  }

  async details(id: string): Promise<ProviderDetails> {
    const item = await this.library().item(id);
    return {
      model: modelOf(item),
      description: [item.about, item.from ? `from '${item.from}'` : ''].filter(Boolean).join(', ') || null,
      revision: String(item.revision),
    };
  }

  /** Its picture lies with it (ModelStore.thumbnail). */
  async thumbnail(): Promise<null> {
    return null;
  }

  async plan(id: string): Promise<DownloadPlan> {
    throw new ToolError(
      `library:${id} is an item of the library: insert it with store_add or library_add, or get its file at /api/library/${id}/file`,
      'INVALID_PARAMS',
    );
  }
}
