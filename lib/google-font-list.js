'use strict'

/**
 * @typedef {import('./types').FontData} FontData
 * @typedef {import('./types').GoogleFontInstance} GoogleFontInstance
 * @typedef {import('./types').FontListCallback} FontListCallback
 */

var util = require('util');
var EventEmitter = require('events').EventEmitter;
var Request = require('./request');
var googleFont = require('./google-font');
var Cache = require('./cache');

/** @type {boolean} */
const CACHE_ENABLED = true;

/** @type {string} */
const gwfhFontApiUrl = 'https://gwfh.mranftl.com/api/fonts';
/** @type {number} */
const FONT_LIST_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Manages a list of Google Fonts with search and filter capabilities
 * @param {{ skipInitialLoad?: boolean }} [options]
 * @constructor
 * @fires GoogleFontList#success
 * @fires GoogleFontList#error
 */
function GoogleFontList(options) {
	if (!(this instanceof GoogleFontList))
		return new GoogleFontList(options);

	EventEmitter.call(this);

	/** @type {GoogleFontInstance[]} */
	this.data = [];
	/** @type {boolean} */
	this._loading = false;
	/** @type {Promise<{fromCache: boolean}> | null} */
	this._loadingPromise = null;
	/** @type {string | undefined} */
	this._filterField = undefined;
	/** @type {string | undefined} */
	this._filterTerm = undefined;
	/** @type {boolean} */
	this.loaded = false;
	if (!options || !options.skipInitialLoad) {
		// Failures are reported through the 'error' event, and by later load() calls.
		this.load(false).catch(function() {});
	}
}

util.inherits(GoogleFontList, EventEmitter);

/**
 * Parse and validate the raw font list JSON
 * @param {string} rawData - Raw JSON string from API
 * @returns {FontData[]}
 * @throws {Error & { isInvalidJson?: boolean }} If the data is not a JSON array
 */
function parseFontList(rawData) {
	/** @type {Error & { isInvalidJson?: boolean }} */
	var error;
	try {
		var list = JSON.parse(rawData);
		if (Array.isArray(list) && list.every((font) => font && typeof font === 'object')) return list;
		error = new Error('Invalid GWFH Font Json format');
	} catch (e) {
		error = new Error('Failed to parse GWFH Fonts JSON: ' + /** @type {Error} */ (e).message);
	}
	error.isInvalidJson = true;
	throw error;
}

/**
 * Download the font list from GWFH API
 * @returns {Promise<{fromCache: boolean}>} Result indicating source
 * @fires GoogleFontList#error
 * @fires GoogleFontList#success
 */
GoogleFontList.prototype.downloadList = function() {
	var self = this;
	return new Promise(function(resolve, reject) {
		/** @param {Error} error */
		function fail(error) {
			reject(error);
			// The rejection already reports the error. An 'error' event without a
			// listener would throw and crash the process.
			// @ts-ignore - listenerCount inherited from EventEmitter
			if (self.listenerCount('error') > 0) {
				// @ts-ignore - emit inherited from EventEmitter
				self.emit('error', error);
			}
		}

		var request = new Request(gwfhFontApiUrl, {
			responseType: 'text',
			maxBytes: FONT_LIST_MAX_BYTES
		});
		// @ts-ignore - Request inherits from PassThrough which has EventEmitter
		request.on('success', /** @param {string} data */ function(data){
			try {
				var list = parseFontList(data);
			} catch (error) {
				return fail(/** @type {Error} */ (error));
			}
			self._store(list);
			resolve({ fromCache: false });
		})
		// @ts-ignore - Request inherits from PassThrough which has EventEmitter
		request.on('error', fail);
	});
}

/**
 * Load the font list (from cache or API)
 * @param {boolean} [forceRefresh=false] - Force refresh from API
 * @returns {Promise<{fromCache: boolean}>} Result indicating source
 */
GoogleFontList.prototype.load = function(forceRefresh) {
	var self = this;
	if (self._loadingPromise) {
		if (!forceRefresh) return self._loadingPromise;
		// A pending load may be served from the cache, which would ignore the refresh.
		return self._loadingPromise.then(
			function(result) { return result.fromCache ? self.load(true) : result; },
			function() { return self.load(true); }
		);
	}
	self._loading = true;
	self._loadingPromise = (async function(){
		try {
			if (!forceRefresh && CACHE_ENABLED) {
				var cached = await Cache.readCache();
				if (cached && Array.isArray(cached)) {
					self.populate(cached);
					return { fromCache: true };
				}
			}
			console.log('\nDownloading Google Font List...\n');
			return await self.downloadList();
		} finally {
			self._loading = false;
			self._loadingPromise = null;
		}
	})();
	return self._loadingPromise;
};

/**
 * Parse raw JSON data from the API
 * @param {string} rawData - Raw JSON string from API
 * @returns {void}
 * @fires GoogleFontList#error
 * @fires GoogleFontList#success
 */
GoogleFontList.prototype.parseRawData = function(rawData) {
	var self = this;
	try {
		var list = parseFontList(rawData);
	} catch (error) {
		// @ts-ignore - emit inherited from EventEmitter
		self.emit('error', error);
		return;
	}
	self._store(list);
}

/**
 * Cache a freshly downloaded font list and populate this instance with it
 * @param {FontData[]} list - Array of font data objects
 * @returns {void}
 */
GoogleFontList.prototype._store = function(list) {
	if (CACHE_ENABLED) {
		Cache.writeCache(list);
	}
	this.populate(list);
}

/**
 * Populate the list with font data
 * @param {FontData[]} list - Array of font data objects
 * @returns {void}
 * @fires GoogleFontList#success
 */
GoogleFontList.prototype.populate = function(list){
	var self = this;
	self.data = [];
	list.forEach(function(fontData){
		// @ts-ignore - googleFont implements GoogleFontInstance
		self.data.push(new googleFont(fontData));
	});
	self.loaded = true;
	// @ts-ignore - emit inherited from EventEmitter
	self.emit('success', self);
}

/**
 * Create a shallow clone of this font list
 * @returns {GoogleFontList} Cloned font list
 */
GoogleFontList.prototype.clone = function(){
	var newFontList = new GoogleFontList({ skipInitialLoad: true });
	newFontList.data = this.data;
	newFontList._filterField = this._filterField;
	newFontList._filterTerm = this._filterTerm;
	newFontList.loaded = this.loaded;
	return newFontList;
}

/**
 * Search for fonts matching a term in a specific field
 * @param {string} term - Search term
 * @param {string} field - Field to search (e.g., 'family', 'category')
 * @param {FontListCallback} callback - Callback with filtered results
 * @returns {void}
 */
GoogleFontList.prototype.searchFont = function(term, field, callback) {
	var self = this;
	var searchTerms = term.trim().length > 0 ? term.toLowerCase().split(' ') : [];
	
	const result = self.data.filter(function(el) {
		var found = searchTerms.length > 0 ? true : false;
		searchTerms.forEach(function(subTerm){
			var val = /** @type {string} */ (el[field]) || '';
			found = found && (val.toLowerCase().indexOf(subTerm) !== -1);
		});
		return found;
	});
	
	var fontList = self.clone();
	fontList.data = result;
	fontList._filterField = field;
	fontList._filterTerm = term;
	callback(null, fontList);
};

/**
 * Search for fonts by family name
 * @param {string} term - Search term
 * @param {FontListCallback} callback - Callback with filtered results
 * @returns {void}
 */
GoogleFontList.prototype.searchFontByName = function(term, callback) {
	this.searchFont(term, 'family', callback);
}

/**
 * Search for fonts by category type
 * @param {string} term - Search term
 * @param {FontListCallback} callback - Callback with filtered results
 * @returns {void}
 */
GoogleFontList.prototype.searchFontByType = function(term, callback) {
	this.searchFont(term, 'category', callback);
}

/**
 * Get fonts matching a term exactly in a specific field
 * @param {string} term - Search term
 * @param {string} field - Field to match (e.g., 'family', 'category')
 * @param {FontListCallback} callback - Callback with filtered results
 * @returns {void}
 */
GoogleFontList.prototype.getFont = function(term, field, callback) {
	var self = this;
	var searchTerms = term.trim().toLowerCase();
	
	const result = self.data.filter(function(el) {
		var val = /** @type {string} */ (el[field]) || '';
		return val.toLowerCase() === searchTerms;
	});
	
	var fontList = self.clone();
	fontList.data = result;
	fontList._filterField = field;
	fontList._filterTerm = term;
	callback(null, fontList);
}

/**
 * Get a font by exact family name match
 * @param {string} term - Font family name
 * @param {FontListCallback} callback - Callback with filtered results
 * @returns {void}
 */
GoogleFontList.prototype.getFontByName = function(term, callback) {
	this.getFont(term, 'family', callback);
}

/**
 * Get fonts by exact category match
 * @param {string} term - Category name
 * @param {FontListCallback} callback - Callback with filtered results
 * @returns {void}
 */
GoogleFontList.prototype.getFontByType = function(term, callback) {
	this.getFont(term, 'category', callback);
}

/**
 * Get the first font in the list
 * @returns {GoogleFontInstance | false} First font or false if empty
 */
GoogleFontList.prototype.getFirst = function () {
	return this.data.length > 0 ? this.data[0] : false;
};

/**
 * Check if the list contains exactly one font
 * @returns {boolean} True if list has exactly one font
 */
GoogleFontList.prototype.isSingle = function(){
	return this.data.length === 1;
}

/**
 * Iterate over each font in the list
 * @param {(font: GoogleFontInstance, index: number) => void} fn - Iterator function
 * @param {() => void} [callback] - Optional completion callback
 * @returns {void}
 */
GoogleFontList.prototype.forEachFont = function(fn, callback) {
	var self = this;
	this.data.forEach(function(el, index){
		fn.call(self, el, index);
	});
	if (callback) callback();
}

module.exports = GoogleFontList;
