/** @format */

import { defineConfig, type CSpellSettings } from 'cspell';

const cSpellSettings: Readonly<CSpellSettings> = defineConfig({
  version: '0.2',
  language: 'en',
  readonly: true,
  description: 'botgeCSpell',

  useGitignore: true,
  enableGlobDot: true,
  caseSensitive: false,
  allowCompoundWords: true,
  validateDirectives: true,
  ignoreRandomStrings: true,

  dictionaries: [],
  ignorePaths: [
    '.git/gk',
    '.git/hooks',
    '.git/info',
    '.git/logs',
    '.git/objects',
    '.git/refs',
    '.git/config',
    '.git/description',
    '.git/FETCH_HEAD',
    '.git/HEAD',
    '.git/index',
    '.git/ORIG_HEAD',
    '.git/packed-refs',

    // Captured pages and API responses
    'tests/fixtures'
  ],

  words: [
    // Words
    'metadatas',
    'unforgeable',
    'gpt',
    'relock',
    'captioner',
    'gifs',
    'gifv',
    'repost',
    'reposts',
    'reposted',
    'reposter',
    'reposters',
    'spoilered',
    'unvalidated',
    'unconfigured',
    'recognised',
    'unstub',
    'Jaccard',

    // Names
    'Botge',
    'Mrewy',
    'gentlebob',
    'widepogcrazy',
    'TimotronPrime',

    'CuteDog',
    'zackrawrr',

    'pozil',
    'dorny',

    // Lib
    'tpad',
    'settb',
    'hstack',
    'lavfi',
    'libwebp',
    'ffprobe',
    'noprint',
    'nokey',

    'nomic',
    'mxbai',
    'hnsw',

    'webp',
    'rego',

    // Extensions
    'moby',
    'eamodio',
    'buildx',
    'esbenp',
    'jmrog',
    'alefragnani',
    'Anson',
    'dbaeumer',
    'ahmadalli',
    'joshbolduc',
    'vsicons',
    'sarif',
    'xlaoyu',
    'kohler',
    'tsandall',

    // Other
    'FrankerFaceZ',
    'BetterTTV',
    'Meilisearch',
    'getmeili',
    'Meili',
    'DeepL',
    'BTTV',
    'Ollama',
    'ARPG',
    'CNTREC',
    'RRGGBB',
    'tsdoc',
    'vitest',
    'nvmrc',
    'syft',

    // Link reading (X/YouTube/Reddit mirrors and APIs)
    'fxtwitter',
    'vxtwitter',
    'fixvx',
    'innertube',
    'youtubei',
    'webvtt',
    'socs',
    'jina',
    'photon',
    'oembed',
    'hqdefault',
    'selftext',
    'subreddit',
    'peepocute',
    'catsigh',
    'fixupx',
    'girlcockx',
    'rxddit',
    'vxreddit',
    'youtu',
    'twimg',
    'oginstagram',
    'kkinstagram',
    'ddinstagram',
    'IGTV',
    'apos',
    'pathofexile'
  ],
  ignoreWords: [
    // ? Ge - rename later
    'guildge',
    'clipsge',
    'namege',
    'testge',
    'userge',

    // Random
    'KHTML',
    'jtvnw',
    '01FDMJPSF8000CJ4MDR2FNZEQ3',

    // Test data
    'nosuchemote',
    'ylujlu',
    'twttr',
    'derbederdusler',
    'lexfridman',
    'filme',
    'doog',
    'sadge',
    'lmao',

    // Other
    'pingme',
    'doesnt',
    'nums',

    // Incorrect
    'strartup'
  ]
});

export default cSpellSettings;
