import { build } from './commands/build/build';

await build({ debug: process.argv.includes('--debug'), studio: false });
