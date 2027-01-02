// Level names for the map dropdowns ("E1M1 - Hangar"): the games the page offers, written by
// tools/mapnames.py from the files themselves (Doom and Doom II: the engine's language.enu; Freedoom
// and FreeDM: their DEHACKED; LIMEWAR: its MAPINFO). A Recommended mod's own levels are named in
// src/mods/mods.json ('mapNames': they are downloaded only when played).
//
//   mapLabel(map, names)    "MAP01 - Entryway", or the id alone when it has no name
//   gameNames(key, g)       a game's table: key a setup's game ('limewar', 'doom1', 'lib:...'), g its IWAD
//   LIMEWAR_MAPS            every level LIMEWAR has, in order

export const MAP_NAMES = {
  doom: {"E1M1": "Hangar", "E1M2": "Nuclear Plant", "E1M3": "Toxin Refinery", "E1M4": "Command Control", "E1M5": "Phobos Lab", "E1M6": "Central Processing", "E1M7": "Computer Station", "E1M8": "Phobos Anomaly", "E1M9": "Military Base", "E2M1": "Deimos Anomaly", "E2M2": "Containment Area", "E2M3": "Refinery", "E2M4": "Deimos Lab", "E2M5": "Command Center", "E2M6": "Halls of the Damned", "E2M7": "Spawning Vats", "E2M8": "Tower of Babel", "E2M9": "Fortress of Mystery", "E3M1": "Hell Keep", "E3M2": "Slough of Despair", "E3M3": "Pandemonium", "E3M4": "House of Pain", "E3M5": "Unholy Cathedral", "E3M6": "Mt. Erebus", "E3M7": "Limbo", "E3M8": "Dis", "E3M9": "Warrens", "E4M1": "Hell Beneath", "E4M2": "Perfect Hatred", "E4M3": "Sever The Wicked", "E4M4": "Unruly Evil", "E4M5": "They Will Repent", "E4M6": "Against Thee Wickedly", "E4M7": "And Hell Followed", "E4M8": "Unto The Cruel", "E4M9": "Fear"},
  doom1: {"E1M1": "Hangar", "E1M2": "Nuclear Plant", "E1M3": "Toxin Refinery", "E1M4": "Command Control", "E1M5": "Phobos Lab", "E1M6": "Central Processing", "E1M7": "Computer Station", "E1M8": "Phobos Anomaly", "E1M9": "Military Base"},
  doom2: {"MAP01": "Entryway", "MAP02": "Underhalls", "MAP03": "The Gantlet", "MAP04": "The Focus", "MAP05": "The Waste Tunnels", "MAP06": "The Crusher", "MAP07": "Dead Simple", "MAP08": "Tricks and Traps", "MAP09": "The Pit", "MAP10": "Refueling Base", "MAP11": "'O' of Destruction!", "MAP12": "The Factory", "MAP13": "Downtown", "MAP14": "The Inmost Dens", "MAP15": "Industrial Zone", "MAP16": "Suburbs", "MAP17": "Tenements", "MAP18": "The Courtyard", "MAP19": "The Citadel", "MAP20": "Gotcha!", "MAP21": "Nirvana", "MAP22": "The Catacombs", "MAP23": "Barrels o' Fun", "MAP24": "The Chasm", "MAP25": "Bloodfalls", "MAP26": "The Abandoned Mines", "MAP27": "Monster Condo", "MAP28": "The Spirit World", "MAP29": "The Living End", "MAP30": "Icon of Sin", "MAP31": "Wolfenstein", "MAP32": "Grosse"},
  freedoom1: {"E1M1": "Outer Prison", "E1M2": "Communications Center", "E1M3": "Waste Disposal", "E1M4": "Supply Depot", "E1M5": "Armory", "E1M6": "Training Facility", "E1M7": "Xenobiotic Materials Lab", "E1M8": "Outpost Quarry", "E1M9": "Nutrient Recycling", "E2M1": "Elemental Gate", "E2M2": "Shifter", "E2M3": "Reclaimed Facilities", "E2M4": "Flooded Installation", "E2M5": "Underground Hub", "E2M6": "Hidden Sector", "E2M7": "Control Complex", "E2M8": "Containment Cell", "E2M9": "Fortress 31", "E3M1": "Land of the Lost", "E3M2": "Geothermal Tunnels", "E3M3": "Sacrificial Bastion", "E3M4": "Oblation Temple", "E3M5": "Infernal Hallows", "E3M6": "Igneous Intrusion", "E3M7": "No Regrets", "E3M8": "Ancient Lair", "E3M9": "Acquainted With Grief", "E4M1": "Maintenance Area", "E4M2": "Research Complex", "E4M3": "Central Computing", "E4M4": "Hydroponic Facility", "E4M5": "Engineering Station", "E4M6": "Command Center", "E4M7": "Waste Treatment", "E4M8": "Launch Bay", "E4M9": "Operations"},
  freedoom2: {"MAP01": "Hydroelectric Plant", "MAP02": "Filtration Tunnels", "MAP03": "Crude Processing Center", "MAP04": "Containment Bay", "MAP05": "Sludge Burrow", "MAP06": "Janus Terminal", "MAP07": "Logic Gate", "MAP08": "Astronomy Complex", "MAP09": "Datacenter", "MAP10": "Deadly Outlands", "MAP11": "Dimensional Rift Observatory", "MAP12": "Railroads", "MAP13": "Station Earth", "MAP14": "Nuclear Zone", "MAP15": "Hostile Takeover", "MAP16": "Urban Jungle", "MAP17": "City Capitol", "MAP18": "Aquatics Lab", "MAP19": "Sewage Control", "MAP20": "Blood Ember Fortress", "MAP21": "Under Realm", "MAP22": "Remanasu", "MAP23": "Underground Facility", "MAP24": "Abandoned Teleporter Lab", "MAP25": "Persistence of Memory", "MAP26": "Dark Depths", "MAP27": "Palace of Red", "MAP28": "Grim Redoubt", "MAP29": "Melting Point", "MAP30": "Jaws of Defeat", "MAP31": "Be Quiet", "MAP32": "Not Sure"},
  freedm: {"MAP01": "Tech Test", "MAP02": "Natural Station", "MAP03": "Issues of Claveria", "MAP04": "Steel", "MAP05": "Dense Fields", "MAP06": "Temple of Ammon", "MAP07": "Main Stronghold", "MAP08": "Artifact Base", "MAP09": "Industrial Outland", "MAP10": "Detached Grounds", "MAP11": "Isolated Facility", "MAP12": "Up 'n' Down Canyon", "MAP13": "Unholy Blood", "MAP14": "Technical Assault", "MAP15": "Shallow Complex", "MAP16": "Barren Alleys", "MAP17": "Underwoods", "MAP18": "Deserted Courtyard", "MAP19": "Tech Isle", "MAP20": "Warehouse", "MAP21": "Refinery", "MAP22": "Military Depot", "MAP23": "Confrontation", "MAP24": "Flooded Base", "MAP25": "Mansion Yard", "MAP26": "Acidic Crypt", "MAP27": "The Exile", "MAP28": "Weapons Factory", "MAP29": "Unusual Territory", "MAP30": "Last Man Standing", "MAP31": "Desolated Fort", "MAP32": "Fourplay"},
  limewar: {"LIME01": "Hangway", "LIME02": "Candlelight Virgil", "LIME03": "Dwayne Go", "LIME04": "Barrels and Buckshot", "LIME05": "Too Far", "LIME06": "Twelve-Gauge Terrace", "LIME07": "Alive Complex", "LIME08": "Slime Time", "LIME09": "Satan's Coney Island Disco Palace", "LIME10": "Sewers of Betrayal", "LIME11": "Costanza's Canyon", "LIME31": "Call of the Aardwolf", "LIME33": "Oops, All Entryway!", "LIME34": "Offworld Outpost"},
};

export const LIMEWAR_MAPS = Object.keys(MAP_NAMES.limewar);

/** "MAP01 - Entryway" (names: { map: name }), or the id when it has none. */
export const mapLabel = (map, names) => (names && names[map] ? `${map} - ${names[map]}` : map);

/**
 * A game's names: LIMEWAR's, a bundled IWAD's (Freedoom has its own), a player's own IWAD's by its
 * game (Doom, Doom II: id's names); null for a player's own PWAD (its levels are its own).
 */
export function gameNames(key, g) {
  if (key === 'limewar') return MAP_NAMES.limewar;
  if (String(key).startsWith('own:')) return null;
  if (g?.sha1 || String(key).startsWith('lib:')) return MAP_NAMES[g?.game] || null;
  return MAP_NAMES[g?.id || key] || null;
}
