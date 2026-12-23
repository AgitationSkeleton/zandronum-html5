// The games the page ships (the shareware and Freedoom may be redistributed), their episodes and
// skills, and the engine arguments to start one.

export const IWADS = [
  { id: 'doom1', file: 'doom1.wad', title: 'Doom Shareware', theme: 'doom', format: 'ExMy',
    episodes: [{ title: 'Knee-Deep in the Dead', episode: 1 }] },
  { id: 'freedoom1', file: 'freedoom1.wad', title: 'Freedoom: Phase 1', theme: 'freedoom', format: 'ExMy',
    episodes: [
      { title: 'Outpost Outbreak', episode: 1 }, { title: 'Military Labs', episode: 2 },
      { title: 'Event Horizon', episode: 3 }, { title: 'Double Impact', episode: 4 },
    ] },
  { id: 'freedoom2', file: 'freedoom2.wad', title: 'Freedoom: Phase 2', theme: 'freedoom', format: 'MAPxx', episodes: [{ title: 'Freedoom: Phase 2' }] },
  // (FreeDM is a deathmatch set: a skirmish against bots, as in ShareDoom)
  { id: 'freedm', file: 'freedm.wad', title: 'FreeDM', theme: 'freedm', format: 'MAPxx', skirmish: true, episodes: [{ title: 'FreeDM' }] },
];

export const SKILLS = [
  { pic: 'M_JKILL', doom: "I'm too young to die", freedoom: "Please don't kill me!" },
  { pic: 'M_ROUGH', doom: 'Hey, not too rough', freedoom: 'Will this hurt?' },
  { pic: 'M_HURT', doom: 'Hurt me plenty', freedoom: 'Bring on the pain.' },
  { pic: 'M_ULTRA', doom: 'Ultra-Violence', freedoom: 'Extreme carnage.' },
  { pic: 'M_NMARE', doom: 'Nightmare!', freedoom: 'Mayhem!' },
];

// The shell's look comes from one IWAD's lumps (theme.js).
// ShareDoom's skirmish (src/shell/rules.js skirmishRules): deathmatch to 25 frags or 10 minutes, weapons
// stay and items respawn (Deathmatch 3.0), and no exits (sv_noexit: whoever uses an exit switch dies
// instead, so bots never end the level; the limits change maps). Zandronum keeps these in its ini, so
// every other game sets them back.
export const SKIRMISH_RULES = { fraglimit: 25, timelimit: 10, sv_weaponstay: 1, sv_itemrespawn: 1, sv_noexit: 1, botskill: 2 };
export const PLAIN_RULES = { fraglimit: 0, timelimit: 0, sv_weaponstay: 0, sv_itemrespawn: 0, sv_noexit: 0 };

export const THEME_WAD = { doom: 'doom1', freedoom: 'freedoom2', freedm: 'freedm' };
export const iwadById = (id) => IWADS.find((w) => w.id === id) || IWADS[0];
export const iwadInfo = (id) => IWADS.find((w) => w.id === id) || null;

/**
 * Engine arguments for a single-player game: the IWAD's first map of an episode at a skill
 * (0-4, Zandronum's -skill is 1-5). title: start at the title (a mod with its own menus).
 */
export function gameArgs(iwad, { episode = 1, skill = 2, title = false, deathmatch = false, map = null, playerClass = null } = {}) {
  const args = ['-iwad', iwad.file];        // (the files themselves: engine.js loads them with -file)
  if (playerClass) args.push('+playerclass', playerClass);   // (a mod's class, chosen in the shell)
  if (title) return args;                    // (a mod with its own menus: its title screen)
  if (deathmatch) args.push('-deathmatch');
  args.push('-skill', String(skill + 1));
  if (map) args.push('+map', map);          // (a PWAD's own first map: LIMEWAR's LIME01)
  else if (iwad.format === 'ExMy') args.push('+map', `E${episode}M1`);
  else args.push('+map', 'MAP01');
  return args;
}
