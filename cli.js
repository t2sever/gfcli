#!/usr/bin/env node
// @ts-check

"use strict";

/**
 * @typedef {import('./lib/types').GoogleFontListInstance} GoogleFontListInstance
 * @typedef {import('./lib/types').GoogleFontInstance} GoogleFontInstance
 * @typedef {import('./lib/types').FontResult} FontResult
 */

const { Command } = require("commander");
const pc = require("picocolors");
const ncp = require("copy-paste-win32fix");
const GoogleFontList = require("./lib/google-font-list");
const UpdateNotifier = require("./lib/update-notifier");
const pjson = require("./package.json");

/** @type {any} */
const fontList = new GoogleFontList({ skipInitialLoad: true });
const program = new Command();

program.option("--refresh-cache", "Refresh the cached Google font list");
program.option("--no-update-notifier", "Disable the npm update notification");

/**
 * Split comma-separated font family arguments into an array
 * @param {string[]} familyArgs - Array of family arguments
 * @returns {string[]} Array of trimmed family names
 */
const splitFamilies = (familyArgs) =>
  familyArgs
    .join(" ")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * Split the comma-separated --variants option into a list
 * @param {string | undefined} value - Raw option value
 * @returns {string[] | false} Variants, or false when the option was omitted
 */
const splitVariants = (value) => {
  if (!value) return false;
  // PowerShell passes an unquoted 100,700 as "100 700".
  const variants = value.split(/[\s,]+/).filter(Boolean);
  if (variants.length === 0) program.error("error: option '--variants' contains no variant");
  return variants;
};

/**
 * Keep the variants a font offers and warn about the others
 * @param {GoogleFontInstance} font
 * @param {string[] | false} variants - Requested variants, or false for all
 * @returns {Promise<string[] | false>}
 * @throws {Error} If the font offers none of the requested variants
 */
const selectVariants = async (font, variants) => {
  if (!variants) return false;
  let available = font.getVariants();
  /** @param {string} variant */
  const isAvailable = (variant) => available.includes(font._normalizeVariant(variant));
  if (variants.every(isAvailable)) return variants;

  // The cached list can be a day old, so ask the API before rejecting a variant.
  available = Object.keys(await font._getFileMapAsync());
  const missing = variants.filter((variant) => !isAvailable(variant));
  if (missing.length === 0) return variants;

  const message =
    `${font.getFamily()} has no variant ${missing.join(", ")}. ` +
    `Available: ${available.join(", ")}`;
  if (missing.length === variants.length) throw new Error(message);
  console.error(pc.yellow(message));
  return variants.filter(isAvailable);
};

/**
 * Promisified wrapper for getFontByName
 * @param {string} term - Font family name to search
 * @returns {Promise<any>} Filtered font list
 */
const getFontByNameAsync = (term) =>
  new Promise((resolve, reject) => {
    fontList.getFontByName(term, (/** @type {Error | null} */ err, /** @type {any} */ filtered) => {
      if (err) return reject(err);
      resolve(filtered);
    });
  });

/**
 * Helper to wrap fontList initialization in a Promise
 * @param {boolean} [refreshCache=false] - Whether to force refresh the cache
 * @returns {Promise<void>}
 */
const ensureFontsLoaded = async (refreshCache = false) => {
  if (refreshCache) {
    fontList.loaded = false;
    console.log(pc.bold(pc.blue("\nRefreshing Google Font List cache...\n")));
  }
  if (fontList.loaded) return;
  try {
    await fontList.load(refreshCache);
  } catch (err) {
    console.error(pc.bold(pc.red("Error loading font list!")));
    console.error(pc.red(err.toString()));
    process.exit(1);
  }
};

/**
 * Check npm for a newer version and print a notification when available.
 * @returns {Promise<void>}
 */
const notifyIfUpdateAvailable = async () => {
  if (!program.opts().updateNotifier || process.env.GFCLI_NO_UPDATE_NOTIFIER || process.env.NO_UPDATE_NOTIFIER) {
    return;
  }

  try {
    const update = await UpdateNotifier.checkForUpdate(pjson.name, pjson.version);
    if (!update || !update.updateAvailable) return;

    console.log(
      pc.yellow(
        `\nUpdate available: ${pc.bold(update.currentVersion)} -> ${pc.bold(update.latestVersion)}\n` +
          `Run ${pc.bold(`npm install -g ${pjson.name}`)} to update.\n`
      )
    );
  } catch (err) {
    // Update checks are best-effort and should never block normal CLI usage.
  }
};

/**
 * Run a command after the best-effort update notification.
 * @param {(...args: any[]) => Promise<void>} action
 * @returns {(...args: any[]) => Promise<void>}
 */
const withUpdateNotification = (action) => async (...args) => {
  await notifyIfUpdateAvailable();
  return action(...args);
};

program.version(pjson.version);

program
  .command("search [family...]")
  .description("Search for a font family")
  .action(withUpdateNotification(async (family) => {
    const refresh = program.opts().refreshCache;
    await ensureFontsLoaded(refresh);
    const term = family ? family.join(" ") : "";
    fontList.searchFontByName(term, printFontList);
  }));

program
  .command("download <family...>")
  .description("Download a font family")
  .option("-d, --dest <folder>", "Specify destination folder")
  .option("-v, --variants <variants>", "Variants separated by comma")
  .option("--ttf", "Download TTF format (default)")
  .option("--woff2", "Download WOFF2 format")
  .action(withUpdateNotification(async (family, options) => {
    const refresh = program.opts().refreshCache;
    const variants = splitVariants(options.variants);
    const format = options.woff2 ? "woff2" : "ttf";
    const families = splitFamilies(family);

    try {
      await ensureFontsLoaded(refresh);
      /** @type {FontResult[]} */
      let allResults = [];
      let successCount = 0;
      let failCount = 0;

      for (const term of families) {
        try {
          const filteredList = await getFontByNameAsync(term);
          if (filteredList.data.length !== 1) {
            handleMatchError("Download", term, null);
            failCount++;
            continue;
          }
          const font = filteredList.getFirst();
          if (!font) {
            handleMatchError("Download", term, null);
            failCount++;
            continue;
          }
          const result = await font.saveAtAsync(await selectVariants(font, variants), options.dest, format);
          if (result.length === 0) {
            throw new Error(`No font files available for "${term}".`);
          }
          allResults = allResults.concat(result);
          successCount++;
        } catch (err) {
          // A partially failed batch still carries the variants that succeeded
          allResults = allResults.concat(/** @type {any} */ (err).results || []);
          handleMatchError("Download", term, /** @type {Error} */ (err));
          failCount++;
        }
      }

      if (allResults.length > 0) {
        printResult(null, allResults);
      }

      // If all operations failed, exit with error
      if (failCount > 0 && successCount === 0) {
        console.error(pc.red(pc.bold(`\nAll ${failCount} font download(s) failed.`)));
        process.exit(1);
      }

      // Report partial failures
      if (failCount > 0 && successCount > 0) {
        console.log(pc.yellow(`\n${successCount} font(s) downloaded successfully, ${failCount} failed.`));
      }
    } catch (err) {
      console.error(pc.red(/** @type {Error} */ (err).toString()));
      process.exit(1);
    }
  }));

program
  .command("install <family...>")
  .description("Install a font family to the system")
  .option("-v, --variants <variants>", "Variants separated by comma")
  .action(withUpdateNotification(async (family, options) => {
    const refresh = program.opts().refreshCache;
    const variants = splitVariants(options.variants);
    const families = splitFamilies(family);

    try {
      await ensureFontsLoaded(refresh);
      /** @type {FontResult[]} */
      let allResults = [];
      let successCount = 0;
      let failCount = 0;

      for (const term of families) {
        try {
          const filteredList = await getFontByNameAsync(term);
          if (filteredList.data.length !== 1) {
            handleMatchError("Installation", term, null);
            failCount++;
            continue;
          }
          const font = filteredList.getFirst();
          if (!font) {
            handleMatchError("Installation", term, null);
            failCount++;
            continue;
          }
          const result = await font.installAsync(await selectVariants(font, variants));
          if (result.length === 0) {
            throw new Error(`No font files available for "${term}".`);
          }
          allResults = allResults.concat(result);
          successCount++;
        } catch (err) {
          // A partially failed batch still carries the variants that succeeded
          allResults = allResults.concat(/** @type {any} */ (err).results || []);
          handleMatchError("Installation", term, /** @type {Error} */ (err));
          failCount++;
        }
      }

      if (allResults.length > 0) {
        printResult(null, allResults);
      }

      // If all operations failed, exit with error
      if (failCount > 0 && successCount === 0) {
        console.error(pc.red(pc.bold(`\nAll ${failCount} font installation(s) failed.`)));
        process.exit(1);
      }

      // Report partial failures
      if (failCount > 0 && successCount > 0) {
        console.log(pc.yellow(`\n${successCount} font(s) installed successfully, ${failCount} failed.`));
      }
    } catch (err) {
      console.error(pc.red(/** @type {Error} */ (err).toString()));
      process.exit(1);
    }
  }));

program
  .command("copy <family...>")
  .description("Copy Google Fonts stylesheet link to clipboard")
  .option("-v, --variants <variants>", "Variants separated by comma")
  .action(withUpdateNotification(async (family, options) => {
    const refresh = program.opts().refreshCache;
    await ensureFontsLoaded(refresh);
    const term = family.join(" ");
    const variants = splitVariants(options.variants);

    try {
      const filteredList = await getFontByNameAsync(term);
      const font = filteredList.getFirst();
      if (!font || !filteredList.isSingle()) {
        handleMatchError("Copy", term, null);
        process.exitCode = 1;
        return;
      }

      const selected = await selectVariants(font, variants);
      const url = selected ? `${font.getCssUrl()}:${selected.join(",")}` : font.getCssUrl();

      ncp.copy(url, (/** @type {Error | null} */ copyErr) => {
        if (copyErr) {
          console.error(pc.red(`Could not access the clipboard: ${copyErr.message}`));
          console.log(url);
          process.exitCode = 1;
          return;
        }
        console.log(pc.green(`"${term}" CSS URL copied to clipboard.`));
      });
    } catch (err) {
      handleMatchError("Copy", term, /** @type {Error} */ (err));
      process.exitCode = 1;
    }
  }));

program.parse(process.argv);

// Handle empty commands
if (program.args.length === 0) {
  program.help();
}

/**
 * Output Helpers
 */

/**
 * Handle and display match errors for font operations
 * @param {string} action - Action being performed (e.g., "Download", "Install")
 * @param {string} term - Font family name that failed
 * @param {Error | null} err - Error object or null
 * @returns {void}
 */
function handleMatchError(action, term, err) {
  if (err) {
    console.error(pc.red(err.toString()));
    if (err instanceof AggregateError) {
      err.errors.forEach((cause) => console.error(pc.red(`  - ${cause.message}`)));
    }
  } else {
    console.log(
      pc.bold(pc.red(`${action} failed: unable to find font family "${term}"`))
    );
    fontList.searchFontByName(term, printFontList);
  }
}

/**
 * Print a list of fonts to the console
 * @param {Error | null} err - Error object or null
 * @param {GoogleFontListInstance} list - Font list to display
 * @param {string} [message="Search results for:"] - Header message
 * @returns {void}
 */
function printFontList(err, list, message = "Search results for:") {
  if (err) return console.error(pc.red(err.toString()));
  if (list.data.length === 0) {
    return console.log(pc.red(`No results found for: ${list._filterTerm}`));
  }

  console.log(pc.green(`${message} "${pc.bold(pc.blue(list._filterTerm))}"\n`));

  list.data.forEach((el) => {
    console.log(pc.bold(pc.blue(` * ${el.family}`)));
    console.log(`    Category: ${el.getCategory()}`);
    console.log(`    Variants: ${el.getVariants().join(", ")}`);
    console.log(`    CSS Url:  ${el.getCssUrl()}\n`);
  });
}

/**
 * Print font operation results to the console
 * @param {Error | null} err - Error object or null
 * @param {FontResult[]} result - Array of font results to display
 * @returns {void}
 */
function printResult(err, result) {
  if (err) return console.error(pc.red(err.toString()));
  console.log("");
  result.forEach((el) => {
    console.log(
      pc.green(
        `${pc.bold(el.family)} variant ${pc.bold(el.variant)} processed: ${pc.underline(el.path)}`
      )
    );
  });
  console.log("");
}
