# Things from other projects, and a library of your own

A character made for one film can play in the next one. Everything a project holds can be brought
into another project: people and creatures, whole places, props, effects, lamps, materials,
movements, sounds and the look of the picture. What is worth keeping goes into a library, which
every project can take from; a whole project is saved as one file and opened again from it.

Code: `packages/core/src/library`; operators: `library.*`; tools for agents: `library_*`
([mcp.md](mcp.md)). Models from outside, free ones among them, come from the
[model store](model-store.md).

## What a project offers

`library.things` lists it, by kind:

| Kind         | What it is                                                                  | What comes with it                                                     |
| ------------ | --------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `CHARACTER`  | An actor: a film character, a creature, a mannequin                         | Its parts, rig, face, surfaces, and its role: voice, colour, notes     |
| `SET`        | A place of the film ([film-sets.md](film-sets.md))                          | All that lies in it, its marks and camera spots, its light and its sky |
| `OBJECT`     | A prop, a vehicle, a rig, a text: an object with all that hangs from it     | Surfaces, modifiers and what they need, its moving parts               |
| `EFFECT`     | Fire, rain, a swarm, a crowd, a water                                       | Its lamps and pieces                                                   |
| `LIGHT`      | A lamp, or a whole light rig                                                | Its lamps and targets                                                  |
| `COLLECTION` | A collection that is no set                                                 | Everything in it, and the collections below it                         |
| `MATERIAL`   | A surface                                                                   | Its pictures                                                           |
| `CLIP`       | A movement of the library of clips ([film-animation.md](film-animation.md)) |                                                                        |
| `SOUND`      | A recording, or a recipe of the sound generators                            |                                                                        |
| `LOOK`       | The look of the film's picture ([film-look.md](film-look.md))               | Its look-up table                                                      |

A thing is named by its name, by `KIND:name` where two kinds share a name (`SET:Lamp Room`), or by
its id. An object that lies in a set or hangs from another one is no entry of the list, nor is a
collection with nothing but light rigs or the makings of crowds and effects in it, but each can be
taken by its name all the same.

## How it comes

What belongs to a thing comes along; the thing itself does not drag the rest of the film with it:

- **What it needs is taken as well:** its data, surfaces, pictures, fonts and clips, the objects its
  modifiers, emitters and instances use, and the empties its constraints aim at.
- **What it only had to do with there stays behind:** the parent it hung from (it keeps the size and
  the turn it had), who held it and whom it looked at, the water it floated on, the people a lamp
  was made for. `warnings` names what was left behind when it changes what is seen.
- **It comes without its acting.** A character stands at rest, upright and with its arms down,
  without the walks, looks, words and gestures of its old film. A prop comes without the ways it
  went, but its own parts go on moving: the wheel of a mill turns, a flame flickers. A set keeps all
  of its movement. With `motion: true` everything comes with the keys it had, at the frames they
  were at.
- **Its names stay** unless they are taken: `Mira` becomes `Mira.001`, a second set `Lamp Room`
  becomes `Lamp Room 2`, with its parts.

Everything new gets ids of its own, so the same thing can be brought in twice. Pictures, sounds and
fonts that the project has already, byte for byte, are not stored again.

## Where it goes

`at` says where it comes to stand: a character with its feet, an object with its lowest point, a
lamp or an effect with its origin. Without it that is the 3D cursor; several things keep their
places among each other. A set stays where it stood, since sets lie on top of each other and each
shot shows its own. `keep_place` leaves everything where it was in its project.

In a film, a thing belongs to the set it stands in, as effects do
([film-effects.md](film-effects.md)): `set` names another one, `scene` has it seen in some script
scenes alone. A new set is entered in the film's sets; with `scene`, the shots of that script scene
play in it, under its sky. A character that has the name of a role of the cast without an actor is
cast in it, so that a script can come first and its people afterwards; `role` names another one. A
role the film does not know yet is added with its voice.

What was brought in remembers where it is from: `library` in the custom properties of the object, or
of the set's root.

## Bringing it up to date

A character that was changed in the library, or in the film it is from, is brought up to date where
it plays with `library.update`: its shape, rig, clothes, hair and surfaces become those of the new
version, while its place, its acting, its looks and what it holds stay as they are in this film. The
same goes for props and other objects. What somebody changed here on the thing itself is replaced:
the answer lists the parts. Sets are not updated, since every film dresses them for itself.

## Project files

A project file (`.3dproject`) is a ZIP archive with the whole project, or with some of its things:

| Entry           | Holds                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `project.json`  | `format` (`3d-editor-project`), `version` (1), name, when and with what it was saved, `things` |
| `document.ybin` | The document as it is stored ([storage-and-sync.md](storage-and-sync.md))                      |
| `picture.png`   | A small picture (optional)                                                                     |

**File → Save a Copy…** in the browser downloads it, **Open File…** makes a new project of one; the
server gives and takes it at `GET /api/projects/:id/file` and `POST /api/projects/file`. A file is
read with care: no entry but these is looked at, sizes are checked before anything is unpacked, and
a file of a later version is refused with a word on why.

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
server it saves to, else its own storage.

| To do this          | In the browser                                           | An agent                                               |
| ------------------- | -------------------------------------------------------- | ------------------------------------------------------ |
| Keep a thing        | Object menu → **Save to Library…**, for what is selected | `library_save`                                         |
| Look through it     | Assets tab, **My library**                               | `library_list`                                         |
| Take from it        | Its card's **Add**, or drag it into the viewport         | `library_add {item}`                                   |
| Take from a project | File → **Append…**: another project, or a project file   | `library_list {project}`, `library_add {from, things}` |
| Update              | The Object tab's **Library** row                         | `library_add {update}`                                 |
| Change an item      | Save the thing again under the same name                 | `library_save {replace: true}`                         |
| Throw one away      | The card's menu                                          | `library_remove`                                       |

The picture on a card is drawn by the film's renderer: people as one meets them, a place as its
first camera sees it, a surface on a ball, a fire when it has burned for a while. Clips, sounds and
looks have none.

Items take part in the search of the model store as well (provider `library`), beside the built-in
models and those of the net.

## What is left out

Things are copied, not linked: a change in the library reaches a film when somebody brings it up to
date there. Whole scenes with their shots and their acting are not taken over; a project can be
duplicated instead, and its film re-cut. `.blend` files are not read.
