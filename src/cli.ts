#!/usr/bin/env node
/**
 * `mockhttpkit` command-line entry point.
 */
import { Command, Option } from 'commander';
import { describeRoutes } from './app';
import { MAX_COUNT, nonNegativeInt } from './cli-options';
import { PRO_LAUNCHED } from './launch';
import { FileLicenseCache, resolveLicenseKey, verifyLicense } from './license';
import { ProFeatureError, type RunningMockServer, startMockServer } from './server';

// Injected by tsup from package.json at build time would be nicer; keep it simple.
const VERSION = '1.0.0';

/**
 * First signal: close gracefully (servers, then a final persistence flush).
 * A second signal while that runs: flush synchronously and exit at once.
 * SIGHUP covers closing the terminal (Node emulates it on Windows console
 * close); SIGBREAK is Ctrl+Break on Windows.
 */
function handleShutdownSignals(running: RunningMockServer): void {
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  if (process.platform === 'win32') signals.push('SIGBREAK');
  let closing = false;
  const onSignal = () => {
    if (closing) {
      running.flush();
      process.exit(130);
    }
    closing = true;
    running
      .close()
      .catch((err) => console.error(`  mockhttpkit: error while stopping: ${(err as Error).message}`))
      .finally(() => process.exit(0));
  };
  for (const signal of signals) process.on(signal, onSignal);
}

const program = new Command();
program.name('mockhttpkit').description('Mock REST API server generated from your Zod schemas.').version(VERSION);

program
  .command('start')
  .description('Start a mock REST server for every Zod object schema exported by a file')
  .requiredOption('-s, --schema <file>', 'path to a .ts/.js file exporting Zod schemas')
  .option('-p, --port <number>', 'port to listen on', nonNegativeInt('--port', 65535), 4000)
  .option('--host <host>', 'host to bind to', 'localhost')
  .option('-c, --count <number>', `fake items generated per resource (max ${MAX_COUNT})`, nonNegativeInt('--count', MAX_COUNT), 10)
  .option('-d, --delay <ms>', 'artificial latency added to every response', nonNegativeInt('--delay'), 0)
  // Pro options: functional, but hidden from --help until PRO_LAUNCHED (see launch.ts).
  .addOption(new Option('-l, --license <key>', 'Mockhttpkit Pro license key (or set MOCKHTTPKIT_LICENSE)').hideHelp(!PRO_LAUNCHED))
  .addOption(new Option('--persist [file]', '[Pro] persist data across restarts (default file: .mockhttpkit-data.json)').hideHelp(!PRO_LAUNCHED))
  .addOption(new Option('--auth [token]', '[Pro] require an auth header; if a token is given it must match').hideHelp(!PRO_LAUNCHED))
  .addOption(new Option('--auth-header <name>', '[Pro] header checked by --auth').default('authorization').hideHelp(!PRO_LAUNCHED))
  .addOption(new Option('--seed <file>', '[Pro] JSON file with seed records, e.g. { "users": [ ... ] }').hideHelp(!PRO_LAUNCHED))
  .action(async (opts) => {
    try {
      const licenseKey = resolveLicenseKey(opts.license);
      const running = await startMockServer({
        schema: opts.schema,
        port: opts.port,
        host: opts.host,
        count: opts.count,
        delay: opts.delay,
        licenseKey,
        persist: opts.persist,
        auth: opts.auth ? { header: opts.authHeader, token: typeof opts.auth === 'string' ? opts.auth : undefined } : undefined,
        seed: opts.seed,
      });

      // A key that was given but didn't verify shouldn't look like a silent downgrade.
      // Before the Pro launch the banner never mentions tiers or licenses.
      const tier = !PRO_LAUNCHED
        ? undefined
        : running.license.valid
          ? `Pro license active (${running.license.source})`
          : licenseKey
            ? `Free tier (license not active: ${running.license.reason ?? 'unknown reason'})`
            : 'Free tier';
      const details = [
        tier,
        opts.delay ? `${opts.delay}ms delay` : undefined,
        opts.persist ? `persisting to ${typeof opts.persist === 'string' ? opts.persist : '.mockhttpkit-data.json'}` : undefined,
        opts.auth ? `requires "${opts.authHeader}" header` : undefined,
      ].filter(Boolean);
      const lines = [
        '',
        `  mockhttpkit running at ${running.url}`,
        ...(details.length ? [`  ${details.join(' · ')}`] : []),
        '',
        ...running.resources.map(
          (r) => `  ${`/${r.name}`.padEnd(24)} ${String(running.store.list(r.name).length).padStart(4)} items  (${r.exportName})`,
        ),
        '',
        `  ${describeRoutes(running.resources).length} routes · GET ${running.url}/ for the full list · Ctrl+C to stop`,
        '',
      ];
      if (PRO_LAUNCHED && running.license.source === 'offline-grace') {
        lines.push('  Note: Gumroad unreachable — running Pro on a recently verified license.', '');
      }
      console.log(lines.join('\n'));
      handleShutdownSignals(running);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`\n  mockhttpkit: ${message}\n`);
      process.exit(err instanceof ProFeatureError ? 2 : 1);
    }
  });

program
  .command('license', { hidden: !PRO_LAUNCHED })
  .description('Check a Mockhttpkit Pro license key, or forget the cached activation')
  .argument('[key]', 'license key (defaults to MOCKHTTPKIT_LICENSE)')
  .option('--forget', 'delete the locally cached activation')
  .action(async (key: string | undefined, opts: { forget?: boolean }) => {
    const cache = new FileLicenseCache();
    if (opts.forget) {
      cache.clear();
      console.log(`Removed cached license at ${cache.filePath}`);
      return;
    }
    const status = await verifyLicense(resolveLicenseKey(key), { cache });
    if (status.valid) {
      console.log(`✔ Mockhttpkit Pro license is valid${status.email ? ` (${status.email})` : ''} [${status.source}]`);
    } else {
      console.error(`✘ License not valid: ${status.reason ?? 'unknown reason'}`);
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv);
