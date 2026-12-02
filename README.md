# StickMind ✦

**Draw · Animate · Let it Live**

StickMind is a browser sandbox where you draw your own stickman, name it, and
bring it to life. Your drawing becomes a small autonomous creature that walks,
jumps, explores, plays with the things you draw, discovers superpowers and
remembers what it has learned — all stored locally in your browser.

No accounts, no server, no external AI service.

---

## Quick start

```bash
npm install
npm run dev        # http://localhost:5173
```

Production build:

```bash
npm run build      # type-checks, then builds to dist/
npm run preview    # serves dist/ on http://localhost:4173
```

Requires Node **20.19+** or **22.12+** (Vite 8).

Tests (headless, seeded simulation — no browser needed):

```bash
npm test             # 26 tests: inner systems, materials/destruction, acceptance scenarios A–F, migration
npm run test:types   # type-check app + tests
```

To check robustness rather than one lucky run, repeat the scenarios with different random seeds:

```bash
SEED_OFFSET=3 npm test
```

## Deploying to Netlify

The repo is ready for Netlify:

- `netlify.toml` sets the build command (`npm run build`), the publish folder (`dist`), Node 22, and a SPA fallback redirect.
- `public/_redirects` repeats the SPA fallback for drag-and-drop deploys.

Either connect the repository in the Netlify UI (it picks up `netlify.toml`), or deploy with the CLI:

```bash
npm run build
npx netlify-cli deploy --prod --dir=dist
```

There is no backend, so nothing else needs configuring.

---

## How to use it

1. **Draw** a stickman on the canvas: a head, a body, arms and legs. Any style works, and limbs can be separate strokes.
2. Press **Bring to Life**. StickMind finds the skeleton and colours your drawing by body part. Drag the joint dots if something is off.
3. **Name it** and press **Awaken**. The name sets its starting personality and hidden powers.
4. Watch it live. In Play mode:
   - Anything you draw becomes a physical object with a **material** (wood, paper, metal, stone, glass, ice, rubber). Pick one in the dock, or leave it on *Auto* (guessed from the shape and ink colour: brown → wood, cyan → glass, grey → metal…).
   - The dock in the bottom-left drops boxes, balls, platforms, walls, obstacles and **treats**.
   - The bar in the bottom-right is for interacting with your character:

     | | How | What it means to the character |
     |---|---|---|
     | Tap | click it once | "hello" — attention |
     | Praise | double-tap, or ♥ | reinforces whatever it just did |
     | Poke | Poke mode, or rapid taps | startling; annoying if repeated |
     | Pet | Pet mode, press and rub | soothing — if it trusts you |
     | Tickle | Tickle mode, wiggle quickly | giggles… or gets cross |
     | Pick up / hold / carry | Grab mode: hold still, or drag | fun or upsetting, depending on how rough you are |
     | Throw / drop | let go while moving / while still | |
     | Scold | ☹ button | discourages what it just did |
     | Call | 📣 button | it comes — if it wants to |
     | Give | drag an object and let go next to it | gifts (and treats) build affection |
     | Take | grab something it is playing with | frustration; it may try to get it back |

   It does not always obey: it may be asleep, too absorbed in a game, sulking, or hiding.
5. Open **Memory** to see what it has learned, how its personality has drifted and which powers it has found. You can also export or import a backup there.

Close the tab and come back later: the drawing, the character and its memories are restored.

### Shortcuts

| Key | Action |
| --- | --- |
| B / P / E / U / T / V / H | Brush, Pencil, Eraser, Shape, Text, Select, Move |
| Ctrl/⌘ + Z, Ctrl/⌘ + Shift + Z (or Ctrl + Y) | Undo / redo |
| Space + drag, middle mouse, two-finger drag | Pan |
| Ctrl/⌘ + scroll, pinch | Zoom |
| `[` `]` | Brush size |
| G | Grid |
| 0 | Fit to screen |
| Delete | Delete selection |
| Esc | Cancel / close panels |

---

## Architecture

```
src/
  engine/
    engine.ts        canvas, view transform, input + tools, render loop, Bring-to-Life flow
    recognition.ts   stickman recognition (stroke graph → skeleton)
    rig.ts           skeleton, stroke skinning, forward kinematics, leg IK
    animation.ts     procedural animation states + spring-based blending
    creature.ts      the physical character (Matter body, locomotion, rendering)
    behaviour.ts     behaviour engine (action FSM + utility-based chooser)
    abilities.ts     modular superpower system
    personality.ts   name interpretation → traits + abilities
    memory.ts        memory model, reinforcement, preference index, trait drift
    physics.ts       Matter.js world; turns drawings into props/terrain
    sim.ts           simulation orchestrator (fixed-step physics, effects, store bridge)
    particles.ts     pooled particle effects
    geom.ts, render.ts, types.ts
  store/             zustand stores: ui (prefs → localStorage), doc (layers + undo), character
  storage/db.ts      IndexedDB (idb) + export/import
  app/persistence.ts boot, autosave, restore
  ui/                React components (chrome only; the canvas is engine-driven)
```

- React only renders the interface around the canvas. Drawing, physics, animation and AI run in a single `requestAnimationFrame` loop in the engine, so strokes and simulation never cause React re-renders. The engine pushes status to the UI a few times per second.
- Physics runs at a fixed 60 Hz timestep, separate from rendering. The animation-speed slider scales simulation time.
- The behaviour engine thinks about every 0.35 s, not every frame. Inside an action, per-frame work is plain steering.
- The static drawing is cached in an offscreen canvas and redrawn only when the document or the view changes. When nothing moves while drawing, frames are skipped entirely.
- When the tab is hidden, `requestAnimationFrame` stops and the clock resets on return, so there is no catch-up burst.

### Recognition (`recognition.ts`)

1. Clusters the visible strokes and picks the cluster that looks most like a figure. If you've selected strokes, the selection is used instead.
2. The **head** is the most circular closed loop near the top, scored on circularity (4πA/P²), how high it sits, and its size. If there isn't one, the top of the figure is used.
3. The other strokes are simplified (RDP) into a **graph**. Lines are split where they cross, and endpoints that nearly touch another line are joined to it.
4. The **neck** is the graph node nearest the head's rim. The **feet** are the lowest leaf nodes. The **hip** is where the shortest paths from neck to each foot split apart.
5. The **hands** are the remaining leaves, and a **shoulder** is where a hand's path leaves the spine. **Elbows and knees** are placed at the sharpest bend near the middle of each limb, or at its midpoint if it doesn't bend.
6. Limbs that don't touch the body are attached to the nearest point on the spine. Missing limbs become "virtual" bones that move but have no strokes bound to them.

### Rig and animation (`rig.ts`, `animation.ts`)

- Each point of your strokes is bound to its nearest bone, with two-bone weight blending near joints. Posing the skeleton deforms the **original strokes**, so the character always keeps your drawing style.
- Poses are a small set of parameters: hip offset, body rotation, torso lean, head tilt, and swing/bend for each limb. Legs use two-bone IK, so feet stay planted while walking (the gait phase follows the distance travelled) and while crouching.
- There are 24 states: idle/breathing, look, walk, run, anticipate, jump, fall, tumble, land, wave, sit, crouch, celebrate, react, sleep (lying down), push, cast, lift, throw, fly, float, shield, sneak and dash.
- Each pose parameter follows its target through a damped spring. This gives smooth transitions, slight overshoot, landing squash, and a squash-through turnaround when the character changes direction.

## StickMind 2.0 — a living creature

Version 2 turns the behaviour algorithms into a layered mind with emotions, a body that can be hurt, needs, a relationship with you, and a world whose materials react to its powers. Everything still runs locally in the browser and is persisted in IndexedDB.

### Architecture

```
src/engine/
  events.ts              typed event bus (character.*, object.*, user.*)
  mind/
    emotion.ts           dynamic emotions: baseline, sensitivity and recovery per personality
    condition.ts         health, pain (with body area), stamina, fatigue, stun — the only place impacts become damage
    needs.ts             rest, fun, company, novelty, safety, practice, snack
    relationship.ts      trust, affection, familiarity, annoyance, wariness
    perception.ts        Layer 1: objects, incoming threats, hazards, cursor, favourites, novel/feared things
    mind.ts              Layer 2 + 6: inner state and *appraisal* (event → feeling, relationship, memory, episode)
    expression.ts        emotion evaluator → dominant + secondary expression, face, posture
  behaviour.ts           Layers 3–5: motives → utility decision → execution; reflexes; reactions to events
  world/
    materials.ts         material table + material inference for hand-drawn objects
    environment.ts       heat, fire, spreading, ice, the single object damage pipeline, destruction, debris
  abilities.ts           powers built on the shared environment (stamina, proficiency, cooldown, combos)
```

**One owner per consequence.** Collisions are evaluated once in `sim.ts`. A hit on the character goes to `PhysicalCondition.impact`, which is the only place character damage is computed. A hit on an object goes to `Environment.damage`, the only place object damage is computed. Both then *emit* events. Every event is appraised once by `Mind.appraise` (feelings, relationship, memory) and then handled by `Brain.onEvent` (what to do about it). Systems never apply each other's consequences directly.

### The layers

1. **Perception** (every 0.1 s): nearby objects with how familiar each one is and how the character feels about it (from memory), objects flying towards it, heat hazards, the cursor's distance and speed, its favourite toy, the thing it fears most, and the newest unfamiliar object.
2. **Internal state**: 7 emotions, body condition, 7 needs, the relationship with you, and its personality traits.
3. **Motivation**: needs and emotions become motives: rest, safety, company, space (wanting you to go away), play, novelty, practice, food, mischief, and getting a toy back. Traits act mainly here and in how events are *interpreted*. For example, a playful character gets bored sooner, and a shy one finds unfamiliar objects scary.
4. **Decision**: each motive proposes concrete actions, scored by fit, by learned attitudes (`exp(1.4 × attitude)` for objects), by physical state, and by a penalty for repeating itself. The current action has commitment, so the brain only changes its mind for something clearly better. Reflexes (dodging, flinching, a shield) and event reactions bypass deliberation.
5. **Execution**: 33 actions drive the existing animation, physics and power systems. Every action has a hard time limit, so the character cannot get stuck.
6. **Learning**: outcomes are emitted as `character.action` events and appraised: play builds favourites, failure builds frustration, and two failures at the same thing make it give up on that and try something else (for example, Super Strength instead of pushing).

### Emotions

| Emotion | Raised by | Lowered by | Personality |
|---|---|---|---|
| Happiness | praise, petting, play, gifts, food | pain, anger, fear | playful = more sensitive |
| Anger | repeated pokes, rough handling, toys taken, scolding | time, praise, petting | calm = less sensitive, recovers faster; chaotic = quicker to anger |
| Fear | impacts, falls, being thrown, fire nearby, feared objects | time, petting | shy = much more sensitive; brave = less, recovers faster |
| Sadness | a build-up of negative experiences, loneliness, lingering pain | happiness, company, time | never driven by a timer — it only grows when there is a cause |
| Curiosity | new objects, fire, destruction | investigating them | curious = higher baseline |
| Frustration | failed attempts, toys taken, struggling powers | success | calm = less |
| Excitement | discoveries, powers, successful play, destruction (chaotic characters) | time | energetic and playful = more |

Several emotions can be active at once. The expression evaluator picks the dominant one and keeps up to two secondary ones, so states like "excited but scared" are possible. Expressions are visible without any labels:

- **A face** drawn in your ink inside the hand-drawn head: eyes, brows, mouth, blinking and gaze.
- **Marks** around the head: an anger vein, a sweat drop, stars, a sparkle.
- **Poses**: arms crossed and back turned when sulking; crouching with arms over the head when cowering; slumping when sad; a bouncy idle when excited; holding its head after a head hit; limping on a hurt leg.
- **Walking speed and lean**, which change with mood.

You can turn the face off in the side panel.

### Body

Kinetic energy (½·m·v²) sets how much an impact hurts, with thresholds: small bumps do nothing. Head hits hurt the most and can stun. Repeated hits within 10 seconds hurt more. Pain fades within seconds, while lost health regenerates slowly (fastest while asleep). Running, flying and powers use stamina. Fatigue builds over time and is cleared by sleep.

The character never dies. Below 18 health it collapses and rests.

### World and materials

Each material has its own durability, density, flammability, ignition temperature, burn rate, heat resistance, brittleness, impact threshold, friction and way of being destroyed:

- **Wood** chars, burns and finally splinters.
- **Paper** flashes into ash.
- **Metal** glows red when hot and dents, but is never destroyed.
- **Stone** ignores fire.
- **Glass** shatters.
- **Ice** melts and is slippery.
- **Rubber** bounces.
- **Treats** get eaten.

Fire spreads only to flammable things close enough to catch. Debris is made from **pieces of your original strokes**, so a broken crate falls apart in your own drawing style. Debris then fades out and is removed from both physics and rendering.

Destruction lasts for the current session. **Reset** (or reloading the page) restores your drawing, because the drawing itself is never deleted, with one exception: eaten treats are gone for good.

### Powers

Every power uses the shared environment, costs stamina, has a cooldown, and gets stronger and more accurate with practice:

| Power | What it does in the world |
|---|---|
| Fire | Sets flammable objects alight, heats metal, thaws ice, hurts if you stand too close |
| Ice | Freezes objects (they become static, slippery and brittle), puts out fires, builds temporary ice steps up to high places |
| Energy Blast | Pushes everything in a radius, damages objects, and shatters frozen or glass ones. Knocked objects crash into others and damage them too. Fired too close, it hurts the character, which then learns to keep its distance |
| Super Strength | Lifts objects up to a mass that grows with practice; anything heavier is a strain that fails and frustrates it. Throws what it lifts and smashes fragile walls |
| Super Speed | Real acceleration; collisions at speed carry momentum into objects (and into walls, which hurts) |
| Gravity | Reverses gravity in a region, so objects float and collide; when it ends they fall and can break |
| Shield | Has a limited energy store that absorbs impacts and blocks heat, and it can break |
| Flight | Drains stamina; if stamina runs out it drops out of the sky |
| Teleport | Checks that the destination is free of objects and walls; if there's no space it fizzles |
| Invisibility | Fades out and sneaks; you can't touch or grab it while it's invisible |

### Memory and relationship

- **Aggregated memories** (event + context → preference and confidence) bias decisions. They can now be about a *specific* object: a doc item's id is a stable key across reloads, so it can have a favourite ball, avoid the box that fell on its head, or dislike being poked. Intense experiences are learned in one go; mild ones need repetition.
- **Episodes** are structured experiences: what happened, which object, whether you caused it, how it felt, whether the outcome was good or bad, what it did next, and how important it was. They are pruned by importance and age, and shown under *Important experiences* in the Memory view.
- **Relationship**: familiarity gates how much any single interaction changes trust and affection, so bonds build up over many interactions. Trust is lost faster than it is built, and annoyance fades within minutes.
- The inner state (emotions, relationship, body, needs) is saved with the profile. Time away is applied on return: anger and fear have faded, it has missed you, and it may be glad to see you.

### Storage migration

The IndexedDB schema moved to version 2. It adds an `episodes` store; migrations are additive and keyed by the old version. Profiles saved by 1.0 are filled in with defaults on load (`normalizeProfile`), and 1.0 backup files still import. Both are covered by `tests/migration.test.ts`.

### Behaviour (1.0 notes, still accurate for execution)

The character runs one action at a time. Actions include idle, look, wander, explore, investigate, push/kick, climb, follow cursor, wave, sit, sleep, celebrate, hop, use ability, react and flee. Each action commits for a while, which gives behaviour continuity.

When an action finishes, every possible next action is scored:

```
score = base × personality traits × learned preference (memory) × drives (energy, boredom, novelty) × context
```

Context covers things like reachable heights, which objects are on the same level, and how recently the cursor moved. The next action is picked with a softmax: calm characters are more predictable, chaotic ones are more surprising and sometimes do something entirely unexpected.

Reactions come from stimuli: a new drawing, being hit by an object, a poke, praise, the cursor arriving, or a hard landing. These can interrupt the current action.

### Personality (`personality.ts`)

Names are matched against a table of keyword associations. For example:

- *nova, volt, spark* → energy
- *blaze, ember, phoenix* → fire
- *titan, atlas, rock* → strength
- *shadow, ghost, ninja* → stealth and teleport

Light phonetic cues are added on top (vowel ratio, hard consonants, endings), plus a seeded random spread so every name is a little different. The result is an initial set of traits and ability *affinities*.

Powers start **undiscovered**: you only learn about one when the character first uses it in a fitting situation. Traits drift slowly with experience; for example, praise raises playfulness and pokes raise shyness.

### Superpowers (`abilities.ts`)

Each power has a context check (when it would be useful), an animation, a visual effect, a cooldown and a real effect on the physics world:

| Power | Effect on the world |
| --- | --- |
| Energy Blast | A projectile that knocks objects away |
| Fire | Sets objects alight (embers, smoke); thaws frozen objects |
| Ice | Freezes objects solid in place (frozen objects become platforms); puts out fires |
| Super Strength | Lifts an object overhead and throws it; makes heavy objects easy to push |
| Super Speed | A dash with afterimages |
| Flight | Flies up to platforms that are too high to jump to |
| Teleport | Blinks to a high spot or across the world |
| Shield | A bubble that repels incoming objects |
| Gravity | Nearby objects float, then drop |
| Invisibility | Fades out and sneaks around |

Powers the name didn't grant can still awaken through experience. Each one has an *affinity* that grows with related events: pushing heavy boxes builds strength, getting hit builds shield, chasing the cursor builds speed, being praised for jumping builds flight. When an affinity crosses the threshold, the power can be discovered.

### Memory (`memory.ts`)

Each memory records: `event`, `context`, `timestamp`, `learnedBehaviour`, `preference` (−1…1), `confidence` (0…1) and `count`. Repeated experiences reinforce a single memory instead of adding duplicates:

- `count` goes up.
- `confidence` saturates over time.
- `preference` moves toward how the latest experience felt.

Memories fade slowly if they aren't reinforced.

The behaviour engine builds a preference index (Σ preference × confidence per behaviour key) and multiplies action scores by `exp(0.9 × preference)`. For example, if you keep drawing boxes, or the character keeps playing with them, `interact:box` grows and it becomes more likely to investigate new boxes. If you praise jumping, it hops more.

This is a transparent, rule-based learning system. It is **not** a neural network and does not understand language.

### Storage

| Where | What |
| --- | --- |
| IndexedDB (`stickmind` database) | The drawing (layers and items), character profiles (traits, abilities, rest-pose strokes, skeleton, stats), memories, and recent moments. `navigator.storage.persist()` is requested so the browser is less likely to evict the data. |
| localStorage | Tool, colour, sizes, grid, background, panel and speed preferences. |
| Export / Import (Memory view) | A JSON backup of everything. |

---

## Known limitations

- **Recognition is heuristic.** It works well for typical stickmen: a loop for the head, plus lines for the body and limbs, joined or separate. Unusual drawings (filled shapes, a whole figure in one continuous stroke, extra limbs) may need joints fixed by hand. Extra details such as hair or hats are attached to the nearest bone.
- **2D side view.** Left and right limbs are animated as front and back limbs. Turning around mirrors the drawing, so drawn text or asymmetric details flip too.
- **The eraser** splits strokes in Canvas mode. In Play mode it removes whole objects.
- **Collision shapes are simple.** Drawn objects use simple physics shapes (a box or a circle around the drawing, and segment chains for lines), not their exact outline. The character's collision body is a rounded capsule.
- **Undo during Play** restores the drawing, which also resets object positions in the world.
- **Emotions and learning are rule-based.** They are transparent formulas and tables with clear causes (see the Emotions table), not a neural network or a language model.
- **Faces need a drawn head loop.** If the head wasn't drawn as a loop, no face is drawn; body language still works.
- **Hurt reactions are approximate.** Impact location is estimated from the contact point on the character's capsule (head, torso or legs), not from the drawn limbs.
- **One world, one active character.** Several characters can be saved; switch between them in the Memory view. A different name at Bring to Life creates (or reloads) that character, and the same name keeps its memories.
- **Browser-local data.** It is lost if you clear site data, and it doesn't sync between devices. Use Export to keep a backup.
- `?debug` in the URL exposes the engine as `window.stickmind`. It is used by automated browser tests and has no effect otherwise.
