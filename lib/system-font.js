'use strict'

/**
 * @typedef {import('./types').MimeTypeResult} MimeTypeResult
 */

var util = require('util');
var path = require('path');
var os = require('os');
var fs = require('fs').promises;
var fsSync = require('fs');
var { randomUUID } = require('crypto');
var { exec, execFile } = require('child_process');
var Request = require('./request');

/** @type {NodeJS.Platform} */
const platform = os.platform();
/** @type {number} */
const FONT_DOWNLOAD_MAX_BYTES = 50 * 1024 * 1024;
/** @type {number} */
const FONT_SNIFF_BYTES = 8192;

/** @type {number} */
const WINDOWS_INSTALL_TIMEOUT_MS = 60 * 1000;
/** @type {Record<string, string[]>} Accepted MIME types per font file extension */
const FONT_MIME_TYPES = {
	'.ttf': ['application/font-sfnt', 'font/ttf', 'font/sfnt'],
	'.otf': ['application/font-sfnt', 'font/otf', 'font/sfnt'],
	'.woff2': ['font/woff2']
};
/**
 * Copies a font into the Windows Fonts folder (0x14), which installs it.
 * CopyHere reports no result, so the script waits until the font is registered.
 * The CopyHere flags mean "no progress dialog" (0x4) and "yes to all" (0x10).
 * The path comes from the environment, so it is never parsed as PowerShell code.
 * @type {string}
 */
const WINDOWS_INSTALL_SCRIPT = [
	"$ErrorActionPreference = 'Stop'",
	'$font = Get-Item -LiteralPath $env:GFCLI_FONT_PATH',
	'$fonts = (New-Object -ComObject Shell.Application).Namespace(0x14)',
	'$fonts.CopyHere($font.FullName, 0x14)',
	"$keys = @('HKCU:', 'HKLM:') | ForEach-Object { $_ + '\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts' }",
	// Windows adds a suffix such as _0 when the file name is already taken.
	"$pattern = '^' + [regex]::Escape($font.BaseName) + '(_\\d+)?$'",
	'$deadline = (Get-Date).AddSeconds(30)',
	'function Test-Registered { foreach ($key in $keys) { $item = Get-Item -LiteralPath $key -ErrorAction SilentlyContinue; ' +
		'if ($item) { foreach ($name in $item.GetValueNames()) { ' +
		'if ([IO.Path]::GetFileNameWithoutExtension([string]$item.GetValue($name)) -match $pattern) { return $true } } } }; return $false }',
	"while (-not (Test-Registered)) { if ((Get-Date) -gt $deadline) { throw 'Windows did not register the font.' }; Start-Sleep -Milliseconds 100 }"
].join('; ');

/**
 * Get the absolute path of Windows PowerShell. A bare command name would be
 * looked up in the current folder first, which may contain untrusted files.
 * @returns {string}
 */
function getPowerShellPath() {
	const systemRoot = process.env.SystemRoot || 'C:\\Windows';
	return path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * System font operations - download, save, and install fonts
 * @class
 */
function SystemFont() {}

/**
 * Download a font file to a temporary location
 * @param {string} remoteFile - URL of the font file to download
 * @param {string} fileName - Base name for the saved file (without extension)
 * @returns {Promise<string>} Path to the downloaded temporary file
 * @throws {Error} If download fails or file is corrupted
 */
SystemFont.prototype._saveTmp = async function(remoteFile, fileName) {
	if (!remoteFile) {
		throw new Error('Nothing to download');
	}

	const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'gfcli-'));
	const remoteExt = this._getRemoteExtension(remoteFile);
	const safeFileName = this._sanitizeFileName(fileName);
	const filePath = path.join(folder, safeFileName + remoteExt);
	const localFile = fsSync.createWriteStream(filePath);
	const download = new Request(remoteFile, {
		responseType: 'stream',
		maxBytes: FONT_DOWNLOAD_MAX_BYTES,
		sniffBytes: FONT_SNIFF_BYTES
	});
	
	return new Promise((resolve, reject) => {
		const cleanup = async () => {
			try {
				await fs.rm(folder, { recursive: true, force: true });
			} catch (e) {}
		};

		// @ts-ignore - Request inherits from PassThrough which has EventEmitter
		download.on('error', async (error) => {
			localFile.destroy();
			await cleanup();
			reject(error);
		})
			.pipe(localFile)
			.on('finish', async () => {
				const mimeType = download.getMimeType();
				const ext = path.parse(filePath).ext.toLowerCase();
				
				const isValidFont = this._isValidFontFile(mimeType, ext);
				
				if (isValidFont) {
					resolve(filePath);
				} else {
					try {
						await cleanup();
					} catch (e) {}
					reject(new Error('Downloaded file is not a supported font.'));
				}
			})
			.on('error', async (/** @type {Error} */ error) => {
				await cleanup();
				reject(error);
			});
	});
};

/**
 * Convert API-provided font and variant names into a single safe filename.
 * @param {string} fileName
 * @returns {string}
 */
SystemFont.prototype._sanitizeFileName = function(fileName) {
	const sanitized = String(fileName || '')
		.normalize('NFKC')
		.replace(/[^\p{L}\p{N}._-]+/gu, '-')
		.replace(/^[.-]+|[.-]+$/g, '')
		.slice(0, 120);

	return sanitized || 'font';
};

/**
 * Move a file from one location to another
 * @param {string} oldPath - Current file path
 * @param {string | false} destFolder - Destination folder path (false for CWD)
 * @returns {Promise<string>} New file path after move
 * @throws {Error} If move operation fails
 */
SystemFont.prototype._move = async function(oldPath, destFolder) {
	let folder;
	try {
		folder = await this._checkDestFolder(destFolder);
	} catch (err) {
		await this._removeTemp(path.dirname(oldPath));
		throw err;
	}
	const fileName = path.basename(oldPath).trim() || 'font.ttf';
	const newPath = path.join(folder, fileName);
	const sourceDir = path.dirname(oldPath);
	
	try {
		try {
			await fs.rename(oldPath, newPath);
		} catch (err) {
			if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EXDEV') throw err;
			// The temp folder is on another filesystem, for example a tmpfs /tmp.
			await this._copyAcrossDevices(oldPath, newPath);
		}
		return newPath;
	} catch (err) {
		const error = new Error('Something went wrong writing the file.');
		// Preserve original error information for debugging
		error.cause = err;
		throw error;
	} finally {
		await this._removeTemp(sourceDir);
	}
};

/**
 * Copy a file to another filesystem without exposing a partial file at the target
 * @param {string} oldPath - Current file path
 * @param {string} newPath - Target file path
 * @returns {Promise<void>}
 */
SystemFont.prototype._copyAcrossDevices = async function(oldPath, newPath) {
	const partialPath = newPath + '.' + randomUUID() + '.tmp';
	try {
		await fs.copyFile(oldPath, partialPath);
		await fs.rename(partialPath, newPath);
	} catch (err) {
		await this._removeTemp(partialPath);
		throw err;
	}
};

/**
 * Remove a temporary file or folder; failures are ignored
 * @param {string} target
 * @returns {Promise<void>}
 */
SystemFont.prototype._removeTemp = async function(target) {
	try {
		await fs.rm(target, { recursive: true, force: true });
	} catch (err) {}
};

/**
 * Validate and resolve the destination folder path
 * @param {string | null | undefined | false} [destFolder] - Destination folder or null for CWD
 * @returns {Promise<string>} Resolved absolute folder path
 * @throws {Error} If destFolder is not a string when provided
 */
SystemFont.prototype._checkDestFolder = async function(destFolder) {
	if (destFolder === null || destFolder === undefined || !destFolder) {
		destFolder = process.cwd() || os.homedir();
	} else if (typeof destFolder !== 'string') {
		throw new Error('Destination folder for font must be a string');
	}
	const absFolder = path.resolve(destFolder);
	await this._isFolderOk(absFolder);
	return absFolder;
};

/**
 * Ensure a folder exists, creating it if necessary
 * @param {string} folder - Folder path to check/create
 * @returns {Promise<void>}
 * @throws {Error} If folder cannot be created
 */
SystemFont.prototype._isFolderOk = async function(folder) {
	try {
		await fs.mkdir(folder, { recursive: true });
	} catch (err) {
		if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EEXIST') {
			throw new Error('Error while creating folder ' + folder + ': ' + err);
		}
	}
};

/**
 * Download and save a font file to a specified folder
 * @param {string} remoteFile - URL of the font file
 * @param {string | false} destFolder - Destination folder path
 * @param {string} fileName - Base name for the saved file
 * @returns {Promise<string>} Path to the saved file
 */
SystemFont.prototype.saveAt = async function(remoteFile, destFolder, fileName) {
	const tmpPath = await this._saveTmp(remoteFile, fileName);
	// @ts-ignore - destFolder can be false, which _move handles
	return await this._move(tmpPath, destFolder);
};

/**
 * Download and save a font file to the current working directory
 * @param {string} remoteFile - URL of the font file
 * @param {string} fileName - Base name for the saved file
 * @returns {Promise<string>} Path to the saved file
 */
SystemFont.prototype.saveHere = async function(remoteFile, fileName) {
	// @ts-ignore - false is handled by _checkDestFolder
	return await this.saveAt(remoteFile, false, fileName);
};

/**
 * Download and install a font to the system font folder
 * @param {string} remoteFile - URL of the font file
 * @param {string} fileName - Base name for the font file
 * @returns {Promise<string>} Installation result message or path
 * @throws {Error} If platform is not supported
 */
SystemFont.prototype.install = async function(remoteFile, fileName) {
	switch (platform) {
		case 'linux':
			const xdgDataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
			const linuxDestFolder = path.join(xdgDataHome, 'fonts');
			const result = await this.saveAt(remoteFile, linuxDestFolder, fileName);
			try {
				await util.promisify(exec)('fc-cache -f');
			} catch (err) {
				// fc-cache might not be available or fail, but the font is already saved
			}
			return result;
			
		case 'darwin':
			const darwinDestFolder = path.join(os.homedir(), 'Library', 'Fonts/');
			return await this.saveAt(remoteFile, darwinDestFolder, fileName);
			
		case 'win32':
			const tmpPath = await this._saveTmp(remoteFile, fileName);
			try {
				await util.promisify(execFile)(
					getPowerShellPath(),
					['-NoProfile', '-NonInteractive', '-Command', WINDOWS_INSTALL_SCRIPT],
					{
						env: { ...process.env, GFCLI_FONT_PATH: tmpPath },
						timeout: WINDOWS_INSTALL_TIMEOUT_MS,
						windowsHide: true
					}
				);
			} catch (err) {
				const { stderr, message } = /** @type {Error & { stderr?: string }} */ (err);
				throw new Error('Windows could not install the font: ' + (stderr || message).trim(), { cause: err });
			} finally {
				await this._removeTemp(path.dirname(tmpPath));
			}
			return 'Font System Folder with Powershell.';
			
		default:
			throw new Error('Platform not supported.');
	}
};

/**
 * Get a supported extension from the remote URL.
 * @param {string} remoteFile
 * @returns {string}
 */
SystemFont.prototype._getRemoteExtension = function(remoteFile) {
	const ext = path.parse(new URL(remoteFile).pathname).ext.toLowerCase();
	return FONT_MIME_TYPES[ext] ? ext : '.ttf';
};

/**
 * Validate a downloaded file based on MIME and extension.
 * @param {MimeTypeResult | undefined} mimeType
 * @param {string} ext
 * @returns {boolean}
 */
SystemFont.prototype._isValidFontFile = function(mimeType, ext) {
	// Without a detected font signature the file may be, for example, an HTML error page.
	return Boolean(mimeType && FONT_MIME_TYPES[ext] && FONT_MIME_TYPES[ext].includes(mimeType.mime));
};

module.exports = new SystemFont();
