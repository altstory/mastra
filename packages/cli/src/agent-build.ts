import { build } from './commands/build/build';

if (!process.argv.includes('--check')) {
  await build({ debug: process.argv.includes('--debug'), studio: false });
}
