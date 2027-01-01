import { createOperatorRegistry, type OperatorRegistry } from '@3d-editor/core';
import type { ServerConfig } from './config';
import type { Log } from './observability/log';
import type { ServerMetrics } from './observability/metrics';
import type { RoomManager } from './sync/room-manager';
import { sharedRenderer, type Renderer } from './render';
import { sharedRenderStore, type RenderStore } from './render/store';
import { MovieService } from './film/movies';
import { FilmService } from './film/service';
import { HistoryService } from './history/service';
import { LibraryService } from './library/service';
import { VideoExports } from './video';
import { ModelStore } from './store';

/*
 * The services of the server, built once in app.ts and shared by the MCP tools (ToolContext) and
 * the REST routes (registerVideoExportRoutes, registerStoreRoutes).
 */

export interface ServerServices {
  /** The server-side renderer (the process-wide one, created on first use: render processes start lazily). */
  readonly renderer: Renderer;
  /** Stored render results (render_animation `store`). */
  readonly renderStore: RenderStore;
  /** The operator registry of the server (created on first use when MCP is off). */
  readonly registry: OperatorRegistry;
  /** Video export jobs. */
  readonly exports: VideoExports;
  /** The model store. */
  readonly store: ModelStore;
  /** Pictures, sound and findings of films for agents and hosts. */
  readonly film: FilmService;
  /** Moving pictures and where their files lie. */
  readonly movies: MovieService;
  /** Things kept for every project, and project files. */
  readonly library: LibraryService;
  /** Earlier states of projects. */
  readonly history: HistoryService;
}

/**
 * What each service is built with. A service's constructor must not use `services` (the others
 * may not exist yet): it reads them when it works.
 */
export interface ServiceContext {
  config: ServerConfig;
  log: Log;
  metrics: ServerMetrics;
  /** The loaded projects (open a project with `rooms.open(id)`). */
  rooms: RoomManager;
  /** The other services (the renderer, the registry …). */
  services: ServerServices;
  /** fetch for outbound requests (model providers); tests inject one. */
  fetch: typeof fetch;
}

export interface ServerServicesOptions {
  config: ServerConfig;
  log: Log;
  metrics: ServerMetrics;
  rooms: RoomManager;
  /** Default: one created on first use. */
  registry?: OperatorRegistry;
  /** Default: the process-wide renderer (see `RENDER_WORKERS`). */
  renderer?: Renderer;
  /** Default: the process-wide render store. */
  renderStore?: RenderStore;
  /** fetch of the model providers (default: the global fetch). */
  fetch?: typeof fetch;
}

class Services implements ServerServices {
  readonly renderStore: RenderStore;
  readonly exports: VideoExports;
  readonly store: ModelStore;
  readonly film: FilmService;
  readonly movies: MovieService;
  readonly library: LibraryService;
  readonly history: HistoryService;
  private registryInstance: OperatorRegistry | null;

  constructor(private readonly opts: ServerServicesOptions) {
    this.renderStore = opts.renderStore ?? sharedRenderStore();
    this.registryInstance = opts.registry ?? null;
    const ctx: ServiceContext = {
      config: opts.config,
      log: opts.log,
      metrics: opts.metrics,
      rooms: opts.rooms,
      services: this,
      fetch: opts.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    };
    // (first: render processes learn from it where the pictures lie)
    this.movies = new MovieService(ctx);
    this.exports = new VideoExports(ctx);
    this.store = new ModelStore(ctx);
    this.film = new FilmService(ctx);
    this.library = new LibraryService(ctx);
    this.history = new HistoryService(ctx);
    this.exports.onFilmStarted = (room, job) => this.history.exported(room, job);
    this.exports.onPublished = (project, job, as) =>
      this.history.published(project, job, as.name, as.version);
  }

  get renderer(): Renderer {
    return this.opts.renderer ?? sharedRenderer({ log: this.opts.log });
  }

  get registry(): OperatorRegistry {
    return (this.registryInstance ??= createOperatorRegistry());
  }
}

/** Builds the services of a server (app.ts). */
export function createServerServices(opts: ServerServicesOptions): ServerServices {
  return new Services(opts);
}

/**
 * Stops the services (the app's preClose: before the projects are saved and closed): cancels
 * export jobs and their ffmpeg processes, looks at films and model downloads. The renderer is the process's
 * (main.ts closes it).
 */
export async function closeServerServices(services: ServerServices): Promise<void> {
  services.film.close();
  services.library.close();
  await Promise.allSettled([
    services.movies.close(),
    services.exports.close(),
    services.store.close(),
    services.history.close(),
  ]);
}
