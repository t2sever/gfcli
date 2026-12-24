'use strict';

const EventEmitter = require('events').EventEmitter;
const proxyquire = require('proxyquire');

describe('GoogleFontList loading', () => {
	let requests;
	let cache;
	let GoogleFontList;
	const tick = () => new Promise((resolve) => setImmediate(resolve));

	beforeEach(() => {
		requests = [];
		cache = { readCache: vi.fn().mockResolvedValue(null), writeCache: vi.fn() };
		GoogleFontList = proxyquire('../lib/google-font-list', {
			'./cache': cache,
			'./request': function MockRequest() {
				const request = new EventEmitter();
				requests.push(request);
				return request;
			}
		});
		vi.spyOn(console, 'log').mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('refreshes from the API even while a cached load is pending', async () => {
		cache.readCache.mockResolvedValue([{ family: 'Old' }]);
		const list = new GoogleFontList();
		const refresh = list.load(true);
		await tick();

		expect(requests).toHaveLength(1);
		requests[0].emit('success', JSON.stringify([{ family: 'New' }]));

		await expect(refresh).resolves.toEqual({ fromCache: false });
		expect(list.data.map((font) => font.getFamily())).toEqual(['New']);
	});

	it('does not download twice when the pending load already uses the API', async () => {
		const list = new GoogleFontList();
		const refresh = list.load(true);
		await tick();
		requests[0].emit('success', JSON.stringify([{ family: 'New' }]));

		await expect(refresh).resolves.toEqual({ fromCache: false });
		expect(requests).toHaveLength(1);
	});

	it.each(['not json', '{"not":"an array"}', '[null]'])('rejects invalid data without an error listener: %s', async (payload) => {
		const list = new GoogleFontList({ skipInitialLoad: true });
		const load = list.load();
		await tick();
		requests[0].emit('success', payload);

		await expect(load).rejects.toMatchObject({ isInvalidJson: true });
		expect(list.loaded).toBe(false);
		expect(cache.writeCache).not.toHaveBeenCalled();
	});

	it('emits an error event when the initial download fails', async () => {
		const list = new GoogleFontList();
		const onError = vi.fn();
		list.on('error', onError);
		await tick();
		requests[0].emit('error', new Error('offline'));
		await tick();

		expect(onError).toHaveBeenCalledTimes(1);
		expect(onError.mock.calls[0][0].message).toBe('offline');
	});
});
