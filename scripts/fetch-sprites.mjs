import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SPRITES_ROOT = path.join(ROOT, 'ui', 'sprites');

const ROSTER = [
  {
    id: '0147',
    name: 'Dratini',
    line: 'dragonite',
    canFly: false,
    evolvesTo: '0148',
    evolveXp: 60,
    phrases: ['¡Dratiii!', '♪', '✨', '¡Hola!'],
  },
  {
    id: '0148',
    name: 'Dragonair',
    line: 'dragonite',
    canFly: true,
    evolvesTo: '0149',
    evolveXp: 100,
    phrases: ['¡Draaair!', '✨', '♪', '¡Qué brisa!'],
  },
  {
    id: '0149',
    name: 'Dragonite',
    line: 'dragonite',
    canFly: true,
    evolvesTo: null,
    evolveXp: 0,
    phrases: ['¡Draaa!', '¡Draaagon!', '♪', '✨'],
  },
  {
    id: '0243',
    name: 'Raikou',
    line: 'raikou',
    canFly: false,
    evolvesTo: null,
    evolveXp: 0,
    phrases: ['¡GRAAW! ⚡', '⚡✨', '¡Trueno!', '¡Raikou!'],
  },
  {
    id: '0390',
    name: 'Chimchar',
    line: 'infernape',
    canFly: false,
    evolvesTo: '0391',
    evolveXp: 60,
    phrases: ['¡Chimchaaar! 🔥', '¡Jeje!', '🔥', '¡Vamos!'],
  },
  {
    id: '0391',
    name: 'Monferno',
    line: 'infernape',
    canFly: false,
    evolvesTo: '0392',
    evolveXp: 100,
    phrases: ['¡Monferno! 🔥', '¡A tope!', '🔥✨', '¡Hyaa!'],
  },
  {
    id: '0392',
    name: 'Infernape',
    line: 'infernape',
    canFly: false,
    evolvesTo: null,
    evolveXp: 0,
    phrases: ['¡INFERNAPE! 🔥', '¡Fuego!', '🔥⚡', '¡Listo!'],
  },
  {
    id: '0495',
    name: 'Snivy',
    line: 'snivy',
    canFly: false,
    evolvesTo: '0496',
    evolveXp: 60,
    phrases: ['¡Snivyyy! 🍃', 'Hmph~ ✨', '🍃', '¡Hola!'],
  },
  {
    id: '0496',
    name: 'Servine',
    line: 'snivy',
    canFly: false,
    evolvesTo: '0497',
    evolveXp: 100,
    phrases: ['¡Servine! 🍃', '✨', '¡Elegante!', '🍃♪'],
  },
  {
    id: '0497',
    name: 'Serperior',
    line: 'snivy',
    canFly: false,
    evolvesTo: null,
    evolveXp: 0,
    phrases: ['¡Serperior! 🌿', '👑✨', 'Impecable~', '🌿'],
  },
];

// Animations to look for per Pokémon (in priority order; SpriteCollab varies slightly per species)
const WANTED_ANIMS = [
  'Walk',
  'Idle',
  'Sleep',
  'EventSleep',
  'Hop',
  'Charge',
  'Special0',
  'Hover',
  'Hurt',
  'Rotate',
  'Pose',
  'Appeal',
  'Eat',
  'Twirl',
  'Attack',
];

async function fetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

function parseAnimDataXml(xml) {
  const anims = {};
  const animBlocks = xml.matchAll(/<Anim>([\s\S]*?)<\/Anim>/g);

  for (const match of animBlocks) {
    const block = match[1];
    const nameMatch = block.match(/<Name>([^<]+)<\/Name>/);
    if (!nameMatch) continue;
    const name = nameMatch[1].trim();

    const copyMatch = block.match(/<CopyOf>([^<]+)<\/CopyOf>/);
    if (copyMatch) {
      anims[name] = { copyOf: copyMatch[1].trim() };
      continue;
    }

    const fw = Number(block.match(/<FrameWidth>(\d+)<\/FrameWidth>/)?.[1] || 0);
    const fh = Number(block.match(/<FrameHeight>(\d+)<\/FrameHeight>/)?.[1] || 0);
    const durations = [...block.matchAll(/<Duration>(\d+)<\/Duration>/g)].map((m) =>
      Number(m[1])
    );

    if (fw > 0 && fh > 0 && durations.length > 0) {
      anims[name] = { frameWidth: fw, frameHeight: fh, durations };
    }
  }
  return anims;
}

function readPngDimensions(buf) {
  if (buf.length < 24) return { width: 0, height: 0 };
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

async function fetchPokemon(entry) {
  const baseUrl = `https://raw.githubusercontent.com/PMDCollab/SpriteCollab/master/sprite/${entry.id}`;
  const portraitUrl = `https://raw.githubusercontent.com/PMDCollab/SpriteCollab/master/portrait/${entry.id}/Normal.png`;
  const outDir = path.join(SPRITES_ROOT, entry.id);
  fs.mkdirSync(outDir, { recursive: true });

  console.log(`\n=== Fetching #${entry.id} ${entry.name} ===`);
  const xmlText = (await fetchBuffer(`${baseUrl}/AnimData.xml`)).toString('utf8');
  const allAnims = parseAnimDataXml(xmlText);

  const animations = {};
  const downloaded = new Set();

  for (const name of WANTED_ANIMS) {
    let meta = allAnims[name];
    let actualName = name;
    if (!meta) continue;
    if (meta.copyOf) {
      actualName = meta.copyOf;
      meta = allAnims[actualName];
    }
    if (!meta || meta.copyOf || downloaded.has(actualName)) continue;

    const fileName = `${actualName}-Anim.png`;
    try {
      const buf = await fetchBuffer(`${baseUrl}/${fileName}`);
      fs.writeFileSync(path.join(outDir, fileName), buf);
      const dims = readPngDimensions(buf);
      const cols = Math.max(1, Math.round(dims.width / meta.frameWidth));
      const rows = Math.max(1, Math.round(dims.height / meta.frameHeight));
      animations[actualName] = {
        file: `sprites/${entry.id}/${fileName}`,
        frameWidth: meta.frameWidth,
        frameHeight: meta.frameHeight,
        cols,
        rows,
        durations: meta.durations,
      };
      downloaded.add(actualName);
      console.log(`  + ${actualName} (${meta.frameWidth}x${meta.frameHeight}, ${cols}f x ${rows}d)`);
    } catch {
      // Optional animation not present
    }
  }

  let portrait = null;
  try {
    const pBuf = await fetchBuffer(portraitUrl);
    fs.writeFileSync(path.join(outDir, 'portrait.png'), pBuf);
    portrait = `sprites/${entry.id}/portrait.png`;
  } catch {
    // Optional
  }

  try {
    const cBuf = await fetchBuffer(`${baseUrl}/credits.txt`);
    fs.writeFileSync(path.join(outDir, 'credits.txt'), cBuf);
  } catch {
    // Optional
  }

  // Determine best animation mapping for this species
  const has = (k) => Boolean(animations[k]);
  const roles = {
    idle: has('Idle') ? 'Idle' : 'Walk',
    walk: has('Walk') ? 'Walk' : Object.keys(animations)[0],
    fly:
      entry.id === '0149' && has('Special0')
        ? 'Special0'
        : has('Hover')
          ? 'Hover'
          : has('Walk')
            ? 'Walk'
            : Object.keys(animations)[0],
    dash: has('Charge') ? 'Charge' : has('Walk') ? 'Walk' : Object.keys(animations)[0],
    sleep: has('Sleep') ? 'Sleep' : has('EventSleep') ? 'EventSleep' : 'Idle',
    hop: has('Hop') ? 'Hop' : has('Pose') ? 'Pose' : has('Appeal') ? 'Appeal' : 'Idle',
    spin: has('Rotate') ? 'Rotate' : has('Twirl') ? 'Twirl' : has('Hop') ? 'Hop' : 'Idle',
    grab: has('Hurt') ? 'Hurt' : has('Hop') ? 'Hop' : 'Idle',
    eat: has('Eat') ? 'Eat' : has('Hop') ? 'Hop' : 'Idle',
  };

  return {
    ...entry,
    portrait,
    roles,
    animations,
  };
}

async function main() {
  // Clean old flat sprite files from initial single-Dragonite version
  if (fs.existsSync(SPRITES_ROOT)) {
    for (const item of fs.readdirSync(SPRITES_ROOT)) {
      const full = path.join(SPRITES_ROOT, item);
      if (fs.statSync(full).isFile()) {
        fs.unlinkSync(full);
      }
    }
  }
  fs.mkdirSync(SPRITES_ROOT, { recursive: true });

  const catalog = {
    source: 'PMDCollab SpriteCollab',
    directions: ['down', 'downRight', 'right', 'upRight', 'up', 'upLeft', 'left', 'downLeft'],
    pokemon: {},
  };

  for (const entry of ROSTER) {
    const data = await fetchPokemon(entry);
    catalog.pokemon[entry.id] = data;
  }

  fs.writeFileSync(
    path.join(SPRITES_ROOT, 'catalog.json'),
    JSON.stringify(catalog, null, 2) + '\n'
  );
  console.log(`\nAll ${ROSTER.length} Pokémon fetched! Catalog written to ui/sprites/catalog.json`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
