# Storage, offline and multi-device sync

## Where projects are saved

| Configuration                                 | Saved to                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No WebDAV configured (default)                | The browser (IndexedDB).                                                                                                                                                                                                                                                                                                     |
| Server started with `WEBDAV_URL`              | WebDAV, through the server's `/dav` proxy (the WebDAV credentials stay on the server, the client's own are not passed on: neither its `Authorization` nor the `token` pairs of the query, of a `Destination` or of the resource tags of an `If` header; no CORS needed). The server also persists the live sync rooms there. |
| WebDAV URL entered in _Preferences → Storage_ | WebDAV, accessed directly from the browser (the WebDAV server must send CORS headers).                                                                                                                                                                                                                                       |

Other WebDAV clients can use the `/dav` proxy too (a file manager, rclone). It maps the URLs they
send in a `Destination` header and in the resource tags of an `If` header into `WEBDAV_URL`, and
passes lock tokens of any scheme, or of none (`opaquelocktoken:…`, `urn:uuid:…`, the bare numbers
rclone gives out), and entity tags on as sent.

WebDAV servers read the `If` header each with a parser of its own, looser than RFC 4918 (Sabre/DAV,
which Nextcloud runs, with one regular expression), so the proxy passes on only an `If` header of a
narrower grammar, which Sabre/DAV, Apache httpd's mod_dav and golang.org/x/net/webdav (rclone's)
each read as RFC 4918 does, and refuses any other with 400. In it, each list holds one state token
(a lock token, or `DAV:no-lock`, in angle brackets), one entity tag, or a state token then an entity
tag (with one space or tab between them, or none), or else `Not`, so spelt, one space or tab and one
state token or entity tag, and nothing more between its parentheses; the lists are all tagged or
none; a resource tag is followed by one space or tab and its first list, and any spaces and tabs may
stand before the first tag or list and after each list; a state token or resource tag is not empty
and holds no space, ASCII control character, DEL or `<`, a state token no `)` either; an entity tag
holds no ASCII control character but the tab, nor DEL, escaped or not, and none of `<`, `>`, `(`,
`)`, `[` and `]`. The forms clients send fit it: Finder's and Windows' `(<token>)`, and davfs2's
(neon's) `<http://host/3d/dav/x.txt> (<token>)`, one such tagged list for each lock it submits. Some
headers RFC 4918 allows do not: its own example `(Not <urn:a> <urn:b>)`, any other list with `Not`
and a second condition, or with several conditions other than a state token then an entity tag (a
list of two state tokens, tagged or not), `Not` in another case (`not`), other spacing (none or two
spaces after `Not` or after a resource tag, two between a state token and an entity tag, one just
inside a list's parentheses), a state token with a `)`, and an entity tag with one of `<`, `>`, `(`,
`)`, `[` and `]`, or with a `\` before an ASCII control character other than the tab, or before DEL.
A header of the grammar with a resource tag outside `WEBDAV_URL` gets 502, with a message that names
the tag (the first, when several are; a `token` in its query redacted).

Projects are **always** cached in IndexedDB as well, which is what makes the app work offline.
When WebDAV is configured the local copy is merged with the WebDAV copy on open, a moment
after each change, every 20 s (to pick up other devices) and when the tab is hidden. A project
deleted from WebDAV (on another device, or in another tab) is not stored there again unless the
tab's copy changed since the browser's last sync (see [Deleted projects](#deleted-projects)).
Save (Ctrl+S) syncs at once and says what happened: `Saved to WebDAV`, `Saved in this browser`
(no WebDAV), stored there again after a deletion, deleted right after this save, offline (saved in
this browser; WebDAV syncs when the browser is back online), or `Not saved to WebDAV` with the
reason.

Saving is a CRDT merge (`ProjectFileStore.syncDocument`): read the stored state, merge it into
the local document, and write the merged state back with `If-Match` (retrying on HTTP 412).
Every save and every refresh merges the content it reads: none skips the stored document because
its ETag equals the one of the last sync, as ETags made from the modification time repeat for
writes within one tick of the server's clock. A device that was offline for a long time merges its
edits like any other save.

Layout on WebDAV (and in the server's `DATA_DIR` for `SYNC_PERSISTENCE=disk`):

```
<base>/projects/<project-id>/project.json     name, timestamps, stats, thumbnail
<base>/projects/<project-id>/document.ybin    Yjs document state
<base>/projects/<project-id>/history/…         earlier versions of it (see Versions)
<base>/library/<item-id>/…                    the library: a card, a project file and a picture
```

The library ([library.md](library.md)) lies with the projects, so everybody who saves there shares
it. An item is written card last and read card first; deleting projects leaves it alone. Without an
editor server and without WebDAV it is in this browser, in the IndexedDB database
`3d-editor-files`. A project as one file that can be kept elsewhere is a
[project file](library.md#project-files).

### Several writers saving at once

Browsers, editor servers sharing one storage, and MCP agents through a server can save the same
project at the same moment. Every writer:

- **Uses an ETag only with its own content.** A read takes the ETag the GET response carries. When
  it carries none (servers that send none, browsers when CORS does not expose the header), the read
  takes the ETag PROPFIND reports both right before and right after the GET; when they differ,
  another write came between and it reads again, 3 times at most, then goes on without an ETag (and
  writes without `If-Match`). Reads that do not use the ETag (`project.json`, a server loading a
  project, reading a write back) are one GET. A write reports an ETag only when the PUT response carries
  one.
- **Writes with `If-Match` the ETag read** (`If-None-Match: *` for a new project). On HTTP 412 it
  reads, merges and writes again, 5 attempts at most; then the save fails and is retried later.
- **On WebDAV, checks and reads back**, as servers handle `If-Match` differently (table below):
  right before writing it checks that the document's ETag is still the one it read (HEAD, or
  PROPFIND when GET carries none) and sends the write next, with no request between (a new
  project's folders are created before the check, which finds no document; when the check cannot
  tell, because nginx's PROPFIND reports no ETag or the request failed, a GET tells whether another
  writer created the document meanwhile); after writing it reads the write back (one GET, or just
  the ETag when the PUT response carried one), and when another write replaced it, merges that one
  and writes again if it lacks the writer's changes.
- **Reads storage again later.** A server room that wrote to WebDAV reads the document again in the
  next refresh (every 60 s), before it is evicted (idle for `ROOM_IDLE_TTL_SECONDS`) and when the
  server stops, and writes its changes again if they are missing; it is not evicted while that read
  fails. A room that nobody uses reads the document again before the server opens it, unless it read
  it within the last 2 s; the server waits 5 s at most for that read (and for the check whether
  storage holds a project it deleted again, for the check whether a project has an id that is also
  the name of a loaded project, and for the listing of the projects that an MCP tool compares a name
  with, all below, and for MCP get_project's check of storage before it answers), and once a request
  stopped waiting for a read of a project, the requests that come while that read goes on wait for
  none of that project's reads: an MCP tool that asks whether a project exists and then opens it,
  deletes it, or checks storage before it answers, as get_project does, waits 5 s for that project's
  reads, not twice that (a listing of the projects waits for none of them, but it can itself take
  30 s, below). Browsers sync every 20 s while the project is open.
- **Stops within `SHUTDOWN_TIMEOUT_SECONDS`** (9 s by default). When the server stops (SIGTERM,
  SIGINT), it saves the projects it has loaded, waits for storage 2 s less than that (7 s by
  default, half of it below 4 s), and closes them; it exits `SHUTDOWN_TIMEOUT_SECONDS` after the
  signal at the latest. Docker sends SIGKILL 10 s after SIGTERM (`docker stop -t <s>`, Compose
  `stop_grace_period`), Kubernetes `terminationGracePeriodSeconds` (30 s by default) after it: set
  `SHUTDOWN_TIMEOUT_SECONDS` a second below that (29 for Kubernetes' default), so that storage that
  saves a large project slowly gets that time (with the default, a save that takes longer than 7 s
  is dropped; with storage that did not answer, the server used to wait until it gave up after
  20 s). It logs the projects whose save failed or did not finish at `error`,
  `projects not saved at shutdown`, with their ids and names: storage lacks their changes since
  their last save (a browser that had the project open still holds them, and its next sync stores
  them). When the time runs out before the server closed them (a request that does not end holds the
  shutdown), it names the projects with unsaved changes the same way, with the reason
  `the shutdown ran out of time before storage saved their changes`, and logs
  `shutdown timed out after <n> s, exiting`. A second SIGTERM or SIGINT during the shutdown does
  not stop it (`shutdown already running, signal ignored` at `warn`); a second signal used to end
  the server at once, without those lines. SIGKILL still ends it at once. The server also ends
  when the reader of its output closed the pipe meanwhile: it writes the lines it still holds once,
  as far as the pipe takes them, and exits (its exit used to wait for ever on such a pipe). Its
  render processes stop before it exits.
- **Does not bring back deleted projects** (next section).

`SYNC_PERSISTENCE=disk` checks `If-Match` and writes in one step under a lock, gives each version a
later modification time than the one it replaces (the ETag is `"<size>-<mtime>"`), and reads a
file's content and ETag from one open file. The server must be the only writer of its `DATA_DIR`.

What WebDAV servers do, from their sources (the integration tests run webdav-server as it is and
with ETags and checks added, like Nextcloud):

| Server                                          | ETag with GET                                   | ETag with PUT | `If-Match` and `If-None-Match` on PUT                                      |
| ----------------------------------------------- | ----------------------------------------------- | ------------- | -------------------------------------------------------------------------- |
| Nextcloud (Sabre/DAV)                           | yes                                             | yes           | checked (`Server::checkPreconditions`) before the PUT handler runs         |
| Apache `mod_dav_fs` 2.4                         | yes; weak (`W/`) for 1 s after a change         | no            | checked (`ap_meets_conditions`, strong comparison) before the body is read |
| nginx `dav_methods PUT`                         | `"<mtime in s>-<size>"` (hex)                   | no            | ignored (nginx checks `If-Match` only for responses with status 200)       |
| rclone `serve webdav` (golang.org/x/net/webdav) | mtime in ns and size, or a hash (`--etag-hash`) | yes           | ignored (a TODO in `handlePut`)                                            |
| webdav-server 2.6 (tests)                       | no; PROPFIND: md5 of the mtime in ms            | no            | ignored (it checks only the WebDAV `If` header)                            |

What this guarantees:

- Disk storage: no save replaces a change it has not merged.
- Nextcloud: its file locking (on by default) holds a shared lock on an existing file from before
  the `If-Match` check and needs an exclusive one to replace the file, so of two overlapping saves
  at least one fails with HTTP 423 (Locked), and both do when each upload ends while the other
  request still holds its shared lock. A failed save is retried later; nothing is lost. A file that
  does not exist yet has no lock: two writers creating the same project at once can replace one
  another.
- Apache checks `If-Match` before it reads the body, so two saves that read the same version can
  both pass the check, and the later write replaces the earlier one. nginx, rclone and
  webdav-server let a save replace any write that landed after the writer's ETag check, and one its
  check missed because the ETag stayed the same (nginx: same size within the same second;
  webdav-server: within the same millisecond).
- On WebDAV, the writer whose change was replaced writes it again at its next read of the
  document: its read-back right after the save, its server's next refresh, eviction or shutdown, or
  its browser's next sync. The change is lost from storage only when that writer stops (a server
  stopping or killed, its room evicted, a browser tab closed) after its last read, and the other
  save lands after that read.
- Apache sends a weak ETag for a second after a change, and a weak ETag never matches `If-Match`:
  a save within that second gets HTTP 412 five times and fails; a server room retries it 3 s later
  (with the default `PERSIST_DEBOUNCE_MS`), a browser at its next sync.

What it costs: a save that writes sends these requests for the document, then one PUT of
`project.json` (a server room also reads `project.json` first, with one GET):

| Server                                                                 | Requests for the document                                       | Document downloads |
| ---------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------ |
| ETag with GET and PUT (Nextcloud, rclone)                              | GET, HEAD (check), PUT, HEAD (confirm)                          | 1                  |
| ETag with GET only (Apache, nginx)                                     | GET, HEAD (check), PUT, GET (read-back)                         | 2                  |
| no ETag with GET or PUT (webdav-server, or `ETag` not exposed by CORS) | PROPFIND, GET, PROPFIND, PROPFIND (check), PUT, GET (read-back) | 2                  |

A new project adds one MKCOL per folder of `<base>/projects/<id>` (3 with the default base path
`/3d-editor`) before the check. A client that has not yet seen whether GET responses carry an
ETag sends a PROPFIND before the first GET whose ETag it needs. A save or refresh that has nothing
to write takes only the read. A server room that wrote to WebDAV downloads the document once more in
its next refresh (rooms with connected editors refresh every 60 s anyway). Listing projects reads
each `project.json` with one GET.

A server room saving one change to the tests' webdav-server on the same machine (base path
`/3d-editor`; medians of 7 saves of a 0.48 MB document and of 3 saves of a 134 MB one, ranges over
3 and 2 runs) took 45–49 ms and 1.56–1.68 s without ETags (8 requests, the document downloaded
twice), and 44–47 ms and 1.17–1.21 s with ETags in GET and PUT responses (6 requests). A refresh
that finds nothing new took 39–45 ms and 0.87–0.89 s, and 34–37 ms and 0.85–0.91 s.

A WebDAV server used directly from the browser must allow (CORS) the `PROPFIND`, `PUT`, `MKCOL`
and `DELETE` methods and the `Authorization`, `Content-Type`, `Depth`, `If-Match` and
`If-None-Match` request headers, and should expose `ETag`: without it, every save takes the
requests of a server that sends no ETag (above).

### Deleted projects

A project can be deleted (in a browser's project list, with the REST API or the MCP
`delete_project` tool) while other servers and browsers have it open. They follow one rule: a
writer stores a project that is gone from storage again only when it holds changes made since its
last read or write of storage (unsaved changes), and so keeps that work; otherwise it writes
nothing.

- A writer that saved its changes has none left: when the deletion lands right after its write
  (its read-back finds no document, or its write of `project.json` finds no folder), it writes
  neither the document nor `project.json` again (writes never create a project's folder that is
  gone; they used to, which left a `project.json` that every server listed without a document).
  When another writer's save replaced its write without its changes (servers that ignore
  `If-Match`) and the deletion came after that, those changes count as unsaved only if the
  writer's own save finds the replacement in its read-back and writes with `create`: a room's save
  of unsaved changes, a browser's sync while its copy holds insertions beyond its record (below),
  or Save. That save stores the project again. When the replacement lands after the writer's
  read-back confirmed its write and the deletion comes before the writer's next read, that read
  writes nothing unless the writer made changes since, or the person saves in a browser (a room's
  refresh does not create a document, and the browser's record holds the replaced write): those
  changes are gone with the project.
- A server room learns of the deletion when it reads storage: in the periodic refresh (rooms with
  editors connected, and rooms that wrote to WebDAV since their last read), in its read-back,
  before eviction or at shutdown when it wrote since its last read, and before the server opens a
  room that nobody uses (no editor connected, no MCP session, no unsaved changes), unless that
  room read storage within the last 2 s. Without unsaved changes it writes nothing. A room that
  nobody uses is then closed (right away, or by the next check for idle rooms, every 60 s by
  default), and the server answers like the one that deleted the project: it does not list or
  open it (MCP tools answer that the project was not found), and closes sync connections to it
  for an hour (code 4404, below). A room in use stays open, and a change made in it saves the
  project again. The server logs both at `info`:
  - `project deleted from storage elsewhere: not saved again unless it changes on this server`
  - `project deleted from storage elsewhere: saved again with the changes made on this server`
- A server lists what storage lists, and the projects whose rooms are in use or have unsaved
  changes. When storage does not list a loaded project that nobody uses, the server asks whether its
  document is still stored (its `project.json` may be unreadable), and waits 5 s at most for the
  answer (without one, the project counts as stored): when it is not stored, the room reads storage
  and is closed. When listing storage fails, the server lists the projects it has loaded and logs
  `listing projects failed` at `warn`. When storage lists its projects but reading the
  `project.json` of some of them fails, it logs the same, with the reason
  `could not read the project.json of <n> of <m> stored projects (<reason>)`, and lists the projects
  it has loaded and those whose `project.json` it read (such a project used to be left out without a
  word, as if it did not exist; then one unreadable `project.json` made the server list only the
  projects it had loaded, so tools found none of the others by name, and `create_project` gave their
  names to new projects). A browser's project list shows the projects whose `project.json` it read,
  and the reason. A project missing from a listing is missing from the name checks too: tools do not
  find it by name, and `create_project`, `rename_project` and the REST API do not refuse its name. A
  `project.json` that is not a JSON object lists no project, as a missing one; one whose `name`,
  `created_at` or `updated_at` is missing or not a string lists its project as `Untitled`, with `''`
  for `created_at` and `created_at` for `updated_at` (it used to fail every listing). A storage
  request that gets no complete answer fails after 30 s (on WebDAV; also one whose answer stops
  coming), with the reason `<method> <path> got no complete answer within 30 s`, so with storage
  that accepts connections and does not answer, listing the projects (MCP `list_projects`,
  `GET /api/projects`) takes 30 s before the server lists the projects it has loaded
  (`list_projects` then says `storage_listing_failed`). A request that names a project the server
  has not loaded (an MCP tool, REST `DELETE /api/projects/<id>`) reads its `project.json` (without
  one, its document): when that read fails, the request fails with
  `could not read project <id> from storage (<reason>)`, on WebDAV after 30 s with storage that does
  not answer (it used to answer that the project was not found, after 90 s). MCP tools take a
  project's id or name and try the id first, and a name such as `Lighthouse` is a valid id too: when
  a project the server has loaded has that name (ignoring letter case), storage that fails, or does
  not answer within 5 s, leaves the name to find that project (such calls used to fail with that
  error while storage failed, also for the agent working on the project); while a read that a
  request stopped waiting for goes on, the requests that name the project, or check storage for it
  as get_project does, do not wait for storage again. A name is compared with the projects the
  server has loaded and those storage lists together, as `list_projects` lists them (exactly, then
  ignoring letter case; several projects with the name are an error that lists their ids): the
  names of the loaded projects used to be compared first, so a loaded project hid one that was only
  in storage with the same name (a browser does not check names), or with the exact name when the
  loaded one matched only ignoring letter case. The listing for a name lists the projects folder
  once (WebDAV: one PROPFIND) and reads the `project.json` of a stored project that the server has
  not loaded only when it has not read it before, when it had no `project.json` then (a writer
  that creates a project writes its document first), when the listing reports another ETag or
  modification time for its folder (where it reports neither, as the disk does: another ETag of the
  `project.json`, a stat), or a minute after it last read it; `list_projects` reads every
  `project.json`, and a lookup then compares the names it read. WebDAV servers whose folders keep
  their ETag when a file in them is written again tell no change: a project that another writer
  renamed is compared by its new name within a minute there, or at once after `list_projects`
  listed it. A project the server loads is read again once it is closed. It read every
  `project.json` at every lookup before (202 requests per call with 200 projects on WebDAV). The
  lookups that come while a listing goes on share it. When the server has loaded a project of that
  name, a lookup waits 5 s at most in all for storage (the check of the name as an id, then the
  listing), and not for the listing while a read of a loaded project of that name that a request
  stopped waiting for goes on; when the listing fails, or has not answered by then, a name that a
  loaded project has finds that project among the loaded projects only (the tool's result says so in
  `project_note`, `delete_project` deletes nothing by such a name, and the error when several loaded
  projects have the name says so too; while the listing goes on, the request waits for none of that
  project's reads, so get_project waits 5 s in all), and a name that none has waits for storage as
  long as it takes (for the check of the name as an id, then the listing; 30 s per request with
  storage that does not answer). When the last listing took longer than 5 s (storage that lists
  slowly), a lookup does not wait for one: a name that one project has in the last listing that
  listed storage, made within the last minute, finds that project at once (with a `project_note`
  that says how old that listing is), and a new listing goes on; a name that it does not settle
  waits for that one (each round of listings used to cost a lookup 5 s: 5 s every second or third
  call while listing took 6 s); one that a loaded project has waits for it 5 s at most in all (it
  waited as long as that listing took), then the last listing answers: several projects with the
  name are an error that says how old that listing is. A name that nothing matches while listing
  storage fails, or reading some `project.json` files fails, gets an error that says so and to try
  again once `list_projects` no longer has `storage_listing_failed: true`, instead of
  `There are no projects yet`.
- The server that deleted a project closes sync connections to it for an hour (they would upload
  a browser's copy as a new project), but lists and opens it as soon as storage holds it again
  (another writer saved its unsaved changes). It asks storage whether it does when a request needs
  the project (opening it, listing projects, a sync connection), and waits 5 s at most for the
  answer, once (the requests that come while that check goes on, after one stopped waiting for it,
  do not wait): without an answer, the project counts as still deleted, and the requests after the
  answer find it.
- When the server deletes a project (REST `DELETE /api/projects/<id>`, MCP `delete_project`), it
  deletes the stored files first: until storage has deleted them, the project's room serves its
  editors and agents, and from then on it saves nothing (a save would store the project again). Only
  then does the server close the project's sync connections, with code 4404 (`project deleted`). The
  deletion first waits for the project's earlier reads and writes of storage (a load of the project,
  the read before the server opens a room nobody uses, saves) 5 s at most in all, and not at all
  while one that a request stopped waiting for goes on (the rule above); when they have not
  finished, it deletes nothing, then or later. One deletion of a project runs at a time (another one
  asked for meanwhile waits for it, and after one that deleted the project finds it deleted), and
  requests that would load the project from storage wait for the deletion. When nothing was deleted,
  or storage fails to delete the project (on WebDAV: the DELETE fails, gets no answer within 30 s,
  or is answered with 207 Multi-Status because some files were not deleted), the room goes on
  serving and saving, its connections stay open, the server does not count the project as deleted,
  and the request fails: REST answers 503 with `{error}` (as the other project routes do when
  storage fails; it used to answer Fastify's 500, which logged the failure a second time) and MCP
  `delete_project` an error, which say that the server could not delete the project from storage and
  why (when nothing was deleted:
  `storage did not finish this project's earlier reads and writes within 5 s`, or
  `storage has not finished a read of this project that a request stopped waiting for after 5 s`
  when the deletion did not wait because such a read went on), that nothing was deleted or that
  storage may still hold all or part of it, that the project stays open on this server for its
  editors and agents (when it is loaded), and to delete it again. With storage that accepts
  connections and does not answer, a deletion fails after 5 s (its waits; at once while such a read
  goes on) or after 30 s (its own request: the DELETE or, for a project the server has not loaded,
  the read of its `project.json`). The server logs `deleting project failed` at `warn` once for each
  failed deletion, also when storage cannot tell whether the project exists. A new connection to a
  project it deleted, or whose room it closed after finding the project deleted from storage, the
  server accepts and closes at once with code 4404 (browsers cannot read the status of a refused
  WebSocket upgrade: they took HTTP 410 for a lost network and connected again and again). A browser
  whose connection is closed with that code says that the project was deleted on the server, shows
  `Deleted on server` in the status bar (sync status `deleted`, a red dot; the tooltip says what the
  browser does with the project), and no longer connects to the server for that project by itself;
  it keeps its copy and its edits, in IndexedDB and in its other tabs, and syncs with WebDAV by the
  rules above. Reloading the page, or Save (Ctrl+S), connects again; while the server has the
  project deleted it closes that connection the same way, and the page says nothing more (a reload
  says it once again). It says so again for a new deletion, after a room of the server took one of
  its connections (the server held the project again).
- With WebDAV through the server (`WEBDAV_URL`, the `/dav` proxy), WebDAV is the server's
  storage: a browser says once that the project was deleted, whether the server's connection or a
  WebDAV sync tells it first, and the server's message says that a change or Save stores the
  project on the server again. When a WebDAV sync then finds the project stored there again (this
  browser's change or Save stored it again, or another writer did), the browser connects to the
  server again, which opens the project again, and the page syncs live again. With WebDAV used
  directly, the browser's storage tells nothing about the server's, and it does not connect again
  by itself.
- A browser remembers in localStorage, which all its tabs share, per project and WebDAV store, the
  state vector of the stored states its syncs read or wrote (also of a write another writer
  deleted right after). When the store no longer has a project the browser synced before, a tab
  stores it again only if its copy holds changes made since (its own, or ones it received live
  from others); else it shows `WebDAV deleted` in the status bar, says once that the project was
  deleted (on another device, or in this browser), and keeps its copy. A later change, or Save
  (Ctrl+S), stores it again and says so. Changes that only delete things do not count: they are
  gone with the project. A project the browser never synced with that store is uploaded, unless
  a tab of this browser deleted it.
- Deleting a project in the browser keeps that record and notes the deletion before it deletes
  the WebDAV copy, so that the browser's other tabs that have the project open follow the rule
  (they used to upload it at their next sync, as a project they had never synced). It does not
  sync the open project a last time first, and waits for a sync that is running: either could
  land after the deletion.

Limits: a browser that connects to a server more than an hour after the deletion (or to another
server that has no room for the project, or one restarted since) uploads its copy over the sync
connection, and the server stores it as a new project: it cannot tell such a copy from a project
created offline. A browser with no record of syncing a project (a private window, blocked storage,
or a project it last synced with an earlier version) treats it as never synced. The records stay in
localStorage after a project is deleted. nginx with `create_full_put_path on` creates missing
folders on PUT itself: a deletion between a save's document and its `project.json` leaves that
`project.json`. Servers list such a project under the name in its `project.json` and open it with an
empty scene; its first change stores a document again. The server writes no name into that scene's
document (a name the server wrote would be a new write of the name, and a browser that renamed the
project in its copy of the full document could lose its rename when the two copies merge, as Yjs
resolves two concurrent writes of one key by client id): agents, and editors wherever they show the
project's name (the title, the Scene tab, the names of rendered and exported files, messages,
project lists), see the name in `project.json` instead, saves keep it there, and the document gets a
name when someone renames the project. Browsers get that name from the server after their first sync
with it (`GET /api/projects/<id>`), or from WebDAV (they read `project.json` once: before a sync
that can write it, or after a sync that leaves the document without a name); until then they show
`Untitled`.

## Moving pictures

The pictures of a [moving picture](film-editing.md#moving-pictures) are not in the project document,
which names only their folder. The server keeps them in `<DATA_DIR>/movies`, apart from the
projects: one JPEG or PNG file per picture, a smaller copy for playing where it is wider than 640
pixels, and the OpenEXR file of its light where it came with one. A folder is never changed after it
is written, so projects share it: a copy of a project, and every version of it, shows the same
pictures.

| What             | How                                                                              |
| ---------------- | -------------------------------------------------------------------------------- |
| Room for all     | `MOVIES_MB`, 20,480 by default; 0 takes none in. Beyond it: code `MOVIES_FULL`   |
| One file         | At most 8 GB, 14,400 pictures, and 30 minutes of work                            |
| Disk             | 2 GB stay free                                                                   |
| Taken out        | Once a day: folders nobody has used for 30 days and no stored project names      |
| Deleted projects | Theirs go the same way, 30 days after they were used last                        |
| Backups          | `movies` belongs to them: a project document alone shows grey cards in its place |

The server writes beside each folder which projects it has opened that name it. A project that no
server with this folder ever opened, such as one copied by hand on WebDAV, is not counted: open it
once within the 30 days. Files are read over `GET /api/projects/:id/movies/:files/:name`, and sent
with `POST /api/projects/:id/movies?as&name&fps&look&sound`, which answers with the operator calls
that bring the result into the project.

## Versions

Undo belongs to the tab or the agent that made the changes, and ends with it. What a project was an
hour ago, or before somebody else replaced a scene, is kept by the server: a **state** of the whole
project, every time there is a reason for one.

| Reason (`why`)                           | When                                                                                                                                                                                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto`                                   | After 15 minutes of work since the last one; and what was there before the first change of people after the project was opened                                                                                                                                |
| `before an agent's work`                 | At the first change of an agent's session, unless a state is younger than five minutes                                                                                                                                                                        |
| `before <operator>`                      | Before an operator that deletes or replaces much: the list is `CAREFUL_OPERATORS` in `packages/core/src/history/careful.ts` (shots from the script, breakdowns, deleting a person, a set or more than five objects …). Once in a minute for the same operator |
| `approved <shots>`                       | At every approval ([film-editing.md](film-editing.md))                                                                                                                                                                                                        |
| `exported`, `published <name> <version>` | At a film export; publishing it keeps that very state                                                                                                                                                                                                         |
| `before restore`, `before taking back`   | Before something goes back                                                                                                                                                                                                                                    |
| `named`                                  | Somebody asked for it                                                                                                                                                                                                                                         |

Each says when, who had worked since the one before, and how many shots, seconds and objects it has.
When nothing has changed since the last state, none is added: that one gets the name.

**How long.** All of the last two hours stay, then one an hour for a day, one a day for 30 days and
one a week after that. What was named, approved or published stays until somebody removes it.
`HISTORY_MB` (1024) is the most one project's states may take; above it the oldest passing ones go
first, and a state that does not fit beside those that stay is not kept. The server logs what it
lets go (`older states of a project let go`). `HISTORY=off` keeps none.

**Where.** Beside the document, on every kind of storage:

```
<base>/projects/<project-id>/history/index.json                  a line for each state
<base>/projects/<project-id>/history/20261228T140500Z-<id>.gz    a state: its line, and the document
```

A file holds the whole document, or what changed since a whole one that is kept too (usually some
hundred kilobytes for a film of 80 MB). Several servers may write at once: a file is written first,
its line after it with `If-Match`, and a file whose line another server wrote over gets it back when
the versions are listed. A server without storage keeps them in its memory, at most 128 MB for a
project, until nobody has the project open. Deleting a project deletes them; a desk state that is
imported is another project and begins without.

Work does not wait for any of this. What a state holds is read from the document at once; packing
and storing come after it, and when storage is full or away the server logs it
(`keeping a state of a project failed`, metric `history_states_total{what="failed"}`) and saves the
document as ever. For a film of 79 MB reading took 3 to 10 ms, and about 160 ms for the first whole
state, which cannot be read in parts while others write: as long as each saving of the document
takes.

### Going back

| Way              | What happens                                                                                                                                                                                                                                                                                               |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compare          | Says in words which shots look, sound or last otherwise, which are gone or new, which people and sets are gone, and whether the script changed, against the project as it is or another state                                                                                                              |
| Open beside      | Makes a project of the state ("Small Lights, 28 Dec 14:05"), which can be deleted without a trace                                                                                                                                                                                                          |
| Take things back | People with their acting, sets, props, effects, as they were. One that is there still is replaced in its place                                                                                                                                                                                             |
| Take shots back  | The entry and its place in the film, camera, film settings, the keys of everybody in its frames, strips and markers. At the seams the curves are held, so the shots beside it stay as they are; when it lasted longer or shorter, what follows moves. With things as well: only what these do in the shots |
| Restore          | The whole project as it was                                                                                                                                                                                                                                                                                |

Each is the difference to the project as it is, written as one change: everybody who is connected
sees it, and one undo of whoever did it takes it back. Taking back and restoring keep a state
before. The answer says what was replaced and what is still otherwise. Nothing is taken into a shot
that is approved, nor is a thing taken back that would show one otherwise, and a restore that would
change one is refused until it is told that the approval goes (`approved: true`). What counts is
what is seen of it: its camera, people, sets and lamps, beside its record.
[Cuts](film-editing.md#other-cuts) put aside since stay.

What others change while it is worked out stays. When it is something that goes back as well, a shot
that is added to the list of shots for one, it is worked out again; after the third time nothing is
written, and the answer says so (code `CHANGED_MEANWHILE`, HTTP 409).

A sound, title or picture of a shot that is in another shot by now stays there, and the shot that is
taken back gets one of its own. A line is in the film once: it goes back, and the answer says from
where; out of an approved shot it is not taken.

**A thing comes back alone.** What it hangs from, lies in or shares with others stays as it is now,
and so do people who hang from it: a hat does not bring back what its wearer did, nor a boat what
somebody does on board. What it hung from is added only when it is gone, and a hat whose wearer is
gone comes with them. Things that came to it since stay; its own parts that were made since go, and
are named.

Somebody does in each shot what they did in it: when the scene has got time since, or lost some, it
goes into what comes back as well, as far as the shots both states have tell where; else the answer
says so. Who hung from something that is gone by now is back where they stood, without it.

Surfaces and pictures that things of one call share come back with them; what others use too stays
as it is now, and is named. What a thing has got since and nothing uses any more goes, so the
project is as large as it was. A thing that was deleted and made again comes back beside the new
one: the answer gives the name it has now, and says who has its role.

Agents have [`project_history`](mcp.md#earlier-versions), and `film_frames {state}` draws a film as
it was; in the browser it is _File → Versions…_. Both use the same service
(`apps/server/src/history`), as do the routes:

| Route                                                        | What it does                                            |
| ------------------------------------------------------------ | ------------------------------------------------------- |
| `GET /api/projects/:id/history?limit=&query=`                | `{states, total}`, newest first                         |
| `POST …/history {name, who?}`                                | Keeps the project as it is                              |
| `PATCH …/history/:state {name}`, `DELETE …/history/:state`   | Names a state (`null`: takes the name away); removes it |
| `GET …/history/:state/compare?with=`                         | What is otherwise now, or in the state `with`           |
| `POST …/history/:state/open {name?}`                         | A project of it: 201 `{id, name, state}`                |
| `POST …/history/:state/restore {approved?, who?, patch?}`    | Goes back to it                                         |
| `POST …/history/:state/take {things?, shots?, who?, patch?}` | Takes some of it back                                   |
| `GET /api/projects/:id/film/sheet?state=`                    | A sheet of pictures of the film as it was               |

`:state` is an id, a name or `last`. With `patch: true` the server changes nothing and answers with
the change (core `readPatch`), which the browser writes into its own document, so that its own undo
knows it. A change names its project and carries a hash: one that is damaged, or for another project,
is not written at all.

**File → Versions…** lists the states by day, with why, who and how much there was; those that stay
are bold. Choose one to see what is otherwise now, a row for each shot, person and thing, with _Look_
(the shot then and now) and _Take Back_; the field below takes anything else back by its name.
_Restore All of It_, _Open Beside_, _Rename_ and _Remove_ are above them, and the field over the list
keeps the project as it is under a name. It needs an editor server, which the window asks about the
project as this browser shows it. On a phone the list and the chosen state show one at a time.

## Real-time sync

Every open project connects a WebSocket to `/sync/<project-id>` on the editor server. The
protocol is Yjs sync + awareness (presence) plus JSON RPC and control frames
(`packages/core/src/sync/protocol.ts`). Tabs of the same browser additionally talk over
`BroadcastChannel`, which also works offline.

- Changes appear on every device that has the project open, typically within one network round
  trip. Peers are shown as avatars; click one to follow that user's viewport.
- A device that was offline merges automatically when it reconnects.
- Share a project with _File → Copy Share Link_; opening the link on another device joins the same
  live session (and, with WebDAV, the project also shows up in that device's project list).
- Project names are unique on a server, ignoring letter case: MCP agents and the REST API cannot
  create or rename a project to a name another project has. Projects created in a browser (also
  offline) and renamed in the editor's Scene tab are synced as they are, so a duplicate name can
  still appear; tools then refer to such a project by its id.

`SYNC_PERSISTENCE` controls what the server does with live rooms: `memory` (rooms live while
devices are connected plus `ROOM_IDLE_TTL_SECONDS`; browsers keep their own copies; lost when the
server stops), `disk` (`DATA_DIR`, recommended for Docker so MCP-created projects survive restarts),
or `webdav`. Without it the server uses `webdav` when `WEBDAV_URL` is set, `disk` when `DATA_DIR`
is set (the Docker image sets it), and `memory` otherwise; the active mode is logged at startup
and reported by the MCP `get_project` tool.

### Changes the server cannot hold

The editor server keeps every project it has open in its own JavaScript heap. Its operators refuse
what a project cannot take (`apps/server/src/render/memory.ts`: one project's meshes, objects,
keyframes and images, with what a save of it takes for a moment, may take half of the heap less
what the server keeps for its other work, the larger of 256 MB and a quarter of the heap; all open
projects together have a limit too). Changes that browsers send are held against the same limits:

- Before the server applies changes a sync connection sends (sync step 2 or an update), it measures
  what they add in the terms these checks count (`apps/server/src/sync/update-size.ts`: new objects,
  meshes and other datablocks, keyframes, drivers, mesh geometry with its shape keys and vertex
  groups, and images): 3–15 µs for a small change (applying it takes 25–102 µs), 0.23–0.41 s for an
  update of 10,000 linked cubes (8 MB; applying it takes 0.42–0.80 s), in runs on a machine shared
  with other work. The measure takes memory by the structs of the update, not by the clock units
  they declare (a few bytes can declare a billion). Changes and deletions of what the project has
  are applied as before, also in a project already past its limit, so such a project can still be
  edited and made smaller. An update the measure cannot read goes on only when Yjs's own reader
  reads all of it (without applying it): it is applied without the check and logged as
  `sync changes applied without the memory check: the measure could not read them` at `warn`. One
  that Yjs cannot read either (a truncated update, say: Yjs would add the structs it read before it
  fails on the rest) is applied nowhere, and the connection gets a control error with code
  `BAD_MESSAGE`. Stored documents that the server loads or merges are read the same way: one that
  Yjs cannot read is not loaded, and a save or refresh that reads one fails and is tried again.
- Changes the project cannot take are not applied: the server sends that connection an error with
  code `OUT_OF_MEMORY` (for example "changes not applied on the server: they add 5,999 new objects
  to the project, and the project's meshes, objects, keyframes and images would then take about 63
  MB of memory … Delete objects and meshes the project no longer needs, then Save (Ctrl+S) to send
  it to the server again"), logs `sync changes not applied: the project cannot take them` at `warn`,
  and closes the connection with code 4507 (`OUT_OF_MEMORY_CLOSE_CODE`). When the reason names what
  agents' undo histories keep (`… MB of it kept by agents' undo histories`), the message ends with
  when that is freed, as the agents' refusals do. The project's other connections go on and get
  nothing of those changes.
- The browser keeps the project with its changes (in IndexedDB, in its other tabs, and in WebDAV
  when it saves there directly), says once why the server did not take them, shows
  `Too large for server` in the status bar (sync status `refused`, a red dot; the tooltip has the
  server's reason), and no longer connects to the server for that project by itself. Save (Ctrl+S)
  or a reload connects again: once the person deleted what the project no longer needs, the server
  takes the project again; else it refuses the changes again the same way.
- WebDAV through the server (`WEBDAV_URL`) is the server's storage, which its rooms read and every
  editor of the project syncs with. A browser with live sync writes the project's document there
  only once the server answered that it holds what the write stores (a ping sent after the
  connection's sync step 2: the server handles a connection's messages in order and answers none
  after it refused its changes), waiting 20 s at most; after a refusal it writes nothing there until
  the server answers so, also in a page loaded again. So changes the server did not take reach
  neither its storage nor the other browsers; WebDAV's status shows `error` with "the server did not
  take this project's changes, so WebDAV through it gets them only once it does", and Save (Ctrl+S)
  first connects again, then writes once the server took the project; it connects once per Save, not
  again after the write when the server refused the project's changes again. A browser without live
  sync (turned off in its preferences) writes as before.
- A stored project is loaded only when loading it and saving it once fits into the free heap, less
  what the server keeps for its other work (`apps/server/src/sync/project-memory.ts` `loadNeed`: 4.5
  times what its objects, datablocks and keyframes count, 6 times its images; measured: 451 MB for
  10,000 linked cubes, estimated at 472 MB). Else MCP tools fail with code `OUT_OF_MEMORY` ("project
  '<name>' (<id>) was not loaded on the server: loading it and saving it would take about 709 MB of
  JavaScript heap for its 15,000 objects, … Open it again once the server has more heap free …, or
  start the server with a larger heap (NODE_OPTIONS=--max-old-space-size=<MB>)"), the REST API
  answers 507 with `{"error": "<that message>", "code": "OUT_OF_MEMORY"}`, browsers get it and close
  code 4507 (the browser says "The server did not open this project: <reason>", shows what it holds
  of the project and does not sync it with the server until Save or a reload), and the server logs
  `project not loaded: the server cannot hold it` at `warn`.
- A state another writer stored (a browser that saves what the server did not take to WebDAV
  directly, or without live sync; another server) is not merged into the project the server has open
  when it adds what the project cannot take: that save or refresh fails, logs
  `changes in storage not merged: the project cannot take them` at `warn`, and is tried again later;
  the server stores its own changes once storage holds a project it can take.

## Offline / PWA

The service worker precaches the whole application, so after the first visit the editor starts
without a network connection at its address: `/`, or the path it is [served under](subpath.md),
with any query such as `?project=`. It can be installed as an app (desktop and mobile) and registers
file handlers for `.glb`, `.gltf`, `.obj`, `.stl` and `.ply`. When a new version is deployed it
installs in the background and waits, and the top bar offers **Update available — reload**: the
new version takes over and the page reloads (left alone, it takes over once every page of the old
one is closed). While a page of the director's desk is open in the same browser storage partition
(the desk opened on its own at `desk.html` next to the editor, `/desk.html` at the root, or
embedded by a host on the same site), Update waits
too, so that the files of a running desk never change under it, and the editor says
"A director's desk is open in this browser; close it to update": close the desk, then press Update
again. A desk embedded by a host on another site has a service worker of its own in that site's
partition and holds nothing back ([embedding](embedding.md#offline)).
