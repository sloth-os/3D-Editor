# Things from other projects, and a library of your own

A character made for one film can play in the next one. Everything a project holds can be brought
into another project: people and creatures, whole places, props, effects, lamps, materials,
movements, sounds and the look of the picture. What is worth keeping goes into a library, which
every project can take from; a whole project is saved as one file and opened again from it.

Code: `packages/core/src/library`, `apps/server/src/library` and `apps/web/src/library`; operators:
`library.*`; tools for agents: `library_*` ([mcp.md](mcp.md)). Models from outside, free ones among
them, come from the [model store](model-store.md).

## What a project offers

`library.things` lists it, by kind:

| Kind         | What it is                                                                  | What comes with it                                                                                               |
| ------------ | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `CHARACTER`  | An actor: a film character, a creature, a mannequin                         | Its parts, rig, face, surfaces, and its role: voice, colour, notes                                               |
| `SET`        | A place of the film ([film-sets.md](film-sets.md))                          | All that lies in it, its marks and camera spots, its light and its sky, and the own models it shows (`set.swap`) |
| `OBJECT`     | A prop, a vehicle, a rig, a text: an object with all that hangs from it     | Surfaces, modifiers and what they need, its moving parts                                                         |
| `EFFECT`     | Fire, rain, a swarm, a crowd, a water                                       | Its lamps and pieces                                                                                             |
| `LIGHT`      | A lamp, or a whole light rig                                                | Its lamps and targets                                                                                            |
| `COLLECTION` | A collection that is no set                                                 | Everything in it, and the collections below it                                                                   |
| `MATERIAL`   | A surface                                                                   | Its pictures                                                                                                     |
| `CLIP`       | A movement of the library of clips ([film-animation.md](film-animation.md)) |                                                                                                                  |
| `SOUND`      | A recording, or a recipe of the sound generators                            | The words spoken in it; in the next film it is no take of a line                                                 |
| `LOOK`       | The look of the film's picture ([film-look.md](film-look.md))               | Its look-up table                                                                                                |

A thing is named by its name, by `KIND:name` where two kinds share a name (`SET:Lamp Room`), or by
its id. An object that lies in a set or hangs from another one is no entry of the list, nor is a
collection with nothing but light rigs or the makings of crowds and effects in it, but each can be
taken by its name all the same. Where an object shares its name with its surface or its sound, the
name means the object. What an effect is made of is one thing: a flag and its pole, something that
breaks with its pieces and their dust.

## How it comes

What belongs to a thing comes along; the thing itself does not drag the rest of the film with it:

- **What it needs is taken as well:** its data, surfaces, pictures, fonts and clips, the objects its
  modifiers, emitters and instances use, and the empties its constraints aim at.
- **What it only had to do with there stays behind:** the parent it hung from (it keeps the size and
  the turn it had), who held it and whom it looked at, the water it floated on, the people a lamp
  was made for, the posts a rope is tied to (its ends are held where they hang). `warnings` names
  what was left behind when it changes what is seen.
- **It comes without its acting.** A character stands at rest, upright and with its arms down,
  without the walks, looks, words and gestures of its old film. A prop comes without the ways it
  went, the path it followed among them, but its own parts go on moving: the wheel of a mill turns,
  a flame flickers, and what breaks is whole until then. A set keeps all of its movement. With
  `motion: true` everything comes with the keys it had, at the frames they were at; who looks at
  somebody, or is carried by somebody, needs them to come too, in the same call, and `warnings` says
  so when they do not.
- **Its names stay** unless they are taken: `Mira` becomes `Mira.001`, a second set `Lamp Room`
  becomes `Lamp Room 2`, with its parts.

Everything new gets ids of its own, so the same thing can be brought in twice. Pictures, sounds and
fonts that the project has already, byte for byte, are not stored again.

## Where it goes

`at` says where it comes to stand: a character with its feet, an object with its lowest point, a
lamp or an effect with its origin; with `motion` that is the place it has at the current frame. What
a thing is made with (the block that cuts a hole into it, the empty it is mirrored at) keeps its
place beside it. Without `at` that is the 3D cursor; several things keep their places among each
other. A set stays where it stood, since sets lie on top of each other and each shot shows its own.
A lamp or an effect keeps the height it had when `at` is left out, or with `keep_height`.
`keep_place` leaves everything where it was in its project.

In a film, a thing belongs to the set it stands in and is seen with it alone, as effects are
([film-effects.md](film-effects.md)): `set` names another one (`null`: none, seen everywhere),
`scene` has it seen in some script scenes alone. People belong to no set, since they go from place
to place, nor does an object that the script names in scenes of several places: the lantern that
somebody carries home. A new set is entered in the film's sets; with `scene`, the shots of that
script scene play in it, under its sky. A character that has the name of a role of the cast without
an actor is cast in it, so that a script can come first and its people afterwards; `role` names
another one, for one character at a time. A role the film does not know yet is added with its voice.

What was brought in remembers where it is from: `library` in the custom properties of the object, or
of the set's root, with the project, the item and which saving of the item it was.

## Bringing it up to date

A character that was changed in the library, or in the film it is from, is brought up to date where
it plays with `library.update`: its shape, rig, clothes, hair and surfaces become those of the new
version, while its place, its acting, its looks and what it holds stay as they are in this film. The
same goes for a figure from another program ([film-characters.md](film-characters.md)), which takes
the place of such a figure but not of one of the film's own characters, and for props and other
objects. What somebody changed here on the thing itself is replaced: the answer lists the parts,
those of a figure included: `changed`, `added`, `removed`. A duplicate made here is brought up to
date by itself, without touching the first one. Sets are not updated, since every film dresses them
for itself.

Every saving of an item counts one up (`revision`). The **Library** row of the Object tab says where
a thing came from, and offers **Bring Up to Date** when the library has a later saving of it than
the one that was brought in. Any part of a figure may be selected for it.

## Project files

A project file (`.3dproject`) is a ZIP archive with the whole project, or with some of its things:

| Entry           | Holds                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `project.json`  | `format` (`3d-editor-project`), `version` (1), name, when and with what it was saved, `things` |
| `document.ybin` | The document as it is stored ([storage-and-sync.md](storage-and-sync.md))                      |
| `picture.png`   | A small picture (optional)                                                                     |

**File → Save a Copy…** in the browser downloads it, as the project is in that browser at the
moment. **File → Open File…**, a file dropped on the list of projects or on the viewport, and a file
opened with the installed app all ask the same: open it as a project of its own, or take things from
it into the project that is open. The server gives and takes files at `GET /api/projects/:id/file`
and `POST /api/projects/file`, up to 256 MB; a whole project it gives has no picture in it. A file
is read with care: no entry but these is looked at, sizes are checked before anything is unpacked,
and a file of a later version is refused with a word on why.

The pictures of [moving pictures](film-editing.md#moving-pictures) are not in the file: they stay on
the server, and a project or a thing that is opened on the same server shows them. On another server
grey cards stand in their place, and `film.check` names them (`movie_missing`), until the films are
brought in there again.

## The library

An item of the library is a project file with one thing, and a card that says what it is. The
library lies beside the projects, in the same storage:

```
<base>/library/<item id>/item.json        the card: name, kind, tags, what is in it, when it was changed
<base>/library/<item id>/item.3dproject   the thing
<base>/library/<item id>/picture.png      what it looks like
```

So it is on the server's disk or on the WebDAV server where the projects are, one library for
everybody who works there, agents included. A browser without the editor server uses the WebDAV
server it saves to, else its own storage (IndexedDB); it then draws the pictures itself, in a
worker. The embedded desk ([embedding.md](embedding.md)) has nothing of this: its host keeps a
library of its own. A place that has no room or refuses to write says so, and keeps no half item.

With an editor server that keeps the library, the server reads the project it takes a thing from:
saving waits for the project to be synced with it, and is refused with a word on why where sync is
off.

| To do this          | In the browser                                           | An agent                                               |
| ------------------- | -------------------------------------------------------- | ------------------------------------------------------ |
| Keep a thing        | Object menu → **Save to Library…**, for what is selected | `library_save`                                         |
| Keep another thing  | The same window, **Something else of this project…**     | `library_save {thing}`                                 |
| Look through it     | Assets tab, **My library**                               | `library_list`                                         |
| Take from it        | Its card's **Add**, or drag it into the viewport         | `library_add {item}`                                   |
| Take from a project | File → **Append…**: another project, or a project file   | `library_list {project}`, `library_add {from, things}` |
| Update              | The Object tab's **Library** row                         | `library_add {update}`                                 |
| Change an item      | Save the thing again under the same name, **Replace it** | `library_save {replace: true}`                         |
| Rename it, its tags | The card's menu                                          | `PATCH /api/library/:item`                             |
| As a file           | The card's menu, **Save as File**                        | `GET /api/library/:item/file`                          |
| Throw one away      | The card's menu                                          | `library_remove`                                       |

**Save to Library…** keeps the whole figure when a part of it is selected and the set when one of
its pieces is; the window offers what else the selection may mean. An item is kept with its acting,
so a card's menu has **Add with Its Acting** too. **Add** brings a thing to the 3D cursor, a card
dragged into the viewport lands where it is dropped. **Append…** lists the things of the other
project by kind, several are brought in together, and it can say with their acting or without, which
set they belong to and in which script scene they are seen. Each is one step of the undo.

The picture on a card is drawn by the film's renderer: people as one meets them, a place as its
first camera sees it, a surface on a ball, a fire when it has burned for a while. Clips, sounds and
looks have none.

Items take part in the search of the model store as well ([provider `library`](model-store.md)),
beside the built-in models and those of the net.

## For programs

The server has one service for all of it (`LibraryService`), which the REST routes, the agents'
tools and the model store share. It reads a project where its room holds it, lists, takes, packs and
opens in a render process, and writes items one after the other, the card last: two who save the
same name at once get one item, and what has no card yet is none.

| Route                                                           | What it does                                                                                                                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/projects/:id/things?kinds=&query=&limit=`             | What a project offers: `{counts, things, more}`                                                                                                                      |
| `GET /api/projects/:id/file`                                    | The project as a file                                                                                                                                                |
| `GET /api/projects/:id/file?things=&motion=1&picture=0`         | Some of its things as a file, with a picture of the first (not with `picture=0`: it may take ten seconds); `x-warnings` (URL-encoded JSON) says what was left behind |
| `POST /api/projects/file?name=`                                 | A new project from the file in the body: 201 `{id, name}`                                                                                                            |
| `GET /api/library?query=&kind=&limit=`                          | `{items, total, more}`                                                                                                                                               |
| `POST /api/library {project, thing, name?, tags?, replace?}`    | Keeps a thing: 201 `{item, warnings}`, 200 when it replaced one; 400 when the name is taken                                                                          |
| `GET /api/library/:item`, `PATCH {name?, tags?}`, `DELETE`      | One item, by id, name or `KIND:name`                                                                                                                                 |
| `GET /api/library/:item/file`, `GET /api/library/:item/picture` | Its project file; its picture, with an ETag                                                                                                                          |

They take the same token as the project routes. The operators that bring things in, `library.append`
and `library.update`, read a project file from `data` (base64), or the program that runs them hands
them the file as it is beside the parameters (`OperatorContext.attached`): a large project never
becomes text. In the browser they run on the open project itself, on a file fetched from these
routes, so Ctrl+Z takes back what they did and only that.

## What is left out

Things are copied, not linked: a change in the library reaches a film when somebody brings it up to
date there. Whole scenes with their shots and their acting are not taken over. Instead, duplicate
the project (**File → Save a Copy…**, then **File → Open File…** as a project of its own) and cut
its film anew; with a server, **File → Versions…** opens the project as it is or as it was beside
itself ([storage-and-sync.md](storage-and-sync.md#going-back)). `.blend` files are not read.
